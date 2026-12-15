/**
 * 多空辩论的展示模型：把后端的场次状态、或者一份归档（新的带结构化结论，老的只有正文）整理成结果页要用的样子。
 *
 * 原则：
 * - 结构化结论有就用它（后端已逐条核过证据编号、数字和红线）；没有就从正文尽力还原 —— 结论一句话取综合判断首句，
 *   交锋两栏退成多方 / 空方最终立场的正文。老归档、解析失败的场次都走这条路，不能白屏。
 * - 给人看的地方不出现取数端点名、字段名、证据编号：资料缺口翻成人话，证据编号换成小号序号。
 * - 只整理、不判断：倾向、论点下场都来自模型的结构化结论或正文里的原话，这里不另作推断。
 */
import type { DebateNumberAudit, DebateStage as BackendStage, DebateState } from "./backend.ts";

export type Lean = "strong_pro" | "pro" | "split" | "con" | "strong_con" | "insufficient";
export type Side = "pro" | "con";

export interface VerdictPoint { title: string; basis: string; status: "stands" | "revised" | "refuted"; rebuttal?: string; ev: string[] }
export interface VerdictFact { text: string; ev: string[] }
export interface VerdictNumber { value: string; label: string; favors: Side | "neutral"; ev: string[] }
export interface VerdictWatch { what: string; metric: string; threshold: string; favors: Side | "neutral"; ev: string[] }
export interface DebateVerdict {
  lean: Lean; confidence: "low" | "medium" | "high"; headline: string;
  holds_if: string[]; breaks_if: string[];
  pro: VerdictPoint[]; con: VerdictPoint[]; agreed: VerdictFact[];
  numbers: VerdictNumber[]; watch: VerdictWatch[]; gaps: string[];
}
export interface EvidenceMeta { script?: string; field: string; value?: string; period?: string; source?: string; as_of?: string }
export interface DebateSourceState { name: string; status: "ok" | "partial" | "failed" }

/** 五档倾向：落点 0（明显偏多）… 4（明显偏空）；证据不足落在正中，另画成空心 */
export const LEANS: { key: Lean; label: string; pos: number }[] = [
  { key: "strong_pro", label: "明显偏多", pos: 0 },
  { key: "pro", label: "偏多", pos: 1 },
  { key: "split", label: "分歧", pos: 2 },
  { key: "con", label: "偏空", pos: 3 },
  { key: "strong_con", label: "明显偏空", pos: 4 },
  { key: "insufficient", label: "证据不足", pos: 2 },
];
export const leanOf = (lean: Lean | null | undefined) => LEANS.find(l => l.key === lean) ?? null;
/**
 * 倾向说的是哪一方论据更站得住，不是买卖意见：大字写成这句。
 * 把握低时语气放轻（「略占优」），不说「更站得住」—— 大字和下面的「把握低」不能打架。
 */
export function leanSentence(lean: Lean | null, confidence?: "low" | "medium" | "high"): string {
  if (confidence === "low") {
    if (lean === "pro" || lean === "strong_pro") return "多方论据略占优";
    if (lean === "con" || lean === "strong_con") return "空方论据略占优";
  }
  switch (lean) {
    case "strong_pro": return "多方论据明显更站得住";
    case "pro": return "多方论据目前更站得住";
    case "split": return "双方各有站得住的论据";
    case "con": return "空方论据目前更站得住";
    case "strong_con": return "空方论据明显更站得住";
    case "insufficient": return "资料不够，分不出哪方更站得住";
    default: return "这场辩论没有给出明确倾向";
  }
}
/**
 * 一句话结论放在大字下面时只留理由：模型按「哪方论据……，理由」写的，开头那半句和大字是一回事，去掉；
 * 没按这个句式写的原样给。
 */
export function headlineReason(headline: string): string {
  const h = headline.trim();
  const m = /^(?:多方|空方|双方|资料不够)[^，,。；;]{0,16}?(?:站得住|占优|论点|更强|更弱|分不出[^，,。；;]*)[，,：:]\s*(.+)$/.exec(h);
  return m ? m[1]!.trim() : h;
}
export const leanSide = (lean: Lean | null): Side | null => (lean === "pro" || lean === "strong_pro" ? "pro" : lean === "con" || lean === "strong_con" ? "con" : null);
export const CONFIDENCE_LABEL = { low: "把握低", medium: "把握中等", high: "把握较高" } as const;

