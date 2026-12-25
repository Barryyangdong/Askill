import { useMemo } from "react";
import type { PageResult } from "@/lib/backend";
import { blockOf, yiText, type Breadth } from "@/lib/marketReview";
import { DataState } from "@/components/ui/DataState";
import { EChart } from "@/components/ui/EChart";
import { wash } from "@/components/ReviewPlot";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { usePalette } from "@/components/ui/chartPalette";
import { blockWhy } from "./common";
import { usePanelVariant } from "../panelVariant";

/** 涨跌分布横轴用短标签(23 档放得下、不用斜着排);全称在悬停提示里 */
const bucketShort = (key: number, label: string) =>
  key === 11 ? "涨停" : key === -11 ? "跌停" : key === 0 ? "平" : key === 10 ? ">9%" : key === -10 ? "<-9%"
    : label.replace(/^涨\s*/, "+").replace(/^跌\s*/, "-");

/** 三所家数与成交额：三行紧凑读数（信息流侧列用） */
export function ExchangeBreakdown({ breadth: B, done, error, onRetry }: { breadth: Breadth | null; done: boolean; error?: string; onRetry?: () => void }) {
  if (!B) return error ? <DataState error={error} errorTitle="三所家数没取到" onRetry={onRetry} />
    : done ? <DataState status="empty" emptyText="这一天的三所涨跌家数没取到。" emptyAction={onRetry && <button type="button" className="text-2 underline-offset-2 hover:text-1 hover:underline" onClick={onRetry}>重试</button>} />
    : <DataState loading skeleton="table" rows={3} source="涨跌面" />;
  return <div className="exchange-list">
    {B.exchanges.map(x => {
      const total = x.up == null || x.down == null || x.flat == null ? 0 : x.up + x.down + x.flat;
      return <div key={x.market} className="exchange-row">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-body text-1">{x.name}</span>
          <span className="num text-caption text-2">{yiText(x.amount)}</span>
        </div>
        <div className="exchange-bar" aria-hidden="true">
          {total > 0 && <><span className="bg-up" style={{ width: `${(x.up ?? 0) / total * 100}%` }} /><span className="bg-flat" style={{ width: `${(x.flat ?? 0) / total * 100}%` }} /><span className="bg-down" style={{ width: `${(x.down ?? 0) / total * 100}%` }} /></>}
        </div>
        <div className="flex items-baseline gap-3 text-caption text-3">
          <span>涨 <Num value={x.up} digits={0} colorBy="up" /></span>
          <span>平 <Num value={x.flat} digits={0} /></span>
          <span>跌 <Num value={x.down} digits={0} colorBy="down" /></span>
        </div>
      </div>;
    })}
    <div className="flex items-baseline justify-between gap-2 border-t border-line pt-2 text-caption">
      <span className="text-3">三所合计</span><span className="num text-1">{yiText(B.amount)}</span>
    </div>
  </div>;
}

/**
 * 个股涨跌分布：分档柱 + 三所家数表。数据缺失 / 加载 / 出错统一用 DataState。
 * part="chart" 只画分档柱（信息流里三所家数另放侧列，口径说明收进标题旁 ⓘ）。
 */
