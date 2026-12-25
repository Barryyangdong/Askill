/**
 * AI 复盘 / 周报一段正文的「先结论、后依据」拆法。
 *
 * 2026-12-07 起提示词要求每段第一行写「结论:」,汇总段写「定性:」「要点:」「回看:」「自选:」「存疑:」几行(prompts/finance/review/)。
 * 页面拿这几行做层级:汇总的定性是整份复盘的标题,各分项的结论是折叠行上的那一句;正文收在展开里。
 * 旧版(没有这几行)从第一句话里取一个短结论,正文原样保留,不改写、不丢字。
 */

import { zhText } from "../lib/zhText.ts";

export interface StageDigest {
  /** 一句话结论(汇总段是定性);可能带证据编号,页面照常换成可点开的数 */
  headline: string;
  /** 汇总段的要点(最多几条由提示词管,这里不截) */
  points: string[];
  /** 存疑:分项矛盾或证据撑不住的地方;写「无」时为空 */
  doubt: string;
  /** 周报汇总的「看点:」行(下周要看什么,带前提的条件) */
  watch: string[];
  /** 日报汇总的「回看:」:昨天写的明日验证今天对上了几条、错在哪;写「无」时为空 */
  recap: string;
  /** 日报汇总的「自选:」:自选股今天出现在哪(只有自选,不含持仓);写「无」时为空 */
  mine: string;
  /** 去掉上面几行后的正文 */
  body: string;
  /** 结论是从正文第一句取的(旧版):正文没去掉它 */
  derived: boolean;
}

const LINE = /^(?:[-*•·]\s*)?(?:\*\*)?(定性|结论|要点|存疑|矛盾|看点|回看|自选)(?:\*\*)?\s*(?:\d+\s*)?[:：]\s*(.*)$/;
const NONE = /^(无|没有|暂无|无明显矛盾|未见矛盾)[。.]?$/;
const EV = /\[(?:\s*ev-[0-9a-f]{6,}\s*[,，、]?\s*)+\]/g;
/** 结论开头的复盘日(「2026-12-04赚钱效应弱」):标题旁边已经写了日期 */
const LEAD_DATE = /^\d{4}-\d{2}-\d{2}\s*[,，、:：]?\s*/;
const HEADLINE_MAX = 40;

/** 旧版没有「结论:」行:取第一句;句子里早早有冒号的(「赚钱效应弱：…」)取冒号前那半句 */
export function leadSentence(text: string): string {
  const first = text.trim().split(/\n/)[0] ?? "";
  const plain = prettyAmounts(first.replace(EV, "")).replace(LEAD_DATE, "");
  const colon = plain.search(/[：:]/);
  const end = plain.search(/[。；;！!？?]/);
  let s = colon > 0 && colon <= HEADLINE_MAX && (end < 0 || colon < end) ? plain.slice(0, colon) : end > 0 ? plain.slice(0, end) : plain;
  s = s.trim();
  return s.length > HEADLINE_MAX ? `${s.slice(0, HEADLINE_MAX)}…` : s;
}

export function digestStage(text: string): StageDigest {
  let headline = "";
  const points: string[] = [];
  const doubts: string[] = [];
  const watch: string[] = [];
  const recap: string[] = [];
  const mine: string[] = [];
  const rest: string[] = [];
  for (const raw of text.split(/\n/)) {
    const line = raw.trim();
    const m = LINE.exec(line);
    if (!m) { rest.push(raw); continue; }
    const [, tag, value] = m;
    const v = (value ?? "").trim();
    if (tag === "定性" || tag === "结论") { if (!headline) headline = v.replace(LEAD_DATE, ""); else if (v) rest.push(v); }
    else if (tag === "要点") { if (v) points.push(v); }
    else if (tag === "看点") { if (v) watch.push(v); }
    else if (tag === "回看") { if (v && !NONE.test(v)) recap.push(v); }
    else if (tag === "自选") { if (v && !NONE.test(v)) mine.push(v); }
    else if (v && !NONE.test(v)) doubts.push(v);
  }
  const body = rest.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const common = { points, doubt: doubts.join(" "), watch, recap: recap.join(" "), mine: mine.join(" "), body };
  if (headline) return { headline, ...common, derived: false };
  return { headline: leadSentence(text), ...common, derived: true };
}

/** 去掉证据编号 */
export const stripCites = (text: string): string => text.replace(EV, "").replace(/\s+([，。；,;])/g, "$1").trim();

/**
 * 大额金额换成万亿 / 亿写(只改显示,不改存的原文):「2023260682391.95元」→「2.02万亿元」,「53267.5万元」→「5.33亿元」。
 * 新提示词已要求模型这么写;旧版和偶尔没照做的,页面上照样读得懂。原值在悬停的依据行里。
 */
export function prettyAmounts(text: string): string {
  const fix = (n: number) => n >= 1e12 ? `${(n / 1e12).toFixed(2)}万亿元` : `${(n / 1e8).toFixed(2)}亿元`;
  return text
    .replace(/(-?\d{9,}(?:\.\d+)?)\s*元/g, (m, x: string) => { const n = Number(x); return Number.isFinite(n) && Math.abs(n) >= 1e8 ? (n < 0 ? "-" : "") + fix(Math.abs(n)) : m; })
    .replace(/(-?\d{5,}(?:\.\d+)?)\s*万元/g, (m, x: string) => { const n = Number(x) * 1e4; return Number.isFinite(n) && Math.abs(n) >= 1e8 ? (n < 0 ? "-" : "") + fix(Math.abs(n)) : m; });
}

/** 建议理由、摘录的结论这类短句:只要意思,出处在核对明细里。编号去掉,大额金额和标点按页面的写法 */
export const plainLine = (text: string): string => zhText(prettyAmounts(stripCites(text)));
