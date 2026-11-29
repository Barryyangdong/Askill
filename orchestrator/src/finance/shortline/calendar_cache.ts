/**
 * 交易日历按天缓存(进程内)。
 *
 * `fetch_trade_calendar` 端点把「全年静态的交易日历」和「按此刻算的 session_phase」放在同一个信封里,
 * 于是整个端点被标成不可缓存(cache_max_age_sec = 0)。结果盯盘 / 全市场扫描每 30 秒各取一次,
 * 交易时段每小时两百多次 baostock 登录,每次还要冷启动一个 Python 进程。
 *
 * 这里把两件事拆开:
 * - 「今天是不是交易日、最近 / 上一个交易日、近一个月的交易日列表」当天不会变 → 取到一次就按天缓存;
 * - 「此刻处于哪个时段」由本地按北京时间现算(规则与 fetch_trade_calendar.py 一致:
 *   非交易日 → non_trading_day;09:30 前 → pre_open;15:00 前 → trading;其余 → post_close)。
 *
 * 只缓存成功的结果;没取到照旧每次重试(由调用方各自的节流兜底)。跨日自动失效。
 */
import type { CalendarFacts, SessionPhase } from "../session.ts";

export interface CachedCalendar {
  day: string;
  facts: CalendarFacts;
  /** 近一个月的交易日(升序,含今天如果今天是交易日);老版本取数器没给时为空 */
  tradingDates: string[];
  fetchedAt: number;
}

const cache = new Map<string, CachedCalendar>();
let hits = 0;

/** 交易时段:与 fetch_trade_calendar.py 同一规则。hm 是北京时间 HH:MM */
export function sessionPhaseAt(isTradingDay: boolean, hm: string): SessionPhase {
  if (!isTradingDay) return "non_trading_day";
  if (hm < "09:30") return "pre_open";
  if (hm < "15:00") return "trading";
  return "post_close";
}

export function rememberCalendar(dataRoot: string, day: string, facts: CalendarFacts, tradingDates: string[], now = Date.now()): void {
  cache.set(dataRoot, { day, facts: { ...facts }, tradingDates: [...tradingDates], fetchedAt: now });
}

/** 当天缓存的日历;session_phase 按传入的北京时间 hm 现算。不是同一天 → null */
export function cachedCalendar(dataRoot: string, day: string, hm: string): CachedCalendar | null {
  const c = cache.get(dataRoot);
  if (!c || c.day !== day) return null;
  hits++;
  return { ...c, facts: { ...c.facts, session_phase: sessionPhaseAt(c.facts.is_today_trading_day, hm) } };
}

/** 从取数信封里拿交易日列表(extra.trading_dates);没有就返回空 */
export function tradingDatesOf(envelope: unknown): string[] {
  const list = (envelope as { extra?: { trading_dates?: unknown } } | null)?.extra?.trading_dates;
  return Array.isArray(list) ? list.filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort() : [];
}

/** 测试与诊断用 */
export function calendarCacheStats(): { entries: number; hits: number } { return { entries: cache.size, hits }; }
export function resetCalendarCache(): void { cache.clear(); hits = 0; }