export const STAGE_LABELS: Record<string, string> = {
  bull: "多方立论", bear: "空方立论", bull_rebut: "多方质询", bear_rebut: "空方质询",
  bull_reply: "多方回应与修正", bear_reply: "空方回应与修正", referee: "综合判断",
};
const LABEL_TO_ID: Record<string, string> = { ...Object.fromEntries(Object.entries(STAGE_LABELS).map(([k, v]) => [v, k])), 裁判: "referee", 综合判断与后续观察: "referee" };

// ── 资料来源、缺口翻成人话 ───────────────────────────────────────────────

export const SOURCE_NAMES: Record<string, string> = {
  tx_quote: "实时行情", fetch_profile: "公司资料", fetch_financials: "财务数据", indicators_cn: "技术指标",
  cninfo_announcements: "公告列表", fetch_announcements: "公告列表", em_market_breadth: "市场涨跌家数", em_stock_news: "个股新闻",
  em_concept_blocks: "所属板块", exa_market_voice: "公开检索线索", sina_stock_news: "新浪个股新闻", document_text: "公告正文",
  shortline_stock: "短线档案·个股", shortline_theme: "短线档案·题材位置", shortline_dragon: "短线档案·龙虎榜", shortline_market: "短线档案·大环境",
};
const sourceName = (id: string) => SOURCE_NAMES[id.trim()] ?? "一类资料";
/**
 * 公告标题缩短：去掉开头的公司全称和「关于」、结尾的「的公告」和括号里的文号；还长就保留开头和结尾的报告类别
 * （「拟股权转让事宜涉及的…资产评估报告」），不把类别截掉
 */
const shortTitle = (t: string) => {
  const s = t.replace(/^[\u4e00-\u9fa5]{2,20}?(?:股份有限公司|有限责任公司|有限公司)(?=.)/, "").replace(/^关于/, "").replace(/的公告$/, "").replace(/[（(][^（）()]*[）)]?$/, "").trim();
  if (s.length <= 18) return s;
  const kind = /(?:资产)?(?:评估|审计|法律意见|核查意见|可行性研究)?(?:报告|意见书|说明书|公告)$/.exec(s)?.[0] ?? "";
  if (!kind || kind.length >= 10) return `${s.slice(0, 18)}…`;
  // 前半截在「涉及」「关于」处断开，不留半个词
  let head = s.slice(0, 17 - kind.length);
  const cut = head.search(/涉及|关于/);
  if (cut >= 4) head = head.slice(0, cut);
  return `${head}…${kind}`;
};

/** 一条资料缺口的人话。说不清的返回 null（不把原文糊到页面上） */
/** 短线档案缺口括号里的原因：夹英文报错的不上屏 */
function shortReason(why: string | undefined): string {
  if (!why || /[a-z]{4,}/i.test(why)) return "";
  return why;
}

