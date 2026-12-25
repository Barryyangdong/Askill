/**
 * 短线 AI 复盘 / 周报的**严格**数字核对(审查 D #1)。
 *
 * 研究报告和多空辩论那边的 numberBound 会把每个数按 7 种倍率都试一遍(×1 / 万 / 亿 / 百 …),
 * 正负号也不看;放到短线复盘里,「12345 万元」能绑上 12345 亿元、「−3.2%」能绑上 +3.2,
 * ≤20 的板数、家数、只数干脆一个不核 —— 偏偏这些最容易编、也最影响「接力还是退潮」的判断。
 * 这里只给短线复盘用,不动 numberBound 原来的行为:
 * - 先归一化:NFKC(全角数字 / 全角百分号 / 全角负号)、U+2212 负号、常见中文数字(百分之七十二、三成、两板);
 * - 计数(板 / 家 / 只 / 个 / 次 / 名)不论大小一律核,且必须整数完全相等;
 * - 写了万 / 亿 / 万亿 的只按写的量级和证据单位换算,不能万亿互换;
 * - 百分数:证据是 % 按 1 倍,证据是小数(比值)按 ×100;没写单位的数只认 1 倍;
 * - 「N 个百分点」按百分数(差值)核,不当计数;
 * - 正负号必须一致;「下跌 / 回落 / 减少」等方向词后面的数当负数核;「跌幅 / 回撤 / 亏损」这类本身带方向的名词放宽符号;
 * - 计数(家数、只数、板数)没有负数:方向词不改它的符号(「下跌 2800 家」就是 2800 家);数字前写了负号仍按负数严格核;
 *   「较昨日减少 12 家」这类差值语境另外允许和 −12 的证据对上。
 * - 数字后面标了证据编号,就只和**那几条**证据比:数在资料包别处有、但不在标的那条里,记「依据对不上」(评审第 2 条);
 * - 算式的每个运算数也要在资料包或前面核对过的数里,凭空写的两个数相减、等号再对也不算有来源。
 */
import { checkStatedArithmetic, type StatedCalc } from "../../arithmetic.ts";
import { claimTokens, evidenceScale, normSign, negatedAt, writtenScale, type EvidenceScale } from "../../number_fidelity.ts";

export interface ScaledValue { v: number; scale: EvidenceScale }
export type ClaimKind = "count" | "pct" | "scaled" | "plain";
export interface ShortlineClaim {
  n: number; raw: string; index: number; kind: ClaimKind; written: number | null; signFree: boolean;
  /** 计数写在「较 / 比 … 减少」的差值语境里:证据把差值记成负数时也认 */
  alsoNeg?: boolean;
}

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** 「七十二」「十」「一百」「二十」→ 整数;认不出返回 null */
export function cnInt(s: string): number | null {
  if (!s) return null;
  let total = 0, cur = 0, seen = false;
  for (const ch of s) {
    if (ch in CN_DIGIT) { cur = CN_DIGIT[ch]!; seen = true; continue; }
    const unit = ch === "十" ? 10 : ch === "百" ? 100 : ch === "千" ? 1000 : 0;
    if (!unit) return null;
    total += (seen ? cur : 1) * unit; cur = 0; seen = false;
  }
  return total + cur;
}

/** 「3 个百分点」是百分数差值,不是计数 */
const COUNT_SUFFIX = "连板|板|家|只|个(?!百分点)|次|名";
/** 中文数字改写成阿拉伯数字(长度可能变;返回的行只用于取数,不回写正文) */
export function normalizeClaimsLine(line: string): string {
  let s = normSign(line.normalize("NFKC").replace(/[−－]/g, "-"));
  s = s.replace(/百分之([零〇一二两三四五六七八九十百]+)/g, (m, x: string) => { const v = cnInt(x); return v === null ? m : `${v}%`; });
  // 「三成」= 30%;「一成不变」「成本 / 成功 / 成交 …」不是
  s = s.replace(/([二两三四五六七八九])成(?![本功为立交员果绩型])/g, (_m, x: string) => `${CN_DIGIT[x]! * 10}%`);
  // 「两板」「三连板」「十二家」;「新三板」是市场名,「一」太常见(一只 / 一家)不改
  s = s.replace(new RegExp(`(?<!新)([两二三四五六七八九十]+)(${COUNT_SUFFIX})`, "g"), (m, x: string, u: string) => { const v = cnInt(x); return v === null ? m : `${v}${u}`; });
  return s;
}