export function BreadthCard({ breadth: B, page, done, error, onRetry, part = "all" }: {
  breadth: Breadth | null; page: PageResult | null; done: boolean; error?: string; onRetry?: () => void; part?: "all" | "chart";
}) {
  const palette = usePalette();
  const chartOnly = part === "chart";
  // 看板格比信息流窄：23 档标签放不下时让图表自己隐藏重叠的，不硬排
  const board = usePanelVariant() === "board";
  const option = useMemo(() => B && B.buckets.length ? {
    grid: { left: 4, right: 4, top: 16, bottom: 3, containLabel:true },
    tooltip: { trigger: "axis", formatter: (ps: { dataIndex: number; value: number }[]) => `${B.buckets[ps[0]!.dataIndex]!.label}:${ps[0]!.value} 只` },
    xAxis: { type: "category", data: B.buckets.map((b) => bucketShort(b.key, b.label)), axisLabel: board ? { hideOverlap: true } : { interval: 0, hideOverlap: true, fontSize:11 } },
    yAxis: { type: "value", position: "right", splitNumber: 3 },
    series: [{
      type: "bar", barMaxWidth: 28, barWidth:"69%",
      data: B.buckets.map((b) => ({ value: b.count, itemStyle: { color: wash(b.key > 0 ? palette.rise : b.key < 0 ? palette.fall : palette.text,.92), borderRadius:[2,2,0,0] } })),
      // 只标两头（涨停 / 跌停）和最高的一档，其余看 tooltip
      label: { show: true, position: "top", fontSize: 11, color: palette.text,
        formatter: (p: { dataIndex: number; value: number }) => {
          const b = B.buckets[p.dataIndex]!;
          const peak = Math.max(...B.buckets.map(x => x.count));
          return Math.abs(b.key) === 11 || b.count === peak ? String(p.value) : "";
        } },
    }],
  } : null, [B, palette, board, chartOnly]);
  const summary = B && <span className="num min-w-0 truncate text-caption text-3">上涨 {B.up ?? "—"} · 平盘 {B.flat ?? "—"} · 下跌 {B.down ?? "—"} · {B.fromDailyBars ? "涨超 5%" : "涨 5% 以上"} {B.up5 ?? "—"} · {B.fromDailyBars ? "跌超 5%" : "跌 5% 以上"} {B.down5 ?? "—"}</span>;
  const retry = onRetry && <button type="button" className="text-2 underline-offset-2 hover:text-1 hover:underline" onClick={onRetry}>重试</button>;
  return (
    <Panel title="个股涨跌分布" meta={B?.date} actions={summary} className={chartOnly ? undefined : "mb-2"}>
      {!chartOnly && B?.fromDailyBars && <p className="mb-2 text-caption text-3">通达信盘后日行情 · 以收盘对昨收计算，涨跌幅每 1% 一档，超过 9% 的两档含涨跌停。</p>}
      {!chartOnly && B?.exchangeFromDailyBars && !B.fromDailyBars && <p className="mb-2 text-caption text-3">分布按东方财富盘后归档统计，涨停和跌停分别单列。下表按通达信日行情统计，各所家数与图表覆盖范围可能不同。</p>}
      {!B ? (
        error ? <DataState error={error} errorTitle="收盘涨跌分布没取到" onRetry={onRetry} />
          : done ? <DataState status="empty" emptyText={`收盘涨跌分布没取到：${blockWhy(blockOf(page, "breadth")).replace(/[。.]+$/, "")}。`} emptyAction={retry} />
          : <DataState loading skeleton="chart" source="涨跌分布（全市场日行情）" />
      ) : <>
        {option ? <EChart option={option} height={chartOnly ? 152 : 180} /> : <p className="text-caption text-3">该日仅取得涨跌家数，涨跌幅分档暂缺。</p>}
        {B.scope === "ex_st" && <p className="mt-1 text-micro text-3">分布不含 ST，和页头的家数差在这里。</p>}
        {!chartOnly && <div className="mt-2 overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr className="border-b border-line text-left text-3">{["", "上涨", "下跌", "平盘", "成交额"].map((h) => <th key={h} className="px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {B.exchanges.map((x) => (
                <tr key={x.market} className="border-b border-line">
                  <td className="px-2 py-1.5 text-2">{x.name}</td>
                  <td className="px-2 py-1.5"><Num value={x.up} digits={0} colorBy="up" /></td>
                  <td className="px-2 py-1.5"><Num value={x.down} digits={0} colorBy="down" /></td>
                  <td className="px-2 py-1.5"><Num value={x.flat} digits={0} /></td>
                  <td className="px-2 py-1.5 num">{yiText(x.amount)}</td>
                </tr>
              ))}
              <tr><td className="px-2 py-1.5 text-3">合计</td><td colSpan={3} className="px-2 py-1.5 text-micro text-3">{B.exchangeFromDailyBars ? "通达信沪深京有成交且收盘、昨收有效的 A 股，剔除 B 股、基金和停牌股票。" : "三所家数口径与上面的分布不同。"}</td><td className="px-2 py-1.5 num">{yiText(B.amount)}</td></tr>
            </tbody>
          </table>
        </div>}
      </>}
    </Panel>
  );
}