export function humanGap(gap: string): string | null {
  const g = gap.trim();
  if (!g) return null;
  let m = /^([a-z_][a-z0-9_]*)[:：]\s*(partial|failed|error|empty|stale|取数失败)/i.exec(g);
  if (m) return m[2] === "partial" ? `${sourceName(m[1]!)}只取到一部分` : `${sourceName(m[1]!)}没取到`;
  m = /^([a-z_][a-z0-9_]*)：主来源未完成，本轮使用 ([a-z_][a-z0-9_]*) 的公开检索线索/.exec(g);
  if (m) return `${sourceName(m[1]!)}的主来源没取到，改用公开检索线索补了一些（不等于核实过的事实）`;
  m = /^([a-z_][a-z0-9_]*)：主来源未完成，本轮改用备用来源 ([a-z_][a-z0-9_]*)/.exec(g);
  if (m) return `${sourceName(m[1]!)}的主来源没取到，改用${sourceName(m[2]!)}补上（媒体标题，不等于核实过的事实）`;
  m = /^([a-z_][a-z0-9_]*)：备用(?:检索|来源)(未返回可用线索|未返回可用条目|未完成)/.exec(g);
  if (m) return `${sourceName(m[1]!)}也没取到`;
  if (/^资料包按来源限额压缩/.test(g)) return "资料较多，每类来源按限额压缩过，省略的部分没进这场辩论";
  m = /^质询关键词补查：(.+?)；/.exec(g);
  if (m) return `质询之后按「${m[1]}」补查了公告正文，只补进实际读到的片段`;
  if (/^质询关键词补查未完成/.test(g)) return "质询之后的公告补查没做成";
  if (/^未找到符合本轮条件的可读正文附件/.test(g)) return "没找到能读的公告正文附件";
  m = /^(.+?)：正文未读到（(.+?)）/.exec(g);
  if (m) {
    const size = /文档超过 8MB（(约 \d+MB)）/.exec(g)?.[1];
    return /按页读取也没成|8\s*MB|太大|超过/.test(m[2]!) ? `「${shortTitle(m[1]!)}」文件太大${size ? `（${size}）` : ""}，没读正文` : `「${shortTitle(m[1]!)}」正文没读到`;
  }
  m = /^(.+?)：正文只读了第 (\d+) 页到第 (\d+) 页（全文 (\d+) 页/.exec(g);
  if (m) return `「${shortTitle(m[1]!)}」只读了第 ${m[2]}–${m[3]} 页（全文 ${m[4]} 页）`;
  m = /^(.+?)：正文较长，只摘了一段/.exec(g);
  if (m) return `「${shortTitle(m[1]!)}」正文较长，只摘了一段`;
  // 老归档的写法
  m = /^(.+?)：正文仅提取部分页面或片段/.exec(g);
  if (m) return `「${shortTitle(m[1]!)}」只读了部分页面`;
  // 短线档案的缺口本来就是人话；括号里的原因夹了英文报错的就不上屏
  m = /^短线档案：(.+?)(（[^（）]*）)?$/.exec(g);
  if (m) return `短线档案：${m[1]}${shortReason(m[2])}`;
  // 剩下的：有英文标识的不上屏，纯中文的照原样（已经是人话）
  return /[a-z]+_[a-z_]+|[a-z]{4,}/i.test(g) ? null : g.length > 60 ? `${g.slice(0, 60)}…` : g;
}

// ── 正文的整理 ───────────────────────────────────────────────────────────

