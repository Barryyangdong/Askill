import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { Panel } from "@/components/ui/Panel";
import { DataState, Freshness } from "@/components/ui/DataState";
import { fallbackNotesOf } from "../lib/fallbackNotes";
import { Num } from "@/components/ui/Num";
import { Delta } from "@/components/ui/Delta";
import { ReviewPlot, wash } from "@/components/ReviewPlot";
import { usePalette } from "@/components/ui/chartPalette";
import { backend, num, rows, withSignal } from "@/lib/backend";
import { parseChartSettings } from "@/lib/chartAnnotations";
import { useLocalPreference } from "../hooks/useLocalPreference";
import { cachedQuery, isFinal, keepStale, readReply, serverStale, snapshotStore } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { clipOutliers, clipSegments } from "../review/outlier";

const trendDays = 15;
const chartHeight = 246;
const archiveTtl = 7 * 86_400_000;
const emptyText = "该交易日暂无可用分时记录。腾讯提供最近五个交易日，本机已保存的分时可继续查看。";
export const sessionTimes = ([[570, 690], [780, 900]] as const).flatMap(([start, end]) =>
  Array.from({ length: end - start + 1 }, (_, i) => {
    const minute = start + i;
    return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  }));
const axisTicks = new Set(["09:30", "10:30", "11:30", "14:00", "15:00"]);

/** broken / broken_rate：炸板家数 / 炸板率（0–1）。后端给了就叠一条炸板率折线，没给就不画。 */
type LimitPoint = { date: string; up: number | null; down: number | null; broken?: number | null; broken_rate?: number | null };
type MinutePoint = { price: number | null; amount: number | null };
type MinuteView = { day: string; points: MinutePoint[]; baseline: number | null; complete: boolean };

/** 本机服务说已定稿（进了复盘数据仓）的日子 */
const finalLimits = new Set<string>();

/** 近 15 日涨跌停：本机服务定稿的、或 15 天都齐的本机归档 7 天，否则 90 秒 */
export const limitsQuery = cachedQuery<LimitPoint[], string>({
  key: day => queryKeys.market.panel("limit-trend", day),
  id: day => day,
  persist: { namespace: "limit-trend", archive: true, limit: 12, project: x => x, valid: x => Array.isArray(x) && x.length > 0 },
  fetch: async (day, { signal, refresh }) => {
    const result = await withSignal(signal, () => backend.shortlineView<{ date: string; series: LimitPoint[]; stale?: boolean }>("shortline_limit_trend", { date: day, refresh }));
    if (result.date !== day) throw new Error("涨跌停趋势返回的日期与所选复盘日不一致。");
    if (isFinal(result)) finalLimits.add(day); else finalLimits.delete(day);
    return keepStale(result, result.series.filter(s => s.date <= day));
  },
  // 保留期以外的日子源站不再给，本机服务定稿时允许它们空着；只看「15 天都非空」的话这类日子永远只算 90 秒
  ttl: (points, day) => finalLimits.has(day) || (points.length === trendDays && points.every(p => p.up !== null && p.down !== null)) ? archiveTtl : 90_000,
});

export function readLimits(day: string, refresh: boolean) {
  return limitsQuery.read(day, refresh);
}

// 完整的一天分时存进本机归档（腾讯只给最近五个交易日，之前存过的继续可看）
const minuteArchive = snapshotStore<MinuteView>({
  namespace: "sh-index-minutes", archive: true, limit: 24, project: x => x,
  valid: x => !!x?.complete && Array.isArray(x.points) && x.points.length === sessionTimes.length,
});

