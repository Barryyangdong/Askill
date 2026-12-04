/**
 * 盯盘 · 题材这一组面板的读数：全部题材（一级 / 二级）、题材资金流向、实时题材天梯、龙头模式、今日 / 大盘风向标、开仓管理读数、竞价榜，
 * 以及点开一个题材或一只票时的成分股、分时、日 K、分钟资金流。
 *
 * 做法和 watch_board.ts 一样：页面的轮询（`POST {action:"poll"}`）**不等取数**，各块到点了在后台取，立刻返回手上的；
 * 取不到留着上一次的并标原因，从没取到只写原因、不出 0；非交易时段写明下面是什么时候的读数。
 *
 * | 块 | 来源 | 交易时段多久一次 |
 * |---|---|---|
 * | 题材名单 | 腾讯板块（theme_universe.ts），每个交易日收盘后取一次并落盘 | 每天一次 |
 * | 全部题材、天梯、龙头、风向标、开仓读数 | 名单 × 全市场扫描的报价（腾讯，30 秒一轮）聚合；连板数与首封时间用题材涨停那一块的涨停池 | 跟着扫描 |
 * | 逐日历史（近 10 个交易日） | 回测面板 `tactics/panel/` 和本机收盘记录 `shortline/theme-days/`，按今天的名单回算 | 每天一次 |
 * | 题材资金流向 | 腾讯板块榜 tx_board_rank（可切东财 em_board_fund_flow、新浪 sina_board_flow） | 30 秒 |
 * | 资金流折线 | tx_board_series（净流入、净流出前几个题材的逐分钟主力净流入） | 60 秒 |
 * | 指数 | tx_quotes_batch | 15 秒 |
 * | 竞价榜 | 全市场扫描（见 watch_auction.ts） | 跟着扫描，09:25 定格 |
 *
 * 落盘（都在 `<数据根>/shortline/` 下，只由「主进程」写：持续监测在后台进程里跑时是它，否则是本机 API 进程）：
 * `theme-minutes/<日>.json` 题材分时（每分钟一个加权涨跌幅）、`theme-days/<日>.json` 收盘记录、`gate/<日>.json` 10:30 / 14:30 的判定、
 * `auction/<日>.json` 竞价榜、`watch-events/<日>.jsonl` 事件、`replay/<日>.jsonl` 回放帧。
 *
 * 这里没有任何持仓、成交、金额；持仓管理在 watch_positions.ts，只在本机算。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { ServiceError, fetchEndpoint, ledgerSnapshot, type ServiceContext } from "../../service.ts";
import { failedNote, rowsOf } from "../schedule.ts";
import { roundTo } from "./history.ts";
import { marketQuotes, marketScanMeta, type MarketQuote } from "./market_scan.ts";
import { monitorLoopElsewhere, writePrivateJson } from "./monitor_state.ts";
import { gateRead, type GateReadings, type GateRead } from "./open_gate.ts";
import {
  aggregateThemes, divergentThemes, limitStateOf, mainThemeOf, symbolOf, mainlineOf, marketBreadth, quoteMap, rolesOf, strongestThemes, themeDayCount, themeHistory, themeMembers, todays, withGrades,
  type DayRow, type LadderInfo, type LimitState, type MarketBreadth, type PanelDay, type QuoteMap, type ThemeDay, type ThemeMembers, type ThemeStat,
} from "./theme_calc.ts";
import { kickUniverse, latestUniverse, resultOf, universeBuilding, universeError, type RankResult, type ThemeDef, type Universe } from "./theme_universe.ts";
import { auctionCandidates, auctionFixed, auctionMatching, auctionRebuilt, readAuction, saveAuction, BASIS_FIXED, BASIS_MATCHING, type AuctionData } from "./watch_auction.ts";
import {
  IDLE_EVERY_MS, LUNCH_EVERY_MS, block, boardLadders, drive, shortlineWatchBoard, slot, wantSettledLadder,
  type BoardBlock, type BoardDeps, type LadderDay, type RankRow, type RanksData, type Slot, type WatchBoardView,
} from "./watch_board.ts";
import { watchConfig, type WatchConfig } from "./watch_config.ts";
import { appendEvents, detectEvents, newEventState, type EventSnap, type EventState } from "./watch_events.ts";
import { appendFrame, REPLAY_START, type ReplayBlock, type ReplayFrame, type ReplayThemeRow } from "./watch_replay.ts";
import { myStocks, wquotesOf, type Phase, type WQuote } from "./watch.ts";

export const RANK_EVERY_MS = 30_000;
export const INDEX_EVERY_MS = 15_000;
export const SERIES_EVERY_MS = 60_000;
export const ALT_FLOW_EVERY_MS = 60_000;
export const THEMES_POLL_MS = 15_000;
export const THEMES_LIMIT = 300;
export const INDICES: readonly { symbol: string; code: string; name: string }[] = [
  { symbol: "sh000001", code: "000001", name: "上证指数" }, { symbol: "sz399001", code: "399001", name: "深证成指" }, { symbol: "sz399006", code: "399006", name: "创业板指" },
  { symbol: "sh000688", code: "000688", name: "科创50" }, { symbol: "sh000300", code: "000300", name: "沪深300" }, { symbol: "bj899050", code: "899050", name: "北证50" },
];
export const THEMES_SOURCE = "腾讯板块（名单、板块榜、板块序列）、全市场扫描（腾讯报价）、东财涨停池、回测面板与本机收盘记录；资金流可切东财 / 新浪";

// ---------------------------------------------------------------- 形状

export interface UniverseInfo { date: string | null; built_at: string | null; counts: Universe["counts"] | null; building: boolean; stale: boolean; reason: string | null; rule: string | null; source: string | null }
export interface ThemesData { date: string; scanned_at: string; sample: number; total: { level1: number; level2: number }; level1: ThemeStat[]; level2: ThemeStat[]; truncated: boolean; notes: string[] }

export type FlowSource = "tencent" | "eastmoney" | "sina";
export interface FlowRow { code: string; name: string; level: 1 | 2 | null; pct: number | null; net_yuan: number | null; in_yuan: number | null; out_yuan: number | null; amount_yuan: number | null }
export interface FlowSeries { date: string; codes: string[]; points: Record<string, { time: string; net_yuan: number }[]>; note: string }
export interface FlowData {
  source: FlowSource; source_label: string;
  /** 这个源的「净额」是什么口径 */
  basis: string;
  date: string | null;
  net_in: FlowRow[]; net_out: FlowRow[]; amount: FlowRow[]; total: number;
  series: FlowSeries | null; series_reason: string | null;
  sources: { id: FlowSource; label: string; basis: string }[];
}

export interface LadderRow {
  code: string; name: string; kind: string; parent_name: string | null;
  /** 和 dates 对齐：每天 [等级, 涨停家数, 最高连板] */
  history: [number, number, number][];
  today: { grade: number; label: string; limit_up: number; limit_down: number; highest: number; persist: number; pct: number | null } | null;
  /** 今日等级 − 上一交易日等级 */
  change: number | null;
}
export interface ThemeLadderData { dates: string[]; today: string; settled: boolean; rows: LadderRow[]; rule: string; notes: string[] }

export interface Leader { code: string; name: string; roles: string[]; facts: string[]; boards: number; first_seal: string | null; pct: number | null; limit: "up" | "down" | null }
export interface DragonTheme {
  code: string; name: string; grade: number; grade_label: string; limit_up: number; limit_down: number; pct: number | null;
  /** 盘中才进入涨停家数前几名（开盘后 new_theme_after 之前就在的不算） */
  new_entry: boolean; entered_at: string | null;
  leaders: Leader[];
  /** 涨停梯队：按连板数从高到低 */
  tiers: { boards: number; stocks: { code: string; name: string; first_seal: string | null; pct: number | null }[] }[];
}
export interface DragonData {
  prev: { date: string; themes: { code: string; name: string; limit_up: number; highest: number; grade: number; leaders: (Leader & { prev_pct: number | null })[] }[] } | null;
  prev_reason: string | null;
  today: { date: string; themes: DragonTheme[] };
  notes: string[];
}

export interface VaneThemeRow { code: string; name: string; pct: number | null; limit_up: number; limit_down: number; up: number; down: number; priced: number; grade: number; pullback_pct: number | null; leaders: Leader[] }
export interface TodayVaneData {
  strongest: (VaneThemeRow & { rank_limit_up: number; rank_pct: number })[];
  divergent: (VaneThemeRow & { divergence: number })[];
  divergent_base_date: string | null; divergent_reason: string | null;
  market: { indices: { symbol: string; name: string; price: number | null; pct: number | null }[]; indices_reason: string | null;
    weights: { code: string; name: string; pct: number | null; float_cap_yi: number; limit_up: number; limit_down: number; up_ratio: number | null }[] };
}

export interface FrozenGate { slot: "morning" | "closing"; target: string; clock: string; at: string; late: boolean; read: GateRead }
export interface GateData {
  read: GateRead;
  morning: FrozenGate | null; morning_reason: string | null;
  closing: FrozenGate | null; closing_reason: string | null;
  breadth: MarketBreadth;
  strongest: { code: string; name: string; pct: number | null; pullback_pct: number | null; limit_up: number; limit_down: number } | null;
  divergent: { code: string; name: string; pct: number | null; pullback_pct: number | null; limit_up: number; limit_down: number; divergence: number } | null;
  /** 昨日涨停股今天：平均涨跌幅、涨跌幅中位数（= 开仓读数里的昨日涨停溢价，不含 ST）、此刻仍在涨停价的占比（= 连板晋级率，不含 ST）、下跌占比、相对日内高点的平均回落 */
  prev_limit_up: { date: string; count: number; priced: number; avg_pct: number | null; median_pct: number | null; promote_rate: number | null; down_share: number | null; pullback_pct: number | null } | null;
  mainline: { code: string; name: string; grade: number; limit_up: number; pct: number | null }[];
  notes: string[];
}

export type ThemesPart = "themes" | "flow" | "ladder" | "dragon" | "vane" | "gate" | "auction";
export const THEMES_PARTS: readonly ThemesPart[] = ["themes", "flow", "ladder", "dragon", "vane", "gate", "auction"];
export interface WatchThemesView {
  date: string; clock: string; phase: Phase; trading_day: boolean | null; quote_day: string | null; session: boolean;
  poll_ms: number; updating: boolean;
  universe: UniverseInfo;
  /** 没要的块是 null（见 parts） */
  themes: BoardBlock<ThemesData> | null;
  flow: BoardBlock<FlowData> | null;
  ladder: BoardBlock<ThemeLadderData> | null;
  dragon: BoardBlock<DragonData> | null;
  vane: BoardBlock<TodayVaneData> | null;
  gate: BoardBlock<GateData> | null;
  auction: BoardBlock<AuctionData> | null;
  source: string;
}

export interface MinutePointPct { time: string; pct: number | null; price?: number | null; avg?: number | null }
export interface DetailSeries { date: string; source: string; points: MinutePointPct[] }
export interface ThemeDetail {
  kind: "theme"; code: string; name: string; stat: ThemeStat | null; def: { kind: string; level: number; parent: string | null; parent_name: string | null; parent_overlap: number | null; cross: boolean; members: number };
  members: ThemeMembers | null; members_reason: string | null;
  minute: DetailSeries | null; minute_reason: string | null;
  kline: { bars: { date: string; open: number; close: number; high: number; low: number; volume: number | null }[]; source: string } | null; kline_reason: string | null;
  fund: { date: string; points: { time: string; main_net_yuan: number | null; super_net_yuan: number | null; big_net_yuan: number | null }[]; basis: string } | null; fund_reason: string | null;
  history: ThemeDay[];
}
export interface StockDetail {
  kind: "stock"; code: string; name: string;
  quote: { price: number | null; pct: number | null; open: number | null; high: number | null; low: number | null; last_close: number | null; amount_yuan: number | null; limit: "up" | "down" | null; quote_time: string } | null;
  themes: { code: string; name: string; level: number; grade: number | null; grade_label: string | null; pct: number | null; limit_up: number | null; limit_down: number | null }[];
  minute: DetailSeries | null; minute_reason: string | null;
  kline: ThemeDetail["kline"]; kline_reason: string | null;
  fund: ThemeDetail["fund"]; fund_reason: string | null;
}

