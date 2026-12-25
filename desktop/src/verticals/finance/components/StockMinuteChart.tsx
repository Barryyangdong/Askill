/**
 * 个股当日分时：上半是价格线 + 均价线（虚线是昨收），下半是累计主力净流入（细柱，红正绿负）。
 *
 * 纯展示：数据由调用方取好传进来；没有分时点时什么都不画，空状态由调用方写。
 * 🔴 只画行情读数，不画买卖点或任何信号；红涨绿跌。
 */
import { useMemo } from "react";

import type { MinutePoint, StockMinute } from "../../../../../orchestrator/src/finance/contract/stock.ts";
import { EChart } from "./ui/EChart";
import { chartTokens } from "./ui/echartsTheme";
import { useThemeVersion } from "./ui/chartPalette";
import { formatNum } from "./ui/numFormat";

type Obj = Record<string, unknown>;
export type MinuteChartTokens = ReturnType<typeof chartTokens>;

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * A 股连续竞价时段的分钟刻度，共 241 个：09:30…11:30、13:01…15:00。
 * 按行情软件的惯例，13:00 和 11:30 是同一个刻度（午间休市前后的同一价），所以 13:00 的点落在 11:30 上。
 */
export function sessionMinutes(): string[] {
  const out: string[] = [];
  const push = (from: number, to: number) => { for (let m = from; m <= to; m++) out.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`); };
  push(9 * 60 + 30, 11 * 60 + 30);
  push(13 * 60 + 1, 15 * 60);
  return out;
}

const SLOTS = sessionMinutes();
const SLOT_INDEX = new Map(SLOTS.map((t, i) => [t, i]));
/** 横轴只标这几个整点 */
const AXIS_TICKS = new Set(["09:30", "10:30", "11:30", "14:00", "15:00"]);

/** 分时点按时间落到 241 个刻度上；没有的分钟留 null（半天、停牌、盘中都能按真实时间排开） */
function slotPoints(points: MinutePoint[]): (MinutePoint | null)[] {
  const out: (MinutePoint | null)[] = SLOTS.map(() => null);
  for (const p of points) {
    const key = p.time.slice(0, 5) === "13:00" ? "11:30" : p.time.slice(0, 5);
    const i = SLOT_INDEX.get(key);
    if (i === undefined) continue;
    // 13:00 并到 11:30 时，11:30 本身已有的点优先
    if (key === "11:30" && p.time.startsWith("13:00") && out[i]) continue;
    out[i] = p;
  }
  return out;
}

const fin = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);
const fmtPx = (x: number) => (Math.abs(x) < 10 ? x.toFixed(3) : x.toFixed(2));
const fmtMoney = (x: number | null | undefined, signed = false) =>
  formatNum(x, { scale: "auto", digits: fin(x) && Math.abs(x) >= 1e8 ? 2 : 0, signed });
/** 四舍五入后是 0 的写「0.00%」：昨收那条线的刻度是算出来的，会差一点点，不能写成「-0.00%」 */
const fmtPct = (x: number) => {
  const v = Math.abs(x) < 5e-5 ? 0 : x;
  return `${v > 0 ? "+" : ""}${(v * 100).toFixed(2)}%`;
};

/** 分时图纵轴半幅可取的涨跌幅档 */
const NICE_HALF = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1];

/** 分时图的 ECharts 配置；没有分时点返回 null */
export function minuteOption(data: StockMinute, t: MinuteChartTokens, opts: { compact?: boolean } = {}): Obj | null {
  if (!data.points.length) return null;
  const slots = slotPoints(data.points);
  const prev = fin(data.prev_close) && data.prev_close > 0 ? data.prev_close : null;
  const price = slots.map((p) => (p && fin(p.price) ? p.price : null));
  const avg = slots.map((p) => (p && fin(p.avg) ? p.avg : null));
  const net = slots.map((p) => (p && fin(p.main_net) ? p.main_net : null));
  const hasNet = net.some((x) => x !== null);

  // 有昨收时价格轴以昨收为中线上下对称，右侧涨跌幅轴和它一一对应
  let priceRange: { min: number; max: number } | null = null;
  if (prev !== null) {
    const devs = [...price, ...avg].filter(fin).map((x) => Math.abs(x - prev));
    // 半幅取整到常用的涨跌幅档（±1%、±2%…±10%、±12%、±20%…），刻度落在整齐的百分比上，价格是这些百分比对应的价
    const need = (Math.max(prev * 0.01, ...devs) / prev) * 1.02;
    const half = NICE_HALF.find((x) => x >= need - 1e-9) ?? need;
    const dev = prev * half;
    priceRange = { min: prev - dev, max: prev + dev };
  }

  const axisLabel = { color: t.text3, fontSize: 11 };
  const tooltipFormatter = (params: unknown) => {
    const first = Array.isArray(params) ? params[0] : params;
    const i = first && typeof first === "object" && typeof (first as Obj).dataIndex === "number" ? (first as Obj).dataIndex as number : -1;
    const p = slots[i];
    if (i < 0 || !p) return "";
    const chg = prev !== null && fin(p.price) ? p.price / prev - 1 : null;
    const tone = (x: number | null) => (x === null || x === 0 ? t.text1 : x > 0 ? t.up : t.down);
    const row = (k: string, v: string, color?: string) =>
      `<div style="display:flex;justify-content:space-between;gap:16px"><span style="opacity:.7">${k}</span><span style="font-variant-numeric:tabular-nums${color ? `;color:${color}` : ""}">${v}</span></div>`;
    return [
      `<div style="font-weight:600;margin-bottom:4px">${SLOTS[i]}</div>`,
      row("价", fin(p.price) ? fmtPx(p.price) : "—", tone(chg)),
      row("均价", fin(p.avg) ? fmtPx(p.avg) : "—"),
      row("涨跌幅", chg === null ? "—" : fmtPct(chg), tone(chg)),
      row("主力净流入", fmtMoney(p.main_net, true), tone(fin(p.main_net) ? p.main_net : null)),
    ].join("");
  };

  // containShape 关掉：不然画柱子的那块会往里收半根柱子，又和上面的价格线错开
  const xBase = { type: "category", data: SLOTS, boundaryGap: false, containShape: false, axisTick: { show: false }, axisLine: { lineStyle: { color: t.line } }, splitLine: { show: false } };
  const tickLabel = {
    ...axisLabel,
    interval: (_: number, v: string) => AXIS_TICKS.has(v),
    formatter: (v: string) => (v === "11:30" ? "11:30/13:00" : v),
  };
  const series: Obj[] = [
    {
      name: "价", type: "line", data: price, showSymbol: false, connectNulls: false,
      lineStyle: { width: 1.25, color: t.text1 }, itemStyle: { color: t.text1 },
      ...(prev !== null ? { markLine: { silent: true, symbol: "none", lineStyle: { type: "dashed", color: t.text3, width: 1 }, label: { show: false }, data: [{ yAxis: prev }] } } : {}),
    },
    { name: "均价", type: "line", data: avg, showSymbol: false, lineStyle: { width: 1, color: t.warn }, itemStyle: { color: t.warn } },
  ];
  // 累计主力净流入画成贴着零轴的细柱，正红负绿（逐根着色，不用分段 visualMap）
  if (hasNet) series.push({
    name: "主力净流入", type: "bar", xAxisIndex: 1, yAxisIndex: prev !== null ? 2 : 1, barCategoryGap: "20%",
    data: net.map((x) => (x === null ? "-" : { value: x, itemStyle: { color: x >= 0 ? t.up : t.down, opacity: 0.75 } })),
  });

  const yAxis: Obj[] = [
    // 有昨收时两根轴都按「昨收 ± 半幅」分 4 格：左边价格、右边涨跌幅、网格线三者对齐，不出现各算各的刻度
    { type: "value", position: "left", ...(priceRange ? { ...priceRange, interval: (priceRange.max - priceRange.min) / 4 } : { scale: true, splitNumber: 4 }),
      axisLabel: { ...axisLabel, formatter: (x: number) => fmtPx(x) }, axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: t.grid } } },
  ];
  if (prev !== null && priceRange) yAxis.push({
    type: "value", position: "right", min: priceRange.min / prev - 1, max: priceRange.max / prev - 1, interval: (priceRange.max - prev) / prev / 2,
    axisLabel: { ...axisLabel, formatter: (x: number) => fmtPct(x) }, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false },
  });
  if (hasNet) yAxis.push({
    type: "value", gridIndex: 1, position: "left", splitNumber: 2, scale: false,
    axisLabel: { ...axisLabel, formatter: (x: number) => fmtMoney(x) }, axisLine: { show: false }, axisTick: { show: false },
    splitLine: { lineStyle: { color: t.grid } },
  });

  return {
    animation: false,
    legend: { show: false },
    axisPointer: { link: [{ xAxisIndex: "all" }], label: { backgroundColor: t.bg2, color: t.text1 } },
    tooltip: {
      trigger: "axis", axisPointer: { type: "line", lineStyle: { color: t.lineStrong } }, formatter: tooltipFormatter,
      backgroundColor: t.bg2, borderColor: t.lineStrong, textStyle: { color: t.text1, fontSize: 12 },
    },
    grid: (() => {
      // 上下两块用同一组固定边距，按最长的刻度字留（「-3,000万」「+12.00%」；翻倍的新股是「+100.00%」）。
      // 主题默认按各自的刻度字让位（containLabel），两块会缩得不一样宽，价格线就对不上下面的时间
      const side = { left: 62, right: priceRange && prev && priceRange.max / prev > 1.99 ? 70 : 62, containLabel: false };
      return hasNet
        ? [{ ...side, top: 8, height: opts.compact ? "64%" : "60%" }, { ...side, top: opts.compact ? "76%" : "70%", height: opts.compact ? "16%" : "24%" }]
        : [{ ...side, top: 8, bottom: 24 }];
    })(),
    xAxis: hasNet
      ? [{ ...xBase, axisLabel: { show: false } }, { ...xBase, gridIndex: 1, axisLabel: tickLabel }]
      : [{ ...xBase, axisLabel: tickLabel }],
    yAxis,
    series,
  };
}

export function StockMinuteChart({ data, height = 320, compact = false }: { data: StockMinute; height?: number; compact?: boolean }) {
  const version = useThemeVersion();
  const option = useMemo(() => minuteOption(data, chartTokens(), { compact }), [data, version, compact]);
  if (!option) return null;
  return <EChart option={option} height={height} />;
}
