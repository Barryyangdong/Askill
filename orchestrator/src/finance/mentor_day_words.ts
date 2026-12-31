import { nearTradingDay } from "./cn_trading_days.ts";

/** 从 day 起往前(负)、往后(正)数几个交易日;日历没核到的年份按工作日数 */
function tradingDayFrom(day: string, n: number): string {
  for (let left = Math.abs(n); left > 0; left--) day = nearTradingDay(day, n > 0 ? 1 : -1);
  return day;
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

/**
 * 稿子里说盘面的「明天」,第二天不开市时换成 word(nextOpenWord 给的「下周一」「下个交易日」)。提示词里叮嘱过,模型照习惯还会写;
 * 换个词不用为它重写一遍。「明日验证」是功能的名字,不动;「明天休市」「明天是元旦」说的就是不开市的那天,也不动。
 */
export const openDayWords = (text: string, word: string): string =>
  word === "明天" ? text : text.replace(/(?:(?<![说表证声])明(?:天(?![融梯线])|日(?!验证))|明早)(?!(?:[就是起因逢遇到要仍也又\d月日（()）]|开始|正好|全天|股市|市场|两市|沪深|A股|周[一二三四五]){0,8}(?:不开市|不开盘|不交易|休市|放假|假期|元旦|春节|清明|劳动节|端午|中秋|国庆|周六|周末))/g, (w) => (w === "明早" ? `${word}早上` : word));