// ---------------------------------------------------------------- 逐日历史：回测面板 + 本机收盘记录

const dayCache = new Map<string, PanelDay | null>();
const panelDir = (dataRoot: string) => path.join(dataRoot, "tactics", "panel");
const dayRecordFile = (dataRoot: string, date: string) => path.join(dataRoot, "shortline", "theme-days", `${date}.json`);

function listDir(dir: string): string[] { try { return fs.readdirSync(dir); } catch { return []; } }
function historyDates(dataRoot: string): string[] {
  const out = new Set<string>();
  for (const y of listDir(panelDir(dataRoot))) if (/^\d{4}$/.test(y)) for (const f of listDir(path.join(panelDir(dataRoot), y))) { const m = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(f); if (m) out.add(m[1]!); }
  for (const f of listDir(path.dirname(dayRecordFile(dataRoot, "x")))) { const m = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(f); if (m) out.add(m[1]!); }
  return [...out].sort();
}

function readDayRecord(dataRoot: string, date: string): PanelDay | null {
  try {
    const j = JSON.parse(fs.readFileSync(dayRecordFile(dataRoot, date), "utf8")) as { date?: string; rows?: Record<string, [number, number, number, number | null, string | null]> };
    if (j.date !== date || !j.rows) return null;
    return { date, rows: new Map(Object.entries(j.rows).map(([s, r]) => [s, { zt: r[0] === 1, dt: r[1] === 1, boards: r[2] ?? 0, pct: r[3] ?? null, first_seal: r[4] ?? null }])) };
  } catch { return null; }
}
function readPanelDay(dataRoot: string, date: string): PanelDay | null {
  try {
    const raw = zlib.gunzipSync(fs.readFileSync(path.join(panelDir(dataRoot), date.slice(0, 4), `${date}.json.gz`))).toString("utf8");
    const j = JSON.parse(raw) as { date?: string; cols?: string[]; rows?: unknown[][] };
    if (j.date !== date || !Array.isArray(j.cols) || !Array.isArray(j.rows)) return null;
    const ix = (n: string) => j.cols!.indexOf(n);
    const [code, mkt, pc, c, zt, dt, lb, seal] = [ix("code"), ix("mkt"), ix("pc"), ix("c"), ix("zt"), ix("dt"), ix("lb"), ix("first_seal")];
    if ([code, mkt, pc, c, zt, dt].some((i) => i < 0)) return null;
    const rows = new Map<string, DayRow>();
    for (const r of j.rows) {
      const sym = `${String(r[mkt])}${String(r[code])}`;
      if (!/^(?:sh|sz|bj)\d{6}$/.test(sym)) continue;
      const p = Number(r[pc]), cl = Number(r[c]), isZt = r[zt] === true;
      const boards = lb >= 0 && typeof r[lb] === "number" && (r[lb] as number) > 0 ? (r[lb] as number) : isZt ? 1 : 0;
      rows.set(sym, { zt: isZt, dt: r[dt] === true, boards, pct: p > 0 && cl > 0 ? (cl / p - 1) * 100 : null, first_seal: seal >= 0 && typeof r[seal] === "string" ? (r[seal] as string) : null });
    }
    return rows.size ? { date, rows } : null;
  } catch { return null; }
}
/** quoteDay 之前最近 n 个有记录的交易日（升序）。本机收盘记录优先，没有再读回测面板 */
export function historyDays(ctx: Pick<ServiceContext, "dataRoot">, before: string, n: number): PanelDay[] {
  const dates = historyDates(ctx.dataRoot).filter((d) => d < before).slice(-n);
  const out: PanelDay[] = [];
  for (const d of dates) {
    const key = `${ctx.dataRoot}|${d}`;
    if (!dayCache.has(key)) {
      dayCache.set(key, readDayRecord(ctx.dataRoot, d) ?? readPanelDay(ctx.dataRoot, d));
      if (dayCache.size > 40) dayCache.delete(dayCache.keys().next().value!);
    }
    const day = dayCache.get(key);
    if (day) out.push(day);
  }
  return out;
}

// ---------------------------------------------------------------- 状态

type Fetch = NonNullable<BoardDeps["fetch"]>;
export interface ThemesDeps extends BoardDeps {
  /** 盯盘四个面板那一份（涨跌分布、题材涨停、综合排名）；测试里换成固定的 */
  board?: (ctx: ServiceContext, drive: boolean, signal: AbortSignal) => Promise<WatchBoardView>;
  ladders?: (ctx: ServiceContext) => { today: LadderDay | null; get(date: string): LadderDay | null };
  history?: (ctx: ServiceContext, before: string, n: number) => PanelDay[];
  /** 这个进程负不负责落盘（分时、事件、回放帧、定格）。默认：持续监测没在别的进程里跑就负责 */
  owner?: (ctx: ServiceContext) => boolean;
  universe?: (ctx: ServiceContext, onOrBefore: string) => Universe | null;
  /** 行情池里有哪些票（自选、持有）；默认读台账 */
  pool?: (ctx: ServiceContext) => FrameExtras["pool"];
}

interface AltFlow { date: string | null; rows: FlowRow[] }
interface SeriesRaw { date: string; by: Map<string, { time: string; net_yuan: number }[]> }
interface PrevPool { date: string; strongest: string[]; themes: { def: ThemeDef; limit_up: number; highest: number; grade: number; leaders: { code: string; name: string; roles: string[]; facts: string[]; boards: number; first_seal: string | null; prev_pct: number | null }[] }[] }
interface Hist { key: string; days: PanelDay[]; byTheme: Map<string, ThemeDay[]>; recent: Map<string, number>; prevDay: PanelDay | null; pool: PrevPool | null }
interface Calc {
  stamp: string; day: string; scannedAt: string; u: Universe; qmap: Map<string, MarketQuote>; ladder: Map<string, LadderInfo> | null;
  stats: ThemeStat[]; byCode: Map<string, ThemeStat>; breadth: MarketBreadth;
  strongest: ReturnType<typeof strongestThemes<ThemeStat>>; divergent: ReturnType<typeof divergentThemes<ThemeStat>>; mainline: ThemeStat[];
}
interface Minutes { day: string; times: string[]; series: Map<string, (number | null)[]>; dirtyAt: number; savedAt: number }
interface State {
  rank: Slot<RankResult>; em: Slot<AltFlow>; sina: Slot<AltFlow>; idx: Slot<Map<string, WQuote>>; series: Slot<SeriesRaw>;
  altAsked: Record<"eastmoney" | "sina", number>;
  hist: Hist | null; calc: Calc | null; minutes: Minutes | null;
  events: { day: string; st: EventState };
  entered: { day: string; at: Map<string, string>; seen: Set<string>; primed: boolean };
  frameAt: string; recordDay: string; sealAt: string;
  defsBy: { key: string; by: Map<string, ThemeDef>; ofStock: Map<string, string[]> } | null;
  auctionInflight: Promise<void> | null; auctionTriedAt: number;
}
const states = new Map<string, State>();
const stateOf = (ctx: ServiceContext): State => {
  let st = states.get(ctx.dataRoot);
  if (!st) {
    st = { rank: slot(), em: slot(), sina: slot(), idx: slot(), series: slot(), altAsked: { eastmoney: 0, sina: 0 }, hist: null, calc: null, minutes: null,
      events: { day: "", st: newEventState() }, entered: { day: "", at: new Map(), seen: new Set(), primed: false }, frameAt: "", recordDay: "", sealAt: "", defsBy: null,
      auctionInflight: null, auctionTriedAt: 0 };
    states.set(ctx.dataRoot, st);
  }
  return st;
};
/** 测试用 */
export function resetWatchThemes(): void { states.clear(); dayCache.clear(); }
export async function settleWatchThemes(ctx: ServiceContext): Promise<void> {
  const st = states.get(ctx.dataRoot);
  if (!st) return;
  for (let i = 0; i < 6; i++) {
    const pending = [st.rank.inflight, st.em.inflight, st.sina.inflight, st.idx.inflight, st.series.inflight, st.auctionInflight].filter(Boolean);
    if (!pending.length) return;
    await Promise.all(pending);
  }
}

const failed = (env: unknown) => !env || typeof env !== "object" || (env as { status?: unknown }).status === "failed";
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const wan = (v: number | null) => (v === null ? null : Math.round(v * 1e4));
const defsOf = (st: State, u: Universe) => {
  if (st.defsBy?.key !== u.built_at) {
    const ofStock = new Map<string, string[]>();
    for (const t of u.themes) for (const m of t.members) { const a = ofStock.get(m); if (a) a.push(t.code); else ofStock.set(m, [t.code]); }
    st.defsBy = { key: u.built_at, by: new Map(u.themes.map((t) => [t.code, t])), ofStock };
  }
  return st.defsBy;
};

// ---------------------------------------------------------------- 取数

async function loadRank(ctx: ServiceContext, quoteDay: string, fetch: Fetch, signal: AbortSignal): Promise<{ data: RankResult } | { none: string }> {
  const r = await fetch(ctx, { endpoint: "tx_board_rank", args: { board_type: "all" }, consistency: { mode: "fresh" }, signal });
  const res = resultOf<RankResult>(r.envelope);
  if (failed(r.envelope) || !res?.boards?.length) throw new Error(failedNote(r.envelope) || "腾讯板块榜没取到");
  const d = /^\d{14}$/.test(res.source_time ?? "") ? `${res.source_time.slice(0, 4)}-${res.source_time.slice(4, 6)}-${res.source_time.slice(6, 8)}` : "";
  if (!d) return { none: "板块行情时间没取到，不知道这份资金流是哪天的，先不用" };
  if (d !== quoteDay) return { none: `源站给的是 ${d} 的板块资金流，不是 ${quoteDay} 的，先不用` };
  return { data: res };
}

async function loadAltFlow(ctx: ServiceContext, source: "eastmoney" | "sina", fetch: Fetch, signal: AbortSignal): Promise<{ data: AltFlow } | { none: string }> {
  const rows: FlowRow[] = [];
  // 这两个源不给数据日期（取数层记的是取数那天）：date 留空，不拿取数日冒充
  const date: string | null = null;
  const errors: string[] = [];
  for (const board_type of ["concept", "industry"]) {
    const r = await fetch(ctx, source === "eastmoney"
      ? { endpoint: "em_board_fund_flow", args: { board_type, period: "today", top_n: 500 }, consistency: { mode: "fresh" }, signal }
      : { endpoint: "sina_board_flow", args: { board_type }, consistency: { mode: "fresh" }, signal });
    if (failed(r.envelope)) { errors.push(failedNote(r.envelope) || `${board_type} 没取到`); continue; }
    for (const row of rowsOf(r.envelope)) {
      const f = (id: string) => num(row.f[id]?.value);
      const net = source === "eastmoney" ? f("board_main_net_today") : f("board_net_sina");
      if (net === null) continue;
      rows.push({ code: row.key, name: row.note.split(" 排名")[0] || row.key, level: null, pct: source === "eastmoney" ? f("board_change_pct_today") : f("board_change_pct_sina"),
        net_yuan: net, in_yuan: source === "sina" ? f("board_inflow_sina") : null, out_yuan: source === "sina" ? f("board_outflow_sina") : null, amount_yuan: null });
    }
  }
  if (!rows.length) throw new Error(errors[0] ?? "板块资金流是空的");
  return { data: { date, rows } };
}