/** 数写成正的、方向在前面的词里:「跌 3%」对的是 -3%,「净卖 3.43 亿」对的是 -3.43 亿 */
const DOWN_BEFORE = /(净卖出?额?|净流出额?|净偿还|下跌|下降|回落|减少|降低|下滑|走低|均跌|跌|降|减)\s*$/;
const SIGN_FREE_BEFORE = /(跌幅|降幅|回撤|亏损|亏|缺口|收窄|扩大|差|变动|变化)[^\d\n]{0,4}$/;
const NUM_AT = /^-?\d{1,3}(?:,\d{3})+(?![\d,])(?:\.\d+)?|^-?\d+\.?\d*(?:e[+-]?\d+)?/i;
/** 计数前面这些词说明是序号 / 窗口 / 晋级档位,不是数据主张 */
const COUNT_PROSE_BEFORE = /(第|前|后|近|过去|未来|每|连续|进|T\+?)\s*$/;

const DIFF_BEFORE = /(较|比)[^\d\n，。,;；]{0,6}$/;

function classify(line: string, index: number, numText: string, n0: number): ShortlineClaim {
  const end = index + numText.length;
  const after = line.slice(end, end + 6);
  let n = n0;
  // 「31.2%-35.8%」「12亿-15亿」是区间号,不是负号;「62[ev-…]-32[ev-…]」是减号
  if (n < 0 && /[\d%亿万元倍股只家板\]]$/.test(line.slice(0, index))) n = -n;
  else if (n > 0 && negatedAt(line, index)) n = -n;
  const before = line.slice(Math.max(0, index - 8), index);
  const signFree = SIGN_FREE_BEFORE.test(before);
  const down = n > 0 && !signFree && DOWN_BEFORE.test(before);
  let kind: ClaimKind = "plain";
  let written: number | null = null;
  if (/^\s*个百分点/.test(after)) kind = "pct";
  else if (new RegExp(`^\\s*(?:${COUNT_SUFFIX})`).test(after)) kind = "count";
  else {
    const ws = writtenScale(line, end);
    if (ws === "pct") kind = "pct";
    else if (typeof ws === "number") { kind = "scaled"; written = ws; }
  }
  // 计数没有负数:方向词只说明是「跌的那些家」,不翻符号
  if (down && kind !== "count") n = -n;
  const alsoNeg = down && kind === "count" && DIFF_BEFORE.test(line.slice(Math.max(0, index - 10), index));
  const unit = /^\s*(%|个百分点|百分点|万亿|亿|万|连板|板|家|只|个|次|名|元|倍)/.exec(after)?.[0]?.trim() ?? "";
  return { n, raw: numText + unit, index, kind, written, signFree, ...(alsoNeg ? { alsoNeg } : {}) };
}

/** 一行里要核的数字(含 ≤20 的计数、中文数字、全角数字) */
export function shortlineClaims(rawLine: string): ShortlineClaim[] {
  const line = normalizeClaimsLine(rawLine);
  const out: ShortlineClaim[] = [];
  const seen = new Set<number>();
  for (const t of claimTokens(line)) {
    const m = NUM_AT.exec(line.slice(t.index));
    if (!m) continue;
    seen.add(t.index);
    out.push(classify(line, t.index, m[0], t.n));
  }
  // claimTokens 把 ≤20 的小整数当序号跳过了;后面跟着板 / 家 / 只的是计数主张,补上(带负号的也补,按负数严格核)
  for (const m of line.matchAll(new RegExp(`(?<![\\w.\\-:])(-?\\d+)(?=\\s*(?:${COUNT_SUFFIX}))`, "g"))) {
    const i = m.index!;
    if (seen.has(i) || seen.has(i - 1) || seen.has(i + 1) || COUNT_PROSE_BEFORE.test(line.slice(Math.max(0, i - 4), i))) continue;
    seen.add(i);
    out.push(classify(line, i, m[0], Number(m[0])));
  }
  // 「3 个百分点」:小整数同样被当序号跳过了,补上(按百分数核)
  for (const m of line.matchAll(/(?<![\w.:])-?\d+(?:\.\d+)?(?=\s*个?百分点)/g)) {
    const i = m.index!;
    if (seen.has(i) || seen.has(i + 1)) continue;
    seen.add(i);
    out.push(classify(line, i, m[0], Number(m[0])));
  }
  return out.sort((a, b) => a.index - b.index);
}

const close = (w: number, n: number) => {
  if (!Number.isFinite(w)) return false;
  const tol = Math.max(Math.abs(n) * 2e-3, 5e-3);
  return Math.abs(w - n) <= tol || Math.abs(Math.round(w * 100) / 100 - n) <= tol;
};

