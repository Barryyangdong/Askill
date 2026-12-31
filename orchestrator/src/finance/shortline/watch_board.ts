/**
 * 盯盘 · 盘中四个面板的读数：涨跌分布与量能、题材涨停、综合排名、昨日风向标。
 *
 * 和 3 秒一轮的盯盘轮询（watch.ts）分开：这里的数据是全市场级的，各自按自己的间隔取，页面每 15 秒左右来问一次。
 * 页面的请求**不等取数**：每一块到点了就在后台取，请求立刻拿走上一次的结果（第一次还没有时写明「正在取」，页面 2 秒后再问）。
 *
 * | 块 | 来源 | 连续竞价里多久取一次 |
 * |---|---|---|
 * | 涨跌分布、两市成交额 | em_market_breadth（东财涨跌分布 23 档 + 三所成交额） | 30 秒 |
 * | 昨日全天成交额 | em_market_trend（上证指数 + 深证综指，和上一行同口径） | 每天一次 |
 * | 昨日同刻进度 | cn_review_index_minutes（上证指数昨日分时成交额） | 每天一次 |
 * | 题材涨停 | cn_shortline_board_ladder（东财涨停池 + 同花顺 / 问财涨停原因） | 20 秒 |
 * | 综合排名 | 全市场扫描 market-scan.json（腾讯报价，30 秒一轮） | 跟着扫描 |
 * | 昨日风向标 | 昨日的 cn_shortline_board_ladder（已定稿）+ tx_quotes_batch + tx_kline | 报价 15 秒，其余每天一次 |
 *
 * 午休 5 分钟、收盘后头几分钟约 1 分钟、其余时段 10 分钟取一次；涨停名单定稿（17:02）以后取全过的那一块，这一天不会再变，不再去取。
 * 取不到的写明原因，不写成 0；全是已经发生的读数，不排序打分、不给买卖倾向。
 */
import { boardOf, klineBars, type Bar } from "../abnormal.ts";
import { ServiceError, fetchEndpoint, type FetchResult, type ServiceContext } from "../../service.ts";
import type { CalendarFacts } from "../session.ts";
import { failedNote, pool, rowsOf } from "../schedule.ts";
import { cnQuoteCode } from "../market_symbol.ts";
import { finalFrom } from "./dossier_days.ts";
import { roundTo } from "./history.ts";
import { clockOf, fetchTodayCalendar } from "./intraday.ts";
import { marketQuotes, marketScanMeta, tickMarket, type MarketQuote } from "./market_scan.ts";
import { afterFirstFeed, marketDrivenElsewhere } from "./monitor_state.ts";
import { limitStateOf, todays } from "./theme_calc.ts";
import { LINE_DAYS } from "./theme_line_day.ts";
import { buildLineBook, lineDayOf } from "./theme_lines.ts";
import { closingDown, phaseOf, wquotesOf, type Phase, type WQuote } from "./watch.ts";

export const BREADTH_EVERY_MS = 30_000;
export const THEMES_EVERY_MS = 20_000;
export const VANE_EVERY_MS = 15_000;
export const LUNCH_EVERY_MS = 5 * 60_000;
export const IDLE_EVERY_MS = 10 * 60_000;
/** 收盘后头几分钟(watch.ts 的 closingDown)接着约一分钟取一次 */
export const CLOSE_EVERY_MS = 45_000;
export const BOARD_POLL_MS = 15_000;
export const RANK_TOP = 20;
export const THEME_TOP = 10;
export const VANE_THEMES = 5;
/** 涨速：和大约 3 分钟前那一轮扫描比；两轮之间隔 150–330 秒才算 */
export const SPEED_TARGET_MS = 180_000;
export const SPEED_MIN_MS = 150_000;
export const SPEED_MAX_MS = 330_000;
/** 昨日同刻的成交进度不到这个比例就不推算全天（开盘头几分钟误差太大） */
export const PROJECT_MIN_PROGRESS = 0.05;
export const BOARD_SOURCE = "东财涨跌分布与三所成交额、东财涨停池 + 同花顺 / 问财涨停原因、全市场扫描（腾讯报价）、腾讯实时行情与日线";

// ---------------------------------------------------------------- 形状

export interface BoardBlock<T> {
  data: T | null;
  /** 没有数据、或最近一次没取到的原因 */
  reason: string | null;
  /** 这份数据是什么时候取到的 */
  as_of: string | null;
  /** 最近一次没取到，data 是上一次的 */
  stale: boolean;
}

export type BinSide = "up" | "flat" | "down";
export interface BreadthBin { key: string; label: string; count: number; side: BinSide; limit: boolean }
export interface Distribution { bins: BreadthBin[]; up: number; flat: number; down: number; total: number }
export interface VolumeRead {
  /** 沪深两市截至此刻的成交额（元） */
  amount_yuan: number | null;
  bj_amount_yuan: number | null;
  prev_date: string | null;
  prev_full_yuan: number | null;
  /** 昨日全天那份头一次还在取(不是没取到) */
  prev_pending?: true;
  /** 昨日上证指数截至同一时刻的成交额占它全天的比例 */
  progress: number | null;
  progress_clock: string | null;
  /** 昨日全天 × 进度（估算，不是源站给的数） */
  prev_same_time_yuan: number | null;
  /** 此刻成交额 ÷ 进度 */
  projected_yuan: number | null;
  /** 推算全天（收盘后是实际全天）相对昨日全天的变化 % */
  change_pct: number | null;
  closed: boolean;
  /** 为什么没有推算 */
  reason: string | null;
}
export interface BreadthData { date: string; dist: Distribution | null; dist_reason: string | null; volume: VolumeRead; notes: string[] }

/** broken_times:开板次数;候补来源(同花顺)没有这一列时是 null,写缺,不当 0 */
export interface ThemeStock { code: string; name: string; boards: number; label: string; first_seal: string | null; broken_times: number | null; pct: number | null; board: string }
/** 一条题材线并了几种写法时,每种各几只(「机器人 4、人形机器人 1……」);只有一种写法的没有这一项 */
export interface LineParts { parts?: { tag: string; count: number }[] }
/** 一栏是一条题材线 */
export interface ThemeColumn extends LineParts { tag: string; limit_up: number; limit_down: number | null; highest: number; stocks: ThemeStock[] }
/** 没归进两只以上题材的涨停股：题材里只有它自己一只（几个原因用「、」连），或者还没写原因（空串） */
export interface SoloStock extends ThemeStock { reason: string }
export interface ThemeLimitsData {
  date: string; prev_date: string | null; settled: boolean;
  total_limit_up: number; reason_covered: number; reason_note: string;
  themes: ThemeColumn[];
  /** 有两只以上涨停的题材一共几个：themes 最多给前 10 个 */
  groups?: number;
  /** themes 里凑成两只以上的那些栏列不到的涨停股：弱市里大半是这种（2026-12-25 午后 24 只涨停，两只以上同一个题材的只有 8 只） */
  solo?: SoloStock[];
  /** 有涨停、但一条涨停原因都没有时:写给用户的一句话(还没写 / 没取到) */
  no_reason?: string;
  /** 一条涨停原因都没有时先按板数分栏(tag 是「4 板」「首板」),高的在前 */
  by_boards?: ThemeColumn[];
  /** 涨停股里取到此刻涨幅的只数 */
  priced: number;
}

export type RankBoard = "all" | "main" | "chinext" | "star" | "bse";
export const RANK_BOARDS: RankBoard[] = ["all", "main", "chinext", "star", "bse"];
export interface RankRow { code: string; name: string; price: number; pct: number; amount_yuan: number | null; speed_pct: number | null }
export interface RankLists { gainers: RankRow[]; losers: RankRow[]; amount: RankRow[]; speed: RankRow[] | null }
export interface RanksData {
  date: string; scanned_at: string; sample: number; expected: number | null;
  boards: Record<RankBoard, RankLists>; counts: Record<RankBoard, number>;
  speed_window_sec: number | null; speed_reason: string | null;
}

export interface VaneStock {
  code: string; name: string; roles: string[]; boards: number; label: string; first_seal: string | null;
  prev_pct: number | null; d3_pct: number | null; pct: number | null;
}
export interface VaneTheme extends LineParts { tag: string; limit_up: number; avg_pct: number | null; priced: number; stocks: VaneStock[] }
export interface VaneData { sample_date: string; quote_date: string; themes: VaneTheme[]; notes: string[] }

export interface WatchBoardView {
  date: string; clock: string; phase: Phase;
  trading_day: boolean | null;
  /** 这些读数说的是哪个交易日（休市时是上一个交易日） */
  quote_day: string | null;
  /** 现在在不在交易时段（集合竞价到收盘集合竞价，午休不算） */
  session: boolean;
  poll_ms: number;
  /** 有哪一块第一次还在取 */
  updating: boolean;
  breadth: BoardBlock<BreadthData>;
  themes: BoardBlock<ThemeLimitsData>;
  ranks: BoardBlock<RanksData>;
  vane: BoardBlock<VaneData>;
  source: string;
}

// ---------------------------------------------------------------- 纯计算：涨跌分布与量能