async function loadIndices(ctx: ServiceContext, fresh: boolean, fetch: Fetch, signal: AbortSignal): Promise<{ data: Map<string, WQuote> } | { none: string }> {
  const r = await fetch(ctx, { endpoint: "tx_quotes_batch", args: { codes: INDICES.map((i) => i.symbol) }, ...(fresh ? { consistency: { mode: "fresh" as const } } : {}), signal });
  if (failed(r.envelope)) throw new Error(failedNote(r.envelope) || "指数行情没取到");
  const q = wquotesOf([r.envelope]);
  return q.size ? { data: q } : { none: "指数行情是空的" };
}

interface SeriesResult { boards: { code: string; errors: Record<string, string>;
  minute?: { date: string; prev_close: number | null; points: { time: string; price: number; volume_cum: number | null; amount_cum?: number }[] };
  fund?: { date: string; points: { time: string; main_net_yuan: number | null; super_net_yuan: number | null; big_net_yuan: number | null }[] };
  kline?: { bars: { date: string; open: number; close: number; high: number; low: number; volume: number | null }[] } }[] }

async function loadSeries(ctx: ServiceContext, codes: string[], fetch: Fetch, signal: AbortSignal): Promise<{ data: SeriesRaw } | { none: string }> {
  const r = await fetch(ctx, { endpoint: "tx_board_series", args: { codes, parts: ["fund"] }, consistency: { mode: "fresh" }, signal });
  const res = resultOf<SeriesResult>(r.envelope);
  if (failed(r.envelope) || !res) throw new Error(failedNote(r.envelope) || "板块分钟资金流没取到");
  const by = new Map<string, { time: string; net_yuan: number }[]>();
  let date = "";
  for (const b of res.boards) if (b.fund) { date = b.fund.date; by.set(b.code, b.fund.points.flatMap((p) => (p.main_net_yuan === null ? [] : [{ time: p.time, net_yuan: p.main_net_yuan }]))); }
  return by.size ? { data: { date, by } } : { none: "板块分钟资金流是空的" };
}

// ---------------------------------------------------------------- 计算

const TENCENT_BASIS = "腾讯口径：主力 = 超大单 + 大单（逐笔里单笔 ≥ 20 万元或 ≥ 6 万股），净额 = 主力流入 − 主力流出";
const FLOW_SOURCES: FlowData["sources"] = [
  { id: "tencent", label: "腾讯板块", basis: TENCENT_BASIS },
  { id: "eastmoney", label: "东财板块", basis: "东财口径：主力净额 = 超大单净额 + 大单净额；板块是东财自己的分类，和题材名单对不上号；源站不给数据日期" },
  { id: "sina", label: "新浪板块", basis: "新浪口径：净额 = 流入 − 流出（不分大小单）；板块是新浪自己的分类，和题材名单对不上号；源站不给数据日期" },
];

const ladderInfo = (day: LadderDay | null): Map<string, LadderInfo> | null =>
  day ? new Map(day.levels.flatMap((lv) => lv.stocks.map((s) => [s.code, { boards: s.boards, label: s.label, first_seal: s.first_seal }] as const))) : null;

function buildHist(ctx: ServiceContext, st: State, u: Universe, quoteDay: string, cfg: WatchConfig, history: NonNullable<ThemesDeps["history"]>): Hist {
  const days = history(ctx, quoteDay, Math.max(cfg.grades.history_days, cfg.roles.recent_days));
  const key = `${u.built_at}|${quoteDay}|${days.map((d) => d.date).join(",")}|${JSON.stringify(cfg.grades)}`;
  if (st.hist?.key === key) return st.hist;
  const byTheme = themeHistory(u, days, cfg.grades);
  const recent = new Map<string, number>();
  for (const d of days.slice(-cfg.roles.recent_days)) for (const [sym, r] of d.rows) if (r.zt) recent.set(sym.slice(2), (recent.get(sym.slice(2)) ?? 0) + 1);
  const prevDay = days[days.length - 1] ?? null;
  let pool: PrevPool | null = null;
  if (prevDay) {
    const stats = u.themes.map((t) => {
      const c = themeDayCount(u, t.members, prevDay), h = byTheme.get(t.code);
      return { def: t, code: t.code, level: t.level as number, grade: h?.[h.length - 1]?.grade ?? 1, ...c };
    });
    const strongest = strongestThemes(stats, cfg.vane.strongest_top).map((s) => s.theme);
    const main = mainlineOf(stats, cfg.grades);
    const picked = [...new Map([...main, ...strongest].map((s) => [s.code, s])).values()].slice(0, 8);
    pool = { date: prevDay.date, strongest: strongest.map((s) => s.code), themes: picked.map((s) => {
      const items = s.def.members.flatMap((sym) => { const r = prevDay.rows.get(sym); return r ? [{ sym, r }] : []; });
      const roles = rolesOf(items.map(({ sym, r }) => ({ code: sym.slice(2), pct: r.pct, zt: r.zt, boards: r.boards, first_seal: r.first_seal, recent: recent.get(sym.slice(2)) ?? 0, amount: null })), cfg.roles.recent_days);
      const leaders = items.flatMap(({ sym, r }) => {
        const ro = roles.get(sym.slice(2))!;
        return ro.roles.length ? [{ code: sym.slice(2), name: u.stocks[sym]?.[0] ?? sym.slice(2), roles: ro.roles, facts: ro.facts.map((f) => f.replace("今日", "当日")), boards: r.boards, first_seal: r.first_seal, prev_pct: r.pct === null ? null : roundTo(r.pct, 2) }] : [];
      }).sort((a, b) => leaderRank(a.roles) - leaderRank(b.roles));
      return { def: s.def, limit_up: s.limit_up, highest: s.highest, grade: s.grade, leaders };
    }) };
  }
  st.hist = { key, days, byTheme, recent, prevDay, pool };
  return st.hist;
}
const leaderRank = (roles: readonly string[]) => (roles.includes("龙一") ? 0 : roles.includes("龙二") ? 1 : 2);

function leadersOf(c: Calc, st: State, code: string, recent: ReadonlyMap<string, number> | null, cfg: WatchConfig): Leader[] {
  const def = defsOf(st, c.u).by.get(code);
  if (!def) return [];
  return themeMembers(def, c.u, c.qmap, c.ladder, recent, cfg.roles.recent_days).ranked.filter((r) => r.roles.length)
    .map((r) => ({ code: r.code, name: r.name, roles: r.roles, facts: r.facts, boards: r.boards, first_seal: r.first_seal, pct: r.pct, limit: r.limit }));
}

function compute(st: State, u: Universe, quoteDay: string, scan: { quotes: MarketQuote[]; completed_at: string }, ladder: LadderDay | null, hist: Hist, cfg: WatchConfig): Calc {
  const stamp = `${quoteDay}|${scan.completed_at}|${ladder ? `${ladder.total}:${ladder.settled}` : "-"}|${hist.key}|${JSON.stringify(cfg.vane)}`;
  if (st.calc?.stamp === stamp) return st.calc;
  const qmap = quoteMap(scan.quotes, quoteDay);
  const lad = ladderInfo(ladder?.date === quoteDay ? ladder : null);
  const prevMap = hist.prevDay ? new Map([...hist.byTheme].flatMap(([code, list]) => (list.length ? [[code, list[list.length - 1]!] as const] : []))) : null;
  const stats = withGrades(aggregateThemes(u, qmap, lad), prevMap, cfg.grades);
  const strongest = strongestThemes(stats, cfg.vane.strongest_top);
  st.calc = {
    stamp, day: quoteDay, scannedAt: scan.completed_at, u, qmap, ladder: lad, stats, byCode: new Map(stats.map((s) => [s.code, s])),
    breadth: marketBreadth(scan.quotes, quoteDay), strongest, divergent: divergentThemes(hist.pool?.strongest ?? [], stats, cfg.vane), mainline: mainlineOf(stats, cfg.grades),
  };
  return st.calc;
}

const byHeat = (a: ThemeStat, b: ThemeStat) => b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99) || a.code.localeCompare(b.code);

const isSt = (name: string) => /ST/i.test(name);
const medianOf = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
/** 今天之前最近 n 个交易日的上证指数收盘（升序）；只有回测面板里有，凑不齐 n 个返回 null */
const shCloseCache = new Map<string, number | null>();
function shCloses(dataRoot: string, before: string, n: number): number[] | null {
  const dates = historyDates(dataRoot).filter((d) => d < before).slice(-n);
  if (dates.length < n) return null;
  const out: number[] = [];
  for (const d of dates) {
    const key = `${dataRoot}|${d}`;
    if (!shCloseCache.has(key)) {
      let close: number | null = null;
      try {
        const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(panelDir(dataRoot), d.slice(0, 4), `${d}.json.gz`))).toString("utf8")) as { index?: Record<string, { c?: unknown }> };
        const c = j.index?.sh000001?.c;
        close = typeof c === "number" && c > 0 ? c : null;
      } catch { /* 这一天没有回测面板 */ }
      shCloseCache.set(key, close);
    }
    const c = shCloseCache.get(key) ?? null;
    if (c === null) return null;
    out.push(c);
  }
  return out;
}

/**
 * 开仓读数要的大盘层读数：名字和口径照 backtest/tactics 面板的大盘层指标（panel.py 的 market_readings、readings.py），
 * 只是把「收盘」换成「此刻」：涨停 / 跌停 = 此刻在涨停价 / 跌停价上，炸板 = 今天摸过涨停价、此刻不在涨停价上。
 * 涨停、炸板、晋级、溢价不含 ST；跌停含 ST。取不到的读数是 null，不参与打分。
 */
