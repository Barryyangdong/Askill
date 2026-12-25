/**
 * 模式的资金曲线：上面是总资产，下面是每天的仓位。模式概览和模式报告都用它。
 * 最大回撤用区域标注（markArea）铺出起止区间，峰值和谷值各标一个点（markPoint），虚线是初始资金（markLine）；
 * 图上不放图例块，说明写在图上方那一行。数字是回测报告里逐日记的虚拟账户，这里只画。
 */
import { useMemo } from "react";

import type { ChartPalette } from "@/lib/backtestView";
import type { ModeCurvePoint, ModeDrawdown } from "@/lib/tactics";
import { EChart } from "@/components/ui/EChart";
import { usePalette } from "@/components/ui/chartPalette";

const wan = (v: number) => (Math.abs(v) >= 10000 ? `${(v / 10000).toFixed(v % 10000 === 0 ? 0 : 1)} 万` : String(Math.round(v)));

/** 最大回撤在曲线上的起止：峰值日和谷值日都在曲线里、且谷在峰之后才标 */
export function drawdownSpan(curve: readonly ModeCurvePoint[], drawdown?: ModeDrawdown | null): { from: number; to: number; peak: ModeCurvePoint; trough: ModeCurvePoint } | null {
  if (!drawdown?.pct || !drawdown.peak_date || !drawdown.trough_date) return null;
  const from = curve.findIndex((c) => c.date === drawdown.peak_date), to = curve.findIndex((c) => c.date === drawdown.trough_date);
  return from >= 0 && to > from ? { from, to, peak: curve[from]!, trough: curve[to]! } : null;
}

/** 图的配置（纯函数，测试直接看它标了什么） */
export function equityOption(curve: readonly ModeCurvePoint[], drawdown: ModeDrawdown | null | undefined, initial: number | null | undefined, height: number, p: ChartPalette) {
  const dates = curve.map((c) => c.date);
  const dd = drawdownSpan(curve, drawdown);
  const point = (c: ModeCurvePoint, name: string, color: string, position: "top" | "bottom") => ({
    name, coord: [c.date, c.equity], itemStyle: { color, borderColor: p.neutral, borderWidth: 1 },
    label: { show: true, position, distance: 5, color, fontSize: 11, formatter: `${name} ${wan(c.equity)}` },
  });
  return {
    animation: false,
    // 两块自己定左右边距：主题默认各按自己的刻度字让位，「100.5 万」比「100%」宽，上下就对不上同一天；
    // 两边也都留半格（boundaryGap）：柱子要占一格宽，线不留的话头尾会各偏出去半格
    grid: [{ left: 34, right: 60, top: 18, height: height - 116, containLabel: false }, { left: 34, right: 60, bottom: 26, height: 44, containLabel: false }],
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    tooltip: {
      trigger: "axis",
      formatter: (items: { dataIndex: number }[]) => {
        const c = curve[items[0]?.dataIndex ?? -1];
        if (!c) return "";
        return `${c.date}<br/>总资产 ${Math.round(c.equity).toLocaleString("zh-CN")}<br/>当日 ${c.day_return_pct > 0 ? "+" : ""}${c.day_return_pct.toFixed(2)}%<br/>回撤 ${c.drawdown_pct.toFixed(2)}%<br/>仓位 ${c.position_pct.toFixed(1)}% · 持有 ${c.holdings} 只${c.no_new ? "<br/>风控：不开新仓" : ""}`;
      },
    },
    xAxis: [
      { type: "category", data: dates, gridIndex: 0, axisLabel: { show: false }, axisTick: { show: false }, boundaryGap: true },
      { type: "category", data: dates, gridIndex: 1, axisTick: { show: false }, boundaryGap: true, axisLabel: { fontSize: 11 } },
    ],
    yAxis: [
      { type: "value", gridIndex: 0, position: "right", scale: true, splitNumber: 4, axisTick: { show: false }, axisLabel: { formatter: wan, fontSize: 11 } },
      { type: "value", gridIndex: 1, position: "right", min: 0, max: 100, interval: 100, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { formatter: "{value}%", fontSize: 11 } },
    ],
    series: [
      {
        type: "line", name: "总资产", xAxisIndex: 0, yAxisIndex: 0, data: curve.map((c) => c.equity), showSymbol: false, lineStyle: { width: 1.5, color: p.primary }, itemStyle: { color: p.primary },
        markLine: initial ? { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: p.text, type: "dashed", width: 1 }, data: [{ yAxis: initial }] } : undefined,
        // 最大回撤：从回撤前的高点那天到最低点那天，整段铺一层跌色的底
        markArea: dd ? { silent: true, itemStyle: { color: p.fall, opacity: 0.12 }, label: { show: false }, data: [[{ xAxis: dd.peak.date }, { xAxis: dd.trough.date }]] } : undefined,
        markPoint: dd ? { silent: true, symbol: "circle", symbolSize: 7, data: [point(dd.peak, "峰", p.strong, "top"), point(dd.trough, "谷", p.fall, "bottom")] } : undefined,
      },
      { type: "bar", name: "仓位", xAxisIndex: 1, yAxisIndex: 1, data: curve.map((c) => c.position_pct), barCategoryGap: "10%", itemStyle: { color: p.text, opacity: 0.55 } },
    ],
  };
}

