/**
 * 盯盘 · 实时动态(移植自 Vibe AStock v2.0.0 vr/watchtower.py)。
 *
 * VA 用常驻线程每 3 秒全量轮询;这里改成**页面开着时由页面带动**:盯盘页每隔几秒请求一次,
 * 后台取行情、和上几次比、发现异动就记下来。判定只看行情,按共用数据根只算一份(watch_market.ts):同一只票一轮只判一次,
 * 再按每个人的名单筛出他的异动;开几个窗口、几个人同时盯都不会重复判、重复报。页面关了就不取。
 *
 * - 名单:持仓、自选、昨日梯队(昨日涨停股)、昨日成交额前十每次都取;500 亿以上大票(约 380 只)每 30 秒取一次。
 * - 规则(VA 同口径):3 分钟内涨跌 ≥ 1.5% 报急拉 / 急跌(至少攒够 1 分钟才判);碰到涨停价报封板,离开涨停价报开板;
 *   同一只同一类 5 分钟内不重复。只在连续竞价时段、且行情时间是今天(上午 ≥ 09:30、下午 ≥ 13:00)时判断;
 *   竞价和午休的报价不进比较基准(午休后重新攒)。
 *   「3 分钟内」= 现价和窗口内**最低 / 最高**一帧比(单调队列维护),不是和最早一帧比:先跌后拉、先拉后跌不漏报、不晚报。
 *   午休只清价格窗口、保留封板状态:上午封板、午后一开盘就开板要报出来;换日和其余休市时段才清封板状态。
 * - 当天的异动追加进用户数据的记录流 `watch-alerts`(按日期分段,默认在 `<数据目录>/shortline/alerts/<日期>.jsonl`),后台重启后接着显示;
 *   追加由按人筛选这一步做,同一事件对同一人只追加一次。
 * - 只列客观读数,不排序打分、不给买卖倾向。
 *
 * 双进程形态(scripts/start:本机 API 进程和后台进程分开)不由页面带动取数:后台进程里有一份常驻的(watch_warm.ts 的 feedLoop,这里叫 feeder),
 * 每轮取公开名单和本机台账里持仓自选的报价、交给共用判定,连同逐只报价、公开名单的标签一起写进 watch-live.json(只有代码和行情,不写哪几只是持仓);
 * API 进程收到轮询只读这份文件、加上本机台账拼出盯盘(servedPoll),不取行情、不判异动 —— 原来每次轮询都在 API 进程里取一遍,
 * 那边唯一的取数进程每 30 秒被三百多只大票占住 3–5 秒,后面的请求全在排队。没有后台进程的单进程形态没有这份,照旧由页面请求带动。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import type { LedgerRecord } from "../../ledger.ts";
import { ServiceError, fetchEndpoint, ledgerSnapshot, type FetchResult, type ServiceContext } from "../../service.ts";
import { heldFromLedger, replayTrades, tradeOf, MY_STOCK_KINDS } from "../holdings.ts";
import type { CalendarFacts } from "../session.ts";
import { SCHEDULE_TZ, failedNote, pool, rowsOf } from "../schedule.ts";
import { roundTo, validDate } from "./history.ts";
import { clockOf, fetchTodayCalendar, liveOf, type LiveCounts, type LiveNameSet } from "./intraday.ts";
import { backgroundInSeparateProcess } from "../../background_services.ts";
import { withFetchPriority } from "../../fetch_priority.ts";
import { cachedCalendar } from "./calendar_cache.ts";
import { finalFrom } from "./dossier_days.ts";
import { symbolOf } from "./theme_calc.ts";
import { liveWatchFile, markFed, monitorLoopElsewhere, openingFeed, warmElsewhere, warmIsLocal, writePrivateJson } from "./monitor_state.ts";
import { watchEvents, type WatchEvent } from "./watch_events.ts";
import { dateFormat } from "../../intl_cache.ts";
import { declareStreamKind, userStore } from "../../user_store.ts";
import { deliverToUser, feedMarket, idleMarket, readEventWindow, resetMarketState, SEEN_EVERY_MS, watchSharedRoot, type FeedResult, type MarketQuoteIn } from "./watch_market.ts";

export const POLL_MS = 3_000;
export const BIGCAP_EVERY_MS = 30_000;
export const SURGE_WINDOW_MS = 180_000;
export const SURGE_MIN_SPAN_MS = 60_000;
export const SURGE_PCT = 1.5;
export const COOLDOWN_MS = 300_000;
export const FRAME_KEEP = 120;
export const ALERTS_KEEP = 500;
/** 名单(梯队、成交额前十、大票、持仓自选)多久重读一次 */
export const LISTS_EVERY_MS = 120_000;
/** 昨日梯队没取到的,先隔 15、30、60 秒再取:源站断一下线,页面就空着两分钟(2026-12-31 新装第一次打开碰上) */
const LADDER_RETRIES = 3;
const listsEvery = (missed = 0): number => (missed > 0 && missed <= LADDER_RETRIES ? FEED_IDLE_MS * 2 ** (missed - 1) : LISTS_EVERY_MS);
const QUOTE_BATCH = 50;
export const ALERTS_DIR_REL = path.join("shortline", "alerts");
export const WATCH_SOURCE = "腾讯实时行情;名单:持仓与自选(台账)、昨日梯队 cn_shortline_ladder、昨日成交额前十 cn_shortline_turnover_top、500 亿以上 cn_shortline_bigcaps";

// ---------------------------------------------------------------- 时段

export type Phase = "weekend" | "pre_open" | "auction" | "morning" | "lunch" | "afternoon" | "closing_auction" | "closed";
const PHASE_LABELS: Record<Phase, string> = {
  weekend: "周末休市", pre_open: "开盘前", auction: "集合竞价", morning: "上午连续竞价", lunch: "午间休市",
  afternoon: "下午连续竞价", closing_auction: "收盘集合竞价", closed: "已收盘",
};

/** 按北京时间钟点分时段(节假日另靠交易日历和行情时间判断) */
export function phaseOf(now: Date): Phase {
  const wd = dateFormat("en-US", { timeZone: SCHEDULE_TZ, weekday: "short" }).format(now);
  if (wd === "Sat" || wd === "Sun") return "weekend";
  const { hm } = clockOf(now);
  if (hm < "09:15") return "pre_open";
  if (hm < "09:30") return "auction";
  if (hm < "11:30") return "morning";
  if (hm < "13:00") return "lunch";
  if (hm < "14:57") return "afternoon";
  if (hm < "15:00") return "closing_auction";
  return "closed";
}
const continuous = (p: Phase) => p === "morning" || p === "afternoon";
/**
 * 收盘后头几分钟:收盘价要等 15:00 撮合,各源站再过一两分钟才写齐,所以接着取、不用存着的旧报价,15:08 起才放慢。
 * 原来一收盘面板就 10 分钟一次:12-25 15:06 页面写着「已收盘」,上证还是撮合前的 3561.19(收盘 3557.74),涨跌家数差三十几家、跌停少 4 家。
 */
export const closingDown = (open: boolean, phase: Phase, hm: string): boolean => open && phase === "closed" && hm < "15:08";
/**
 * 逐只报价此刻还在变:连续竞价之外,还有开盘集合竞价(虚拟价一直在变,09:25 撮合出竞价结果)、收盘集合竞价和收盘后头几分钟。
 * 这些时段一律现取,不用存着的(那份最多会旧 5 分钟)。2026-12-28 线上:竞价按「不怎么变」一分钟一拍、还拿到 5 分钟前存的,
 * 09:25:00 就定下的竞价结果到 09:26:31 才上屏,那一分半里「昨日涨停 · 分板位反馈」摆的是 09:21 的虚拟价。
 */
const quotesMoving = (open: boolean, phase: Phase, hm: string): boolean =>
  open && (continuous(phase) || phase === "auction" || phase === "closing_auction" || closingDown(open, phase, hm));
/** 下一次请求隔多久:连续竞价 3 秒,竞价 / 午休 15 秒,其余 60 秒(页面切走时页面自己停) */
export const pollMsOf = (p: Phase, tradingDay: boolean | null) =>
  tradingDay === false ? 60_000 : continuous(p) ? POLL_MS : p === "auction" || p === "lunch" || p === "closing_auction" ? 15_000 : 60_000;

// ---------------------------------------------------------------- 异动判断(纯计算)

export type AlertKind = "急拉" | "急跌" | "封板" | "开板";
export interface Alert { ts: string; code: string; name: string; kind: AlertKind; change_pct: number | null; price: number | null; pct: number | null; msg: string; sources: string[];
  /** 他没在看的时候发生的,打开后补上的(watch_market.ts);语音不念 */
  before?: boolean }
export interface Frame { t: number; price: number }
export interface DetectState {
  frames: Map<string, Frame[]>; limit: Map<string, boolean>; cooldown: Map<string, number>;
  /** 窗口内价格的单调队列:lo 队首是窗口最低帧,hi 队首是窗口最高帧 */
  lo: Map<string, Frame[]>; hi: Map<string, Frame[]>;
  /** 封板状态属于哪个交易日(换日清掉) */
  day?: string;
}
export const newDetectState = (): DetectState => ({ frames: new Map(), limit: new Map(), cooldown: new Map(), lo: new Map(), hi: new Map() });

