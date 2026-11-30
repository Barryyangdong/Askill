/**
 * 题材页的取数（题材页信息流和题材看板共用）：轮动矩阵（近 5 / 10 日）、当日题材事件树、所选样本日的事件树和连板天梯、
 * 情绪分数、预期笔记，以及所选题材的明细（成分、涨停原因、趋势）。所选题材由调用方从地址 / 点选里给进来。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { loadNotes } from "@/lib/notes";
import { readRhythm } from "@/components/ReviewSentimentRhythm";
import { readDailyTiers } from "@/lib/dailyReviewData";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { backend } from "@/lib/backend";
import { LOADING, loadBlocks, panelOf, type BlockQuery, type Panel } from "./api";
import { createReviewCache, reviewTtl } from "./reviewCache";
import { ROTATION_CALIBER, type ThemeCell } from "./ThemeRotationPanel";
import type { BoardLadderResult, ThemeRotationResult, ThemesResult } from "./types";
import type { useThemeHistoryMembers } from "./themeHistoryMembers";

const rotationIds = ["rotation"];
const themeIds = ["themes", "firstboard"];
const ladderIds = ["ladder"];
const extendedRotation = createReviewCache<Panel<ThemeRotationResult>>(10);

function readExtendedRotation(day: string, refresh: boolean) {
  return extendedRotation.read(day, refresh, async () => {
    const { envelope, cached, fetched_at } = await backend.fetch("cn_shortline_theme_rotation", {args:{date:day,days:10},refresh});
    const status = envelope.status === "ok" || envelope.status === "partial" ? envelope.status : "failed";
    const panel = panelOf<ThemeRotationResult>({id:"rotation",title:"题材轮动",note:ROTATION_CALIBER,status,envelope:{...envelope},cached,fetched_at});
    if (panel.state !== "done" || panel.result?.date !== day || !panel.result.rotation?.available)
      throw new Error("未取得该日的十日轮动");
    return panel;
  }, panel => reviewTtl(day, panel.state === "done" && panel.status === "ok"));
}

export function useMarketPanel<T extends { date: string }>(query: BlockQuery, ids: string[], date: string | undefined, nonce: number): Panel<T> {
  const [record, setRecord] = useState<{date: string; nonce: number; panel: Panel<T>} | null>(null);
  const lastNonce = useRef(nonce);
  useEffect(() => {
    const refresh = lastNonce.current !== nonce;
    lastNonce.current = nonce;
    if (!date) return;
    let current = true;
    void loadBlocks(query, ids, date, refresh).then(blocks => {
      if (!current) return;
      let panel = blocks[ids[0]!] as Panel<T>;
      if (panel.state === "done" && panel.result && panel.result.date !== date) {
        panel = { ...panel, result: null, status: "missing", why: "数据日期与所选交易日不一致" };
      }
      setRecord({date, nonce, panel});
    });
    return () => { current = false; };
  }, [query, ids, date, nonce]);
  return record?.date === date && record?.nonce === nonce ? record.panel : LOADING;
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

export function useCatalogTrend(entry: ThemeCatalogEntry | undefined, dates: string[], revision: number) {
  const daysKey = dates.join(",");
  const memberKey = entry?.members.map(s => s.code).sort().join(",") ?? "";
  const id = entry?.id;
  const name = entry?.name;
  const signature = JSON.stringify([id, name, daysKey, memberKey, revision]);
  const [result, setResult] = useState<{key: string; series: (number|null)[]; highest: (number|null)[]}>();
  const last = useRef(revision);
  useEffect(() => {
    if (!id) return;
    let active = true;
    const force = last.current !== revision;
    last.current = revision;
    const codes = new Set(memberKey.split(","));
    void Promise.all(daysKey.split(",").map(async date => {
      try {
        const day = await readDailyTiers(date, force);
        if (day.date !== date || day.total == null || (!day.groups.length && day.total > 0)) return null;
        const stocks = day.groups.flatMap(group => group.stocks.filter(stock =>
          id.startsWith("source:东财涨停行业|") ? group.industry === name :
          id.startsWith("source:同花顺涨停题材|") ? stock.tags.includes(name || "") :
          codes.has(normalizeMarketSymbol(stock.symbol) ?? "")));
        const heights = stocks.flatMap(s => s.boards == null ? [] : [s.boards]);
        if (!stocks.length && id.startsWith("source:同花顺涨停题材|") && day.gaps?.length) return null;
        return { count: stocks.length, max: heights.length ? Math.max(...heights) : null };
      } catch { return null; }
    })).then(points => {
      if (active) setResult({key:signature, series: points.map(p => p?.count ?? null), highest:points.map(p => p?.max ?? null)});
    });
    return () => { active = false; };
  }, [id, name, daysKey, memberKey, revision, signature]);
  return result?.key === signature ? result : undefined;
}


export interface ThemeDeskInput {
  day: string; refreshNonce: number;
  longWindow: boolean;
  /** 矩阵没取到时的「重试」次数：只重取轮动 */
  retry: number;
  selectedTheme?: string; selectedThemeId?: string; selectedDate?: string;
  /** 本页点选过、还没写进地址的题材（已按复盘日过滤） */
  local?: { cell: ThemeCell; id?: string };
  managedThemes: ThemeCatalogEntry[];
}