const BIN_DEFS: { key: string; label: string; side: BinSide; limit: boolean; from: number[] }[] = [
  { key: "limit_up", label: "涨停", side: "up", limit: true, from: [11] },
  { key: "up7", label: "7%以上", side: "up", limit: false, from: [8, 9, 10] },
  { key: "up5", label: "5~7%", side: "up", limit: false, from: [6, 7] },
  { key: "up2", label: "2~5%", side: "up", limit: false, from: [3, 4, 5] },
  { key: "up0", label: "0~2%", side: "up", limit: false, from: [1, 2] },
  { key: "flat", label: "平", side: "flat", limit: false, from: [0] },
  { key: "down0", label: "-2~0%", side: "down", limit: false, from: [-1, -2] },
  { key: "down2", label: "-5~-2%", side: "down", limit: false, from: [-3, -4, -5] },
  { key: "down5", label: "-7~-5%", side: "down", limit: false, from: [-6, -7] },
  { key: "down7", label: "-7%以下", side: "down", limit: false, from: [-8, -9, -10] },
  { key: "limit_down", label: "跌停", side: "down", limit: true, from: [-11] },
];

/**
 * 东财 23 档（涨停 / 涨超 9% 未涨停 / 每 1% 一档 / 平 / … / 跌停）并成 11 档。
 * 档位不全（少于 23 档）不出分布：缺的那档补 0 会把家数算少，而且看不出来。
 */
export function breadthBins(buckets: readonly { key: number; count: number }[]): Distribution | null {
  const by = new Map<number, number>();
  for (const b of buckets) if (Number.isInteger(b.key) && Number.isFinite(b.count) && b.count >= 0) by.set(b.key, b.count);
  for (let k = -11; k <= 11; k++) if (!by.has(k)) return null;
  return distribution((d) => d.from.reduce((n, k) => n + by.get(k)!, 0));
}
function distribution(count: (d: (typeof BIN_DEFS)[number]) => number): Distribution {
  const bins = BIN_DEFS.map((d) => ({ key: d.key, label: d.label, side: d.side, limit: d.limit, count: count(d) }));
  const sum = (side: BinSide) => bins.filter((b) => b.side === side).reduce((n, b) => n + b.count, 0);
  const up = sum("up"), flat = sum("flat"), down = sum("down");
  return { bins, up, flat, down, total: up + flat + down };
}
/**
 * 东财这一刻没给分布时，按手上的全市场报价自己数：范围和它一样（沪深北、不含 ST，今天还没成交过的不算），同样 11 档。
 * 2026-12-28 09:54 两边一起数：东财 5384 家，这样数 5388 家。报价不到八成不出：家数会少一截，而且看不出来。
 */
export function scanBins(quotes: readonly MarketQuote[], day: string, expected: number | null): Distribution | null {
  const count = new Map<string, number>();
  let total = 0;
  for (const q of todays(quotes, day)) {
    if (/ST/i.test(q.name) || q.volume === 0) continue;
    const limit = limitStateOf(q), pct = q.pct!, step = [7, 5, 2].find((x) => Math.abs(pct) >= x) ?? 0;
    const key = limit ? `limit_${limit}` : pct === 0 ? "flat" : `${pct > 0 ? "up" : "down"}${step}`;
    count.set(key, (count.get(key) ?? 0) + 1);
    total++;
  }
  return expected && total >= expected * 0.8 ? distribution((d) => count.get(d.key) ?? 0) : null;
}

export interface MinutePoint { time: string; amount: number }

/**
 * 昨日成交进度：到 hms 这一刻，昨日上证指数已经成交了全天的几成。
 * 分时每根是「这一分钟结束时」的成交额（09:30 那根含集合竞价）；这一分钟没走完的部分按秒数折算。
 * 午休按 11:30 算，15:00 以后是 1；09:30 以前、分时不全（少于 240 根）或全天为 0 时不给。
 */
export function progressAt(points: readonly MinutePoint[], hms: string): { ratio: number; clock: string } | null {
  const valid = points.filter((p) => /^\d{2}:\d{2}$/.test(p.time) && Number.isFinite(p.amount) && p.amount >= 0);
  const total = valid.reduce((n, p) => n + p.amount, 0);
  if (valid.length < 240 || !(total > 0)) return null;
  let hm = hms.slice(0, 5), sec = Number(hms.slice(6, 8)) || 0;
  if (hm < "09:30") return null;
  if (hm >= "15:00") { hm = "15:00"; sec = 0; }
  else if (hm >= "11:30" && hm < "13:00") { hm = "11:30"; sec = 0; }
  let done = 0, next = 0;
  const after = minuteAfter(hm);
  for (const p of valid) {
    if (p.time <= hm) done += p.amount;
    else if (p.time === after) next = p.amount;
  }
  return { ratio: Math.min(1, (done + next * (sec / 60)) / total), clock: hm };
}
function minuteAfter(hm: string): string {
  const m = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) + 1;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function volumeRead(v: {
  amount: number | null; bj: number | null; prevDate: string | null; prevFull: number | null;
  progress: { ratio: number; clock: string } | null; progressReason: string | null; closed: boolean; prevPending?: boolean;
}): VolumeRead {
  const base: VolumeRead = {
    amount_yuan: v.amount, bj_amount_yuan: v.bj, prev_date: v.prevDate, prev_full_yuan: v.prevFull, ...(v.prevPending ? { prev_pending: true as const } : {}),
    progress: null, progress_clock: null, prev_same_time_yuan: null, projected_yuan: null, change_pct: null, closed: v.closed, reason: null,
  };
  const change = (now: number) => (v.prevFull !== null && v.prevFull > 0 ? roundTo((now / v.prevFull - 1) * 100, 1) : null);
  if (v.amount === null) return { ...base, reason: "两市成交额没取到" };
  if (v.closed) return { ...base, change_pct: change(v.amount), reason: "已收盘，全天成交额就是此刻的数，不用推算" };
  if (!v.progress) return { ...base, reason: v.progressReason ?? "昨日分时没取到，不推算" };
  const { ratio, clock } = v.progress;
  const out = { ...base, progress: roundTo(ratio, 4), progress_clock: clock, prev_same_time_yuan: v.prevFull === null ? null : Math.round(v.prevFull * ratio) };
  if (ratio < PROJECT_MIN_PROGRESS) return { ...out, reason: `开盘不久：昨日这时只成交了全天的 ${(ratio * 100).toFixed(1)}%，误差太大，先不推算` };
  const projected = Math.round(v.amount / ratio);
  return { ...out, projected_yuan: projected, change_pct: change(projected), reason: v.prevFull !== null ? null : v.prevPending ? "昨日全天成交额正在取，取到就补上对比" : "昨日全天成交额没取到，推算值没有对比" };
}

// ---------------------------------------------------------------- 纯计算：题材涨停

export interface LadderStockIn { code: string; name: string; board?: string; boards: number; label: string; first_seal: string | null; broken_times?: number | null; tags: string[];
  /** 涨停池给的封单金额（元）和最后封板时间；源站没给是 null */
  seal_fund?: number | null; last_seal?: string | null }
export interface LadderLevelIn { boards: number; stocks: LadderStockIn[]; fell?: { code: string; outcome: string }[] }

const sealKey = (t: string | null) => t ?? "999999";
const themeStock = (s: LadderStockIn, pct: ReadonlyMap<string, number>): ThemeStock => ({ code: s.code, name: s.name, boards: s.boards, label: s.label, first_seal: s.first_seal, broken_times: s.broken_times ?? null, pct: pct.get(s.code) ?? null, board: s.board ?? "" });

/** 一条题材线在这里用到的几项：线名、并进来的涨停原因、是不是公司自己的事（收购、回购、业绩……） */
export interface BoardLine { tag: string; tags: readonly string[]; event: boolean }

/**
 * 近几个交易日的天梯（从早到晚，最后一天是要看的那天）→ 那天的题材线，先后照题材页；票全在另一条线里的不单列。
 * 规则只有 theme_lines.ts 一份：题材页、复盘、资讯、这里说的都是同一条线、同一个只数。
 * 原来这里按单个涨停原因分栏：2026-12-28 收盘简报写机器人 7 家，同一刻盯盘写 4 家（另外 3 家的原因写的是人形机器人、机器人概念、机器人皮肤）。
 */
export function boardLines(days: readonly LadderDay[]): BoardLine[] {
  const book = buildLineBook(days.map((d) => lineDayOf(d.date, { available: true, reason_available: d.reasonOk, total_limit_up: d.total, levels: d.levels.map(({ boards, stocks }) => ({ boards, stocks })) })));
  return book.rows.flatMap((r) => (r.today > 0 && !r.inside ? [{ tag: r.tag, tags: book.tagsOf(r.tag) ?? [r.tag], event: r.event }] : []));
}

/**
 * 涨停股按题材线归组：一只票在一条线里只算一次，原因写了几个题材的在几条线里各算一次。
 * 两只以上的题材在前，其次是两只以上的公司自己的事，只有一只的垫底；同一档里涨停多的在前，一样多的照题材页的先后。
 */
