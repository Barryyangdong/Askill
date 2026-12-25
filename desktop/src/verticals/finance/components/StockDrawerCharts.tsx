/**
 * 个股抽屉的走势区：分时 / 日 K 两个分段，图放在一块有底色、有细边的图框里，框顶上一行读数（最新一刻），框下一行几点更新（日 K 另写来源）。
 * - 分时：价、均价、昨收虚线、累计主力净流入，和个股页同一套画法（StockMinuteChart 紧凑版）。腾讯没取到时服务端用东财，
 *   框下那行写「腾讯没取到，用的东财」；平时只写几点更新。
 * - 日 K：近 60 根前复权日线 + 成交量，只标最高、最低；更多周期、复权、均线去完整页面。
 * 盘中、回放默认分时，其余默认日 K。盯盘回放时分时画到回放那一分钟、日 K 画到那一天（useDrawerReplayAt）；
 * 看过去的交易日时源站只给最近一个交易日的分时，写明看不了，不拿别的日子冒充。只画行情，不画买卖点。
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { refetchOnPush } from "@/lib/query/pollRules";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import type { StockDaily, StockMinute } from "../../../../../orchestrator/src/finance/contract/stock.ts";
import { backend } from "@/lib/backend";
import { chartRequest } from "@/lib/chartRequest";
import { parseKline, type KlineView } from "@/lib/klineView";
import { aShareCode, dailyQuery, minuteNote, minuteQuery, minuteStreamId } from "@/lib/stockCharts";
import { subscribeView, usePushed } from "@/lib/viewStream";
import { useDrawerReplayAt } from "@/lib/stockDrawer";
import { sessionPhaseNow } from "@/lib/tradingCalendar";
import { useTradingDay } from "@/lib/tradingDay";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { StockMinuteChart } from "./StockMinuteChart";
import { DataState } from "./ui/DataState";
import { EChart } from "./ui/EChart";
import { Tabs } from "./ui/Tabs";
import { chartTokens } from "./ui/echartsTheme";
import { useThemeVersion } from "./ui/chartPalette";
import { formatNum } from "./ui/numFormat";

const CHART_HEIGHT = 216;
const KLINE_BARS = 60;

/** 分时点截到回放的那一分钟（13:00 和 11:30 是同一刻度，按时间字符串比就行） */
export function cutMinute<T extends { time: string }>(points: readonly T[], clock: string | null): T[] {
  return clock ? points.filter((p) => p.time.slice(0, 5) <= clock) : [...points];
}

const fin = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);
const px = (x: number | null | undefined) => (fin(x) ? (Math.abs(x) < 10 ? x.toFixed(3) : x.toFixed(2)) : "—");
const pct = (x: number | null | undefined) => (fin(x) ? `${x > 0 ? "+" : ""}${x.toFixed(2)}%` : "—");
const tone = (x: number | null | undefined) => (!fin(x) || x === 0 ? "text-1" : x > 0 ? "text-up" : "text-down");

/** 读数行的一格：小标签 + 数字 */
function Read({ label, children, className }: { label?: string; children: ReactNode; className?: string }) {
  return <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
    {label && <span className="text-micro text-3">{label}</span>}
    <span className={`num text-caption ${className ?? "text-1"}`}>{children}</span>
  </span>;
}

/** 图例：内联在分段那一行，一小段色条 + 名字 */
function Key({ color, label, bar }: { color: string; label: string; bar?: boolean }) {
  return <span className="inline-flex items-center gap-1 text-micro text-3">
    <i aria-hidden="true" className={bar ? "inline-block h-2 w-1.5" : "inline-block h-px w-3"} style={{ background: color }} />{label}
  </span>;
}

