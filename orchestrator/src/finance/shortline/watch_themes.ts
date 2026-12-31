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
 * | 题材资金流向 | 自动按候补顺序：腾讯板块榜 tx_board_rank → 东财逐只主力净额 em_stock_flow × 题材成分名单自己汇总（数据页转发 → push2）；可手动只用其中一个，新浪 sina_board_flow 只当对照 | 腾讯 30 秒，东财 90 秒 |
 * | 资金流折线 | 腾讯时 tx_board_series（整天由腾讯给）；东财时本机每取一次记一个点（从切过去那一刻起攒）；同一天不拼接两个源 | 60 秒 |
 * | 指数 | tx_quotes_batch | 15 秒 |
 * | 竞价榜 | 全市场扫描（见 watch_auction.ts） | 跟着扫描，09:25 定格 |
 *
 * 落盘（都在 `<数据根>/shortline/` 下，只由「主进程」写：持续监测在后台进程里跑时是它，否则是本机 API 进程）：
 * `theme-minutes/<日>.json` 题材分时（每分钟一个加权涨跌幅）、`theme-days/<日>.json` 收盘记录、`gate/<日>.json` 10:30 / 14:30 的判定、
 * `auction/<日>.json` 竞价榜、`watch-events/<日>.jsonl` 事件（判定时记着的在 `watch-event-state.json`）、`replay/<日>.jsonl` 回放帧。
 *
 * 这里没有任何持仓、成交、金额；持仓管理在 watch_positions.ts，只在本机算。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { ServiceError, fetchEndpoint, ledgerSnapshot, type ServiceContext } from "../../service.ts";
import { MY_STOCK_KINDS } from "../holdings.ts";
import { failedNote, rowsOf } from "../schedule.ts";
import { roundTo } from "./history.ts";
import { marketQuotes, marketScanMeta, settledScan, type MarketQuote } from "./market_scan.ts";
import { marketDrivenElsewhere, writePrivateJson } from "./monitor_state.ts";
import { gateRead, type GateReadings, type GateRead } from "./open_gate.ts";
import {
  aggregateThemes, divergentThemes, isWideTheme, limitStateOf, mainThemeOf, mergeSameBatch, notWide, symbolOf, mainlineOf, marketBreadth, quoteMap, rolesOf, strongestThemes, STRONG_MIN_LIMIT_UPS, themeDayCount, themeHistory, themeMembers, todays, withGrades,
  type DayRow, type LadderInfo, type LimitState, type MarketBreadth, type PanelDay, type QuoteMap, type SameBatch, type StrongTheme, type ThemeDay, type ThemeMembers, type ThemeStat,
} from "./theme_calc.ts";
import { noDataOf, stockMinuteLine, type SeriesItem, type SeriesPart, type SeriesResult } from "./series_chain.ts";
import { readSeries, type SeriesWant } from "./theme_series.ts";
import { clockOf } from "./intraday.ts";
import { cooling, describeRecord, humanReason, noteFallback, recordSource, runChain, sourceRecords, SOURCE_LABEL, IFACE_LABEL, type SourceId, type SourceRecord, type Tried } from "./source_fallback.ts";
import { applyEmMap, emCall, emMapFile, emMapRunning, emSummary, emSymbol, kickEmMap, readEmMap, type EmMap, type EmSummary } from "./theme_em_supplement.ts";
import { ownThemeKline } from "./theme_kline.ts";
import { kickUniverse, latestUniverse, readUniverse, resultOf, universeBuilding, universeError, universeFile, type RankResult, type ThemeDef, type Universe } from "./theme_universe.ts";
import { auctionCandidates, auctionFixed, auctionMatching, auctionRebuilt, readAuction, saveAuction, BASIS_FIXED, BASIS_MATCHING, type AuctionData } from "./watch_auction.ts";
import {
  CLOSE_EVERY_MS, IDLE_EVERY_MS, LUNCH_EVERY_MS, block, boardLadders, drive, shortlineWatchBoard, slot, wantSettledLadder,
  type BoardBlock, type BoardDeps, type BoardLadders, type LadderDay, type RankRow, type RanksData, type Slot, type WatchBoardView,
} from "./watch_board.ts";
import { watchConfig, type WatchConfig } from "./watch_config.ts";
import { appendEvents, detectEvents, loadEvents, loadEventState, newEventState, saveEventState, type EventSnap, type EventState } from "./watch_events.ts";
import { appendFrame, REPLAY_START, type ReplayBlock, type ReplayFrame, type ReplayThemeRow } from "./watch_replay.ts";
import { closingDown, myStocks, readPublicWatch, wquotesOf, type Phase, type WQuote } from "./watch.ts";
import { dateFormat } from "../../intl_cache.ts";

export const RANK_EVERY_MS = 30_000;
export const INDEX_EVERY_MS = 15_000;
export const SERIES_EVERY_MS = 60_000;
export const ALT_FLOW_EVERY_MS = 60_000;
/** 东财逐只主力净额：数据页转发一轮约 15 次请求（东财请求跨进程串行、间隔 1 秒），所以比腾讯慢一些 */
export const EM_FLOW_EVERY_MS = 90_000;
export const THEMES_POLL_MS = 15_000;
export const THEMES_LIMIT = 300;
export const INDICES: readonly { symbol: string; code: string; name: string }[] = [
  { symbol: "sh000001", code: "000001", name: "上证指数" }, { symbol: "sz399001", code: "399001", name: "深证成指" }, { symbol: "sz399006", code: "399006", name: "创业板指" },
  { symbol: "sh000688", code: "000688", name: "科创50" }, { symbol: "sh000300", code: "000300", name: "沪深300" }, { symbol: "bj899050", code: "899050", name: "北证50" },
];
export const THEMES_SOURCE = "腾讯板块（名单、板块榜、板块序列）+ 东财板块按名称补充名单、全市场扫描（腾讯报价，东财 / 新浪候补）、东财涨停池、回测面板与本机收盘记录；资金流按 腾讯 → 东财 自动候补，新浪只当对照";

// ---------------------------------------------------------------- 形状

export interface UniverseInfo { date: string | null; built_at: string | null; counts: Universe["counts"] | null; building: boolean; stale: boolean; reason: string | null; rule: string | null; source: string | null;
  /** 东财补充（映射、补的成分和题材）；没补过是 null */
  em: (EmSummary & { running: boolean; note: string | null }) | null }
export interface ThemesData { date: string; scanned_at: string; sample: number; total: { level1: number; level2: number }; level1: ThemeStat[]; level2: ThemeStat[]; truncated: boolean; notes: string[] }

/** auto = 按候补顺序（腾讯 → 东财）；其余 = 只用这一个 */
export type FlowSource = "auto" | "tencent" | "eastmoney" | "sina";
export type FlowUsed = Exclude<FlowSource, "auto">;
export interface FlowRow { code: string; name: string; level: 1 | 2 | null; pct: number | null; net_yuan: number | null; in_yuan: number | null; out_yuan: number | null; amount_yuan: number | null;
  /** 本机汇总时：有主力净额的成分股只数 / 成分股只数（源站自带的板块值没有这两项） */
  covered?: number | null; members?: number | null }
export interface FlowSeries { date: string; codes: string[]; points: Record<string, { time: string; net_yuan: number }[]>; note: string;
  /** 整条线是哪个源的（同一天不拼接两个源） */
  source?: FlowUsed; source_label?: string;
  /** 从几点起有点（东财那条是本机从切过去那一刻起攒的） */
  from?: string | null }
export interface FlowData {
  /** 这一份实际用的源（auto 时是候补里取到的那个） */
  source: FlowUsed; source_label: string;
  /** 这个源的「净额」是什么口径 */
  basis: string;
  date: string | null;
  net_in: FlowRow[]; net_out: FlowRow[]; amount: FlowRow[]; total: number;
  series: FlowSeries | null; series_reason: string | null;
  sources: { id: FlowSource; label: string; basis: string }[];
  /** 页面要的是哪个（auto / 指定某个） */
  requested?: FlowSource;
  /** 东财时走的哪条路（东财 push2 / 东财数据页转发） */
  route?: string | null;
  /** 候补顺序里每个源这一轮的情况 */
  tried?: Tried[];
  /** 今天换过几次源、几点换的（auto 时） */
  switches?: { at: string; from: FlowUsed; to: FlowUsed }[];
  /** 本机汇总时的覆盖说明 */
  coverage?: string | null;
}
/** 盯盘「数据与口径」里每块数据此刻用的源 */
export interface DataSourceRow { block: string; source: string; basis: string | null; note: string | null }
export interface SourceStatusRow { source: SourceId; source_label: string; iface: string; iface_label: string; ok: boolean; at: string; reason: string | null; cool_until: string | null; fallback_to: string | null; text: string }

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
  /** 涨停的是同一批票的其他题材：并在这一行里，不再各占一行 */
  same?: string[];
  leaders: Leader[];
  /** 涨停梯队：按连板数从高到低 */
  tiers: { boards: number; stocks: { code: string; name: string; first_seal: string | null; pct: number | null }[] }[];
}
export interface DragonData {
  prev: { date: string; note?: string | null; themes: { code: string; name: string; limit_up: number; highest: number; grade: number; same?: string[]; leaders: (Leader & { prev_pct: number | null })[] }[] } | null;
  prev_reason: string | null;
  today: { date: string; themes: DragonTheme[] };
  notes: string[];
}

export interface VaneThemeRow { code: string; name: string; pct: number | null; limit_up: number; limit_down: number; up: number; down: number; priced: number; grade: number; pullback_pct: number | null; same?: string[]; leaders: Leader[] }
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
  /** 每块数据此刻用的哪个源、什么口径 */
  data_sources?: DataSourceRow[];
  /** 各源各接口最近一次的成败、冷却 */
  sources_status?: SourceStatusRow[];
}

