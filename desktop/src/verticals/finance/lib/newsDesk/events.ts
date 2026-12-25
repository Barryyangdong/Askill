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

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const M = `(${MONTHS.join("|")})`;
const monthOf = (en: string) => MONTHS.indexOf(en) + 1;
const COMPANY: Record<string, string> = { Apple: "苹果", NVIDIA: "英伟达", Nvidia: "英伟达", Microsoft: "微软", Alphabet: "谷歌", Google: "谷歌", Amazon: "亚马逊", Tesla: "特斯拉", Meta: "Meta" };
/** 价格合约问的是什么：指数按点，其余按美元 */
const ASSET: Record<string, [name: string, unit: string]> = {
  "S&P 500": ["标普 500", "点"], "Nasdaq 100": ["纳斯达克 100", "点"], "Dow Jones": ["道琼斯", "点"], Gold: ["黄金", "美元"], Silver: ["白银", "美元"], "Crude Oil": ["原油", "美元"], "WTI Crude Oil": ["WTI 原油", "美元"], Bitcoin: ["比特币", "美元"],
};
const COUNTRY: Record<string, string> = { "U.K.": "英国", UK: "英国", "U.S.": "美国", US: "美国", Eurozone: "欧元区", Japan: "日本" };
const TITLE_RULES: readonly [RegExp, (m: RegExpMatchArray) => string | null][] = [
  [new RegExp(`^Will the Fed (increase|decrease) interest rates by (\\d+)(\\+?) bps after the ${M} (\\d{4}) meeting\\?$`), (m) => `美联储 ${m[5]} 年 ${monthOf(m[4]!)} 月会议${m[1] === "increase" ? "加息" : "降息"} ${m[2]} 个基点${m[3] ? "以上" : ""}`],
  [new RegExp(`^Will there be no change in Fed interest rates after the ${M} (\\d{4}) meeting\\?$`), (m) => `美联储 ${m[2]} 年 ${monthOf(m[1]!)} 月会议不动利率`],
  [/^US recession (?:by end of|in) (\d{4})\?$/, (m) => `美国 ${m[1]} 年内陷入衰退`],
  [new RegExp(`^Will (.+?)(?: \\([A-Z]+\\))? hit \\$?([\\d,.]+) \\((LOW|HIGH)\\) in ${M}\\?$`), (m) => { const a = ASSET[m[1]!]; return a ? `${a[0]} ${monthOf(m[4]!)} 月内${m[3] === "LOW" ? "跌" : "涨"}到 ${m[2]!.replace(/,/g, "")} ${a[1]}` : null; }],
  [new RegExp(`^Will (.+?) be the largest company in the world by market cap on ${M} (\\d+)\\?$`), (m) => `${monthOf(m[2]!)} 月 ${m[3]} 日全球市值第一是${COMPANY[m[1]!] ?? ` ${m[1]}`}`],
  [new RegExp(`^Will the (.+?)['’]s ${M} (\\d{4})[–-]${M} (\\d{4}) unemployment rate be ([\\d.]+%)\\?$`), (m) => { const c = COUNTRY[m[1]!]; return c ? `${c} ${m[3]} 年 ${monthOf(m[2]!)} 月至 ${m[5] === m[3] ? "" : `${m[5]} 年 `}${monthOf(m[4]!)} 月失业率为 ${m[6]}` : null; }],
];
/** 预测市场的合约标题都是英文，写法很固定：认得的按模板写成中文；认不出的回 null，页面照旧摆原文（不猜、不用 AI 翻） */
export function contractText(title: string): string | null {
  for (const [re, to] of TITLE_RULES) { const m = re.exec(title.trim()); if (m) return to(m); }
  return null;
}

/** 取数层的读法护栏带 Markdown 加粗（**…**），界面是纯文本，去掉星号、不改字 */
export function plainGuide(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*\*/g, "");
}