export function DrawerCharts({ symbol, day }: { symbol: string; day: string | undefined }) {
  const { calendar } = useTradingDay();
  const replayAt = useDrawerReplayAt((s) => s.at);
  const chartDay = replayAt?.date ?? day;
  const lastClosed = replayAt && chartDay && (replayAt.clock ?? "") < "15:00"
    ? new Date(Date.parse(chartDay + "T00:00:00Z") - 86400000).toISOString().slice(0, 10) : chartDay ?? null;
  const inSession = !chartDay && sessionPhaseNow(calendar) === "trading";
  const [mode, setMode] = useState<"minute" | "kline" | null>(null);
  const code = aShareCode(symbol);
  const aShare = code !== null;
  // 盘中（不在回放）订阅这只的分时变更：服务端取到新的就推，马上取；推得了时轮询退成兜底
  const client = useQueryClient();
  const streamId = aShare && inSession && !replayAt ? minuteStreamId(code!) : null;
  const pushed = usePushed(streamId ?? "");
  useEffect(() => {
    if (!streamId) return;
    return subscribeView(streamId, () => refetchOnPush(client, minuteQuery(code!).queryKey));
  }, [streamId, client, code]);
  // 两样同时取（同一份查询键，悬停时可能已经预取过）：切「分时 / 日 K」不用再等
  const minuteQ = useQuery({ ...minuteQuery(code ?? "", inSession, pushed && streamId !== null), enabled: aShare });
  const dailyQ = useQuery({ ...dailyQuery(code ?? ""), enabled: aShare });
  const shown = aShare ? mode ?? (inSession || replayAt ? "minute" : "kline") : "kline";
  useThemeVersion();
  const t = chartTokens();
  return (
    <section aria-label="走势" className="border-b border-line px-3 pb-3 pt-2">
      <div className="mb-1.5 flex h-7 items-center gap-3">
        {aShare ? <Tabs variant="segment" size="sm" label="走势" value={shown} onChange={setMode}
          options={[{ key: "minute", label: "分时" }, { key: "kline", label: "日 K" }]} />
          : <span className="text-caption font-semibold text-2">日 K</span>}
        <span className="ml-auto flex items-center gap-2.5">
          {shown === "minute"
            ? <><Key color={t.text1} label="价" /><Key color={t.warn} label="均价" /><Key color={t.up} label="主力净流入" bar /></>
            : <span className="text-micro text-3">下面是成交量</span>}
          {replayAt && <span className="num text-micro text-accent">回放 {replayAt.date ? `${replayAt.date.slice(5)} ` : ""}{replayAt.clock ?? ""}</span>}
        </span>
      </div>
      {shown === "minute"
        ? <DrawerMinute q={minuteQ} day={chartDay ?? null} clock={replayAt?.clock ?? null} />
        : aShare ? <DrawerDaily q={dailyQ} day={lastClosed} /> : <DrawerKline symbol={symbol} day={lastClosed} />}
    </section>
  );
}

/** 图框：底色比抽屉深一层、1px 细边、6px 圆角；顶上一行读数 */
function Frame({ read, children }: { read?: ReactNode; children: ReactNode }) {
  return <div className="drawer-chart-frame">
    {read && <div className="drawer-chart-read max-sm:!gap-x-2">{read}</div>}
    <div className="drawer-chart-body">{children}</div>
  </div>;
}

/**
 * 画的是旧的、新的正在路上：浏览器记着的那份（取到超过一分钟了还在取），或服务端先回的旧的（stale）。
 * 脚注里写「更新中」，不让人当成此刻的。
 */
export function updating(q: { isFetching: boolean; dataUpdatedAt: number; data?: { stale?: boolean } }, now = Date.now()): boolean {
  return Boolean(q.data?.stale) || (q.isFetching && now - q.dataUpdatedAt > 60_000);
}

function Foot({ children }: { children: ReactNode }) {
  return <p className="mt-1.5 flex items-center gap-2 text-micro text-3">{children}</p>;
}

export function DrawerMinute({ q, day, clock }: { q: Pick<UseQueryResult<StockMinute>, "data" | "isPending" | "isError" | "error" | "refetch" | "isFetching" | "dataUpdatedAt">; day: string | null; clock: string | null }) {
  const d = q.data;
  // 两家都没取到时没有日期：写没取到的原因，不说成「不是那一天」
  const wrongDay = Boolean(d?.date && day && d.date !== day);
  const data: StockMinute | null = useMemo(() => (d && !wrongDay ? { ...d, points: cutMinute(d.points, clock) } : null), [d, wrongDay, clock]);
  const last = data?.points.at(-1) ?? null;
  // 主力净流入常比价格晚一两分钟：取最近一个有值的
  const net = data ? [...data.points].reverse().find((p) => fin(p.main_net))?.main_net ?? null : null;
  const prev = fin(data?.prev_close) && data!.prev_close! > 0 ? data!.prev_close! : null;
  const chg = last && fin(last.price) && prev ? (last.price / prev - 1) * 100 : null;
  const drawn = !!data && data.points.length > 0;
  const note = d && !wrongDay ? minuteNote(d, updating(q)) : "";
  const read = last && <>
    <Read className="text-2">{last.time.slice(0, 5)}</Read>
    <Read label="价" className={tone(chg)}>{px(last.price)}</Read>
    <Read className={tone(chg)}>{pct(chg)}</Read>
    <Read label="均价">{px(last.avg)}</Read>
    {fin(net) && <Read label="主力净流入" className={tone(net)}>{formatNum(net, { scale: "auto", digits: Math.abs(net) >= 1e8 ? 2 : 0, signed: true })}</Read>}
  </>;
  return <>
    <Frame read={read}>
      <DataState loading={q.isPending} error={q.isError ? q.error : null} errorTitle="分时没取到" onRetry={() => void q.refetch()}
        empty={!!d && (wrongDay || !data?.points.length)}
        emptyText={wrongDay ? `源站只给最近一个交易日（${d!.date}）的分时，${day} 的看不了；切到日 K 看那一天` : clock ? `${clock} 之前还没有分时` : d?.gaps[0] ?? "这只今天还没有分时"}
        skeleton="chart">
        {data && data.points.length > 0 && <StockMinuteChart data={data} height={CHART_HEIGHT} compact />}
      </DataState>
    </Frame>
    {d && !wrongDay && (drawn || note) && <Foot><span className="num">{d.date}</span><span>{note}</span>
      {drawn && <span className="ml-auto">虚线是昨收</span>}</Foot>}
  </>;
}

