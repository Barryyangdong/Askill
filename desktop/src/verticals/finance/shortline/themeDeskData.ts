/**
 * 题材页的取数（题材页信息流和题材看板共用）：轮动矩阵（近 5 / 10 日）、当日题材事件树、所选样本日的事件树和连板天梯、
 * 情绪分数、预期笔记，以及所选题材的明细（成分、涨停原因、趋势）。所选题材由调用方从地址 / 点选里给进来。
 */
import { useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { loadNotes } from "@/lib/notes";
import { rhythmQuery } from "@/components/ReviewSentimentRhythm";
import { dailyTiersQuery } from "@/lib/dailyReviewData";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { backend, withSignal } from "@/lib/backend";
import { cachedQuery, refreshQueries, reviewTtl } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { LOADING, blocksFailed, blocksOf, panelOf, shortlinePageQuery, type BlockQuery, type Panel } from "./api";
import { ROTATION_CALIBER, type ThemeCell } from "./ThemeRotationPanel";
import type { BoardLadderResult, ThemeRotationResult, ThemesResult } from "./types";
import type { useThemeHistoryMembers } from "./themeHistoryMembers";

const rotationIds = ["rotation"];
const themeIds = ["themes", "firstboard"];
const ladderIds = ["ladder"];
/** 十日轮动：收稳的历史日 30 分钟，当天或不完整 1 分钟 */
const extendedRotationQuery = cachedQuery<Panel<ThemeRotationResult>, string>({
  key: day => queryKeys.market.theme("rotation-10", day),
  id: day => day,
  fetch: async (day, { signal, refresh }) => {
    const { envelope, cached, fetched_at } = await withSignal(signal, () => backend.fetch("cn_shortline_theme_rotation", {args:{date:day,days:10},refresh}));
    const status = envelope.status === "ok" || envelope.status === "partial" ? envelope.status : "failed";
    const panel = panelOf<ThemeRotationResult>({id:"rotation",title:"题材轮动",note:ROTATION_CALIBER,status,envelope:{...envelope},cached,fetched_at});
    if (panel.state !== "done" || panel.result?.date !== day || !panel.result.rotation?.available)
      throw new Error("未取得该日的十日轮动");
    return panel;
  },
  ttl: (panel, day) => reviewTtl(day, panel.state === "done" && panel.status === "ok"),
});

/** 情绪复盘页的一组块（轮动 / 题材 / 天梯），按日取；日期对不上的结果作废 */
/** 这一块手上内容的新鲜度(给面板标题行的 Freshness) */
export type PanelFreshness = { at: number; fetching: boolean; failed: boolean };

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

export type ThemeCatalogEntry = { id?: string; name: string; path?: string; description?: string; members: {code: string; name?: string; role?: string}[] };
export type DetailProps = {
  cell: ThemeCell; themes: Panel<ThemesResult>; ladder: Panel<BoardLadderResult>; reviewDay: string;
  managed?: ThemeCatalogEntry; linked?: boolean;
};
export type HistoryMembers = ReturnType<typeof useThemeHistoryMembers>;

export function detailData({ cell, themes, ladder, managed }: DetailProps) {
  const tree = themes.state === "done" && themes.result?.date === cell.date ? themes.result.tree : null;
  const node = !managed && tree?.available ? tree.themes?.find(t => t.tag === cell.tag) : null;
  const book = ladder.state === "done" && ladder.result?.date === cell.date ? ladder.result.ladder : null;
  const levels = book?.available ? book.levels ?? [] : [];
  const stocks = levels.flatMap(level => level.stocks);
  const reasons = new Map(stocks.map(stock => [stock.code, stock.reason]));
  const byCode = new Map((node?.members ?? []).map(stock => [stock.code, stock]));
  const custom = new Set(managed?.members.map(s => s.code));
  for (const stock of stocks) {
    if ((managed ? custom.has(stock.code) : stock.tags?.includes(cell.tag)) && !byCode.has(stock.code)) byCode.set(stock.code, stock);
  }
  const members = [...byCode.values()].sort((a, b) => b.boards - a.boards || a.code.localeCompare(b.code));
  const all = [...members.map(s => ({code:s.code, name:s.name})), ...(managed?.members ?? []).filter(s => !byCode.has(s.code))];
  return {tree, node, reasons, byCode, members, all};
}

/** 自建题材 / 来源题材在矩阵各日的涨停家数和最高板：逐日读涨停分档（同一份查询，和复盘页共用） */
export function useCatalogTrend(entry: ThemeCatalogEntry | undefined, dates: string[]) {
  const memberKey = entry?.members.map(s => s.code).sort().join(",") ?? "";
  const id = entry?.id;
  const name = entry?.name;
  const reads = useQueries({ queries: dates.map(date => ({ ...dailyTiersQuery.options(date), enabled: Boolean(id) })) });
  if (!id || reads.some(r => r.isPending && r.fetchStatus !== "idle")) return undefined;
  const codes = new Set(memberKey.split(","));
  const points = reads.map((read, i) => {
    const date = dates[i]!;
    const day = read.data;
    if (!day || read.isError || day.date !== date || day.total == null || (!day.groups.length && day.total > 0)) return null;
    const stocks = day.groups.flatMap(group => group.stocks.filter(stock =>
      id.startsWith("source:东财涨停行业|") ? group.industry === name :
      id.startsWith("source:同花顺涨停题材|") ? stock.tags.includes(name || "") :
      codes.has(normalizeMarketSymbol(stock.symbol) ?? "")));
    const heights = stocks.flatMap(s => s.boards == null ? [] : [s.boards]);
    if (!stocks.length && id.startsWith("source:同花顺涨停题材|") && day.gaps?.length) return null;
    return { count: stocks.length, max: heights.length ? Math.max(...heights) : null };
  });
  return { key: id, series: points.map(p => p?.count ?? null), highest: points.map(p => p?.max ?? null) };
}


export interface ThemeDeskInput {
  day: string;
  longWindow: boolean;
  selectedTheme?: string; selectedThemeId?: string; selectedDate?: string;
  /** 本页点选过、还没写进地址的题材（已按复盘日过滤） */
  local?: { cell: ThemeCell; id?: string };
  managedThemes: ThemeCatalogEntry[];
}

export function useThemeDesk({ day, longWindow, selectedTheme, selectedThemeId, selectedDate, local, managedThemes }: ThemeDeskInput) {
  const rotation = useMarketPanel<ThemeRotationResult>("shortline_rotation", rotationIds, day);
  const extendedRead = useQuery({ ...extendedRotationQuery.options(day), enabled: longWindow });
  // 十日轮动取完（成功或失败）才算有结果；失败时 panel 为空，矩阵退回五日
  const extendedNow = longWindow && (extendedRead.isSuccess || extendedRead.isError)
    ? { day, panel: extendedRead.isError ? undefined : extendedRead.data } : undefined;
  const matrix = longWindow ? extendedNow?.panel ?? rotation : rotation;
  const [notes,setNotes] = useState(() => loadNotes());
  const rhythm = useQuery(rhythmQuery.options(day));
  const scores = useMemo(() => rhythm.data?.date === day ? Object.fromEntries(rhythm.data.series.map(p => [p.date, p.score])) : {},
    [rhythm.data, day]);
  const rot = matrix.state === "done" ? matrix.result?.rotation : null;
  const rows = rot?.themes ?? [];
  const dates = rot?.dates?.length ? rot.dates : [day];
  const refThemes = useMarketPanel<ThemesResult>("shortline_themes", themeIds, day);
  const tree = refThemes.state === "done" && refThemes.result?.tree?.available ? refThemes.result.tree.themes ?? [] : [];
  const names = [...new Set([...rows.map(r => r.tag), ...tree.map(t => t.tag), ...(selectedTheme && !selectedThemeId ? [selectedTheme] : [])])];
  const defaultManaged = !names.length && rotation.state === "done" && refThemes.state === "done" ? managedThemes[0] : undefined;
  const identity = selectedTheme ? selectedThemeId : local ? local.id : defaultManaged?.id;
  const managed = useMemo(() => identity ? managedThemes.find(t => t.id === identity) ?? {id:identity,name:selectedTheme || "",members:[]} : undefined,
    [identity,managedThemes,selectedTheme]);
  const name = managed?.name || selectedTheme || local?.cell.tag || names[0] || "";
  const requestedDate = selectedDate ?? (local?.cell.tag === name ? local.cell.date : undefined);
  const date = requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate <= day ? requestedDate : day;
  const previous = useMarketPanel<ThemesResult>("shortline_themes", themeIds, date === day ? undefined : date);
  const themes = date === day ? refThemes : previous;
  const ladder = useMarketPanel<BoardLadderResult>("shortline_ladder", ladderIds, date);
  const busy = rotation.state === "loading" || themes.state === "loading" || ladder.state === "loading";
  const cell = useMemo(() => ({ date, tag:name }), [date, name]);
  const detailProps = useMemo(() => ({ cell, themes, ladder, reviewDay:day, managed }), [cell, themes, ladder, day, managed]);
  const detail = useMemo(() => detailData(detailProps),[detailProps]);
  const catalogTrend = useCatalogTrend(managed, dates);
  const trend = managed ? catalogTrend : rows.find(r => r.tag === name);
  const index = dates.indexOf(date);
  const status = date === day && trend && "status" in trend ? trend.status : detail.node?.state;
  return {
    rotation, matrix, extendedNow, rot, rows, dates, refThemes, tree, names, identity, managed, name, date, themes, ladder, busy,
    cell, detailProps, detail, trend, index, status, notes, setNotes, scores,
    /** 矩阵没取到时的「重试」：只重取轮动这一块 */
    retryRotation: rotation.retry,
  };
}
export type ThemeDesk = ReturnType<typeof useThemeDesk>;
