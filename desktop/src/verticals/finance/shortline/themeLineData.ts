/**
 * 题材线的取数（题材页、复盘页、沉浸式看板共用）：窗口里（近 5 / 10 日）每天的连板天梯整理成题材线（orchestrator 的 theme_lines.ts）。
 * 复盘页说的主线、题材强度和题材页是同一份排行，前几天的名单也是同一份缓存：先开哪一页，另一页都不用再取。
 */
import { useEffect, useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { backend, withSignal } from "@/lib/backend";
import { cachedQuery, FINAL_TTL, isFinal, keepStale, pastDay, readReply, refreshQueries, reviewTtl } from "@/lib/query/cached";
import { queryClient } from "@/lib/query/client";
import { whenIdle } from "@/lib/query/idle";
import { queryKeys } from "@/lib/query/keys";
import { useTradingDayStore } from "@/lib/tradingDay";
import { addDays, isWeekend, verifiedStart, type CalendarFacts } from "@/lib/tradingCalendar";
import { LOADING, blocksFailed, blocksOf, panelOf, shortlinePageQuery, type BlockQuery, type Panel } from "./api";
import type { BoardLadderResult, ThemeRotationResult, ThemesResult } from "./types";
import { buildLineBook, lineDayOf, missingDay, type LineBook, type LineDay } from "../../../../../orchestrator/src/finance/shortline/theme_lines.ts";
import { lineTree } from "../../../../../orchestrator/src/finance/shortline/theme_line_tree.ts";
import { lineMatrix, ROTATION_CALIBER, WAITING, type LineMatrix } from "./themeMatrix";

const rotationIds = ["rotation"];
const ladderIds = ["ladder"];
/** 题材线看近几个交易日的名单并：复盘页和题材页（没切到近 10 日时）用同一个窗口，线名和只数才一样 */
export const LINE_DAYS = 5;

/** 十日轮动：收稳的历史日 30 分钟，当天或不完整 1 分钟 */
const extendedRotationQuery = cachedQuery<Panel<ThemeRotationResult>, string>({
  key: day => queryKeys.market.theme("rotation-10", day),
  id: day => day,
  fetch: async (day, { signal, refresh }) => {
    const reply = await withSignal(signal, () => backend.fetch("cn_shortline_theme_rotation", {args:{date:day,days:10},refresh}));
    return readReply(reply, ({ envelope, cached, fetched_at }) => {
      const status = envelope.status === "ok" || envelope.status === "partial" ? envelope.status : "failed";
      const panel = panelOf<ThemeRotationResult>({id:"rotation",title:"题材轮动",note:ROTATION_CALIBER,status,envelope:{...envelope},cached,fetched_at});
      if (panel.state !== "done" || panel.result?.date !== day || !panel.result.rotation?.available)
        throw new Error("未取得该日的十日轮动");
      return panel;
    });
  },
  ttl: (panel, day) => reviewTtl(day, panel.state === "done" && panel.status === "ok"),
  acrossPeriods: pastDay,
  remember: () => true,
});

/**
 * 窗口里前几天的涨停股和涨停原因：从那天的连板天梯里只留题材线要的几列（一天几 KB）。
 * 单独存一份：四到九天的整份天梯塞进复盘页那个本机快照（只留 10 份），会把复盘页自己的挤掉。
 * 往日的天梯收盘就定稿了，点「刷新」也不让后端重算。下载下来的整份留在内存里（不进本机快照）：往前换到那天时，梯队和名单当场就有。
 */
export const lineDayQuery = cachedQuery<LineDay & { archive_final?: boolean }, string>({
  key: day => queryKeys.market.theme("line-day", day),
  id: day => day,
  fetch: async (day, { signal }) => {
    const whole = { query: "shortline_ladder", ids: ladderIds, date: day }, kept = shortlinePageQuery.peek(whole);
    const page = kept ?? await withSignal(signal, () => backend.page("shortline_ladder", { blockArgs: { ladder: { date: day } } }));
    if (!kept && isFinal(page)) queryClient.setQueryData(shortlinePageQuery.key(whole), page);
    const panel = blocksOf(page, ladderIds, day).ladder as Panel<BoardLadderResult>;
    if (panel.state !== "done" || !panel.result) throw new Error(panel.state === "done" ? panel.why : WAITING);
    return keepStale(page, { ...lineDayOf(day, panel.result.ladder), archive_final: isFinal(page) });
  },
  ttl: (value, day) => !value.available ? 60_000 : isFinal(value) ? FINAL_TTL : reviewTtl(day),
  persist: { namespace: "theme-lines", limit: 12, project: value => value, valid: value => Array.isArray(value?.stocks) && typeof value.available === "boolean" },
  acrossPeriods: pastDay,
});

/** 到 day 为止的 n 个交易日。日历核对过的范围内直接数；更早的日子数不准，返回 null（改问后端） */
export function calendarWindow(day: string, n: number, calendar: CalendarFacts): string[] | null {
  const from = verifiedStart(calendar);
  const dates = calendar.tradingDates.filter(d => d <= day).slice(-n);
  return from && dates.length === n && dates.at(-1) === day && dates[0]! >= from ? dates : null;
}

/**
 * 到 day 为止的 n 个工作日。每天第一次打开时日历还没到，要问后端「这几天是哪几天」；不等它回来，先按工作日把名单一起要上，省一趟来回。
 * 中间有假期时猜的那天后端回一句「不是交易日」，不上屏；窗口以后端说的为准，差的那天再补。
 */
export function weekdayWindow(day: string, n: number): string[] {
  const out = [day];
  for (let d = addDays(day, -1); out.length < n; d = addDays(d, -1)) if (!isWeekend(d)) out.unshift(d);
  return out;
}

/**
 * 备好前几天每天的名单（当天的天梯由各页自己取）。日历没核对到那么早时，同时取后端的轮动（它带着这几天是哪几天）。
 */
export function prefetchLineDays(client: QueryClient, day: string): Promise<unknown> {
  const counted = calendarWindow(day, LINE_DAYS, useTradingDayStore.getState().calendar);
  return Promise.all([
    ...(counted ? [] : [client.prefetchQuery(shortlinePageQuery.options({ query: "shortline_rotation", ids: rotationIds, date: day }))]),
    ...(counted ?? weekdayWindow(day, LINE_DAYS)).slice(0, -1).map(d => client.prefetchQuery(lineDayQuery.options(d))),
  ]);
}

/** 这一块手上内容的新鲜度(给面板标题行的 Freshness) */
export type PanelFreshness = { at: number; fetching: boolean; failed: boolean };

/** 情绪复盘页的一组块（轮动 / 题材 / 天梯），按日取；日期对不上的结果作废 */
export function useMarketPanel<T extends { date: string }>(query: BlockQuery, ids: string[], date: string | undefined): Panel<T> & { retry: () => void } & PanelFreshness {
  const client = useQueryClient();
  const options = shortlinePageQuery.options({ query, ids, date });
  const read = useQuery({ ...options, enabled: Boolean(date) });
  // 「重试」：让后端也不用缓存，只重取这一块
  const retry = () => { void refreshQueries(client, { queryKey: options.queryKey, exact: true }); };
  const panel = useMemo((): Panel<T> => {
    if (!date) return LOADING;
    const got = read.data ? blocksOf(read.data, ids, date) : read.isError ? blocksFailed(read.error, ids) : null;
    if (!got) return LOADING;
    let one = got[ids[0]!] as Panel<T>;
    if (one.state === "done" && one.result && one.result.date !== date) {
      one = { ...one, result: null, status: "missing", why: "数据日期与所选交易日不一致" };
    }
    return one;
    // ids 是模块级常量
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read.data, read.isError, read.error, date]);
  const at = read.data ? read.dataUpdatedAt : 0, fetching = read.isFetching && read.data !== undefined, failed = read.isError;
  // 同一份内容、同一个状态时对象不变(下游按它做依赖)
  const withFresh = useMemo(() => ({ ...panel, at, fetching, failed }), [panel, at, fetching, failed]);
  return Object.assign(withFresh, { retry }) as Panel<T> & { retry: () => void } & PanelFreshness;
}

/** 等了 ms 毫秒还没等到（key 一换重新计） */
function useOverdue(waiting: boolean, key: string, ms: number): boolean {
  const [late, setLate] = useState("");
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setLate(key), ms);
    return () => window.clearTimeout(timer);
  }, [waiting, key, ms]);
  return waiting && late === key;
}
const readPast = (reads: UseQueryResult<LineDay, Error>[]) =>
  ({ days: reads.map(r => r.data ?? null), pending: reads.map(r => r.isPending && r.fetchStatus !== "idle"), why: reads.map(r => r.error?.message ?? "") });
