/**
 * 题材页的取数（题材页信息流和题材看板共用）：窗口里（近 5 / 10 日）的题材线（themeLineData.ts，复盘页也用）——格局条、
 * 矩阵、强度、目录、明细都读这一份；另取情绪分数、预期笔记。所选题材由调用方从地址 / 点选里给进来。
 */
import { useCallback, useMemo, useState } from "react";
import { useQueries, useQuery, type QueryClient } from "@tanstack/react-query";
import { loadNotes } from "@/lib/notes";
import { rhythmQuery } from "@/components/ReviewSentimentRhythm";
import { dailyTiersQuery } from "@/lib/dailyReviewData";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { shortlinePageQuery, type Panel } from "./api";
import type { ThemeCell } from "./ThemeRotationPanel";
import type { BoardLadderResult, LadderStock, ThemesResult } from "./types";
import { factsOf, factsOfCodes, followOf, lineDayOf, type LineBook, type LineDay, type LineRow } from "../../../../../orchestrator/src/finance/shortline/theme_lines.ts";
import { LINE_DAYS, prefetchLineDays, useLineBook, useMarketPanel } from "./themeLineData";
import { reduceThemeHistory, type ThemeHistoryResult } from "./themeHistoryMembers";
import { mainLine } from "./themeReadings";
import { findExpectation } from "./ThemeDayContext";

const themeIds = ["themes", "firstboard"], ladderIds = ["ladder"];

/** 打开题材页要的公开读数，和 useThemeDesk 同一批查询、同一份缓存：近五日每天的名单、当天的天梯、情绪分数 */
export function prefetchThemeDesk(client: QueryClient, day: string): Promise<unknown> {
  return Promise.all([
    client.prefetchQuery(shortlinePageQuery.options({ query: "shortline_ladder", ids: ladderIds, date: day })),
    prefetchLineDays(client, day),
    client.prefetchQuery(rhythmQuery.options(day)),
  ]);
}

export type ThemeCatalogEntry = { id?: string; name: string; path?: string; description?: string; members: {code: string; name?: string; role?: string}[] };
export type DetailProps = {
  cell: ThemeCell; themes: Panel<ThemesResult>; ladder: Panel<BoardLadderResult>; reviewDay: string;
  managed?: ThemeCatalogEntry;
  /** 这条题材线并进来的涨停原因标签；不给就只认和题材同名的标签 */
  tags?: string[];
};
export type HistoryMembers = ThemeHistoryResult & { loading: boolean };
/** 一只涨停样本。天梯没取到、只能用事件树顶上时，封单、成交额这些没有 */
export type MemberSample = Pick<LadderStock, "code" | "name" | "boards" | "broken_times"> & { label?: string; first_seal: string | null }
  & Partial<Pick<LadderStock, "seal_fund" | "amount" | "float_cap" | "turnover">>;

export function detailData({ cell, themes, ladder, managed, tags }: DetailProps) {
  const own = new Set(tags ?? [cell.tag]);
  const tree = themes.state === "done" && themes.result?.date === cell.date ? themes.result.tree : null;
  const nodes = !managed && tree?.available ? (tree.themes ?? []).filter(t => own.has(t.tag)) : [];
  const book = ladder.state === "done" && ladder.result?.date === cell.date ? ladder.result.ladder : null;
  const stocks = book?.available ? (book.levels ?? []).flatMap(level => level.stocks) : [];
  const reasons = new Map(stocks.map(stock => [stock.code, stock.reason]));
  const byCode = new Map<string, MemberSample>();
  const custom = new Set(managed?.members.map(s => s.code));
  for (const stock of stocks) if (managed ? custom.has(stock.code) : stock.tags?.some(t => own.has(t))) byCode.set(stock.code, stock);
  // 天梯没取到：事件树里列了名字的那几只先顶上
  if (!book?.available) for (const node of nodes) for (const stock of node.members) if (!byCode.has(stock.code)) byCode.set(stock.code, stock);
  const members = [...byCode.values()].sort((a, b) => b.boards - a.boards || (a.first_seal || "99").localeCompare(b.first_seal || "99") || a.code.localeCompare(b.code));
  const all = [...members.map(s => ({code:s.code, name:s.name})), ...(managed?.members ?? []).filter(s => !byCode.has(s.code))];
  return {tree, reasons, byCode, members, all};
}

