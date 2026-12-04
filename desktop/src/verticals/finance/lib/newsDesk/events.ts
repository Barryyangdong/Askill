import type { MacroProbItem } from "../api";

/** 短线看外围只看这三类：利率、宏观数据、股指大宗。政治选举、地缘、AI 公司估值这类合约和 A 股短线无关 */
export const SHORTLINE_EVENT_TOPICS = ["货币政策", "宏观经济", "股指大宗"] as const;

/**
 * 留下对短线有参照意义、还没到结算日的合约。
 * 🔴 结算日当天的合约基本已经定局（实测 11 月失业率合约结算日当天 99.9%），再列出来只是噪音。
 */
export function shortlineEvents(items: MacroProbItem[], today: string): { kept: MacroProbItem[]; settled: number; offTopic: number } {
  let settled = 0, offTopic = 0;
  const kept = items.filter((it) => {
    if (!(SHORTLINE_EVENT_TOPICS as readonly string[]).includes(it.topic)) { offTopic++; return false; }
    if (/^\d{4}-\d{2}-\d{2}$/.test(it.settle) && it.settle <= today) { settled++; return false; }
    return true;
  });
  return { kept, settled, offTopic };
}

/** 取数层的读法护栏带 Markdown 加粗（**…**），界面是纯文本，去掉星号、不改字 */
export function plainGuide(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*\*/g, "");
}