const NO_DATES: string[] = [];

/**
 * 窗口里的题材线。count = 5 或 10 个交易日，最后一天是复盘日 day（空串 = 还没定日子，不取）；today = 当天的天梯，由调用方取。
 * 前几天的名单没到齐先不摆（并线要看整个窗口的标签，先摆当天的、过一会儿线名和名次又变，看着像在跳）；
 * 等了两秒半还差哪天，就先摆已有的，差的那几列写「还在取」。
 */
function useLines(day: string, count: number, today: Panel<BoardLadderResult>) {
  const enabled = Boolean(day);
  // 订阅只为日历一到跟着重画；值从 getState 现读，和 useReviewDayGuess 估复盘日用的是同一份
  useTradingDayStore(s => s.calendar);
  const calendar = useTradingDayStore.getState().calendar;
  const counted = useMemo(() => enabled ? calendarWindow(day, count, calendar) : NO_DATES, [enabled, day, count, calendar]);
  // 日历没核对到那么早：问后端这几天是哪几天
  const rotation = useMarketPanel<ThemeRotationResult>("shortline_rotation", rotationIds, counted ? undefined : day);
  const extendedRead = useQuery({ ...extendedRotationQuery.options(day), enabled: !counted && count > LINE_DAYS });
  const asked = count > LINE_DAYS && extendedRead.data ? extendedRead.data : rotation;
  const locating = !counted && (rotation.state === "loading" || (count > LINE_DAYS && extendedRead.isPending));
  const dates = useMemo(() => {
    const listed = asked.state === "done" ? asked.result?.rotation.dates : undefined;
    return counted ?? (listed?.at(-1) === day ? listed : locating ? weekdayWindow(day, count) : [day]);
  }, [counted, asked, day, locating, count]);
  const earlier = useMemo(() => dates.filter(d => d !== day), [dates, day]);
  const past = useQueries({ queries: earlier.map(d => lineDayQuery.options(d)), combine: readPast });
  const waiting = today.state === "done" && past.pending.some(Boolean);
  const overdue = useOverdue(waiting, `${day}:${count}`, 2500);
  const ladder = today.state === "done" ? today.result?.ladder ?? null : undefined;
  const ready = enabled && !locating && ladder !== undefined && (!waiting || overdue);
  const book = useMemo(() => {
    if (!ready || ladder === undefined) return null;
    const known = new Map(earlier.map((d, i) => [d, past.days[i]] as const));
    return buildLineBook(dates.map(d => d === day ? lineDayOf(day, ladder) : known.get(d) ?? missingDay(d)));
  }, [ready, ladder, dates, earlier, past.days, day]);
  return { book, dates, earlier, past, locating, calendar };
}