/** 单调队列:新帧进队前把队尾比它「差」的弹掉,再把滑出窗口的队首弹掉 */
function monoPush(map: Map<string, Frame[]>, code: string, f: Frame, dominated: (back: Frame) => boolean): Frame[] {
  const q = map.get(code) ?? [];
  while (q.length && dominated(q[q.length - 1]!)) q.pop();
  q.push(f);
  while (q.length && f.t - q[0]!.t > SURGE_WINDOW_MS) q.shift();
  map.set(code, q);
  return q;
}
const span = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} 秒` : `${Math.round(ms / 60_000)} 分钟`);

const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;

/** 这一只这一刻的报价进来,和之前几帧比,返回新异动(已过冷却) */
export function detect(st: DetectState, code: string, q: { name: string; price: number; pct: number | null; limit_up: number | null }, t: number, ts: string, sources: string[]): Alert[] {
  const out: Alert[] = [];
  const emit = (kind: AlertKind, msg: string, change: number | null) => {
    const k = `${code}|${kind}`;
    if (t - (st.cooldown.get(k) ?? -Infinity) < COOLDOWN_MS) return;
    st.cooldown.set(k, t);
    out.push({ ts, code, name: q.name, kind, change_pct: change === null ? null : roundTo(change, 2), price: q.price, pct: q.pct, msg, sources });
  };
  const frame = { t, price: q.price };
  const frames = st.frames.get(code) ?? [];
  frames.push(frame);
  if (frames.length > FRAME_KEEP) frames.splice(0, frames.length - FRAME_KEEP);
  st.frames.set(code, frames);
  const lo = monoPush(st.lo, code, frame, (b) => b.price >= q.price)[0]!;
  const hi = monoPush(st.hi, code, frame, (b) => b.price <= q.price)[0]!;
  const today = q.pct === null ? "" : `，今日 ${signed(q.pct)}`;
  // 规则①:现价和 3 分钟窗口里的最低 / 最高一帧比;窗口至少攒够 1 分钟才判
  const first = frames.find((f) => t - f.t <= SURGE_WINDOW_MS);
  if (first && t - first.t >= SURGE_MIN_SPAN_MS) {
    const up = lo.price > 0 ? (q.price / lo.price - 1) * 100 : 0;
    const down = hi.price > 0 ? (q.price / hi.price - 1) * 100 : 0;
    if (up >= SURGE_PCT - 1e-9) emit("急拉", `${span(t - lo.t)} ${signed(up)}（现价 ${q.price}${today}）`, up);
    else if (down <= -SURGE_PCT + 1e-9) emit("急跌", `${span(t - hi.t)} ${signed(down)}（现价 ${q.price}${today}）`, down);
  }
  // 规则②:涨停价来自行情本身(含创业板 / 科创板 20%、北交所 30%);第一次见到只记状态不报
  if (q.limit_up !== null && q.limit_up > 0) {
    const at = q.price >= q.limit_up - 1e-6;
    const was = st.limit.get(code);
    if (was !== undefined) {
      if (at && !was) emit("封板", `触及涨停 ${q.limit_up}`, null);
      else if (!at && was) emit("开板", `涨停打开（现价 ${q.price}${today}）`, null);
    }
    st.limit.set(code, at);
  }
  return out;
}

// ---------------------------------------------------------------- 行情

export interface WQuote { name: string; price: number | null; pct: number | null; amount_yuan: number | null; limit_up: number | null; limit_down: number | null; quote_time: string }
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** 腾讯批量行情 → 6 位代码(名单里只有个股)→ 读数 */
export function wquotesOf(envs: readonly unknown[]): Map<string, WQuote> {
  const out = new Map<string, WQuote>();
  for (const env of envs) {
    for (const r of rowsOf(env)) {
      const m = /^(?:sh|sz|bj)?(\d{6})$/i.exec(r.key);
      if (!m) continue;
      const amt = num(r.f.turnover_amount?.value);
      out.set(m[1]!, {
        name: str(r.f.security_name?.value), price: num(r.f.price?.value), pct: num(r.f.change_pct?.value),
        amount_yuan: amt === null ? null : amt * 1e4,   // 端点给万元
        limit_up: num(r.f.limit_up_price?.value), limit_down: num(r.f.limit_down_price?.value), quote_time: str(r.f.quote_time?.value),
      });
    }
  }
  return out;
}

/** 这笔报价是不是今天连续竞价里的(上午 ≥ 09:30、下午 ≥ 13:00):竞价、午休、节前的报价不进比较 */
export function inSessionQuote(q: WQuote, day: string, phase: Phase): boolean {
  const ymd = day.replaceAll("-", "");
  if (q.quote_time.length !== 14 || !q.quote_time.startsWith(ymd)) return false;
  return q.quote_time.slice(8, 12) >= (phase === "afternoon" ? "1300" : "0930");
}

/**
 * 这笔报价在不在涨停价 / 跌停价上(行情源给的当天涨跌停价,不分时段:集合竞价里的价位碰到也算,由页面按时段写成「竞价涨停」)。
 * 报价不是 ymd 那天的、或没有涨跌停价时 null —— 不拿上一场的报价冒充。
 */
export function priceAtLimit(q: WQuote | undefined, ymd: string): "up" | "down" | null {
  if (!q || q.price === null || !(q.price > 0) || !ymd || !q.quote_time.startsWith(ymd)) return null;
  if (q.limit_up !== null && q.limit_up > 0 && q.price >= q.limit_up - 1e-6) return "up";
  if (q.limit_down !== null && q.limit_down > 0 && q.price <= q.limit_down + 1e-6) return "down";
  return null;
}
/**
 * 收盘后在不在涨跌停按东财的名单算,和复盘同一口径:收在跌停价、没封死的不在跌停名单里;收在涨停价、最后没封住的在炸板名单里。
 * 只看价格的话,2026-11-03 到 12-31 这 43 个交易日里有 7 天、共 8 只和复盘对不上。名单没到手、没列全的照旧按价格。
 */
export function limitByPools(at: "up" | "down" | null, code: string, names: LiveNameSet | undefined): "up" | "down" | null {
  const listed = (n: LiveNameSet["limit_down"] | undefined) => n?.rows.some((r) => r.code === code) === true;
  if (at === "up") return listed(names?.broken) ? null : at;
  const down = names?.limit_down;
  return at === "down" && down && down.rows.length >= down.total && !listed(down) ? null : at;
}

// ---------------------------------------------------------------- 名单

const A_SHARE = /^\d{6}$/;
const B_SHARE = /^(?:900|200)\d{3}$/;
export interface LadderRow { code: string; name: string; boards: number; label: string; sector: string }
interface Lists {
  at: number; quote_day: string | null; sample_day: string | null;
  holdings: { code: string; name: string }[]; watch: { code: string; name: string }[];
  /** 只在后台用来算浮动盈亏 %,不进页面 */
  costs: Map<string, { shares: number; cost_total: number }>;
  ladder: { sample_date: string; quote_date: string; highest: number; stocks: LadderRow[] } | null;
  turnover: { date: string; stocks: { code: string; name: string; rank: number }[] } | null;
  bigcaps: { date: string; total: number; stocks: { code: string; name: string }[] } | null;
  notes: string[];
}

type Fetch = (ctx: ServiceContext, req: Parameters<typeof fetchEndpoint>[1]) => Promise<Pick<FetchResult, "envelope">>;
const resultOf = (env: unknown): Record<string, unknown> | null => {
  const r = (env as { extra?: { result?: unknown } } | null)?.extra?.result;
  return r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : null;
};
const failed = (env: unknown) => !env || typeof env !== "object" || (env as { status?: unknown }).status === "failed";

/**
 * 持仓的股数和总成本(流水按移动加权平均回放 + 还没迁成流水的旧持有记录;多个账户同一只合在一起),
 * 只用来算浮动盈亏的百分比 —— 股数和成本本身不进页面。口径与「自选与持仓」页一致。
 */
export function holdingCosts(records: Readonly<Record<string, readonly LedgerRecord[]>>, issues: Parameters<typeof heldFromLedger>[1] = {}): Map<string, { shares: number; cost_total: number }> {
  const out = new Map<string, { shares: number; cost_total: number }>();
  const add = (s: string, shares: number, cost: number) => {
    const a = out.get(s) ?? { shares: 0, cost_total: 0 };
    out.set(s, { shares: a.shares + shares, cost_total: a.cost_total + cost });
  };
  const trades = (records.trade ?? []).map(tradeOf);
  const bad = new Set((issues.trade ?? []).map((i) => i.id));
  for (const h of replayTrades(trades.filter((t) => !bad.has(t.id)), "average").holdings) add(h.symbol, h.shares, h.cost_total);
  const migrated = new Set(trades.map((t) => t.migrated_from).filter(Boolean));
  for (const r of records.position ?? []) {
    const sh = num(r.shares), c = num(r.cost);
    if (!str(r.symbol) || migrated.has(r.id) || sh === null || sh <= 0 || c === null) continue;
    add(str(r.symbol), sh, sh * c);
  }
  return out;
}

/** 浮动盈亏 %:总成本 ≤ 0(分红送转吃够了)算不出比例,不给 */
export function pnlPct(price: number | null, c: { shares: number; cost_total: number } | undefined): number | null {
  if (price === null || !c || !(c.cost_total > 0) || !(c.shares > 0)) return null;
  return roundTo(((price * c.shares - c.cost_total) / c.cost_total) * 100, 2);
}

/** 台账里的自选和持仓(只要 A 股;B 股不支持) */
export function myStocks(records: Readonly<Record<string, readonly LedgerRecord[]>>, issues: Parameters<typeof heldFromLedger>[1] = {}) {
  const pick = (xs: { symbol: string; name: string }[]) => [...new Map(xs.filter((x) => A_SHARE.test(x.symbol) && !B_SHARE.test(x.symbol)).map((x) => [x.symbol, { code: x.symbol, name: x.name }])).values()];
  const watch = (records.watch ?? []).map((r) => ({ symbol: str(r.symbol), name: str(r.name) }));
  return { holdings: pick(heldFromLedger(records, issues)), watch: pick(watch), costs: holdingCosts(records, issues) };
}

const LEDGER_UNREADABLE = "持仓和自选没读出来(台账有问题,去「我的股票」看看)";
/** 头一轮没等到的名单写的提示,到了就撤掉 */
export const TURNOVER_PENDING = "昨日成交额前十正在取", BIGCAPS_PENDING = "大票名单正在取";
/**
 * 头一轮梯队到了以后,另两份名单最多再等这么久,报价先出来:「昨日成交额前十」要先下通达信的盘后包,
 * 大票名单要翻全市场,2026-12-25 实测快的几秒、慢的近一分钟。
 */
const LIST_GRACE_MS = 500;
/** 头一轮没等到的一份:撤哪句提示、到了往名单里补什么 */
interface LateList { note: string; got: Promise<Partial<Pick<Lists, "turnover" | "bigcaps">>> }
/** `publicOnly`:后台那一份(feeder)只列公开名单。`opening`:头一轮(和补取昨日梯队的那几轮),有人在干等;没等到的由 `late` 带出来,到了再补进名单 */
async function loadLists(ctx: ServiceContext, cal: CalendarFacts | null, fetch: Fetch, signal: AbortSignal, publicOnly = false, opening = false): Promise<Lists & { late: LateList[] }> {
  const notes: string[] = [];
  let holdings: Lists["holdings"] = [], watch: Lists["watch"] = [], costs: Lists["costs"] = new Map();
  if (!publicOnly) {
    try {
      const snap = await ledgerSnapshot(ctx, MY_STOCK_KINDS);
      ({ holdings, watch, costs } = myStocks(snap.records, snap.issues));
    } catch {
      notes.push(LEDGER_UNREADABLE);
    }
  }
  const quoteDay = cal?.last_trading_day ?? null;
  const grab = async (label: string, req: Parameters<Fetch>[1], stop = signal) => {
    try {
      const r = await fetch(ctx, { ...req, signal: stop });
      if (failed(r.envelope)) { notes.push(`${label}没取到${failedNote(r.envelope) ? `(${failedNote(r.envelope)})` : ""}`); return null; }
      return resultOf(r.envelope);
    } catch (e) {
      if (stop.aborted) throw e;
      notes.push(`${label}没取到`);
      return null;
    }
  };
  if (!quoteDay) notes.push("交易日历没取到,昨日梯队和昨日成交额前十先不列");
  // 头一轮不等取完的那两份:和带动这一轮的页面请求脱开,那边先回去了照样取
  const apart = opening ? new AbortController().signal : signal;
  const topOf = async (date: string): Promise<Lists["turnover"]> => {
    const turn = await grab("昨日成交额前十", { endpoint: "cn_shortline_turnover_top", args: { date, top: 10 } }, apart);
    return turn && Array.isArray(turn.stocks)
      ? { date: str(turn.date), stocks: turn.stocks.flatMap((x) => { const s = x as Record<string, unknown>; const code = str(s.code); return A_SHARE.test(code) ? [{ code, name: str(s.name), rank: num(s.rank) ?? 0 }] : []; }) }
      : null;
  };
  const bigOf = async (): Promise<Lists["bigcaps"]> => {
    const big = await grab("500 亿以上大票名单", { endpoint: "cn_shortline_bigcaps", args: { min_cap_yi: 500 } }, apart);
    return big && Array.isArray(big.stocks)
      ? { date: str(big.date), total: num(big.count) ?? big.stocks.length, stocks: big.stocks.flatMap((x) => { const s = x as Record<string, unknown>; const code = str(s.code); return A_SHARE.test(code) ? [{ code, name: str(s.name) }] : []; }) }
      : null;
  };
  // 三份名单一起取:今天是交易日时「昨日」就是上一交易日,不用等梯队回来才知道是哪天
  const prevDay = cal?.is_today_trading_day ? cal.previous_trading_day : null;
  const early = prevDay ? topOf(prevDay) : null, bigGot = bigOf();
  for (const p of [early, bigGot]) p?.catch(() => {});
  const lad = quoteDay ? await grab("昨日梯队", { endpoint: "cn_shortline_ladder", args: { date: quoteDay } }) : null;
  let ladder: Lists["ladder"] = null;
  if (lad && Array.isArray(lad.stocks) && str(lad.quote_date) === quoteDay) {
    const stocks = lad.stocks.flatMap((x): LadderRow[] => {
      const s = x as Record<string, unknown>;
      const code = str(s.code), boards = num(s.boards);
      return A_SHARE.test(code) && boards !== null ? [{ code, name: str(s.name), boards, label: str(s.label) || `${boards}板`, sector: str(s.sector) }] : [];
    });
    ladder = { sample_date: str(lad.sample_date), quote_date: quoteDay!, highest: num(lad.highest) ?? Math.max(0, ...stocks.map((s) => s.boards)), stocks };
  } else if (lad) notes.push(`昨日梯队盯的场次(${str(lad.quote_date) || "未知"})和交易日历(${quoteDay})对不上,先不列`);
  const sampleDay = ladder?.sample_date ?? prevDay;
  const topGot = sampleDay === prevDay ? early : sampleDay ? topOf(sampleDay) : null;
  topGot?.catch(() => {});
  const grace = opening ? new Promise<undefined>((r) => { setTimeout(() => r(undefined), LIST_GRACE_MS).unref(); }) : null;
  const [top, big] = await Promise.all([topGot, bigGot].map((p) => (p && grace ? Promise.race([p, grace]) : p))) as [Lists["turnover"] | undefined, Lists["bigcaps"] | undefined];
  const late: LateList[] = [];
  if (top === undefined) late.push({ note: TURNOVER_PENDING, got: topGot!.then((turnover) => ({ turnover })) });
  if (big === undefined) late.push({ note: BIGCAPS_PENDING, got: bigGot.then((bigcaps) => ({ bigcaps })) });
  notes.push(...late.map((x) => x.note));
  return { at: 0, quote_day: quoteDay, sample_day: sampleDay, holdings, watch, costs, ladder, turnover: top ?? null, bigcaps: big ?? null, notes, late };
}

/** 每只票为什么在名单里(异动流里显示「持仓 · 昨日3板」) */
export function sourcesOf(l: Pick<Lists, "holdings" | "watch" | "ladder" | "turnover" | "bigcaps">): Map<string, string[]> {
  const m = new Map<string, string[]>();
  const add = (code: string, tag: string) => { const xs = m.get(code) ?? []; if (!xs.includes(tag)) xs.push(tag); m.set(code, xs); };
  for (const h of l.holdings) add(h.code, "持仓");
  for (const w of l.watch) add(w.code, "自选");
  for (const s of l.ladder?.stocks ?? []) add(s.code, `昨日${s.boards}板`);
  for (const t of l.turnover?.stocks ?? []) add(t.code, "昨日成交额前十");
  for (const b of l.bigcaps?.stocks ?? []) add(b.code, "大票");
  return m;
}

/**
 * 名单标签一律用中文（`持仓`、`自选`、`昨日 N 板`…）。文件里若混进了名单的英文键（旧版本、外部工具写的），读回来时换成中文：
 * 页面直接显示这些标签，给 AI 的上下文也按「持仓」这个标签去掉持仓——英文键漏过去就等于把持仓交出去了。
 */
const SOURCE_LABELS: Record<string, string> = { holdings: "持仓", holding: "持仓", positions: "持仓", watchlist: "自选", watch: "自选", ladder: "昨日梯队", turnover: "昨日成交额前十", bigcap: "大票", bigcaps: "大票" };
export function sourceLabels(sources: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const s of sources) {
    if (typeof s !== "string" || !s.trim()) continue;
    const label = SOURCE_LABELS[s.trim().toLowerCase()] ?? s.trim();
    if (!out.includes(label)) out.push(label);
  }
  return out;
}

// ---------------------------------------------------------------- 存取异动

/** 一天一段;sources 里有「持仓」「自选」标签(持仓派生),换存储时加密存放 */
export const ALERTS_STREAM = "watch-alerts";
declareStreamKind(ALERTS_STREAM, { dir: "shortline/alerts", sealed: true });
/** 默认存储下某天异动所在的文件 */
export const alertsFile = (dataRoot: string, day: string) => path.join(dataRoot, ALERTS_DIR_REL, `${day}.jsonl`);
const KINDS: AlertKind[] = ["急拉", "急跌", "封板", "开板"];

/** 当天的异动(新的在前)。坏行跳过;没读到按没有算 */
export async function loadAlerts(dataRoot: string, day: string, until?: string): Promise<Alert[]> { return (await readAlerts(dataRoot, day, until)) ?? []; }
/** 同上;这一次没读到(存储一时连不上)回 null,和「今天还没有」分开 */
async function readAlerts(dataRoot: string, day: string, until = "23:59:59"): Promise<Alert[] | null> {
  let rows: { body: string }[];
  try { rows = await userStore(dataRoot).streams.read(ALERTS_STREAM, day); } catch { return null; }
  const out: Alert[] = [];
  for (const { body: line } of rows) {
    try {
      const a = JSON.parse(line) as Alert;
      if (typeof a.ts === "string" && a.ts <= until && A_SHARE.test(a.code) && KINDS.includes(a.kind) && typeof a.msg === "string" && Array.isArray(a.sources)) out.push({ ...a, sources: sourceLabels(a.sources) });
    } catch { /* 坏行跳过 */ }
  }
  return out.reverse().sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, ALERTS_KEEP);
}

async function appendAlerts(dataRoot: string, day: string, alerts: Alert[]): Promise<string | null> {
  if (!alerts.length) return null;
  try {
    await userStore(dataRoot).streams.append(ALERTS_STREAM, day, alerts.map((a) => JSON.stringify(a)));
    return null;
  } catch {
    return "异动没存上(检查数据目录的权限或磁盘空间),页面上照常显示";
  }
}

// ---------------------------------------------------------------- 轮询

export interface WatchRow { code: string; name: string; price: number | null; pct: number | null; amount_yuan: number | null; quote_time: string | null; today: boolean }
export interface WatchView {
  personal_unavailable?: boolean;
  updating?: boolean;
  snapshot_at?: string;
  date: string; clock: string; phase: Phase; phase_label: string;
  /** 交易日历说今天开不开市(没取到 = null) */
  trading_day: boolean | null;
  /** 后台那一份今天还一轮都没写出来:名单、家数空着是正在取,不是没取到 */
  preparing?: true;
  detecting: boolean; poll_ms: number;
  quote_day: string | null;
  /** 持仓只给现价、涨跌和浮动盈亏 %,不给股数和成本 */
  holdings: (WatchRow & { pnl_pct: number | null })[]; watchlist: WatchRow[];
  ladder: { sample_date: string; quote_date: string; highest: number; rows: (WatchRow & { boards: number; label: string; sector: string; at_limit: boolean | null; limit: "up" | "down" | null })[] } | null;
  turnover: { date: string; rows: (WatchRow & { rank: number })[] } | null;
  bigcap: { total: number; date: string; refreshed_at: string | null; top: WatchRow[]; bottom: WatchRow[] } | null;
  /**
   * 此刻的盘中情绪(东财涨停 / 炸板 / 跌停池,cn_shortline_live),轮询里另起一路取、不等它。
   * 时点快照只在 09:35 / 10:00 / 11:30 / 14:00 / 15:00 之后 8 分钟内存,中途才启动的话当天一张都没有,指标带靠它。
   */
  live_now?: { counts: LiveCounts | null; names?: LiveNameSet; at: string | null; reason?: string; waiting?: true } | null;
  alerts: Alert[];
  notes: string[];
  rules: { surge_pct: number; window_min: number; cooldown_min: number };
  source: string;
}

interface State {
  ledgerIdentity?: string;
  day: string; alerts: Alert[];
  /** 今天一共交给这个人多少条(和游标文档里的对不上 = 别处替他追加过,重读记录流) */
  handed?: number;
  /** 上一轮重读到的比交出去的少,这一轮再读一次 */
  reread?: boolean;
  /** 只读后台那一份时:上次筛到共用事件的第几条、什么时候筛的(没有新事件不去动他的文档) */
  cursor?: number; takenAt?: number;
  /** 哪一天的哪一段(午休、收盘后)已经补过没在看的异动 */
  caughtUp?: string;
  quotes: Map<string, WQuote>;
  focusAt: number; bigAt: number; bigRefreshed: string | null;
  cal: { facts: CalendarFacts | null; at: number; ok: boolean; day: string };
  lists: Lists | null;
  /** 昨日梯队连着几次没取到 */
  ladderMissed?: number;
  /** 此刻盘中情绪:最近一次取到的读数、上次发起的时刻、在不在取 */
  liveNow: { counts: LiveCounts | null; names?: LiveNameSet; at: number; reason?: string } | null; liveAt: number; liveBusy: boolean;
  /** 手上的是隔了一阵没人看留下的旧数,重新去取的这一次还没回来(和「一直取、一直没取到」分开) */
  liveWaiting?: boolean;
  inflight: Promise<WatchView> | null;
  last: WatchView | null; lastAt: number;
  /** 后台那一份(feeder)才有:公开名单的标签、没有报价的代码上次试取的时刻、持仓自选的原始行情字段 */
  tags?: Map<string, string[]>; triedAt?: Map<string, number>; rows?: Map<string, LiveRow>;
}
const states = new Map<string, State>();
/** 昨日梯队没取到、马上还要再取 */
const ladderAgain = (st: State): boolean => (st.ladderMissed ?? 0) > 0 && st.ladderMissed! <= LADDER_RETRIES;
/** 后台那一份(feeder)和页面用的分开记:后台进程里两份可能同时在(持续监测开着时) */
const stateKey = (ctx: ServiceContext, feeder: boolean): string => (feeder ? `${ctx.dataRoot}\u0000feeder` : ctx.dataRoot);

/** `loaded`:调用方事先读好的当天异动,只在要新建状态时用 */
function stateFor(key: string, day: string, loaded: Alert[]): State {
  let st = states.get(key);
  if (!st || st.day !== day) {
    st = {
      day, alerts: loaded, quotes: new Map(), focusAt: 0, bigAt: 0, bigRefreshed: null,
      cal: st?.cal ?? { facts: null, at: 0, ok: false, day: "" }, lists: null, liveNow: null, liveAt: 0, liveBusy: false, inflight: null, last: null, lastAt: 0,
    };
    states.set(key, st);
  }
  return st;
}

/** 测试用:清掉进程里的盯盘状态 */
export function resetWatchState(): void { states.clear(); resetMarketState(); }

/** 后台那一份(feeder)发布出去的不带持仓自选 */
const NO_PERSONAL = { identity: "public", holdings: [] as { code: string; name: string }[], watch: [] as { code: string; name: string }[], costs: new Map<string, { shares: number; cost_total: number }>(), failed: false };
async function currentPersonal(ctx: ServiceContext, publicOnly = false) {
  if (publicOnly) return NO_PERSONAL;
  try {
    const snap = await ledgerSnapshot(ctx, MY_STOCK_KINDS);
    const identity = crypto.createHash("sha256").update(JSON.stringify(
      (["watch", "position", "trade"] as const).map((kind) => [snap.records[kind] ?? [], snap.issues[kind] ?? []]),
    )).digest("hex");
    return { identity, ...myStocks(snap.records, snap.issues), failed: false };
  } catch {
    return { identity: "unreadable", holdings: [], watch: [], costs: new Map<string, { shares: number; cost_total: number }>(), failed: true };
  }
}

function currentAlerts(alerts: Alert[], personal: Awaited<ReturnType<typeof currentPersonal>>): Alert[] {
  const held = new Set(personal.holdings.map((x) => x.code));
  const watched = new Set(personal.watch.map((x) => x.code));
  return alerts.flatMap((alert) => {
    const sources = alert.sources.filter((source) => source !== "持仓" && source !== "自选" || (source === "持仓" ? held.has(alert.code) : watched.has(alert.code)));
    return sources.length ? [{ ...alert, sources }] : [];
  });
}

async function calendar(ctx: ServiceContext, st: State, day: string, nowMs: number, fetch: Fetch, signal: AbortSignal): Promise<CalendarFacts | null> {
  const fresh = st.cal.day === day && nowMs - st.cal.at < (st.cal.ok ? 30 * 60_000 : 60_000);
  if (fresh) return st.cal.facts;
  const facts = await fetchTodayCalendar(ctx, day, fetch, signal);
  st.cal = { facts, at: nowMs, ok: facts !== null, day };
  return facts;
}

/** 页面逐只行情读的那几项(desktop 的 lib/api.ts quoteMap);后台那一份把持仓自选的这几项原样留着 */
export const LIVE_QUOTE_FIELDS = ["security_name", "price", "last_close", "change_pct", "pe_ttm", "pb", "market_cap", "turnover_rate",
  "limit_up_price", "limit_down_price", "float_market_cap", "turnover_amount", "quote_time"] as const;
/** 一只票的原始行情字段:`key` 是带市场前缀的代码,`at` 是源取数时刻,`f` 是字段 → 值 */
export interface LiveRow { key: string; at: string | null; period: string | null; f: Record<string, unknown> }
export function liveRowsOf(envs: readonly unknown[], keep: ReadonlySet<string>): Map<string, LiveRow> {
  const out = new Map<string, LiveRow>();
  if (!keep.size) return out;
  for (const env of envs) {
    for (const r of rowsOf(env)) {
      const m = /^(?:sh|sz|bj)?(\d{6})$/i.exec(r.key);
      const key = m ? symbolOf(m[1]!) : null;      // 只留沪深京个股(页面按带前缀的代码来要)
      if (!m || !key || !keep.has(m[1]!)) continue;
      const f: Record<string, unknown> = {};
      for (const k of LIVE_QUOTE_FIELDS) if (r.f[k] && r.f[k]!.value !== undefined) f[k] = r.f[k]!.value;
      const price = r.f.price as { fetched_at?: unknown; period?: unknown } | undefined;
      out.set(m[1]!, { key, at: typeof price?.fetched_at === "string" ? price.fetched_at : null, period: typeof price?.period === "string" ? price.period : null, f });
    }
  }
  return out;
}

/** 分批取报价;`keepRows` 里的代码另把原始行情字段带出来 */
export async function fetchQuotes(ctx: ServiceContext, codes: string[], fresh: boolean, fetch: Fetch, signal: AbortSignal, keepRows: ReadonlySet<string> = new Set()): Promise<{ quotes: Map<string, WQuote>; rows: Map<string, LiveRow>; failedBatches: number; batches: number }> {
  const batches: string[][] = [];
  for (let i = 0; i < codes.length; i += QUOTE_BATCH) batches.push(codes.slice(i, i + QUOTE_BATCH));
  const envs = await pool(batches, 3, async (b) => {
    try {
      // 现取的这一批只给本轮用:键跟着名单变,存成快照没有第二个读者,
      // 一批却有四百多 KB —— 盘中每分钟写几十份、解析好的整份还留在进程内存里(网站版 2026-12-21 接口进程堆顶满的主要来源)
      // 带上市场前缀再问:裸码里 000016、000688、000905 这几只和沪市指数同号,取数层会按指数取(上证 50、科创 50……),拿回来的不是这只票
      const r = await fetch(ctx, { endpoint: "tx_quotes_batch", args: { codes: b.map((c) => symbolOf(c) ?? c) }, ...(fresh ? { consistency: { mode: "fresh" as const }, transient: true } : {}), signal });
      return failed(r.envelope) ? undefined : r.envelope;
    } catch (e) {
      if (signal.aborted) throw e;
      return undefined;
    }
  });
  const ok = envs.filter(Boolean);
  return { quotes: wquotesOf(ok), rows: liveRowsOf(ok, keepRows), failedBatches: envs.filter((e) => !e).length, batches: batches.length };
}

/** 此刻盘中情绪多久取一次:连续竞价和午休 20 秒(数据源自己缓存 15 秒),收盘后 2 分钟 */
export const LIVE_NOW_EVERY_MS = 20_000;
const LIVE_NOW_CLOSED_MS = 120_000;
/** 收盘后这一路取数的时限:收盘后、17:00 定稿前各池取三次合并(东财请求跨进程排队),一次约 20 秒,15 秒会次次超时 */
const LIVE_NOW_CLOSED_TIMEOUT_MS = 45_000;
/** 休市日取上一个交易日收盘的:平时读存档不到一秒;旧版存下的名单第一次用到要逐行核对着重取,几张加起来近一分钟,半路断了又得重来 */
const LIVE_NOW_PAST_TIMEOUT_MS = 120_000;
/** 东财三池只在这几个时段有当天的数:竞价和尾盘集合竞价没有,开盘前和休市日不取 */
const LIVE_NOW_PHASES: ReadonlySet<Phase> = new Set(["morning", "lunch", "afternoon", "closing_auction", "closed"]);

const liveEvery = (phase: Phase) => (phase === "closed" ? LIVE_NOW_CLOSED_MS : LIVE_NOW_EVERY_MS);
/** 刚起来、手里还没有读数:先接上重启前发布的那份。不接的话,头一次没取到就拿空的把上一份盖掉 */
function resumeLive(ctx: ServiceContext, st: State, day: string, nowMs: number): void {
  if (st.liveNow) return;
  const pub = readPublicWatch(ctx.dataRoot, day, nowMs)?.view.live_now;
  const at = pub?.counts && pub.at ? Date.parse(pub.at) : NaN;
  if (at > 0) st.liveNow = { counts: pub!.counts, ...(pub!.names ? { names: pub!.names } : {}), at };
}
const liveView = (st: State): WatchView["live_now"] => (st.liveNow
  ? { counts: st.liveNow.counts, ...(st.liveNow.names ? { names: st.liveNow.names } : {}), at: st.liveNow.counts ? new Date(st.liveNow.at).toISOString() : null, ...(st.liveNow.reason ? { reason: st.liveNow.reason } : {}), ...(st.liveWaiting ? { waiting: true as const } : {}) }
  : null);

/**
 * 另起一路取此刻盘中情绪,不阻塞这一轮轮询(取到的下一轮带出去)。
 * 尾盘集合竞价里数据源不给数:已有读数就留着,不拿失败盖掉。
 * 休市日给上一个交易日收盘的(`lastDay`):下面的面板都停在那一天收盘,顶上这一排不能空着。名单早已定稿,取到一次就不再取。
 * 交易日晚上也一样:名单定稿(17:02)以后取全过一次就不再取(原来两分钟一次取到半夜)。
 */
function refreshLiveNow(ctx: ServiceContext, st: State, day: string, phase: Phase, tradingDay: boolean | null, lastDay: string | null, nowMs: number, fetch: Fetch): void {
  const past = tradingDay === false ? lastDay : null;
  if (!past && (tradingDay === false || !LIVE_NOW_PHASES.has(phase))) return;
  resumeLive(ctx, st, day, nowMs);
  if ((past || phase === "closing_auction") && st.liveNow?.counts) return;
  if (phase === "closed" && st.liveNow?.counts && st.liveNow.at >= finalFrom(ctx.dataRoot, "ladder", day) && Object.values(st.liveNow.counts).every((n) => n !== null)) return;
  // 一次都还没取到的不等满收盘后那两分钟:上一次取到的几张池子已经存下了,接着取剩下的
  if (st.liveBusy || nowMs - st.liveAt < (st.liveNow?.counts ? liveEvery(phase) : LIVE_NOW_EVERY_MS)) return;
  st.liveWaiting = !!st.liveNow?.counts && nowMs - st.liveAt > 2 * liveEvery(phase);
  st.liveBusy = true; st.liveAt = nowMs;
  const from = Date.now(), at = () => past ? Date.parse(`${past}T15:00:00+08:00`) : nowMs + Date.now() - from;
  void fetch(ctx, { endpoint: "cn_shortline_live", ...(past ? { args: { date: past } } : {}), timeout_ms: past ? LIVE_NOW_PAST_TIMEOUT_MS : phase === "closed" ? LIVE_NOW_CLOSED_TIMEOUT_MS : 15_000, signal: new AbortController().signal })
    .then((r) => liveOf(r.envelope, past ?? day))
    .catch((e: unknown): ReturnType<typeof liveOf> => ({ live: null, reason: `盘中情绪没取到(${e instanceof Error ? e.message.slice(0, 60) : ""})` }))
    .then(({ live, names, reason }) => {
      if (st.day !== day) return;
      if (live) st.liveNow = { counts: live, ...(names ? { names } : {}), at: at() };
      else if (!st.liveNow?.counts) st.liveNow = { counts: null, at: at(), ...(reason ? { reason } : {}) };
    })
    .finally(() => { st.liveBusy = false; st.liveWaiting = false; });
}

export interface PollDeps {
  fetch?: Fetch; clock?: () => Date;
  /** 监测循环调用:每轮结果写进 watch-live.json,给另一个进程里的页面请求直接用(见 monitor_state.ts) */
  publish?: boolean;
  /** 不在本进程判异动:异动由别的进程判、写进当天归档,这里每轮从归档读 */
  skipDetect?: boolean;
  /** 共用数据根(测试用;不给按 watchSharedRoot 取) */
  sharedRoot?: string;
  /**
   * 后台进程常驻的那一份:取公开名单和台账里持仓自选的报价、判异动,不往使用者的记录里追加;
   * 逐只报价和公开名单的标签随结果一起发布(要同时给 publish)。
   */
  feeder?: boolean;
  /** 只读后台那一份发布的(servedPoll);不给时按后台进程在不在定,测试里强制 */
  served?: boolean;
}

interface PublishedWatch {
  at: number; day: string; identity: string; view: WatchView;
  /** 后台那一份(feeder)才有:手里的逐只报价(只有代码和行情)、公开名单的标签(代码 → 昨日 N 板 / 昨日成交额前十 / 大票)、持仓自选的原始行情字段 */
  quotes?: Record<string, WQuote>; tags?: Record<string, string[]>; rows?: Record<string, LiveRow>;
}
/** 刚加进自选、手里还没有报价的代码:取过一次没取到的,隔这么久再试 */
const WANTED_RETRY_MS = 60_000;

/** 监测循环在另一个进程里时,它最近一轮的结果;过期、换日或台账变了(持仓 / 自选名单不同)就不用 */
function publishedView(dataRoot: string, day: string, identity: string, nowMs: number): WatchView | null {
  let raw: PublishedWatch;
  try { raw = JSON.parse(fs.readFileSync(liveWatchFile(dataRoot), "utf8")) as PublishedWatch; } catch { return null; }
  if (!raw || typeof raw !== "object" || raw.day !== day || raw.identity !== identity || !raw.view || typeof raw.at !== "number") return null;
  const age = nowMs - raw.at;
  const pollMs = typeof raw.view.poll_ms === "number" ? raw.view.poll_ms : POLL_MS;
  return age >= 0 && age <= pollMs * 2 + 5_000 ? raw.view : null;
}

/** 收这一轮的异动:名单里的追加进记录流、摆进内存里的列表;别的进程追加过、或者补了一段没在看的,就整个重读 */
async function takeAlerts(ctx: ServiceContext, st: State, day: string, events: FeedResult["events"], tags: ReadonlyMap<string, readonly string[]>, nowMs: number, shared: string, notes: string[]): Promise<void> {
  const got = await deliverToUser(ctx.dataRoot, day, events, tags, nowMs, shared);
  const foreign = got.total - got.alerts.length !== (st.handed ?? st.alerts.length);
  if (got.alerts.length) {
    const err = await appendAlerts(ctx.dataRoot, day, got.alerts);
    if (err) notes.push(err);
  }
  const all = foreign || got.alerts.some((a) => a.before) ? await readAlerts(ctx.dataRoot, day) : undefined;
  if (all) st.alerts = all.slice(0, ALERTS_KEEP);
  else if (got.alerts.length) st.alerts = [...got.alerts.reverse(), ...st.alerts].slice(0, ALERTS_KEEP);
  // 没读到:手上的先留着,下一轮再读。读到的比交出去的少(另一个进程刚推进游标、还没写进记录流):也再读一次,只多这一次
  const behind = !!all && all.length < Math.min(got.total, ALERTS_KEEP) && !st.reread;
  st.handed = all === null || behind ? -1 : got.total;
  st.reread = behind;
}

async function pollOnce(ctx: ServiceContext, st: State, signal: AbortSignal, deps: PollDeps): Promise<WatchView> {
  const fetch: Fetch = deps.fetch ?? fetchEndpoint;
  const clock = deps.clock ?? (() => new Date());
  const now = clock();
  const nowMs = now.getTime();
  const { day, hms } = clockOf(now);
  const phase = phaseOf(now);
  const cal = await calendar(ctx, st, day, nowMs, fetch, signal);
  const tradingDay = cal ? cal.is_today_trading_day : phase === "weekend" ? false : null;
  const live = continuous(phase) && tradingDay !== false;
  const moving = quotesMoving(tradingDay !== false, phase, hms.slice(0, 5));
  // 头一轮先取三份名单(有了才出得了报价),取完再去取此刻情绪:都排东财那一条限速队,一起去的话名单要多等十来次请求
  const opening = !st.lists, from = Date.now(), lastDay = cal?.last_trading_day ?? null;
  if (!opening) refreshLiveNow(ctx, st, day, phase, tradingDay, lastDay, nowMs, fetch);
  const shared = watchSharedRoot(ctx, deps.sharedRoot);

  if (!st.lists || nowMs - st.lists.at >= listsEvery(st.ladderMissed) || st.lists.quote_day !== lastDay) {
    const { late, ...got } = await loadLists(ctx, cal, fetch, signal, deps.feeder === true, opening || ladderAgain(st));
    const mine: Lists = st.lists = { ...got, at: nowMs };
    st.ladderMissed = lastDay && !got.ladder ? (st.ladderMissed ?? 0) + 1 : 0;
    // 没等到的到了就补进名单,下一轮连着报价一起出
    for (const x of late) void x.got.catch(() => ({})).then((add) => {
      Object.assign(mine, add);
      mine.notes.splice(mine.notes.indexOf(x.note), 1);   // 就地去掉:没取到的原因也写在这一份里
      st.focusAt = 0; st.bigAt = 0;
    });
  }
  if (opening) refreshLiveNow(ctx, st, day, phase, tradingDay, lastDay, nowMs + Date.now() - from, fetch);
  const lists = st.lists;
  const tags = sourcesOf(lists);
  const bigSet = new Set((lists.bigcaps?.stocks ?? []).map((s) => s.code));
  // 后台那一份:台账里持仓自选的代码(只拿代码)跟着重点名单每轮取
  const wanted = new Set<string>();
  if (deps.feeder) {
    const mine = await currentPersonal(ctx);
    for (const x of [...mine.holdings, ...mine.watch]) wanted.add(x.code);
    st.tags = tags;
    // 既不在公开名单、也不在持仓自选里了的,报价不留着(发布出去的那份跟着变小)
    for (const c of st.quotes.keys()) if (!tags.has(c) && !wanted.has(c)) st.quotes.delete(c);
    st.rows ??= new Map();
    for (const c of st.rows.keys()) if (!wanted.has(c)) st.rows.delete(c);
  }
  // 大票只在名单里挂「大票」一个标签的 30 秒取一次;同时是持仓 / 自选 / 梯队的,跟着重点名单每次取
  const focus = [...new Set([...[...tags.keys()].filter((c) => !bigSet.has(c) || tags.get(c)!.length > 1), ...wanted])];
  const focusSet = new Set(focus);
  const big = [...bigSet].filter((c) => !focusSet.has(c));
  const notes = [...lists.notes];

  // 行情在变的时段现取:连续竞价每轮都取,竞价和刚收盘每 15 秒取一次;其余时段不怎么变,允许用 5 分钟内的缓存、拉长间隔
  const focusDue = nowMs - st.focusAt >= (live ? POLL_MS - 500 : moving ? FEED_IDLE_MS - 500 : 60_000);
  const bigDue = nowMs - st.bigAt >= (moving ? BIGCAP_EVERY_MS : 5 * 60_000);
  // 后台那一份:刚加进自选、手里还没有报价的代码不等重点名单的下一拍(休市时段一分钟才取一轮)
  const tried = st.triedAt ??= new Map<string, number>();
  const fresh = deps.feeder && !focusDue ? [...wanted].filter((c) => !st.quotes.has(c) && nowMs - (tried.get(c) ?? -Infinity) >= WANTED_RETRY_MS) : [];
  for (const c of fresh) tried.set(c, nowMs);
  if (tried.size > 5_000) tried.clear();
  const want = [...(focusDue ? focus : fresh), ...(bigDue ? big : [])];
  if (want.length) {
    const r = await fetchQuotes(ctx, want, moving, fetch, signal, wanted);
    // 这一轮问了却没返回的,旧价不留着当现价
    for (const c of want) { st.quotes.delete(c); st.rows?.delete(c); }
    for (const [c, q] of r.quotes) st.quotes.set(c, q);
    for (const [c, row] of r.rows) st.rows?.set(c, row);
    if (focusDue) st.focusAt = nowMs;
    if (bigDue) { st.bigAt = nowMs; st.bigRefreshed = now.toISOString(); }
    if (r.failedBatches) notes.push(`行情这一轮分 ${r.batches} 批取,${r.failedBatches} 批没取到,稍后自动重试`);

    // 交给共用判定的报价:今天连续竞价里的才算
    const sessionQuotes = (): [string, MarketQuoteIn][] => {
      const input: [string, MarketQuoteIn][] = [];
      for (const c of want) {
        const q = r.quotes.get(c);
        if (!q || q.price === null || !inSessionQuote(q, day, phase)) continue;
        input.push([c, { name: q.name || c, price: q.price, pct: q.pct, limit_up: q.limit_up }]);
      }
      return input;
    };
    if (live && deps.feeder) {
      // 只由这一份判(只看行情、同一只票一轮只判一次);使用者的异动由读它的那一方按他的名单从共用事件里筛(servedPoll)
      const fed = await feedMarket(shared, day, nowMs, hms, sessionQuotes());
      if (fed.error) notes.push(fed.error);
    } else if (live && deps.skipDetect) {
      st.alerts = (await loadAlerts(ctx.dataRoot, day)).slice(0, ALERTS_KEEP);
    } else if (live) {
      // 判定交给共用的一份(只看行情、同一只票一轮只判一次),再按自己的名单筛
      const fed = await feedMarket(shared, day, nowMs, hms, sessionQuotes());
      if (fed.error) notes.push(fed.error);
      try {
        await takeAlerts(ctx, st, day, fed.events, tags, nowMs, shared, notes);
      } catch {
        notes.push("这一轮异动没筛出来(数据目录暂时写不进),下一轮接着筛");
      }
    }
  }
  // 午休、收盘后才打开的:今天已经发生的照样补上(全市场扫描一直在记)。这几段没有新异动,一段补一次就够
  if (!live && !deps.feeder && !deps.skipDetect && tradingDay !== false && hms >= "11:30" && st.caughtUp !== `${day}|${phase}`) {
    try {
      await takeAlerts(ctx, st, day, (await readEventWindow(shared, day)).events, tags, nowMs, shared, notes);
      st.caughtUp = `${day}|${phase}`;
    } catch { /* 下一轮再补 */ }
  }
  // 竞价、午休、收盘后的报价不进连续竞价的比较基准:下一段重新攒。
  // 封板状态只在换日和午休以外的休市时段清:午休清掉的话,上午封板、13:00 一开盘就炸的票不报开板(审查 D #5)
  if (!live) idleMarket(shared, day, phase === "lunch" && tradingDay !== false);

  const row = (code: string, name = ""): WatchRow => {
    const q = st.quotes.get(code);
    return { code, name: q?.name || name || code, price: q?.price ?? null, pct: q?.pct ?? null, amount_yuan: q?.amount_yuan ?? null,
      quote_time: q?.quote_time || null, today: !!q && q.quote_time.startsWith(day.replaceAll("-", "")) };
  };
  // 封没封只在连续竞价和收盘后、行情时间是今天时说;竞价 / 午休里的价位碰到涨停价不算
  const limitKnown = (phase === "morning" || phase === "afternoon" || phase === "closed") && tradingDay !== false;
  const ladderYmd = (lists.ladder?.quote_date ?? "").replaceAll("-", "");
  const pools = st.liveNow && lists.ladder && st.liveNow.at >= Date.parse(`${lists.ladder.quote_date}T15:00:00+08:00`) ? st.liveNow.names : undefined;
  const ladder = lists.ladder ? {
    sample_date: lists.ladder.sample_date, quote_date: lists.ladder.quote_date, highest: lists.ladder.highest,
    rows: [...lists.ladder.stocks].sort((a, b) => b.boards - a.boards).map((s) => {
      const r = row(s.code, s.name);
      const q = st.quotes.get(s.code);
      const limit = limitByPools(priceAtLimit(q, ladderYmd), s.code, pools);
      const at = limitKnown && r.today && q?.price != null && q.limit_up != null && q.limit_up > 0 ? limit === "up" : null;
      return { ...r, boards: s.boards, label: s.label, sector: s.sector, at_limit: at, limit };
    }),
  } : null;
  const bigRows = (lists.bigcaps?.stocks ?? []).map((s) => row(s.code, s.name)).filter((r) => r.pct !== null);
  const byPct = [...bigRows].sort((a, b) => b.pct! - a.pct!);
  if (tradingDay === null && phase !== "weekend") notes.push("交易日历没取到:今天是否开市以行情时间为准");
  // 此刻情绪一次都还没到手的:在路上就隔几秒再来问,没取到的也不等满一分钟 —— 收盘后页面本来一分钟才来一次,数到了要空等着
  const liveDue = !st.liveNow?.counts && (tradingDay === false ? lastDay !== null : LIVE_NOW_PHASES.has(phase));
  const every = pollMsOf(phase, tradingDay);
  const soon = liveDue ? (st.liveBusy ? POLL_MS : FEED_IDLE_MS)
    : ladderAgain(st) || notes.includes(TURNOVER_PENDING) || notes.includes(BIGCAPS_PENDING) ? FEED_IDLE_MS : every;

  return {
    date: day, clock: hms, phase, phase_label: tradingDay === false && phase !== "weekend" ? "今天休市" : PHASE_LABELS[phase],
    trading_day: tradingDay, detecting: live, poll_ms: Math.min(every, soon), quote_day: lists.quote_day,
    holdings: lists.holdings.map((h) => { const r = row(h.code, h.name); return { ...r, pnl_pct: pnlPct(r.price, lists.costs.get(h.code)) }; }),
    watchlist: lists.watch.map((w) => row(w.code, w.name)),
    ladder,
    turnover: lists.turnover ? { date: lists.turnover.date, rows: lists.turnover.stocks.map((t) => ({ ...row(t.code, t.name), rank: t.rank })) } : null,
    bigcap: lists.bigcaps ? { total: lists.bigcaps.total, date: lists.bigcaps.date, refreshed_at: st.bigRefreshed, top: byPct.slice(0, 10), bottom: byPct.slice(-5).reverse() } : null,
    live_now: liveView(st),
    alerts: st.alerts,
    notes,
    rules: { surge_pct: SURGE_PCT, window_min: SURGE_WINDOW_MS / 60_000, cooldown_min: COOLDOWN_MS / 60_000 },
    source: WATCH_SOURCE,
  };
}

/**
 * 盯盘页每隔几秒调一次:`{ action: "poll" }`。同时开着几个窗口时,2.5 秒内的请求共用上一次结果,在途的请求不重复发。
 */
/**
 * 盯盘轮询：个股异动（alerts）之外，另带盯盘其余规则的事件流 events（风向标涨跌停、大盘监控、题材等级升降、新题材、持仓状态变化，见 watch_events.ts）。
 * events 每次现读（公共的在当天的事件文件里，持仓的在使用者自己的不外传文档里），不进后台进程写给页面的那份共享结果。
 */
export async function shortlineWatchAct(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: PollDeps = {}): Promise<WatchView & { events: WatchEvent[] }> {
  const view = await watchPoll(ctx, body, signal, deps);
  const events = await watchEvents(ctx.dataRoot, view.date);
  // 几个窗口共用同一次轮询结果时，事件没变就还给同一个对象
  const stamp = `${events.length}|${events[0]?.id ?? ""}`;
  const hit = withEvents.get(view);
  if (hit && hit.stamp === stamp) return hit.out;
  const out = { ...view, events };
  withEvents.set(view, { stamp, out });
  return out;
}
const withEvents = new WeakMap<WatchView, { stamp: string; out: WatchView & { events: WatchEvent[] } }>();
async function watchPoll(ctx: ServiceContext, body: Record<string, unknown>, _signal: AbortSignal, deps: PollDeps = {}): Promise<WatchView> {
  if (body.action !== "poll") throw new ServiceError("bad_request", "action 只能是 poll");
  const clock = deps.clock ?? (() => new Date());
  const now = clock();
  const day = clockOf(now).day;
  // A recent view is reusable only for the current local list. Replacing the state
  // also isolates any old in-flight completion from the new list's cache.
  const feeder = deps.feeder === true;
  const personal = await currentPersonal(ctx, feeder);
  const key = stateKey(ctx, feeder);
  // 要新建当天状态时先把记下的异动读好
  const cur = states.get(key);
  const loaded = feeder || (cur && cur.day === day) ? [] : await loadAlerts(ctx.dataRoot, day);
  // 读完台账和异动再取状态:从这里到发起取数之间不再有 await,同一进程的两次轮询不会交错
  let st = stateFor(key, day, loaded);
  if (st.ledgerIdentity !== undefined && st.ledgerIdentity !== personal.identity) {
    // Keep public lists and quotes but detach old in-flight work and mutable state.
    const lists = st.lists ? { ...st.lists, holdings: personal.holdings, watch: personal.watch, costs: personal.costs,
      notes: [...st.lists.notes.filter((n) => !n.startsWith("持仓和自选没读出来")), ...(personal.failed ? [LEDGER_UNREADABLE] : [])] } : null;
    st = { ...st, lists, quotes: new Map(st.quotes), alerts: [...st.alerts], focusAt: 0, inflight: null, last: null, lastAt: 0 };
    states.set(key, st);
  }
  st.ledgerIdentity = personal.identity;
  // 后台那一份在跑:只读它发布的,不取行情、不判异动(servedPoll);POLL_MS 内的重复轮询共用上一次结果
  if (!feeder && servesFromFeeder(ctx, deps)) {
    const age = now.getTime() - st.lastAt;
    if (st.last && age >= 0 && age < POLL_MS - 500) return st.last;
    if (st.inflight) return st.inflight;
    const mine = st;
    const p = servedPoll(ctx, mine, personal, day, now, deps)
      .then((v) => { mine.last = v; mine.lastAt = clock().getTime(); return v; })
      .finally(() => { mine.inflight = null; });
    mine.inflight = p;
    return p;
  }
  // 没有后台那一份、但别的进程开着持续监测:它每轮取数、判异动并写下结果 —— 页面请求直接用它,不重复取数、不重复判异动
  const elsewhere = !deps.publish && monitorLoopElsewhere(ctx.dataRoot);
  if (elsewhere) {
    const shared = publishedView(ctx.dataRoot, day, personal.identity, now.getTime());
    if (shared) return { ...shared, personal_unavailable: personal.failed, alerts: currentAlerts(shared.alerts, personal) };
    deps = { ...deps, skipDetect: true };
  }
  const age = now.getTime() - st.lastAt;
  const useful = st.last && (st.last.ladder || st.last.turnover || st.last.bigcap || st.last.holdings.length || st.last.watchlist.length);
  const snapshot = body.snapshot === true && useful && st.last && age >= 0 && age < LISTS_EVERY_MS
    ? { ...st.last, live_now: liveView(st), updating: true, snapshot_at: new Date(st.lastAt).toISOString() } : null;
  if (snapshot) { snapshot.alerts = currentAlerts(snapshot.alerts, personal); }
  if (st.inflight) return snapshot ?? st.inflight;
  if (st.last && age >= 0 && age < POLL_MS - 500) return st.last;
  // 在途请求和发起它的页面解耦:那个页面关了,别的窗口还在等同一份结果
  const p = pollOnce(ctx, st, new AbortController().signal, deps)
    .then(async (v) => {
      // A ledger edit while I/O was pending must not return the old private list.
      if ((await currentPersonal(ctx, feeder)).identity !== personal.identity || clockOf(clock()).day !== day)
        return watchPoll(ctx, { action: "poll" }, _signal, deps);
      const filtered = { ...v, personal_unavailable: personal.failed, alerts: currentAlerts(v.alerts, personal) };
      st.last = filtered; st.lastAt = clock().getTime();
      if (deps.publish) {
        // 后台那一份:逐只报价和公开名单的标签一起发布,读它的一方按它拼盯盘
        const extra = feeder ? { quotes: Object.fromEntries(st.quotes), tags: Object.fromEntries(st.tags ?? []), rows: Object.fromEntries(st.rows ?? []) } : {};
        try { writePrivateJson(liveWatchFile(ctx.dataRoot), { at: st.lastAt, day, identity: personal.identity, view: filtered, ...extra } satisfies PublishedWatch); }
        catch { /* 写不下只影响读它的进程:那边照旧显示上一份 */ }
      }
      return filtered;
    })
    .finally(() => { st.inflight = null; });
  st.inflight = p;
  if (snapshot) { void p.catch(() => {}); return snapshot; }
  return p;
}

// ---------------------------------------------------------------- 只读后台那一份(双进程形态的本机 API)

/**
 * 只读后台那一份:后台进程在跑(双进程形态的本机 API),或者就是它自己在推那一份(后台进程里的持续监测)。
 * 单进程形态没有那一份,照旧自己取。`deps.served` 给了就按它(测试)。
 */
export function servesFromFeeder(ctx: ServiceContext, deps: Pick<PollDeps, "served"> = {}): boolean {
  return deps.served ?? (backgroundInSeparateProcess() || warmIsLocal(ctx.dataRoot) || warmElsewhere(ctx.dataRoot));
}

/**
 * 全市场共用报价(后台每轮扫描后发布,约 30 秒一轮)里查几只票:后台那一份还没取到的代码(刚加的自选)先用它垫着。
 * 由 watch_warm.ts 接上(它才认识那份快照);没接上时没有这一层。
 */
export type ScanQuotes = (ctx: ServiceContext, codes: readonly string[], nowMs: number) => Promise<Map<string, WQuote>>;
let scanQuotes: ScanQuotes | null = null;
export function setScanQuotes(fn: ScanQuotes | null): void { scanQuotes = fn; }

/** 后台那一份超过这么久没更新(且超过它自己节拍的三倍)就在页面上写明读数的时刻 */
export const SERVED_BEHIND_MS = 20_000;
export const SERVED_PENDING = "盯盘读数后台还在准备,稍后自动出现";

/** 两笔报价取行情时间新的那笔(时间一样用后台那一份的) */
const newerQuote = (a: WQuote | undefined, b: WQuote | undefined): WQuote | undefined => (!a ? b : !b ? a : b.quote_time > a.quote_time ? b : a);

/**
 * 按后台那一份发布的结果拼出盯盘:公开名单(昨日梯队、成交额前十、大票、此刻盘中情绪)原样用;
 * 持仓自选按本机台账现列,行情从它发布的逐只报价里取(它每轮自己读台账,新加的下一轮就有);
 * 异动从共用事件里按名单筛(游标、冷却、只追加一次的规矩和页面带动时一样)。整个过程不碰上游。
 */
async function servedPoll(ctx: ServiceContext, st: State, personal: Awaited<ReturnType<typeof currentPersonal>>, day: string, now: Date, deps: PollDeps): Promise<WatchView> {
  const nowMs = now.getTime();
  const { hms } = clockOf(now);
  const phase = phaseOf(now);
  const pub = readPublicWatch(ctx.dataRoot, day, nowMs);
  const shared = watchSharedRoot(ctx, deps.sharedRoot);
  const codes = [...new Set([...personal.holdings, ...personal.watch].map((x) => x.code))];
  const fed = pub?.quotes ?? {};
  const scan = codes.length && scanQuotes ? await scanQuotes(ctx, codes, nowMs).catch(() => new Map<string, WQuote>()) : new Map<string, WQuote>();
  const ymd = day.replaceAll("-", "");
  const row = (code: string, name = ""): WatchRow => {
    const q = newerQuote(fed[code], scan.get(code));
    return { code, name: q?.name || name || code, price: q?.price ?? null, pct: q?.pct ?? null, amount_yuan: q?.amount_yuan ?? null,
      quote_time: q?.quote_time || null, today: !!q && q.quote_time.startsWith(ymd) };
  };
  // 名单标签:持仓、自选在前,后面接公开名单的(和 sourcesOf 的顺序一样)
  const tags = new Map<string, string[]>();
  const add = (code: string, tag: string) => { const xs = tags.get(code) ?? []; if (!xs.includes(tag)) xs.push(tag); tags.set(code, xs); };
  for (const h of personal.holdings) add(h.code, "持仓");
  for (const w of personal.watch) add(w.code, "自选");
  for (const [code, labels] of Object.entries(pub?.tags ?? {})) for (const t of labels) add(code, t);

  const base = pub?.view ?? null;
  const notes = [...(base?.notes ?? [])];
  if (personal.failed) notes.push(LEDGER_UNREADABLE);
  if (!pub) notes.push(SERVED_PENDING);
  // 后台那一份还没写出来:今天开不开市读本机记住的日历(后台一起来就先取它),页面不用等到名单和报价都齐才知道
  const tradingDay = base ? base.trading_day : phase === "weekend" ? false : cachedCalendar(ctx.dataRoot, day, hms.slice(0, 5))?.facts.is_today_trading_day ?? null;
  const pollMs = base?.poll_ms ?? POLL_MS;
  if (pub && nowMs - pub.at > Math.max(SERVED_BEHIND_MS, pollMs * 3)) notes.push(`后台正在恢复,先显示 ${clockOf(new Date(pub.at)).hms} 的读数`);

  // 有新事件才去动游标;没有新事件隔一分钟也记一次「还在看」 —— 离开一阵再回来,才知道该从哪一刻补起
  if (base?.detecting === true) {
    const win = await readEventWindow(shared, day);
    if (st.cursor === undefined || win.seq !== st.cursor || nowMs - (st.takenAt ?? 0) >= SEEN_EVERY_MS) {
      try {
        await takeAlerts(ctx, st, day, win.events, tags, nowMs, shared, notes);
        st.cursor = win.seq; st.takenAt = nowMs;
      } catch {
        notes.push("这一轮异动没筛出来(数据目录暂时写不进),下一轮接着筛");
      }
    }
  } else if (tradingDay !== false && hms >= "11:30" && st.caughtUp !== `${day}|${phase}`) {
    // 午休、收盘后才打开的:今天已经发生的照样补上,一段补一次(和 pollOnce 同一条规矩)
    try {
      await takeAlerts(ctx, st, day, (await readEventWindow(shared, day)).events, tags, nowMs, shared, notes);
      st.caughtUp = `${day}|${phase}`;
    } catch { /* 下一轮再补 */ }
  }

  const blank = {
    date: day, clock: hms, phase, phase_label: tradingDay === false && phase !== "weekend" ? "今天休市" : PHASE_LABELS[phase],
    trading_day: tradingDay, detecting: false, poll_ms: pollMs, quote_day: null, preparing: true as const,
    ladder: null, turnover: null, bigcap: null, live_now: null,
    rules: { surge_pct: SURGE_PCT, window_min: SURGE_WINDOW_MS / 60_000, cooldown_min: COOLDOWN_MS / 60_000 }, source: WATCH_SOURCE,
  };
  return {
    ...(base ?? blank),
    holdings: personal.holdings.map((h) => { const r = row(h.code, h.name); return { ...r, pnl_pct: pnlPct(r.price, personal.costs.get(h.code)) }; }),
    watchlist: personal.watch.map((w) => row(w.code, w.name)),
    alerts: currentAlerts(st.alerts, personal),
    notes,
    personal_unavailable: personal.failed,
  };
}

/**
 * 后台那一份跑一轮(watch_warm.ts 的 feedLoop 调):取报价、判异动、发布。返回下一轮隔多久 ——
 * 连续竞价跟页面一样 3 秒;其余时段最多隔 FEED_IDLE_MS 来看一眼台账里有没有新加的代码
 * (这种时候名单和大票到点才真去取,见 pollOnce 里的 focusDue / bigDue)。
 *
 * 刚起来时打开盯盘的人在干等:头一轮写全之前按「当场点开」的档取数,不排在后台一大批取数后面。
 * 此刻情绪还在路上的,隔 POLL_MS 就再来一轮把它带出去;都到了才算写全,往日补数这些再开始(monitor_state.ts 的 afterFirstFeed)。
 */
export const FEED_IDLE_MS = 15_000;
export async function feedWatch(ctx: ServiceContext, signal: AbortSignal, deps: PollDeps = {}): Promise<number> {
  const run = () => watchPoll(ctx, { action: "poll" }, signal, { ...deps, publish: true, feeder: true });
  const view = await (openingFeed(ctx.dataRoot) ? withFetchPriority("interactive", run) : run());
  const st = states.get(stateKey(ctx, true));
  // 要取此刻情绪、还没取到过(含头一次超时了,正要再取)
  const waiting = st !== undefined && (ladderAgain(st) || (st.liveAt > 0 && !st.liveNow?.counts));
  if (!waiting) markFed(ctx.dataRoot);
  return Math.min(view.poll_ms, waiting && st.liveBusy ? POLL_MS : FEED_IDLE_MS);
}

const publicCache = new Map<string, { stamp: string; raw: PublishedWatch | null }>();
/** 后台那一份多旧还能先摆:它最多 15 秒一轮,超过这么久说明后台停了好一阵(电脑刚醒、进程没起来),不再拿来当此刻的读数 */
export const PUBLIC_MAX_AGE_MS = 25 * 60_000;
/** 收盘定稿以后、休市日写的:行情当天不会再动,停了多久都能先摆(下午关掉、晚上再打开,不用从头等一遍) */
export const dayDone = (raw: { at: number; view: { trading_day?: boolean | null; phase?: Phase } }) => raw.view.trading_day === false || raw.view.phase === "weekend" || clockOf(new Date(raw.at)).hms >= "15:05";
/** 后台进程推好的那一份(feedWatch):同一天、PUBLIC_MAX_AGE_MS 内的才用;当天行情已经收完的不限时长 */
export function readPublicWatch(dataRoot: string, day: string, nowMs: number): Pick<PublishedWatch, "view" | "at" | "quotes" | "tags" | "rows"> | null {
  const file = liveWatchFile(dataRoot);
  let stamp: string;
  try { const st = fs.statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { return null; }
  let hit = publicCache.get(file);
  if (!hit || hit.stamp !== stamp) {
    let raw: PublishedWatch | null = null;
    try { raw = JSON.parse(fs.readFileSync(file, "utf8")) as PublishedWatch; } catch { raw = null; }
    hit = { stamp, raw: raw && typeof raw.at === "number" && raw.view && typeof raw.view === "object" ? raw : null };
    publicCache.set(file, hit);
  }
  const raw = hit.raw;
  if (!raw || raw.day !== day || nowMs - raw.at < -60_000 || (nowMs - raw.at > PUBLIC_MAX_AGE_MS && !dayDone(raw))) return null;
  return { at: raw.at, view: raw.view, ...(raw.quotes ? { quotes: raw.quotes } : {}), ...(raw.tags ? { tags: raw.tags } : {}), ...(raw.rows ? { rows: raw.rows } : {}) };
}

/** 某天记下的异动(复盘时回看):`?date=YYYY-MM-DD`,默认今天 */
export async function shortlineWatchAlerts(ctx: ServiceContext, query: Record<string, string>, _signal: AbortSignal, now = new Date()): Promise<{ date: string; alerts: Alert[] }> {
  const today = clockOf(now).day;
  const date = query.date ?? today;
  if (!validDate(date)) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD");
  if (date > today) throw new ServiceError("bad_query", `${date} 还没到`);
  return { date, alerts: await loadAlerts(ctx.dataRoot, date) };
}
