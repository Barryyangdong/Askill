/**
 * 辩论的结构化结论(Core 机制,和垂类无关)。
 *
 * 一句话:综合阶段除了正文,还在末尾交一个 ```verdict 代码块,里面是一份 JSON ——
 * 倾向、一句话结论、成立 / 作废条件、正反两方各自的论点及其下场、双方都认的事实、关键数字、观察点、资料缺口。
 * 页面靠它把结论摆在第一屏、把交锋摆成两栏;没有它,页面只能把正文原样铺开。
 *
 * 🔴 模型交来的东西一律当不可信数据逐条核对,核不过的**丢掉那一条**,不让整份作废:
 *    - 证据编号必须是本场资料包里真有的;编了一个不存在的,整条论点 / 数字 / 观察点丢掉;
 *    - 关键数字必须对得上资料包或写出能重算的算式(和正文同一套三级核对);对不上的不进数字格;
 *    - 每段文字都过同一道产出红线;命中的那条丢掉。
 *    丢了什么都写进 `notes`(人话),页面放在「可信度」里。
 * 🔴 解析失败(没给代码块、JSON 坏了、倾向缺失)返回 verdict = null,调用方退回只用正文,**不让整场失败**。
 * ⚠️ 正反两方在这里叫 pro / con;各垂类在页面上叫什么由垂类自己定。
 */
import { complianceGate } from "./gate.ts";

export const VERDICT_LEANS = ["strong_pro", "pro", "split", "con", "strong_con", "insufficient"] as const;
export type VerdictLean = (typeof VERDICT_LEANS)[number];
export type VerdictSide = "pro" | "con";

export interface VerdictPoint {
  title: string;
  basis: string;
  /** stands = 立住了;revised = 修正后保留;refuted = 被对方驳倒、已撤回 */
  status: "stands" | "revised" | "refuted";
  /** 被什么驳倒 / 为什么修正(status 不是 stands 时才有) */
  rebuttal?: string;
  ev: string[];
}
export interface VerdictFact { text: string; ev: string[] }
export interface VerdictNumber { value: string; label: string; favors: VerdictSide | "neutral"; ev: string[] }
export interface VerdictWatch { what: string; metric: string; threshold: string; favors: VerdictSide; ev: string[] }

export interface DebateVerdict {
  lean: VerdictLean;
  confidence: "low" | "medium" | "high";
  /** 一句话结论,30 字左右 */
  headline: string;
  holds_if: string[];
  breaks_if: string[];
  pro: VerdictPoint[];
  con: VerdictPoint[];
  agreed: VerdictFact[];
  numbers: VerdictNumber[];
  watch: VerdictWatch[];
  /** 资料缺口的人话说明 */
  gaps: string[];
}

export interface VerdictCheck {
  /** 本场资料包里真有的证据编号 */
  ids: readonly string[];
  /**
   * 这段文字里的数字是否都有着落(对得上资料包,或写了算式且重算通过),且至少有一个数字。
   * ev 是这一格引用的证据编号:小整数带量词(数字识别按计数跳过的那种)要和它引用的证据值对上
   */
  numberOk: (text: string, ev: readonly string[]) => boolean;
  /** 垂类补充的量词:汉字数字后面跟着它就算「把读数写成了汉字」(Core 已有亿、万、倍、元、家、只、次、名、百分点等) */
  spelledUnits?: readonly string[];
}

const SPELLED_UNITS = ["亿", "万", "千", "百分点", "倍", "元", "家", "只", "次", "名"];
const CN_DIGIT = "零〇一二两三四五六七八九十百千";
/**
 * 把读数写成汉字的片段(「三点七二亿」「零点七三亿」「两家」),给结构化结论核对用:这样写躲开了数字核对。
 * 只认两种:带「点」的小数;汉字数字紧跟量词。单个「一」后面跟家 / 次 / 只 / 名不算(「一家独大」「一次性」是普通说法)。
 */
export function spelledNumbers(text: string, extraUnits: readonly string[] = []): string[] {
  const units = [...SPELLED_UNITS, ...extraUnits].sort((a, b) => b.length - a.length).map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const re = new RegExp(`[${CN_DIGIT}]+点[${CN_DIGIT}]+(?:${units})?|[${CN_DIGIT}]+(?:${units})`, "g");
  return [...text.matchAll(re)].map((m) => m[0]).filter((x) => !/^一(?:家|次|只|名)$/.test(x));
}

