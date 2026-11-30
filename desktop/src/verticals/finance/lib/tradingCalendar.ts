/**
 * 交易日历的纯函数部分：步进、判断、月历格子、显示写法。不碰网络、不碰 React，单测直接跑。
 *
 * 数据来源是 `fetch_trade_calendar`（baostock，近 30 天窗口内的全部交易日）。窗口之内以它为准；
 * 窗口之前只能按「周一到周五」估计 —— 节假日认不出来，界面上要把这一点说出来（verified=false）。
 * 🔴 不硬编码节假日表：写错一天，比「没核对」更糟。
 */

export const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface CalendarFacts {
  /** 窗口内全部交易日（升序） */
  tradingDates: string[];
  /** 最近一个交易日（今天是交易日就是今天） */
  latest: string | null;
  /** 此刻的交易时段：pre_open / trading / post_close / non_trading_day；不知道时 null */
  phase: string | null;
}

export const EMPTY_CALENDAR: CalendarFacts = { tradingDates: [], latest: null, phase: null };

const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 用 UTC 正午算星期，避开时区和夏令时 */
function dateOf(day: string): Date {
  return new Date(`${day}T12:00:00Z`);
}

export function addDays(day: string, n: number): string {
  const d = dateOf(day);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const weekdayOf = (day: string) => dateOf(day).getUTCDay();
export const weekdayLabel = (day: string) => WEEK[weekdayOf(day)]!;
export const isWeekend = (day: string) => { const w = weekdayOf(day); return w === 0 || w === 6; };

/** 「11-24 周一」 */
export function dayLabel(day: string): string {
  return `${day.slice(5)} ${weekdayLabel(day)}`;
}

/** 北京时间的今天（YYYY-MM-DD） */
export function beijingToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export type DayStatus =
  /** 窗口内、交易日 */
  | "trading"
  /** 窗口内、休市 */
  | "closed"
  /** 窗口外的工作日：估计是交易日，没核对 */
  | "assumed"
  /** 周末 */
  | "weekend"
  /** 晚于最近交易日（还没到） */
  | "future";

/** 一天在日历上算什么 */
export function dayStatus(day: string, cal: CalendarFacts): DayStatus {
  if (cal.latest && day > cal.latest) return "future";
  const first = cal.tradingDates[0];
  if (first && day >= first) return cal.tradingDates.includes(day) ? "trading" : "closed";
  return isWeekend(day) ? "weekend" : "assumed";
}

/** 能不能选（交易日，或窗口外的工作日） */
export const selectable = (s: DayStatus) => s === "trading" || s === "assumed";

/**
 * 从 day 往前（-1）或往后（+1）走一个交易日。走不动（晚于最近交易日、或找了一年也没找到）返回 null。
 * day 本身不必是交易日：从周六按 ] 会落到下周一（如果它不晚于最近交易日）。
 */
export function stepTradingDay(day: string, dir: 1 | -1, cal: CalendarFacts): string | null {
  let d = day;
  for (let i = 0; i < 370; i += 1) {
    d = addDays(d, dir);
    const s = dayStatus(d, cal);
    if (s === "future") return null;
    if (selectable(s)) return d;
  }
  return null;
}

/** 把任意一天落到不晚于它的最近交易日（选到周末 / 休市日时用） */
export function snapToTradingDay(day: string, cal: CalendarFacts): string {
  if (cal.latest && day > cal.latest) return cal.latest;
  if (selectable(dayStatus(day, cal))) return day;
  return stepTradingDay(day, -1, cal) ?? day;
}

export interface MonthCell { day: string; inMonth: boolean; status: DayStatus }

/** 一个月的格子：周一开头，6 行 × 7 列 */
export function monthGrid(year: number, month: number, cal: CalendarFacts): MonthCell[] {
  const first = `${year}-${String(month).padStart(2, "0")}-01`;
  const lead = (weekdayOf(first) + 6) % 7; // 周一 = 0
  const start = addDays(first, -lead);
  const out: MonthCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const day = addDays(start, i);
    out.push({ day, inMonth: Number(day.slice(5, 7)) === month, status: dayStatus(day, cal) });
  }
  return out;
}