const EASTMONEY_INDUSTRY = "source:东财涨停行业|";
/** 自建题材 / 来源题材在窗口各日的涨停家数和最高板。行业按那天的分档认（每天的成分不同），其余用窗口里的名单直接数 */
export function useCatalogTrend(entry: ThemeCatalogEntry | undefined, dates: string[], book: LineBook | null) {
  const id = entry?.id, name = entry?.name;
  const industry = Boolean(id?.startsWith(EASTMONEY_INDUSTRY));
  const reads = useQueries({ queries: dates.map(date => ({ ...dailyTiersQuery.options(date), enabled: industry })) });
  if (!entry || !id) return undefined;
  if (industry) {
    if (reads.some(r => r.isPending && r.fetchStatus !== "idle")) return undefined;
    const points = reads.map((read, i) => {
      const day = read.data;
      if (!day || read.isError || day.date !== dates[i] || day.total == null || (!day.groups.length && day.total > 0)) return null;
      const stocks = day.groups.filter(group => group.industry === name).flatMap(group => group.stocks);
      const heights = stocks.flatMap(s => s.boards == null ? [] : [s.boards]);
      return { count: stocks.length, max: heights.length ? Math.max(...heights) : null };
    });
    return { key: id, series: points.map(p => p?.count ?? null), highest: points.map(p => p?.max ?? null) };
  }
  if (!book) return undefined;
  const codes = new Set(entry.members.map(s => normalizeMarketSymbol(s.code) ?? s.code));
  const tags = id.startsWith("source:同花顺涨停题材|") ? book.tagsOf(name || "") ?? [name || ""] : null;
  const points = book.days.map(day => tags ? factsOf(tags, day) : factsOfCodes(codes, day));
  return { key: id, series: points.map(p => p?.count ?? null), highest: points.map(p => p?.count ? p.highest : null) };
}

const NO_ROWS: LineRow[] = [];

export interface ThemeDeskInput {
  day: string;
  longWindow: boolean;
  selectedTheme?: string; selectedThemeId?: string; selectedDate?: string;
  /** 本页点选过、还没写进地址的题材（已按复盘日过滤） */
  local?: { cell: ThemeCell; id?: string };
  managedThemes: ThemeCatalogEntry[];
}