/** 上证分时：完整的一天 7 天；不完整 1 分钟；取不到时有归档用归档 */
export const minutesQuery = cachedQuery<MinuteView, string>({
  key: day => queryKeys.market.panel("index-minutes", day),
  id: day => day,
  fallback: day => minuteArchive.peek(day),
  fetch: async (day, { signal, refresh }) => {
    const archived = minuteArchive.peek(day)?.value;
    if (archived && !refresh) return archived;
    try {
      const reply = await withSignal(signal, () => backend.fetch("cn_review_index_minutes", { args: { date: day }, refresh }));
      const view = readReply(reply, ({ envelope }) => {
        if (!["ok", "partial"].includes(envelope.status) || envelope.extra?.date !== day ||
            !envelope.evidence.length || envelope.evidence.some(item => item.period !== day)) throw new Error(emptyText);
        const lookup = new Map(rows(envelope).map(row => [row.key, row.fields]));
        const points = sessionTimes.map(time => {
          const fields = lookup.get("minute|" + time);
          return { price: num(fields?.index_minute_price), amount: num(fields?.index_minute_amount) };
        });
        if (!points.some(p => p.price !== null)) throw new Error(emptyText);
        const complete = envelope.extra.complete === true && points.every(p => p.price !== null && p.amount !== null);
        return { day, points, baseline: num(lookup.get("baseline")?.index_minute_prev_close), complete };
      });
      if (view.complete) minuteArchive.save(day, view, Date.now() + archiveTtl);
      return view.complete || !archived ? view : archived;
    } catch (e) {
      if (archived) return archived;
      throw e;
    }
  },
  ttl: view => view.complete ? archiveTtl : 60_000,
});

/** 本机有没有这一天的分时 / 涨停走势可以直接摆（信息流按它决定要不要等滚到附近才挂） */
export const hasMarketCharts = (day: string) => limitsQuery.has(day) && minutesQuery.has(day);

/** 一张图的取数：查询层的三态 → 图要的 data / error / loading */
function useReviewChart<T>(options: ReturnType<typeof limitsQuery.options> | ReturnType<typeof minutesQuery.options>) {
  const query = useQuery(options as Parameters<typeof useQuery>[0]);
  return {
    data: query.data as T | undefined,
    error: query.isError ? (query.error instanceof Error ? query.error.message : "数据暂时未取到。") : "",
    // 后台还在补：一格都没有时照「正在取」画
    loading: query.isFetching || serverStale(query.data),
    filling: serverStale(query.data),
    fresh: <Freshness at={query.dataUpdatedAt} fetching={query.isFetching && query.data !== undefined} error={query.isError ? "重取失败" : ""} onRetry={() => void query.refetch()} notes={fallbackNotesOf(query.data)} />,
  };
}

/** height：图的高度（信息流里用矮一些的） */
type ChartProps = { day: string; height?: number };

export function ReviewMarketCharts(props: ChartProps) {
  return <div className="rv-market-charts">
    <ReviewIndexIntraday {...props} />
    <ReviewLimitTrend {...props} />
  </div>;
}

/** 口径说明收进标题旁的 ⓘ，悬停 / 聚焦可见 */
function Caliber({ text }: { text: string }) {
  return <span tabIndex={0} title={text} aria-label={`口径：${text}`} className="inline-flex cursor-help text-3 hover:text-1">
    <Info className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
  </span>;
}

/** 内联图例：● 涨停 146 */
function LegendDot({ color, label, children }: { color: string; label: string; children: React.ReactNode }) {
  return <span className="inline-flex items-center gap-1 text-caption text-2">
    <span className="status-dot" style={{ background: color }} aria-hidden="true" />{label} {children}
  </span>;
}

const rateOf = (p: LimitPoint) => {
  if (typeof p.broken_rate === "number") return p.broken_rate * 100;
  if (typeof p.broken === "number" && typeof p.up === "number" && p.up + p.broken > 0) return p.broken / (p.up + p.broken) * 100;
  return null;
};

