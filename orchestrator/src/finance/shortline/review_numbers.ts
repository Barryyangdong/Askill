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
 */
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

const DOWN_BEFORE = /(下跌|下降|回落|减少|降低|下滑|走低|均跌|跌|降|减)\s*$/;
const SIGN_FREE_BEFORE = /(跌幅|降幅|回撤|亏损|亏|缺口|收窄|扩大|差|变动|变化)[^\d\n]{0,4}$/;
const NUM_AT = /^-?\d{1,3}(?:,\d{3})+(?![\d,])(?:\.\d+)?|^-?\d+\.?\d*(?:e[+-]?\d+)?/i;
/** 计数前面这些词说明是序号 / 窗口 / 晋级档位,不是数据主张 */
const COUNT_PROSE_BEFORE = /(第|前|后|近|过去|未来|每|连续|进|T\+?)\s*$/;

const DIFF_BEFORE = /(较|比)[^\d\n，。,;；]{0,6}$/;

function classify(line: string, index: number, numText: string, n0: number): ShortlineClaim {
  const end = index + numText.length;
  const after = line.slice(end, end + 6);
  let n = n0;
  // 「31.2%-35.8%」「12亿-15亿」是区间号,不是负号
  if (n < 0 && /[\d%亿万元倍股只家板]$/.test(line.slice(0, index))) n = -n;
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

/** 资料包里写成文字的数(上榜理由、缺口说明)按写的单位进出处 */
export function scaledOfText(text: string): ScaledValue[] {
  if (!text) return [];
  return text.split(/\r?\n/).flatMap((line) => shortlineClaims(line).map((c) => ({
    v: c.n,
    scale: c.kind === "count" ? 1 : c.kind === "pct" ? "pct" as const : c.kind === "scaled" ? c.written : null,
  })));
}