export function lineGroups<T extends { tags: readonly string[] }>(stocks: readonly T[], lines: readonly BoardLine[]): { tag: string; tags: readonly string[]; members: T[] }[] {
  const tier = (g: { event: boolean; members: T[] }) => (g.members.length < 2 ? 2 : g.event ? 1 : 0);
  return lines.map((l) => ({ ...l, members: stocks.filter((s) => s.tags.some((t) => l.tags.includes(t))) })).filter((g) => g.members.length)
    .sort((a, b) => tier(a) - tier(b) || b.members.length - a.members.length);
}
const partsOf = (tag: string, tags: readonly string[], members: readonly { tags: readonly string[] }[]): LineParts => {
  const parts = tags.map((t) => ({ tag: t, count: members.filter((s) => s.tags.includes(t)).length })).filter((p) => p.count).sort((a, b) => b.count - a.count);
  return parts.length > 1 || parts[0]?.tag !== tag ? { parts } : {};
};
const bySeal = (a: LadderStockIn | ThemeStock, b: LadderStockIn | ThemeStock) => sealKey(a.first_seal).localeCompare(sealKey(b.first_seal)) || b.boards - a.boards || a.code.localeCompare(b.code);
const stocksOf = (levels: readonly LadderLevelIn[]) => levels.flatMap((lv) => lv.stocks);

/**
 * 一条题材线一栏，栏内按首封时间排。
 * 跌停家数 = 昨日涨停股里今天跌停、且昨日涨停原因在这条线里的只数（今天没涨停的票没有今天的原因，只能用昨日的）；
 * 昨日原因没取到时不给（null），不写成 0。
 */
export function themeColumns(levels: readonly LadderLevelIn[], lines: readonly BoardLine[], prevTags: ReadonlyMap<string, string[]> | null, pct: ReadonlyMap<string, number>, top = THEME_TOP): ThemeColumn[] {
  const down = prevTags && levels.flatMap((lv) => lv.fell ?? []).filter((f) => f.outcome === "跌停").map((f) => prevTags.get(f.code) ?? []);
  return lineGroups(stocksOf(levels), lines).slice(0, top).map(({ tag, tags, members }) => ({
    tag, limit_up: members.length, limit_down: down ? down.filter((why) => why.some((t) => tags.includes(t))).length : null,
    highest: Math.max(...members.map((s) => s.boards)), ...partsOf(tag, tags, members),
    stocks: members.map((s) => themeStock(s, pct)).sort(bySeal),
  }));
}

/** 题材栏，加上栏里列不到的涨停股：板数高的在前，同板数按首封时间 */
export function themeLists(levels: readonly LadderLevelIn[], lines: readonly BoardLine[], prevTags: ReadonlyMap<string, string[]> | null, pct: ReadonlyMap<string, number>): Required<Pick<ThemeLimitsData, "themes" | "groups" | "solo">> {
  const all = themeColumns(levels, lines, prevTags, pct, Infinity), themes = all.slice(0, THEME_TOP);
  const listed = new Set(themes.filter((c) => c.limit_up >= 2).flatMap((c) => c.stocks.map((s) => s.code)));
  const solo = stocksOf(levels).filter((s) => !listed.has(s.code)).map((s) => ({ ...themeStock(s, pct), reason: s.tags.join("、") }))
    .sort((a, b) => b.boards - a.boards || sealKey(a.first_seal).localeCompare(sealKey(b.first_seal)) || a.code.localeCompare(b.code));
  return { themes, groups: all.filter((c) => c.limit_up >= 2).length, solo };
}

/** 还没有涨停原因时先按板数分栏:高的在前,栏内按首封时间排 */
export function boardColumns(levels: readonly LadderLevelIn[], pct: ReadonlyMap<string, number>): ThemeColumn[] {
  return [...levels].filter((lv) => lv.stocks.length).sort((a, b) => b.boards - a.boards).map((lv) => ({
    tag: lv.boards > 1 ? `${lv.boards} 板` : "首板", limit_up: lv.stocks.length, limit_down: null, highest: lv.boards,
    stocks: lv.stocks.map((s) => themeStock(s, pct))
      .sort((a, b) => sealKey(a.first_seal).localeCompare(sealKey(b.first_seal)) || a.code.localeCompare(b.code)),
  }));
}

// ---------------------------------------------------------------- 纯计算：综合排名

const rankBoardOf = (code: string): RankBoard | null => {
  const b = boardOf(code);
  return b === "sh_main" || b === "sz_main" ? "main" : b === "chinext" ? "chinext" : b === "star" ? "star" : b === "bse" ? "bse" : null;
};

export interface SpeedFrame { t: number; prices: Map<string, number> }

/** 挑一轮离「3 分钟前」最近、且间隔在 150–330 秒之间的扫描做基准 */
export function speedBase(frames: readonly SpeedFrame[], now: number): SpeedFrame | null {
  let best: SpeedFrame | null = null;
  for (const f of frames) {
    const age = now - f.t;
    if (age < SPEED_MIN_MS || age > SPEED_MAX_MS) continue;
    if (!best || Math.abs(age - SPEED_TARGET_MS) < Math.abs(now - best.t - SPEED_TARGET_MS)) best = f;
  }
  return best;
}

/**
 * 全市场报价 → 涨幅 / 跌幅 / 成交额 / 涨速四张榜，全部和分板块各取前 N。
 * 只算报价时间是 day 这一天、有现价和涨跌幅的票；还没有成交的（撮合前全是 0）不进成交额榜；涨速基准没有时涨速榜整张不出（null）。
 */
export function rankLists(quotes: readonly MarketQuote[], day: string, base: ReadonlyMap<string, number> | null, top = RANK_TOP): { boards: Record<RankBoard, RankLists>; counts: Record<RankBoard, number>; sample: number } {
  const ymd = day.replaceAll("-", "");
  const rows: (RankRow & { board: RankBoard | null })[] = [];
  for (const q of quotes) {
    const m = /^(?:sh|sz|bj)(\d{6})$/.exec(q.symbol);
    if (!m || q.price === null || !(q.price > 0) || q.pct === null || !Number.isFinite(q.pct) || !q.quote_time.startsWith(ymd)) continue;
    const ref = base?.get(q.symbol);
    rows.push({
      code: m[1]!, name: q.name, price: q.price, pct: roundTo(q.pct, 2), amount_yuan: q.amount === null ? null : Math.round(q.amount * 1e4),   // 扫描里是万元
      speed_pct: ref !== undefined && ref > 0 ? roundTo((q.price / ref - 1) * 100, 2) : null, board: rankBoardOf(m[1]!),
    });
  }
  const strip = (r: RankRow & { board: RankBoard | null }): RankRow => ({ code: r.code, name: r.name, price: r.price, pct: r.pct, amount_yuan: r.amount_yuan, speed_pct: r.speed_pct });
  const pick = (xs: typeof rows, cmp: (a: RankRow, b: RankRow) => number) => [...xs].sort((a, b) => cmp(a, b) || a.code.localeCompare(b.code)).slice(0, top).map(strip);
  const lists = (xs: typeof rows): RankLists => ({
    gainers: pick(xs, (a, b) => b.pct - a.pct),
    losers: pick(xs, (a, b) => a.pct - b.pct),
    amount: pick(xs.filter((r) => (r.amount_yuan ?? 0) > 0), (a, b) => b.amount_yuan! - a.amount_yuan!),
    speed: base ? pick(xs.filter((r) => r.speed_pct !== null), (a, b) => b.speed_pct! - a.speed_pct!) : null,
  });
  const boards = {} as Record<RankBoard, RankLists>;
  const counts = {} as Record<RankBoard, number>;
  for (const b of RANK_BOARDS) {
    const xs = b === "all" ? rows : rows.filter((r) => r.board === b);
    boards[b] = lists(xs);
    counts[b] = xs.length;
  }
  return { boards, counts, sample: rows.length };
}

// ---------------------------------------------------------------- 纯计算：昨日风向标

export const ROLE_TOP = "昨日最高板";
export const ROLE_EARLY = "昨日首封最早";
export interface VanePick extends LineParts { tag: string; limit_up: number; members: LadderStockIn[]; picks: { stock: LadderStockIn; roles: string[] }[] }

/**
 * 昨日涨停家数最多的几条题材线，每条挑：昨日连板最高的（至少 2 板才算，最多 2 只，同高度的先封的在前）和首封最早的 2 只。
 * 角色只写事实（「昨日最高板」「昨日首封最早」），不判谁是龙头。
 */
export function vanePicks(levels: readonly LadderLevelIn[], lines: readonly BoardLine[], themes = VANE_THEMES): VanePick[] {
  return lineGroups(stocksOf(levels), lines).slice(0, themes).map(({ tag, tags, members: all }) => {
    const members = [...all].sort(bySeal), highest = Math.max(...members.map((m) => m.boards));
    const picks: VanePick["picks"] = [];
    const add = (stock: LadderStockIn, role: string) => {
      const hit = picks.find((p) => p.stock.code === stock.code);
      if (hit) hit.roles.push(role); else picks.push({ stock, roles: [role] });
    };
    if (highest >= 2) for (const s of members.filter((m) => m.boards === highest).slice(0, 2)) add(s, ROLE_TOP);
    for (const s of members.filter((m) => m.first_seal).slice(0, 2)) add(s, ROLE_EARLY);
    return { tag, limit_up: members.length, ...partsOf(tag, tags, members), members, picks };
  });
}

