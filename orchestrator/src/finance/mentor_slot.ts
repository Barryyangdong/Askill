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

/** 从 day 起往前(负)、往后(正)数几个交易日;日历没核到的年份按工作日数 */
function tradingDayFrom(day: string, n: number): string {
  let at = Date.parse(day + "T00:00:00Z"), left = Math.abs(n);
  while (left > 0) {
    at += Math.sign(n) * 86_400_000;
    const d = new Date(at), week = d.getUTCDay();
    if (isCnTradingDay(d.toISOString().slice(0, 10)) ?? (week !== 0 && week !== 6)) left--;
  }
  return new Date(at).toISOString().slice(0, 10);
}
// 「昨日涨停」这类是读数的名字,每天都有一份,不换。「说明天融信」「目前天梯」「如今天融信」只是字挨在一起,不是在说日子
const DAY_WORDS = /(?<![当之以目盘年眼])前[天日](?![天梯融线])|昨[天日](?!的?(?:涨停|连板|首板|最高|强势|高标|炸板|跌停))|昨[儿晚]|(?<!如)今[天日](?![融梯线]|国际)|今[儿早晚]|(?<![说表证声])明[天日](?![融梯线])|明[儿早晚]|下周[一二三四五]/g;
const DAY_OFFSET: Record<string, number> = { 前: -2, 昨: -1, 今: 0, 明: 1 };
/**
 * 旧手记里的「今天」「昨天」「明天」是写它的那天说的。原样再给他看,他会照抄:2026-12-28 收盘的 23 篇里有 3 篇写「机器人昨天 19 只首板」,
 * 那是 12 月 25 日那篇里的「昨天」,说的是 12 月 24 日。换成日期再给;存着的原文不动。
 * 只用在正文上:预案是替第二天写的,里面的「昨天的板成片杀」指的是写它的那天,换了反而错。
 */
export function datedWords(text: string, day: string): string {
  const show = (d: string, part = "") => `${Number(d.slice(5, 7))}月${Number(d.slice(8))}日${part}`;
  return text.replace(DAY_WORDS, (word) => {
    if (word.startsWith("下周")) {
      const monday = Date.parse(day + "T00:00:00Z") + (8 - (new Date(day + "T00:00:00Z").getUTCDay() || 7)) * 86_400_000;
      return show(new Date(monday + "一二三四五".indexOf(word[2]!) * 86_400_000).toISOString().slice(0, 10));
    }
    return show(tradingDayFrom(day, DAY_OFFSET[word[0]!]!), word[1] === "早" ? "早上" : word[1] === "晚" ? "晚上" : "");
  });
}