type Bar = { date: string; open: number | null; high: number | null; low: number | null; close: number | null; volume: number | null };

/** kline 工具的结果换成一根根日线（别的市场走工具时用） */
export function barsOfView(v: KlineView): Bar[] {
  const s = v.series;
  return s.dates.map((date, i) => ({ date: date.slice(0, 10), open: s.open[i] ?? null, high: s.high[i] ?? null, low: s.low[i] ?? null, close: s.close[i] ?? null, volume: s.volume[i] ?? null }));
}

/** 画到哪一根：回放 / 看过去的日子时截到那一天（含）；返回最后一根的下标，没有是 -1 */
export function lastBarIndex(bars: readonly Bar[], day: string | null): number {
  if (!day) return bars.length - 1;
  let end = -1;
  for (let i = 0; i < bars.length; i++) if (bars[i]!.date <= day) end = i;
  return end;
}

/** 最高价、最低价标在哪一根上；靠着左边缘的那几根，字往右排，不然会被切掉一半 */
function extreme(bars: readonly Bar[], key: "high" | "low") {
  let at = -1;
  bars.forEach((b, i) => { const v = b[key], best = at < 0 ? null : bars[at]![key]; if (fin(v) && (!fin(best) || (key === "high" ? v > best : v < best))) at = i; });
  if (at < 0) return [];
  const value = bars[at]![key]!;
  return [{ coord: [at, value], value, label: { position: key === "high" ? "top" : "bottom", align: at < bars.length * 0.06 ? "left" : "center" } }];
}

/** 日 K 的 ECharts 配置：K 线 + 成交量两格，价格轴在右、4 格，只标最高最低 */
export function drawerKlineOption(bars: readonly Bar[], day: string | null, t: ReturnType<typeof chartTokens>) {
  const end = lastBarIndex(bars, day) + 1;
  const from = Math.max(0, end - KLINE_BARS);
  const shown = bars.slice(from, end);
  if (!shown.length) return null;
  const axisLabel = { color: t.text3, fontSize: 11 };
  const dates = shown.map((b) => b.date.slice(5, 10));
  return {
    animation: false,
    axisPointer: { link: [{ xAxisIndex: "all" }], label: { backgroundColor: t.bg2, color: t.text1 } },
    tooltip: { trigger: "axis", axisPointer: { type: "line", lineStyle: { color: t.lineStrong } }, backgroundColor: t.bg2, borderColor: t.lineStrong, textStyle: { color: t.text1, fontSize: 12 } },
    // 两块同一组固定边距（主题默认按各自的刻度字让位，会让量柱和 K 线错开）。左边留半个日期的宽度：放不下时图表引擎会把下面那块往里推
    grid: [{ left: 16, right: 56, top: 14, height: "60%", containLabel: false }, { left: 16, right: 56, top: "77%", height: "16%", containLabel: false }],
    xAxis: [
      { type: "category", data: dates, axisLine: { lineStyle: { color: t.line } }, axisTick: { show: false }, axisLabel: { show: false } },
      { type: "category", gridIndex: 1, data: dates, axisLine: { lineStyle: { color: t.line } }, axisTick: { show: false },
        axisLabel: { ...axisLabel, interval: Math.max(0, Math.floor(dates.length / 4) - 1) } },
    ],
    yAxis: [
      { type: "value", position: "right", scale: true, splitNumber: 4, axisLabel: { ...axisLabel, formatter: (x: number) => px(x) },
        axisLine: { show: false }, axisTick: { show: false }, splitLine: { lineStyle: { color: t.grid } } },
      { type: "value", gridIndex: 1, position: "right", splitNumber: 1, axisLabel: { show: false }, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false } },
    ],
    series: [
      { name: "日 K", type: "candlestick", data: shown.map((b) => [b.open, b.close, b.low, b.high]),
        itemStyle: { color: t.up, color0: t.down, borderColor: t.up, borderColor0: t.down },
        markPoint: { symbol: "circle", symbolSize: 0, label: { color: t.text2, fontSize: 11, formatter: (p: { value: number }) => px(p.value) },
          data: [...extreme(shown, "high"), ...extreme(shown, "low")] } },
      { name: "成交量", type: "bar", xAxisIndex: 1, yAxisIndex: 1, barCategoryGap: "30%",
        data: shown.map((b) => ({ value: b.volume, itemStyle: { color: (b.close ?? 0) >= (b.open ?? 0) ? t.up : t.down, opacity: 0.6 } })) },
    ],
  };
}