const swatch = "inline-block shrink-0 align-middle";

/** 图上方那一行说明：总资产、最大回撤区间和起止、峰值谷值、初始资金、仓位。代替图例块 */
export function EquityLegend({ curve, drawdown, initial }: { curve: readonly ModeCurvePoint[]; drawdown?: ModeDrawdown | null; initial?: number | null }) {
  const dd = drawdownSpan(curve, drawdown);
  return (
    <p className="num mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-micro text-3" aria-label="图例">
      <span><span className={swatch} style={{ width: 12, height: 2, background: "hsl(var(--text-1))" }} aria-hidden="true" /> 总资产</span>
      {dd && drawdown ? <>
        <span><span className={swatch} style={{ width: 10, height: 10, background: "hsl(var(--down) / .25)" }} aria-hidden="true" /> 最大回撤区间 <span className="text-2">{dd.peak.date} 至 {dd.trough.date}</span>，回撤 <span className="text-down">{Math.abs(drawdown.pct ?? 0).toFixed(2)}%</span></span>
        <span><span className={`${swatch} rounded-full`} style={{ width: 7, height: 7, background: "hsl(var(--text-1))" }} aria-hidden="true" /> 峰值 <span className="text-2">{Math.round(dd.peak.equity).toLocaleString("zh-CN")}</span></span>
        <span><span className={`${swatch} rounded-full`} style={{ width: 7, height: 7, background: "hsl(var(--down))" }} aria-hidden="true" /> 谷值 <span className="text-2">{Math.round(dd.trough.equity).toLocaleString("zh-CN")}</span></span>
      </> : <span>区间里总资产没有回撤过，没有回撤区间可标</span>}
      {initial ? <span><span className={swatch} style={{ width: 12, borderTop: "1px dashed hsl(var(--text-3))" }} aria-hidden="true" /> 初始资金 <span className="text-2">{Math.round(initial).toLocaleString("zh-CN")}</span></span> : null}
      <span><span className={swatch} style={{ width: 6, height: 10, background: "hsl(var(--text-3) / .55)" }} aria-hidden="true" /> 下方每天的仓位</span>
    </p>
  );
}

export function EquityCurve({ curve, drawdown, initial, height = 240 }: { curve: readonly ModeCurvePoint[]; drawdown?: ModeDrawdown | null; initial?: number | null; height?: number }) {
  const p = usePalette();
  const option = useMemo(() => equityOption(curve, drawdown, initial, height, p), [curve, drawdown, initial, height, p]);
  if (curve.length < 2) return <p className="text-caption text-3">交易日不到两天，画不出资金曲线。</p>;
  return <><EquityLegend curve={curve} drawdown={drawdown} initial={initial} /><EChart option={option} height={height} /></>;
}