/**
 * 此刻涨幅只认行情时间是 quoteDay 的报价。近 3 日 = 现价 ÷ quoteDay 之前第 3 个交易日的收盘价 − 1（含今天此刻，前复权日线）；
 * 昨日涨幅 = 昨日收盘 ÷ 前日收盘 − 1。日线最后一根不是 sampleDay（没更新到昨天）时这两项都不给。
 * 题材平均 = 该题材昨日全部涨停股里取到此刻涨幅的那些的简单平均。
 */
export function vaneThemes(picks: readonly VanePick[], quotes: ReadonlyMap<string, WQuote>, bars: ReadonlyMap<string, Bar[]>, sampleDay: string, quoteDay: string): VaneTheme[] {
  const ymd = quoteDay.replaceAll("-", "");
  const live = (code: string) => { const q = quotes.get(code); return q && q.quote_time.startsWith(ymd) ? q : null; };
  return picks.map((p) => {
    const pcts = p.members.flatMap((m) => { const q = live(m.code); return q && q.pct !== null ? [q.pct] : []; });
    return {
      tag: p.tag, limit_up: p.limit_up, ...(p.parts ? { parts: p.parts } : {}), priced: pcts.length,
      avg_pct: pcts.length ? roundTo(pcts.reduce((a, b) => a + b, 0) / pcts.length, 2) : null,
      stocks: p.picks.map(({ stock, roles }) => {
        const q = live(stock.code);
        const before = (bars.get(stock.code) ?? []).filter((b) => b.date < quoteDay);
        const fresh = before.length >= 2 && before[before.length - 1]!.date === sampleDay;
        const last = fresh ? before[before.length - 1]!.close : null;
        const prior = fresh ? before[before.length - 2]!.close : null;
        const base3 = fresh && before.length >= 3 ? before[before.length - 3]!.close : null;
        return {
          code: stock.code, name: stock.name, roles, boards: stock.boards, label: stock.label, first_seal: stock.first_seal,
          prev_pct: last !== null && prior !== null && prior > 0 ? roundTo((last / prior - 1) * 100, 2) : null,
          d3_pct: q && q.price !== null && base3 !== null && base3 > 0 ? roundTo((q.price / base3 - 1) * 100, 2) : null,
          pct: q?.pct ?? null,
        };
      }),
    };
  });
}

// ---------------------------------------------------------------- 取数与缓存

type FetchOut = Pick<FetchResult, "envelope"> & Partial<Pick<FetchResult, "out_dir" | "fetched_at" | "cached">>;
type Fetch = (ctx: ServiceContext, req: Parameters<typeof fetchEndpoint>[1]) => Promise<FetchOut>;
export interface BoardDeps {
  fetch?: Fetch; clock?: () => Date;
  /** 全市场扫描的结果与元信息（测试里换成固定的） */
  /** completed_from:这一轮是几点开扫的(收盘记录只认定稿时刻以后开扫的;不给就当没有) */
  scan?: (ctx: ServiceContext) => { quotes: MarketQuote[]; day: string; completed_at: string | null; completed_from?: string | null; expected: number | null };
  /** 让全市场扫描跑一轮（它自己按 30 秒节拍去重）；测试里换成记数的 */
  tick?: (ctx: ServiceContext) => void;
  /** 日线信封 → 收盘序列 */
  bars?: (ctx: ServiceContext, r: FetchOut) => Bar[];
}

export interface Slot<T> { key: string; data: T | null; reason: string | null; at: number; okAt: number | null; inflight: Promise<void> | null;
  /** 连着几次没取到(取到就清零) */
  misses?: number }
export const slot = <T>(): Slot<T> => ({ key: "", data: null, reason: null, at: 0, okAt: null, inflight: null });

interface RawBreadth { date: string; dist: Distribution | null; /** 分布是几点取到的（毫秒） */ distAt: number; /** 最近一次没给出分布的原因；这时 dist 是同一天上一份，没有过就是 null */ missing: string | null; amount: number | null; bj: number | null; notes: string[] }
export interface LadderDay { date: string; prev_date: string | null; settled: boolean; levels: LadderLevelIn[]; total: number; covered: number; note: string; reasonOk: boolean;
  /** 涨停池定稿(17:00)以后取的。settled 只说这一场收完了:收盘到定稿之间,上游还在改池子 */
  final?: boolean }
interface VaneRaw { sample: string; quoteDay: string; picks: VanePick[]; quotes: Map<string, WQuote>; notes: string[] }

interface State {
  cal: { facts: CalendarFacts | null; at: number; ok: boolean; day: string };
  breadth: Slot<RawBreadth>;
  trend: Slot<Map<string, number>>;
  minutes: Slot<MinutePoint[]>;
  themes: Slot<{ day: LadderDay; prevTags: Map<string, string[]> | null }>;
  vane: Slot<VaneRaw>;
  /** 已定稿的那些天的连板天梯（昨日的题材与板位），一天取一次 */
  ladders: Map<string, LadderDay>;
  ladderFlights: Map<string, Promise<LadderDay | string>>;
  /** 每一天最近一次去取是什么时候、有没有回来过(只为板数去取时,不跟着每一轮重取) */
  ladderAsked: Map<string, { at: number; back: boolean }>;
  /** 各天并好的题材线，和并的时候用的是哪几天的天梯（换了一份就重新并） */
  lines: Map<string, { days: LadderDay[]; lines: BoardLine[] }>;
  /** 正在后台补前几个交易日的天梯 */
  lineFill: Promise<void> | null;
  bars: Map<string, Bar[]>;
  frames: SpeedFrame[];
  ranks: { stamp: string; data: RanksData } | null;
  /** 按最近一轮全市场扫描数出来的涨跌分布（一轮只数一次） */
  own: { stamp: string; dist: Distribution | null } | null;
  scanAskedAt: number;
}
const states = new Map<string, State>();
const stateOf = (ctx: ServiceContext): State => {
  let st = states.get(ctx.dataRoot);
  if (!st) {
    st = { cal: { facts: null, at: 0, ok: false, day: "" }, breadth: slot(), trend: slot(), minutes: slot(), themes: slot(), vane: slot(),
      ladders: new Map(), ladderFlights: new Map(), ladderAsked: new Map(), lines: new Map(), lineFill: null, bars: new Map(), frames: [], ranks: null, own: null, scanAskedAt: 0 };
    states.set(ctx.dataRoot, st);
  }
  return st;
};
/** 测试用：清掉进程里的状态 */
export function resetWatchBoard(): void { states.clear(); }
/** 测试用：等后台在取的都回来 */
export async function settleWatchBoard(ctx: ServiceContext): Promise<void> {
  const st = states.get(ctx.dataRoot);
  if (!st) return;
  for (let i = 0; i < 6; i++) {
    const pending = [...[st.breadth, st.trend, st.minutes, st.themes, st.vane].map((s) => s.inflight), st.lineFill].filter(Boolean);
    if (!pending.length) return;
    await Promise.all(pending);
  }
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const failed = (env: unknown) => !env || typeof env !== "object" || (env as { status?: unknown }).status === "failed";
const extraOf = (env: unknown): Record<string, unknown> => {
  const x = (env as { extra?: unknown } | null)?.extra;
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
};
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^[A-Za-z_][\w.]*(Error|Exception|NotAvailable|Timeout)?:\s*/, "").slice(0, 120);

/** 没取到时先隔这么久再试,每多一次加一倍,最多到这一块平常的间隔:午休 5 分钟、收盘后 10 分钟一次的块,断一下不用等满 */
export const RETRY_FIRST_MS = 30_000;
/**
 * 到点了就在后台取一次。取到 → 换成新的（again：取到了但缺一部分，照样换上、早点再取）；loader 说「现在没有」→ 清掉旧的、留原因；出错 → 旧的留着、标原因。
 * key 变了（换日）旧数据立刻作废。
 */
export function drive<T>(s: Slot<T>, key: string, ttl: number, now: () => number, load: () => Promise<{ data: T; again?: boolean } | { none: string }>): void {
  if (s.key !== key) { s.key = key; s.data = null; s.reason = null; s.at = 0; s.okAt = null; s.misses = 0; }
  const wait = s.misses ? Math.min(ttl, RETRY_FIRST_MS * 2 ** (s.misses - 1)) : ttl;
  if (s.inflight || now() - s.at < wait) return;
  s.inflight = load()
    .then((r) => {
      if (s.key !== key) return;
      if ("data" in r) { s.data = r.data; s.reason = null; s.okAt = now(); s.misses = r.again ? (s.misses ?? 0) + 1 : 0; } else { s.data = null; s.reason = r.none; s.okAt = null; s.misses = (s.misses ?? 0) + 1; }
    })
    .catch((e) => { if (s.key === key) { s.reason = `这次没取到：${why(e) || "原因不明"}`; s.misses = (s.misses ?? 0) + 1; } })
    .finally(() => { s.at = now(); s.inflight = null; });
}
export const block = <T>(s: Slot<unknown>, data: T | null, idle: string | null): BoardBlock<T> => ({
  data, reason: data === null ? (idle ?? s.reason ?? "正在取") : s.reason,
  as_of: data !== null && s.okAt !== null ? new Date(s.okAt).toISOString() : null, stale: data !== null && s.reason !== null,
});

