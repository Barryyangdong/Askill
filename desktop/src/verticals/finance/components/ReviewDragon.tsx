import { type ReactNode, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DataState, Freshness } from "@/components/ui/DataState";
import { fallbackNotesOf } from "../lib/fallbackNotes";
import { ArrowDownUp, ChartNoAxesCombined, ListFilter } from "lucide-react";
import { ContextHelp } from "@/components/ui/ContextHelp";
import { ReviewPlot } from "@/components/ReviewPlot";
import { GlassCard } from "@/components/ui/GlassCard";
import { usePalette } from "@/components/ui/chartPalette";
import { backend, withSignal } from "@/lib/backend";
import { shortTime } from "@/lib/chatSources";
import { cn } from "@/lib/utils";
import { cachedQuery, FINAL_TTL, isFinal, pastDay } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { ReviewBadge } from "./ReviewBadge";
import { signClass } from "@/components/ui/numFormat";
import { StockLink } from "@/components/StockLink";

type Balance = { buy: number | null; sell: number | null; net: number | null };
type Seat = Balance & { name: string; seat?: string };
type Flow = Balance & { seats: Seat[] };
type Board = "BJ" | "SZ" | "SH";
type DragonRow = {
  symbol: string; name: string; board?: Board; pct: number | null; span?: 1 | 3 | null; reason?: string; seat_complete?: boolean;
  /** 个股成交额（元）：单日榜是当天，多日榜是异常期间累计 */
  amount?: number | null;
  total: Balance | null; hot: Flow | null; institution: Flow | null;
};
type PathPoint = {date:string;span:number|null;net:number|null;status:string;seats:Seat[]};
type Estimate = { path?:PathPoint[];  name: string; symbol: string; stock: string; board?: Board; net: number | null; last_date: string; days: number };
/** via = exchange：东财没取到，这一天用的交易所公开信息（只有名单、原因和成交额） */
type Dragon = { date: string; rows: DragonRow[]; estimates: Estimate[]; gaps: string[]; source: string; fetched_at?: string; via?: "exchange" };
type Scope = "total" | "hot" | "institution";
type Metric = "turnover" | "net";
type TrendPoint = { date: string } & Record<Scope, Record<Metric, number | null> | null>;
type Trend = { date: string; series: TrendPoint[]; estimates: Estimate[]; gaps: string[]; source: string };

const closeTtl = 30 * 60_000;
const partialTtl = 90_000;
type PageProps = { day: string };
const scopes: { id: Scope; label: string }[] = [
  { id: "total", label: "总榜" }, { id: "hot", label: "游资" }, { id: "institution", label: "机构" },
];

/** 收盘龙虎榜：本机服务定稿的 7 天；齐全 30 分钟，有缺口 90 秒。公开读数，浏览器记住上一次、往日不按交易阶段换 key */
export const dragonQuery = cachedQuery<Dragon, string>({
  key: day => queryKeys.market.panel("dragon-v2", day),
  id: day => day,
  remember: () => true,
  acrossPeriods: pastDay,
  fetch: async (day, { signal, refresh }) => {
    const data = await withSignal(signal, () => backend.shortlineView<Dragon>("review_dragon", { date: day, refresh }));
    if (data.date !== day) throw new Error("龙虎榜披露日期与所选复盘日不一致。");
    return data;
  },
  ttl: data => isFinal(data) ? FINAL_TTL : data.rows.length && !data.gaps.length ? closeTtl : partialTtl,
});

export const trendQuery = cachedQuery<Trend, string>({
  key: day => queryKeys.market.panel("dragon-trend-v2", day),
  id: day => day,
  remember: () => true,
  acrossPeriods: pastDay,
  fetch: async (day, { signal, refresh }) => {
    const data = await withSignal(signal, () => backend.shortlineView<Trend>("review_dragon_trend", { date: day, refresh }));
    if (data.date !== day) throw new Error("龙虎榜趋势日期与所选复盘日不一致。");
    return { ...data, series: data.series.filter(point => point.date <= day).sort((a, b) => a.date.localeCompare(b.date)) };
  },
  ttl: data => isFinal(data) ? FINAL_TTL : data.series.length && !data.gaps.length ? closeTtl : partialTtl,
});

/** 本机有没有这一天的龙虎榜可以直接摆（信息流按它决定要不要等滚到附近才挂） */
export const hasDragon = (day: string, only: "trend" | "seats") => only === "trend" ? trendQuery.has(day) : dragonQuery.has(day);

