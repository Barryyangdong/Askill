/**
 * 分位：和「历史与统计 → 情绪历史」同一个算法（后端 orchestrator/src/finance/shortline/history.ts percentile）：
 * 之前那些天里小于等于当天值的比例；样本不足 10 天不给。
 * 情绪历史已经给了分位的读数（涨停、最高板、炸板率、赚钱效应、1进2）直接用后端的；
 * 成交额、跌停这两项情绪历史里没有，用同一个算法在前端按近 20 日补算。
 */
export const MIN_SAMPLES = 10;

export function percentileOf(value: number | null | undefined, hist: (number | null | undefined)[], minSamples = MIN_SAMPLES): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const vals = hist.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (vals.length < minSamples) return null;
  return Number((vals.filter(v => v <= value).length / vals.length).toFixed(3));
}

/** 序列里某天之前最近一个有数的值（前一交易日缺数就再往前找一天，最多找 3 天） */
export function previousValue<T>(rows: T[], index: number, pick: (row: T) => number | null | undefined, maxBack = 3): number | null {
  for (let i = index - 1; i >= 0 && i >= index - maxBack; i--) {
    const v = pick(rows[i]!);
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

/** 情绪历史里用到的那一小部分形状（完整类型在 shortline/viewTypes.ts 的 HistoryResult） */
export interface HistoryLike {
  series?: { date: string; values: Record<string, number | null> }[];
  context: { available: false } | { available: true; items: { key: string; percentile: number | null }[] };
}

/** 情绪历史里某项读数：当天值、前一个有数的交易日的值、后端算的分位 */
export function historyReading(h: HistoryLike | null, day: string | null, key: string) {
  if (!h || !day) return { value: null, prev: null, percentile: null };
  const rows = h.series ?? [];
  const index = rows.findIndex(r => r.date === day);
  const value = index >= 0 ? rows[index]!.values[key] ?? null : null;
  let prev: number | null = null;
  for (let i = index - 1; i >= 0 && i >= index - 3; i--) {
    const v = rows[i]!.values[key];
    if (typeof v === "number" && Number.isFinite(v)) { prev = v; break; }
  }
  const item = h.context.available ? h.context.items.find(it => it.key === key) : undefined;
  return { value, prev, percentile: item?.percentile ?? null };
}
