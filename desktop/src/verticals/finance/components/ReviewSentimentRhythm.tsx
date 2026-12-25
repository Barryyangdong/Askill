import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { DataState, Freshness } from "@/components/ui/DataState";
import { fallbackNotesOf } from "../lib/fallbackNotes";
import { Activity } from "lucide-react";
import { ContextHelp } from "@/components/ui/ContextHelp";
import { ReviewPlot, wash } from "@/components/ReviewPlot";
import { GlassCard } from "@/components/ui/GlassCard";
import { usePalette } from "@/components/ui/chartPalette";
import { backend, withSignal } from "@/lib/backend";
import { cachedQuery, FINAL_TTL, isFinal, keepStale, pastDay, serverStale } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { ReviewBadge } from "./ReviewBadge";

type DayPoint = { date: string; up: number | null; total: number | null; score: number | null };
type Rhythm = { date: string; series: DayPoint[]; stale?: boolean };

const emptyReason = "所选日期暂无可核验的收盘情绪节奏。";
/** 近 15 日情绪节奏：本机服务定稿的 7 天、跨交易阶段；15 天都齐 30 分钟，否则 90 秒 */
export const rhythmQuery = cachedQuery<Rhythm, string>({
  key: day => queryKeys.market.panel("sentiment-rhythm", day),
  id: day => day,
  persist: {
    namespace: "review-sentiment-rhythm", limit: 8, project: value => value,
    valid: value => !!value?.date && Array.isArray(value.series) && value.series.some(p => p.up !== null || p.score !== null),
  },
  fetch: async (day, { signal, refresh }) => {
    const result = await withSignal(signal, () => backend.shortlineView<Rhythm & { stale?: boolean }>("review_sentiment_rhythm", { date: day, refresh }));
    if (result.date !== day || !Array.isArray(result.series)) throw new Error(emptyReason);
    return keepStale(result, { date: day, series: result.series.filter(point => point.date <= day), ...(isFinal(result) ? { archive_final: true } : {}) });
  },
  acrossPeriods: pastDay,
  ttl: result => isFinal(result) ? FINAL_TTL : result.series.length === 15 && result.series.every(point => point.up !== null && point.score !== null)
    ? 30 * 60_000 : 90_000,
});

export function readRhythm(day: string, refresh: boolean) {
  return rhythmQuery.read(day, refresh);
}

const hasRhythm = (result: Rhythm) => result.series.some(point => point.up !== null || point.score !== null);

export const phaseOf = (score: number) => score < 40 ? "退潮" : score < 60 ? "震荡" : "升温";
const bands = ["rgba(36,169,113,.10)", "rgba(36,169,113,.10)", "rgba(205,148,43,.10)", "rgba(220,77,86,.09)", "rgba(220,77,86,.09)"];