/**
 * 涨跌分布和三所成交额是两个源，各取各的：成交额到了、分布没到，同一天上一份分布先留着，早点再取。
 * 源站在撮合前把 23 档全回成 0，那是「还没有」，不是 0 家涨 0 家跌（2026-12-28 线上 09:15–09:25 一直写着上涨 0、下跌 0，几天的回放第一格也都是 0）；
 * 09:25 撮合、09:30 开盘那一下还常有一两次整个是空的。没给的这一阵用哪一份、怎么写明，在 shortlineWatchBoard 里定。
 */
async function loadBreadth(ctx: ServiceContext, quoteDay: string | null, before: RawBreadth | null, now: () => number, fetch: Fetch, signal: AbortSignal): Promise<{ data: RawBreadth; again?: boolean } | { none: string }> {
  const r = await fetch(ctx, { endpoint: "em_market_breadth", consistency: { mode: "fresh" }, signal });
  if (failed(r.envelope)) throw new Error(failedNote(r.envelope) || "东财涨跌分布与三所成交额都没取到");
  const date = str(extraOf(r.envelope).date);
  if (quoteDay && date && date !== quoteDay) return { none: `源站给的是 ${date} 的读数，不是 ${quoteDay} 的，先不用` };
  const buckets: { key: number; count: number }[] = [];
  const amounts = new Map<string, number>();
  for (const row of rowsOf(r.envelope)) {
    const dist = /^dist\|(-?\d+)$/.exec(row.key), ex = /^exchange\|(SH|SZ|BJ)$/.exec(row.key);
    const count = num(row.f.market_dist_count?.value), amount = num(row.f.market_turnover_amount?.value);
    if (dist && count !== null) buckets.push({ key: Number(dist[1]), count });
    if (ex && amount !== null && amount > 0) amounts.set(ex[1]!, amount);
  }
  const bins = breadthBins(buckets);
  const got = bins && bins.total > 0 ? bins : null;
  const missing = got ? null : bins ? "东财还没给出涨跌家数" : buckets.length ? "涨跌分布档位不全，这次不画" : "涨跌分布这次没取到";
  const kept = !got && before?.dist && before.date === date ? before : null;
  const sh = amounts.get("SH"), sz = amounts.get("SZ");
  const notes: string[] = [];
  if (sh === undefined || sz === undefined) notes.push(`${[sh === undefined ? "沪市" : "", sz === undefined ? "深市" : ""].filter(Boolean).join("、")}成交额没取到，两市合计不出`);
  return { data: {
    date: date || quoteDay || "", dist: got ?? kept?.dist ?? null, distAt: kept?.distAt ?? now(), missing,
    amount: sh !== undefined && sz !== undefined ? sh + sz : null, bj: amounts.get("BJ") ?? null, notes,
  }, ...(got && sh !== undefined && sz !== undefined ? {} : { again: true }) };
}

/** 手上的扫描数出来的涨跌分布：只认今天 09:25 撮合以后才开扫的那几轮，在那之前是虚拟价 */
function scanned(st: State, scan: ReturnType<NonNullable<BoardDeps["scan"]>>, day: string): { dist: Distribution; at: number } | null {
  const from = scan.completed_from ? clockOf(new Date(scan.completed_from)) : null;
  if (!scan.completed_at || !from || from.day !== day || from.hm < "09:25") return null;
  if (st.own?.stamp !== scan.completed_at) st.own = { stamp: scan.completed_at, dist: scanBins(scan.quotes, day, scan.expected) };
  return st.own.dist ? { dist: st.own.dist, at: Date.parse(scan.completed_at) } : null;
}

async function loadTrend(ctx: ServiceContext, fetch: Fetch, signal: AbortSignal): Promise<{ data: Map<string, number> } | { none: string }> {
  const r = await fetch(ctx, { endpoint: "em_market_trend", signal });
  if (failed(r.envelope)) throw new Error(failedNote(r.envelope) || "两市历史成交额没取到");
  const by = new Map<string, number>();
  for (const row of rowsOf(r.envelope)) {
    const m = /^amount\|(\d{4}-\d{2}-\d{2})$/.exec(row.key), v = num(row.f.market_amount_total?.value);
    if (m && v !== null && v > 0) by.set(m[1]!, v);
  }
  return by.size ? { data: by } : { none: "两市历史成交额这次是空的" };
}

async function loadMinutes(ctx: ServiceContext, prev: string, fetch: Fetch, signal: AbortSignal): Promise<{ data: MinutePoint[] } | { none: string }> {
  const r = await fetch(ctx, { endpoint: "cn_review_index_minutes", args: { date: prev }, signal });
  if (failed(r.envelope)) throw new Error(failedNote(r.envelope) || `${prev} 的上证指数分时没取到`);
  if (extraOf(r.envelope).complete !== true) return { none: `${prev} 的上证指数分时不全，不拿来推算` };
  const points = rowsOf(r.envelope).flatMap((row): MinutePoint[] => {
    const m = /^minute\|(\d{2}:\d{2})$/.exec(row.key), v = num(row.f.index_minute_amount?.value);
    return m && v !== null ? [{ time: m[1]!, amount: v }] : [];
  });
  return points.length >= 240 ? { data: points } : { none: `${prev} 的上证指数分时不全，不拿来推算` };
}

function ladderOf(env: unknown): LadderDay | string {
  const res = extraOf(env).result as Record<string, unknown> | undefined;
  const lad = res?.ladder as Record<string, unknown> | undefined;
  if (!res || !lad) return "连板天梯没有返回结果";
  if (lad.available !== true) return str(lad.reason) || "涨停池没取到";
  const levels = (Array.isArray(lad.levels) ? lad.levels : []).flatMap((x): LadderLevelIn[] => {
    const lv = x as Record<string, unknown>;
    const boards = num(lv.boards);
    if (boards === null) return [];
    const stocks = (Array.isArray(lv.stocks) ? lv.stocks : []).flatMap((y): LadderStockIn[] => {
      const s = y as Record<string, unknown>;
      const code = str(s.code);
      return /^\d{6}$/.test(code) ? [{
        code, name: str(s.name) || code, board: str(s.board), boards: num(s.boards) ?? boards, label: str(s.label) || `${boards}板`,
        first_seal: /^\d{6}$/.test(str(s.first_seal)) ? str(s.first_seal) : null, broken_times: num(s.broken_times),
        seal_fund: num(s.seal_fund), last_seal: /^\d{6}$/.test(str(s.last_seal)) ? str(s.last_seal) : null,
        tags: Array.isArray(s.tags) ? s.tags.filter((t): t is string => typeof t === "string" && !!t) : [],
      }] : [];
    });
    const fell = (Array.isArray(lv.fell) ? lv.fell : []).flatMap((y) => {
      const f = y as Record<string, unknown>;
      return /^\d{6}$/.test(str(f.code)) ? [{ code: str(f.code), outcome: str(f.outcome) }] : [];
    });
    return [{ boards, stocks, fell }];
  });
  return {
    date: str(res.date), prev_date: str(res.prev_date) || null, settled: res.settled === true, levels,
    total: num(lad.total_limit_up) ?? levels.reduce((n, lv) => n + lv.stocks.length, 0), covered: num(lad.reason_covered) ?? 0,
    note: str(lad.reason_note), reasonOk: lad.reason_available === true,
  };
}

