import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DataState, Freshness } from "@/components/ui/DataState";
import { fallbackNotesOf } from "../lib/fallbackNotes";
import { Gauge } from "lucide-react";
import { ContextHelp } from "@/components/ui/ContextHelp";
import { ReviewPlot } from "@/components/ReviewPlot";
import { GlassCard } from "@/components/ui/GlassCard";
import { usePalette } from "@/components/ui/chartPalette";
import { backend, withSignal } from "@/lib/backend";
import { cn } from "@/lib/utils";
import { cachedQuery, FINAL_TTL, isFinal, pastDay, type CachedQuery } from "@/lib/query/cached";
import { queryClient } from "@/lib/query/client";
import { queryKeys } from "@/lib/query/keys";
import { ReviewBadge } from "./ReviewBadge";
import { signClass } from "@/components/ui/numFormat";
import { promotionText, trendAxes, trendLabelShown } from "@/lib/boardMetricsView";

type Stage = "all" | "first" | "chain";
type Board = "main" | "all";
/** total 不含当天停牌的（没有涨跌幅可算）；suspended = 因此没算进去的只数，旧存档没有这一项 */
type Premium = { value: number | null; sample: number; total: number; suspended?: number };
type Metrics = {
  highest: number; up: number; broken: number | null; failure_rate: number | null;
  drawdown: number | null; drawdown_sample: number;
  up_premium: Premium | null; broken_premium: Premium | null;
  ladder: { count: number; promotion: number | null }[];
};
type SeriesRow = { date: string; values: Record<`${Board}:${Stage}`, Metrics> | null; complete?: boolean };
type Series = { date: string; series: SeriesRow[]; gap?: string | null; stale?: boolean };
/** 打板指标：当日一份、近 15 日一份；齐全 30 分钟，否则 90 秒。重取时上一份里有值、这次没值的日子沿用上一份 */
function metricsQuery(days: 1 | 15, namespace: string, limit: number, valid: (value: Series) => boolean): CachedQuery<Series, string> {
  const query: CachedQuery<Series, string> = cachedQuery<Series, string>({
    key: day => queryKeys.market.panel("board-metrics", days, day),
    id: day => day,
    persist: { namespace, limit, project: value => value, valid },
    fetch: async (day, { signal, refresh }) => {
      const previous = queryClient.getQueryData<Series>(query.key(day));
      const previousByDate = new Map(previous?.series.map(row => [row.date, row]));
      const result = await withSignal(signal, () => backend.shortlineView<Series>("review_board_metrics", { date: day, days, refresh }));
      if (result.date !== day) throw new Error("打板指标日期与所选复盘日不一致。");
      return { ...result, series: result.series.filter(point => point.date <= day)
        .map(point => point.values ? point : previousByDate.get(point.date) ?? point) };
    },
    acrossPeriods: pastDay,
    ttl: r => isFinal(r) ? FINAL_TTL : r.series.length === days && r.series.every(row => row.complete) ? 30 * 60_000 : 90_000,
  });
  return query;
}
export const dayQuery = metricsQuery(1, "board-metrics-day", 8,
  value => !!value?.date && Array.isArray(value.series) && value.series.some(row => row.date === value.date && row.values));
const trendQuery = metricsQuery(15, "board-metrics-trend-v2", 6,
  value => !!value?.date && Array.isArray(value.series) && value.series.some(row => row.values));
/** 本机有没有这一天的打板指标可以直接摆（信息流按它决定要不要等滚到附近才挂） */
export const hasBoardMetrics = (day: string) => dayQuery.has(day);

const periods = ["首板", "二板", "三板", "四板", "五板", "六板及以上"];
const stages = [["all", "全部"], ["first", "首板"], ["chain", "连板"]] as const;
const markets = [["main", "仅主板"], ["all", "全市场"]] as const;
const percent = (n: number | null | undefined, signed = false) =>
  n == null ? "—" : `${signed && n > 0 ? "+" : ""}${n.toFixed(2)}%`;