/** 去掉正文末尾的结构化代码块（实时预览时它还没写完） */
export function stripVerdictBlock(text: string): string {
  const i = text.search(/(^|\n)[ \t]*```[ \t]*(verdict|json)/i);
  return (i < 0 ? text : text.slice(0, i)).trim();
}

const LEAN_WORDS: [RegExp, Lean][] = [
  [/明显偏多/, "strong_pro"], [/明显偏空/, "strong_con"], [/偏多/, "pro"], [/偏空/, "con"], [/分歧/, "split"], [/证据不足/, "insufficient"],
];
/** 老归档：从「倾向：偏空，……」读出倾向 */
export function leanFromProse(text: string): Lean | null {
  const m = /倾向[:：]\s*\**\s*([^\s，,。；;*]{2,6})/.exec(text);
  if (!m) return null;
  for (const [re, lean] of LEAN_WORDS) if (re.test(m[1]!)) return lean;
  return null;
}
/** 去掉正文里的证据编号（连同前面的空格），给只显示纯文字的地方用 */
export function dropCites(text: string): string {
  return text.replace(/\s*(?:\[[^\]]*(?:ev|calc)-[^\]]*\]|【[^】]*(?:ev|calc)-[^】]*】|〔[^〕]*(?:ev|calc)-[^〕]*〕)/g, "")
    .replace(/\s+([，。；：、！？）])/g, "$1");
}
/** 老格式综合判断里那些只讲适用范围的分句（仅适用于……、条件性判断），不当一句话结论 */
const HEDGE = /仅适用于|条件性判断|不构成|仅供参考|报告期不同/;
/** 老归档的一句话：综合判断里第一个说到实质的分句，去掉「倾向：xx，」的开头和只讲范围的限定语 */
export function headlineFromProse(text: string): string {
  const body = dropCites(text.replace(/^#+\s.*$/gm, "")).replace(/^倾向[:：]\s*[^，,。]{2,6}[，,。]?\s*/m, "").trim();
  const sentences = body.split(/(?<=[。！？\n])/).map(x => x.trim().replace(/[。！？]$/, "")).filter(Boolean);
  for (const sentence of sentences) {
    // 一句里按分号、逗号拆开，跳过只讲范围的分句；「核心矛盾是……」这类直接取后半
    const clauses = sentence.split(/[；;]/).map(c => c.trim()).filter(c => c && !HEDGE.test(c));
    const pick = clauses.map(c => c.replace(/^(?:核心矛盾|核心分歧|主要矛盾)(?:是|在于)[:：]?/, "").split(/，(?:成立条件|失效条件|作废条件)/)[0]!.trim()).find(c => c.length >= 6);
    if (pick) return pick.length > 60 ? `${pick.slice(0, 59)}…` : pick;
  }
  return "";
}

/** 老归档：正文里写到的「成立条件」「失效条件」 */
export function conditionsFromProse(text: string): { holds: string[]; breaks: string[] } {
  const pick = (re: RegExp) => { const m = re.exec(text); const s = m?.[1]?.trim().replace(/[，,]$/, ""); return s ? [s.length > 50 ? `${s.slice(0, 49)}…` : s] : []; };
  return { holds: pick(/成立条件(?:是|为)?[:：]?\s*([^。；;，,\n]+(?:[，,](?!失效|作废)[^。；;，,\n]+)*)/), breaks: pick(/(?:失效|作废)条件(?:是|为)?[:：]?\s*([^。；;\n]+)/) };
}
/** 老归档：「后续观察」一节里的条目 */
export function watchFromProse(text: string): VerdictWatch[] {
  const m = /^##\s*(?:后续观察|接下来看什么)\s*$/m.exec(text);
  if (!m) return [];
  const rest = text.slice(m.index + m[0].length);
  const end = rest.search(/^##\s/m);
  return (end < 0 ? rest : rest.slice(0, end)).split(/\r?\n/).map(l => /^\s*(?:[-*•]|\d[.、)])\s*(.+)$/.exec(l)?.[1]?.trim() ?? "").filter(Boolean).slice(0, 4)
    .map(what => ({ what, metric: "", threshold: "", favors: "neutral" as const, ev: [] }));
}

export interface OpeningPoint { n: number; title: string; basis: string }
/** 立论里的编号论点：「1. **短标题**：依据」。没按格式写的返回空数组 */
export function openingPoints(text: string): OpeningPoint[] {
  const body = stripVerdictBlock(text);
  const at = body.search(/核心论点/);
  const scope = at >= 0 ? body.slice(at) : body;
  const out: OpeningPoint[] = [];
  for (const line of scope.split(/\r?\n/)) {
    if (out.length && /^#{1,4}\s|^\*\*[^*]+\*\*\s*$|^(最强反证|向对方提出的问题)/.test(line.trim())) break;
    const m = /^\s*(\d)[.、)）]\s*(?:\*\*(.+?)\*\*|([^：:]{2,16}))\s*[：:]\s*(.+)$/.exec(line);
    if (m) out.push({ n: Number(m[1]), title: (m[2] ?? m[3] ?? "").trim(), basis: m[4]!.trim() });
  }
  return out.slice(0, 4);
}
export interface Challenge { target: number; title?: string; text: string }
/** 质询里「针对对方第 N 条「标题」：……」 */
export function challengeOf(text: string): Challenge | null {
  const m = /针对对方第\s*(\d)\s*条(?:「([^」]+)」)?[：:]?\s*([^\n]*)/.exec(stripVerdictBlock(text));
  return m ? { target: Number(m[1]), ...(m[2] ? { title: m[2] } : {}), text: m[3]!.trim() } : null;
}
export interface SelfChange { n: number; title?: string; change: "维持" | "缩小" | "撤回"; why: string }
/** 质询 / 回应里「我方第 N 条「标题」：维持 / 缩小 / 撤回——理由」 */
export function selfChanges(text: string): SelfChange[] {
  const out: SelfChange[] = [];
  for (const m of stripVerdictBlock(text).matchAll(/我方第\s*(\d)\s*条(?:「([^」]+)」)?[：:]\s*(维持|缩小|撤回)\s*[—\-－–:：，,]*\s*([^\n]*)/g)) {
    out.push({ n: Number(m[1]), ...(m[2] ? { title: m[2] } : {}), change: m[3] as SelfChange["change"], why: m[4]!.trim() });
  }
  return out;
}

// ── 引用序号 ─────────────────────────────────────────────────────────────

/** 同一条证据同一个序号：按在页面上出现的先后编号 */
export class CitationIndex {
  private order: string[] = [];
  readonly meta: Record<string, EvidenceMeta>;
  constructor(meta: Record<string, EvidenceMeta> = {}) { this.meta = meta; }
  number(id: string): number {
    let i = this.order.indexOf(id);
    if (i < 0) { this.order.push(id); i = this.order.length - 1; }
    return i + 1;
  }
  /** 先把一段文字里出现的编号登记上（决定序号顺序） */
  scan(text: string): void { for (const m of text.matchAll(/\bev-[A-Za-z0-9_-]+\b/g)) this.number(m[0]); }
}

const FIELD_NAMES: Record<string, string> = {
  price: "现价", pb: "市净率", pe_ttm: "滚动市盈率", pe_static: "静态市盈率", market_cap: "总市值", turnover_rate: "换手率", turnover_amount: "成交额",
  volume_ratio: "量比", change_pct: "涨跌幅", last_close: "前收盘价", limit_down_price: "跌停价", limit_up_price: "涨停价", quote_time: "行情时间",
  ind_close: "收盘价", ind_ma5: "5 日均线", ind_ma10: "10 日均线", ind_ma20: "20 日均线", ind_ma60: "60 日均线", ind_rsi6: "RSI6", ind_rsi12: "RSI12",
  ind_macd_dif: "MACD DIF", ind_macd_dea: "MACD DEA", ind_macd_hist: "MACD 柱", ind_kdj_k: "KDJ K", ind_kdj_d: "KDJ D",
  eps_basic_cum: "累计每股收益", net_profit: "归母净利润", revenue: "营业收入", announcement_title: "公告", document_excerpt: "公告正文摘录",
  news_title: "新闻", concept: "所属板块", up_count: "上涨家数", down_count: "下跌家数",
};
export const fieldName = (f: string) => FIELD_NAMES[f] ?? (/^[a-z0-9_]+$/i.test(f) ? "数据" : f);
const SOURCE_LABELS: Record<string, string> = { tencent: "腾讯行情", eastmoney: "东方财富", cninfo: "巨潮资讯", baostock: "证券宝", exa: "公开网页检索", sina: "新浪财经" };
/** 引用悬停卡上的三行：是什么、所属期、来源 */
export function evidenceCard(meta: EvidenceMeta | undefined): { title: string; detail: string } | null {
  if (!meta) return null;
  const name = fieldName(meta.field);
  const value = meta.value && meta.value.length > 60 ? `${meta.value.slice(0, 60)}…` : meta.value;
  const title = value ? (/^(公告|新闻|公告正文摘录)$/.test(name) ? `${name}：${value}` : `${name} ${value}`) : name;
  const src = meta.source ? SOURCE_LABELS[meta.source.toLowerCase()] ?? (/^[a-z_]+$/i.test(meta.source) ? "" : meta.source) : (meta.script ? SOURCE_NAMES[meta.script] ?? "" : "");
  const period = meta.period && meta.period !== "unknown" ? meta.period.slice(0, 10) : "";
  return { title, detail: [period && `所属 ${period}`, src].filter(Boolean).join(" · ") };
}

// ── 可信度 ───────────────────────────────────────────────────────────────

export interface UnsourcedNumber { raw: string; stage: string }
export interface Credibility {
  /** 用了几类资料、几类没取全（老场次没有来源清单时为 null） */
  sources: { total: number; short: number; list: { name: string; status: DebateSourceState["status"] }[] } | null;
  gaps: string[];
  notes: string[];
  numbers: { total: number; bound: number; derived: number; loose: number; unsourced: UnsourcedNumber[]; badMath: { raw: string; recomputed: number; percent: boolean; stage: string }[] };
}
/** 来源清单：换了备用来源取到的那类算取到了（老记录里记成「只取到一部分」） */
function sourcesOf(sources: DebateSourceState[], recovered: Set<string>): NonNullable<Credibility["sources"]> {
  const list = sources.map(s => ({ name: sourceName(s.name), status: recovered.has(s.name) && s.status === "partial" ? "ok" as const : s.status }));
  return { total: list.length, short: list.filter(s => s.status !== "ok").length, list };
}
function credibilityOf(stages: ViewStage[], sources: DebateSourceState[] | undefined, gaps: string[], notes: string[]): Credibility {
  const n = { total: 0, bound: 0, derived: 0, loose: 0, unsourced: [] as UnsourcedNumber[], badMath: [] as Credibility["numbers"]["badMath"] };
  for (const s of stages) {
    const a = s.audit;
    if (!a) continue;
    n.total += a.total; n.bound += a.bound; n.derived += a.derived; n.loose += a.loose;
    for (const raw of a.unsourced ?? []) if (!/^(-?700|2e0)$/.test(raw)) n.unsourced.push({ raw, stage: s.label });
    for (const b of a.badMath) n.badMath.push({ raw: b.raw, recomputed: b.recomputed, percent: b.percent, stage: s.label });
  }
  // 主来源没取到、改用备用来源取到了：这类资料就是取到了，「没取到」和「改用备用来源」两句都不算缺口（老记录里两句都有）
  const recovered = new Set(gaps.flatMap(g => { const m = /^([a-z_][a-z0-9_]*)：主来源未完成，本轮改用备用来源 [a-z_][a-z0-9_]*/.exec(g.trim()); return m ? [m[1]!] : []; }));
  const kept = gaps.filter(g => { const m = /^([a-z_][a-z0-9_]*)(?:[:：])/.exec(g.trim()); return !(m && recovered.has(m[1]!)); });
  const all = [...new Set(kept.map(humanGap).filter((x): x is string => !!x))];
  // 同一件事说了两遍（「个股新闻没取到」和「个股新闻没取到，只用了公开检索线索」）只留说得全的那句
  const core = (x: string) => x.replace(/[，,。；;（(].*$/, "");
  const human = all.filter((g, i) => !all.some((o, j) => j !== i && (o.length > g.length || (o.length === g.length && j < i)) && (o.includes(g) || core(o) === core(g))));
  return {
    sources: sources?.length ? sourcesOf(sources, recovered) : null,
    gaps: human, notes, numbers: n,
  };
}

// ── 整理成结果页 ─────────────────────────────────────────────────────────

export interface ViewStage {
  id: string; label: string; text: string; status: BackendStage["status"];
  audit?: DebateNumberAudit; error?: string; started_at?: string; finished_at?: string;
}
export interface DebateView {
  session?:string;
  symbol: string;
  asOf?: string;
  /** 结构化结论（核过的）；null = 没有，下面的字段是从正文还原的 */
  verdict: DebateVerdict | null;
  lean: Lean | null;
  confidence?: DebateVerdict["confidence"];
  headline: string;
  holdsIf: string[];
  breaksIf: string[];
  pro: VerdictPoint[];
  con: VerdictPoint[];
  agreed: VerdictFact[];
  numbers: VerdictNumber[];
  watch: VerdictWatch[];
  /** 没有结构化结论时，两栏放多方 / 空方最终立场的正文 */
  fallbackStance: { pro: ViewStage | null; con: ViewStage | null };
  referee: ViewStage | null;
  stages: ViewStage[];
  evidence: Record<string, EvidenceMeta>;
  credibility: Credibility;
  /** 环节数、总用时 */
  elapsedMs: number | null;
  outcome: DebateState["outcome"];
}

const lastDone = (stages: ViewStage[], ids: string[]) => ids.map(id => stages.find(s => s.id === id && s.status === "done" && s.text.trim())).find(Boolean) ?? null;

export interface DebateSnapshot {
  id?:string;
  symbol: string; stages: ViewStage[]; gaps: string[]; outcome: DebateState["outcome"];
  as_of?: string; sources?: DebateSourceState[]; verdict?: DebateVerdict | null; verdict_notes?: string[]; evidence?: Record<string, EvidenceMeta>;
}

export function buildDebateView(s: DebateSnapshot): DebateView {
  const stages = s.stages.map(x => ({ ...x, text: x.id === "referee" ? stripVerdictBlock(x.text) : x.text }));
  const referee = stages.find(x => x.id === "referee") ?? null;
  const refText = referee?.status === "done" ? referee.text : "";
  const v = s.verdict ?? null;
  const notes = [...(s.verdict_notes ?? [])];
  if (!v && refText && s.verdict === undefined && !notes.length) notes.push("这份记录没有结构化结论，下面按原文整理");
  const starts = stages.map(x => (x.started_at ? Date.parse(x.started_at) : NaN)).filter(Number.isFinite);
  const ends = stages.map(x => (x.finished_at ? Date.parse(x.finished_at) : NaN)).filter(Number.isFinite);
  const lean = v?.lean ?? leanFromProse(refText);
  const cond = v ? null : conditionsFromProse(refText);
  return {
    symbol: s.symbol,
    ...(s.id ? {session:s.id} : {}),
    ...(s.as_of ? { asOf: s.as_of } : {}),
    verdict: v,
    lean,
    ...(v ? { confidence: v.confidence } : {}),
    headline: v?.headline || headlineFromProse(refText),
    holdsIf: v?.holds_if ?? cond?.holds ?? [],
    breaksIf: v?.breaks_if ?? cond?.breaks ?? [],
    pro: v?.pro ?? [],
    con: v?.con ?? [],
    agreed: v?.agreed ?? [],
    numbers: v?.numbers ?? [],
    watch: (v?.watch ?? watchFromProse(refText)).map(w=>({...w, favors:w.favors==="pro"||w.favors==="con"?w.favors:"neutral"})),
    fallbackStance: { pro: lastDone(stages, ["bull_reply", "bull_rebut", "bull"]), con: lastDone(stages, ["bear_reply", "bear_rebut", "bear"]) },
    referee,
    stages,
    evidence: s.evidence ?? {},
    credibility: credibilityOf(stages, s.sources, [...(s.gaps ?? []), ...(v?.gaps ?? []).filter(g => !(s.gaps ?? []).includes(g))], notes),
    elapsedMs: starts.length && ends.length ? Math.max(...ends) - Math.min(...starts) : null,
    outcome: s.outcome,
  };
}

export const viewFromState = (state: DebateState) => buildDebateView(state as DebateSnapshot);

export const elapsedText = (ms: number) => `${Math.floor(Math.max(0, ms) / 60000)}:${String(Math.floor(Math.max(0, ms) / 1000) % 60).padStart(2, "0")}`;

// ── 归档（研究记录里的一份）──────────────────────────────────────────────

interface ArchiveData { version?: number; outcome?: DebateState["outcome"]; as_of?: string; sources?: DebateSourceState[]; verdict?: DebateVerdict | null; verdict_notes?: string[]; evidence?: Record<string, EvidenceMeta>; stages?: { id: string; started_at?: string; finished_at?: string }[] }

/** 归档末尾的数据注释（新归档才有） */
export function archiveData(body: string): ArchiveData | null {
  const m = /<!-- debate-data:(\{.*\}) -->/.exec(body);
  if (!m) return null;
  try { return JSON.parse(m[1]!) as ArchiveData; } catch { return null; }
}

const AUDIT_LINE = /^数字\s*(\d+)\s*个\s*·\s*来源吻合\s*(\d+)\s*·\s*自算通过\s*(\d+)\s*·\s*待核对\s*(\d+)/;
/** 一份归档正文 → 结果页。老归档没有数据注释：按正文尽力还原 */
export function snapshotFromArchive(symbol: string, body: string): DebateSnapshot {
  const data = archiveData(body);
  const clean = body.replace(/<!--[\s\S]*?-->/g, "");
  const lines = clean.split(/\r?\n/);
  const gaps: string[] = [];
  const stages: ViewStage[] = [];
  let cur: ViewStage | null = null;
  let inAudit = false;
  let status: DebateState["outcome"] = "completed";
  for (const line of lines) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    const id = h ? LABEL_TO_ID[h[1]!] : undefined;
    if (h && id && !stages.some(s => s.id === id)) {
      cur = { id, label: STAGE_LABELS[id] ?? h[1]!, text: "", status: "done" };
      stages.push(cur); inAudit = false; continue;
    }
    if (!cur) {
      if (/^状态：(部分完成|已中止|未完成)/.test(line)) status = line.includes("部分") ? "completed_with_errors" : line.includes("中止") ? "cancelled" : "failed";
      else if (line.trim() && !/^#\s|^状态：|^共同资料：/.test(line)) gaps.push(line.trim());
      continue;
    }
    if (/^###\s*数字复核/.test(line)) { inAudit = true; cur.audit = { total: 0, bound: 0, derived: 0, loose: 0, badMath: [] }; continue; }
    if (/^---\s*$/.test(line)) { cur = null; inAudit = false; continue; }
    if (inAudit && cur.audit) {
      const a = AUDIT_LINE.exec(line.trim());
      if (a) Object.assign(cur.audit, { total: +a[1]!, bound: +a[2]!, derived: +a[3]!, loose: +a[4]! });
      const u = /^- 待核对的数字：(.+)$/.exec(line.trim());
      if (u) cur.audit.unsourced = u[1]!.split("、").map(x => x.trim()).filter(Boolean);
      const b = /^- 算式：(.+?)；重算结果：(-?[\d.]+)(%?)/.exec(line.trim());
      if (b) cur.audit.badMath.push({ raw: b[1]!, stated: NaN, recomputed: Number(b[2]), percent: b[3] === "%" });
      continue;
    }
    if (/^- 未完成：/.test(line)) continue;
    cur.text += `${line}\n`;
  }
  for (const s of stages) {
    s.text = s.text.trim();
    const t = data?.stages?.find(x => x.id === s.id);
    if (t?.started_at) s.started_at = t.started_at;
    if (t?.finished_at) s.finished_at = t.finished_at;
  }
  // 归档按「综合判断在前」写；页面按辩论顺序排
  const order = Object.keys(STAGE_LABELS);
  stages.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return {
    symbol, stages, gaps, outcome: data?.outcome ?? status,
    id: /<!-- run:([A-Za-z0-9][A-Za-z0-9._-]{0,63}) -->\s*$/.exec(body)?.[1],
    ...(data?.as_of ? { as_of: data.as_of } : {}),
    ...(data?.sources ? { sources: data.sources } : {}),
    ...(data && data.verdict !== undefined ? { verdict: data.verdict, verdict_notes: data.verdict_notes ?? [] } : {}),
    ...(data?.evidence ? { evidence: data.evidence } : {}),
  };
}

/** 历史列表的一行：倾向、一句话 */
export function archiveSummary(body: string): { lean: Lean | null; headline: string } {
  const data = archiveData(body);
  if (data?.verdict) return { lean: data.verdict.lean, headline: data.verdict.headline || headlineFromProse(refereeOf(body)) };
  const ref = refereeOf(body);
  return { lean: leanFromProse(ref), headline: headlineFromProse(ref) };
}
function refereeOf(body: string): string {
  const m = /^## (?:综合判断|裁判)[ \t]*\r?\n/m.exec(body);
  return m ? body.slice(m.index + m[0].length).split(/\r?\n### 数字复核|\r?\n---/)[0]!.trim() : "";
}

// ── 进行中 ───────────────────────────────────────────────────────────────

export const PHASES = [
  { key: "prepare", label: "准备资料", stages: [] as string[] },
  { key: "open", label: "立论", stages: ["bull", "bear"] },
  { key: "rebut", label: "互相质询", stages: ["bull_rebut", "bear_rebut"] },
  { key: "reply", label: "回应与修正", stages: ["bull_reply", "bear_reply"] },
  { key: "referee", label: "综合判断", stages: ["referee"] },
] as const;

/** 这一场有哪些阶段（快速对照没有质询和回应） */
export function phasesFor(stageIds: string[]) {
  return PHASES.filter(p => p.key === "prepare" || p.stages.some(id => stageIds.includes(id)));
}

/** 正在发生什么：一句话 */
export function liveHeadline(stages: { id: string; status: string; text: string }[], dossierReady: boolean): string {
  if (!dossierReady) return "正在取这只票的行情、财务、公告和新闻，两边会拿同一份资料";
  const st = (id: string) => stages.find(s => s.id === id);
  const running = (id: string) => st(id)?.status === "running";
  if (running("referee")) return "双方说完了，第三方正在判断哪边更站得住";
  const bearRebut = st("bear_rebut"), bullRebut = st("bull_rebut");
  if (running("bull_reply") || running("bear_reply")) return "双方正在回应质询，决定哪条维持、哪条撤回";
  if (bearRebut?.text || bullRebut?.text) {
    const c = challengeOf(bearRebut?.text ?? "") ?? null;
    if (c) return `空方质疑了多方的第 ${c.target} 条${c.title ? `「${c.title}」` : ""}`;
    const d = challengeOf(bullRebut?.text ?? "");
    if (d) return `多方质疑了空方的第 ${d.target} 条${d.title ? `「${d.title}」` : ""}`;
  }
  if (running("bull_rebut") || running("bear_rebut")) return "双方正在互相质询，挑对方最关键的一条";
  if (running("bull") || running("bear")) return "多方、空方正在各自立论，互相看不到对方";
  return "准备下一个环节";
}