/** 手上最多留几天的天梯：今天并线要往前看 4 天、昨日风向标再往前 1 天，另留出龙头池和回放往日要的 */
const LADDERS_KEPT = 16;
/** 已定稿那天的连板天梯（昨日的板位、首封时间、涨停原因）。当天取过就不再取 */
function settledLadder(ctx: ServiceContext, st: State, date: string, fetch: Fetch, signal: AbortSignal): Promise<LadderDay | string> {
  const hit = st.ladders.get(date);
  if (hit?.reasonOk) return Promise.resolve(hit);
  // 题材涨停和风向标会同时要同一天：只取一次
  const flying = st.ladderFlights.get(date);
  if (flying) return flying;
  const run = (async (): Promise<LadderDay | string> => {
    const r = await fetch(ctx, { endpoint: "cn_shortline_board_ladder", args: { date }, signal });
    if (failed(r.envelope)) return failedNote(r.envelope) || `${date} 的涨停池没取到`;
    const day = ladderOf(r.envelope);
    if (typeof day === "string") return day;
    // 板数、首封时间不靠涨停原因(两家源站):没有原因也先留着,龙头池、梯队照样用;要按原因分题材的下次再取
    if (day.settled) { st.ladders.set(date, day); if (st.ladders.size > LADDERS_KEPT) st.ladders.delete(st.ladders.keys().next().value!); }
    if (!day.reasonOk) return `${date} 的涨停原因没取到${day.note ? `（${day.note}）` : ""}`;
    return day;
  })().finally(() => { st.ladderFlights.delete(date); st.ladderAsked.set(date, { at: Date.now(), back: true }); if (st.ladderAsked.size > LADDERS_KEPT * 2) st.ladderAsked.delete(st.ladderAsked.keys().next().value!); });
  if (!st.ladderAsked.has(date)) st.ladderAsked.set(date, { at: Date.now(), back: false });
  st.ladderFlights.set(date, run);
  return run;
}
/** 并线看近几个交易日的天梯（和题材页同一个窗口，线名和只数才一样），从早到晚。往前哪天还没有就到那里为止，取到了再并进来 */
function lineDays(st: State, day: LadderDay): LadderDay[] {
  const out = [day];
  while (out.length < LINE_DAYS) {
    const { date, prev_date } = out[0]!, prev = prev_date && prev_date < date ? st.ladders.get(prev_date) : undefined;
    if (!prev) break;
    out.unshift(prev);
  }
  return out;
}
function linesFor(st: State, day: LadderDay): BoardLine[] {
  const days = lineDays(st, day), hit = st.lines.get(day.date);
  if (hit && hit.days.length === days.length && hit.days.every((d, i) => d === days[i])) return hit.lines;
  const lines = boardLines(days);
  st.lines.set(day.date, { days, lines });
  if (st.lines.size > 4) st.lines.delete(st.lines.keys().next().value!);
  return lines;
}
/** 往前的日子没取到，隔这么久再试（少一天只影响几条线叫什么，不急） */
const LINE_RETRY_MS = 5 * 60_000;
/** 从 from 起往前补 days 天的天梯，一天一天取；手上有的不再取，刚取过没取到的隔一会儿再试 */
async function fillLineDays(ctx: ServiceContext, st: State, from: string | null, days: number, fetch: Fetch, signal: AbortSignal): Promise<void> {
  for (let d = from, n = 0; d && n < days; n++) {
    if (!st.ladders.get(d)?.reasonOk && Date.now() - (st.ladderAsked.get(d)?.at ?? 0) >= LINE_RETRY_MS) await settledLadder(ctx, st, d, fetch, signal).catch(() => "");
    const prev = st.ladders.get(d)?.prev_date ?? null;
    d = prev && prev < d ? prev : null;
  }
}
/** 并线要看的日子还没补完：头一阵先按手上的并，补齐了要再算一次。去取过、没取到的不等 */
const linesWaiting = (st: State, day: LadderDay): boolean => {
  const { length, 0: first } = lineDays(st, day), next = first!.prev_date;
  return length < LINE_DAYS && !!next && next < first!.date && !st.ladderAsked.get(next)?.back;
};
const tagsBy = (day: LadderDay) => new Map(day.levels.flatMap((lv) => lv.stocks.map((s) => [s.code, s.tags] as const)));

/**
 * 这一次一条涨停原因都没有、同一天之前取到过:先用之前的,新涨停的票等下一次。之前取到的盖不住一半就不用,照「还没写」办:
 * 2026-12-31 09:25 同花顺只带出两只(昨天就有的),第一批 09:41 才写,这十五分钟里 18 只涨停都按这两只的原因分题材,还说是「没取到」
 */
function withKnownTags(day: LadderDay, was: LadderDay | null): LadderDay {
  if (day.reasonOk || was?.date !== day.date) return day;
  const known = new Map(was.levels.flatMap((lv) => lv.stocks.flatMap((s) => (s.tags.length ? [[s.code, s.tags] as const] : []))));
  const levels = day.levels.map((lv) => ({ ...lv, stocks: lv.stocks.map((s) => ({ ...s, tags: s.tags.length ? s.tags : known.get(s.code) ?? [] })) }));
  const covered = levels.reduce((n, lv) => n + lv.stocks.filter((s) => s.tags.length).length, 0);
  return covered && covered * 2 >= day.total ? { ...day, levels, covered, reasonOk: true, note: "涨停原因这次没取到，先用之前取到的" } : day;
}
/** 同花顺列出了涨停、一条原因都还没写(取数层的说明里写着「原因覆盖 0/14 只」);别的都是没取到 */
const REASON_UNWRITTEN = /原因覆盖 0\/\d+ 只/;
const noReasonText = (day: LadderDay): string => (REASON_UNWRITTEN.test(day.note)
  ? "同花顺还没写今天的涨停原因，一般 9:40 前后有第一批，写出来自动补上。" : "涨停原因这次没取到，过一会儿自动再取。");

/** 涨停原因是另一家源站(同花顺)写的:开盘后约十分钟才有第一批,偶尔也取不到。只影响按原因分的题材,板数和首封时间照给 */
async function loadThemes(ctx: ServiceContext, st: State, date: string, fetch: Fetch, now: () => number, signal: AbortSignal): Promise<{ data: { day: LadderDay; prevTags: Map<string, string[]> | null }; again: boolean } | { none: string }> {
  const r = await fetch(ctx, { endpoint: "cn_shortline_board_ladder", args: { date }, signal });
  if (failed(r.envelope)) throw new Error(failedNote(r.envelope) || `${date} 的涨停池没取到`);
  const got = ladderOf(r.envelope);
  if (typeof got === "string") throw new Error(got);
  if (got.date !== date) return { none: `源站给的是 ${got.date || "别的日子"} 的涨停池，不是 ${date} 的，先不用` };
  const final = got.settled && (r.fetched_at ? Date.parse(r.fetched_at) : now()) >= finalFrom(ctx.dataRoot, "ladder", date);
  const day = { ...withKnownTags(got, st.themes.key === date ? st.themes.data?.day ?? null : null), final };
  let prevTags: Map<string, string[]> | null = null;
  if (day.prev_date) {
    const prev = await settledLadder(ctx, st, day.prev_date, fetch, signal).catch(() => "");
    if (typeof prev !== "string") prevTags = tagsBy(prev);
  }
  // 板数有了、今天或昨天的涨停原因还缺:先用着,午休、收盘后也半分钟就再取一次
  return { data: { day, prevTags }, again: (!got.reasonOk && got.total > 0) || (!!day.prev_date && !prevTags) };
}

async function quotesFor(ctx: ServiceContext, codes: string[], fresh: boolean, fetch: Fetch, signal: AbortSignal): Promise<{ quotes: Map<string, WQuote>; failedBatches: number }> {
  const batches: string[][] = [];
  for (let i = 0; i < codes.length; i += 50) batches.push(codes.slice(i, i + 50));
  const envs = await pool(batches, 3, async (b) => {
    try {
      const r = await fetch(ctx, { endpoint: "tx_quotes_batch", args: { codes: b.map(cnQuoteCode) }, ...(fresh ? { consistency: { mode: "fresh" as const } } : {}), signal });
      return failed(r.envelope) ? undefined : r.envelope;
    } catch (e) {
      if (signal.aborted) throw e;
      return undefined;
    }
  });
  return { quotes: wquotesOf(envs.filter(Boolean)), failedBatches: envs.filter((e) => !e).length };
}

async function loadVane(ctx: ServiceContext, st: State, sample: string, quoteDay: string, fresh: boolean, deps: Required<Pick<BoardDeps, "fetch" | "bars">>, signal: AbortSignal): Promise<{ data: VaneRaw; again: boolean } | { none: string }> {
  const day = await settledLadder(ctx, st, sample, deps.fetch, signal);
  if (typeof day === "string") throw new Error(day);
  const waiting = linesWaiting(st, day), picks = vanePicks(day.levels, linesFor(st, day));
  if (!picks.length) return { none: `${sample} 的涨停股没有归出题材` };
  const notes: string[] = [];
  const codes = [...new Set(picks.flatMap((p) => p.members.map((m) => m.code)))].slice(0, 200);
  const { quotes, failedBatches } = await quotesFor(ctx, codes, fresh, deps.fetch, signal);
  if (failedBatches) notes.push(`行情有 ${failedBatches} 批没取到，题材平均只算取到的`);
  const shown = [...new Set(picks.flatMap((p) => p.picks.map((x) => x.stock.code)))];
  const need = shown.filter((c) => !st.bars.has(`${sample}|${c}`));
  let missed = 0;
  await pool(need, 3, async (code) => {
    const got = async (cons: { consistency?: { mode: "fresh" } }) => {
      const r = await deps.fetch(ctx, { endpoint: "tx_kline", symbol: code, args: { count: 8 }, ...cons, signal });
      return failed(r.envelope) ? [] : deps.bars(ctx, r).filter((b) => b.date < quoteDay);
    };
    try {
      // 本地有旧快照时它停在取的那天：最后一根不是昨天就重取一次
      let bars = await got({});
      if (bars[bars.length - 1]?.date !== sample) bars = await got({ consistency: { mode: "fresh" } });
      if (bars[bars.length - 1]?.date === sample) st.bars.set(`${sample}|${code}`, bars); else missed++;
    } catch (e) {
      if (signal.aborted) throw e;
      missed++;
    }
  });
  for (const k of st.bars.keys()) if (!k.startsWith(`${sample}|`)) st.bars.delete(k);
  if (missed) notes.push(`${missed} 只的日线没取到或没更新到 ${sample}，昨日涨幅和近 3 日不给`);
  return { data: { sample, quoteDay, picks, quotes, notes }, again: waiting || failedBatches > 0 || missed > 0 };
}