export function ReviewSentimentRhythm({ day, height = 196 }: { day: string; height?: number }) {
  const query = useQuery(rhythmQuery.options(day));
  const data = query.data && hasRhythm(query.data) ? query.data : undefined;
  const filling = serverStale(query.data);
  const loading = query.isFetching || filling;
  const error = query.isError || (query.data && !data && !filling) ? emptyReason : "";
  const palette = usePalette();

  const selected = data?.date === day ? data : undefined;
  const latest = selected?.series.find(point => point.date === day);
  const missing = selected?.series.filter(point => point.up === null || point.score === null) ?? [];
  const option = useMemo(() => {
    if (!selected) return null;
    const lastIndex = selected.series.length - 1;
    // 只标最新值和极值（不给每个点都标数）
    const scores = selected.series.map(point => point.score);
    const valid = scores.filter((v): v is number => v != null);
    const hi = valid.length ? Math.max(...valid) : null, lo = valid.length ? Math.min(...valid) : null;
    const emphasis = (index: number) => index === lastIndex || (scores[index] != null && (scores[index] === hi || scores[index] === lo)
      && scores.indexOf(scores[index]) === index);
    return {
      color: [palette.rise, palette.primary],
      animation: false,
      grid: { left: 40, right: 32, top: 24, bottom: 29 },
      legend: { show: false },
      tooltip: { trigger: "axis", backgroundColor: palette.tooltipBg, textStyle: { color: palette.tooltipText } },
      xAxis: { type: "category", data: selected.series.map(point => point.date.slice(5)),
        axisLabel: { color: palette.text, hideOverlap: true, fontSize: 12 }, axisLine: { lineStyle: { color: palette.axis } } },
      // 两根数值轴：上涨家数在左、情绪读数在右（全局主题默认把数值轴都放右边，两根叠在一起标签会重叠）。
      // 情绪轴只标 0 / 40 / 60 / 100，正好是退潮 / 震荡 / 升温的分界；家数轴最多 4 个刻度。
      yAxis: [
        { type: "value", position: "left", min: 0, splitNumber: 3, axisLabel: { color: palette.text, fontSize: 12, hideOverlap: true,
            formatter: (v: number) => v >= 1000 ? `${(v / 1000).toLocaleString("zh-CN", { maximumFractionDigits: 1 })}k` : String(v) },
          axisLine: { show: false }, axisTick: { show: false },
          splitLine: { lineStyle: { color: palette.grid, type: "dashed" } } },
        { type: "value", position: "right", min: 0, max: 100, interval: 20, axisLine: { show: false }, axisTick: { show: false },
          axisLabel: { color: palette.text, fontSize: 12, formatter: (v: number) => (v === 0 || v === 40 || v === 60 || v === 100 ? String(v) : "") },
          splitArea: { show: true, areaStyle: { color: bands } }, splitLine: { show: false } },
      ],
      series: [
        { name: "上涨家数", type: "bar", data: selected.series.map(point => point.up), barMaxWidth: 24,
          itemStyle: { color: palette.rise, opacity: 0.62, borderRadius: [3, 3, 0, 0] },
          tooltip: { valueFormatter: (value: unknown) => value == null ? "缺数据" : `${value} 家` } },
        { name: "情绪读数", type: "line", yAxisIndex: 1, connectNulls: false, data: selected.series.map(point => point.score), symbolSize: 4,
          lineStyle: { color: palette.primary, width: 2 }, itemStyle: { color: palette.primary }, areaStyle: { color:wash(palette.primary,.18) },
          label: { show: true, color: palette.strong, position: "top", fontSize: 12,
            formatter: ({ value, dataIndex }: { value: unknown; dataIndex: number }) => value == null || !emphasis(dataIndex) ? "" : String(value) },
          tooltip: { valueFormatter: (value: unknown) => value == null ? "缺数据" : `${value} 分` } },
      ],
    };
  }, [selected, palette]);

  return <GlassCard className="mb-4 min-w-0 rv-rhythm">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><Activity className="h-4 w-4 text-3" />市场情绪节奏</h3>
      <ReviewBadge>{day} · 近 15 个交易日</ReviewBadge>
      <Freshness at={query.dataUpdatedAt} fetching={query.isFetching && query.data !== undefined} error={query.isError ? "重取失败" : ""} onRetry={() => void query.refetch()} notes={fallbackNotesOf(query.data)} />
      <ContextHelp>上涨家数来自通达信沪深京 A 股收盘日包，含符合条件的 ST 股，统计有成交且收盘价、昨收有效的股票。情绪读数取「上涨家数 ÷ 有效样本数」和「东财涨停家数 ÷ 东财涨跌停总家数」的平均值，换算为 0–100 分。两项按各自来源口径逐日计算。</ContextHelp>
    </div>
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {latest?.up != null && <span>上涨 <strong className="text-foreground tabular-nums">{latest.up}</strong> / {latest.total} 家</span>}
      {latest?.score != null && <ReviewBadge tone={latest.score >= 60 ? "gold" : "blue"}>{latest.score} 分 · {phaseOf(latest.score)}</ReviewBadge>}
      <span className="sm:ml-auto"><span style={{ color: palette.rise }}>●</span> 上涨家数 · 左轴　<span style={{ color: palette.primary }}>●</span> 情绪读数 · 右轴</span>
      <span>退潮 &lt; 40　震荡 40–59　升温 ≥ 60</span>
    </div>
    {option && selected ? <ReviewPlot option={option} height={height} label="情绪节奏" dates={selected.series.map(point => point.date)}
      read={i => {
        const point = selected.series[i]!;
        return <><span>上涨 {point.up ?? "—"} / {point.total ?? "—"}</span>
          <b>{point.score == null ? "—" : point.score+" 分 · "+phaseOf(point.score)}</b></>;
      }} /> :
      loading ? <DataState loading skeleton="chart" source="近 15 个交易日的收盘读数" /> : error ? <DataState error={error} errorTitle="情绪节奏没取到" /> : <DataState status="empty" emptyText={emptyReason} />}
    {option && (error || missing.length > 0) && <p role="status" className="text-xs text-muted-foreground">
      {error || `${missing.map(point => point.date.slice(5)).join("、")} ${filling ? "的读数正在补，补完就有。" : "部分读数缺失。"}`}
    </p>}
  </GlassCard>;
}