function multipliers(t: ShortlineClaim, scale: EvidenceScale): number[] {
  switch (t.kind) {
    case "pct": return scale === "pct" ? [1] : scale === "ratio" ? [100] : scale === null ? [1, 100] : [];
    case "scaled": return typeof scale === "number" ? [scale / t.written!] : scale === null ? [1 / t.written!] : [];
    default: return [1];
  }
}

/** 严格绑定:计数整数相等;量级只按写的换算;正负号一致(方向名词除外) */
export function strictBound(t: ShortlineClaim, pool: readonly ScaledValue[]): boolean {
  return pool.some(({ v, scale }) => (t.signFree ? [v, -v] : [v]).some((w) => {
    if (t.kind === "count") return Number.isInteger(t.n) && (scale === null || scale === 1) && (w === t.n || (t.alsoNeg === true && w === -t.n));
    return multipliers(t, scale).some((m) => close(w * m, t.n));
  }));
}

/** 证据 → 带单位量级的出处 */
export function scaledOfEvidence(value: number, unit: unknown): ScaledValue { return { v: value, scale: evidenceScale(unit) }; }

const scaledOfClaim = (c: ShortlineClaim): ScaledValue => ({ v: c.n, scale: c.kind === "count" ? 1 : c.kind === "pct" ? "pct" : c.kind === "scaled" ? c.written : null });

/** 资料包里写成文字的数(上榜理由、缺口说明)按写的单位进出处 */
export function scaledOfText(text: string): ScaledValue[] {
  if (!text) return [];
  return text.split(/\r?\n/).flatMap((line) => shortlineClaims(line).map(scaledOfClaim));
}

// ---------------------------------------------------------------- 正文核对
/** 一处没给来源(或依据对不上)的数:写的什么、前后文 */
export interface LooseItem { raw: string; near: string; miscited?: boolean }
export interface Audit {
  total: number; bound: number; derived: number; loose: number;
  bad_math: { raw: string; stated: number; recomputed: number; percent: boolean }[];
  /** loose 里的是哪几处(最多 LOOSE_MAX 处;旧记录没有这一项) */
  loose_items?: LooseItem[];
}
/** 台账里的上限(ledger_kinds.ts 的 loose_items):这里先截好,免得一处超长让整版存不上 */
const LOOSE_MAX = 20;
const LOOSE_RAW_MAX = 40;
const LOOSE_NEAR_MAX = 120;
const BAD_MATH_MAX = 20;

/** 连着写的几个方括号算一组依据:`[ev-a][ev-b]`、`[ev-a,ev-b]` */
const CITE_GROUP = /(?:\[\s*ev-[^\]\n]{1,600}\]\s*)+/g;
const EV_ID = /ev-[0-9a-f]{6,}/g;
const SENTENCE_END = /[。;!?]/;

/** 这一行里每个数字标的是哪几条依据(紧挨着依据的那几个数,依据有几条就往前认几个);没标的不在里面 */
function citedBy(line: string, claims: readonly ShortlineClaim[]): Map<ShortlineClaim, string[]> {
  const out = new Map<ShortlineClaim, string[]>();
  let from = 0;
  for (const g of line.matchAll(CITE_GROUP)) {
    const ids = [...new Set([...g[0].matchAll(EV_ID)].map((m) => m[0]))];
    const near = claims.filter((c) => c.index >= from && c.index < g.index && !SENTENCE_END.test(line.slice(c.index, g.index)));
    for (const c of near.slice(-Math.max(1, ids.length))) out.set(c, ids);
    from = g.index + g[0].length;
  }
  return out;
}

const OPERAND = /(\d[\d,]*(?:\.\d+)?)\s*(万亿|亿|万)?\s*(%)?/g;
const MAG: Record<string, number> = { 万亿: 1e12, 亿: 1e8, 万: 1e4 };
/** 算式等号左边的数是不是都有来源。1 和 100 是「减 1」「乘 100」用的常数;单位常只写在结果后面,按算式里出现过的单位都试 */
function operandsKnown(calc: StatedCalc, pool: readonly ScaledValue[]): boolean {
  const eq = calc.raw.search(/[=≈]/);
  const left = eq < 0 ? calc.raw : calc.raw.slice(0, eq);
  const mags = [...new Set([...calc.raw.matchAll(/万亿|亿|万/g)].map((m) => MAG[m[0]]!))];
  const pct = calc.raw.includes("%");
  return [...left.matchAll(OPERAND)].every((m) => {
    const n = Number(m[1]!.replace(/,/g, ""));
    if (n === 1 || n === 100) return true;
    const as = (kind: ClaimKind, written: number | null): ShortlineClaim => ({ n, raw: m[0], index: 0, kind, written, signFree: true });
    const tries = m[2] ? [as("scaled", MAG[m[2]]!)] : m[3] ? [as("pct", null)] : [as("plain", null), ...(pct ? [as("pct", null)] : []), ...mags.map((x) => as("scaled", x))];
    return tries.some((t) => strictBound(t, pool));
  });
}