export function useThemeDesk({ day, refreshNonce, longWindow, retry, selectedTheme, selectedThemeId, selectedDate, local, managedThemes }: ThemeDeskInput) {
  const rotation = useMarketPanel<ThemeRotationResult>("shortline_rotation", rotationIds, day, refreshNonce + retry * 1_000_000);
  const [extended,setExtended] = useState<{day:string; revision:number; panel?:Panel<ThemeRotationResult>}>();
  const rotationRefresh = useRef(refreshNonce);
  useEffect(() => {
    if (!longWindow) return;
    let active = true;
    const refresh = rotationRefresh.current !== refreshNonce;
    rotationRefresh.current = refreshNonce;
    void readExtendedRotation(day,refresh).then(panel => { if (active) setExtended({day,revision:refreshNonce,panel}); })
      .catch(() => { if (active) setExtended({day,revision:refreshNonce}); });
    return () => { active = false; };
  },[day,longWindow,refreshNonce]);
  const extendedNow = extended?.day === day && extended.revision === refreshNonce ? extended : undefined;
  const matrix = longWindow ? extendedNow?.panel ?? rotation : rotation;
  const [notes,setNotes] = useState(loadNotes);
  const [market,setMarket] = useState<{date:string; scores:Record<string,number|null>}>();
  const rhythmRefresh=useRef(refreshNonce);
  useEffect(() => {
    let active=true;
    const force=rhythmRefresh.current !== refreshNonce;
    rhythmRefresh.current=refreshNonce;
    void readRhythm(day,force).then(r=>{if(active && r.date===day)setMarket({date:day,scores:Object.fromEntries(r.series.map(p=>[p.date,p.score]))});})
      .catch(()=>{ if(active)setMarket(undefined); });
    return ()=>{active=false;};
  },[day,refreshNonce]);
  const rot = matrix.state === "done" ? matrix.result?.rotation : null;
  const rows = rot?.themes ?? [];
  const dates = rot?.dates?.length ? rot.dates : [day];
  const refThemes = useMarketPanel<ThemesResult>("shortline_themes", themeIds, day, refreshNonce);
  const tree = refThemes.state === "done" && refThemes.result?.tree?.available ? refThemes.result.tree.themes ?? [] : [];
  const names = [...new Set([...rows.map(r => r.tag), ...tree.map(t => t.tag), ...(selectedTheme && !selectedThemeId ? [selectedTheme] : [])])];
  const defaultManaged = !names.length && rotation.state === "done" && refThemes.state === "done" ? managedThemes[0] : undefined;
  const identity = selectedTheme ? selectedThemeId : local ? local.id : defaultManaged?.id;
  const managed = useMemo(() => identity ? managedThemes.find(t => t.id === identity) ?? {id:identity,name:selectedTheme || "",members:[]} : undefined,
    [identity,managedThemes,selectedTheme]);
  const name = managed?.name || selectedTheme || local?.cell.tag || names[0] || "";
  const requestedDate = selectedDate ?? (local?.cell.tag === name ? local.cell.date : undefined);
  const date = requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate <= day ? requestedDate : day;
  const previous = useMarketPanel<ThemesResult>("shortline_themes", themeIds, date === day ? undefined : date, refreshNonce);
  const themes = date === day ? refThemes : previous;
  const ladder = useMarketPanel<BoardLadderResult>("shortline_ladder", ladderIds, date, refreshNonce);
  const busy = rotation.state === "loading" || themes.state === "loading" || ladder.state === "loading";
  const cell = useMemo(() => ({ date, tag:name }), [date, name]);
  const detailProps = useMemo(() => ({ cell, themes, ladder, reviewDay:day, managed }), [cell, themes, ladder, day, managed]);
  const detail = useMemo(() => detailData(detailProps),[detailProps]);
  const catalogTrend = useCatalogTrend(managed, dates, refreshNonce);
  const trend = managed ? catalogTrend : rows.find(r => r.tag === name);
  const index = dates.indexOf(date);
  const status = date === day && trend && "status" in trend ? trend.status : detail.node?.state;
  return {
    rotation, matrix, extendedNow, rot, rows, dates, refThemes, tree, names, identity, managed, name, date, themes, ladder, busy,
    cell, detailProps, detail, trend, index, status, notes, setNotes, scores: market?.date === day ? market.scores : {},
  };
}
export type ThemeDesk = ReturnType<typeof useThemeDesk>;