/** 题材页的排行：题材线、矩阵、「重试」；窗口再往前一天的名单空闲时先备好。day 给空串 = 不取 */
export function useLineBook(day: string, count: number) {
  const client = useQueryClient();
  const today = useMarketPanel<BoardLadderResult>("shortline_ladder", ladderIds, day || undefined);
  const { book, dates, earlier, past, locating, calendar } = useLines(day, count, today);

  /** 矩阵读的面板 */
  const matrix = useMemo((): Panel<LineMatrix> => {
    if (!book || today.state !== "done") return LOADING;
    if (!today.result) return { ...today, result: null };
    const ladder = today.result.ladder, why = new Map(earlier.map((d, i) => [d, past.pending[i] ? WAITING : past.why[i]] as const));
    why.set(day, ladder.reason_note || ladder.reason);
    return { ...today, result: lineMatrix(book, today.result.settled, d => why.get(d) || "这天的涨停原因没取到") };
  }, [book, today, earlier, past.pending, past.why, day]);

  /** 重试：当天的让后端重取；前几天只重取没取到的 */
  const retry = () => {
    today.retry();
    void client.refetchQueries({ queryKey: queryKeys.market.theme("line-day"), type: "active", predicate: q => q.state.status === "error" });
  };
  // 往前翻一天，窗口最前面会新进来一天：空闲时先备好，翻的时候不用等
  const next = useMemo(() => book && calendarWindow(dates[0]!, 2, calendar)?.[0], [book, dates, calendar]);
  useEffect(() => next ? whenIdle(() => { void client.prefetchQuery(lineDayQuery.options(next)); }) : undefined, [client, next]);

  const known = useMemo(() => locating ? [day] : dates, [locating, day, dates]);
  return { book, dates: known, matrix, today, retry };
}

/**
 * 复盘页的「当日题材」：取数层那份按单个标签归组的，换成按题材线数的（为什么见 theme_line_tree.ts）。
 * day 给空 = 不取（还没定复盘日、这一页不看今日情绪那几块）。名单还没到齐时照旧算「在取」；天梯没取到就写原因，不拿单个标签的数顶上。
 */
export function useLineThemes(day: string | null | undefined, themes: Panel<ThemesResult>, ladder: Panel<BoardLadderResult>): Panel<ThemesResult> {
  const { book } = useLines(day ?? "", LINE_DAYS, ladder);
  return useMemo(() => lineThemes(themes, ladder, book), [themes, ladder, book]);
}

export function lineThemes(themes: Panel<ThemesResult>, ladder: Panel<BoardLadderResult>, book: LineBook | null): Panel<ThemesResult> {
  const tree = themes.state === "done" ? themes.result?.tree : null;
  if (themes.state !== "done" || !themes.result || !tree?.available) return themes;
  if (ladder.state !== "done") return LOADING;
  const own = ladder.result?.ladder;
  if (!own?.available || own.reason_available === false) {
    const why = own?.reason_note || own?.reason || ladder.why || "连板天梯没取到";
    return { ...themes, result: { ...themes.result, tree: { available: false, reason: `题材线排不出来：${why}` } } };
  }
  return book ? { ...themes, result: { ...themes.result, tree: lineTree(book, own, tree) } } : LOADING;
}
