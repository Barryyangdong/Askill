/**
 * 题材轮动矩阵的色阶：格子底色 = 涨色的透明度，分 5 档，只数越多越深。
 * 按「只数 ÷ 窗口内最大只数」开方后分档：一列 39 只时，2–5 只的格子也不会淡到看不见。
 * 0 只 = 不上色（画「·」），缺数 = 不上色（画「—」），都不是第 1 档。
 */

export const HEAT_ALPHAS = [0.16, 0.3, 0.46, 0.64, 0.88] as const;

/** 0 = 不上色；1~5 = 档位 */
export function heatLevel(value: number | null | undefined, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  const top = Math.max(1, Number.isFinite(max) ? max : 1);
  const ratio = Math.min(1, value / top);
  return Math.min(5, Math.max(1, Math.ceil(Math.sqrt(ratio) * 5 - 1e-9)));
}

export function heatAlpha(level: number): number {
  return level <= 0 ? 0 : HEAT_ALPHAS[Math.min(5, level) - 1]!;
}

/** 深的两档用白字，其余用正文色（浅色主题里浅格子上的白字看不清） */
export function heatInk(level: number): "light" | "body" {
  return level >= 4 ? "light" : "body";
}

/** 某一列（交易日）里只数最大的题材；并列都算，全是 0 / 缺数时为空 */
export function columnLeaders(series: { tag: string; values: (number | null)[] }[], index: number): Set<string> {
  let best = 0;
  for (const s of series) best = Math.max(best, s.values[index] ?? 0);
  if (best <= 0) return new Set();
  return new Set(series.filter(s => s.values[index] === best).map(s => s.tag));
}