/** 这个数前后的那一小句(去掉证据编号),给人看「是哪一处」 */
function nearOf(line: string, index: number): string {
  const cut = (t: string) => t.replace(CITE_GROUP, "");
  const before = line.slice(0, index).split(/[。;!?]/).at(-1)!;
  const after = line.slice(index).split(/[。;!?]/)[0]!;
  const head = cut(before).slice(-40);
  return `${head}${cut(after)}`.trim().slice(0, LOOSE_NEAR_MAX);
}

/**
 * 核对一段正文。`pool` 是资料包里的全部数,`byId` 是每条证据自己的数(给了才核对「标的依据对不对」)。
 * `proven` 是正文里自己算出来、运算数都有来源的结果:后面的句子、汇总段可以接着用。
 */
export function auditClaims(text: string, pool: readonly ScaledValue[], byId?: ReadonlyMap<string, readonly ScaledValue[]>): { audit: Audit; proven: ScaledValue[] } {
  const audit: Audit = { total: 0, bound: 0, derived: 0, loose: 0, bad_math: [] };
  const items: LooseItem[] = [];
  const proven: ScaledValue[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const line = normalizeClaimsLine(raw);
    const calcs = checkStatedArithmetic(line);
    for (const c of calcs) if (!c.ok) audit.bad_math.push({ raw: c.raw.slice(0, 200), stated: c.stated, recomputed: c.recomputed, percent: c.percent });
    const known = [...pool, ...proven];
    const sound = calcs.filter((c) => c.ok && operandsKnown(c, known));
    const results = new Set(sound.map((c) => c.stated));
    // 运算数的单位常只写在结果后面(「1.93-1.59=0.34 万亿元」),上面已经连单位对过
    const operands = new Set(sound.flatMap((c) => [...c.raw.matchAll(OPERAND)].map((m) => Number(m[1]!.replace(/,/g, "")))));
    const claims = shortlineClaims(line);
    const cited = byId ? citedBy(line, claims) : new Map<ShortlineClaim, string[]>();
    for (const t of claims) {
      audit.total++;
      const derived = results.has(t.n);
      const ids = cited.get(t);
      const own = ids?.flatMap((id) => [...(byId!.get(id) ?? [])]);
      // 「晋级 0 只」标的是「晋级率 0%」:一只都没有,两种写法是一回事。只认标着的那条,不拿资料包里随便一个 0% 来凑
      const none = own && t.kind === "count" && t.n === 0 && own.some((x) => x.v === 0);
      const ok = own && !derived ? none || strictBound(t, own) : strictBound(t, known) || (!derived && operands.has(Math.abs(t.n)));
      if (ok) { audit.bound++; continue; }
      if (derived) { audit.derived++; proven.push(scaledOfClaim(t)); continue; }
      audit.loose++;
      items.push({ raw: t.raw.slice(0, LOOSE_RAW_MAX), near: nearOf(line, t.index), ...(ids ? { miscited: true } : {}) });
    }
  }
  audit.bad_math.length = Math.min(audit.bad_math.length, BAD_MATH_MAX);
  if (items.length) audit.loose_items = items.slice(0, LOOSE_MAX);
  return { audit, proven };
}

// ---------------------------------------------------------------- 明日验证建议的理由
/** 程序只按升 / 降 / 持平对账,理由里另写门槛(「回到 20% 以上」)会出现「判成立、门槛却没到」。读数名字里自带的数不算 */
const METRIC_NAME = /跌(?:超|幅超过?)\s*5\s*%|1\s*进\s*2|2\s*板以上/g;
const THRESHOLD = /(?:超过|高于|低于|不足|至少|最多|多于|少于|大于|小于|达到|回到|回升到|升到|升至|降到|降至|跌到|跌至|站上|跌破|突破|守住)\s*-?\d|\d[\d.,]*\s*(?:%|只|家|板|个|个百分点|万亿|亿)?\s*(?:以上|以下|以内|上方|下方)/;
export type ReasonProblem = "threshold" | "unsourced";
export function reasonProblem(reason: string, pool: readonly ScaledValue[]): ReasonProblem | null {
  const line = normalizeClaimsLine(reason).replace(METRIC_NAME, "");
  if (THRESHOLD.test(line)) return "threshold";
  const { audit } = auditClaims(line, pool);
  return audit.loose || audit.bad_math.length ? "unsourced" : null;
}
