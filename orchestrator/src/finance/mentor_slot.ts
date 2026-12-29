import { cnTradingDaysBetween, isCnTradingDay } from "./cn_trading_days.ts";

/**
 * 一篇看盘写在什么时候、往后看的是哪一段:收盘后写的看下一个交易日,盘中写的看今天剩下的。写提示词和页面标题共用。
 * 原来不分时候一律写「明天」:中午写的 7 篇里「明天」几十处,「下午」一处都没有。
 */
const LIVE = /^(?:09|1[0-4]):\d\d$/;
/** 盘中的截面(09:25 到 14:00);15:00 那张已经收盘了 */
export const isLiveSlot = (slot: string): boolean => LIVE.test(slot);
/** 收盘后那篇:第二天开市写「明天」;周五、节前写「下周一」,下周一也不开市的写「下个交易日」(原来周五那篇也写「明天」,第二天是周六) */
export function aheadOf(slot: string, day: string): string {
  if (isLiveSlot(slot)) return slot === "11:30" ? "下午" : slot >= "14:00" ? "尾盘" : "今天接下来";
  const after = (n: number): string => new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
  // 日历没核到那一年(null)的照旧写「明天」
  if (isCnTradingDay(day) === null || isCnTradingDay(after(1)) !== false) return "明天";
  const monday = after(8 - (new Date(day + "T00:00:00Z").getUTCDay() || 7));
  return isCnTradingDay(monday) && cnTradingDaysBetween(day, monday) === 1 ? "下周一" : "下个交易日";
}
