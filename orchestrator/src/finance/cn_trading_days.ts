/**
 * 沪深交易所的休市日。一份：交易日志数「持有了几个交易日」、观察条件选未来的复核日、各处写的「下一个交易日」，都读它。
 *
 * 每年一行，只列落在周一到周五的全天休市日（MMDD），周末不列。
 *   - 2010–2026：用上证指数日线核过（这一年里有日线的工作日才是交易日；核于 2026-12-25）。
 *   - 2027：按上交所公告，上证函〔2026〕4229 号（2026-12-23）
 *     https://www.sse.com.cn/disclosure/announcement/general/c/c_20261223_10841920.shtml
 * 每年年底交易所公布下一年的安排后补一行。没有那一年的行就不数（返回 null），绝不按工作日外推；
 * 只有 likelyTradingDay / nearTradingDay 这两个给「取数的日历还没覆盖到」的地方用的，没核到的年份才退回按工作日估。
 * 半日市照常算交易日。不用于行情核验、交易时段或明日验证的截止判断。
 */
export const CN_CLOSED: Readonly<Record<string, string>> = {
  2010: "0101 0215 0216 0217 0218 0219 0405 0503 0614 0615 0616 0922 0923 0924 1001 1004 1005 1006 1007",
  2011: "0103 0202 0203 0204 0207 0208 0404 0405 0502 0606 0912 1003 1004 1005 1006 1007",
  2012: "0102 0103 0123 0124 0125 0126 0127 0402 0403 0404 0430 0501 0622 1001 1002 1003 1004 1005",
  2013: "0101 0102 0103 0211 0212 0213 0214 0215 0404 0405 0429 0430 0501 0610 0611 0612 0919 0920 1001 1002 1003 1004 1007",
  2014: "0101 0131 0203 0204 0205 0206 0407 0501 0502 0602 0908 1001 1002 1003 1006 1007",
  2015: "0101 0102 0218 0219 0220 0223 0224 0406 0501 0622 0903 0904 1001 1002 1005 1006 1007",
  2016: "0101 0208 0209 0210 0211 0212 0404 0502 0609 0610 0915 0916 1003 1004 1005 1006 1007",
  2017: "0102 0127 0130 0131 0201 0202 0403 0404 0501 0529 0530 1002 1003 1004 1005 1006",
  2018: "0101 0215 0216 0219 0220 0221 0405 0406 0430 0501 0618 0924 1001 1002 1003 1004 1005 1231",
  2019: "0101 0204 0205 0206 0207 0208 0405 0501 0502 0503 0607 0913 1001 1002 1003 1004 1007",
  2020: "0101 0124 0127 0128 0129 0130 0131 0406 0501 0504 0505 0625 0626 1001 1002 1005 1006 1007 1008",
  2021: "0101 0211 0212 0215 0216 0217 0405 0503 0504 0505 0614 0920 0921 1001 1004 1005 1006 1007",
  2022: "0103 0131 0201 0202 0203 0204 0404 0405 0502 0503 0504 0603 0912 1003 1004 1005 1006 1007",
  2023: "0102 0123 0124 0125 0126 0127 0405 0501 0502 0503 0622 0623 0929 1002 1003 1004 1005 1006",
  2024: "0101 0209 0212 0213 0214 0215 0216 0404 0405 0501 0502 0503 0610 0916 0917 1001 1002 1003 1004 1007",
  2025: "0101 0128 0129 0130 0131 0203 0204 0404 0501 0502 0505 0602 1001 1002 1003 1006 1007 1008",
  2026: "0101 0102 0216 0217 0218 0219 0220 0223 0406 0501 0504 0505 0619 0925 1001 1002 1005 1006 1007",
  2027: "0101 0205 0208 0209 0210 0211 0212 0405 0503 0504 0505 0609 0915 1001 1004 1005 1006 1007",
};

const DAY_MS = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
const real = (day: string) => ISO.test(day) && !Number.isNaN(at(day)) && new Date(at(day)).toISOString().slice(0, 10) === day;

/** 这一天沪深开不开市。日期不对、或日历没核到那一年 → null */
export function isCnTradingDay(day: string): boolean | null {
  if (!real(day)) return null;
  const closed = CN_CLOSED[day.slice(0, 4)];
  if (closed === undefined) return null;
  const weekday = new Date(at(day)).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !closed.split(" ").includes(day.slice(5, 7) + day.slice(8));
}

/** 这一天多半开不开市：安排公布了的年份照安排，没公布的按周一到周五估 */
export const likelyTradingDay = (day: string): boolean => isCnTradingDay(day) ?? ![0, 6].includes(new Date(at(day)).getUTCDay());

/** day 之后（step = 1）或之前（step = -1）的第一个交易日，不含当天。取数的日历只有过去一个月，没有「下一个交易日」 */
export function nearTradingDay(day: string, step: 1 | -1): string {
  let t = at(day), found: string;
  do { t += step * DAY_MS; found = new Date(t).toISOString().slice(0, 10); } while (!likelyTradingDay(found));
  return found;
}

/**
 * 收盘后说「下一次开市」用哪个词：第二天开市写「明天」；周五、节前写「下周一」，下周一也不开市的写「下个交易日」。
 * 给模型的提示词和页面标题共用，别再写死「明天」。
 */
export function nextOpenWord(day: string): string {
  const after = (n: number): string => new Date(at(day) + n * DAY_MS).toISOString().slice(0, 10);
  if (!real(day) || likelyTradingDay(after(1))) return "明天";
  return nearTradingDay(day, 1) === after(8 - (new Date(at(day)).getUTCDay() || 7)) ? "下周一" : "下个交易日";
}

/** 每个已核年份：到那一天为止（含）这一年里过了几个交易日。按年现算一次 */
const yearCounts = new Map<string, { before: number; upTo: Map<string, number>; total: number }>();
function countsOf(year: string): { before: number; upTo: Map<string, number>; total: number } | null {
  const hit = yearCounts.get(year);
  if (hit) return hit;
  if (CN_CLOSED[year] === undefined) return null;
  const prev = CN_CLOSED[String(Number(year) - 1)] === undefined ? null : countsOf(String(Number(year) - 1));
  const upTo = new Map<string, number>();
  let n = 0;
  for (let t = at(`${year}-01-01`); ; t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (!day.startsWith(year)) break;
    if (isCnTradingDay(day)) n += 1;
    upTo.set(day, n);
  }
  const made = { before: prev ? prev.before + prev.total : 0, upTo, total: n };
  yearCounts.set(year, made);
  return made;
}

/**
 * 从 a 到 b 过了几个交易日：a 之后、到 b 为止（含 b）。同一天 = 0，周五到下周一 = 1。
 * b 早于 a、日期不对、或两头之间有哪一年的日历没核 → null。
 */
export function cnTradingDaysBetween(a: string, b: string): number | null {
  if (!real(a) || !real(b) || b < a) return null;
  for (let y = Number(a.slice(0, 4)); y <= Number(b.slice(0, 4)); y++) if (CN_CLOSED[String(y)] === undefined) return null;
  const ca = countsOf(a.slice(0, 4))!, cb = countsOf(b.slice(0, 4))!;
  return cb.before + cb.upTo.get(b)! - (ca.before + ca.upTo.get(a)!);
}
