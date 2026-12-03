/**
 * 模式的资金曲线：上面是总资产（最大回撤那一段换成跌色并垫一层底色，虚线是初始资金），下面是每天的仓位。模式概览和模式报告都用它。
 * 数字是回测报告里逐日记的虚拟账户，这里只画。
 */
import { useMemo } from "react";

import type { ModeCurvePoint, ModeDrawdown } from "@/lib/tactics";
import { EChart } from "@/components/ui/EChart";
import { usePalette } from "@/components/ui/chartPalette";

const wan = (v: number) => (Math.abs(v) >= 10000 ? `${(v / 10000).toFixed(v % 10000 === 0 ? 0 : 1)} 万` : String(Math.round(v)));

export function EquityCurve({ curve, drawdown, initial, height = 240 }: { curve: readonly ModeCurvePoint[]; drawdown?: ModeDrawdown | null; initial?: number | null; height?: number }) {
  const p = usePalette();
  const option = useMemo(() => {
    const dates = curve.map((c) => c.date);
    // 最大回撤那一段：从回撤前的高点到最低点，单独画成一条带底色的线
    const from = drawdown?.pct && drawdown.peak_date ? dates.indexOf(drawdown.peak_date) : -1;
    const to = drawdown?.pct && drawdown.trough_date ? dates.indexOf(drawdown.trough_date) : -1;
    const dd = from >= 0 && to > from;
    return {
      animation: false,
      grid: [{ left: 8, right: 56, top: 12, height: height - 110 }, { left: 8, right: 56, bottom: 26, height: 44 }],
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
        { type: "category", data: dates, gridIndex: 0, axisLabel: { show: false }, axisTick: { show: false }, boundaryGap: false },
        { type: "category", data: dates, gridIndex: 1, axisTick: { show: false }, boundaryGap: false, axisLabel: { fontSize: 11 } },
      ],
      yAxis: [
        { type: "value", gridIndex: 0, position: "right", scale: true, splitNumber: 4, axisTick: { show: false }, axisLabel: { formatter: wan, fontSize: 11 } },
        { type: "value", gridIndex: 1, position: "right", min: 0, max: 100, interval: 100, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { formatter: "{value}%", fontSize: 11 } },
      ],
      series: [
        {
          type: "line", name: "总资产", xAxisIndex: 0, yAxisIndex: 0, data: curve.map((c) => c.equity), showSymbol: false, lineStyle: { width: 1.5, color: p.primary }, itemStyle: { color: p.primary },
          markLine: initial ? { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: p.text, type: "dashed", width: 1 }, data: [{ yAxis: initial }] } : undefined,
        },
        ...(dd ? [{
          type: "line", name: "最大回撤", xAxisIndex: 0, yAxisIndex: 0, data: curve.map((c, i) => (i >= from && i <= to ? c.equity : "-")), showSymbol: false, silent: true,
          lineStyle: { width: 1.5, color: p.fall }, itemStyle: { color: p.fall }, areaStyle: { color: p.fall, opacity: 0.1 },
        }] : []),
        { type: "bar", name: "仓位", xAxisIndex: 1, yAxisIndex: 1, data: curve.map((c) => c.position_pct), barCategoryGap: "10%", itemStyle: { color: p.text, opacity: 0.55 } },
      ],
    };
  }, [curve, drawdown, initial, height, p]);
  if (curve.length < 2) return <p className="text-caption text-3">交易日不到两天，画不出资金曲线。</p>;
  return <EChart option={option} height={height} />;
}
