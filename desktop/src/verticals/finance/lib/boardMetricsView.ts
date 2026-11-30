/**
 * 打板指标（components/ReviewBoardMetrics.tsx）的口径与画法，纯函数。
 *
 * 单位约定：后端 cn_review_board_metrics 的炸板率、各板位晋级率都是「百分数」（32 = 32%，
 * 见 data-access/scripts/sources/review_board_metrics.py 的 _ratio：分子 ÷ 分母 × 100）。
 * 这和今日情绪 / 连板天梯那一套（rate 是 0~1 的比例）不同，两边不要混用格式化函数。
 */

/** 板位晋级率（百分数）→「32%」；没有分母（昨天这一层没人）为「—」。和天梯一样取整，不写小数 */
export function promotionText(pct: number | null | undefined): string {
  return typeof pct === "number" && Number.isFinite(pct) ? `${Math.round(pct)}%` : "—";
}

export interface TrendAxisColors { text: string; grid: string }

/**
 * 近 15 日图的两根数值轴：左边百分比（炸板率、两条溢价），右边连板高度（板）。
 * 全局图表主题把数值轴默认放在右侧，两根轴不各自写明位置就会叠在一起（标签互相压住）。
 * 右轴和左轴对齐刻度、不另画网格线，图上只有一套横线。
 */
export function trendAxes(colors: TrendAxisColors) {
  const label = { color: colors.text, fontSize: 11, hideOverlap: true };
  return [
    { type: "value" as const, position: "left" as const, splitNumber: 4, axisLabel: { ...label, formatter: "{value}%" },
      splitLine: { lineStyle: { color: colors.grid, type: "dashed" as const } } },
    { type: "value" as const, position: "right" as const, min: 0, minInterval: 1, alignTicks: true,
      axisLabel: { ...label, formatter: (v: number) => (Number.isInteger(v) ? `${v} 板` : "") }, splitLine: { show: false } },
  ];
}

/**
 * 横轴（15 个交易日）标哪几天：最多 max 个，等间隔，最后一天（当前复盘日）一定标。
 * 让图表自己排时窄格子里日期会首尾相接连成一串，所以按个数定间隔，不看宽度。
 */
export function trendLabelShown(index: number, total: number, max = 5): boolean {
  if (total <= max) return true;
  const step = Math.ceil(total / max);
  return (total - 1 - index) % step === 0;
}