/** 日 K 图框：读数是画出来的最后一根，涨跌幅按前一根收盘算 */
function DailyFrame({ bars, day, loading, error, onRetry, foot }: { bars: readonly Bar[] | null; day: string | null; loading: boolean; error: unknown; onRetry: () => void; foot: ReactNode }) {
  const version = useThemeVersion();
  const option = useMemo(() => (bars ? drawerKlineOption(bars, day, chartTokens()) : null), [bars, day, version]);
  const i = bars ? lastBarIndex(bars, day) : -1;
  const b = bars && i >= 0 ? bars[i]! : null;
  const before = bars && i > 0 ? bars[i - 1]!.close : null;
  const chg = b && fin(b.close) && fin(before) && before > 0 ? (b.close / before - 1) * 100 : null;
  const read = b && <>
    <Read className="text-2">{b.date.slice(5, 10)}</Read>
    <Read label="开">{px(b.open)}</Read>
    <Read label="高">{px(b.high)}</Read>
    <Read label="低">{px(b.low)}</Read>
    <Read label="收" className={tone(chg)}>{px(b.close)}</Read>
    <Read className={tone(chg)}>{pct(chg)}</Read>
  </>;
  return <>
    <Frame read={read}>
      <DataState loading={loading} error={error} errorTitle="日线没取到" onRetry={onRetry} skeleton="chart" rows={1}
        empty={!!bars && !option} emptyText={day ? `${day} 之前没有日线` : "没有日线"}>
        {option && <EChart option={option} height={CHART_HEIGHT} />}
      </DataState>
    </Frame>
    {bars && <Foot><span>近 {Math.min(KLINE_BARS, i + 1)} 根 · 前复权</span>{foot}<span className="ml-auto max-sm:hidden">周线、分钟线、均线在完整页面</span></Foot>}
  </>;
}

function DrawerDaily({ q, day }: { q: UseQueryResult<StockDaily>; day: string | null }) {
  const d = q.data;
  const bars = d ? d.bars : null;
  return <DailyFrame bars={d && d.bars.length ? bars : d ? [] : null} day={day} loading={q.isPending} onRetry={() => void q.refetch()}
    error={q.isError ? q.error : d && !d.bars.length ? (d.gaps[0] ?? "日线没取到") : null}
    foot={d && <span>{d.source}{d.fetched_at ? ` · ${beijingText(d.fetched_at, "time")}` : ""}{updating(q) ? " · 更新中" : ""}</span>} />;
}

/** 别的市场（港股、美股）没有快速通道：照旧走 kline 工具 */
function DrawerKline({ symbol, day }: { symbol: string; day: string | null }) {
  const [state, setState] = useState<{ view: KlineView | null; error: string | null; loading: boolean }>({ view: null, error: null, loading: true });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setState({ view: null, error: null, loading: true });
    const { body } = chartRequest(symbol, "day", "qfq");
    backend.runTool<unknown>("kline", body, ctl.signal, "prefer")
      .then((out) => {
        if (ctl.signal.aborted) return;
        const r = parseKline(out);
        setState(r.ok ? { view: r.view, error: null, loading: false } : { view: null, error: shortError(r.error), loading: false });
      })
      .catch((e: unknown) => { if (!ctl.signal.aborted) setState({ view: null, error: shortError(e instanceof Error ? e.message : String(e)), loading: false }); });
    return () => ctl.abort();
  }, [symbol, retry]);
  const bars = useMemo(() => (state.view ? barsOfView(state.view) : null), [state.view]);
  return <DailyFrame bars={bars} day={day} loading={state.loading} error={state.error} onRetry={() => setRetry((n) => n + 1)}
    foot={state.view && <span>{state.view.source}</span>} />;
}

/** 取数器的原始报错（退出码、代理地址）不给人看：长的只留一句人话 */
function shortError(msg: string): string {
  if (/ProxyError|ConnectionError|Timeout|限流|不可用|退出码/.test(msg)) return "行情源这次连不上，稍后重试";
  return msg.length > 60 ? `${msg.slice(0, 60)}…` : msg;
}