export type TradingMode = "intraday" | "close";

/**
 * 没有在地址里指定时态时：今天是交易日、还没收盘（盘前 / 竞价 / 盘中）且看的是今天 → 盘中；其余都是收盘。
 * 盘前也算盘中：那时「今天」还没有收盘数据，收盘口径看的是上一交易日（见 latestForMode）。
 */
export function defaultMode(day: string, cal: CalendarFacts, now = new Date()): TradingMode {
  const phase = sessionPhaseNow(cal, now);
  return cal.latest === day && (phase === "trading" || phase === "pre_open") ? "intraday" : "close";
}

/**
 * 最近一个已收盘的交易日：今天是交易日且还没到 15:00 → 上一个交易日；收盘后 → 今天；休市日 → 最近交易日。
 * 后端同一口径：按日期取的收盘端点（注册表 cache_settles_at = 15:00+08:00）过了 15:00 不再拿盘中取的快照充当当天收盘，
 * 所以 15:00–15:35（后台收盘取数之前）切到「收盘·今天」拿到的也是收盘后的数。
 */
export function latestClosedDay(cal: CalendarFacts, now = new Date()): string | null {
  if (!cal.latest) return null;
  const phase = sessionPhaseNow(cal, now);
  if (phase !== "pre_open" && phase !== "trading") return cal.latest;
  return stepTradingDay(cal.latest, -1, cal) ?? cal.latest;
}

/**
 * 统一口径：这个时态下「最新」是哪一天。
 * - 盘中：最新交易日（今天是交易日就是今天）。
 * - 收盘：最近一个已收盘的交易日（盘中时段是上一交易日，15:00 之后是今天）。
 */
export function latestForMode(mode: TradingMode, cal: CalendarFacts, now = new Date()): string | null {
  return mode === "intraday" ? cal.latest : latestClosedDay(cal, now);
}

/** 这个时态下能走到的日历：把「最新」换成该时态的最新那天（收盘时态下，没收盘的今天算「还没到」） */
export function calendarForMode(mode: TradingMode, cal: CalendarFacts, now = new Date()): CalendarFacts {
  const latest = latestForMode(mode, cal, now);
  return latest === cal.latest ? cal : { ...cal, latest };
}

/** 从取数信封里读日历（extra.trading_dates / last_trading_day / session_phase）；读不出返回 null */
export function calendarFromEnvelope(envelope: unknown): CalendarFacts | null {
  const extra = (envelope as { extra?: Record<string, unknown> } | null)?.extra;
  if (!extra || typeof extra !== "object") return null;
  const dates = Array.isArray(extra.trading_dates)
    ? (extra.trading_dates as unknown[]).filter((d): d is string => typeof d === "string" && ISO_DAY.test(d)).sort()
    : [];
  const latest = typeof extra.last_trading_day === "string" && ISO_DAY.test(extra.last_trading_day) ? extra.last_trading_day : dates.at(-1) ?? null;
  if (!latest) return null;
  return { tradingDates: dates, latest, phase: typeof extra.session_phase === "string" ? extra.session_phase : null };
}

/** 北京时间 HH:MM */
export function beijingHm(now = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
}

/**
 * 此刻的交易时段（按北京时间现算，规则与后端 sessionPhaseAt 一致）。
 * 日历里缓存的 phase 是取数那一刻的，过了 09:30 / 15:00 就不对了，所以不直接用它。
 */
export function sessionPhaseNow(cal: CalendarFacts, now = new Date()): "pre_open" | "trading" | "post_close" | "non_trading_day" {
  const today = beijingToday(now);
  const trading = cal.tradingDates.length ? cal.latest === today : !isWeekend(today);
  if (!trading) return "non_trading_day";
  const hm = beijingHm(now);
  return hm < "09:30" ? "pre_open" : hm < "15:00" ? "trading" : "post_close";
}