export function ReviewBoardMetrics({ day }: { day: string }) {
  const [stage, setStage] = useState<Stage>("all");
  const [board, setBoard] = useState<Board>("main");
  const dayRead = useQuery(dayQuery.options(day));
  // 近 15 日取数失败时，同一复盘日已有的图表仍可查看（查询层保留上一次的内容）
  const trendRead = useQuery(trendQuery.options(day));
  const row = dayRead.data?.series.find(row => row.date === day);
  const selected = row?.values ? row : undefined;
  const series = trendRead.data?.date === day ? trendRead.data.series : undefined;
  // 后台还在补的，一格都没有时照「正在取」画
  const loading = { metrics: dayRead.isFetching || !!dayRead.data?.stale, trend: trendRead.isFetching || !!trendRead.data?.stale };
  const error = dayRead.isError ? "当前复盘日打板指标暂未取到。"
    : dayRead.data && !selected ? dayRead.data.gap ?? "当前复盘日打板指标暂未取到。" : "";
  const palette = usePalette();

  const scope = `${board}:${stage}` as const;
  const current = selected?.date === day ? selected.values?.[scope] : null;
  const trend = useMemo(() => (series ?? []).filter(row => row.date <= day)
    .map(row => ({ date: row.date, m: row.values?.[scope] })), [series, day, scope]);
  const anyTrend = trend.some(row => row.m != null);
  const missingDates = trend.filter(({ m }) => !m).map(({ date }) => date.slice(5));
  const partialDates = trend.filter(({ m }) => m &&
    (m.failure_rate == null || m.broken_premium?.value == null || m.up_premium?.value == null))
    .map(({ date }) => date.slice(5));
  const option = useMemo(() => ({
    animation: false,
    color: [palette.primary, palette.fall, palette.rise, palette.benchmark],
    grid: { left: 44, right: 40, top: 30, bottom: 26 },
    // 四条线要有图例才分得清（全局主题默认不显示图例）
    legend: { show: true, top: 2, left: 0, itemGap: 12, itemWidth: 10, itemHeight: 2, icon: "rect", textStyle: { color: palette.text, fontSize: 11 } },
    tooltip: { trigger: "axis", backgroundColor: palette.tooltipBg, textStyle: { color: palette.tooltipText } },
    xAxis: { type: "category", data: trend.map(row => row.date.slice(5)),
      axisLabel: { color: palette.text, fontSize: 11, interval: (i: number) => trendLabelShown(i, trend.length) }, axisLine: { lineStyle: { color: palette.axis } } },
    yAxis: trendAxes(palette),
    series: [
      { name: "炸板率", values: trend.map(row => row.m?.failure_rate), axis: 0 },
      { name: "昨炸板溢价", values: trend.map(row => row.m?.broken_premium?.value), axis: 0 },
      { name: "昨涨停溢价", values: trend.map(row => row.m?.up_premium?.value), axis: 0 },
      { name: "连板高度", values: trend.map(row => row.m?.highest), axis: 1 },
    ].map(line => ({ name: line.name, type: "line", connectNulls: false, symbolSize: 4, lineStyle: { width: 1.65 }, yAxisIndex: line.axis,
      tooltip: { valueFormatter: (v: unknown) => typeof v === "number" ? line.axis ? `${v} 板` : percent(v) : "—" },
      data: line.values.map(n => n ?? null) })),
  }), [trend, palette]);
  const showNum = (n: number | null) => n == null ? "—" : n;
  const stats = current ? [
    { key: "连板高度", value: current.highest ? `${current.highest} 板` : "无封板" },
    { key: "炸板率", value: percent(current.failure_rate) },
    { key: "炸板 / 涨停", value: `${showNum(current.broken)} / ${current.up}` },
    { key: "炸板平均回撤", value: percent(current.drawdown, true), signed: current.drawdown, sample: current.drawdown_sample, total: current.broken },
    { key: "昨日涨停溢价", value: percent(current.up_premium?.value, true), signed: current.up_premium?.value,
      sample: current.up_premium?.sample, total: current.up_premium?.total, halted: current.up_premium?.suspended },
    { key: "昨日炸板溢价", value: percent(current.broken_premium?.value, true), signed: current.broken_premium?.value,
      sample: current.broken_premium?.sample, total: current.broken_premium?.total, halted: current.broken_premium?.suspended },
  ] : [];
  return <GlassCard className="min-w-0 rv-board">
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Gauge className="h-4 w-4 text-3" />打板指标</h3>
      <ReviewBadge>{day}</ReviewBadge>
      {/* 默认只数主板，和页面其余部分（全市场）的炸板率、首板数对不上：范围常显在标题旁 */}
      <ReviewBadge tone="blue" title="这一块按哪个范围统计，用下面的「仅主板 / 全市场」切换">{markets.find(([id]) => id === board)![1]}</ReviewBadge>
      <Freshness at={dayRead.dataUpdatedAt} fetching={dayRead.isFetching && dayRead.data !== undefined} error={dayRead.isError ? "重取失败" : ""} onRetry={() => void dayRead.refetch()} notes={fallbackNotesOf(dayRead.data)} />
      <ContextHelp>按东财收盘池统计，不含 ST。默认只数主板，页面其他地方的涨停、炸板率是全市场的。炸板率为炸板数除以涨停与炸板之和。回撤以触板价格为基准，溢价为前一交易日样本在本日的平均收盘涨跌幅。首板与连板按尝试封板前的连板数区分，均值只使用已取得报价的样本。</ContextHelp>
    </div>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
      <div role="group" aria-label="打板板位" className="inline-flex rounded-md border border-border/70 p-0.5">
        {stages.map(([id, label]) => <button key={id} type="button" aria-pressed={stage === id} onClick={() => setStage(id)}
          className={cn("rounded px-2 py-1", stage === id ? "bg-selected font-medium text-1" : "text-muted-foreground hover:text-foreground")}>{label}</button>)}
      </div>
      <div role="group" aria-label="打板市场范围" className="inline-flex rounded-md border border-border/70 p-0.5">
        {markets.map(([id, label]) => <button key={id} type="button" aria-pressed={board === id} onClick={() => setBoard(id)}
          className={cn("rounded px-2 py-1", board === id ? "bg-selected font-medium text-1" : "text-muted-foreground hover:text-foreground")}>{label}</button>)}
      </div>
    </div>
    {current ? <>
      <dl className="rv-stats grid grid-cols-2 gap-1.5 min-[460px]:grid-cols-3">
        {stats.map(stat => <div key={stat.key} className="min-w-0 rounded-lg border border-border/60 bg-muted/20 px-2 py-1.5">
          <dt className="text-xs text-muted-foreground">{stat.key}</dt>
          <dd className={cn("mt-1 text-base font-semibold tabular-nums", signClass(stat.signed))}>{stat.value}</dd>
          {stat.sample !== undefined && stat.total != null && stat.sample < stat.total &&
            <p className="text-micro text-muted-foreground">样本 {stat.sample} / {stat.total}</p>}
          {"halted" in stat && stat.halted ? <p className="text-micro text-muted-foreground">{stat.halted} 只停牌不计</p> : null}
        </div>)}
      </dl>
      <dl className="rv-tiers mt-2 grid grid-cols-3 gap-1.5">
        {current.ladder.map((row, i) => <div key={periods[i]} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 rounded border border-border/60 px-2 py-1 text-xs">
          <dt className="text-muted-foreground">{periods[i]}</dt>
          <dd className="font-semibold tabular-nums">{row.count}</dd>
          <i aria-hidden style={{width:100 * row.count / Math.max(1, ...current.ladder.map(t => t.count))+"%"}}/>
          {i > 0 && <span className="text-micro text-muted-foreground">晋级 {promotionText(row.promotion)}</span>}
        </div>)}
      </dl>
    </> : loading.metrics ? <DataState loading skeleton="metric" source="当日打板指标" />
      : error ? <DataState error={error} errorTitle="打板指标没取到" /> : <DataState status="empty" emptyText="所选交易日暂无可用打板数据。" />}
    <div className="mt-3 border-t border-border/60 pt-2">
      <h4 className="text-xs text-muted-foreground">近 15 个交易日</h4>
      {anyTrend ? <ReviewPlot option={option} label="打板指标" height={176} dates={trend.map(d=>d.date)}
        read={i => {
          const m = trend[i]?.m;
          return m ? <><span>炸板 <b>{percent(m.failure_rate)}</b></span><span>高度 {m.highest} 板</span>
            <span className="text-down">昨炸 {percent(m.broken_premium?.value, true)}</span>
            <span className="text-up">昨涨 {percent(m.up_premium?.value, true)}</span></> : "该日缺测";
        }} />
        : loading.trend ? <DataState loading skeleton="chart" /> : <DataState status="empty" emptyText="历史打板指标暂未取得。" />}
      {anyTrend && missingDates.length > 0 && <p className="text-micro leading-5 text-muted-foreground">
        {missingDates.join("、")} {trendRead.data?.stale ? "的数据正在补，补完就有。" : "未取得当日数据。"}
      </p>}
      {anyTrend && partialDates.length > 0 && <p className="text-micro leading-5 text-muted-foreground">
        {partialDates.join("、")} 部分指标缺数据。
      </p>}
    </div>
  </GlassCard>;
}