const CN_VALUE: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** 汉字整数(到千位):「五」「十二」「二十」「一百零五」;认不出返回 null */
function cnInt(t: string): number | null {
  if (!t) return null;
  if (/^[零〇一二两三四五六七八九]+$/.test(t) && t.length > 1) return Number([...t].map((c) => CN_VALUE[c]).join(""));
  let total = 0, cur = 0;
  for (const c of t) {
    if (c in CN_VALUE) cur = CN_VALUE[c]!;
    else if (c === "十" || c === "百" || c === "千") { total += (cur || 1) * (c === "十" ? 10 : c === "百" ? 100 : 1000); cur = 0; }
    else return null;
  }
  return total + cur;
}

/**
 * 把写成汉字的读数换回阿拉伯数字:「三点七二亿」→「3.72 亿」、「五板」→「5 板」。认不出的那段原样留着。
 * 换回来以后照常过数字核对 —— 核得上才用,核不上就当没有出处。
 */
export function respell(text: string, extraUnits: readonly string[] = []): string {
  let out = text;
  for (const x of spelledNumbers(text, extraUnits)) {
    const m = new RegExp(`^([${CN_DIGIT}]+)(?:点([${CN_DIGIT}]+))?(.*)$`).exec(x);
    if (!m) continue;
    const whole = cnInt(m[1]!);
    const frac = m[2] ? [...m[2]].map((c) => CN_VALUE[c]) : [];
    if (whole === null || frac.some((d) => d === undefined)) continue;
    out = out.replace(x, ` ${whole}${frac.length ? `.${frac.join("")}` : ""} ${m[3]}`.replace(/ $/, ""));
  }
  return out.replace(/^ /, "").replace(/\s{2,}/g, " ");
}

export interface VerdictParse {
  /** 去掉代码块之后的正文 */
  prose: string;
  verdict: DebateVerdict | null;
  /** 核对时丢掉了什么、为什么(人话,给页面的可信度一栏) */
  notes: string[];
  /** 留下来的全部文字:调用方拿去和正文一起做数字复核 */
  texts: string[];
}

/** 渠道上的红线处理会把命中的整行换成这句标记(见 chat.ts 的 applyGate) */
const GATE_MARK = "〔该行触发产出红线,已移除〕";
const FENCE = /(^|\n)[ \t]*```[ \t]*(verdict|json)[^\n]*\n/gi;

/** 把正文和末尾的结构化代码块分开。没有代码块 = block 为 null(正文原样返回) */
export function splitVerdictBlock(text: string): { prose: string; block: string | null } {
  let last: RegExpExecArray | null = null;
  for (const m of text.matchAll(FENCE)) last = m as RegExpExecArray;
  if (!last) return { prose: text.trim(), block: null };
  const start = (last.index ?? 0) + last[1]!.length;
  const bodyStart = (last.index ?? 0) + last[0].length;
  const rest = text.slice(bodyStart);
  const end = rest.search(/\n?[ \t]*```/);
  return { prose: text.slice(0, start).trim(), block: end < 0 ? rest : rest.slice(0, end) };
}

const LEAN_ALIASES: Record<string, VerdictLean> = {
  明显偏多: "strong_pro", 偏多: "pro", 分歧: "split", 分歧较大: "split", 偏空: "con", 明显偏空: "strong_con", 证据不足: "insufficient",
  明显偏正方: "strong_pro", 偏正方: "pro", 偏反方: "con", 明显偏反方: "strong_con",
};
const asLean = (v: unknown): VerdictLean | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return (VERDICT_LEANS as readonly string[]).includes(s) ? (s as VerdictLean) : LEAN_ALIASES[s] ?? null;
};
const asSide = (v: unknown, neutral: boolean): VerdictSide | "neutral" | null => {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (s === "pro" || s === "多" || s === "多方") return "pro";
  if (s === "con" || s === "空" || s === "空方") return "con";
  if (neutral && (s === "neutral" || s === "中性" || s === "")) return "neutral";
  return null;
};
const asStatus = (v: unknown): VerdictPoint["status"] => {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (s === "refuted" || s === "被驳倒" || s === "撤回" || s === "withdrawn") return "refuted";
  if (s === "revised" || s === "修正" || s === "修正后保留" || s === "narrowed") return "revised";
  return "stands";
};