export interface MinutePointPct { time: string; pct: number | null; price?: number | null; avg?: number | null }
/** fetched_at：从上游取到的时刻（本机自己算的没有） */
export interface DetailSeries { date: string; source: string; points: MinutePointPct[]; fetched_at?: string }
export interface ThemeDetail {
  kind: "theme"; code: string; name: string;
  /** 答的那天（北京日期）：浏览器记住的只在当天拿出来 */
  date?: string;
  /** 走势正在后台取（第一次取，或手上的过期了先给着）：页面隔一两秒再问 */
  updating?: boolean;
  stat: ThemeStat | null; def: { kind: string; level: number; parent: string | null; parent_name: string | null; parent_overlap: number | null; cross: boolean; members: number };
  members: ThemeMembers | null; members_reason: string | null;
  minute: DetailSeries | null; minute_reason: string | null;
  kline: { bars: { date: string; open: number; close: number; high: number; low: number; volume: number | null }[]; source: string; fetched_at?: string } | null; kline_reason: string | null;
  fund: { date: string; points: { time: string; main_net_yuan: number | null; super_net_yuan: number | null; big_net_yuan: number | null }[]; basis: string; source?: string; fetched_at?: string } | null; fund_reason: string | null;
  history: ThemeDay[];
  /** 逐日历史没取到的原因;取到了是 null */
  history_reason?: string | null;
  /** 分时、日 K、分钟资金流各自按候补顺序试了哪些源 */
  tried?: { minute: Tried[]; kline: Tried[]; fund: Tried[] };
  /** 对应的东财板块（按名称映射），没有是 null */
  em_board?: { code: string; name: string } | null;
}
export interface StockDetail {
  kind: "stock"; code: string; name: string; updating?: boolean;
  quote: { price: number | null; pct: number | null; open: number | null; high: number | null; low: number | null; last_close: number | null; amount_yuan: number | null; limit: "up" | "down" | null; quote_time: string } | null;
  themes: { code: string; name: string; level: number; grade: number | null; grade_label: string | null; pct: number | null; limit_up: number | null; limit_down: number | null }[];
  minute: DetailSeries | null; minute_reason: string | null;
  kline: ThemeDetail["kline"]; kline_reason: string | null;
  fund: ThemeDetail["fund"]; fund_reason: string | null;
  tried?: { minute: Tried[]; kline: Tried[]; fund: Tried[] };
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

function readDayRecord(dataRoot: string, date: string): (PanelDay & { final: boolean }) | null {
  try {
    const j = JSON.parse(fs.readFileSync(dayRecordFile(dataRoot, date), "utf8")) as { date?: string; final?: boolean; rows?: Record<string, [number, number, number, number | null, string | null]> };
    if (j.date !== date || !j.rows) return null;
    return { date, final: j.final === true, rows: new Map(Object.entries(j.rows).map(([s, r]) => [s, { zt: r[0] === 1, dt: r[1] === 1, boards: r[2] ?? 0, pct: r[3] ?? null, first_seal: r[4] ?? null }])) };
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
  ladders?: (ctx: ServiceContext) => BoardLadders;
  history?: (ctx: ServiceContext, before: string, n: number) => PanelDay[];
  /** 这个进程负不负责落盘（分时、事件、回放帧、定格）。默认：持续监测没在别的进程里跑就负责 */
  owner?: (ctx: ServiceContext) => boolean;
  universe?: (ctx: ServiceContext, onOrBefore: string) => Universe | null;
  /** 行情池里有哪些票（自选、持有）；默认读台账 */
  pool?: (ctx: ServiceContext) => FrameExtras["pool"] | Promise<FrameExtras["pool"]>;
  /** 这一次用的盯盘规则(调用方已经取过就传进来,不再读一遍);不给就读一次 */
  cfg?: WatchConfig;
  /** 按另一套盯盘规则算(后台进程替改过规则的用户算,见 watch_warm.ts):计算缓存和「新题材」记录单独一份,取到的数据和默认那份共用 */
  lane?: string;
  /**
   * 个股、题材成分这几个读数从哪儿查(点开题材 / 个股、自选股面板):不给 = 本进程最近一次算好的(themesSnapshot);
   * 只读快照的进程(双进程形态的本机 API)给的是按后台发布的共用快照拼好的(watch_warm.ts 的 servedLookup),null = 还没有
   */
  lookup?: ThemesLookup | null;
  /** 给了 = 走势存货由后台进程按时续着：告诉它这几个题材有人在看（theme_detail_warm.ts），本进程只在它没跟上时才自己取 */
  kept?: (codes: string[]) => void;
}

interface AltFlow { date: string | null; rows: FlowRow[] }
/** 东财逐只主力净额（这一轮）：带前缀的代码 → 元 */
interface EmFlowRaw { date: string; at: string; hm: string; route: SourceId; net: Map<string, number>; expected: number | null; got: number }
/** 东财那条折线：本机每取到一次东财净额，按题材汇总记一个点 */
interface EmSeries { day: string; times: string[]; by: Map<string, (number | null)[]>; savedAt: number }
interface SeriesRaw { date: string; by: Map<string, { time: string; net_yuan: number }[]> }
interface PrevPool { date: string; note?: string; strongest: string[]; /** 各题材的龙一，按回测面板那套挑法（不并同一批、不去大名单）：开仓打分的「龙头跌停只数」用它 */ firsts: string[]; themes: { def: ThemeDef; limit_up: number; highest: number; grade: number; same: string[]; leaders: { code: string; name: string; roles: string[]; facts: string[]; boards: number; first_seal: string | null; prev_pct: number | null }[] }[] }
interface Hist { key: string; /** 要了几天(盯盘规则里历史天数、近几日涨停天数取大的) */ span: number; days: PanelDay[]; byTheme: Map<string, ThemeDay[]>; recent: Map<string, number>; prevDay: PanelDay | null; pool: PrevPool | null }
interface Calc {
  stamp: string; day: string; scannedAt: string; u: Universe; qmap: Map<string, MarketQuote>; ladder: Map<string, LadderInfo> | null;
  stats: ThemeStat[]; byCode: Map<string, ThemeStat>; breadth: MarketBreadth;
  /** 主线、最强都去掉了按地区、政策圈的大名单，涨停的是同一批票的并成一个 */
  strongest: (StrongTheme<ThemeStat> & { same: string[] })[]; divergent: ReturnType<typeof divergentThemes<ThemeStat>>; mainline: SameBatch<ThemeStat>[];
  /** 此刻的涨停、跌停家数，不含 ST：和页面最上面那一排（东财涨停、跌停池）同口径，「跌停家数增加」的事件用它 */
  limits: { up: number; down: number };
}
interface Minutes { day: string; times: string[]; series: Map<string, (number | null)[]>; dirtyAt: number; savedAt: number }
interface State {
  rank: Slot<RankResult>; emFlow: Slot<EmFlowRaw>; sina: Slot<AltFlow>; idx: Slot<Map<string, WQuote>>; series: Slot<SeriesRaw>;
  emSeries: EmSeries | null; flowUsed: { day: string; last: FlowUsed | null; switches: { at: string; from: FlowUsed; to: FlowUsed }[] };
  emMap: { stamp: number; m: EmMap } | null; merged: { key: string; u: Universe } | null;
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
    st = { rank: slot(), emFlow: slot(), sina: slot(), idx: slot(), series: slot(), emSeries: null, flowUsed: { day: "", last: null, switches: [] }, emMap: null, merged: null,
      hist: null, calc: null, minutes: null,
      events: { day: "", st: newEventState() }, entered: { day: "", at: new Map(), seen: new Set(), primed: false }, frameAt: "", recordDay: "", sealAt: "", defsBy: null,
      auctionInflight: null, auctionTriedAt: 0 };
    states.set(ctx.dataRoot, st);
  }
  return st;
};
/** 按另一套规则算时自己留一份的字段(都跟规则有关);其余(取数槽位、名单、分钟聚合)读写都落在默认那份上 */
const LANE_OWN: ReadonlySet<PropertyKey> = new Set<keyof State>(["hist", "calc", "entered", "events", "defsBy", "merged", "frameAt", "recordDay", "sealAt"]);
const lanes = new Map<string, State>();
function laneOf(ctx: ServiceContext, lane: string): State {
  const key = `${ctx.dataRoot}\u0000${lane}`;
  let st = lanes.get(key);
  if (!st) {
    const base = stateOf(ctx);
    const own: Record<PropertyKey, unknown> = { hist: null, calc: null, entered: { day: "", at: new Map(), seen: new Set(), primed: false }, events: { day: "", st: newEventState() },
      defsBy: null, merged: null, frameAt: "", recordDay: "", sealAt: "" };
    st = new Proxy(base, {
      get: (target, p) => (LANE_OWN.has(p) ? own[p] : Reflect.get(target, p)),
      set: (target, p, v) => (LANE_OWN.has(p) ? ((own[p] = v), true) : Reflect.set(target, p, v)),
    });
    lanes.set(key, st);
  }
  return st;
}
/** 只留这几套规则的计算缓存(其余的规则没人用了:放掉它们占的内存) */
export function keepLanes(ctx: ServiceContext, keep: readonly string[]): void {
  const prefix = `${ctx.dataRoot}\u0000`, want = new Set(keep);
  for (const key of lanes.keys()) if (key.startsWith(prefix) && !want.has(key.slice(prefix.length))) lanes.delete(key);
}
/** 测试用 */
export function resetWatchThemes(): void { states.clear(); dayCache.clear(); lanes.clear(); }
export async function settleWatchThemes(ctx: ServiceContext): Promise<void> {
  const st = states.get(ctx.dataRoot);
  if (!st) return;
  for (let i = 0; i < 6; i++) {
    const pending = [st.rank.inflight, st.emFlow.inflight, st.sina.inflight, st.idx.inflight, st.series.inflight, st.auctionInflight].filter(Boolean);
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

async function loadRank(ctx: ServiceContext, quoteDay: string, fetch: Fetch, signal: AbortSignal, nowMs: () => number = Date.now): Promise<{ data: RankResult } | { none: string }> {
  let res: RankResult | null = null;
  try {
    const r = await fetch(ctx, { endpoint: "tx_board_rank", args: { board_type: "all" }, consistency: { mode: "fresh" }, signal });
    res = resultOf<RankResult>(r.envelope);
    if (failed(r.envelope) || !res?.boards?.length) throw new Error(failedNote(r.envelope) || "腾讯板块榜没取到");
    recordSource(ctx.dataRoot, "tencent", "board_rank", "ok", null, nowMs());
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    if (!signal.aborted) recordSource(ctx.dataRoot, "tencent", "board_rank", "broken", raw, nowMs());
    throw signal.aborted ? e : new Error(humanReason(raw) ?? "腾讯板块榜没取到");
  }
  const d = /^\d{14}$/.test(res.source_time ?? "") ? `${res.source_time.slice(0, 4)}-${res.source_time.slice(4, 6)}-${res.source_time.slice(6, 8)}` : "";
  if (!d) return { none: "板块行情时间没取到，不知道这份资金流是哪天的，先不用" };
  if (d !== quoteDay) return { none: `源站给的是 ${d} 的板块资金流，不是 ${quoteDay} 的，先不用` };
  return { data: res };
}

/** 新浪板块资金流（新浪自己的分类，对不上题材名单，只当对照） */
async function loadAltFlow(ctx: ServiceContext, fetch: Fetch, signal: AbortSignal): Promise<{ data: AltFlow } | { none: string }> {
  const rows: FlowRow[] = [];
  // 这个源不给数据日期（取数层记的是取数那天）：date 留空，不拿取数日冒充
  const date: string | null = null;
  const errors: string[] = [];
  for (const board_type of ["concept", "industry"]) {
    const r = await fetch(ctx, { endpoint: "sina_board_flow", args: { board_type }, consistency: { mode: "fresh" }, signal });
    if (failed(r.envelope)) { errors.push(failedNote(r.envelope) || `${board_type} 没取到`); continue; }
    for (const row of rowsOf(r.envelope)) {
      const f = (id: string) => num(row.f[id]?.value);
      const net = f("board_net_sina");
      if (net === null) continue;
      rows.push({ code: row.key, name: row.note.split(" 排名")[0] || row.key, level: null, pct: f("board_change_pct_sina"),
        net_yuan: net, in_yuan: f("board_inflow_sina"), out_yuan: f("board_outflow_sina"), amount_yuan: null });
    }
  }
  if (!rows.length) { const raw = errors[0] ?? "板块资金流是空的"; recordSource(ctx.dataRoot, "sina", "board_rank", "broken", raw); throw new Error(humanReason(raw) ?? raw); }
  recordSource(ctx.dataRoot, "sina", "board_rank", "ok");
  return { data: { date, rows } };
}

interface EmFlowResult { rows: { code: string; mkt: number | null; name: string; main_net_yuan: number | null }[]; source_time: string; expected: number | null }
const bjHm = (d: Date) => dateFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
/**
 * 东财逐只主力净额（数据页转发 → push2：网站版服务器上 push2 的列表接口几乎全被断开，2026-12-15；冷却中的那条跳过）。代码按东财市场号 + 题材名单里有没有这只换成带前缀的（不按代码首位猜）；
 * 数据日期不是 quoteDay 的不用。
 */
export async function loadEmFlow(ctx: ServiceContext, quoteDay: string, u: Universe | null, fetch: Fetch, signal: AbortSignal, now: () => Date = () => new Date()): Promise<{ data: EmFlowRaw } | { none: string }> {
  const res = await runChain<EmFlowResult>(ctx.dataRoot, "stock_flow", [{ sources: ["em_relay", "em_push2"], run: (allowed) => emCall<EmFlowResult>(ctx, fetch, "em_stock_flow", {}, allowed, signal) }], () => now().getTime());
  if (!res.data) throw new Error(res.reason ?? "东财逐只主力净额没取到");
  const st = res.data.source_time ?? "";
  const d = /^\d{14}$/.test(st) ? `${st.slice(0, 4)}-${st.slice(4, 6)}-${st.slice(6, 8)}` : "";
  if (!d) return { none: "东财行情时间没取到，不知道这份净额是哪天的，先不用" };
  if (d !== quoteDay) return { none: `东财给的是 ${d} 的主力净额，不是 ${quoteDay} 的，先不用` };
  const has = (sym: string) => !!u && sym in u.stocks;
  const net = new Map<string, number>();
  for (const r of res.data.rows) {
    if (r.main_net_yuan === null) continue;
    const sym = emSymbol(r.code, r.mkt, has);
    if (sym) net.set(sym, r.main_net_yuan);
  }
  if (!net.size) return { none: "东财的净额一只都对不上题材名单里的票" };
  const at = now();
  return { data: { date: d, at: at.toISOString(), hm: bjHm(at), route: res.used!, net, expected: res.data.expected, got: res.data.rows.length } };
}

/**
 * 这个指数今天开出来了没有。撮合前源站回的是昨收、涨跌 0、成交 0：那是「还没有」，不是今天平盘（原来竞价那十分钟指数一排 0.00%，
 * 「上证 ≥ 0%」也算满足，多空判据因此多一条）。光看时刻不够：2026-12-31 09:25:02 上证的时刻已经走到 09:25:00，价还是昨收，09:25:10 才是开盘价
 */
function indexOpened(q: WQuote): boolean {
  const t = q.quote_time.slice(8);
  return !t || t >= "093000" || (t >= "092500" && !!(q.amount_yuan || q.pct));
}

async function loadIndices(ctx: ServiceContext, fresh: boolean, fetch: Fetch, signal: AbortSignal): Promise<{ data: Map<string, WQuote> } | { none: string }> {
  const r = await fetch(ctx, { endpoint: "tx_quotes_batch", args: { codes: INDICES.map((i) => i.symbol) }, ...(fresh ? { consistency: { mode: "fresh" as const } } : {}), signal });
  if (failed(r.envelope)) throw new Error(failedNote(r.envelope) || "指数行情没取到");
  const q = wquotesOf([r.envelope]);
  if (!q.size) return { none: "指数行情是空的" };
  const opened = new Map([...q].filter(([, x]) => indexOpened(x)));
  return opened.size ? { data: opened } : { none: "09:25 集合竞价撮合后才有今天的指数" };
}

async function loadSeries(ctx: ServiceContext, codes: string[], fetch: Fetch, signal: AbortSignal, nowMs: () => number = Date.now): Promise<{ data: SeriesRaw } | { none: string }> {
  const r = await fetch(ctx, { endpoint: "tx_board_series", args: { codes, parts: ["fund"] }, consistency: { mode: "fresh" }, signal });
  const res = resultOf<SeriesResult>(r.envelope);
  // 腾讯回得好好的、只是这些板块还没有分钟资金流（开盘前）：不算腾讯坏了，不进冷却（记成「还没有」）
  const none = noDataOf(r.envelope);
  if (none !== null) { recordSource(ctx.dataRoot, "tencent", "fund", "not_available", none, nowMs()); return { none: "板块分钟资金流是空的" }; }
  if (failed(r.envelope) || !res) { const raw = failedNote(r.envelope) || "板块分钟资金流没取到"; recordSource(ctx.dataRoot, "tencent", "fund", "broken", raw, nowMs()); throw new Error(humanReason(raw) ?? raw); }
  recordSource(ctx.dataRoot, "tencent", "fund", "ok", null, nowMs());
  const by = new Map<string, { time: string; net_yuan: number }[]>();
  let date = "";
  for (const b of res.boards) if (b.fund) { date = b.fund.date; by.set(b.code, b.fund.points.flatMap((p) => (p.main_net_yuan === null ? [] : [{ time: p.time, net_yuan: p.main_net_yuan }]))); }
  return by.size ? { data: { date, by } } : { none: "板块分钟资金流是空的" };
}

// ---------------------------------------------------------------- 计算

const TENCENT_BASIS = "腾讯口径：主力 = 超大单 + 大单（逐笔里单笔 ≥ 20 万元或 ≥ 6 万股），净额 = 主力流入 − 主力流出";
const EM_BASIS = "东财口径：主力 = 超大单 + 大单，按东财自己的大小单阈值（和腾讯逐笔「单笔 ≥ 20 万元或 ≥ 6 万股」不是一个算法，同一只票两家的主力净额不一样）；题材净额 = 题材名单里每只成分股的东财主力净额相加（本机汇总）";
const FLOW_SOURCES: FlowData["sources"] = [
  { id: "auto", label: "自动（腾讯 → 东财）", basis: "按候补顺序取：腾讯板块榜取得到用腾讯，取不到（或在冷却）用东财逐只主力净额按题材名单汇总；两家口径不同，用的哪家写在上面" },
  { id: "tencent", label: "腾讯板块", basis: `${TENCENT_BASIS}；题材代码就是腾讯板块代码、成分就是腾讯的成分，腾讯板块主力净额即这份成分的合计（腾讯不给全市场逐只主力净额的批量接口）；按东财补进名单的成分和题材不在腾讯的数里` },
  { id: "eastmoney", label: "东财（按题材汇总）", basis: EM_BASIS },
  { id: "sina", label: "新浪板块（对照）", basis: "新浪口径：净额 = 流入 − 流出（不分大小单）；板块是新浪自己的分类，和题材名单对不上号；源站不给数据日期；只当对照，不进自动候补" },
];

const ladderInfo = (day: LadderDay | null): Map<string, LadderInfo> | null =>
  day ? new Map(day.levels.flatMap((lv) => lv.stocks.map((s) => [s.code, { boards: s.boards, label: s.label, first_seal: s.first_seal }] as const))) : null;

function buildHist(ctx: ServiceContext, st: State, u: Universe, quoteDay: string, cfg: WatchConfig, history: NonNullable<ThemesDeps["history"]>): Hist {
  const span = Math.max(cfg.grades.history_days, cfg.roles.recent_days);
  const days = history(ctx, quoteDay, span);
  const key = `${u.built_at}|${quoteDay}|${days.map((d) => d.date + (d.note ? "*" : "")).join(",")}|${JSON.stringify(cfg.grades)}|${cfg.roles.recent_days}`;
  if (st.hist?.key === key) return st.hist;
  const byTheme = themeHistory(u, days, cfg.grades);
  const recent = new Map<string, number>();
  for (const d of days.slice(-cfg.roles.recent_days)) for (const [sym, r] of d.rows) if (r.zt) recent.set(sym.slice(2), (recent.get(sym.slice(2)) ?? 0) + 1);
  const prevDay = days[days.length - 1] ?? null;
  let pool: PrevPool | null = null;
  if (prevDay) {
    const stats = u.themes.map((t) => {
      const c = themeDayCount(u, t.members, prevDay), h = byTheme.get(t.code);
      return { def: t, code: t.code, name: t.name, level: t.level as number, grade: h?.[h.length - 1]?.grade ?? 1, wide: isWideTheme(t.name, cfg.grades), ...c };
    });
    const pick = (list: typeof stats, min?: number) => [...new Map([...mainlineOf(list, cfg.grades), ...strongestThemes(list, cfg.vane.strongest_top, min).map((s) => s.theme)].map((s) => [s.code, s])).values()];
    const limitUps = (s: (typeof stats)[number]) => s.def.members.filter((sym) => prevDay.rows.get(sym)?.zt);
    const shown = notWide(stats);
    const leadersIn = (s: (typeof stats)[number]) => {
      const items = s.def.members.flatMap((sym) => { const r = prevDay.rows.get(sym); return r ? [{ sym, r }] : []; });
      const roles = rolesOf(items.map(({ sym, r }) => ({ code: sym.slice(2), pct: r.pct, zt: r.zt, boards: r.boards, first_seal: r.first_seal, recent: recent.get(sym.slice(2)) ?? 0, amount: null })), cfg.roles.recent_days);
      const leaders = items.flatMap(({ sym, r }) => {
        const ro = roles.get(sym.slice(2))!;
        return ro.roles.length ? [{ code: sym.slice(2), name: u.stocks[sym]?.[0] ?? sym.slice(2), roles: ro.roles, facts: ro.facts.map((f) => f.replace("今日", "当日")), boards: r.boards, first_seal: r.first_seal, prev_pct: r.pct === null ? null : roundTo(r.pct, 2) }] : [];
      }).sort((a, b) => leaderRank(a.roles) - leaderRank(b.roles));
      return leaders;
    };
    pool = {
      date: prevDay.date, ...(prevDay.note ? { note: prevDay.note } : {}),
      strongest: mergeSameBatch(strongestThemes(shown, STRONGEST_SCAN, STRONG_MIN_LIMIT_UPS).map((s) => s.theme), limitUps, cfg.vane.strongest_top).map((s) => s.theme.code),
      firsts: pick(stats).slice(0, POOL_THEMES).flatMap((s) => leadersIn(s).filter((l) => l.roles.includes("龙一")).map((l) => l.code)),
      themes: mergeSameBatch(pick(shown, STRONG_MIN_LIMIT_UPS), limitUps, POOL_THEMES).map(({ theme: s, same }) => ({ def: s.def, limit_up: s.limit_up, highest: s.highest, grade: s.grade, same, leaders: leadersIn(s) })),
    };
  }
  st.hist = { key, span, days, byTheme, recent, prevDay, pool };
  return st.hist;
}
/** 主线、上一交易日的龙头池最多列几个题材 */
const POOL_THEMES = 8;
/** 「最强」按名次先取这么多个再并同一批，不会并完只剩一两个 */
const STRONGEST_SCAN = 40;
const leaderRank = (roles: readonly string[]) => (roles.includes("龙一") ? 0 : roles.includes("龙二") ? 1 : 2);

function leadersOf(c: Calc, st: State, code: string, recent: ReadonlyMap<string, number> | null, cfg: WatchConfig): Leader[] {
  const def = defsOf(st, c.u).by.get(code);
  if (!def) return [];
  return themeMembers(def, c.u, c.qmap, c.ladder, recent, cfg.roles.recent_days).ranked.filter((r) => r.roles.length)
    .map((r) => ({ code: r.code, name: r.name, roles: r.roles, facts: r.facts, boards: r.boards, first_seal: r.first_seal, pct: r.pct, limit: r.limit }));
}

function compute(st: State, u: Universe, quoteDay: string, scan: { quotes: MarketQuote[]; completed_at: string }, ladder: LadderDay | null, hist: Hist, cfg: WatchConfig): Calc {
  const stamp = `${quoteDay}|${scan.completed_at}|${ladder ? `${ladder.total}:${ladder.settled}:${ladder.final === true}` : "-"}|${hist.key}|${JSON.stringify(cfg.vane)}`;
  if (st.calc?.stamp === stamp) return st.calc;
  const qmap = quoteMap(scan.quotes, quoteDay);
  const lad = ladderInfo(ladder?.date === quoteDay ? ladder : null);
  const prevMap = hist.prevDay ? new Map([...hist.byTheme].flatMap(([code, list]) => (list.length ? [[code, list[list.length - 1]!] as const] : []))) : null;
  const stats = withGrades(aggregateThemes(u, qmap, lad), prevMap, cfg.grades);
  const by = defsOf(st, u).by, shown = notWide(stats);
  const limitUps = (s: ThemeStat) => (by.get(s.code)?.members ?? []).filter((sym) => { const q = qmap.get(sym); return !!q && limitStateOf(q) === "up"; });
  const ranked = new Map(strongestThemes(shown, STRONGEST_SCAN, STRONG_MIN_LIMIT_UPS).map((x) => [x.theme.code, x]));
  const strongest = mergeSameBatch([...ranked.values()].map((x) => x.theme), limitUps, cfg.vane.strongest_top).map((m) => ({ ...ranked.get(m.theme.code)!, same: m.same }));
  st.calc = {
    stamp, day: quoteDay, scannedAt: scan.completed_at, u, qmap, ladder: lad, stats, byCode: new Map(stats.map((s) => [s.code, s])),
    breadth: marketBreadth(scan.quotes, quoteDay), strongest, divergent: divergentThemes(hist.pool?.strongest ?? [], stats, cfg.vane), mainline: mergeSameBatch(mainlineOf(shown, cfg.grades), limitUps, POOL_THEMES),
    limits: plainLimits(qmap),
  };
  return st.calc;
}

const byHeat = (a: ThemeStat, b: ThemeStat) => b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99) || a.code.localeCompare(b.code);

const isSt = (name: string) => /ST/i.test(name);
function plainLimits(qmap: QuoteMap): { up: number; down: number } {
  let up = 0, down = 0;
  for (const q of qmap.values()) {
    if (isSt(q.name)) continue;
    const lim = limitStateOf(q);
    if (lim === "up") up++; else if (lim === "down") down++;
  }
  return { up, down };
}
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
    for (const code of hist.pool?.firsts ?? []) { const sym = symOf(c.u, code); if (sym) leaders.add(sym); }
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
/** 已保存的题材分时(按文件修改时间留一份，同一版只读一次)。双进程形态下后台进程在写、本机 API 进程只读时用；拿到的只读不改 */
let lastMinutes: { file: string; stamp: number; data: Minutes | null } | undefined;
function savedMinutes(root: string, day: string): Minutes | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const file = minutesFile(root, day);
  let stamp: number;
  try { stamp = fs.statSync(file).mtimeMs; } catch { return null; }
  if (!lastMinutes || lastMinutes.file !== file || lastMinutes.stamp !== stamp) lastMinutes = { file, stamp, data: readMinutes(root, day) };
  return lastMinutes.data;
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

/**
 * 收盘后把当天每只票的涨跌停、连板数、涨跌幅、首封时间记一份（以后算逐日历史用，不依赖回测面板）。
 * 收盘竞价才封回的票，涨停池要晚些才补上（2026-12-09 好当家 15:00 回封，15:28 的池里还没有）：先按上一交易日的板数接着数，
 * 涨停池 17:00 定稿（final）后再按定稿的记一遍。ST 不进涨停池，照旧记 1 板（回测面板的最高板也不含 ST）。
 * 「定稿」看这份涨停池是几点取的，不看「收盘了没有」：原来按后者，15:07 先记的那份就标成定稿，17:00 以后再也没核过（2026-12-28 查线上发现）。
 */
function saveDayRecord(ctx: ServiceContext, st: State, c: Calc, final: boolean, prev: PanelDay | null): void {
  const stage = `${c.day}|${final ? "定稿" : "先记"}`;
  if (st.recordDay === stage || !c.ladder) return;
  const file = dayRecordFile(ctx.dataRoot, c.day);
  st.recordDay = stage;
  if (fs.existsSync(file) && (!final || readDayRecord(ctx.dataRoot, c.day)?.final)) return;
  const rows: Record<string, [number, number, number, number | null, string | null]> = {};
  for (const [sym, q] of c.qmap) {
    const lim = limitStateOf(q), lad = c.ladder.get(sym.slice(2));
    rows[sym] = [lim === "up" ? 1 : 0, lim === "down" ? 1 : 0, lim === "up" ? lad?.boards ?? (isSt(q.name) || !prev?.rows.get(sym)?.zt ? 1 : prev.rows.get(sym)!.boards + 1) : 0, q.pct === null ? null : roundTo(q.pct, 2), lim === "up" ? lad?.first_seal ?? null : null];
  }
  try { writePrivateJson(file, { date: c.day, source: "全市场扫描（腾讯报价）+ 东财涨停池", final, rows }); dayCache.delete(`${ctx.dataRoot}|${c.day}`); } catch { st.recordDay = ""; }
}

/**
 * 涨停股逐分钟的封单金额：盘中每分钟把涨停池里每只票的封单金额记一行（这份历史任何来源都取不到，只能自己攒）。
 * 文件 `<数据根>/shortline/seal-minutes/<日期>.jsonl`，追加写，一行一分钟：
 * `{"t":"HH:MM","at":ISO,"pool_date":日期,"n":只数,"rows":[[代码, 封单金额(元)|null, 连板数, 首封 HHMMSS|null, 最后封板 HHMMSS|null, 炸板次数], …]}`。
 * 只记涨停池里此刻有的票（开板掉出涨停池的那一分钟就没有它）；一分钟一行，先到的留下；封单金额源站没给时是 null，不写 0。不清理旧文件。
 */
export const sealMinutesFile = (dataRoot: string, day: string) => path.join(dataRoot, "shortline", "seal-minutes", `${day}.jsonl`);
/** 最后一列开板次数:候补来源(同花顺)没有这一列时是 null,不当 0 */
export type SealRow = [code: string, seal_fund_yuan: number | null, boards: number, first_seal: string | null, last_seal: string | null, broken_times: number | null];
export function appendSealMinute(dataRoot: string, day: string, hm: string, at: string, ladder: LadderDay): boolean {
  if (ladder.date !== day) return false;
  const rows: SealRow[] = ladder.levels.flatMap((lv) => lv.stocks.map((s): SealRow => [s.code, s.seal_fund ?? null, s.boards, s.first_seal, s.last_seal ?? null, s.broken_times ?? null]));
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

const flowMeta = (id: FlowSource) => FLOW_SOURCES.find((x) => x.id === id)!;
const slotOk = <T>(s: Slot<T>, key: string) => s.key === key && s.data !== null && s.reason === null;
const slotAny = <T>(s: Slot<T>, key: string) => s.key === key && s.data !== null;

/** 东财净额 × 题材名单：每个题材有净额的成分股相加 */
function emRows(raw: EmFlowRaw, u: Universe, c: Calc | null): FlowRow[] {
  return u.themes.map((t) => {
    let sum = 0, n = 0;
    for (const m of t.members) { const v = raw.net.get(m); if (v !== undefined) { sum += v; n++; } }
    const stat = c?.byCode.get(t.code);
    return { code: t.code, name: t.name, level: t.level, pct: stat?.pct ?? null, net_yuan: n ? Math.round(sum) : null, in_yuan: null, out_yuan: null,
      amount_yuan: stat?.amount_yuan ?? null, covered: n, members: t.members.length };
  });
}

/** 东财那条折线：每拿到一份新的东财净额，按题材汇总记一个点（当天累计，元）。只记连续竞价时段 */
function recordEmSeries(ctx: ServiceContext, st: State, raw: EmFlowRaw, u: Universe, owner: boolean, nowMs: number): void {
  if (st.emSeries?.day !== raw.date) st.emSeries = readEmSeries(ctx.dataRoot, raw.date) ?? { day: raw.date, times: [], by: new Map(), savedAt: 0 };
  const m = st.emSeries;
  if (m.times.includes(raw.hm) || (m.times.length && raw.hm < m.times[m.times.length - 1]!)) return;
  m.times.push(raw.hm);
  const i = m.times.length - 1;
  for (const r of emRows(raw, u, null)) {
    if (r.level !== 2) continue;
    let arr = m.by.get(r.code);
    if (!arr) { arr = []; m.by.set(r.code, arr); }
    while (arr.length < i) arr.push(null);
    arr[i] = r.net_yuan;
  }
  if (owner) {
    try { writePrivateJson(emSeriesFile(ctx.dataRoot, raw.date), { date: raw.date, source: "eastmoney", times: m.times, series: Object.fromEntries(m.by) }); m.savedAt = nowMs; } catch { /* 下一次再写 */ }
  }
}
const emSeriesFile = (dataRoot: string, day: string) => path.join(dataRoot, "shortline", "theme-flow-minutes", `${day}-eastmoney.json`);
function readEmSeries(dataRoot: string, day: string): EmSeries | null {
  try {
    const j = JSON.parse(fs.readFileSync(emSeriesFile(dataRoot, day), "utf8")) as { date?: string; times?: string[]; series?: Record<string, (number | null)[]> };
    if (j.date !== day || !Array.isArray(j.times) || !j.series) return null;
    return { day, times: j.times, by: new Map(Object.entries(j.series)), savedAt: 0 };
  } catch { return null; }
}

/** 候补顺序里每个源此刻的情况（给页面看「用的谁、别的为什么没用」） */
function triedOf(dataRoot: string, chain: { source: SourceId; iface: "board_rank" | "stock_flow" }[], used: SourceId | null, nowMs: number): Tried[] {
  return chain.map(({ source, iface }) => {
    if (source === used) return { source, label: SOURCE_LABEL[source], state: "used" as const, reason: null };
    const c = cooling(dataRoot, source, iface, nowMs);
    if (c) return { source, label: SOURCE_LABEL[source], state: "cooling" as const, reason: humanReason(c.reason) };
    const rec = sourceRecords(dataRoot, nowMs).find((r) => r.source === source && r.iface === iface);
    if (rec && !rec.ok) return { source, label: SOURCE_LABEL[source], state: "failed" as const, reason: humanReason(rec.reason) };
    return { source, label: SOURCE_LABEL[source], state: "skipped" as const, reason: used ? "排在前面的源取到了，没用到" : rec ? null : "还没试过" };
  });
}

function flowData(ctx: ServiceContext, st: State, requested: FlowSource, c: Calc | null, u: Universe | null, cfg: WatchConfig, quoteDay: string, nowMs: number): { data: FlowData | null; slot: Slot<unknown> } {
  const top = cfg.flow.top;
  const pack = (source: FlowUsed, rows: FlowRow[], date: string | null, series: FlowSeries | null, seriesReason: string | null, extra: Partial<FlowData>): FlowData => {
    const withNet = rows.filter((r) => r.net_yuan !== null);
    const meta = flowMeta(source);
    return {
      source, source_label: meta.label, basis: meta.basis, date, total: rows.length,
      net_in: withNet.filter((r) => r.net_yuan! > 0).sort((a, b) => b.net_yuan! - a.net_yuan!).slice(0, top),
      net_out: withNet.filter((r) => r.net_yuan! < 0).sort((a, b) => a.net_yuan! - b.net_yuan!).slice(0, top),
      amount: rows.filter((r) => (r.amount_yuan ?? 0) > 0).sort((a, b) => b.amount_yuan! - a.amount_yuan!).slice(0, top),
      series, series_reason: seriesReason, sources: FLOW_SOURCES, requested, route: null, tried: [], switches: [], coverage: null, ...extra,
    };
  };
  if (requested === "sina") {
    return { slot: st.sina, data: st.sina.key === quoteDay && st.sina.data ? pack("sina", st.sina.data.rows, st.sina.data.date, null, "新浪没有逐分钟的板块资金流", {}) : null };
  }
  // 用哪个：auto 时腾讯这一轮取到了就用腾讯，否则东财这一轮取到了用东财，都没有就用手上还留着的（腾讯优先），标 stale
  const txFresh = slotOk(st.rank, quoteDay), emFresh = slotOk(st.emFlow, quoteDay) && !!u;
  let use: FlowUsed | null;
  if (requested === "tencent") use = slotAny(st.rank, quoteDay) ? "tencent" : null;
  else if (requested === "eastmoney") use = slotAny(st.emFlow, quoteDay) && u ? "eastmoney" : null;
  else use = txFresh ? "tencent" : emFresh ? "eastmoney" : slotAny(st.rank, quoteDay) ? "tencent" : slotAny(st.emFlow, quoteDay) && u ? "eastmoney" : null;
  const chain = requested === "tencent" ? [{ source: "tencent" as const, iface: "board_rank" as const }]
    : requested === "eastmoney" ? [{ source: "em_push2" as const, iface: "stock_flow" as const }, { source: "em_relay" as const, iface: "stock_flow" as const }]
    : [{ source: "tencent" as const, iface: "board_rank" as const }, { source: "em_push2" as const, iface: "stock_flow" as const }, { source: "em_relay" as const, iface: "stock_flow" as const }];
  const usedSource: SourceId | null = use === "tencent" ? "tencent" : use === "eastmoney" ? st.emFlow.data?.route ?? null : null;
  const tried = triedOf(ctx.dataRoot, chain, usedSource, nowMs);
  // 今天换过源：记下几点换的（只在 auto 时有意义）
  if (st.flowUsed.day !== quoteDay) st.flowUsed = { day: quoteDay, last: null, switches: [] };
  if (use && requested === "auto" && st.flowUsed.last && st.flowUsed.last !== use) st.flowUsed.switches.push({ at: bjHm(new Date(nowMs)), from: st.flowUsed.last, to: use });
  if (use && requested === "auto") st.flowUsed.last = use;
  const switches = requested === "auto" ? st.flowUsed.switches.slice(-10) : [];
  if (!use) {
    if (requested !== "auto") return { slot: (requested === "eastmoney" ? st.emFlow : st.rank) as Slot<unknown>, data: null };
    // 自动：两家都没取到时把两家的原因都写上（腾讯在前）；腾讯还在取、没失败过时就等腾讯
    if (!st.rank.reason && st.rank.inflight) return { slot: st.rank as Slot<unknown>, data: null };
    const reasons = [st.rank.reason ? `腾讯：${humanReason(st.rank.reason)}` : null, st.emFlow.reason ? `东财：${humanReason(st.emFlow.reason)}` : !u ? "东财：题材名单还没有，没法按题材汇总" : st.emFlow.inflight ? "东财：正在取" : null].filter(Boolean);
    return { slot: { ...st.emFlow, reason: reasons.length ? reasons.join("；") : st.emFlow.reason } as Slot<unknown>, data: null };
  }
  if (use === "eastmoney") {
    const raw = st.emFlow.data!;
    // 腾讯板块榜在失败时，记下这一块由东财顶上
    if (requested === "auto") { try { noteFallback(ctx.dataRoot, "tencent", "board_rank", raw.route, nowMs); } catch { /* 只是记录 */ } }
    const rows = emRows(raw, u!, c).filter((r) => r.level === 2);
    const covered = rows.reduce((a, r) => a + (r.covered ?? 0), 0), members = rows.reduce((a, r) => a + (r.members ?? 0), 0);
    const ser = st.emSeries?.day === quoteDay ? st.emSeries : null;
    const names = new Set(rows.map((r) => r.code));
    let series: FlowSeries | null = null;
    if (ser && ser.times.length) {
      const desc = rows.filter((r) => r.net_yuan !== null).sort((a, b) => b.net_yuan! - a.net_yuan!);
      const codes = [...new Set([...desc.slice(0, cfg.flow.series_top), ...desc.slice(-cfg.flow.series_top)].map((r) => r.code))].filter((k) => names.has(k)).sort();
      const points = Object.fromEntries(codes.map((k) => [k, ser.times.flatMap((time, i) => { const v = ser.by.get(k)?.[i]; return v === null || v === undefined ? [] : [{ time, net_yuan: v }]; })]));
      series = { date: quoteDay, codes, points, source: "eastmoney", source_label: "东财（本机汇总）", from: ser.times[0] ?? null,
        note: `东财没有题材的逐分钟资金流：本机每取到一次东财逐只净额（约 ${Math.round(EM_FLOW_EVERY_MS / 1000)} 秒一次）按题材汇总记一个点，从 ${ser.times[0]} 起；整条线都是东财口径，不和腾讯的拼接` };
    }
    return { slot: st.emFlow as Slot<unknown>, data: pack("eastmoney", rows, raw.date, series, series ? null : "东财的折线从第一次取到东财净额起由本机攒点，还没有点", {
      route: SOURCE_LABEL[raw.route], tried, switches,
      coverage: `${SOURCE_LABEL[raw.route]} ${raw.hm} 取到 ${raw.got} 只的主力净额，对上题材名单 ${raw.net.size} 只；题材成分里有净额的 ${covered}/${members} 只次`,
    }) };
  }
  const raw = st.rank.data!;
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
    note: "逐分钟主力净流入（当日累计，元）；只取净流入、净流出各前几个题材；整条线由腾讯给（整天重算），不和东财的拼接", source: "tencent", source_label: "腾讯", from: null } : null;
  const emOnly = u ? u.themes.filter((t) => t.origin === "eastmoney").length : 0;
  return { slot: st.rank as Slot<unknown>, data: pack("tencent", rows, quoteDay, series, series ? null : st.series.reason ?? "分钟资金流正在取", {
    tried, switches, coverage: emOnly ? `按东财补进名单的 ${emOnly} 个题材腾讯没有板块资金流，不在这一份里` : null,
  }) };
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
  const rows: LadderRow[] = c.stats.filter((s) => s.level === 2 && !s.wide).flatMap((s) => {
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

function trackEntered(root: string, st: State, c: Calc, hm: string, cfg: WatchConfig["vane"], live: boolean): void {
  if (st.entered.day !== c.day) {
    // 盘中重启过：今天已经记下的「新题材」和几点进的接着用
    const was = loadEventState(root, c.day), at = new Map<string, string>();
    if (was.primed) for (const e of loadEvents(root, c.day)) if (e.kind === "new_theme" && e.theme && !at.has(e.theme)) at.set(e.theme, e.ts.slice(0, 5));
    st.entered = { day: c.day, at, seen: was.topSeen, primed: was.primed };
  }
  const top = c.stats.filter((s) => s.level === 2 && !s.wide && s.limit_up >= cfg.new_theme_min_limit_up).sort(byHeat).slice(0, cfg.new_theme_top);
  for (const s of top) {
    if (st.entered.seen.has(s.code)) continue;
    st.entered.seen.add(s.code);
    if (live && st.entered.primed && hm >= cfg.new_theme_after) st.entered.at.set(s.code, hm);
  }
  st.entered.primed = true;
}

function dragonData(c: Calc, st: State, hist: Hist, cfg: WatchConfig): DragonData {
  const themes: DragonTheme[] = c.mainline.map(({ theme: s, same }) => {
    const def = defsOf(st, c.u).by.get(s.code)!;
    const m = themeMembers(def, c.u, c.qmap, c.ladder, hist.recent, cfg.roles.recent_days);
    const all = [...m.ranked, ...m.others].filter((r) => r.limit === "up");
    const tiers = [...new Set(all.map((r) => r.boards))].sort((a, b) => b - a).map((boards) => ({ boards, stocks: all.filter((r) => r.boards === boards)
      .sort((a, b) => (a.first_seal ?? "999999").localeCompare(b.first_seal ?? "999999") || a.code.localeCompare(b.code)).map((r) => ({ code: r.code, name: r.name, first_seal: r.first_seal, pct: r.pct })) }));
    return { code: s.code, name: s.name, grade: s.grade, grade_label: s.grade_label, limit_up: s.limit_up, limit_down: s.limit_down, pct: s.pct,
      new_entry: st.entered.at.has(s.code), entered_at: st.entered.at.get(s.code) ?? null, ...(same.length ? { same } : {}),
      leaders: m.ranked.filter((r) => r.roles.length).map((r) => ({ code: r.code, name: r.name, roles: r.roles, facts: r.facts, boards: r.boards, first_seal: r.first_seal, pct: r.pct, limit: r.limit })), tiers };
  });
  // 盘中新进前列、但还没到主线档的题材也列出来
  for (const [code, at] of st.entered.at) {
    const s = c.byCode.get(code);
    if (s && !themes.some((t) => t.code === code || t.same?.includes(s.name))) themes.push({ code, name: s.name, grade: s.grade, grade_label: s.grade_label, limit_up: s.limit_up, limit_down: s.limit_down, pct: s.pct, new_entry: true, entered_at: at, leaders: leadersOf(c, st, code, hist.recent, cfg), tiers: [] });
  }
  const pool = hist.pool;
  return {
    prev: pool ? { date: pool.date, note: pool.note ?? null, themes: pool.themes.map((t) => ({ code: t.def.code, name: t.def.name, limit_up: t.limit_up, highest: t.highest, grade: t.grade, ...(t.same.length ? { same: t.same } : {}),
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
/** 一个都没有时给空表，页面才写得出为什么没有（原来给六行空的，原因从来显示不出来） */
function indexRows(idx: Map<string, WQuote> | null, ymd: string): TodayVaneData["market"]["indices"] {
  const rows = INDICES.map((i) => { const q = idx?.get(i.code); const ok = q && q.quote_time.startsWith(ymd); return { symbol: i.symbol, name: i.name, price: ok ? q.price : null, pct: ok ? q.pct : null }; });
  return rows.some((r) => r.price !== null) ? rows : [];
}
function vaneData(c: Calc, st: State, hist: Hist, idx: Map<string, WQuote> | null, idxReason: string | null, cfg: WatchConfig): TodayVaneData {
  const weights = c.stats.filter((s) => s.level === 1).sort((a, b) => b.float_cap_yi - a.float_cap_yi).slice(0, cfg.vane.weight_themes)
    .map((s) => ({ code: s.code, name: s.name, pct: s.pct, float_cap_yi: s.float_cap_yi, limit_up: s.limit_up, limit_down: s.limit_down, up_ratio: s.up_ratio }));
  const indices = indexRows(idx, c.day.replaceAll("-", ""));
  return {
    strongest: c.strongest.map((x) => ({ ...vaneRow(c, st, x.theme, hist, cfg), rank_limit_up: x.rank_limit_up, rank_pct: x.rank_pct, ...(x.same.length ? { same: x.same } : {}) })),
    divergent: c.divergent.map((x) => ({ ...vaneRow(c, st, x.theme, hist, cfg), divergence: x.divergence })),
    divergent_base_date: hist.pool?.date ?? null,
    divergent_reason: !hist.pool ? "没有上一交易日的记录，不知道昨日最强是哪些题材"
      : !hist.pool.strongest.length ? "上一交易日留下的记录里只有涨停股，看不出那天最强的是哪些题材，今天的分歧先不判" : c.divergent.length ? null : `昨日最强的 ${hist.pool.strongest.length} 个题材今天的分歧度都不到 ${cfg.vane.divergent_min}`,
    market: { indices, indices_reason: indices.length ? null : idxReason ?? (idx ? "源站给的还不是今天的指数" : "指数行情正在取"), weights },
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
    prev_limit_up: prev, mainline: c.mainline.map(({ theme: s }) => ({ code: s.code, name: s.name, grade: s.grade, limit_up: s.limit_up, pct: s.pct })),
    notes: ["这是按固定规则算出的读数和判定，规则与阈值见口径说明，可在配置里改；不是操作建议", "公式、锚点和权重与交易模式回测的开仓判定是同一套；这里的涨停、跌停、炸板按此刻的价格算，收盘后才和回测面板的读数对得上",
      ...(closes ? [] : ["回测面板里凑不齐前 19 个交易日的上证收盘，20 日均线算不出，这一项不参与开仓打分"]), ...(c.breadth.vwap_known < c.breadth.priced * 0.8 ? [`只有 ${c.breadth.vwap_known}/${c.breadth.priced} 只算得出分时均价`] : [])],
  };
}

// ---------------------------------------------------------------- 事件与回放帧

/**
 * 事件里的全市场涨跌停家数：用指标带那一份（后台盯盘名单里的「此刻」，东财涨停池、跌停池，只算封住的）。
 * 自己按「现价等于涨跌停价」数，会把正在开合的也算进去，同一分钟比指标带多一到三家。那一份两分钟没更新时才自己数。
 */
const LIMITS_FRESH_MS = 120_000;
function marketLimits(root: string, c: Calc, nowMs: number): Pick<EventSnap, "limit_up" | "limit_down" | "limit_at" | "limit_from"> {
  const ln = readPublicWatch(root, c.day, nowMs)?.view.live_now, n = ln?.counts, at = ln?.at ? Date.parse(ln.at) : NaN;
  if (n && typeof n.limit_up === "number" && typeof n.limit_down === "number" && nowMs - at < LIMITS_FRESH_MS) return { limit_up: n.limit_up, limit_down: n.limit_down, limit_at: at, limit_from: "东财池" };
  return { limit_up: c.breadth.priced ? c.limits.up : null, limit_down: c.breadth.priced ? c.limits.down : null, limit_from: "扫描" };
}

function eventSnap(root: string, c: Calc, st: State, hist: Hist, idx: Map<string, WQuote> | null, t: number, hms: string, cfg: WatchConfig): EventSnap {
  const ymd = c.day.replaceAll("-", "");
  const vane = new Map<string, EventSnap["vane"][number]>();
  for (const x of c.strongest) for (const l of leadersOf(c, st, x.theme.code, hist.recent, cfg)) vane.set(l.code, { code: l.code, name: l.name, theme: x.theme.name, limit: l.limit });
  for (const t2 of hist.pool?.themes ?? []) for (const l of t2.leaders) { const q = c.qmap.get(symOf(c.u, l.code)); if (q && !vane.has(l.code)) vane.set(l.code, { code: l.code, name: l.name, theme: t2.def.name, limit: limitStateOf(q) }); }
  return {
    t, hms, indices: INDICES.flatMap((i) => { const q = idx?.get(i.code); return q && q.price !== null && q.quote_time.startsWith(ymd) ? [{ symbol: i.symbol, name: i.name, price: q.price }] : []; }),
    ...marketLimits(root, c, t),
    grades: c.stats.filter((s) => s.level === 2 && !s.wide).map((s) => ({ code: s.code, name: s.name, grade: s.grade, label: s.grade_label, limit_up: s.limit_up })),
    // 最高板来自连板梯队，持续几天来自前几日的记录：任一份换了，等级会整批跟着变
    grade_basis: `${c.ladder ? "梯队" : "没有梯队"}|${hist.key}`,
    limitUpsOf: (codes) => {
      const want = new Set(codes), up = new Set<string>();
      for (const th of c.u.themes) if (want.has(th.code)) for (const sym of th.members) { const q = c.qmap.get(sym); if (q && limitStateOf(q) === "up") up.add(sym); }
      return up.size || null;
    },
    top: c.stats.filter((s) => s.level === 2 && !s.wide).sort(byHeat).slice(0, 12).map((s) => ({ code: s.code, name: s.name, limit_up: s.limit_up })), vane: [...vane.values()],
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
/** 东财已定稿的涨停池 → 那一天的逐只记录(只有涨停股:涨跌幅、跌停都不知道) */
export const SETTLED_ONLY_NOTE = "那天的收盘记录没存上，按东财涨停池补的：只有涨停股，领涨看不出来";
export function ladderPanelDay(l: LadderDay, u: Universe): PanelDay {
  const rows = new Map<string, DayRow>();
  for (const level of l.levels) for (const x of level.stocks) {
    const sym = symOf(u, x.code);
    if (sym) rows.set(sym, { zt: true, dt: false, boards: Math.max(1, x.boards), pct: null, first_seal: x.first_seal });
  }
  return { date: l.date, rows, note: SETTLED_ONLY_NOTE };
}
/** 往日记录里缺了上一交易日、而那天的涨停池已定稿时,接在最后 */
export function withSettledPrev(days: PanelDay[], ladder: LadderDay | null, u: Universe): PanelDay[] {
  if (!ladder?.settled || !ladder.levels.length) return days;
  const last = days[days.length - 1]?.date ?? "";
  if (last >= ladder.date) return days;
  return [...days, ladderPanelDay(ladder, u)];
}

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
  const indices = indexRows(idx, c.day.replaceAll("-", ""));
  return {
    t: hm, at, indices: indices.length ? indices : null,
    breadth: { up: c.breadth.up, down: c.breadth.down, flat: c.breadth.flat, up_ratio: c.breadth.up_ratio, limit_up: c.breadth.limit_up, limit_down: c.breadth.limit_down,
      amount_yuan: bv.breadth.data?.volume.amount_yuan ?? c.breadth.amount_yuan, bins: dist ? dist.bins.map((b) => [b.key, b.count] as [string, number]) : null },
    themes: [...picked.values()].map(replayTheme),
    theme_limits: bv.themes.data ? bv.themes.data.themes.map((t) => ({ tag: t.tag, limit_up: t.limit_up, highest: t.highest })) : null,
    ranks: ranks ? { gainers: ranks.gainers.slice(0, 10).map(stock), losers: ranks.losers.slice(0, 10).map(stock), amount: ranks.amount.slice(0, 10).map(stock) } : null,
    flow: flow ? { net_in: flow.net_in.slice(0, 10).map((r) => ({ code: r.code, name: r.name, net_yuan: r.net_yuan! })), net_out: flow.net_out.slice(0, 10).map((r) => ({ code: r.code, name: r.name, net_yuan: r.net_yuan! })), source: flow.source } : null,
    gate: { score: gate.score, band_label: gate.band_label, verdict_label: gate.verdict_label },
    vane: { strongest: c.strongest.map((x) => replayTheme(x.theme)), divergent: c.divergent.map((x) => replayTheme(x.theme)) },
    dragon: c.mainline.slice(0, 6).map(({ theme: s }) => ({ code: s.code, name: s.name, limit_up: s.limit_up, leaders: leadersOf(c, st, s.code, hist.recent, cfg).map((l) => ({ code: l.code, name: l.name, roles: l.roles, boards: l.boards, pct: l.pct })) })),
    board: { breadth: bv.breadth.data, themes: bv.themes.data, ranks: trimRanks(bv.ranks.data), vane: bv.vane.data },
    board_ladder: lad ? { date: lad.date, settled: lad.settled, total: lad.total, levels: lad.levels.map((lv) => ({ boards: lv.boards, stocks: lv.stocks.map((s) => ({
      code: s.code, name: s.name, boards: s.boards, label: s.label, first_seal: s.first_seal, broken_times: s.broken_times ?? null, tags: s.tags, ...live(s.code) })) })) } : null,
    cohort: extras.prevLadder && extras.prevLadder.date < c.day ? { sample_date: extras.prevLadder.date, rows: extras.prevLadder.levels.flatMap((lv) => lv.stocks.map((s) => {
      const q = live(s.code);
      return { code: s.code, name: s.name, boards: s.boards, label: s.label, sector: s.tags[0] ?? "", price: q.price, pct: q.pct, at_limit: q.price === null ? null : q.limit === "up", limit: q.price === null ? null : q.limit };
    })) } : null,
    pool: extras.pool ? { personal: true, watch: extras.pool.watch.map((x) => ({ code: x.code, name: x.name, ...live(x.code) })), holdings: extras.pool.holdings.map((x) => ({ code: x.code, name: x.name, ...live(x.code) })) } : null,
    gate_read: gate,
    vane_today: vaneData(c, st, hist, idx, "这一分钟没存下指数", cfg) as unknown as ReplayBlock,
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
  const used = new Map<SourceId, number>();
  // 每一批按 腾讯逐笔 → 东财逐笔 的顺序取，冷却中的跳过
  for (let i = 0; i < cands.length; i += 60) {
    const codes = cands.slice(i, i + 60);
    const res = await runChain<{ rows: typeof opens }>(ctx.dataRoot, "auction", [
      { sources: ["tencent"], run: async () => { const r = await fetch(ctx, { endpoint: "tx_auction_open", args: { codes }, signal }); const x = resultOf<{ rows: typeof opens }>(r.envelope);
        if (failed(r.envelope) || !x) throw new Error(failedNote(r.envelope) || "腾讯逐笔没取到"); return { data: x, used: "tencent" as const }; } },
      { sources: ["em_push2"], run: async () => { const r = await fetch(ctx, { endpoint: "em_auction_open", args: { codes }, signal }); const x = resultOf<{ rows: typeof opens }>(r.envelope);
        if (failed(r.envelope) || !x) throw new Error(failedNote(r.envelope) || "东财逐笔没取到"); return { data: x, used: "em_push2" as const }; } },
    ]).catch(() => null);
    if (res?.data && res.used) { opens.push(...res.data.rows); used.set(res.used, (used.get(res.used) ?? 0) + res.data.rows.length); }
  }
  if (opens.length < 20) return null;
  const data = auctionRebuilt(day, opens, new Map(quotes.map((q) => [q.symbol, q])), cfg.auction.top, cands.length, new Date().toISOString());
  if (used.size) {
    data.basis = `${data.basis}；逐笔来自${[...used].map(([s, n]) => `${SOURCE_LABEL[s]} ${n} 只`).join("、")}`;
    if (used.has("em_push2")) data.notes.push("东财逐笔只给价和量，竞价成交额 = 价 × 量 × 100");
  }
  saveAuction(ctx.dataRoot, data);
  return data;
}

// ---------------------------------------------------------------- 名单的东财补充、各块用的源

function emMapOf(ctx: ServiceContext, st: State): EmMap {
  let stamp = 0;
  try { stamp = fs.statSync(emMapFile(ctx.dataRoot)).mtimeMs; } catch { stamp = 0; }
  if (st.emMap?.stamp !== stamp) st.emMap = { stamp, m: readEmMap(ctx.dataRoot) };
  return st.emMap.m;
}
/** 腾讯名单合上东财补充（幂等）。负责落盘的进程把合好的写回名单文件（回放回填、交易模式读名单文件时也是同一份） */
function withEm(ctx: ServiceContext, st: State, u: Universe, m: EmMap, cfg: WatchConfig, owner: boolean): Universe {
  const key = `${u.built_at}|${u.date}|${m.updated_at ?? ""}|${m.tried_at ?? ""}`;
  if (st.merged?.key === key) return st.merged.u;
  const done = u.sources?.eastmoney && u.sources.eastmoney.updated_at === m.updated_at && (u.sources.eastmoney as { tried_at?: string | null }).tried_at === m.tried_at;
  const merged = done ? u : applyEmMap(u, m, cfg.universe);
  if (!done && owner) { try { writePrivateJson(universeFile(ctx.dataRoot, u.date), merged); } catch { /* 下一轮再写 */ } }
  st.merged = { key, u: merged };
  return merged;
}

function dataSources(quotes: readonly MarketQuote[], quoteDay: string | null, u: Universe | null, m: EmMap, flow: FlowData | null, requested: FlowSource, auction: AuctionData | null): DataSourceRow[] {
  const rows: DataSourceRow[] = [];
  const ymd = quoteDay?.replaceAll("-", "") ?? "";
  const by = new Map<string, number>();
  for (const q of quotes) if (q.price !== null && q.quote_time.startsWith(ymd)) by.set(q.source ?? "腾讯", (by.get(q.source ?? "腾讯") ?? 0) + 1);
  rows.push({ block: "全市场报价", source: by.size ? [...by].map(([k, n]) => `${k} ${n} 只`).join("、") : "还没有今天的报价",
    basis: "按 腾讯 → 东财 push2 → 新浪 的顺序：腾讯每轮全扫，缺价的只补一轮", note: null });
  const em = u?.sources?.eastmoney as (Record<string, unknown> & { note?: string }) | undefined;
  rows.push({ block: "题材名单", source: u ? `腾讯板块${u.counts.em_concept ? ` + 东财独有概念 ${u.counts.em_concept} 个` : ""}${Object.keys(m.patched).length ? `；${Object.keys(m.patched).length} 个概念按东财补了成分` : ""}` : "还没有名单",
    basis: "题材分类只有这一套：申万一级 / 二级 + 过滤后的概念；题材代码不随取数源变", note: em?.note ?? null });
  if (flow) rows.push({ block: "题材资金流", source: `${flow.source_label}${flow.route ? `（${flow.route}）` : ""}${requested === "auto" ? "，自动候补" : "，手动指定"}`, basis: flow.basis,
    note: [flow.coverage, flow.switches?.length ? `今天换过源：${flow.switches.map((x) => `${x.at} ${flowMeta(x.from).label}→${flowMeta(x.to).label}`).join("；")}` : null].filter(Boolean).join("；") || null });
  if (flow?.series) rows.push({ block: "资金流折线", source: flow.series.source_label ?? flow.source_label, basis: flow.series.note, note: flow.series.from ? `从 ${flow.series.from} 起` : null });
  rows.push({ block: "题材分时", source: "本机每分钟按成分股流通市值加权（攒够 30 个点后）→ 腾讯板块指数 → 东财板块指数", basis: "点开题材时按这个顺序取，实际用的写在分时图下面", note: null });
  rows.push({ block: "题材日 K", source: "本机按回测面板逐日回算（成分股昨收流通市值加权）→ 腾讯板块指数 → 东财板块指数", basis: "点开题材时按这个顺序取", note: null });
  rows.push({ block: "个股分时、日 K、分钟资金流", source: "腾讯 → 东财 push2", basis: "两家主力净额的大小单阈值不同，换源时写明", note: null });
  rows.push({ block: "竞价榜", source: auction ? (auction.rebuilt ? auction.basis : "全市场扫描 09:25 定格") : "—", basis: "盘中由全市场扫描定格；收盘后补算按 腾讯逐笔 → 东财逐笔", note: null });
  return rows;
}

function sourcesStatus(dataRoot: string, nowMs: number): SourceStatusRow[] {
  return sourceRecords(dataRoot, nowMs).map((r: SourceRecord) => ({ source: r.source, source_label: SOURCE_LABEL[r.source], iface: r.iface, iface_label: IFACE_LABEL[r.iface], ok: r.ok, at: r.at, reason: humanReason(r.reason),
    cool_until: r.cool_until && Date.parse(r.cool_until) > nowMs ? r.cool_until : null, fallback_to: r.fallback_to ? SOURCE_LABEL[r.fallback_to] : null, text: describeRecord(r, nowMs) }));
}

// ---------------------------------------------------------------- 视图

const defaultScan = (ctx: ServiceContext) => { const m = marketScanMeta(ctx); return { quotes: marketQuotes(ctx), day: m.day, completed_at: m.completed_at, completed_from: m.completed_from, expected: m.expected }; };
const defaultOwner = (ctx: ServiceContext) => !marketDrivenElsewhere(ctx.dataRoot);
const defaultPool = async (ctx: ServiceContext): Promise<FrameExtras["pool"]> => {
  try { const snap = await ledgerSnapshot(ctx, MY_STOCK_KINDS); const mine = myStocks(snap.records, snap.issues); return { watch: mine.watch, holdings: mine.holdings }; } catch { return null; }
};

export interface ThemesOpts { parts?: readonly ThemesPart[]; flow_source?: FlowSource; themes_limit?: number }

/**
 * 查个股、题材成分用的一份读数(点开题材 / 个股、自选股面板、持仓管理、回放回填):报价日、此刻报价、题材名单、各题材读数、
 * 涨停梯队、近几日涨停次数、各题材逐日历史。本进程算过就是 themesSnapshot;只读快照的进程按后台发布的共用快照拼(sharedLookup)。
 */
export interface ThemesLookup {
  day: string; scanned_at: string; u: Universe; qmap: QuoteMap; byCode: ReadonlyMap<string, ThemeStat>;
  defs: ReadonlyMap<string, ThemeDef>; ofStock: ReadonlyMap<string, string[]>;
  ladder: ReadonlyMap<string, LadderInfo> | null;
  /** 六位代码 → 近 N 个交易日涨停次数(N = 盯盘规则的 roles.recent_days) */
  recent: ReadonlyMap<string, number> | null;
  /** recent 是 null 时的原因 */
  recent_reason: string | null;
  history: (code: string) => ThemeDay[];
  /** 逐日历史没有时的原因 */
  history_reason: string | null;
  /** 只读快照的进程拼的(按后台发布的共用快照):请求路径上不读回测面板这类大文件 */
  shared: boolean;
  /** 读数口径上要说明的(后台正在恢复、改过的规则还在算等) */
  notes: string[];
}

/** 最近一次算好的题材读数(本进程算过才有)。没算过返回 null */
export function themesSnapshot(ctx: ServiceContext): ThemesLookup | null {
  const st = states.get(ctx.dataRoot);
  if (!st?.calc) return null;
  const c = st.calc, defs = defsOf(st, c.u), hist = st.hist;
  return { day: c.day, u: c.u, qmap: c.qmap, byCode: c.byCode, defs: defs.by, ofStock: defs.ofStock, scanned_at: c.scannedAt, ladder: c.ladder,
    recent: hist?.recent ?? null, recent_reason: hist ? null : HIST_PENDING, history: (code) => hist?.byTheme.get(code) ?? [], history_reason: hist ? null : HIST_PENDING,
    shared: false, notes: [] };
}
const HIST_PENDING = "前几个交易日的记录还没读到";

// ---------------------------------------------------------------- 共用快照:后台进程发布、只读快照的进程拼回查询用的读数

/** 精简报价的列(顺序就是快照里每行的顺序) */
export const SHARED_QUOTE_COLS = ["name", "price", "pct", "open", "high", "low", "last_close", "amount", "limit_up", "limit_down", "float_cap", "quote_time"] as const;
type SharedQuoteRow = [string, number | null, number | null, number | null, number | null, number | null, number | null, number | null, number | null, number | null, number | null, string];
/**
 * 全市场的公开读数,和盯盘规则无关、所有人共用一份(快照 `watch/quotes`):今天的报价(精简)、涨停梯队。
 * 不含任何人的持仓、自选。题材读数(等级随盯盘规则变)不在这里,在题材面板的快照里;逐日历史、近几日涨停名单在 SharedThemeDays。
 */
export interface SharedQuotes {
  /** 发布那一刻是哪天(过了这天就不能用) */
  date: string;
  /** 报价日 */
  day: string; scanned_at: string;
  /** 算的时候用的题材名单:哪天的、何时建的(只读的进程从数据目录里读同一份名单) */
  universe: { date: string; built_at: string };
  cols: readonly string[];
  quotes: Record<string, SharedQuoteRow>;
  /** 六位代码 → [连板数, 连板说法, 首封时刻] */
  ladder: Record<string, [number, string, string | null]> | null;
}
/**
 * 各题材逐日历史和近几日涨停名单(取几天、等级怎么定都随盯盘规则变,按口径各一份:快照 `watch/theme-days`、`watch/theme-days-<口径指纹>`)
 */
export interface SharedThemeDays {
  date: string; day: string;
  /** 按这套规则要了几天(近几日涨停的天数超过它,这份就不够用);旧版快照没有 */
  span?: number;
  by_theme: Record<string, ThemeDay[]>;
  /** 报价日之前最近几个交易日各自涨停的六位代码(升序) */
  zt_days: { date: string; codes: string[] }[];
}

/** 要发布的一份:`sig` 不变说明内容没变(不用拼、不用重新发布);`build` 拼出正文 */
export interface SharedPiece<T> { sig: string; build: () => T }
/** 后台进程:按本进程最近一次算好的读数拼出共用报价 */
export function sharedQuotes(ctx: ServiceContext, date: string): SharedPiece<SharedQuotes> | null {
  const c = states.get(ctx.dataRoot)?.calc;
  if (!c) return null;
  // calc.stamp 已含报价日、扫描时刻、涨停梯队的版本
  return { sig: `${date}|${c.stamp}`, build: () => {
    const quotes: Record<string, SharedQuoteRow> = {};
    for (const [sym, q] of c.qmap) quotes[sym] = [q.name, q.price, q.pct, q.open, q.high, q.low, q.last_close, q.amount, q.limit_up, q.limit_down ?? null, q.float_cap ?? null, q.quote_time];
    return {
      date, day: c.day, scanned_at: c.scannedAt, universe: { date: c.u.date, built_at: c.u.built_at }, cols: SHARED_QUOTE_COLS, quotes,
      ladder: c.ladder ? Object.fromEntries([...c.ladder].map(([code, l]) => [code, [l.boards, l.label, l.first_seal]])) : null,
    };
  } };
}

/** 后台进程:各题材逐日历史(lane 给了就是按那套改过的规则算的那份) */
export function sharedThemeDays(ctx: ServiceContext, date: string, lane?: string): SharedPiece<SharedThemeDays> | null {
  const st = lane ? lanes.get(`${ctx.dataRoot}\u0000${lane}`) : states.get(ctx.dataRoot);
  const hist = st?.hist, c = st?.calc;
  if (!hist || !c) return null;
  return { sig: `${date}|${c.day}|${hist.key}`, build: () => ({ date, day: c.day, span: hist.span, by_theme: Object.fromEntries(hist.byTheme),
    zt_days: hist.days.map((d) => ({ date: d.date, codes: [...d.rows].flatMap(([sym, r]) => (r.zt ? [sym.slice(2)] : [])) })) }) };
}

const sharedDefs = new WeakMap<Universe, { by: Map<string, ThemeDef>; ofStock: Map<string, string[]> }>();
/** 同一版共用报价只拼一次报价表(快照读进来的那份对象按版本留着) */
const sharedQmaps = new WeakMap<SharedQuotes, Map<string, MarketQuote>>();
/**
 * 只读快照的进程:按共用报价、题材读数(题材面板快照里的全部一级、二级)、逐日历史拼回查询用的读数。
 * 题材名单从数据目录里读同一份(后台进程合好东财补充后写回的);名单文件不在了返回 null。
 */
export function sharedLookup(root: string, q: SharedQuotes, stats: readonly ThemeStat[], days: SharedThemeDays | null, recentDays: number, notes: string[] = []): ThemesLookup | null {
  const u = readUniverse(root, q.universe.date);
  if (!u) return null;
  let defs = sharedDefs.get(u);
  if (!defs) {
    const ofStock = new Map<string, string[]>();
    for (const t of u.themes) for (const m of t.members) { const a = ofStock.get(m); if (a) a.push(t.code); else ofStock.set(m, [t.code]); }
    defs = { by: new Map(u.themes.map((t) => [t.code, t])), ofStock };
    sharedDefs.set(u, defs);
  }
  let qmap = sharedQmaps.get(q);
  if (!qmap) {
    qmap = new Map();
    for (const [symbol, r] of Object.entries(q.quotes)) {
      qmap.set(symbol, { symbol, name: r[0], price: r[1], pct: r[2], open: r[3], high: r[4], low: r[5], last_close: r[6], amount: r[7], limit_up: r[8], limit_down: r[9], float_cap: r[10], quote_time: r[11] });
    }
    sharedQmaps.set(q, qmap);
  }
  // 逐日历史、近几日涨停要和报价是同一个报价日的;取不到写明原因,不按 0 算
  const d = days && days.day === q.day ? days : null;
  const why = !days ? "前几个交易日的记录后台还没发布，等它下一轮"
    : !d ? `前几个交易日的记录是按 ${days.day} 备的，和此刻报价日 ${q.day} 对不上，等后台下一轮` : null;
  let recent: Map<string, number> | null = null;
  let recentWhy = why;
  if (d && d.span !== undefined && d.span < recentDays) recentWhy = `按你改过的规则（近 ${recentDays} 日）的涨停记录后台还没算好，几秒后就有`;
  else if (d) {
    recent = new Map();
    for (const z of d.zt_days.slice(-recentDays)) for (const code of z.codes) recent.set(code, (recent.get(code) ?? 0) + 1);
  }
  const byTheme = d?.by_theme ?? null;
  return {
    day: q.day, scanned_at: q.scanned_at, u, qmap, byCode: new Map(stats.map((s) => [s.code, s])), defs: defs.by, ofStock: defs.ofStock,
    ladder: q.ladder ? new Map(Object.entries(q.ladder).map(([code, [boards, label, first_seal]]) => [code, { boards, label, first_seal }])) : null,
    recent, recent_reason: recent ? null : recentWhy, history: (code) => byTheme?.[code] ?? [], history_reason: why, shared: true, notes,
  };
}

export async function shortlineWatchThemes(ctx: ServiceContext, driveFetch: boolean, opts: ThemesOpts, signal: AbortSignal, deps: ThemesDeps = {}): Promise<WatchThemesView> {
  const fetch: Fetch = deps.fetch ?? fetchEndpoint;
  const clock = deps.clock ?? (() => new Date());
  const scanOf = deps.scan ?? defaultScan;
  const cfg = deps.cfg ?? await watchConfig(ctx);
  const st = deps.lane ? laneOf(ctx, deps.lane) : stateOf(ctx);
  const want = new Set<ThemesPart>(opts.parts?.length ? opts.parts : THEMES_PARTS);
  const bv = await (deps.board ?? ((c, d, s) => shortlineWatchBoard(c, d, s, deps)))(ctx, driveFetch, signal);
  const nowMs = clock().getTime(), t = () => clock().getTime();
  const { quote_day: quoteDay, phase, session } = bv;
  const hm = bv.clock.slice(0, 5);
  const open = bv.trading_day !== false && quoteDay === bv.date;
  const continuous = open && (phase === "morning" || phase === "afternoon");
  const closed = !open || phase === "closed";
  const settling = closingDown(open, phase, hm);
  const every = (base: number) => (session ? base : settling ? CLOSE_EVERY_MS : open && phase === "lunch" ? LUNCH_EVERY_MS : IDLE_EVERY_MS);
  const bg = new AbortController().signal;
  const owner = (deps.owner ?? defaultOwner)(ctx);
  // 只有负责落盘的进程去取数:全市场读数在别的进程里备着时,本进程的槽位和全市场扫描都是空的,临时取一轮既出不来读数、又多起几个取数进程把内存挤爆(2026-12-15 网站版)
  const pull = driveFetch && owner;
  const ymd = quoteDay?.replaceAll("-", "") ?? "";
  // 这一分钟可能要写回放帧:先读好自选和持仓(从这里到写帧不再有 await)
  const framePool = driveFetch && owner && session && quoteDay && hm >= REPLAY_START && st.frameAt !== `${quoteDay} ${hm}` ? await (deps.pool ?? defaultPool)(ctx) : null;

  // ---- 题材名单（腾讯 + 东财按名称补充；补充的映射表一直沿用，东财当天取不到也照上一次的合并）
  const u0 = quoteDay ? (deps.universe ?? ((c, d) => latestUniverse(c.dataRoot, d)))(ctx, quoteDay) : null;
  const emMap = emMapOf(ctx, st);
  const u = u0 && !deps.universe ? withEm(ctx, st, u0, emMap, cfg, owner) : u0;
  const uStale = !!u && !!quoteDay && u.date < quoteDay && closed;
  if (pull && quoteDay && !deps.universe && (!u || uStale)) kickUniverse(ctx, fetch, nowMs);
  // 东财补充：从没补过时随时补；补过的，收盘后名单换了新的一天再补
  if (driveFetch && owner && u0 && !deps.universe && !universeBuilding(ctx) && (!emMap.updated_at || (closed && (emMap.date ?? "") < u0.date))) kickEmMap(ctx, u0, () => {}, { fetch }, nowMs);
  const building = universeBuilding(ctx);
  const uReason = u ? (uStale ? `名单还是 ${u.date} 的${building ? "，正在取今天收盘后的" : ""}` : null)
    : building ? "题材名单正在取（约 800 个板块的成分股，两三分钟）" : universeError(ctx) ? `题材名单没取到：${universeError(ctx)}` : "还没有题材名单";
  const emNote = (u?.sources?.eastmoney?.note as string | undefined) ?? null;
  const universe: UniverseInfo = { date: u?.date ?? null, built_at: u?.built_at ?? null, counts: u?.counts ?? null, building, stale: uStale, reason: uReason, rule: u?.rule ?? null, source: u?.source ?? null,
    em: emMap.updated_at || emMap.error || emMapRunning(ctx) ? { ...emSummary(emMap), running: emMapRunning(ctx), note: emNote } : null };

  // ---- 各块的后台取数
  const preOpen = open && phase === "pre_open";
  if (pull && quoteDay && !preOpen) {
    drive(st.idx, quoteDay, every(INDEX_EVERY_MS), t, () => loadIndices(ctx, session || settling, fetch, bg));
    if (want.has("flow")) {
      const src = opts.flow_source ?? "auto";
      // 腾讯：auto 时在冷却、且东财这会儿取得到，就先不打（冷却到点再试一次）；东财也取不到时照常打腾讯，不两头空等；手动选了腾讯照常打
      const emOk = slotOk(st.emFlow, quoteDay);
      if (src === "tencent" || (src === "auto" && (!emOk || !cooling(ctx.dataRoot, "tencent", "board_rank", nowMs)))) drive(st.rank, quoteDay, every(RANK_EVERY_MS), t, () => loadRank(ctx, quoteDay, fetch, bg, () => clock().getTime()));
      // 东财：手动选了东财，或 auto 时腾讯这一轮没取到（失败、冷却、日期不对）才取
      const txDown = !slotOk(st.rank, quoteDay) && !st.rank.inflight && (st.rank.at > 0 || !!cooling(ctx.dataRoot, "tencent", "board_rank", nowMs));
      if (src === "eastmoney" || (src === "auto" && txDown)) drive(st.emFlow, quoteDay, every(EM_FLOW_EVERY_MS), t, () => loadEmFlow(ctx, quoteDay, u, fetch, bg, clock));
      if (src === "sina") drive(st.sina, quoteDay, every(ALT_FLOW_EVERY_MS), t, () => loadAltFlow(ctx, fetch, bg));
      const codes = seriesCodes(st, u, quoteDay, cfg.flow.series_top);
      if (codes.length && (src === "tencent" || (src === "auto" && !txDown))) drive(st.series, `${quoteDay}|${codes.join(",")}`, every(SERIES_EVERY_MS), t, () => loadSeries(ctx, codes, fetch, bg, () => clock().getTime()));
    }
    // 东财净额每到一份新的，记进东财那条折线（只在盘中）
    const ef = st.emFlow.key === quoteDay ? st.emFlow.data : null;
    if (ef && u && (continuous || phase === "closing_auction") && st.emSeries?.times.at(-1) !== ef.hm) recordEmSeries(ctx, st, ef, u, owner, nowMs);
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
  // 刚起来时报价已经有了、涨停池还在取:等它几秒,不拿没有板数的龙头和等级顶掉重启前算好的(watch_warm.ts 的 carryOver 只认「正在取」)
  else if (ladders.waiting?.(quoteDay)) idle = "今天的涨停池正在取";
  else {
    // 上一交易日的收盘记录没存上(那天收盘时程序没在跑、或被系统停过)时,用那天东财已定稿的涨停池补上:龙头池照样出得来
    const prevDate = prevLadderDay(ladders.today, quoteDay, null);
    const baseHistory = deps.history ?? historyDays;
    const universe = u;
    hist = buildHist(ctx, st, u, quoteDay, cfg, (c, b, n) => withSettledPrev(baseHistory(c, b, n), prevDate ? ladders.get(prevDate) : null, universe));
    if (prevDate && hist.prevDay?.date !== prevDate) {
      if (pull && !deps.ladders) wantSettledLadder(ctx, prevDate, fetch);
      if (ladders.waiting?.(prevDate)) { hist = null; idle = "上一交易日的涨停池正在取"; }
    }
  }
  if (hist && u && quoteDay && scan.completed_at) {
    const before = st.calc?.stamp;
    calc = compute(st, u, quoteDay, { quotes: scan.quotes, completed_at: scan.completed_at }, ladders.today, hist, cfg);
    const fresh = calc.stamp !== before;
    if (hist.prevDay && pull && !deps.ladders) wantSettledLadder(ctx, hist.prevDay.date, fetch);
    // 昨日梯队（回放帧的 cohort）要的是日历上的上一个交易日：今天的涨停池带着它；和历史面板的最后一天不是同一天时（面板没补齐）单独取
    const cohortDay = prevLadderDay(ladders.today, quoteDay, hist.prevDay?.date ?? null);
    if (cohortDay && cohortDay !== hist.prevDay?.date && pull && !deps.ladders) wantSettledLadder(ctx, cohortDay, fetch);
    if (fresh || st.entered.day !== calc.day) trackEntered(ctx.dataRoot, st, calc, hm, cfg.vane, continuous);
    if (fresh && driveFetch && owner) {
      const scanHm = dateFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(scan.completed_at));
      if (continuous || phase === "closing_auction") recordMinute(ctx, st, calc, scanHm, nowMs);
      // 收盘那个点和当天的收盘记录只认定稿时刻以后才开扫的那一轮:14:59 开扫、15:00 以后才扫完的那一轮里还是收盘集合竞价撮合之前的价
      if (closed && settledScan(scan.completed_from ?? null, calc.day)) { recordMinute(ctx, st, calc, "15:00", nowMs); saveDayRecord(ctx, st, calc, ladders.today?.final === true, hist.prevDay && hist.prevDay.date === prevLadderDay(ladders.today, quoteDay, null) ? hist.prevDay : null); }
    }
  }
  const idx = st.idx.key === quoteDay ? st.idx.data : null;
  // 涨停股逐分钟封单金额（09:30 起，连续竞价和收盘集合竞价时段；不依赖题材名单和扫描）
  if (driveFetch && owner && quoteDay && ladders.today && (continuous || (open && phase === "closing_auction")) && st.sealAt !== `${quoteDay} ${hm}`) {
    try { if (appendSealMinute(ctx.dataRoot, quoteDay, hm, clock().toISOString(), ladders.today)) st.sealAt = `${quoteDay} ${hm}`; } catch { /* 这一分钟没记下 */ }
  }

  // ---- 开仓读数、事件、回放帧（只有负责落盘的进程做）
  // 撮合前的报价是虚拟价、没有成交，涨停、跌停是随时能撤的挂单（2026-12-31 09:17 数出涨停 63、跌停 183，三分钟后是 19 和 47）：
  // 资金流向、开仓读数、回放帧等 09:25 以后才开扫的那一轮（原来每天回放的第一帧是 09:25:01–09:25:07 存的，指数、成交额全是 0，家数是撮合前的）
  const unmatched = open && (hm < "09:25" || (!!scan.completed_from && bjHm(new Date(scan.completed_from)) < "09:25"));
  const notMatched = (what: string) => ({ data: null, reason: `09:25 集合竞价撮合后才有今天的${what}`, as_of: null, stale: false });
  let gate: GateData | null = null;
  const flowSrc = opts.flow_source ?? "auto";
  const flow = quoteDay ? flowData(ctx, st, flowSrc, calc, u, cfg, quoteDay, nowMs) : null;
  if (calc && hist && quoteDay) {
    let frozen = readGateFrozen(ctx.dataRoot, quoteDay);
    const closes = shCloses(ctx.dataRoot, quoteDay, 19);
    const read = gateRead(gateReadings(calc, hist, idx, ymd, closes).readings, cfg.gate);
    if (driveFetch && owner && continuous) {
      try { frozen = freezeGate(ctx.dataRoot, quoteDay, bv.clock, clock().toISOString(), read, cfg.gate); } catch { /* 下一轮再存 */ }
      if (st.events.day !== quoteDay) st.events = { day: quoteDay, st: loadEventState(ctx.dataRoot, quoteDay) };
      try {
        appendEvents(ctx.dataRoot, quoteDay, detectEvents(st.events.st, eventSnap(ctx.dataRoot, calc, st, hist, idx, nowMs, bv.clock, cfg), cfg));
        saveEventState(ctx.dataRoot, quoteDay, st.events.st);
      } catch { /* 事件没记下：下一轮照常判 */ }
    }
    if (driveFetch && owner && session && !unmatched && hm >= REPLAY_START && st.frameAt !== `${quoteDay} ${hm}`) {
      st.frameAt = `${quoteDay} ${hm}`;
      // 帧里的资金流用候补顺序取到的那一份（页面手动选新浪时也按自动的记），写明是哪个源
      const frameFlow = flowSrc === "auto" ? flow?.data ?? null : flowData(ctx, st, "auto", calc, u, cfg, quoteDay, nowMs).data;
      try { appendFrame(ctx.dataRoot, quoteDay, buildFrame(calc, st, hist, bv, idx, frameFlow, read, hm, clock().toISOString(), cfg, { ladder: ladders.today, pool: framePool, prevLadder: ((d) => (d ? ladders.get(d) : null))(prevLadderDay(ladders.today, quoteDay, hist.prevDay?.date ?? null)) }), cfg.replay.keep_days); } catch { /* 这一帧没落下 */ }
    }
    if (want.has("gate")) gate = gateData(calc, hist, idx, closes, frozen, { hm, open, phase }, cfg);
  }

  const calcBlock = <T>(data: T | null): BoardBlock<T> => ({ data, reason: data === null ? idle ?? "正在算" : null, as_of: data !== null && calc ? calc.scannedAt : null, stale: false });
  const late = calc && session && nowMs - Date.parse(calc.scannedAt) > 120_000;
  const mark = <T>(b: BoardBlock<T>): BoardBlock<T> => (late && b.data !== null ? { ...b, stale: true, reason: `全市场扫描已经 ${Math.round((nowMs - Date.parse(calc!.scannedAt)) / 60_000)} 分钟没更新` } : b);

  let flowBlock: BoardBlock<FlowData> | null = null;
  if (want.has("flow")) {
    flowBlock = !quoteDay ? { data: null, reason: "交易日历没取到，不知道该看哪一天", as_of: null, stale: false }
      : unmatched ? notMatched("资金流向") : block(flow!.slot, flow!.data, null);
  }
  const first = (s: Slot<unknown>, has: boolean) => !has && s.inflight !== null;
  const updating = building && !u || (want.has("flow") && (first(st.rank, !!flow?.data) || first(st.emFlow, !!flow?.data))) || !!st.auctionInflight;
  const auctionBlk = want.has("auction") ? auctionBlock(ctx, st, { quoteDay, open, hm, phase, owner, drive: driveFetch }, scan, ladders.today, cfg, fetch) : null;
  return {
    date: bv.date, clock: bv.clock, phase, trading_day: bv.trading_day, quote_day: quoteDay, session,
    poll_ms: updating || bv.updating ? 2_000 : session ? THEMES_POLL_MS : settling || (open && phase === "lunch") ? 60_000 : 120_000, updating: updating || bv.updating,
    universe,
    themes: want.has("themes") ? mark(calcBlock(calc ? themesBlockData(calc, opts.themes_limit ?? THEMES_LIMIT) : null)) : null,
    flow: flowBlock,
    ladder: want.has("ladder") ? mark(calcBlock(calc && hist ? ladderData(calc, hist, closed && ladders.today?.settled === true, cfg) : null)) : null,
    dragon: want.has("dragon") ? mark(calcBlock(calc && hist ? dragonData(calc, st, hist, cfg) : null)) : null,
    vane: want.has("vane") ? mark(calcBlock(calc && hist ? vaneData(calc, st, hist, idx, st.idx.reason, cfg) : null)) : null,
    gate: want.has("gate") ? unmatched ? notMatched("开仓读数") : mark(calcBlock(gate)) : null,
    auction: auctionBlk,
    source: THEMES_SOURCE,
    data_sources: dataSources(scan.quotes, quoteDay, u, emMap, flow?.data ?? null, flowSrc, auctionBlk?.data ?? null),
    sources_status: sourcesStatus(ctx.dataRoot, nowMs),
  };
}

// ---------------------------------------------------------------- 点开一个题材 / 一只票

const TENCENT_INDEX_NOTE = "腾讯板块指数（腾讯编的指数，不是成分股流通市值加权）";
const EM_INDEX_NOTE = "东财板块指数（东财编的指数，按名称对上的东财板块，成分和算法都和题材名单不同）";
const pctOf = (price: number, prev: number | null) => (prev && prev > 0 ? roundTo((price / prev - 1) * 100, 2) : null);
const local = (state: Tried["state"], reason: string | null): Tried => ({ source: "local", label: SOURCE_LABEL.local, state, reason });
const noteOf = (src: SourceId, tx: string, em: string) => (src === "tencent" ? tx : em);

export const SHARED_NO_OWN_KLINE = "本机 API 进程不按回测面板回算（要逐日读上百个文件），用板块日 K";
/** 一次最多点开几个题材（题材全览最多并排 8 个，另加图表选中的） */
export const DETAILS_MAX = 12;
const DETAIL_PARTS: readonly SeriesPart[] = ["fund", "minute", "kline"];
/** 页面的图只画分时和日 K：批量动作只带这两条，逐分钟资金要单个问（detail） */
const CHART_PARTS: readonly SeriesPart[] = ["minute", "kline"];
const THEME_CODE = /^(?:pt[0-9A-Za-z]{6,10}|BK\d{4})$/;

/** 对应的东财板块：东财独有的题材就是它自己，其余按名称映射 */
const emBoardOf = (def: ThemeDef, emMap: EmMap): { code: string; name: string } | null =>
  (def.origin === "eastmoney" ? { code: def.code, name: def.name } : emMap.map[def.code] ? { code: emMap.map[def.code]!.em_code, name: emMap.map[def.code]!.em_name } : null);
const seriesItemOf = (def: ThemeDef, emMap: EmMap): SeriesItem =>
  ({ tx: def.origin === "eastmoney" ? null : def.code, em: emBoardOf(def, emMap)?.code ?? null, emWhy: "东财板块里没有同名的（按名称映射没对上）", label: def.name });

/** 本机每分钟聚合的题材分时；攒够 30 个点才用（line），不够时写原因 */
function ownMinuteOf(ctx: ServiceContext, st: State, day: string | null, code: string): { line: DetailSeries | null; why: string } {
  const m = day ? (st.minutes?.day === day ? st.minutes : savedMinutes(ctx.dataRoot, day)) : null;
  const own = m?.series.get(code), n = own?.filter((v) => v !== null).length ?? 0;
  return m && own && n >= 30 ? { line: { date: m.day, source: "成分股流通市值加权（本机每分钟聚合）", points: m.times.map((time, i) => ({ time, pct: own[i] ?? null })) }, why: "" }
    : { line: null, why: own ? `本机聚合只有 ${n} 个点（要 30 个）` : "本机还没有今天的分钟聚合" };
}

/** 后台进程替本机 API 进程续存货时，这几个题材各要哪几条：本机聚合的分时够用就不取板块分时；日 K 一律要（API 进程不自己回算） */
export function chartSeriesWants(ctx: ServiceContext, codes: readonly string[]): SeriesWant[] {
  const st = stateOf(ctx), c = st.calc;
  const u = c?.u ?? latestUniverse(ctx.dataRoot);
  if (!u) return [];
  const emMap = emMapOf(ctx, st), want = new Set(codes);
  return u.themes.filter((t) => want.has(t.code)).map((def) => ({ code: def.code, item: seriesItemOf(def, emMap), parts: CHART_PARTS.filter((p) => p !== "minute" || !ownMinuteOf(ctx, st, c?.day ?? null, def.code).line) }));
}

interface DetailAsk { code: string; parts: readonly SeriesPart[] }
/**
 * 一批题材的详情。成分股、题材读数、逐日历史从最近一轮读数里拼，不取数；分时、日 K、资金读现成的存货（theme_series.ts），过期的后台补，
 * 一份都没有的标「正在取」、`updating` 为真。parts 为空 = 只要成分股那部分。没有这个题材时那一项是错误。
 */
async function themeDetails(ctx: ServiceContext, asks: readonly DetailAsk[], signal: AbortSignal, deps: ThemesDeps): Promise<(ThemeDetail | ServiceError)[]> {
  const now = (deps.clock ?? (() => new Date()))();
  const cfg = deps.cfg ?? await watchConfig(ctx);
  const st = stateOf(ctx), root = ctx.dataRoot;
  const c = deps.lookup === undefined ? themesSnapshot(ctx) : deps.lookup;
  const u = c?.u ?? (deps.universe ? deps.universe(ctx, "9999-12-31") : latestUniverse(root));
  const emMap = emMapOf(ctx, st);
  const plans = asks.map(({ code, parts }) => {
    if (!THEME_CODE.test(code)) return new ServiceError("bad_request", "code 要是题材代码（pt 开头，或东财补进来的 BK 开头）");
    const def = u?.themes.find((t) => t.code === code);
    if (!u || !def) return new ServiceError("not_found", `题材名单里没有 ${code}`);
    // 分时：本机每分钟聚合的优先（要攒够 30 个点）
    const own = parts.includes("minute") ? ownMinuteOf(ctx, st, c?.day ?? null, code) : null;
    // 日 K：本机按回测面板逐日回算的优先（至少 20 根）。只读快照的进程（双进程形态的本机 API）不回算：要逐日读最多 120 个面板文件、
    // 同步解压解析，会卡住 API 进程（网站版 2026-12-15 接口容器扛不住），直接取板块日 K
    const ownK = parts.includes("kline") && c && !c.shared ? ownThemeKline(root, def.members, c.day, 120, { date: c.day, quotes: c.qmap }) : null;
    const ownKOk = !!ownK && ownK.bars.length >= 20;
    return { def, own, ownK, ownKOk, asked: parts, want: { code, item: seriesItemOf(def, emMap), parts: parts.filter((p) => (p === "minute" ? !own!.line : p === "kline" ? !ownKOk : true)) } };
  });
  const wants = plans.flatMap((p) => (p instanceof ServiceError || !p.want.parts.length ? [] : [p.want]));
  if (deps.kept && wants.length) deps.kept(wants.map((w) => w.code));
  const stock = wants.length ? await readSeries(ctx, wants, { fetch: deps.fetch ?? fetchEndpoint, now, kept: !!deps.kept, signal }) : null;
  const date = clockOf(now).day;
  return plans.map((p) => {
    if (p instanceof ServiceError) return p;
    const { def, own, ownK, ownKOk, asked } = p, code = def.code, emBoard = emBoardOf(def, emMap);
    const ser = stock?.get(code), sm = ser?.got.minute, sk = ser?.got.kline, sf = ser?.got.fund;
    const minute: DetailSeries | null = own?.line ?? (sm?.board.minute ? { date: sm.board.minute.date, source: noteOf(sm.source, TENCENT_INDEX_NOTE, EM_INDEX_NOTE), points: sm.board.minute.points.map((x) => ({ time: x.time, price: x.price, pct: pctOf(x.price, sm.board.minute!.prev_close) })), fetched_at: sm.fetched_at } : null);
    const kline: ThemeDetail["kline"] = ownKOk ? { bars: ownK!.bars, source: `${ownK!.source}${ownK!.today_live ? "；今天这一根按此刻报价" : ""}` }
      : sk?.board.kline ? { bars: sk.board.kline.bars, source: noteOf(sk.source, TENCENT_INDEX_NOTE, EM_INDEX_NOTE), fetched_at: sk.fetched_at } : null;
    const fund: ThemeDetail["fund"] = sf?.board.fund ? { date: sf.board.fund.date, points: sf.board.fund.points, basis: sf.source === "tencent" ? TENCENT_BASIS : `${EM_BASIS.split("；")[0]}；这是东财板块「${emBoard?.name ?? ""}」自己的逐分钟数，成分和题材名单不完全一样`, source: SOURCE_LABEL[sf.source], fetched_at: sf.fetched_at } : null;
    const whyNot = (part: SeriesPart, got: unknown) => (got || !asked.includes(part) ? null : ser?.why[part] ?? "没取到");
    return {
      kind: "theme" as const, code, name: def.name, date, updating: ser?.updating ?? false, stat: c?.byCode.get(code) ?? null,
      def: { kind: def.kind, level: def.level, parent: def.parent, parent_name: def.parent ? u!.themes.find((t) => t.code === def.parent)?.name ?? null : null, parent_overlap: def.parent_overlap, cross: def.cross, members: def.members.length },
      members: c ? themeMembers(def, c.u, c.qmap, c.ladder, c.recent, cfg.roles.recent_days, c.recent_reason) : null, members_reason: c ? null : "还没有今天的全市场报价，成分股的实时读数出不来",
      minute, minute_reason: whyNot("minute", minute), kline, kline_reason: whyNot("kline", kline), fund, fund_reason: whyNot("fund", fund),
      history: c?.history(code) ?? [], history_reason: c ? c.history_reason : "还没有今天的题材读数",
      ...(asked.length ? { tried: {
        minute: own ? [own.line ? local("used", null) : local("skipped", own.why), ...(ser?.tried.minute ?? [])] : [],
        kline: asked.includes("kline") ? [ownKOk ? local("used", null) : local("skipped", c?.shared ? SHARED_NO_OWN_KLINE : ownK ? `回测面板里只算出 ${ownK.bars.length} 根（要 20 根）` : "没有回测面板，本机算不出"), ...(ser?.tried.kline ?? [])] : [],
        fund: ser?.tried.fund ?? [],
      } } : {}),
      em_board: emBoard,
    };
  });
}

/** `POST {action:"detail", kind, code}`：一个题材或一只票，三条走势都带 */
export async function watchDetail(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: ThemesDeps = {}): Promise<ThemeDetail | StockDetail> {
  const code = typeof body.code === "string" ? body.code : "";
  if (body.kind === "theme") {
    const [d] = await themeDetails(ctx, [{ code, parts: DETAIL_PARTS }], signal, deps);
    if (d instanceof ServiceError) throw d;
    return d!;
  }
  if (body.kind === "stock") {
    if (!/^\d{6}$/.test(code)) throw new ServiceError("bad_request", "code 要是 6 位股票代码");
    const sym = symbolOf(code);
    if (!sym) throw new ServiceError("bad_request", `${code} 不是沪深北的股票代码`);
    const now = (deps.clock ?? (() => new Date()))();
    const c = deps.lookup === undefined ? themesSnapshot(ctx) : deps.lookup;
    const ser = (await readSeries(ctx, [{ code: sym, item: { tx: sym, em: sym, label: code }, parts: ["minute", "kline", "fund"] }], { fetch: deps.fetch ?? fetchEndpoint, now, signal })).get(sym)!;
    const q = c?.qmap.get(sym) ?? null;
    const themes = c ? (c.ofStock.get(sym) ?? []).flatMap((tc) => { const d = c.defs.get(tc), x = c.byCode.get(tc);
      return d ? [{ code: tc, name: d.name, level: d.level as number, grade: x?.grade ?? null, grade_label: x?.grade_label ?? null, pct: x?.pct ?? null, limit_up: x?.limit_up ?? null, limit_down: x?.limit_down ?? null }] : []; })
      .sort((a, b) => (b.grade ?? 0) - (a.grade ?? 0) || (b.limit_up ?? 0) - (a.limit_up ?? 0)) : [];
    const sm = ser.got.minute;
    // 和个股抽屉、个股页同一套口径（series_chain.ts 的 stockMinuteLine）：只留 241 个交易分钟，均价腾讯按累计成交额 ÷ 累计股数、东财用它自己给的
    const line = sm ? stockMinuteLine(sm.board, sm.source) : null;
    const minute: DetailSeries | null = sm && line?.date && line.points.length ? { date: line.date, source: sm.source === "tencent" ? "腾讯分时" : "东财分时",
      points: line.points.map((p) => ({ time: p.time, price: p.price, pct: p.price === null ? null : pctOf(p.price, line.prev_close), avg: p.avg })), fetched_at: sm.fetched_at } : null;
    const sk = ser.got.kline, sf = ser.got.fund;
    return {
      kind: "stock", code, name: q?.name ?? (c?.u.stocks[sym]?.[0] ?? code), updating: ser.updating,
      quote: q ? { price: q.price, pct: q.pct === null ? null : roundTo(q.pct, 2), open: q.open, high: q.high, low: q.low, last_close: q.last_close, amount_yuan: q.amount === null ? null : Math.round(q.amount * 1e4), limit: limitStateOf(q), quote_time: q.quote_time } : null,
      themes, minute, minute_reason: minute ? null : line?.gaps[0] ?? ser.why.minute ?? "没取到",
      kline: sk?.board.kline ? { bars: sk.board.kline.bars, source: sk.source === "tencent" ? "腾讯日线（前复权）" : "东财日线（前复权）", fetched_at: sk.fetched_at } : null, kline_reason: sk?.board.kline ? null : ser.why.kline ?? "没取到",
      fund: sf?.board.fund ? { date: sf.board.fund.date, points: sf.board.fund.points, basis: sf.source === "tencent" ? TENCENT_BASIS : EM_BASIS.split("；")[0]!, source: SOURCE_LABEL[sf.source], fetched_at: sf.fetched_at } : null, fund_reason: sf?.board.fund ? null : ser.why.fund ?? "没取到",
      tried: ser.tried,
    };
  }
  throw new ServiceError("bad_request", "kind 只能是 theme 或 stock");
}

export interface DetailsView { details: ThemeDetail[]; /** 答不出的题材代码 → 原因 */ errors: Record<string, string> }
/**
 * `POST {action:"details", codes:[…], charts?:[…]}`：一次点开几个题材（题材全览并排的几格、成分股、联动、图表合成一次请求）。
 * codes 每个都给成分股；其中 charts 里的另带分时和日 K（只要成分股的不取任何上游）。逐分钟资金不带（页面不画，单个问 detail 才有）。
 */
export async function watchDetails(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: ThemesDeps = {}): Promise<DetailsView> {
  const listOf = (v: unknown): v is string[] => Array.isArray(v) && v.length <= DETAILS_MAX && v.every((x) => typeof x === "string");
  if (!listOf(body.codes) || !body.codes.length || (body.charts !== undefined && !listOf(body.charts))) throw new ServiceError("bad_request", `codes 要是 1–${DETAILS_MAX} 个题材代码，charts 是其中要带走势的`);
  const codes = [...new Set(body.codes)], charts = new Set(body.charts ?? []);
  const got = await themeDetails(ctx, codes.map((code) => ({ code, parts: charts.has(code) ? CHART_PARTS : [] })), signal, deps);
  const out: DetailsView = { details: [], errors: {} };
  got.forEach((d, i) => { if (d instanceof ServiceError) out.errors[codes[i]!] = d.message; else out.details.push(d); });
  return out;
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
export function watchStocks(ctx: ServiceContext, body: Record<string, unknown>, lookup?: ThemesLookup | null): StocksView {
  if (!Array.isArray(body.codes) || body.codes.length > STOCKS_MAX || body.codes.some((c) => typeof c !== "string" || !/^\d{6}$/.test(c))) throw new ServiceError("bad_request", `codes 要是最多 ${STOCKS_MAX} 个六位代码`);
  const codes = [...new Set(body.codes as string[])];
  const snap = lookup === undefined ? themesSnapshot(ctx) : lookup;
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
    notes: ["总市值是名单快照里的总市值按现价折算的估算", ...(missing ? [`${missing} 只没有今日报价（停牌、北交所未扫到或代码不在全市场扫描里）`] : []), ...snap.notes] };
}

/** `GET` 查询串里的取法:parts=逗号分开的块名、flow_source、themes_limit;不认识的块、不合规的值忽略 */
export function themesQueryOpts(query: Record<string, string>): ThemesOpts {
  const parts = query.parts ? query.parts.split(",").filter(isPart) : undefined;
  const src = query.flow_source;
  const limit = query.themes_limit !== undefined && /^\d{1,4}$/.test(query.themes_limit) ? Number(query.themes_limit) : undefined;
  return {
    ...(parts?.length ? { parts } : {}),
    ...(src === "auto" || src === "tencent" || src === "eastmoney" || src === "sina" ? { flow_source: src } : {}),
    ...(limit !== undefined && limit <= 2000 ? { themes_limit: limit } : {}),
  };
}

export async function shortlineWatchThemesAct(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: ThemesDeps = {}): Promise<WatchThemesView | ThemeDetail | StockDetail | DetailsView | StocksView> {
  if (body.action === "detail") return watchDetail(ctx, body, signal, deps);
  if (body.action === "details") return watchDetails(ctx, body, signal, deps);
  if (body.action === "stocks") return watchStocks(ctx, body, deps.lookup);
  if (body.action !== "poll") throw new ServiceError("bad_request", "action 只能是 poll、detail、details 或 stocks");
  const parts = Array.isArray(body.parts) ? body.parts.filter(isPart) : undefined;
  const src = body.flow_source;
  if (src !== undefined && src !== "auto" && src !== "tencent" && src !== "eastmoney" && src !== "sina") throw new ServiceError("bad_request", "flow_source 只能是 auto、tencent、eastmoney 或 sina");
  const limit = typeof body.themes_limit === "number" && Number.isInteger(body.themes_limit) && body.themes_limit >= 0 && body.themes_limit <= 2000 ? body.themes_limit : undefined;
  return shortlineWatchThemes(ctx, true, { parts, flow_source: src, themes_limit: limit }, signal, deps);
}