export function ReviewLimitTrend({ day, height = chartHeight }: ChartProps) {
  const { data, error, loading, filling, fresh } = useReviewChart<LimitPoint[]>(limitsQuery.options(day));
  const palette = usePalette();
  const available = data?.filter(p => p.up !== null || p.down !== null).length ?? 0;
  const last = data?.find(p => p.date === day);
  const option = useMemo(() => {
    if (!data) return null;
    const ups = data.map(p => p.up);
    const downs = data.map(p => p.down);
    const rates = data.map(rateOf);
    const hasRate = rates.some(r => r !== null);
    const lastIndex = data.length - 1;
    const argmax = (xs: (number | null)[]) => xs.reduce<number>((best, v, i) => v !== null && (best < 0 || v > (xs[best] ?? -1)) ? i : best, -1);
    const upPeak = argmax(ups);
    const downPeak = argmax(downs);
    // 异常值（如涨停 417 家对平时 30–60 家）：按其余日子定刻度，这根柱子截断、另标真实值（规则见 review/outlier.ts）
    const upClip = clipOutliers(ups), downClip = clipOutliers(downs);
    const upCut = new Set(upClip.clipped), downCut = new Set(downClip.clipped);
    // 上下对称的整齐刻度：-b, -b/2, 0, b/2, b（b 取 20 的倍数，顶上留出标签位置）
    const bound = Math.max(upClip.bound, downClip.bound);
    // 只标最新点和区间极值，其余数值看 tooltip；截断的柱子标在柱头上
    const side = (values: (number | null)[], cut: Set<number>, keep: Set<number>, color: string, position: "top" | "bottom") => {
      const sign = position === "bottom" ? -1 : 1;
      const label = (value: number) => ({ show: true, position, color, fontSize: 11, fontWeight: 600, formatter: String(value) });
      const segs = values.map((v, i) => clipSegments(v, cut.has(i), bound));
      return {
        main: segs.map((seg, i) => seg.main === null ? null : { value: sign * seg.main, label: keep.has(i) && !cut.has(i) ? label(values[i]!) : { show: false } }),
        gap: segs.map(seg => seg.gap === null ? null : sign * seg.gap),
        tip: segs.map((seg, i) => seg.tip === null ? null : { value: sign * seg.tip, label: label(values[i]!) }),
        any: cut.size > 0,
      };
    };
    const up = side(ups, upCut, new Set([lastIndex, upPeak]), palette.rise, "top");
    const down = side(downs, downCut, new Set([lastIndex, downPeak]), palette.fall, "bottom");
    const positionForBar = (name: string) => name.startsWith("跌") ? [0, 0, 2, 2] : [2, 2, 0, 0];
    const bar = (name: string, color: string, data: unknown[]) => ({ name, type: "bar", stack: "limit", barMaxWidth: 18, itemStyle: { color, opacity: .85, borderRadius: positionForBar(name) }, data });
    return {
      animation: false,
      grid: { left: 8, right: 6, top: 18, bottom: 3, containLabel: true },
      tooltip: { trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(127,127,127,.08)" } },
        formatter: (items: { dataIndex: number }[]) => {
          const index = items[0]?.dataIndex ?? 0;
          const p = data[index];
          if (!p) return "";
          const r = rateOf(p);
          const cut = upCut.has(index) || downCut.has(index) ? "<br/>超出刻度，柱子已截断" : "";
          return `${p.date}<br/>涨停 ${p.up ?? "缺"} 家　跌停 ${p.down ?? "缺"} 家${r === null ? "" : `<br/>炸板率 ${r.toFixed(1)}%`}${cut}`;
        } },
      xAxis: { type: "category", data: data.map(p => p.date.slice(5)), axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: "value", position: "left", min: -bound, max: bound, interval: bound / 2,
          axisLabel: { fontSize:11, formatter: (v: number) => String(Math.abs(v)) } },
        ...(hasRate ? [{ type: "value", position: "right", min: 0, max: 100, splitNumber: 4, splitLine: { show: false },
          axisLabel: { fontSize:11, formatter: "{value}%" } }] : []),
      ],
      series: [
        bar("涨停", palette.rise, up.main),
        bar("跌停", palette.fall, down.main),
        // 截断的柱子：断口（透明）+ 柱头（标真实值）
        ...(up.any ? [bar("涨停断口", "transparent", up.gap), bar("涨停柱头", palette.rise, up.tip)] : []),
        ...(down.any ? [bar("跌停断口", "transparent", down.gap), bar("跌停柱头", palette.fall, down.tip)] : []),
        ...(hasRate ? [{ name: "炸板率", type: "line", yAxisIndex: 1, data: rates, symbol: "none", connectNulls: false,
          lineStyle: { color: palette.benchmark, width: 1.5 }, itemStyle: { color: palette.benchmark } }] : []),
      ],
    };
  }, [data, palette]);
  const cutNote = useMemo(() => {
    if (!data) return "";
    const ups = clipOutliers(data.map(p => p.up)).clipped.map(i => `${data[i]!.date.slice(5)} 涨停 ${data[i]!.up} 家`);
    const downs = clipOutliers(data.map(p => p.down)).clipped.map(i => `${data[i]!.date.slice(5)} 跌停 ${data[i]!.down} 家`);
    const all = [...ups, ...downs];
    return all.length ? `${all.join("、")}远高于其余交易日，柱子按其余日子的刻度截断，标的是真实值。` : "";
  }, [data]);
  const lastRate = last ? rateOf(last) : null;
  return <Panel className="min-w-0"
    title={<span className="inline-flex items-center gap-1.5">涨跌停家数<Caliber text={`近 ${trendDays} 个交易日，东财收盘涨停池和跌停池口径，不含 ST。只统计已收盘且有证据的读数，缺值时柱子留空。`} />{fresh}</span>}
    meta={last ? <span className="inline-flex items-center gap-3">
      <LegendDot color={palette.rise} label="涨停"><Num value={last.up} digits={0} className="text-1" /></LegendDot>
      <LegendDot color={palette.fall} label="跌停"><Num value={last.down} digits={0} className="text-1" /></LegendDot>
      {lastRate !== null && <LegendDot color={palette.benchmark} label="炸板率"><Num value={lastRate} digits={1} unit="%" className="text-1" /></LegendDot>}
    </span> : `近 ${trendDays} 个交易日`}>
    <DataState loading={loading && !available} error={!available ? error : ""} empty={!available}
      emptyText="这几天没有已核验的涨跌停读数" errorTitle="涨跌停趋势没取到" skeleton="chart">
      {option && data && <ReviewPlot option={option} height={height < 180 ? height : height - 24} label="涨跌停家数" dates={data.map(d => d.date)}
        read={i => {
          const point = data[i]!;
          const rate = rateOf(point);
          return <><span className="text-up">涨停 {point.up ?? "—"}</span><span className="text-down">跌停 {point.down ?? "—"}</span>
            {rate != null && <span className="text-warn">炸板 {rate.toFixed(1)}%</span>}</>;
        }} />}
      {cutNote && <p className="text-caption text-3" data-clip-note>{cutNote}</p>}
      {data?.some(p => p.up === null || p.down === null) && <p className="text-caption text-3">{filling ? "有几天的读数正在补，补完就有。" : "部分交易日读数暂缺，图中留空。"}</p>}
    </DataState>
    {!!available && error && <p role="status" className="text-caption text-warn">本次刷新没取到新数据，显示的是上次的。</p>}
  </Panel>;
}