function gateReadings(c: Calc, hist: Hist, idx: Map<string, WQuote> | null, ymd: string, closes: number[] | null): { readings: GateReadings; prev: GateData["prev_limit_up"] } {
  const ok = c.breadth.priced > 0;
  let zt = 0, zb = 0;
  for (const q of c.qmap.values()) {
    if (isSt(q.name)) continue;
    const lim = limitStateOf(q);
    if (lim === "up") zt++;
    else if (q.high !== null && q.price !== null && q.high > q.price && limitStateOf({ ...q, price: q.high }) === "up") zb++;
  }
  let prev: GateData["prev_limit_up"] = null;
  let leaderDt: number | null = null, prevTopDt: boolean | null = null;
  if (hist.prevDay) {
    let count = 0, priced = 0, sum = 0, down = 0, back = 0, backN = 0, promoted = 0, top = 0;
    const pcts: number[] = [];
    for (const r of hist.prevDay.rows.values()) if (r.zt && r.boards > top) top = r.boards;
    const leaders = new Set<string>();
    for (const t of hist.pool?.themes ?? []) for (const l of t.leaders) if (l.roles.includes("龙一")) { const sym = symOf(c.u, l.code); if (sym) leaders.add(sym); }
    prevTopDt = false;
    for (const [sym, r] of hist.prevDay.rows) {
      if (!r.zt) continue;
      count++;
      if (top > 0 && r.boards === top) leaders.add(sym);
      const q = c.qmap.get(sym);
      if (!q) continue;
      priced++; sum += q.pct!;
      if (q.pct! < 0) down++;
      if (q.high !== null && q.high > 0) { back += (q.price! / q.high - 1) * 100; backN++; }
      const lim = limitStateOf(q);
      if (top > 0 && r.boards === top && lim === "down") prevTopDt = true;
      if (isSt(q.name)) continue;
      pcts.push(q.pct!);
      if (lim === "up") promoted++;
    }
    leaderDt = 0;
    for (const sym of leaders) { const q = c.qmap.get(sym); if (q && limitStateOf(q) === "down") leaderDt++; }
    const med = medianOf(pcts);
    prev = { date: hist.prevDay.date, count, priced, avg_pct: priced ? roundTo(sum / priced, 2) : null, median_pct: med === null ? null : roundTo(med, 2),
      promote_rate: pcts.length ? roundTo((promoted / pcts.length) * 100, 2) : null,
      down_share: priced ? roundTo((down / priced) * 100, 2) : null, pullback_pct: backN ? roundTo(back / backN, 2) : null };
    if (!ok) { leaderDt = null; prevTopDt = null; }
  }
  // 主线题材：涨停家数到 3 只的二级题材里，涨停最多的（并列看最高连板、加权涨跌幅、名字）——同回测面板的龙头池第一名
  const main = c.stats.filter((s) => s.level === 2 && s.limit_up >= 3)
    .sort((a, b) => b.limit_up - a.limit_up || b.highest - a.highest || (b.pct ?? -99) - (a.pct ?? -99) || a.name.localeCompare(b.name))[0] ?? null;
  const sh = idx?.get("000001");
  const shOk = sh && sh.quote_time.startsWith(ymd) ? sh : null;
  let ma20: number | null = null;
  if (closes && closes.length === 19 && shOk && shOk.price !== null && shOk.price > 0) ma20 = roundTo((shOk.price / ((closes.reduce((a, b) => a + b, 0) + shOk.price) / 20) - 1) * 100, 3);
  return { prev, readings: {
    zt_count: ok ? zt : null, dt_count: ok ? c.breadth.limit_down : null, zb_rate: ok && zt + zb > 0 ? roundTo((zb / (zt + zb)) * 100, 2) : null,
    up_ratio: c.breadth.up_ratio, sh_index_pct: shOk ? shOk.pct : null,
    zt_premium: prev?.median_pct ?? null, promote_rate: prev?.promote_rate ?? null,
    main_zt_count: ok ? main?.limit_up ?? 0 : null, main_dt_count: ok ? main?.limit_down ?? 0 : null,
    leader_dt_count: leaderDt, prev_top_dt: prevTopDt, sh_ma20_dist: ma20,
  } };
}

// ---------------------------------------------------------------- 落盘：定格、分时、收盘记录

const gateFile = (dataRoot: string, day: string) => path.join(dataRoot, "shortline", "gate", `${day}.json`);
type GateFrozen = { date: string; morning?: FrozenGate; closing?: FrozenGate };
function readGateFrozen(dataRoot: string, day: string): GateFrozen {
  try { const j = JSON.parse(fs.readFileSync(gateFile(dataRoot, day), "utf8")) as GateFrozen; return j.date === day ? j : { date: day }; } catch { return { date: day }; }
}
/** 到点后第一次算出读数就定格（晚于目标时刻 3 分钟以上的标 late）；只在盘中定格，收盘后不补 */
export function freezeGate(dataRoot: string, day: string, hms: string, at: string, read: GateRead, cfg: WatchConfig["gate"]): GateFrozen {
  const cur = readGateFrozen(dataRoot, day);
  if (read.score === null) return cur;
  const hm = hms.slice(0, 5);
  const late = (target: string) => { const [h, m] = target.split(":").map(Number); const [h2, m2] = hm.split(":").map(Number); return h2! * 60 + m2! - (h! * 60 + m!) > 3; };
  let changed = false;
  if (!cur.morning && hm >= cfg.morning_at && hm < cfg.closing_at && hm <= "11:30") { cur.morning = { slot: "morning", target: cfg.morning_at, clock: hms, at, late: late(cfg.morning_at), read }; changed = true; }
  if (!cur.closing && hm >= cfg.closing_at && hm <= "15:00") { cur.closing = { slot: "closing", target: cfg.closing_at, clock: hms, at, late: late(cfg.closing_at), read }; changed = true; }
  if (changed) writePrivateJson(gateFile(dataRoot, day), cur);
  return cur;
}

const minutesFile = (dataRoot: string, day: string) => path.join(dataRoot, "shortline", "theme-minutes", `${day}.json`);
function readMinutes(dataRoot: string, day: string): Minutes | null {
  try {
    const j = JSON.parse(fs.readFileSync(minutesFile(dataRoot, day), "utf8")) as { date?: string; times?: string[]; series?: Record<string, (number | null)[]> };
    if (j.date !== day || !Array.isArray(j.times) || !j.series) return null;
    return { day, times: j.times, series: new Map(Object.entries(j.series)), dirtyAt: 0, savedAt: Date.now() };
  } catch { return null; }
}
/** 记一个点：同一分钟后到的覆盖先到的。每分钟最多落盘一次 */
function recordMinute(ctx: ServiceContext, st: State, c: Calc, hm: string, nowMs: number): void {
  if (st.minutes?.day !== c.day) st.minutes = readMinutes(ctx.dataRoot, c.day) ?? { day: c.day, times: [], series: new Map(), dirtyAt: 0, savedAt: 0 };
  const m = st.minutes;
  let i = m.times.indexOf(hm);
  if (i < 0) { if (m.times.length && hm < m.times[m.times.length - 1]!) return; m.times.push(hm); i = m.times.length - 1; }
  for (const s of c.stats) {
    let arr = m.series.get(s.code);
    if (!arr) { arr = []; m.series.set(s.code, arr); }
    while (arr.length < i) arr.push(null);
    arr[i] = s.pct;
  }
  m.dirtyAt = nowMs;
  if (nowMs - m.savedAt >= 55_000) {
    try { writePrivateJson(minutesFile(ctx.dataRoot, c.day), { date: c.day, times: m.times, series: Object.fromEntries(m.series) }); m.savedAt = nowMs; } catch { /* 下一分钟再写 */ }
  }
}

/** 收盘后把当天每只票的涨跌停、连板数、涨跌幅、首封时间记一份（以后算逐日历史用，不依赖回测面板） */
function saveDayRecord(ctx: ServiceContext, st: State, c: Calc): void {
  if (st.recordDay === c.day || !c.ladder) return;
  const file = dayRecordFile(ctx.dataRoot, c.day);
  st.recordDay = c.day;
  if (fs.existsSync(file)) return;
  const rows: Record<string, [number, number, number, number | null, string | null]> = {};
  for (const [sym, q] of c.qmap) {
    const lim = limitStateOf(q), lad = c.ladder.get(sym.slice(2));
    rows[sym] = [lim === "up" ? 1 : 0, lim === "down" ? 1 : 0, lim === "up" ? lad?.boards ?? 1 : 0, q.pct === null ? null : roundTo(q.pct, 2), lim === "up" ? lad?.first_seal ?? null : null];
  }
  try { writePrivateJson(file, { date: c.day, source: "全市场扫描（腾讯报价）+ 东财涨停池", rows }); dayCache.delete(`${ctx.dataRoot}|${c.day}`); } catch { st.recordDay = ""; }
}

/**
 * 涨停股逐分钟的封单金额：盘中每分钟把涨停池里每只票的封单金额记一行（这份历史任何来源都取不到，只能自己攒）。
 * 文件 `<数据根>/shortline/seal-minutes/<日期>.jsonl`，追加写，一行一分钟：
 * `{"t":"HH:MM","at":ISO,"pool_date":日期,"n":只数,"rows":[[代码, 封单金额(元)|null, 连板数, 首封 HHMMSS|null, 最后封板 HHMMSS|null, 炸板次数], …]}`。
 * 只记涨停池里此刻有的票（开板掉出涨停池的那一分钟就没有它）；一分钟一行，先到的留下；封单金额源站没给时是 null，不写 0。不清理旧文件。
 */
