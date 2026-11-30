/**
 * 柱图的异常值截断：某一天远高于其余日子（如涨停 417 家对平时 30–60 家）时，
 * 按其余日子定刻度，把这根柱子截在刻度顶上、另标真实值，保证其余日期可读。
 *
 * 规则（固定、可查）：
 *   1. 至少 5 个有效读数才判定；
 *   2. 「其余」= 去掉疑似异常值后剩下的读数。先按 Tukey 远离群栅栏 Q3 + 3 × IQR 找疑似值；
 *   3. 疑似值还要 ≥ 其余最大值的 2 倍才截断（领先一点的最高柱不算异常）；
 *   4. 截断的柱子最多占读数个数的四分之一，超过说明这不是个别异常、是分布本身，不截；
 *   5. 刻度上限按其余最大值 × 1.15 取整（step 的倍数）。
 */
export interface OutlierClip {
  /** 被截断的下标 */
  clipped: number[];
  /** 其余读数里的最大值（没有截断时就是全体最大值） */
  restMax: number;
  /** 建议的刻度上限（step 的整数倍） */
  bound: number;
}

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function clipOutliers(values: readonly (number | null | undefined)[], { step = 20, floor = 10, ratio = 2 }: { step?: number; floor?: number; ratio?: number } = {}): OutlierClip {
  const points = values.map((v, i) => ({ v: typeof v === "number" && Number.isFinite(v) ? v : null, i })).filter((p): p is { v: number; i: number } => p.v != null);
  const all = points.map(p => p.v);
  const max = Math.max(floor, ...all);
  const boundOf = (peak: number) => Math.ceil(Math.max(peak, floor) * 1.15 / step) * step;
  const none: OutlierClip = { clipped: [], restMax: max, bound: boundOf(max) };
  if (points.length < 5) return none;
  const sorted = [...all].sort((a, b) => a - b);
  const q1 = quantile(sorted, 0.25), q3 = quantile(sorted, 0.75);
  const fence = q3 + 3 * (q3 - q1);
  const suspects = points.filter(p => p.v > fence);
  if (!suspects.length || suspects.length > Math.floor(points.length / 4)) return none;
  const rest = points.filter(p => p.v <= fence).map(p => p.v);
  const restMax = Math.max(floor, ...rest);
  const clipped = suspects.filter(p => p.v >= restMax * ratio).map(p => p.i);
  if (!clipped.length) return none;
  // 没达到 2 倍的疑似值留在刻度里：上限要盖住它们
  const kept = Math.max(restMax, ...suspects.filter(p => !clipped.includes(p.i)).map(p => p.v));
  return { clipped, restMax: kept, bound: boundOf(kept) };
}

/** 截断的柱子画成三段：主体到刻度的 80%，留一道 3.5% 的断口，再画 7% 的柱头（标真实值）。没截断的只有主体。 */
export const CLIP_MAIN = 0.8, CLIP_GAP = 0.035, CLIP_TIP = 0.07;
export function clipSegments(value: number | null | undefined, clipped: boolean, bound: number): { main: number | null; gap: number | null; tip: number | null } {
  if (typeof value !== "number" || !Number.isFinite(value)) return { main: null, gap: null, tip: null };
  if (!clipped) return { main: value, gap: null, tip: null };
  return { main: bound * CLIP_MAIN, gap: bound * CLIP_GAP, tip: bound * CLIP_TIP };
}
