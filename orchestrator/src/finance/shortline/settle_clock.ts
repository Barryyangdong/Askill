/**
 * 「收盘后行情不再变」的时钟:盘后和休市时,收盘之后取到的行情就是定稿,不用按盘中那套「一分钟就算旧」重取。
 *
 * - 盘中(交易日 09:15–15:05,北京时间):缓存照旧只认很新的(调用方给的 liveMs)。
 * - 其余时候:最近一次收盘(最近一个交易日的 15:05)之后取到的都算新的,不管过了多久。
 *   这样盘后、夜里、周末打开个股、档案,只读缓存,不去源站。
 * 交易日先看本机记住的交易日历(calendar_cache,当天取到过才有),没有就按工作日算:
 * 工作日的节假日会被当成「盘中」,缓存只是退回原来的短时限,不会把旧数据当成新的。
 */
import { cachedCalendar } from "./calendar_cache.ts";

// 不引 intraday.ts 的 clockOf:history.ts 也要用这里,而 intraday 又引 history,绕成环
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function clockOf(now: Date): { day: string; hm: string } {
  const p = Object.fromEntries(fmt.formatToParts(now).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
}

/** 收盘后多久算定稿(15:00 收盘,留 5 分钟给源站把收盘价落定) */
export const SETTLE_HM = "15:05";
/**
 * 东财涨停 / 炸板 / 跌停 / 昨日涨停池当天几点定稿(北京时间)。收盘后上游还在改池子:2026-12-09 好当家(600467)
 * 炸板 8 次后 15:00:00 收盘那一刻回封,15:28 的涨停池里还没有它(还在炸板池),16:07 进了涨停池、开板次数记 7,
 * 17:32 再看开板次数成了 8。复盘侧栏(15:28 那份,52 只)和盘面(后来另取的,53 只)因此差一只。
 * 过了这个时刻,取数层(eastmoney.py 的 _FINAL_AFTER,必须同值,有测试守着)把这一天的合并名单按日期存一份,
 * 所有进程、所有面板都读这一份;读这些池子的端点(注册表 cache_settles_at)、复盘数据仓的定稿时刻都不早于它,
 * 免得之前取的盘中版本被当成定稿冻住。只量了一天,留了余量。
 */
export const POOL_FINAL_HM = "17:00";
const SESSION_FROM = "09:15";

const weekday = (day: string) => { const w = new Date(`${day}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6; };
const prevDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
/** 北京时间某天某刻的毫秒数(北京没有夏令时,固定 +08:00) */
export const beijingMs = (day: string, hm: string) => Date.parse(`${day}T${hm}:00+08:00`);

/** 今天是不是交易日:记住的日历说了算,没有就看是不是工作日 */
function tradingToday(day: string, hm: string, root: string | undefined): boolean {
  const cal = root ? cachedCalendar(root, day, hm) : null;
  return cal ? cal.facts.is_today_trading_day : weekday(day);
}

/** 此刻在不在盘中(交易日 09:15 到收盘定稿之前) */
export function inSession(now: Date, root?: string): boolean {
  const { day, hm } = clockOf(now);
  return hm >= SESSION_FROM && hm < SETTLE_HM && tradingToday(day, hm, root);
}

/** 最近一次收盘定稿的时刻(毫秒):不晚于 now 的最近一个交易日的 15:05 */
export function lastSettle(now: Date, root?: string): number {
  const { day, hm } = clockOf(now);
  const cal = root ? cachedCalendar(root, day, hm) : null;
  const known = cal?.tradingDates.length ? new Set(cal.tradingDates) : null;
  const earliest = cal?.tradingDates[0] ?? null;
  let d = day;
  for (let i = 0; i < 20; i++) {
    const isTrading = d === day ? tradingToday(day, hm, root) : known && earliest && d >= earliest ? known.has(d) : weekday(d);
    if (isTrading && beijingMs(d, SETTLE_HM) <= now.getTime()) return beijingMs(d, SETTLE_HM);
    d = prevDay(d);
  }
  return beijingMs(d, SETTLE_HM);
}

/** 缓存能接受的最大年龄:盘中是 liveMs;盘后是「从最近一次收盘定稿到现在」(至少 liveMs) */
export function settledMaxAge(now: Date, liveMs: number, root?: string): number {
  if (inSession(now, root)) return liveMs;
  return Math.max(liveMs, now.getTime() - lastSettle(now, root));
}

/** 一份在 atMs 取到的行情此刻还算不算新 */
export function freshEnough(atMs: number, now: Date, liveMs: number, root?: string): boolean {
  if (!Number.isFinite(atMs) || atMs > now.getTime() + 60_000) return false;
  return now.getTime() - atMs <= settledMaxAge(now, liveMs, root);
}