// ---------------------------------------------------------------- 视图

async function calendar(ctx: ServiceContext, st: State, day: string, nowMs: number, fetch: Fetch, signal: AbortSignal): Promise<CalendarFacts | null> {
  if (st.cal.day === day && nowMs - st.cal.at < (st.cal.ok ? 30 * 60_000 : 60_000)) return st.cal.facts;
  const facts = await fetchTodayCalendar(ctx, day, fetch as Parameters<typeof fetchTodayCalendar>[2], signal);
  st.cal = { facts, at: nowMs, ok: facts !== null, day };
  return facts;
}

const SESSION: Phase[] = ["auction", "morning", "afternoon", "closing_auction"];
const defaultScan = (ctx: ServiceContext) => { const m = marketScanMeta(ctx); return { quotes: marketQuotes(ctx), day: m.day, completed_at: m.completed_at, completed_from: m.completed_from, expected: m.expected }; };
/** 页面带动的扫描和请求解耦：页面关了，这一轮照常扫完 */
const defaultTick = (ctx: ServiceContext) => { void tickMarket(ctx, new AbortController().signal).catch(() => {}); };

function ranksBlock(ctx: ServiceContext, st: State, env: { quoteDay: string | null; continuous: boolean; session: boolean; nowMs: number; drive: boolean }, deps: Required<Pick<BoardDeps, "scan" | "tick">>): BoardBlock<RanksData> {
  const none = (reason: string): BoardBlock<RanksData> => ({ data: null, reason, as_of: null, stale: false });
  if (!env.quoteDay) return none("交易日历没取到，不知道该看哪一天的报价");
  const scan = deps.scan(ctx);
  const ymd = env.quoteDay.replaceAll("-", "");
  const quoted = scan.completed_at ? scan.quotes.filter((q) => q.quote_time.startsWith(ymd)).length : 0;
  const completed = scan.completed_at ? Date.parse(scan.completed_at) : 0;
  // 页面开着、别的进程没在扫时，由页面带动扫一轮：交易时段跟 30 秒节拍，其余时段只在没有这一天的报价时补一轮（10 分钟内不重复要）
  if (env.drive && !marketDrivenElsewhere(ctx.dataRoot)) {
    const due = env.session ? env.nowMs - completed >= 30_000 : quoted < 1000 && env.nowMs - st.scanAskedAt >= IDLE_EVERY_MS;
    if (due) { st.scanAskedAt = env.nowMs; deps.tick(ctx); }
  }
  if (!scan.completed_at || quoted < 1000) return none(`全市场扫描还没有 ${env.quoteDay} 的报价${env.drive ? "，正在扫（约半分钟）" : ""}`);
  // 攒涨速：每轮扫描记一帧现价；两帧之间断了 2 分钟以上（午休、页面关过）就从头攒
  const last = st.frames[st.frames.length - 1];
  if (env.continuous && (!last || completed > last.t)) {
    if (last && completed - last.t > 120_000) st.frames = [];
    st.frames.push({ t: completed, prices: new Map(scan.quotes.flatMap((q) => (q.price !== null && q.price > 0 && q.quote_time.startsWith(ymd) ? [[q.symbol, q.price] as const] : []))) });
    if (st.frames.length > 14) st.frames.splice(0, st.frames.length - 14);
  } else if (!env.continuous) st.frames = [];
  const base = env.continuous ? speedBase(st.frames, completed) : null;
  const stamp = `${env.quoteDay}|${scan.completed_at}|${base?.t ?? 0}`;
  if (st.ranks?.stamp !== stamp) {
    const r = rankLists(scan.quotes, env.quoteDay, base?.prices ?? null);
    const span = st.frames.length ? Math.round((completed - st.frames[0]!.t) / 1000) : 0;
    st.ranks = { stamp, data: {
      date: env.quoteDay, scanned_at: scan.completed_at, sample: r.sample, expected: scan.expected, boards: r.boards, counts: r.counts,
      speed_window_sec: base ? Math.round((completed - base.t) / 1000) : null,
      speed_reason: base ? null : !env.continuous ? "涨速只在连续竞价时段算" : `涨速要和约 3 分钟前的那一轮扫描比，现在只攒了 ${span} 秒`,
    } };
  }
  const age = env.nowMs - completed;
  const late = env.session && age > 120_000;
  return { data: st.ranks.data, reason: late ? `全市场扫描已经 ${Math.round(age / 60_000)} 分钟没更新` : null, as_of: scan.completed_at, stale: late };
}

/**
 * `POST /view/shortline_watch_board {action:"poll"}`：页面每隔十几秒调一次，到点的块在后台取，立刻返回手上的。
 * `GET /view/shortline_watch_board`：只读手上的，不带动取数（读永远不写盘）。
 */