function useDragonData<T>(options: ReturnType<typeof dragonQuery.options> | ReturnType<typeof trendQuery.options>) {
  const query = useQuery(options as Parameters<typeof useQuery>[0]);
  return {
    data: query.data as T | undefined,
    loading: query.isFetching,
    error: query.isError ? (query.error instanceof Error ? query.error.message : "暂未取得数据。") : "",
    fresh: <Freshness at={query.dataUpdatedAt} fetching={query.isFetching && query.data !== undefined} error={query.isError ? "重取失败" : ""} onRetry={() => void query.refetch()} notes={fallbackNotesOf(query.data)} />,
  };
}

const number = (v: number | null | undefined) => typeof v === "number" && Number.isFinite(v) ? v : null;
/** 涨跌着色统一走 numFormat.signClass（0 和缺数 = 平盘色） */
const signColor = (v: number | null | undefined) => signClass(v);
function amount(v: number | null | undefined, signed = false) {
  const n = number(v);
  if (n === null) return "—";
  const sign = n < 0 ? "−" : n > 0 && signed ? "+" : "";
  const absolute = Math.abs(n);
  const [value, unit] = absolute >= 1e8 ? [absolute / 1e8, "亿"] : [absolute / 1e4, "万"];
  return `${sign}${value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })} ${unit}`;
}
function percent(v: number | null | undefined) {
  const n = number(v);
  return n === null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

const isBeijing = (row: DragonRow | Estimate) => ("board" in row && row.board === "BJ") || /\.BJ$/i.test(row.symbol);
const combined = (row: DragonRow) =>
  number(row.hot?.net) !== null && number(row.institution?.net) !== null ? row.hot!.net! + row.institution!.net! : null;

function SeatTags({ seats }: { seats?: Seat[] }) {
  if (!seats?.length) return <span className="text-muted-foreground">—</span>;
  return <div className="flex min-w-36 flex-wrap gap-1 py-0.5">
    {seats.map((seat, index) => <span key={`${seat.name}:${index}`} title={`${seat.seat ? seat.seat + " · " : ""}买入 ${amount(seat.buy)} · 卖出 ${amount(seat.sell)}`}
      className={cn("rounded border px-1.5 py-0.5 text-micro", (seat.net ?? 0) > 0 ? "border-danger/25 bg-danger/10" : (seat.net ?? 0) < 0 ? "border-success/25 bg-success/10" : "border-border/60")}>
      {seat.name} <span className={cn("tabular-nums", signColor(seat.net))}>{amount(seat.net, true)}</span>
    </span>)}
  </div>;
}

function SourceNotes({ source, gaps }: { source: string; gaps: string[] }) {
  return <div className="mt-3 space-y-1 text-micro text-muted-foreground">
    {source && <p>来源 {source}</p>}
    {gaps.length > 0 && <details className="text-warning"><summary className="w-fit cursor-pointer">数据缺口（{gaps.length}）</summary>
      <ul className="mt-1 list-inside list-disc">{gaps.map((gap, i) => <li key={i}>{gap}</li>)}</ul>
    </details>}
  </div>;
}

type Tab = "joint" | Scope | "estimates";
const tabs: { id: Tab; label: string }[] = [
  { id: "joint", label: "游机合力榜" }, { id: "hot", label: "游资榜" },
  { id: "institution", label: "机构榜" }, { id: "estimates", label: "席位路径" },
  { id: "total", label: "总榜" },
];
type Sort = "pct" | "hot" | "institution" | "net";
const measure = (row: DragonRow, tab: Tab, sort: Sort) => {
  if (sort === "pct") return row.pct;
  if (sort === "hot" || sort === "institution") return row[sort]?.net;
  return tab === "joint" ? combined(row) : tab === "estimates" ? null : row[tab]?.net;
};

type TrendState = ReturnType<typeof useDragonData<Trend>>;

function DragonList({ day, trend }: PageProps & { trend: TrendState }) {
  const { data, error, loading, fresh } = useDragonData<Dragon>(dragonQuery.options(day));
  const [tab, setTab] = useState<Tab>("joint");
  const [beijing, setBeijing] = useState(false);
  const [sort, setSort] = useState<{ field: Sort; ascending: boolean }>({ field: "net", ascending: false });
  const visibleRows = (data?.rows ?? []).filter(row => beijing || !isBeijing(row));
  const labeledRows = visibleRows.filter(row => row.hot?.seats.length);
  const labels = new Set(labeledRows.flatMap(row => row.hot?.seats.map(seat => seat.name) ?? []));
  const subset = visibleRows.filter(row => {
    if (tab === "estimates") return false;
    if (tab === "joint") {
      return Math.sign(row.hot?.net ?? 0) !== 0 && Math.sign(row.hot?.net ?? 0) === Math.sign(row.institution?.net ?? 0);
    }
    if (tab === "total") return row.total !== null;
    return Boolean(row[tab]?.seats.length);
  });
  const ranked = subset.sort((a, b) => {
    const av = number(measure(a, tab, sort.field)), bv = number(measure(b, tab, sort.field));
    if (av === null) return bv === null ? 0 : 1;
    if (bv === null) return -1;
    return (sort.ascending ? 1 : -1) * (av - bv);
  });
  const estimates = (trend.data?.estimates ?? data?.estimates ?? []).filter(row => row.last_date <= day && (beijing || !isBeijing(row)));
  const peak = Math.max(1,...ranked.map(row=>Math.abs(measure(row,tab,"net") ?? 0)));
  const selectedLabel = tabs.find(item => item.id === tab)?.label;
  const hot = tab === "joint" || tab === "hot";
  const institution = tab === "joint" || tab === "institution";
  function Sortable({ field, children }: { field: Sort; children: string }) {
    const current = sort.field === field;
    return <th scope="col" className="px-2 py-2 text-right font-medium"
      aria-sort={current ? (sort.ascending ? "ascending" : "descending") : "none"}>
      <button type="button" className="inline-flex items-center gap-1 hover:text-foreground"
        onClick={() => setSort({ field, ascending: current && !sort.ascending })}>
        {children}<ArrowDownUp aria-hidden="true" className={cn("h-3 w-3", current ? "text-1" : "opacity-50")} />
      </button>
    </th>;
  }
  return <GlassCard className="min-w-0 rv-dragon">
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><ListFilter className="h-4 w-4 text-3" />龙虎榜席位明细</h3>
      <ReviewBadge>{day}</ReviewBadge>
      {fresh}
      {data?.fetched_at && <span className="text-micro text-muted-foreground">取于 {shortTime(data.fetched_at)}（北京时间）</span>}
      <ContextHelp>合力榜列出双方同向净买入或同向净卖出的股票。游资归类依据已能核验的公开席位对应关系。多日累计上榜记录另有标记。</ContextHelp>
    </div>
    {(tab === "hot" || tab === "joint") && visibleRows.length > 0 && (
      <p className="mb-2 text-xs text-muted-foreground">
        公开名录匹配 <strong className="text-foreground">{labeledRows.length} / {visibleRows.length} 只</strong> · {labels.size} 类席位标签
        <span className="ml-2">以营业部全称匹配，未匹配席位不计入游资统计。</span>
      </p>
    )}
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <div aria-label="龙虎榜分类" className="flex flex-wrap gap-1">
        {tabs.map(item => <button key={item.id} type="button" aria-pressed={tab === item.id}
          className={cn("rounded-md px-2 py-1 text-xs", tab === item.id ? "bg-selected font-semibold text-1" : "text-muted-foreground hover:bg-muted")}
          onClick={() => { setTab(item.id); setSort({ field: "net", ascending: false }); }}>{item.label}</button>)}
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={beijing} onChange={event => setBeijing(event.target.checked)} />显示北交所
      </label>
    </div>
    {error && tab !== "estimates" && <p role="status" className="mb-2 text-xs text-warning">{error}</p>}
    {data?.via === "exchange" && <p role="status" className="mb-2 text-xs text-warning">
      东财龙虎榜没取到，这一天用的是深交所、上交所的交易公开信息：只有上榜名单、原因和成交额，在「总榜」里看；席位明细、买卖额和涨跌幅缺，不含北交所。
    </p>}
    {tab === "estimates" ? <>
        <p className="mb-2 text-xs text-muted-foreground">近 15 个交易日 · 仅累计单日榜已识别的营业部披露。多日榜旁列，缺报不补零。标签不等于个人，净额不能推断持仓。</p>
        {!trend.data && estimates.length > 0 && <p role="status" className="mb-2 text-xs text-muted-foreground">
          {trend.loading ? "正在汇总历史披露，当前显示所选交易日记录。" : "历史汇总暂未取得，当前显示所选交易日记录。"}
        </p>}
        {!estimates.length ? (trend.loading ? <DataState loading skeleton="table" rows={4} /> : trend.error ? <DataState error={trend.error} errorTitle="游资披露没取到" />
          : <DataState status="empty" emptyText="所选日期附近暂未取得可追踪的游资披露记录。" />) :
          <SeatPaths key={day} rows={estimates}/>}
      </> : !data ? (loading ? <DataState loading skeleton="table" rows={4} source="龙虎榜披露" /> : <DataState status="empty" emptyText="待取得席位披露。" />) :
      !ranked.length ? <p className="py-4 text-xs text-muted-foreground">本日暂未取得可核验的{selectedLabel}记录。</p> :
        <div className="rv-rank-table overflow-x-auto">
          <table aria-label={selectedLabel} className="w-full whitespace-nowrap text-left text-xs">
            <thead className="border-b border-border/60 bg-muted/35 text-muted-foreground"><tr>
              <th scope="col" className="px-2 py-2 font-medium">序</th>
              <th scope="col" className="px-2 py-2 font-medium">股票</th>
              <Sortable field="pct">涨跌幅</Sortable>
              {hot && <Sortable field="hot">游资净买</Sortable>}
              {institution && <Sortable field="institution">机构净买</Sortable>}
              {tab === "joint" && <Sortable field="net">合计净买</Sortable>}
              {tab === "total" && <>
                <th scope="col" className="px-2 py-2 text-right font-medium" title="个股成交额；多日榜是异常期间累计">成交额</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">买入额</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">卖出额</th>
                <Sortable field="net">总净买入</Sortable>
              </>}
              {hot && <th scope="col" className="px-2 py-2 font-medium">游资席位</th>}
              {institution && <th scope="col" className="px-2 py-2 font-medium">机构席位</th>}
            </tr></thead>
            <tbody>
              {ranked.map((row, index) => <tr key={`${row.symbol}/${row.span}/${index}`} className="border-b border-border/40 last:border-0 hover:bg-muted/20">
                <td className="px-2 py-2 tabular-nums text-muted-foreground">{index + 1}</td>
                <td className="px-2 py-2"><StockLink code={row.symbol} name={row.name || row.symbol} meta={{ reason: row.reason ?? null }} /> <span className="text-muted-foreground">{row.symbol}</span>
                  {row.span === 3 && <span className="ml-1"><ReviewBadge>3 日累计</ReviewBadge></span>}
                  {row.board === "BJ" && <span className="ml-1"><ReviewBadge>北交所</ReviewBadge></span>}
                  {row.reason && <p title={row.reason} className="mt-0.5 max-w-44 truncate text-micro text-muted-foreground">{row.reason}</p>}
                </td>
                <td className={cn("px-2 py-2 text-right tabular-nums", signColor(row.pct))}>{percent(row.pct)}</td>
                {hot && <td className={cn("px-2 py-2 text-right tabular-nums", signColor(row.hot?.net))}>{amount(row.hot?.net, true)}</td>}
                {institution && <td className={cn("px-2 py-2 text-right tabular-nums", signColor(row.institution?.net))}>{amount(row.institution?.net, true)}</td>}
                {tab === "joint" && <td className={cn("rv-scale px-2 py-2 text-right font-semibold tabular-nums", signColor(combined(row)))}>
                  {!!combined(row) && <i aria-hidden data-sign={Math.sign(combined(row)!)} style={{width:100*Math.abs(combined(row)!)/peak+"%"}}/>}
                  {amount(combined(row), true)}
                </td>}
                {tab === "total" && <>
                  <td className="px-2 py-2 text-right tabular-nums">{amount(row.amount)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{amount(row.total?.buy)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{amount(row.total?.sell)}</td>
                  <td className={cn("rv-scale px-2 py-2 text-right font-semibold tabular-nums", signColor(row.total?.net))}>
                    {!!row.total?.net && <i aria-hidden data-sign={Math.sign(row.total.net)} style={{width:100*Math.abs(row.total.net)/peak+"%"}}/>}
                    {amount(row.total?.net, true)}
                  </td>
                </>}
                {hot && <td className="px-2 py-2"><SeatTags seats={row.hot?.seats} /></td>}
                {institution && <td className="px-2 py-2"><SeatTags seats={row.institution?.seats} /></td>}
              </tr>)}
            </tbody>
          </table>
        </div>}
    {tab === "estimates" && trend.data ? <SourceNotes source={trend.data.source} gaps={trend.data.gaps} /> :
      data && <SourceNotes source={data.source} gaps={data.gaps} />}
  </GlassCard>;
}

function DragonTrend({ day, trend, summary }: { day: string; trend: TrendState; summary?: ReactNode }) {
  const { data, loading, error } = trend;
  const [metric, setMetric] = useState<Metric>("net");
  const p = usePalette();
  const current = data?.series.find(row => row.date === day);
  const previous = data?.series.filter(row => row.date < day).at(-1);
  const pointsAvailable = data?.series.some(row => scopes.some(({ id }) => number(row[id]?.[metric]) !== null));
  const option = useMemo(() => data && {
    animation: false,
    color: [p.primary, p.benchmark, "#669ff2"],
    grid: { left: 4, right: 4, top: 30, bottom: 3, containLabel:true },
    tooltip: { trigger: "axis", backgroundColor: p.tooltipBg, textStyle: { color: p.tooltipText },
      valueFormatter: (value: unknown) => typeof value === "number" ? amount(value, metric === "net") : "缺数据" },
    legend: { show: true, left: 0, top: 0, itemWidth: 12, itemHeight: 3, icon:"rect", textStyle: { color: p.text, fontSize:11 } },
    xAxis: { type: "category", data: data.series.map(point => point.date.slice(5)),
      axisLabel: { color: p.text, hideOverlap: true }, axisLine: { lineStyle: { color: p.axis } } },
    yAxis: { type: "value", position:"left", splitNumber:3, axisLabel: { color: p.text, fontSize:11, formatter: (value: number) => amount(value) },
      splitLine: { lineStyle: { color: p.grid, type: "dashed" } } },
    series: scopes.map(({ id, label }) => ({ name: label, type: "line", symbol: "circle", symbolSize: 4, lineStyle:{width:1.65}, connectNulls:false,
      data: data.series.map(point => number(point[id]?.[metric])) })),
  }, [data, metric, p]);
  return <GlassCard className="min-w-0 rv-dragon">
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><ChartNoAxesCombined className="h-4 w-4 text-3" />龙虎榜成交趋势</h3>
      <ReviewBadge>{day}</ReviewBadge>
      {trend.fresh}
      <ContextHelp>成交额为买入额与卖出额之和，净额为买入减卖出。趋势按单日披露逐股去重，避免重复累计多日榜。缺值处断线。</ContextHelp>
    </div>
    {current && <div className="rv-dragon-stat mb-3 grid gap-2 sm:grid-cols-3">
      {scopes.map(({ id, label }) => {
        const value = number(current?.[id]?.[metric]);
        const prev = number(previous?.[id]?.[metric]);
        const dayChange = value === null || prev === null || prev === 0 ? null : (value - prev) / Math.abs(prev) * 100;
        return <div className="rounded border border-border/60 bg-muted/25 p-3" key={id}>
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
            <span>{label}{metric === "net" ? "净额" : "成交额"}</span>
            {metric === "net" && value !== null && value !== 0 && <span className={signColor(value)}>{value > 0 ? "净买" : "净卖"}</span>}
          </div>
          <p className={cn("mt-0.5 num text-base font-semibold", metric === "net" && signColor(value))}>{amount(value, metric === "net")}</p>
          <p className="text-micro text-muted-foreground">较前一交易日 <span className={signColor(dayChange)}>{percent(dayChange)}</span></p>
        </div>;
      })}
    </div>}
    {summary && <div className="rv-dragon-detail">{summary}</div>}
    <div className="mb-2 flex gap-1" aria-label="龙虎榜趋势指标">
      {(["turnover", "net"] as const).map(id => <button type="button" key={id} aria-pressed={id === metric}
        className={cn("rounded-md px-2 py-1 text-xs", id === metric ? "bg-selected font-semibold text-1" : "text-muted-foreground hover:bg-muted")}
        onClick={() => setMetric(id)}>{id === "turnover" ? "成交额" : "净额"}</button>)}
    </div>
    {pointsAvailable && option && data ? <ReviewPlot option={option} height={178} label="龙虎榜趋势" dates={data.series.map(d=>d.date)}
      read={i => scopes.map(({id,label})=><span key={id}>{label} <b>{amount(data.series[i]?.[id]?.[metric],metric === "net")}</b></span>)} /> :
      (loading ? <p role="status" className="py-2 text-xs text-muted-foreground">正在读取龙虎榜历史趋势…</p> : error ? <DataState error={error} errorTitle="龙虎榜趋势没取到" /> : <DataState status="empty" emptyText="所选区间暂未取得趋势数据。" />)}
    {data && <SourceNotes source={data.source} gaps={data.gaps} />}
  </GlassCard>;
}

/** only：只画趋势或席位明细（看板格里各占一格）；不给 = 两块都画 */
export function ReviewDragon({ summary, only, ...props }: PageProps & { summary?: ReactNode; only?: "trend" | "seats" }) {
  const trend = useDragonData<Trend>(trendQuery.options(props.day));
  if (only === "trend") return <DragonTrend day={props.day} trend={trend} summary={summary} />;
  if (only === "seats") return <DragonList {...props} trend={trend} />;
  return <div className="mt-4 grid gap-3">
    <DragonTrend day={props.day} trend={trend} summary={summary} />
    <DragonList {...props} trend={trend} />
  </div>;
}

function direction(row:Estimate){
  return row.net==null ? row.days ? "缺额" : "非单日榜" : row.net>0 ? "净买" : row.net<0 ? "净卖" : "相抵";
}

export function SeatPaths({rows}:{rows:Estimate[]}){
  const [filter,setFilter]=useState("全部"), [search,setSearch]=useState("");
  const matches=rows.filter(r=>(filter==="全部"||filter===direction(r)) &&
    [r.name,r.stock,r.symbol,...(r.path?.flatMap(d=>d.seats.map(s=>s.seat))??[])].some(x=>x?.includes(search.trim())));
  return <section aria-label="席位披露路径" className="text-xs">
    <div className="mb-2 flex flex-wrap items-center gap-1">
      <input type="search" className="w-36 rounded border border-line bg-panel px-2 py-1" placeholder="标签 / 营业部 / 股票" aria-label="筛选席位路径" value={search} onChange={e=>setSearch(e.target.value)}/>
      {["全部","净买","净卖","相抵","缺额","非单日榜"].map(f=><button key={f} type="button" className="rounded px-2 py-1 hover:bg-layer aria-pressed:bg-selected" aria-pressed={filter===f} onClick={()=>setFilter(f)}>{f}</button>)}
      <span className="num text-3">{matches.length} 组</span>
    </div>
    <div className="max-h-[25rem] overflow-auto">
      {matches.map(r=><SeatPath key={r.symbol+r.name} row={r}/>)}
      {!matches.length&&<p className="py-3 text-3">无匹配的披露记录。</p>}
    </div>
  </section>;
}
function SeatPath({row:r}:{row:Estimate}){
  const [open,setOpen]=useState(false);
  return <div className="border-b border-line py-1.5">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <button type="button" className="text-left font-medium hover:underline" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"▾":"▸"} {r.name}</button>
      <StockLink code={r.symbol} name={r.stock}/>
      <button type="button" className="num ml-auto flex flex-wrap items-center justify-end gap-2" aria-expanded={open} onClick={()=>setOpen(!open)}>
        <span className="flex gap-0.5">{r.path?.map(d=><span key={d.date} title={d.date+" · "+(d.span===1?"单日":d.span?d.span+" 日":"")+" "+d.status+" "+amount(d.net,true)} className={d.span===1 ? signColor(d.net):"text-3"}>{!d.seats.length?"·":d.span!==1?"◇":d.net==null?"?":d.net>0?"↑":d.net<0?"↓":"="}</span>)}</span>
        <span className="text-3">{r.last_date.slice(5)} · 单日 {r.days} 次</span>
        <b className={signColor(r.net)}>{direction(r)} {amount(r.net,true)}</b>
      </button>
    </div>
    {open&&<div className="mt-1 overflow-x-auto rounded bg-layer p-2">
      <table className="w-full whitespace-nowrap text-left tabular-nums">
        <thead><tr>{["披露日","榜别","营业部 / 状态","买入","卖出","净额"].map(x=><th key={x} className="pr-2 text-3">{x}</th>)}</tr></thead>
        <tbody>{r.path?.map(d=>(d.seats.length ? d.seats : [null]).map((s,i)=><tr key={d.date+i}>
          <td className="pr-2">{d.date}</td><td className="pr-2">{d.span===1?"单日":d.span?d.span+" 日 · 不计":"—"}</td>
          <td className="pr-2">{s?.seat} {d.status!=="已披露"&&d.status}</td>
          <td className="pr-2">{amount(s?.buy)}</td><td className="pr-2">{amount(s?.sell)}</td><td className={signColor(s?.net)}>{amount(s?.net,true)}</td>
        </tr>))}</tbody>
      </table>
      {!r.path&&<p>原快照缺少逐日明细，请刷新复核。</p>}
    </div>}
  </div>;
}