/** 去掉多余逗号、红线标记行,尽量把被逐行处理过的 JSON 修回能读的样子 */
function repairJson(block: string): { text: string; gated: number } {
  let gated = 0;
  const lines = block.split(/\r?\n/).filter((l) => {
    if (l.trim() === GATE_MARK) { gated++; return false; }
    return true;
  });
  const text = lines.join("\n").replace(/,\s*([\]}])/g, "$1").replace(/([}\]"])\s*\n(\s*)([{"])/g, (m, a: string, sp: string, b: string) => {
    // 删掉一行后,前后两项之间可能缺了逗号:`}` 换行 `{` / `"` 换行 `"`
    return `${a},\n${sp}${b}`;
  });
  return { text, gated };
}

/** 解析并逐条核对综合阶段的结构化结论 */
export function parseVerdict(text: string, check: VerdictCheck): VerdictParse {
  const { prose, block } = splitVerdictBlock(text);
  const notes: string[] = [];
  const fail = (why: string): VerdictParse => ({ prose, verdict: null, notes: [why], texts: [] });
  if (block === null) return fail("综合判断没有交结构化结果，下面按原文整理");
  const { text: fixed, gated: gatedLines } = repairJson(block);
  let raw: unknown;
  try { raw = JSON.parse(fixed.trim()); }
  catch {
    // 修过之后还读不了:先试原样(修复本身可能弄坏了合法 JSON)
    try { raw = JSON.parse(block.trim()); } catch { return fail("综合判断的结构化结果格式有误，下面按原文整理"); }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail("综合判断的结构化结果格式有误，下面按原文整理");
  const o = raw as Record<string, unknown>;
  const lean = asLean(o.lean);
  if (!lean) return fail("综合判断没有给出有效的倾向，下面按原文整理");

  const known = new Set(check.ids);
  let badRef = 0;
  let gated = gatedLines;
  const texts: string[] = [];
  /** 一段文字:去首尾空白、限长;红线命中返回 null */
  const str = (v: unknown, max: number): string | null => {
    if (typeof v !== "string") return null;
    const s = v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
    if (!s) return null;
    if (s === GATE_MARK || !complianceGate(s).ok) { gated++; return null; }
    return s;
  };
  /** 证据编号:数组里的和正文里写到的都要是本场真有的;有一个不对返回 null */
  const evOf = (v: unknown, ...strings: string[]): string[] | null => {
    const listed = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean) : [];
    const inline = strings.flatMap((s) => [...s.matchAll(/\bev-[A-Za-z0-9_-]+\b/g)].map((m) => m[0]));
    const all = [...new Set([...listed, ...inline])];
    if (all.some((id) => !known.has(id))) { badRef++; return null; }
    return listed.filter((id, i) => listed.indexOf(id) === i).slice(0, 4);
  };
  const keep = (...s: (string | undefined)[]) => { for (const x of s) if (x) texts.push(x); };
  const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);

  const spelled = (t: string) => spelledNumbers(t, check.spelledUnits).length > 0;
  let respelled = 0;
  const headlineRaw = str(o.headline, 120);
  let headline = "";
  // 一句话结论把读数写成汉字:换回阿拉伯数字后和资料核得上就用换后的,核不上整句不用(页面退回只按倾向写大字)
  if (headlineRaw && spelled(headlineRaw)) {
    respelled++;
    const fixed = respell(headlineRaw, check.spelledUnits);
    if (!spelled(fixed) && evOf([], fixed) && check.numberOk(fixed, [])) { headline = shorten(fixed, 40); keep(headline); }
  } else if (headlineRaw && evOf([], headlineRaw)) {
    headline = shorten(headlineRaw, 40);
    keep(headline);
  }
  const lines = (v: unknown, max: number): string[] => list(v, max).flatMap((x) => {
    const s = str(x, 120);
    if (!s || !evOf([], s)) return [];
    keep(s);
    return [s];
  });
  const holds_if = lines(o.holds_if, 2);
  const breaks_if = lines(o.breaks_if, 2);
  const points = (v: unknown): VerdictPoint[] => list(v, 4).flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const p = x as Record<string, unknown>;
    let title = str(p.title, 40);
    if (!title) return [];
    const basis = str(p.basis, 160) ?? "";
    const status = asStatus(p.status);
    const rebuttal = status === "stands" ? undefined : str(p.rebuttal ?? p.refuted_by, 160) ?? undefined;
    const ev = evOf(p.ev, title, basis, rebuttal ?? "");
    if (!ev) return [];
    // 标题把读数写成汉字(躲数字核对):先换回阿拉伯数字,和这条引用的证据核得上就用;
    // 核不上换成依据句的头一个分句;依据里也没有合适的,就去掉写成汉字的那段
    if (spelled(title)) {
      respelled++;
      const fixed = respell(title, check.spelledUnits);
      title = !spelled(fixed) && check.numberOk(fixed, ev) ? fixed : plainTitle(title, basis, check.spelledUnits);
      if (!title) return [];
    }
    keep(title, basis, rebuttal);
    return [{ title, basis, status, ...(rebuttal ? { rebuttal } : {}), ev }];
  });
  const pro = points(o.pro);
  const con = points(o.con);
  const agreed: VerdictFact[] = list(o.agreed, 4).flatMap((x) => {
    const r = x && typeof x === "object" ? (x as Record<string, unknown>) : { text: x };
    const t = str(r.text, 160);
    if (!t) return [];
    const ev = evOf(r.ev, t);
    if (!ev) return [];
    keep(t);
    return [{ text: t, ev }];
  });
  const unsourced: string[] = [];
  const numbers: VerdictNumber[] = list(o.numbers, 8).flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const n = x as Record<string, unknown>;
    const value = str(n.value, 32);
    const label = str(n.label, 24);
    if (!value || !label) return [];
    const ev = evOf(n.ev, value, label);
    if (!ev) return [];
    // 🔴 数字格里只放核得上的数:对得上资料包,或写了能重算的算式
    if (!check.numberOk(value, ev)) { unsourced.push(`${label} ${value}`); return []; }
    return [{ value, label, favors: (asSide(n.favors, true) ?? "neutral"), ev }];
  }).slice(0, 6);
  const watch: VerdictWatch[] = list(o.watch, 4).flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const w = x as Record<string, unknown>;
    const what = str(w.what, 120);
    if (!what) return [];
    const metric = str(w.metric, 24) ?? "";
    const threshold = str(w.threshold, 60) ?? "";
    const favors = asSide(w.favors, false);
    const ev = evOf(w.ev, what, metric, threshold);
    if (!ev) return [];
    keep(what, threshold);
    return [{ what, metric, threshold, favors: favors === "con" ? "con" : "pro", ev }];
  });
  const gaps = lines(o.gaps, 4);
  const confidence = o.confidence === "high" || o.confidence === "low" ? o.confidence : "medium";

  if (respelled) notes.push(`有 ${respelled} 处把数字写成了汉字（这样写躲开了数字核对），已换回阿拉伯数字并核对，核不上的改用依据里的原话或去掉`);
  if (badRef) notes.push(`有 ${badRef} 条结论引用了本场资料里没有的证据编号，已去掉`);
  if (gated) notes.push(`有 ${gated} 条内容触发产出红线，已去掉`);
  if (unsourced.length) notes.push(`这些数字在资料里找不到出处，没有放进关键数字：${unsourced.join("、")}`);
  return { prose, verdict: { lean, confidence, headline, holds_if, breaks_if, pro, con, agreed, numbers, watch, gaps }, notes, texts };
}

/**
 * 不合格标题的替代:依据句的头一个分句(去掉证据编号,2–16 字、没有汉字数字);不行就把标题里写成汉字的那段去掉,
 * 剩下不到 2 个字返回空(这条论点不要了)
 */
export function plainTitle(title: string, basis: string, units: readonly string[] = []): string {
  const head = basis.replace(/\s*[[【〔][^\]】〕]*\b(?:ev|calc)-[^\]】〕]*[\]】〕]/g, "").split(/[，,；;。：]/)[0]!.trim();
  if (head.length >= 2 && head.length <= 16 && !spelledNumbers(head, units).length) return head;
  let t = title;
  for (const x of spelledNumbers(title, units)) t = t.replace(x, "");
  t = t.replace(/[的为是达至近约共逾超]+$/, "").trim();
  return t.length >= 2 ? t : "";
}

/** 一句话截到 max 字以内:优先在标点处断 */
function shorten(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const at = Math.max(cut.lastIndexOf("，"), cut.lastIndexOf("；"), cut.lastIndexOf("。"));
  return at >= max / 2 ? cut.slice(0, at) : `${cut.slice(0, max - 1)}…`;
}
