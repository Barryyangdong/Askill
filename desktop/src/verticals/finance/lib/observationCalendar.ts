import type { MarketCode } from "./marketSymbol.ts";
import { addDays, ISO_DAY, isWeekend } from "./tradingCalendar.ts";

/**
 * 仅供选择未来复核日。历史行情日历只覆盖到今天，这里按交易所已公布的年度安排，
 * 只列工作日全天休市的日期。半日市仍可复核。每年按公告补一行，未公布的区间绝不外推。
 * 不用于行情核验、交易时段或明日验证的截止判断。
 */
const closures: Record<MarketCode, Partial<Record<string, string>>> = {
  CN: {
    // https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml
    // https://www.szse.cn/disclosure/notice/t20251222_618087.html
    2026: "0101 0102 0216 0217 0218 0219 0220 0223 0406 0501 0504 0505 0619 0925 1001 1002 1005 1006 1007",
  },
  HK: {
    // https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2025/cc_SEHK_CT_075_2025.pdf
    2026: "0101 0217 0218 0219 0403 0406 0407 0501 0525 0619 0701 1001 1019 1225",
    // https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2026/cc_SEHK_CT_077_2026.pdf
    2027: "0101 0208 0209 0326 0329 0405 0513 0609 0701 0916 1001 1008 1227",
  },
  US: {
    // https://www.nyse.com/trade/hours-calendars
    2026: "0101 0119 0216 0403 0525 0619 0703 0907 1126 1225",
    2027: "0101 0118 0215 0326 0531 0618 0705 0906 1125 1224",
    2028: "0117 0221 0414 0529 0619 0704 0904 1123 1225",
  },
};

export const DUE_PRESETS = [
  { label: "下个交易日", days: 1 },
  { label: "5 个交易日后", days: 5 },
  { label: "20 个交易日后", days: 20 },
] as const;

/** 从复核日使用的北京时间日期往后数，不包含当天。未知市场或不完整区间交给用户手选。 */
export function observationDueDay(day: string, market: MarketCode | null, count: number): string | null {
  if (!market || !Number.isInteger(count) || count < 1 || !ISO_DAY.test(day)
    || !Number.isFinite(Date.parse(day)) || addDays(day, 0) !== day) return null;
  while (count > 0) {
    day = addDays(day, 1);
    const year = closures[market][day.slice(0, 4)];
    if (!year) return null;
    if (!isWeekend(day) && !year.split(" ").includes(day.slice(5).replace("-", ""))) count--;
  }
  return day;
}