export function useThemeDesk({ day, longWindow, selectedTheme, selectedThemeId, selectedDate, local, managedThemes }: ThemeDeskInput) {
  const { book, dates, matrix, today, retry } = useLineBook(day, longWindow ? 10 : LINE_DAYS);
  const [notes,setNotes] = useState(() => loadNotes());
  const rhythm = useQuery(rhythmQuery.options(day));
  const scores = useMemo(() => rhythm.data?.date === day ? Object.fromEntries(rhythm.data.series.map(p => [p.date, p.score])) : {},
    [rhythm.data, day]);
  const rows = book?.rows ?? NO_ROWS;
  const names = useMemo(() => rows.map(r => r.tag), [rows]);
  // 没指定题材时打开的那条：主线；没有成规模的线就是只数最多的（公司自己的事排在后面）
  const lead = mainLine(rows, book?.days.at(-1)?.total) ?? rows.find(r => !r.event) ?? rows[0];
  const defaultManaged = book && !lead ? managedThemes[0] : undefined;
  const identity = selectedTheme ? selectedThemeId : local ? local.id : defaultManaged?.id;
  const managed = useMemo(() => identity ? managedThemes.find(t => t.id === identity) ?? {id:identity,name:selectedTheme || "",members:[]} : undefined,
    [identity,managedThemes,selectedTheme]);
  const name = managed?.name || selectedTheme || local?.cell.tag || lead?.tag || "";
  const requestedDate = selectedDate ?? (local?.cell.tag === name ? local.cell.date : undefined);
  const date = requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate <= day ? requestedDate : day;
  const previous = useMarketPanel<BoardLadderResult>("shortline_ladder", ladderIds, date === day ? undefined : date);
  const ladder = date === day ? today : previous;
  // 事件树只在这天的天梯没取到时才要：里面列了名字的几只先顶上名单
  const themes = useMarketPanel<ThemesResult>("shortline_themes", themeIds, ladder.state === "done" && !ladder.result?.ladder?.available ? date : undefined);
  const busy = !book || ladder.state === "loading";
  const tags = useMemo(() => managed ? undefined : book?.tagsOf(name) ?? [name], [managed, book, name]);
  const cell = useMemo(() => ({ date, tag:name }), [date, name]);
  const detailProps = useMemo((): DetailProps => ({ cell, themes, ladder, reviewDay:day, managed, tags }), [cell, themes, ladder, day, managed, tags]);
  const detail = useMemo(() => detailData(detailProps),[detailProps]);
  const catalogTrend = useCatalogTrend(managed, dates, book);
  const row = useMemo(() => managed ? undefined : book?.all.find(r => r.tag === name), [managed, book, name]);
  const trend = managed ? catalogTrend : row;
  const index = dates.indexOf(date);
  const status = managed || !book ? undefined : date === day ? row?.status : book.statusAt(name, date);

  // 样本日这条线的事实、和它前一个交易日的票今天怎样
  const reading = useMemo(() => {
    const result = ladder.state === "done" && ladder.result?.date === date ? ladder.result : null;
    if (!result) return { facts: null, total: null, follow: null, fresh: null };
    const codes = new Set(managed?.members.map(s => normalizeMarketSymbol(s.code) ?? s.code));
    const read = (d: LineDay | undefined) => managed ? factsOfCodes(codes, d) : factsOf(tags ?? [], d);
    const line = lineDayOf(date, result.ladder), before = index > 0 ? book?.days[index - 1] : undefined;
    const earlier = before && before.date === result.prev_date ? read(before) : null;
    const facts = read(line), held = new Set(earlier?.codes);
    return { facts, total: line.available ? line.total : null, follow: earlier ? followOf(earlier.codes, before!.date, result.ladder) : null,
      fresh: facts && earlier ? facts.codes.filter(code => !held.has(code)).length : null };
  }, [ladder, date, managed, tags, index, book]);
  const branches = useMemo(() => managed ? [] : book?.branches(name, date) ?? [], [managed, book, name, date]);
  /** 这个名字并在哪条线里（「人形机器人」在「机器人」里；「减速器」当天的票全在「机器人」里） */
  const within = managed ? null : book?.parentOf(name) ?? row?.inside ?? null;
  /** 排行里亮哪一条：选中的是并进别的线的写法时，亮它所在的那条线 */
  const marked = identity ? undefined : within && !rows.some(r => r.tag === name) ? within : name;
  /** 窗口里没有这个叫法时，相近的线 */
  const near = useMemo(() => !managed && book && name && !book.tagsOf(name) ? { names: book.near(name) } : null, [managed, book, name]);
  const history = useMemo((): HistoryMembers => book && !managed
    ? { ...reduceThemeHistory(tags ?? [], book.days.filter(d => d.date <= date)), loading: false }
    : { members: [], missingDays: [], availableDays: [], loading: !managed }, [book, managed, tags, date]);
  /** 某条线某天写过的预期（并进来的标签名下写的也算） */
  const expectationOf = useCallback((tag: string, d: string, id?: string) => findExpectation(notes, tag, d, id, book?.tagsOf(tag) ?? undefined)?.content, [notes, book]);
  return {
    matrix, book, rows, dates, names, identity, managed, name, date, themes, ladder, busy,
    cell, detailProps, detail, trend, index, status, notes, setNotes, scores,
    ...reading, branches, within, marked, near, history, tags, expectationOf,
    /** 矩阵没取到时的「重试」 */
    retryRotation: retry,
  };
}
export type ThemeDesk = ReturnType<typeof useThemeDesk>;