export async function shortlineWatchBoard(ctx: ServiceContext, driveFetch: boolean, signal: AbortSignal, deps: BoardDeps = {}): Promise<WatchBoardView> {
  const fetch: Fetch = deps.fetch ?? fetchEndpoint;
  const clock = deps.clock ?? (() => new Date());
  const scan = deps.scan ?? defaultScan, tick = deps.tick ?? defaultTick;
  const bars = deps.bars ?? ((c: ServiceContext, r: FetchOut) => klineBars(c, r.envelope, r.out_dir ?? ""));
  const now = clock(), nowMs = now.getTime();
  const { day, hm, hms } = clockOf(now);
  const phase = phaseOf(now);
  const st = stateOf(ctx);
  // 全市场读数由别的进程备着(双进程形态的本机 API 进程)时,本进程只读不取:它的取数槽位平时就是空的,临时取一轮只会多起取数进程挤内存(2026-12-15 网站版)。
  // 交易日历照取(轻,且要靠它知道是哪一天)
  const pull = driveFetch && !marketDrivenElsewhere(ctx.dataRoot);
  const cal = driveFetch || (st.cal.day === day && st.cal.ok) ? await calendar(ctx, st, day, nowMs, fetch, signal) : st.cal.day === day ? st.cal.facts : null;
  const tradingDay = cal ? cal.is_today_trading_day : phase === "weekend" ? false : null;
  const quoteDay = cal?.last_trading_day ?? (tradingDay === null && phase !== "weekend" ? day : null);
  const open = tradingDay !== false && quoteDay === day;
  const session = open && SESSION.includes(phase);
  const continuous = open && (phase === "morning" || phase === "afternoon");
  /** 这一天的盘还没收完（开盘前也算：数字还会变） */
  const unsettled = open && phase !== "closed";
  const settling = closingDown(open, phase, hm);
  // 定稿以后取全过的不再去取：原来整晚、整个周末每 10 分钟一次，源站夜里断一阵就跟着一直失败，而页面早就用不着了（2026-12-30）
  const settledAt = quoteDay && !session ? finalFrom(ctx.dataRoot, "ladder", quoteDay) : Infinity;
  const every = (s: Slot<unknown>, key: string, base: number, final = true) => (final && s.key === key && !s.misses && (s.okAt ?? 0) >= settledAt ? Infinity
    : session ? base : settling ? CLOSE_EVERY_MS : open && phase === "lunch" ? LUNCH_EVERY_MS : IDLE_EVERY_MS);
  const bg = new AbortController().signal;   // 后台取数和发起它的请求解耦
  const t = () => clock().getTime();

  // ---- 涨跌分布与量能
  const preOpen = open && phase === "pre_open";
  let breadthIdle: string | null = null;
  if (!quoteDay) breadthIdle = "交易日历没取到，不知道该看哪一天";
  else if (open && hm < "09:25") breadthIdle = "09:25 集合竞价撮合后才有今天的涨跌分布";
  else if (pull) drive(st.breadth, quoteDay, every(st.breadth, quoteDay, BREADTH_EVERY_MS), t, () => loadBreadth(ctx, quoteDay, st.breadth.data, t, fetch, bg));
  const prevDay = open ? cal?.previous_trading_day ?? null : null;
  if (pull && quoteDay && !preOpen) {
    drive(st.trend, quoteDay, st.trend.data && st.trend.key === quoteDay ? Infinity : 120_000, t, () => loadTrend(ctx, fetch, bg));
    if (unsettled && prevDay) drive(st.minutes, prevDay, st.minutes.data && st.minutes.key === prevDay ? Infinity : 120_000, t, () => loadMinutes(ctx, prevDay, fetch, bg));
  }
  const rawB = st.breadth.key === quoteDay && !breadthIdle ? st.breadth.data : null;
  // 东财这一刻没给分布（撮合那一下还是 0、开盘高峰断几十秒）：手上的全市场报价比留着的那份新，就用它数的
  const own = open && quoteDay && !breadthIdle && (rawB?.missing || st.breadth.reason) ? scanned(st, scan(ctx), quoteDay) : null;
  const byScan = own && own.at > (rawB?.dist ? rawB.distAt : 0) ? own : null;
  let breadth: BreadthData | null = null;
  if (quoteDay && (rawB || byScan)) {
    const date = rawB?.date ?? quoteDay;
    const trend = st.trend.key === quoteDay ? st.trend.data : null;
    const prevDate = trend ? [...trend.keys()].filter((d) => d < date).sort().pop() ?? null : null;
    const minutes = prevDay && st.minutes.key === prevDay ? st.minutes.data : null;
    const closed = !unsettled;
    const progress = !closed && minutes && (!prevDate || prevDate === prevDay) ? progressAt(minutes, hms) : null;
    const progressReason = closed ? null : hm < "09:30" ? "09:30 开盘后才推算" : !prevDay ? "交易日历没取到，不知道昨日是哪天"
      : prevDate && prevDate !== prevDay ? "昨日成交额和交易日历对不上，不推算" : st.minutes.reason ?? (st.minutes.inflight ? "昨日分时正在取" : "昨日分时没取到，不推算");
    breadth = {
      date, dist: byScan?.dist ?? rawB?.dist ?? null, dist_reason: byScan || rawB?.dist ? null : rawB?.missing ?? null,
      volume: volumeRead({ amount: rawB?.amount ?? null, bj: rawB?.bj ?? null, prevDate, prevFull: prevDate ? trend!.get(prevDate)! : null, progress, progressReason, closed, prevPending: !trend && !st.trend.reason }),
      notes: [
        ...(byScan ? [`东财这会儿没给涨跌分布，先按全市场报价数的（${clockOf(new Date(byScan.at)).hms} 扫完）`]
          : rawB?.missing && rawB.dist ? [`涨跌分布最近一次没取到，先用 ${clockOf(new Date(rawB.distAt)).hms} 的`] : []),
        ...(rawB?.notes ?? []), ...(!trend ? [st.trend.reason ? `昨日全天成交额${st.trend.reason}` : "昨日全天成交额正在取（约 20 秒）"] : [])],
    };
  }

  // ---- 题材涨停
  let themesIdle: string | null = null;
  if (!quoteDay) themesIdle = "交易日历没取到，不知道该看哪一天";
  else if (open && hm < "09:25") themesIdle = "09:25 集合竞价撮合后才有今天的涨停池";
  // 手上这份可能是 17:00 刚过存下的，看名单自己认没认定稿，不看几点读的
  else if (pull) drive(st.themes, quoteDay, every(st.themes, quoteDay, THEMES_EVERY_MS, st.themes.data?.day.final === true), t, () => loadThemes(ctx, st, quoteDay, fetch, t, bg));
  const rawT = st.themes.key === quoteDay && !themesIdle ? st.themes.data : null;
  // 前几个交易日的天梯在后台补，不拦着面板；头一次启动时让盯盘自己要的先取完
  if (pull && rawT && !st.lineFill) st.lineFill = afterFirstFeed(ctx.dataRoot).then(() => fillLineDays(ctx, st, rawT.day.prev_date, LINE_DAYS, fetch, bg)).finally(() => { st.lineFill = null; });

  // ---- 综合排名（先算：题材涨停里个股的此刻涨幅也取自这份扫描）
  const ranks: BoardBlock<RanksData> = preOpen
    ? { data: null, reason: "09:15 起采集今日报价，样本足够后显示综合排名", as_of: null, stale: false }
    : ranksBlock(ctx, st, { quoteDay, continuous, session, nowMs, drive: driveFetch }, { scan, tick });
  let themes: ThemeLimitsData | null = null;
  if (rawT) {
    const ymd = rawT.day.date.replaceAll("-", "");
    const pct = new Map<string, number>();
    for (const q of scan(ctx).quotes) if (q.pct !== null && q.quote_time.startsWith(ymd)) pct.set(q.symbol.slice(2), roundTo(q.pct, 2));
    themes = {
      date: rawT.day.date, prev_date: rawT.day.prev_date, settled: rawT.day.settled, total_limit_up: rawT.day.total, reason_covered: rawT.day.covered,
      reason_note: rawT.day.reasonOk ? rawT.day.note : "", ...themeLists(rawT.day.levels, linesFor(st, rawT.day), rawT.prevTags, pct), ...(!rawT.day.reasonOk && rawT.day.total ? { no_reason: noReasonText(rawT.day), by_boards: boardColumns(rawT.day.levels, pct) } : {}), priced: rawT.day.levels.reduce((n, lv) => n + lv.stocks.filter((s) => pct.has(s.code)).length, 0),
    };
  }

  // ---- 昨日风向标：交易日用日历里的上一个交易日；休市时用「上一个交易日」的前一个（题材涨停那块带回来的）
  const sample = open ? cal?.previous_trading_day ?? null : rawT?.day.prev_date ?? null;
  let vaneIdle: string | null = null;
  if (!quoteDay || !sample) vaneIdle = !quoteDay ? "交易日历没取到，不知道昨日是哪天" : "还不知道上一个交易日是哪天（等题材涨停那一块取到）";
  else if (pull) drive(st.vane, `${sample}>${quoteDay}`, every(st.vane, `${sample}>${quoteDay}`, VANE_EVERY_MS), t, () => loadVane(ctx, st, sample, quoteDay, session || settling, { fetch, bars }, bg));
  const rawV = sample && quoteDay && st.vane.key === `${sample}>${quoteDay}` ? st.vane.data : null;
  const vane: VaneData | null = rawV ? {
    sample_date: rawV.sample, quote_date: rawV.quoteDay,
    themes: vaneThemes(rawV.picks, rawV.quotes, new Map([...st.bars].flatMap(([k, v]) => (k.startsWith(`${rawV.sample}|`) ? [[k.slice(rawV.sample.length + 1), v] as const] : []))), rawV.sample, rawV.quoteDay),
    notes: rawV.notes,
  } : null;

  const first = (s: Slot<unknown>, has: boolean) => !has && s.inflight !== null;
  const updating = first(st.breadth, !!rawB) || first(st.themes, !!rawT) || first(st.vane, !!rawV);
  return {
    date: day, clock: hms, phase, trading_day: tradingDay, quote_day: quoteDay, session,
    poll_ms: updating ? 2_000 : session ? BOARD_POLL_MS : settling || (open && phase === "lunch") ? 60_000 : 120_000, updating,
    breadth: { ...block(st.breadth, breadth, breadthIdle), ...(byScan && !rawB ? { as_of: new Date(byScan.at).toISOString() } : {}) },
    themes: block(st.themes, themes, themesIdle),
    ranks,
    vane: block(st.vane, vane, vaneIdle),
    source: BOARD_SOURCE,
  };
}

export async function shortlineWatchBoardAct(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: BoardDeps = {}): Promise<WatchBoardView> {
  if (body.action !== "poll") throw new ServiceError("bad_request", "action 只能是 poll");
  return shortlineWatchBoard(ctx, true, signal, deps);
}

// ---------------------------------------------------------------- 给盯盘其余面板（watch_themes.ts）读的

/** 手上的连板天梯：今天这一场的（题材涨停那一块取的，未定稿时每 20 秒换一次）和已定稿的那几天的 */
export function boardLadders(ctx: ServiceContext): BoardLadders {
  const st = states.get(ctx.dataRoot);
  const today = st?.themes.data?.day ?? null;
  return {
    today, get: (date) => (today?.date === date ? today : st?.ladders.get(date) ?? null),
    waiting: (date) => !!st && (st.themes.key === date ? !st.themes.data && !st.themes.at && !!st.themes.inflight
      : !st.ladders.has(date) && st.ladderFlights.has(date) && !st.ladderAsked.get(date)?.back),
  };
}
export interface BoardLadders {
  today: LadderDay | null; get(date: string): LadderDay | null;
  /** 刚起来、第一次去取还没回来(不是取不到):那天的板数几秒后就有 */
  waiting?(date: string): boolean;
}
/** 只为板数再去取一次往日梯队,至少隔这么久(盘中每 5 秒算一轮,源站断着时不跟着每轮都打) */
const LADDER_RETRY_MS = 60_000;
/** 在后台取一次某个已定稿交易日的连板天梯（只要板数和首封时间:取过、正在取都不重复） */
export function wantSettledLadder(ctx: ServiceContext, date: string, fetch: Fetch = fetchEndpoint): void {
  const st = stateOf(ctx);
  if (st.ladders.has(date) || st.ladderFlights.has(date) || Date.now() - (st.ladderAsked.get(date)?.at ?? 0) < LADDER_RETRY_MS) return;
  void settledLadder(ctx, st, date, fetch, new AbortController().signal).catch(() => {});
}
/** 某个已定稿交易日的题材线（回放用）：前几个交易日的天梯补齐了再并 */
export async function settledLinesFor(ctx: ServiceContext, day: LadderDay, fetch: Fetch = fetchEndpoint): Promise<BoardLine[]> {
  const st = stateOf(ctx);
  await fillLineDays(ctx, st, day.prev_date, LINE_DAYS - 1, fetch, new AbortController().signal);
  return linesFor(st, day);
}
/** 某个交易日的连板天梯（已定稿的缓存住；取过、正在取都不重复）。取不到时给原因 */
export function settledLadderFor(ctx: ServiceContext, date: string, fetch: Fetch = fetchEndpoint): Promise<LadderDay | string> {
  return settledLadder(ctx, stateOf(ctx), date, fetch, new AbortController().signal);
}
export type BoardFetch = Fetch;