const pct = (value: number, baseline: number) => (value / baseline - 1) * 100;
const pctLabel = (value: number) => {
  const rounded = Number(value.toFixed(2));
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}%`;
};


export function ReviewIndexIntraday({ day, height = chartHeight }: ChartProps) {
  const { data, loading, error, fresh } = useReviewChart<MinuteView>(minutesQuery.options(day));
  const p = usePalette();
  const settings = useLocalPreference("chart-settings", () => parseChartSettings(null), parseChartSettings);
  const context = `sh000001:review-intraday:${day}`;
  const support = settings.value.lines.find(line => line.context === context)?.price;
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const saveSupport = async (price: number | null) => {
    setSaving(true);
    try {
      const lines = settings.value.lines.filter(line => line.context !== context);
      if (price !== null) lines.push({ id: context, context, price, label: "支撑位", createdAt: new Date().toISOString() });
      if (await settings.save({ ...settings.value, lines })) setDraft(undefined);
    } finally { setSaving(false); }
  };
  const last = data?.points.filter(point => point.price !== null).at(-1)?.price;
  const option = useMemo(() => {
    if (!data) return null;
    const xAxis = { type: "category", boundaryGap: false, data: sessionTimes };
    const baseline = data.baseline;
    const observed = data.points.flatMap(({ price }, index) => price === null ? [] : [{ price, index }]);
    if (!observed.length) return null;
    const high = observed.reduce((a, b) => b.price > a.price ? b : a);
    const low = observed.reduce((a, b) => b.price < a.price ? b : a);
    const first = observed[0]!;
    const anchor = baseline ?? first.price;
    const lower = Math.min(low.price, anchor, support ?? anchor);
    const upper = Math.max(high.price, anchor, support ?? anchor);
    const step = Math.max((upper - lower) / 4, 0.5);
    const magnitude = 10 ** Math.floor(Math.log10(step));
    const interval = [1, 2, 2.5, 5, 10].map(n => n * magnitude).find(n => n >= step) ?? step;
    const scale = {
      interval,
      min: Number((anchor + interval * Math.floor((lower - anchor) / interval - 0.25)).toFixed(6)),
      max: Number((anchor + interval * Math.ceil((upper - anchor) / interval + 0.25)).toFixed(6)),
    };
    const guides = [];
    // 昨收：细虚线，标签只写“昨收”
    if (baseline !== null) guides.push({
      yAxis: baseline, lineStyle: { color: p.axis, type: [3, 3], width: 1 },
      label: { show:false },
    });
    if (support !== undefined) guides.push({
      yAxis: support, lineStyle: { color: p.text, type: "dotted" },
      label: { position: "insideEndTop", color: p.text, formatter: `支撑 ${support}` },
    });
    // 只标极值（高 / 低）；最新值写在标题行，不在线上重复标
    const landmarks = new Map<number, { price: number; labels: string[]; position: string }>();
    for (const [point, label, position] of [
      [high, "高", "top"], [low, "低", "bottom"],
    ] as const) {
      const marked = landmarks.get(point.index);
      if (marked) marked.labels.push(label);
      else landmarks.set(point.index, { price: point.price, labels: [label], position });
    }
    let sum = 0;
    let count = 0;
    const average = data.points.map(({ price }) => {
      if (price === null) return null;
      sum += price;
      return sum / ++count;
    });
    return {
      animation: false,
      grid: [{ left: 57, right: 56, top: 17, bottom: 68, containLabel: false },
        { left: 57, right: 56, height: 32, bottom: 22, containLabel: false }],
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      tooltip: { trigger: "axis" },
      xAxis: [
        { ...xAxis, gridIndex: 0, axisLabel: { show: false } },
        { ...xAxis, gridIndex: 1, axisLabel: { fontSize:11, hideOverlap:true, interval: (_: number, tick: string) => axisTicks.has(tick) } },
      ],
      yAxis: [
        { ...scale, type: "value", position: "left",
          axisLabel: { fontSize: 11, formatter: (v: number) => v.toFixed(2) } },
        { ...scale, type: "value", position: "right", show: baseline !== null, splitLine: { show: false },
          axisLabel: { formatter: (v: number) => {
            if (baseline === null) return "";
            const percent = pct(v, baseline);
            const style = Math.abs(percent) < 0.005 ? "flat" : percent > 0 ? "rise" : "fall";
            return `{${style}|${pctLabel(percent)}}`;
          }, rich: { flat: { color: p.text, fontSize:11 }, rise: { color: p.rise, fontSize:11 }, fall: { color: p.fall, fontSize:11 } } } },
        { type: "value", gridIndex: 1, position: "right", splitNumber: 2, axisLabel: { fontSize: 11, formatter: "{value}亿" }, splitLine: { show: false } },
      ],
      series: [
        { name: "上证指数", type: "line", showSymbol: false, data: data.points.map(point => point.price),
          lineStyle: { color: p.primary, width: 1.65 }, itemStyle: { color: p.primary }, areaStyle: { color: wash(p.primary), origin:"start" },
          tooltip: { valueFormatter: (v: unknown) => typeof v === "number" ? `${v.toFixed(2)}${baseline ? `（${pctLabel(pct(v, baseline))}）` : ""}` : "—" },
          markLine: { silent: true, symbol: "none", label: { fontSize: 11 }, data: guides },
          markPoint: { silent: true, symbol: "circle", symbolSize: 4,
            data: [...landmarks].map(([index, mark]) => {
              const delta = baseline === null ? null : pct(mark.price, baseline);
              const color = delta === null || Math.abs(delta) < 0.005 ? p.strong : delta > 0 ? p.rise : p.fall;
              return {
                coord: [sessionTimes[index], mark.price], itemStyle: { color },
                label: { show: true, position: mark.position, color, fontSize: 11, distance: 4,
                  formatter: `${mark.labels.join("/")} ${delta === null ? mark.price.toFixed(2) : pctLabel(delta)}` },
              };
            }) } },
        { name: "均价", type: "line", showSymbol: false, data: average,
          lineStyle: { color: p.benchmark, width: 1 }, itemStyle: { color: p.benchmark },
          tooltip: { valueFormatter: (v: unknown) => typeof v === "number" ? v.toFixed(2) : "—" } },
        { name: "成交额", type: "bar", xAxisIndex: 1, yAxisIndex: 2,
          tooltip: { valueFormatter: (v: unknown) => typeof v === "number" ? `${v.toFixed(2)} 亿` : "—" },
          data: data.points.map((point, i) => {
            if (point.amount === null) return null;
            const previous = i === 0 ? baseline : data.points[i - 1]?.price;
            const color = previous == null || point.price === null || point.price === previous ? p.text
              : point.price > previous ? p.rise : p.fall;
            return { value: point.amount / 1e8, itemStyle: { color, opacity: 0.6 } };
          }) },
      ],
    };
  }, [data, p, support]);
  return <Panel className="min-w-0"
    title={<span className="inline-flex items-center gap-1.5">上证指数分时<Caliber text="点位来自腾讯分钟行情。右轴涨跌幅以昨收为 0%。琥珀线是截至该分钟的点位均值。最高和最低按分钟点位统计。" />{fresh}</span>}
    meta={data ? `${day} · ${data.complete ? "收盘" : "记录不完整"}` : day}
    actions={data && last != null ? <span className="inline-flex items-baseline gap-2 max-[360px]:gap-1 max-[360px]:flex-col max-[360px]:items-end max-[360px]:leading-none">
      <Num value={last} className="text-body font-semibold text-1" />
      {data.baseline ? <Delta value={last} base={data.baseline} percent arrow={false} className="text-caption" /> : null}
    </span> : undefined}>
    <DataState loading={loading && !data} error={!data || !option ? error : ""} empty={!data || !option}
      emptyText={emptyText} errorTitle="分时没取到" skeleton="chart">
      {data && option && <ReviewPlot option={option} height={height - 22} label="上证分时" dates={sessionTimes} intraday
        initial={data.points.reduce((n, pt, i) => pt.price != null ? i : n, 0)}
        read={i => {
          const v = data.points[i];
          return <><b>{v?.price?.toFixed(2) ?? "—"}</b>
            {v?.price != null && !!data.baseline && <span className={v.price > data.baseline ? "text-up" : v.price < data.baseline ? "text-down" : ""}>{pctLabel(pct(v.price, data.baseline))}</span>}
            <span>这一分钟成交 {v?.amount == null ? "—" : (v.amount/1e8).toFixed(2)+" 亿"}</span></>;
        }} />}
      <div className="rv-baseline"><span>昨收 {data?.baseline?.toFixed(2) ?? "—"}</span><span className="text-warn">均线</span></div>
      <details className="text-caption text-2">
        <summary className="w-fit cursor-pointer text-3 hover:text-1">{support === undefined ? "设置支撑位" : `支撑位 ${support}（手动）`}</summary>
        <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={event => {
          event.preventDefault();
          const price = Number(draft ?? support);
          if (Number.isFinite(price) && price > 0) void saveSupport(price);
        }}>
          <label className="flex items-center gap-2">
            支撑点位
            <input type="number" min="0.01" step="0.01" required value={draft ?? support ?? ""}
              onChange={event => setDraft(event.target.value)} className="num h-7 w-24 rounded border border-line-strong bg-selected px-2 text-1" />
          </label>
          <button type="submit" disabled={!settings.ready || saving} className="h-7 rounded border border-line-strong px-2 text-1 hover:bg-layer disabled:opacity-50">保存</button>
          {support !== undefined && <button type="button" disabled={saving} onClick={() => void saveSupport(null)} className="h-7 rounded px-2 text-2 hover:bg-layer">清除</button>}
          <span className="text-3">仅用于 {day}</span>
        </form>
        {settings.error && <p role="status" className="mt-1 text-warn">{settings.error}</p>}
      </details>
    </DataState>
  </Panel>;
}
