/**
 * 当天的交易日历:本机只取一份,取到一次用一天。
 *
 * `fetch_trade_calendar` 端点把「全年静态的交易日历」和「按此刻算的 session_phase」放在同一个信封里,
 * 于是整个端点被标成不可缓存(cache_max_age_sec = 0),每问一次都要新起一个 Python 去登录 baostock。
 * 这里把两件事拆开:
 * - 「今天是不是交易日、最近 / 上一个交易日、近一个月的交易日列表」当天不会变 → 存成
 *   `<数据根>/trade-calendar/today.json`,各进程读进内存后用一天,跨日自动失效;
 * - 「此刻处于哪个时段」由本地按北京时间现算(规则与 fetch_trade_calendar.py 一致:
 *   非交易日 → non_trading_day;09:30 前 → pre_open;15:00 前 → trading;其余 → post_close)。
 *
 * 谁去取(取的动作在 intraday.ts 的 fetchTodayCalendar):
 * - 后台和接口不在一个进程时,只有跑着后台服务 `finance-trade-calendar` 的那个进程取(trade_calendar.ts),
 *   其余进程只读文件,没有就是没有;
 * - 只有一个进程时由第一个要用的请求带着取。
 * 两种都是同一时间只取一次,没取到隔 CALENDAR_RETRY_MS 才再试。
 */
import fs from "node:fs";
import path from "node:path";

import { backgroundInSeparateProcess } from "../../background_services.ts";
import type { FetchResult } from "../../service.ts";
import type { CalendarFacts, SessionPhase } from "../session.ts";

export interface CachedCalendar {
  day: string;
  facts: CalendarFacts;
  /** 近一个月的交易日(升序,含今天如果今天是交易日);老版本取数器没给时为空 */
  tradingDates: string[];
  fetchedAt: number;
  /** 取数器当时的原样返回(给 `/fetch`、对话取数回现成的用;里面的时段是取的那一刻的,用时要换成此刻) */
  result?: FetchResult;
}

/** 没取到以后隔多久才再去取 */
export const CALENDAR_RETRY_MS = 3 * 60_000;
/** 内存里没有今天这份时,最多隔这么久看一次文件 */
const RECHECK_MS = 1_000;

const cache = new Map<string, CachedCalendar>();
const checkedAt = new Map<string, number>();
const fileOf = (dataRoot: string) => path.join(dataRoot, "trade-calendar", "today.json");
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 交易时段:与 fetch_trade_calendar.py 同一规则。hm 是北京时间 HH:MM */
export function sessionPhaseAt(isTradingDay: boolean, hm: string): SessionPhase {
  if (!isTradingDay) return "non_trading_day";
  if (hm < "09:30") return "pre_open";
  if (hm < "15:00") return "trading";
  return "post_close";
}

/** 只记在本进程里 */
export function rememberCalendar(dataRoot: string, day: string, facts: CalendarFacts, tradingDates: string[], now = Date.now(), result?: FetchResult): void {
  cache.set(dataRoot, { day, facts: { ...facts }, tradingDates: [...tradingDates], fetchedAt: now, ...(result ? { result } : {}) });
}

/** 把本进程记着的这份存成共用文件。返回存上没有(没存上的由后台服务下一拍再存) */
export function publishCalendar(dataRoot: string): boolean {
  const entry = cache.get(dataRoot);
  if (!entry) return false;
  const file = fileOf(dataRoot), tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

function readPublished(dataRoot: string): CachedCalendar | null {
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(dataRoot), "utf8")) as Partial<CachedCalendar> | null;
    const f = raw?.facts;
    if (!raw || typeof raw.day !== "string" || !f || !DAY_RE.test(f.last_trading_day) || !DAY_RE.test(f.previous_trading_day)
      || typeof f.is_today_trading_day !== "boolean" || !Array.isArray(raw.tradingDates) || typeof raw.fetchedAt !== "number") return null;
    return raw as CachedCalendar;
  } catch { return null; }   // 还没有
}

/** 当天的日历(内存里没有就看共用文件;不取数);session_phase 按传入的北京时间 hm 现算。不是同一天 → null */
export function cachedCalendar(dataRoot: string, day: string, hm: string): CachedCalendar | null {
  let c = cache.get(dataRoot);
  if (c?.day !== day) {
    const now = Date.now(), last = checkedAt.get(dataRoot) ?? 0;
    if (now >= last && now - last < RECHECK_MS) return null;
    checkedAt.set(dataRoot, now);
    const saved = readPublished(dataRoot);
    if (saved?.day !== day) return null;
    cache.set(dataRoot, c = saved);
  }
  return { ...c, facts: { ...c.facts, session_phase: sessionPhaseAt(c.facts.is_today_trading_day, hm) } };
}

/** 从取数信封里拿交易日列表(extra.trading_dates);没有就返回空 */
export function tradingDatesOf(envelope: unknown): string[] {
  const list = (envelope as { extra?: { trading_dates?: unknown } } | null)?.extra?.trading_dates;
  return Array.isArray(list) ? list.filter((d): d is string => typeof d === "string" && DAY_RE.test(d)).sort() : [];
}

/** 核对过的范围 [从哪天, 到哪天]:取数器报的窗口;没报就从第一个交易日算起 */
export function calendarWindow(c: CachedCalendar): [string, string] | null {
  const win = (c.result?.envelope as { extra?: { window?: unknown } } | undefined)?.extra?.window;
  const from = Array.isArray(win) && typeof win[0] === "string" && DAY_RE.test(win[0]) ? win[0] : c.tradingDates[0];
  return from ? [from, c.day] : null;
}

const publishers = new Set<string>();
/** 本进程负责取日历并发布(后台服务起停时标) */
export function markCalendarPublisher(dataRoot: string, on: boolean): void {
  if (on) publishers.add(dataRoot); else publishers.delete(dataRoot);
}
/** 日历由别的进程取:本进程只读共用文件,不取数 */
export const calendarPublishedElsewhere = (dataRoot: string, env: NodeJS.ProcessEnv = process.env): boolean =>
  backgroundInSeparateProcess(env) && !publishers.has(dataRoot);

const asks = new Map<string, { failedAt: number; flight: Promise<boolean> | null }>();
/**
 * 去取一次今天的日历:同一时间只取一次(后来的一起等),没取到的 CALENDAR_RETRY_MS 内不再取。
 * `run` 取到并记下了返回 true。`signal` 只管这一次等:不等了,别处等着的那次照样取完。
 */
export async function askCalendarOnce(dataRoot: string, run: () => Promise<boolean>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let ask = asks.get(dataRoot);
  if (!ask) asks.set(dataRoot, ask = { failedAt: 0, flight: null });
  const slot = ask;
  if (!slot.flight) {
    const since = Date.now() - slot.failedAt;
    if (since >= 0 && since < CALENDAR_RETRY_MS) return;
    slot.flight = run().catch(() => false).then((ok) => { slot.failedAt = ok ? 0 : Date.now(); slot.flight = null; return ok; });
  }
  const flight = slot.flight;
  await new Promise<void>((resolve, reject) => {
    const quit = () => reject(signal.reason);
    signal.addEventListener("abort", quit, { once: true });
    void flight.then(() => { signal.removeEventListener("abort", quit); resolve(); });
  });
}

/** 测试用:清掉本进程记着的(共用文件不动),等于换了一个进程 */
export function resetCalendarCache(): void { cache.clear(); checkedAt.clear(); asks.clear(); publishers.clear(); }