export const sealMinutesFile = (dataRoot: string, day: string) => path.join(dataRoot, "shortline", "seal-minutes", `${day}.jsonl`);
export type SealRow = [code: string, seal_fund_yuan: number | null, boards: number, first_seal: string | null, last_seal: string | null, broken_times: number];
export function appendSealMinute(dataRoot: string, day: string, hm: string, at: string, ladder: LadderDay): boolean {
  if (ladder.date !== day) return false;
  const rows: SealRow[] = ladder.levels.flatMap((lv) => lv.stocks.map((s): SealRow => [s.code, s.seal_fund ?? null, s.boards, s.first_seal, s.last_seal ?? null, s.broken_times ?? 0]));
  if (!rows.length) return false;
  const file = sealMinutesFile(dataRoot, day);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ t: hm, at, pool_date: ladder.date, n: rows.length, rows })}\n`, { mode: 0o600 });
  return true;
}

// ---------------------------------------------------------------- 各块

function themesBlockData(c: Calc, limit: number): ThemesData {
  const l1 = c.stats.filter((s) => s.level === 1).sort(byHeat), l2 = c.stats.filter((s) => s.level === 2).sort(byHeat);
  const cut = limit > 0 && l2.length > limit;
  return {
    date: c.day, scanned_at: c.scannedAt, sample: c.qmap.size, total: { level1: l1.length, level2: l2.length }, level1: l1, level2: cut ? l2.slice(0, limit) : l2, truncated: cut,
    notes: [`成分股名单是 ${c.u.date} 收盘后取的`, ...(c.ladder ? [] : ["涨停池还没取到：最高连板暂时是 0，等级只按涨停家数和持续天数判"])],
  };
}

function flowData(st: State, source: FlowSource, c: Calc | null, u: Universe | null, cfg: WatchConfig, quoteDay: string): { data: FlowData | null; slot: Slot<unknown> } {
  const top = cfg.flow.top;
  const meta = FLOW_SOURCES.find((s) => s.id === source)!;
  const pack = (rows: FlowRow[], date: string | null, series: FlowSeries | null, seriesReason: string | null): FlowData => {
    const withNet = rows.filter((r) => r.net_yuan !== null);
    return {
      source, source_label: meta.label, basis: meta.basis, date, total: rows.length,
      net_in: withNet.filter((r) => r.net_yuan! > 0).sort((a, b) => b.net_yuan! - a.net_yuan!).slice(0, top),
      net_out: withNet.filter((r) => r.net_yuan! < 0).sort((a, b) => a.net_yuan! - b.net_yuan!).slice(0, top),
      amount: rows.filter((r) => r.amount_yuan !== null).sort((a, b) => b.amount_yuan! - a.amount_yuan!).slice(0, top),
      series, series_reason: seriesReason, sources: FLOW_SOURCES,
    };
  };
  if (source !== "tencent") {
    const s = source === "eastmoney" ? st.em : st.sina;
    return { slot: s, data: s.key === quoteDay && s.data ? pack(s.data.rows, s.data.date, null, "只有腾讯这个源有逐分钟的板块资金流") : null };
  }
  const raw = st.rank.key === quoteDay ? st.rank.data : null;
  if (!raw) return { slot: st.rank, data: null };
  const defs = u ? new Map(u.themes.map((t) => [t.code, t])) : null;
  const rows = raw.boards.flatMap((b): FlowRow[] => {
    const def = defs?.get(b.code);
    if (defs && !def) return [];   // 没进题材名单的板块（属性 / 风格类）不进榜
    return [{ code: b.code, name: b.name, level: def?.level ?? (b.kind === "industry1" ? 1 : 2), pct: c?.byCode.get(b.code)?.pct ?? b.pct,
      net_yuan: wan(b.main_net_wan), in_yuan: wan(b.main_in_wan), out_yuan: wan(b.main_out_wan), amount_yuan: wan(b.amount_wan) }];
  }).filter((r) => r.level === 2);
  const ser = st.series.data;
  const names = new Map(rows.map((r) => [r.code, r.name]));
  const series: FlowSeries | null = ser && ser.date === quoteDay ? { date: ser.date, codes: [...ser.by.keys()].filter((k) => names.has(k)), points: Object.fromEntries(ser.by),
    note: "逐分钟主力净流入（当日累计，元）；只取净流入、净流出各前几个题材" } : null;
  return { slot: st.rank, data: pack(rows, quoteDay, series, series ? null : st.series.reason ?? "分钟资金流正在取") };
}
/** 资金流折线要取哪几个题材：净流入、净流出各前 series_top 个 */
function seriesCodes(st: State, u: Universe | null, quoteDay: string, n: number): string[] {
  const raw = st.rank.key === quoteDay ? st.rank.data : null;
  if (!raw) return [];
  const ok = u ? new Set(u.themes.filter((t) => t.level === 2).map((t) => t.code)) : null;
  const rows = raw.boards.filter((b) => b.main_net_wan !== null && (ok ? ok.has(b.code) : b.kind !== "industry1"));
  const desc = [...rows].sort((a, b) => b.main_net_wan! - a.main_net_wan!);
  return [...new Set([...desc.slice(0, n), ...desc.slice(-n)].map((b) => b.code))].sort();
}

function ladderData(c: Calc, hist: Hist, settled: boolean, cfg: WatchConfig): ThemeLadderData {
  const dates = hist.days.slice(-cfg.grades.history_days).map((d) => d.date);
  const rows: LadderRow[] = c.stats.filter((s) => s.level === 2).flatMap((s) => {
    const h = (hist.byTheme.get(s.code) ?? []).slice(-dates.length);
    const peak = Math.max(s.grade, ...h.map((d) => d.grade));
    if (peak < 3) return [];
    return [{ code: s.code, name: s.name, kind: s.kind, parent_name: s.parent_name, history: h.map((d) => [d.grade, d.limit_up, d.highest] as [number, number, number]),
      today: { grade: s.grade, label: s.grade_label, limit_up: s.limit_up, limit_down: s.limit_down, highest: s.highest, persist: s.persist, pct: s.pct }, change: s.grade_change }];
  }).sort((a, b) => b.today!.grade - a.today!.grade || b.today!.limit_up - a.today!.limit_up || a.code.localeCompare(b.code)).slice(0, 80);
  const r = cfg.grades.rules.map((x) => `${x.grade} 档（${x.label}）：涨停 ≥ ${x.min_limit_up} 且（最高连板 ≥ ${x.min_highest} 或 持续 ≥ ${x.min_persist} 天）`).join("；");
  return { dates, today: c.day, settled, rows, rule: `${r}；其余 1 档（${cfg.grades.lowest_label}）。持续天数 = 连续多少个交易日涨停家数 ≥ ${cfg.grades.persist_min_limit_up}`,
    notes: ["逐日历史按今天这份成分股名单回算（历史上的名单没有逐日留存），和当时实际看到的会有出入", "只列近期或今日到过 3 档的二级题材，最多 80 个",
      ...(dates.length < cfg.grades.history_days ? [`历史只有 ${dates.length} 个交易日（回测面板和本机收盘记录里只有这些）`] : [])] };
}

function trackEntered(st: State, c: Calc, hm: string, cfg: WatchConfig["vane"], live: boolean): void {
  if (st.entered.day !== c.day) st.entered = { day: c.day, at: new Map(), seen: new Set(), primed: false };
  const top = c.stats.filter((s) => s.level === 2 && s.limit_up >= cfg.new_theme_min_limit_up).sort(byHeat).slice(0, cfg.new_theme_top);
  for (const s of top) {
    if (st.entered.seen.has(s.code)) continue;
    st.entered.seen.add(s.code);
    if (live && st.entered.primed && hm >= cfg.new_theme_after) st.entered.at.set(s.code, hm);
  }
  st.entered.primed = true;
}

function dragonData(c: Calc, st: State, hist: Hist, cfg: WatchConfig): DragonData {
  const themes: DragonTheme[] = c.mainline.slice(0, 8).map((s) => {
    const def = defsOf(st, c.u).by.get(s.code)!;
    const m = themeMembers(def, c.u, c.qmap, c.ladder, hist.recent, cfg.roles.recent_days);
    const all = [...m.ranked, ...m.others].filter((r) => r.limit === "up");
    const tiers = [...new Set(all.map((r) => r.boards))].sort((a, b) => b - a).map((boards) => ({ boards, stocks: all.filter((r) => r.boards === boards)
      .sort((a, b) => (a.first_seal ?? "999999").localeCompare(b.first_seal ?? "999999") || a.code.localeCompare(b.code)).map((r) => ({ code: r.code, name: r.name, first_seal: r.first_seal, pct: r.pct })) }));
    return { code: s.code, name: s.name, grade: s.grade, grade_label: s.grade_label, limit_up: s.limit_up, limit_down: s.limit_down, pct: s.pct,
      new_entry: st.entered.at.has(s.code), entered_at: st.entered.at.get(s.code) ?? null,
      leaders: m.ranked.filter((r) => r.roles.length).map((r) => ({ code: r.code, name: r.name, roles: r.roles, facts: r.facts, boards: r.boards, first_seal: r.first_seal, pct: r.pct, limit: r.limit })), tiers };
  });
  // 盘中新进前列、但还没到主线档的题材也列出来
  for (const [code, at] of st.entered.at) {
    if (themes.some((t) => t.code === code)) continue;
    const s = c.byCode.get(code);
    if (s) themes.push({ code, name: s.name, grade: s.grade, grade_label: s.grade_label, limit_up: s.limit_up, limit_down: s.limit_down, pct: s.pct, new_entry: true, entered_at: at, leaders: leadersOf(c, st, code, hist.recent, cfg), tiers: [] });
  }
  const pool = hist.pool;
  return {
    prev: pool ? { date: pool.date, themes: pool.themes.map((t) => ({ code: t.def.code, name: t.def.name, limit_up: t.limit_up, highest: t.highest, grade: t.grade,
      leaders: t.leaders.map((l) => { const q = c.qmap.get(symOf(c.u, l.code)); return { ...l, pct: q?.pct === null || q?.pct === undefined ? null : roundTo(q.pct, 2), limit: q ? limitStateOf(q) : null }; }) })) } : null,
    prev_reason: pool ? null : "没有上一交易日的记录（回测面板和本机收盘记录里都没有），龙头池出不来",
    today: { date: c.day, themes },
    notes: ["主线题材 = 等级到 " + cfg.grades.mainline_min_grade + " 档的二级题材；一个都没有时取涨停家数最多的前 " + cfg.grades.mainline_fallback_top + " 个",
      "龙一 = 题材内今日涨停股里连板最高的（并列取首封最早）；龙二 = 其次；领涨 = 今日涨幅第一且不是龙一。上一交易日的龙头池按同一条规则用那天的数据算，成分股用今天的名单"],
  };
}
const symCache = new WeakMap<Universe, Map<string, string>>();
function symOf(u: Universe, code: string): string {
  let m = symCache.get(u);
  if (!m) { m = new Map(Object.keys(u.stocks).map((s) => [s.slice(2), s])); symCache.set(u, m); }
  return m.get(code) ?? "";
}

function vaneRow(c: Calc, st: State, s: ThemeStat, hist: Hist, cfg: WatchConfig): VaneThemeRow {
  return { code: s.code, name: s.name, pct: s.pct, limit_up: s.limit_up, limit_down: s.limit_down, up: s.up, down: s.down, priced: s.priced, grade: s.grade, pullback_pct: s.pullback_pct, leaders: leadersOf(c, st, s.code, hist.recent, cfg) };
}
function indexRows(idx: Map<string, WQuote> | null, ymd: string): TodayVaneData["market"]["indices"] {
  return INDICES.map((i) => { const q = idx?.get(i.code); const ok = q && q.quote_time.startsWith(ymd); return { symbol: i.symbol, name: i.name, price: ok ? q.price : null, pct: ok ? q.pct : null }; });
}
function vaneData(c: Calc, st: State, hist: Hist, idx: Map<string, WQuote> | null, idxReason: string | null, cfg: WatchConfig): TodayVaneData {
  const weights = c.stats.filter((s) => s.level === 1).sort((a, b) => b.float_cap_yi - a.float_cap_yi).slice(0, cfg.vane.weight_themes)
    .map((s) => ({ code: s.code, name: s.name, pct: s.pct, float_cap_yi: s.float_cap_yi, limit_up: s.limit_up, limit_down: s.limit_down, up_ratio: s.up_ratio }));
  return {
    strongest: c.strongest.map((x) => ({ ...vaneRow(c, st, x.theme, hist, cfg), rank_limit_up: x.rank_limit_up, rank_pct: x.rank_pct })),
    divergent: c.divergent.map((x) => ({ ...vaneRow(c, st, x.theme, hist, cfg), divergence: x.divergence })),
    divergent_base_date: hist.pool?.date ?? null,
    divergent_reason: !hist.pool ? "没有上一交易日的记录，不知道昨日最强是哪些题材" : c.divergent.length ? null : `昨日最强的 ${hist.pool.strongest.length} 个题材今天的分歧度都不到 ${cfg.vane.divergent_min}`,
    market: { indices: indexRows(idx, c.day.replaceAll("-", "")), indices_reason: idx ? null : idxReason ?? "指数行情正在取", weights },
  };
}

function gateData(c: Calc, hist: Hist, idx: Map<string, WQuote> | null, closes: number[] | null, frozen: GateFrozen, env: { hm: string; open: boolean; phase: Phase }, cfg: WatchConfig): GateData {
  const { readings, prev } = gateReadings(c, hist, idx, c.day.replaceAll("-", ""), closes);
  const read = gateRead(readings, cfg.gate);
  const top = c.strongest[0]?.theme ?? null, div = c.divergent[0] ?? null;
  const why = (slotName: "morning" | "closing", target: string) => {
    if (frozen[slotName]) return null;
    if (env.open && env.phase !== "closed" && env.hm < target) return `${target} 定格，还没到`;
    return `${target} 那一刻程序没在运行（或读数不够），没有定格；不拿现在的读数补`;
  };
  return {
    read, morning: frozen.morning ?? null, morning_reason: why("morning", cfg.gate.morning_at), closing: frozen.closing ?? null, closing_reason: why("closing", cfg.gate.closing_at),
    breadth: c.breadth,
    strongest: top ? { code: top.code, name: top.name, pct: top.pct, pullback_pct: top.pullback_pct, limit_up: top.limit_up, limit_down: top.limit_down } : null,
    divergent: div ? { code: div.theme.code, name: div.theme.name, pct: div.theme.pct, pullback_pct: div.theme.pullback_pct, limit_up: div.theme.limit_up, limit_down: div.theme.limit_down, divergence: div.divergence } : null,
    prev_limit_up: prev, mainline: c.mainline.slice(0, 8).map((s) => ({ code: s.code, name: s.name, grade: s.grade, limit_up: s.limit_up, pct: s.pct })),
    notes: ["这是按固定规则算出的读数和判定，规则与阈值见口径说明，可在配置里改；不是操作建议", "公式、锚点和权重与交易模式回测的开仓判定是同一套；这里的涨停、跌停、炸板按此刻的价格算，收盘后才和回测面板的读数对得上",
      ...(closes ? [] : ["回测面板里凑不齐前 19 个交易日的上证收盘，20 日均线算不出，这一项不参与开仓打分"]), ...(c.breadth.vwap_known < c.breadth.priced * 0.8 ? [`只有 ${c.breadth.vwap_known}/${c.breadth.priced} 只算得出分时均价`] : [])],
  };
}

// ---------------------------------------------------------------- 事件与回放帧

function eventSnap(c: Calc, st: State, hist: Hist, idx: Map<string, WQuote> | null, t: number, hms: string, cfg: WatchConfig): EventSnap {
  const ymd = c.day.replaceAll("-", "");
  const vane = new Map<string, EventSnap["vane"][number]>();
  for (const x of c.strongest) for (const l of leadersOf(c, st, x.theme.code, hist.recent, cfg)) vane.set(l.code, { code: l.code, name: l.name, theme: x.theme.name, limit: l.limit });
  for (const t2 of hist.pool?.themes ?? []) for (const l of t2.leaders) { const q = c.qmap.get(symOf(c.u, l.code)); if (q && !vane.has(l.code)) vane.set(l.code, { code: l.code, name: l.name, theme: t2.def.name, limit: limitStateOf(q) }); }
  return {
    t, hms, indices: INDICES.flatMap((i) => { const q = idx?.get(i.code); return q && q.price !== null && q.quote_time.startsWith(ymd) ? [{ symbol: i.symbol, name: i.name, price: q.price }] : []; }),
    limit_up: c.breadth.priced ? c.breadth.limit_up : null, limit_down: c.breadth.priced ? c.breadth.limit_down : null,
    grades: c.stats.filter((s) => s.level === 2).map((s) => ({ code: s.code, name: s.name, grade: s.grade, label: s.grade_label })),
    top: c.stats.filter((s) => s.level === 2).sort(byHeat).slice(0, 12).map((s) => ({ code: s.code, name: s.name, limit_up: s.limit_up })), vane: [...vane.values()],
  };
}

const replayTheme = (s: ThemeStat): ReplayThemeRow => ({ code: s.code, name: s.name, level: s.level, pct: s.pct, limit_up: s.limit_up, limit_down: s.limit_down, up_ratio: s.up_ratio, grade: s.grade, amount_yuan: s.amount_yuan });
/** 帧里的排名榜：全市场每个榜留前 20，其余分组留前 10 */
function trimRanks(r: RanksData | null): RanksData | null {
  if (!r) return null;
  const cut = (xs: RankRow[] | null, n: number) => (xs ? xs.slice(0, n) : null);
  const boards = Object.fromEntries(Object.entries(r.boards).map(([b, l]) => { const n = b === "all" ? 20 : 10; return [b, { gainers: cut(l.gainers, n)!, losers: cut(l.losers, n)!, amount: cut(l.amount, n)!, speed: cut(l.speed, n) }]; })) as RanksData["boards"];
  return { ...r, boards };
}
export interface FrameExtras { ladder: LadderDay | null; pool: { watch: { code: string; name: string }[]; holdings: { code: string; name: string }[] } | null;
  /** 上一交易日的连板天梯（昨日梯队）：帧里记下这些票此刻的报价，回放时实时连板天梯、昨日梯队、竞价最强才能原样重画 */
  prevLadder?: LadderDay | null }
/** 昨日梯队取哪一天的：今天这一场的涨停池写的上一交易日；涨停池还没取到（或还是别的日子的）时用历史面板里早于今天的最后一天 */
export function prevLadderDay(today: Pick<LadderDay, "date" | "prev_date"> | null, quoteDay: string, histPrev: string | null): string | null {
  const fromToday = today && today.date === quoteDay ? today.prev_date : null;
  const d = fromToday ?? histPrev;
  return d && d < quoteDay ? d : null;
}
export function buildFrame(c: Calc, st: State, hist: Hist, bv: WatchBoardView, idx: Map<string, WQuote> | null, flow: FlowData | null, gate: GateRead, hm: string, at: string, cfg: WatchConfig, extras: FrameExtras = { ladder: null, pool: null }): ReplayFrame {
  const quoteOf = (code: string) => c.qmap.get(symOf(c.u, code)) ?? c.qmap.get(symbolOf(code) ?? "") ?? null;
  const live = (code: string) => { const q = quoteOf(code); return { price: q?.price ?? null, pct: q && q.pct !== null ? roundTo(q.pct, 2) : null, limit: q ? limitStateOf(q) : null }; };
  const lad = extras.ladder?.date === c.day ? extras.ladder : null;
  const l2 = c.stats.filter((s) => s.level === 2);
  const picked = new Map<string, ThemeStat>();
  for (const s of c.stats.filter((x) => x.level === 1)) picked.set(s.code, s);
  for (const s of [...l2].sort(byHeat).slice(0, cfg.replay.themes_top)) picked.set(s.code, s);
  for (const s of [...l2].sort((a, b) => (b.pct ?? -99) - (a.pct ?? -99)).slice(0, 10)) picked.set(s.code, s);
  for (const s of [...l2].sort((a, b) => (a.pct ?? 99) - (b.pct ?? 99)).slice(0, 10)) picked.set(s.code, s);
  const ranks = bv.ranks.data?.boards.all;
  const stock = (r: { code: string; name: string; pct: number }) => ({ code: r.code, name: r.name, pct: r.pct });
  const dist = bv.breadth.data?.dist ?? null;
  return {
    t: hm, at, indices: indexRows(idx, c.day.replaceAll("-", "")),
    breadth: { up: c.breadth.up, down: c.breadth.down, flat: c.breadth.flat, up_ratio: c.breadth.up_ratio, limit_up: c.breadth.limit_up, limit_down: c.breadth.limit_down,
      amount_yuan: bv.breadth.data?.volume.amount_yuan ?? c.breadth.amount_yuan, bins: dist ? dist.bins.map((b) => [b.key, b.count] as [string, number]) : null },
    themes: [...picked.values()].map(replayTheme),
    theme_limits: bv.themes.data ? bv.themes.data.themes.map((t) => ({ tag: t.tag, limit_up: t.limit_up, highest: t.highest })) : null,
    ranks: ranks ? { gainers: ranks.gainers.slice(0, 10).map(stock), losers: ranks.losers.slice(0, 10).map(stock), amount: ranks.amount.slice(0, 10).map(stock) } : null,
    flow: flow ? { net_in: flow.net_in.slice(0, 10).map((r) => ({ code: r.code, name: r.name, net_yuan: r.net_yuan! })), net_out: flow.net_out.slice(0, 10).map((r) => ({ code: r.code, name: r.name, net_yuan: r.net_yuan! })) } : null,
    gate: { score: gate.score, band_label: gate.band_label, verdict_label: gate.verdict_label },
    vane: { strongest: c.strongest.map((x) => replayTheme(x.theme)), divergent: c.divergent.map((x) => replayTheme(x.theme)) },
    dragon: c.mainline.slice(0, 6).map((s) => ({ code: s.code, name: s.name, limit_up: s.limit_up, leaders: leadersOf(c, st, s.code, hist.recent, cfg).map((l) => ({ code: l.code, name: l.name, roles: l.roles, boards: l.boards, pct: l.pct })) })),
    board: { breadth: bv.breadth.data, themes: bv.themes.data, ranks: trimRanks(bv.ranks.data), vane: bv.vane.data },
    board_ladder: lad ? { date: lad.date, settled: lad.settled, total: lad.total, levels: lad.levels.map((lv) => ({ boards: lv.boards, stocks: lv.stocks.map((s) => ({
      code: s.code, name: s.name, boards: s.boards, label: s.label, first_seal: s.first_seal, broken_times: s.broken_times ?? null, tags: s.tags, ...live(s.code) })) })) } : null,
    cohort: extras.prevLadder && extras.prevLadder.date < c.day ? { sample_date: extras.prevLadder.date, rows: extras.prevLadder.levels.flatMap((lv) => lv.stocks.map((s) => {
      const q = live(s.code);
      return { code: s.code, name: s.name, boards: s.boards, label: s.label, sector: s.tags[0] ?? "", price: q.price, pct: q.pct, at_limit: q.price === null ? null : q.limit === "up" };
    })) } : null,
    pool: extras.pool ? { personal: true, watch: extras.pool.watch.map((x) => ({ code: x.code, name: x.name, ...live(x.code) })), holdings: extras.pool.holdings.map((x) => ({ code: x.code, name: x.name, ...live(x.code) })) } : null,
    gate_read: gate,
    vane_today: vaneData(c, st, hist, idx, null, cfg) as unknown as ReplayBlock,
    dragon_today: dragonData(c, st, hist, cfg) as unknown as ReplayBlock,
  };
}

// ---------------------------------------------------------------- 竞价榜

function auctionBlock(ctx: ServiceContext, st: State, env: { quoteDay: string | null; open: boolean; hm: string; phase: Phase; owner: boolean; drive: boolean }, scan: { quotes: MarketQuote[]; completed_at: string | null },
  ladder: LadderDay | null, cfg: WatchConfig, fetch: Fetch): BoardBlock<AuctionData> {
  const none = (reason: string): BoardBlock<AuctionData> => ({ data: null, reason, as_of: null, stale: false });
  if (!env.quoteDay) return none("交易日历没取到，不知道该看哪一天");
  const day = env.quoteDay, top = cfg.auction.top;
  if (env.open && env.hm < "09:15") return none("09:15 集合竞价开始后才有竞价榜");
  if (env.open && env.hm >= "09:15" && env.hm < "09:30" && scan.completed_at) {
    const fixed = auctionFixed(scan.quotes, day, top);
    if (fixed.sample >= 500) {
      const data: AuctionData = { date: day, stage: "fixed", as_of: scan.completed_at, rebuilt: false, basis: BASIS_FIXED, rows: fixed.rows, sample: fixed.sample,
        notes: ["腾讯五档没有委买额：定格后的榜按竞价成交额排"] };
      if (env.owner) { try { saveAuction(ctx.dataRoot, data); } catch { /* 下一轮再存 */ } }
      return { data, reason: null, as_of: scan.completed_at, stale: false };
    }
    const live = auctionMatching(scan.quotes, day, top);
    if (live.sample) return { data: { date: day, stage: "matching", as_of: scan.completed_at, rebuilt: false, basis: BASIS_MATCHING, rows: live.rows, sample: live.sample,
      notes: ["撮合前的读数，09:25 撮合后换成竞价成交额并定格", "腾讯五档没有委买额：这里按虚拟匹配额排，另给没匹配上的买量 / 卖量（手）"] }, reason: null, as_of: scan.completed_at, stale: false };
    return none("这一轮全市场扫描里还没有集合竞价的报价（约半分钟一轮）");
  }
  const saved = readAuction(ctx.dataRoot, day);
  if (saved) return { data: saved, reason: null, as_of: saved.as_of, stale: false };
  // 没有定格的：收盘后按候选名单补算一次（逐笔只有当日，过了今天就补不了）
  const closed = !env.open || env.phase === "closed";
  if (closed && env.drive && env.owner && !st.auctionInflight && Date.now() - st.auctionTriedAt > 10 * 60_000 && todays(scan.quotes, day).length >= 1000) {
    st.auctionTriedAt = Date.now();
    st.auctionInflight = rebuildAuction(ctx, day, scan.quotes, ladder, cfg, fetch).then(() => {}, () => {}).finally(() => { st.auctionInflight = null; });
  }
  if (st.auctionInflight) return none(`${day} 09:25 没有定格的竞价榜，正在按候选名单补算（约半分钟）`);
  return none(`${day} 09:25–09:30 程序没在运行，没有定格的竞价榜${closed ? "；补算要有当天的全市场报价，而且只能在当天做" : ""}`);
}

export async function rebuildAuction(ctx: ServiceContext, day: string, quotes: readonly MarketQuote[], ladder: LadderDay | null, cfg: WatchConfig, fetch: Fetch = fetchEndpoint): Promise<AuctionData | null> {
  const limitUps = ladder?.date === day ? ladder.levels.flatMap((lv) => lv.stocks.map((s) => s.code)) : [];
  const cands = auctionCandidates(quotes, day, limitUps, cfg.auction.backfill_candidates);
  const opens: { symbol: string; price: number; volume_lot: number; amount_yuan: number }[] = [];
  const signal = new AbortController().signal;
  for (let i = 0; i < cands.length; i += 60) {
    try {
      const r = await fetch(ctx, { endpoint: "tx_auction_open", args: { codes: cands.slice(i, i + 60) }, signal });
      const res = resultOf<{ rows: typeof opens }>(r.envelope);
      if (!failed(r.envelope) && res) opens.push(...res.rows);
    } catch { /* 这一批没取到：少算几只 */ }
  }
  if (opens.length < 20) return null;
  const data = auctionRebuilt(day, opens, new Map(quotes.map((q) => [q.symbol, q])), cfg.auction.top, cands.length, new Date().toISOString());
  saveAuction(ctx.dataRoot, data);
  return data;
}

// ---------------------------------------------------------------- 视图

const defaultScan = (ctx: ServiceContext) => { const m = marketScanMeta(ctx); return { quotes: marketQuotes(ctx), day: m.day, completed_at: m.completed_at, expected: m.expected }; };
const defaultOwner = (ctx: ServiceContext) => !monitorLoopElsewhere(ctx.dataRoot);
const defaultPool = (ctx: ServiceContext): FrameExtras["pool"] => {
  try { const snap = ledgerSnapshot(ctx); const mine = myStocks(snap.records, snap.issues); return { watch: mine.watch, holdings: mine.holdings }; } catch { return null; }
};

export interface ThemesOpts { parts?: readonly ThemesPart[]; flow_source?: FlowSource; themes_limit?: number }

/** 最近一次算好的题材读数（持仓管理、回放回填用）。没算过返回 null */
export function themesSnapshot(ctx: ServiceContext): { day: string; u: Universe; qmap: QuoteMap; byCode: ReadonlyMap<string, ThemeStat>; ofStock: ReadonlyMap<string, string[]>; scanned_at: string } | null {
  const st = states.get(ctx.dataRoot);
  if (!st?.calc) return null;
  return { day: st.calc.day, u: st.calc.u, qmap: st.calc.qmap, byCode: st.calc.byCode, ofStock: defsOf(st, st.calc.u).ofStock, scanned_at: st.calc.scannedAt };
}

export async function shortlineWatchThemes(ctx: ServiceContext, driveFetch: boolean, opts: ThemesOpts, signal: AbortSignal, deps: ThemesDeps = {}): Promise<WatchThemesView> {
  const fetch: Fetch = deps.fetch ?? fetchEndpoint;
  const clock = deps.clock ?? (() => new Date());
  const scanOf = deps.scan ?? defaultScan;
  const cfg = watchConfig(ctx);
  const st = stateOf(ctx);
  const want = new Set<ThemesPart>(opts.parts?.length ? opts.parts : THEMES_PARTS);
  const bv = await (deps.board ?? ((c, d, s) => shortlineWatchBoard(c, d, s, deps)))(ctx, driveFetch, signal);
  const nowMs = clock().getTime(), t = () => clock().getTime();
  const { quote_day: quoteDay, phase, session } = bv;
  const hm = bv.clock.slice(0, 5);
  const open = bv.trading_day !== false && quoteDay === bv.date;
  const continuous = open && (phase === "morning" || phase === "afternoon");
  const closed = !open || phase === "closed";
  const every = (base: number) => (session ? base : open && phase === "lunch" ? LUNCH_EVERY_MS : IDLE_EVERY_MS);
  const bg = new AbortController().signal;
  const owner = (deps.owner ?? defaultOwner)(ctx);
  const ymd = quoteDay?.replaceAll("-", "") ?? "";

  // ---- 题材名单
  const u = quoteDay ? (deps.universe ?? ((c, d) => latestUniverse(c.dataRoot, d)))(ctx, quoteDay) : null;
  const uStale = !!u && !!quoteDay && u.date < quoteDay && closed;
  if (driveFetch && quoteDay && !deps.universe && (!u || uStale)) kickUniverse(ctx, fetch, nowMs);
  const building = universeBuilding(ctx);
  const uReason = u ? (uStale ? `名单还是 ${u.date} 的${building ? "，正在取今天收盘后的" : ""}` : null)
    : building ? "题材名单正在取（约 800 个板块的成分股，一两分钟）" : universeError(ctx) ? `题材名单没取到：${universeError(ctx)}` : "还没有题材名单";
  const universe: UniverseInfo = { date: u?.date ?? null, built_at: u?.built_at ?? null, counts: u?.counts ?? null, building, stale: uStale, reason: uReason, rule: u?.rule ?? null, source: u?.source ?? null };

  // ---- 各块的后台取数
  const preOpen = open && phase === "pre_open";
  if (driveFetch && quoteDay && !preOpen) {
    drive(st.idx, quoteDay, every(INDEX_EVERY_MS), t, () => loadIndices(ctx, session, fetch, bg));
    if (want.has("flow")) {
      const src = opts.flow_source ?? "tencent";
      drive(st.rank, quoteDay, every(RANK_EVERY_MS), t, () => loadRank(ctx, quoteDay, fetch, bg));
      if (src !== "tencent") drive(src === "eastmoney" ? st.em : st.sina, quoteDay, every(ALT_FLOW_EVERY_MS), t, () => loadAltFlow(ctx, src, fetch, bg));
      const codes = seriesCodes(st, u, quoteDay, cfg.flow.series_top);
      if (codes.length) drive(st.series, `${quoteDay}|${codes.join(",")}`, every(SERIES_EVERY_MS), t, () => loadSeries(ctx, codes, fetch, bg));
    }
  }

  // ---- 聚合
  const scan = scanOf(ctx);
  const sample = quoteDay && scan.completed_at ? todays(scan.quotes, quoteDay).length : 0;
  const ladders = (deps.ladders ?? boardLadders)(ctx);
  let calc: Calc | null = null, hist: Hist | null = null;
  let idle: string | null = null;
  if (!quoteDay) idle = "交易日历没取到，不知道该看哪一天";
  else if (open && hm < "09:15") idle = "09:15 集合竞价开始后才有今天的题材读数";
  else if (!u) idle = uReason;
  else if (!scan.completed_at || sample < 1000) idle = `全市场扫描还没有 ${quoteDay} 的报价${driveFetch ? "，正在扫（约半分钟）" : ""}`;
  else {
    hist = buildHist(ctx, st, u, quoteDay, cfg, deps.history ?? historyDays);
    const before = st.calc?.stamp;
    calc = compute(st, u, quoteDay, { quotes: scan.quotes, completed_at: scan.completed_at }, ladders.today, hist, cfg);
    const fresh = calc.stamp !== before;
    if (hist.prevDay && driveFetch && !deps.ladders) wantSettledLadder(ctx, hist.prevDay.date, fetch);
    // 昨日梯队（回放帧的 cohort）要的是日历上的上一个交易日：今天的涨停池带着它；和历史面板的最后一天不是同一天时（面板没补齐）单独取
    const cohortDay = prevLadderDay(ladders.today, quoteDay, hist.prevDay?.date ?? null);
    if (cohortDay && cohortDay !== hist.prevDay?.date && driveFetch && !deps.ladders) wantSettledLadder(ctx, cohortDay, fetch);
    if (fresh || st.entered.day !== calc.day) trackEntered(st, calc, hm, cfg.vane, continuous);
    if (fresh && driveFetch && owner) {
      const scanHm = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(scan.completed_at));
      if (continuous || phase === "closing_auction") recordMinute(ctx, st, calc, scanHm, nowMs);
      if (closed && scanHm >= "15:00") { recordMinute(ctx, st, calc, "15:00", nowMs); saveDayRecord(ctx, st, calc); }
    }
  }
  const idx = st.idx.key === quoteDay ? st.idx.data : null;
  // 涨停股逐分钟封单金额（09:30 起，连续竞价和收盘集合竞价时段；不依赖题材名单和扫描）
  if (driveFetch && owner && quoteDay && ladders.today && (continuous || (open && phase === "closing_auction")) && st.sealAt !== `${quoteDay} ${hm}`) {
    try { if (appendSealMinute(ctx.dataRoot, quoteDay, hm, clock().toISOString(), ladders.today)) st.sealAt = `${quoteDay} ${hm}`; } catch { /* 这一分钟没记下 */ }
  }

  // ---- 开仓读数、事件、回放帧（只有负责落盘的进程做）
  let gate: GateData | null = null;
  const flowSrc = opts.flow_source ?? "tencent";
  const flow = quoteDay ? flowData(st, flowSrc, calc, u, cfg, quoteDay) : null;
  if (calc && hist && quoteDay) {
    let frozen = readGateFrozen(ctx.dataRoot, quoteDay);
    const closes = shCloses(ctx.dataRoot, quoteDay, 19);
    const read = gateRead(gateReadings(calc, hist, idx, ymd, closes).readings, cfg.gate);
    if (driveFetch && owner && continuous) {
      try { frozen = freezeGate(ctx.dataRoot, quoteDay, bv.clock, clock().toISOString(), read, cfg.gate); } catch { /* 下一轮再存 */ }
      if (st.events.day !== quoteDay) st.events = { day: quoteDay, st: newEventState() };
      try { appendEvents(ctx.dataRoot, quoteDay, detectEvents(st.events.st, eventSnap(calc, st, hist, idx, nowMs, bv.clock, cfg), cfg)); } catch { /* 事件没记下：下一轮照常判 */ }
    }
    if (driveFetch && owner && session && hm >= REPLAY_START && st.frameAt !== `${quoteDay} ${hm}`) {
      st.frameAt = `${quoteDay} ${hm}`;
      const tencentFlow = flowSrc === "tencent" ? flow?.data ?? null : flowData(st, "tencent", calc, u, cfg, quoteDay).data;
      try { appendFrame(ctx.dataRoot, quoteDay, buildFrame(calc, st, hist, bv, idx, tencentFlow, read, hm, clock().toISOString(), cfg, { ladder: ladders.today, pool: (deps.pool ?? defaultPool)(ctx), prevLadder: ((d) => (d ? ladders.get(d) : null))(prevLadderDay(ladders.today, quoteDay, hist.prevDay?.date ?? null)) }), cfg.replay.keep_days); } catch { /* 这一帧没落下 */ }
    }
    if (want.has("gate")) gate = gateData(calc, hist, idx, closes, frozen, { hm, open, phase }, cfg);
  }

  const calcBlock = <T>(data: T | null): BoardBlock<T> => ({ data, reason: data === null ? idle ?? "正在算" : null, as_of: data !== null && calc ? calc.scannedAt : null, stale: false });
  const late = calc && session && nowMs - Date.parse(calc.scannedAt) > 120_000;
  const mark = <T>(b: BoardBlock<T>): BoardBlock<T> => (late && b.data !== null ? { ...b, stale: true, reason: `全市场扫描已经 ${Math.round((nowMs - Date.parse(calc!.scannedAt)) / 60_000)} 分钟没更新` } : b);

  let flowBlock: BoardBlock<FlowData> | null = null;
  if (want.has("flow")) {
    flowBlock = !quoteDay ? { data: null, reason: "交易日历没取到，不知道该看哪一天", as_of: null, stale: false }
      : preOpen ? { data: null, reason: "09:15 集合竞价开始后才有今天的板块资金流", as_of: null, stale: false } : block(flow!.slot, flow!.data, null);
  }
  const first = (s: Slot<unknown>, has: boolean) => !has && s.inflight !== null;
  const updating = building && !u || (want.has("flow") && first(st.rank, !!flow?.data)) || !!st.auctionInflight;
  return {
    date: bv.date, clock: bv.clock, phase, trading_day: bv.trading_day, quote_day: quoteDay, session,
    poll_ms: updating || bv.updating ? 2_000 : session ? THEMES_POLL_MS : open && phase === "lunch" ? 60_000 : 120_000, updating: updating || bv.updating,
    universe,
    themes: want.has("themes") ? mark(calcBlock(calc ? themesBlockData(calc, opts.themes_limit ?? THEMES_LIMIT) : null)) : null,
    flow: flowBlock,
    ladder: want.has("ladder") ? mark(calcBlock(calc && hist ? ladderData(calc, hist, closed && ladders.today?.settled === true, cfg) : null)) : null,
    dragon: want.has("dragon") ? mark(calcBlock(calc && hist ? dragonData(calc, st, hist, cfg) : null)) : null,
    vane: want.has("vane") ? mark(calcBlock(calc && hist ? vaneData(calc, st, hist, idx, st.idx.reason, cfg) : null)) : null,
    gate: want.has("gate") ? mark(calcBlock(gate)) : null,
    auction: want.has("auction") ? auctionBlock(ctx, st, { quoteDay, open, hm, phase, owner, drive: driveFetch }, scan, ladders.today, cfg, fetch) : null,
    source: THEMES_SOURCE,
  };
}

// ---------------------------------------------------------------- 点开一个题材 / 一只票

const TENCENT_INDEX_NOTE = "腾讯板块指数（腾讯编的指数，不是成分股流通市值加权）";
async function seriesOf(ctx: ServiceContext, code: string, fetch: Fetch, signal: AbortSignal): Promise<SeriesResult["boards"][number] | string> {
  try {
    const r = await fetch(ctx, { endpoint: "tx_board_series", args: { codes: [code], count: 120 }, signal });
    const res = resultOf<SeriesResult>(r.envelope);
    return failed(r.envelope) || !res?.boards[0] ? failedNote(r.envelope) || "序列没取到" : res.boards[0];
  } catch (e) {
    if (signal.aborted) throw e;
    return e instanceof Error ? e.message.slice(0, 100) : "序列没取到";
  }
}
const pctOf = (price: number, prev: number | null) => (prev && prev > 0 ? roundTo((price / prev - 1) * 100, 2) : null);

export async function watchDetail(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: ThemesDeps = {}): Promise<ThemeDetail | StockDetail> {
  const fetch: Fetch = deps.fetch ?? fetchEndpoint;
  const cfg = watchConfig(ctx);
  const st = stateOf(ctx);
  const code = typeof body.code === "string" ? body.code : "";
  const c = st.calc;
  if (body.kind === "theme") {
    if (!/^pt[0-9A-Za-z]{6,10}$/.test(code)) throw new ServiceError("bad_request", "code 要是题材代码（pt 开头）");
    const u = c?.u ?? latestUniverse(ctx.dataRoot);
    const def = u?.themes.find((t) => t.code === code);
    if (!u || !def) throw new ServiceError("not_found", `题材名单里没有 ${code}`);
    const ser = await seriesOf(ctx, code, fetch, signal);
    const s = typeof ser === "string" ? null : ser;
    const err = (p: string) => (typeof ser === "string" ? ser : ser.errors[p] ?? "没取到");
    // 分时：本机每分钟聚合的优先（要攒够 30 个点），否则用腾讯板块指数
    const m = c && (st.minutes?.day === c.day ? st.minutes : readMinutes(ctx.dataRoot, c.day));
    const own = m?.series.get(code);
    let minute: DetailSeries | null = null;
    if (m && own && own.filter((v) => v !== null).length >= 30) minute = { date: m.day, source: "成分股流通市值加权（本机每分钟聚合）", points: m.times.map((time, i) => ({ time, pct: own[i] ?? null })) };
    else if (s?.minute) minute = { date: s.minute.date, source: TENCENT_INDEX_NOTE, points: s.minute.points.map((p) => ({ time: p.time, price: p.price, pct: pctOf(p.price, s.minute!.prev_close) })) };
    const parent = def.parent ? u.themes.find((t) => t.code === def.parent)?.name ?? null : null;
    return {
      kind: "theme", code, name: def.name, stat: c?.byCode.get(code) ?? null,
      def: { kind: def.kind, level: def.level, parent: def.parent, parent_name: parent, parent_overlap: def.parent_overlap, cross: def.cross, members: def.members.length },
      members: c ? themeMembers(def, c.u, c.qmap, c.ladder, st.hist?.recent ?? null, cfg.roles.recent_days) : null, members_reason: c ? null : "还没有今天的全市场报价，成分股的实时读数出不来",
      minute, minute_reason: minute ? null : err("minute"),
      kline: s?.kline ? { bars: s.kline.bars, source: TENCENT_INDEX_NOTE } : null, kline_reason: s?.kline ? null : err("kline"),
      fund: s?.fund ? { date: s.fund.date, points: s.fund.points, basis: TENCENT_BASIS } : null, fund_reason: s?.fund ? null : err("fund"),
      history: st.hist?.byTheme.get(code) ?? [],
    };
  }
  if (body.kind === "stock") {
    if (!/^\d{6}$/.test(code)) throw new ServiceError("bad_request", "code 要是 6 位股票代码");
    const sym = symbolOf(code);
    if (!sym) throw new ServiceError("bad_request", `${code} 不是沪深北的股票代码`);
    const ser = await seriesOf(ctx, sym, fetch, signal);
    const s = typeof ser === "string" ? null : ser;
    const err = (p: string) => (typeof ser === "string" ? ser : ser.errors[p] ?? "没取到");
    const q = c?.qmap.get(sym) ?? null;
    const themes = c ? (defsOf(st, c.u).ofStock.get(sym) ?? []).flatMap((tc) => { const d = defsOf(st, c.u).by.get(tc), x = c.byCode.get(tc);
      return d ? [{ code: tc, name: d.name, level: d.level as number, grade: x?.grade ?? null, grade_label: x?.grade_label ?? null, pct: x?.pct ?? null, limit_up: x?.limit_up ?? null, limit_down: x?.limit_down ?? null }] : []; })
      .sort((a, b) => (b.grade ?? 0) - (a.grade ?? 0) || (b.limit_up ?? 0) - (a.limit_up ?? 0)) : [];
    // 北交所的成交量单位和沪深不一样，均价线只在算出来落在价格附近时给
    const minute: DetailSeries | null = s?.minute ? { date: s.minute.date, source: "腾讯分时", points: s.minute.points.map((p) => {
      const avg = p.amount_cum && p.volume_cum && p.volume_cum > 0 ? p.amount_cum / (p.volume_cum * 100) : null;
      return { time: p.time, price: p.price, pct: pctOf(p.price, s.minute!.prev_close), avg: avg !== null && Math.abs(avg / p.price - 1) < 0.25 ? roundTo(avg, 3) : null };
    }) } : null;
    return {
      kind: "stock", code, name: q?.name ?? (c?.u.stocks[sym]?.[0] ?? code),
      quote: q ? { price: q.price, pct: q.pct === null ? null : roundTo(q.pct, 2), open: q.open, high: q.high, low: q.low, last_close: q.last_close, amount_yuan: q.amount === null ? null : Math.round(q.amount * 1e4), limit: limitStateOf(q), quote_time: q.quote_time } : null,
      themes, minute, minute_reason: minute ? null : err("minute"),
      kline: s?.kline ? { bars: s.kline.bars, source: "腾讯日线（前复权）" } : null, kline_reason: s?.kline ? null : err("kline"),
      fund: s?.fund ? { date: s.fund.date, points: s.fund.points, basis: TENCENT_BASIS } : null, fund_reason: s?.fund ? null : err("fund"),
    };
  }
  throw new ServiceError("bad_request", "kind 只能是 theme 或 stock");
}

const isPart = (v: unknown): v is ThemesPart => typeof v === "string" && (THEMES_PARTS as readonly string[]).includes(v);
// ---------------------------------------------------------------- 一批个股的读数（自选股面板用）

export const STOCKS_MAX = 200;
export interface StockRead {
  code: string; name: string; price: number | null; pct: number | null; amount_yuan: number | null;
  /** 流通市值（元）：报价里的流通市值，没有时用名单快照里的 */
  float_cap_yuan: number | null;
  /** 总市值（元）：名单快照里的总市值按现价折算，是估算 */
  total_cap_yuan: number | null;
  limit: LimitState;
  /** 所属题材：所在二级题材里等级最高的那个；没有二级题材时用一级 */
  theme: { code: string; name: string; level: number; grade: number; grade_label: string; pct: number | null; limit_up: number; limit_down: number } | null;
  other_themes: string[];
}
export interface StocksView { quote_day: string | null; as_of: string | null; rows: StockRead[]; reason: string | null; notes: string[] }

/**
 * `POST {action:"stocks", codes:[…]}`：一批个股此刻的报价、市值和所属题材，都从最近一轮全市场扫描和题材名单里读，不另外取数。
 * 页面传自选股的代码；这里不读台账，也不带股数、成本。
 */
export function watchStocks(ctx: ServiceContext, body: Record<string, unknown>): StocksView {
  if (!Array.isArray(body.codes) || body.codes.length > STOCKS_MAX || body.codes.some((c) => typeof c !== "string" || !/^\d{6}$/.test(c))) throw new ServiceError("bad_request", `codes 要是最多 ${STOCKS_MAX} 个六位代码`);
  const codes = [...new Set(body.codes as string[])];
  const snap = themesSnapshot(ctx);
  if (!snap) return { quote_day: null, as_of: null, rows: [], reason: "还没有今天的题材读数（全市场扫描和题材名单都要先有）", notes: [] };
  const rows: StockRead[] = codes.map((code) => {
    const sym = symbolOf(code) ?? "";
    const q = snap.qmap.get(sym) ?? null, s = snap.u.stocks[sym] ?? null;
    const { main, others } = mainThemeOf(snap.ofStock.get(sym) ?? [], snap.byCode);
    const floatYi = q?.float_cap ?? s?.[1] ?? null;
    const totalYi = s && s[2] !== null ? (q?.price && s[3] && s[3] > 0 ? s[2] * (q.price / s[3]) : s[2]) : null;
    return {
      code, name: q?.name || s?.[0] || code, price: q?.price ?? null, pct: q && q.pct !== null ? roundTo(q.pct, 2) : null,
      amount_yuan: q && q.amount !== null ? Math.round(q.amount * 1e4) : null,
      float_cap_yuan: floatYi === null ? null : Math.round(floatYi * 1e8), total_cap_yuan: totalYi === null ? null : Math.round(totalYi * 1e8),
      limit: q ? limitStateOf(q) : null,
      theme: main ? { code: main.code, name: main.name, level: main.level, grade: main.grade, grade_label: main.grade_label, pct: main.pct, limit_up: main.limit_up, limit_down: main.limit_down } : null,
      other_themes: others.slice(0, 6).map((x) => x.name),
    };
  });
  const missing = rows.filter((r) => r.price === null).length;
  return { quote_day: snap.day, as_of: snap.scanned_at, rows, reason: null,
    notes: ["总市值是名单快照里的总市值按现价折算的估算", ...(missing ? [`${missing} 只没有今日报价（停牌、北交所未扫到或代码不在全市场扫描里）`] : [])] };
}

export async function shortlineWatchThemesAct(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: ThemesDeps = {}): Promise<WatchThemesView | ThemeDetail | StockDetail | StocksView> {
  if (body.action === "detail") return watchDetail(ctx, body, signal, deps);
  if (body.action === "stocks") return watchStocks(ctx, body);
  if (body.action !== "poll") throw new ServiceError("bad_request", "action 只能是 poll、detail 或 stocks");
  const parts = Array.isArray(body.parts) ? body.parts.filter(isPart) : undefined;
  const src = body.flow_source;
  if (src !== undefined && src !== "tencent" && src !== "eastmoney" && src !== "sina") throw new ServiceError("bad_request", "flow_source 只能是 tencent、eastmoney 或 sina");
  const limit = typeof body.themes_limit === "number" && Number.isInteger(body.themes_limit) && body.themes_limit >= 0 && body.themes_limit <= 2000 ? body.themes_limit : undefined;
  return shortlineWatchThemes(ctx, true, { parts, flow_source: src, themes_limit: limit }, signal, deps);
}
