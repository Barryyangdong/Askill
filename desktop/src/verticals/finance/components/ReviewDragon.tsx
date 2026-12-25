import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DataState, Freshness } from "@/components/ui/DataState";
import { fallbackNotesOf } from "../lib/fallbackNotes";
import { ArrowDownUp, ChartNoAxesCombined, ChevronDown, ListFilter } from "lucide-react";
import { ContextHelp } from "@/components/ui/ContextHelp";
import { InfoButton } from "@/components/ui/InfoButton";
import { ReviewPlot } from "@/components/ReviewPlot";
import { GlassCard } from "@/components/ui/GlassCard";
import { usePalette } from "@/components/ui/chartPalette";
import { backend, withSignal } from "@/lib/backend";
import { shortTime } from "@/lib/chatSources";
import { cn } from "@/lib/utils";
import { cachedQuery, FINAL_TTL, isFinal, pastDay, serverStale } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { ReviewBadge } from "./ReviewBadge";
import { signClass } from "@/components/ui/numFormat";
import { StockLink } from "@/components/StockLink";

type Balance = { buy: number | null; sell: number | null; net: number | null };
/** side：这家在买方前五、卖方前五，还是两边都有 */
type Seat = Balance & { name: string; seat?: string; code?: string; side?: "buy" | "sell" | "both" };
type Flow = Balance & { seats: Seat[] };
type Board = "BJ" | "SZ" | "SH";
/** 按席位分的几类：游资只有对照表里的知名游资营业部；量化、拉萨天团另计；other 是没有标签的营业部 */
const SEAT_KINDS = ["hot", "quant", "retail", "institution", "northbound", "other"] as const;
type SeatKind = (typeof SEAT_KINDS)[number];
type SeatScope = Exclude<SeatKind, "other">;
const KIND_TITLE: Record<SeatScope, string> = { hot: "游资", institution: "机构", northbound: "北向", quant: "量化", retail: "拉萨天团" };
type DragonRow = {
  symbol: string; name: string; board?: Board; pct: number | null; span?: 1 | 3 | null; reason?: string; seat_complete?: boolean;
  /** ok 明细和汇总对得上 / incomplete 对不上 / by_investor 按投资者类别披露、没有营业部 / none 没有明细 */
  seat_state?: "ok" | "incomplete" | "by_investor" | "none";
  /** 个股成交额（元）：单日榜是当天，多日榜是异常期间累计 */
  amount?: number | null;
  total: Balance | null; hot: Flow | null; institution: Flow | null;
} & Partial<Record<"northbound" | "quant" | "retail" | "other", Flow | null>>;
/** 席位对照表的一项：哪一类、叫什么、认哪几个营业部、各自出自哪篇报道（basis 和 seats 一一对应；按规则认的写 rule） */
type CatalogItem = { kind: string; label: string; seats: string[]; basis?: string[]; rule?: string };
type PathPoint = {date:string;span:number|null;net:number|null;status:string;seats:Seat[]};
type Estimate = { path?:PathPoint[];  name: string; symbol: string; stock: string; board?: Board; net: number | null; last_date: string; days: number };
/** via = exchange：东财没取到，这一天用的交易所公开信息（只有名单、原因和成交额）；stale_labels：席位还没按现在的对照表重新取到，seats_missing：席位表没取全，都只有总榜 */
type Dragon = { date: string; rows: DragonRow[]; estimates: Estimate[]; gaps: string[]; source: string; fetched_at?: string; via?: "exchange"; stale_labels?: true; seats_missing?: true; net_rank?: NetRank; catalog?: CatalogItem[] };
/** 后端排好的名次：居前只排单日榜；只在多日榜上榜的另列，几天合计不和一天的数比 */
type NetRow = Pick<DragonRow, "symbol" | "name" | "board" | "pct" | "span" | "reason"> & { net: number; span_label: string };
type NetRank = { buy: NetRow[]; sell: NetRow[]; multi_day: NetRow[] };
type Scope = "total" | "hot" | "institution" | "northbound";
type Metric = "turnover" | "net";
/** uncounted：单日榜里有几只的席位明细和汇总对不上、没计入按席位分的几项 */
type TrendPoint = { date: string; uncounted?: number } & Record<Scope, Record<Metric, number | null> | null> & Partial<Record<"quant" | "retail", Record<Metric, number | null> | null>>;
/** 较前一交易日：差额（亿元）；百分比在前后不同号、基数太小时为空 */
type Change = { diff_yi: number | null; pct: number | null };
type Trend = { date: string; series: TrendPoint[]; change?: ({ prev_date: string } & Record<Scope, Record<Metric, Change>>) | null; notes?: string[]; estimates: Estimate[]; gaps: string[]; source: string };

const closeTtl = 30 * 60_000;
const partialTtl = 90_000;
type PageProps = { day: string };
const scopes: { id: Scope; label: string }[] = [
  { id: "total", label: "总榜" }, { id: "hot", label: "游资" }, { id: "institution", label: "机构" }, { id: "northbound", label: "北向" },
];

/** 收盘龙虎榜：本机服务定稿的 7 天；齐全 30 分钟，有缺口 90 秒。公开读数，浏览器记住上一次、往日不按交易阶段换 key */
export const dragonQuery = cachedQuery<Dragon, string>({
  key: day => queryKeys.market.panel("dragon-v4", day),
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
  key: day => queryKeys.market.panel("dragon-trend-v4", day),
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
  // 几百万以上写到整万：小数后两位是几十块钱的零头，只会把一列数撑宽
  return `${sign}${value.toLocaleString("zh-CN", { maximumFractionDigits: unit === "万" && value >= 100 ? 0 : 2 })} ${unit}`;
}
/** 席位明细里的金额：单位写在表头（万元），格子里只写数，营业部名才放得下 */
function wan(v: number | null | undefined, signed = false) {
  const n = number(v);
  if (n === null) return "—";
  const value = Math.abs(n) / 1e4;
  return `${n < 0 ? "−" : n > 0 && signed ? "+" : ""}${value.toLocaleString("zh-CN", { maximumFractionDigits: value < 10 ? 1 : 0 })}`;
}
function percent(v: number | null | undefined) {
  const n = number(v);
  return n === null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

/** 上榜区间：1 单日，3 三日累计，null 其他多日榜 */
const spanLabel = (span: DragonRow["span"]) => span === 1 || span === undefined ? "" : span === 3 ? "三日累计" : "多日累计";
/** 上榜原因里已经写明是几天的（「3 日涨幅偏离 20%」「异常期间…」），不用再标「多日累计」 */
const saysSpan = (reason: string) => / 日|^异常期间/.test(reason);
/**
 * 上榜原因的短写法：「有价格涨跌幅限制的日收盘价格涨幅偏离值达到7%的前五只证券」→「涨幅偏离 7%」，几天累计的写「3 日涨幅偏离 20%」。
 * 认不出来的照原文；原文都在悬停提示里。
 */
export function shortReason(raw: string | null | undefined): string {
  const text = raw?.trim() ?? "";
  const hit = /(换手率|振幅|涨幅偏离值|跌幅偏离值|涨幅|跌幅)值?(?:累计)?达到?([+-]?\d+)%(?![(（])/.exec(text);
  if (!hit) return text;
  const days = /连续(三|\d+)个交易日/.exec(text)?.[1];
  const span = days ? `${days === "三" ? 3 : days} 日` : text.startsWith("严重异常期间") ? "异常期间" : "";
  return `${span}${hit[1]!.replace(/率$|值$/, "")} ${hit[2]!.replace(/^[+-]/, "")}%`;
}
/** 较前一交易日：净额只写差额（正负会翻，百分比没意义）；成交额写差额，百分比有意义时括注 */
export function changeText(change: Change | undefined, metric: Metric): string {
  const diff = number(change?.diff_yi), pct = number(change?.pct);
  if (diff === null) return "—";
  return `${diff > 0 ? "+" : diff < 0 ? "−" : ""}${Math.abs(diff).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} 亿${metric === "turnover" && pct !== null ? `（${percent(pct)}）` : ""}`;
}

const isBeijing = (row: DragonRow | Estimate) => ("board" in row && row.board === "BJ") || /\.BJ$/i.test(row.symbol);
const combined = (row: DragonRow) =>
  number(row.hot?.net) !== null && number(row.institution?.net) !== null ? row.hot!.net! + row.institution!.net! : null;

/** 营业部全称去掉公司尾巴，表格里放得下（全称在悬停提示里） */
export const shortSeat = (seat: string) => seat.replace(/(?:证券)?(?:股份有限公司|有限责任公司|有限公司)/, " ").replace(/(?:证券)?营业部$/, "").trim();
/** 标签上写什么：游资写市场俗称；量化、拉萨天团写是哪个营业部（这两类没有各自的俗称）；机构、北向写披露的席位名 */
const tagText = (seat: Seat, kind: SeatKind) => (kind === "retail" || kind === "quant") && seat.seat ? shortSeat(seat.seat).replace(/^东方财富\s*/, "") : seat.name;

/** 每只股票下面一行：榜上这几类席位各是谁、净买多少（横向滚动时贴着左边、按卡片宽度换行）。机构只披露「机构专用」四个字，写几家，不逐个重复 */
function SeatLine({ row, kinds }: { row: DragonRow; kinds: SeatScope[] }) {
  const groups = kinds.map(kind => ({ kind, seats: row[kind]?.seats ?? [] })).filter(group => group.seats.length);
  if (!groups.length) return null;
  return <div className="rv-seat-line">
    {groups.map(({ kind, seats }) => <div key={kind} className="flex flex-wrap items-center gap-1">
      {(kinds.length > 1 || kind === "institution") && <span className="text-micro text-3">{KIND_TITLE[kind]}{kind === "institution" && ` ${seats.length} 家`}</span>}
      {seats.map((seat, index) => <span key={`${seat.name}:${index}`} title={`${seat.seat ? seat.seat + " · " : ""}买入 ${amount(seat.buy)} · 卖出 ${amount(seat.sell)}`}
        className={cn("rounded border px-1.5 text-micro leading-5", (seat.net ?? 0) > 0 ? "border-danger/25 bg-danger/10" : (seat.net ?? 0) < 0 ? "border-success/25 bg-success/10" : "border-border/60")}>
        {kind !== "institution" && `${tagText(seat, kind)} `}<span className={cn("tabular-nums", signColor(seat.net))}>{amount(seat.net, true)}</span>
      </span>)}
    </div>)}
  </div>;
}

type TaggedSeat = Seat & { kind: SeatKind };
const seatsOf = (row: DragonRow): TaggedSeat[] => SEAT_KINDS.flatMap(kind => (row[kind]?.seats ?? []).map(seat => ({ ...seat, kind })));
/** 单日榜里席位明细和汇总对不上的（按投资者类别披露的没有营业部，不算） */
const unreconciled = (row: DragonRow) => row.seat_complete === false && row.seat_state !== "by_investor";

/** 一只股票这条榜的全部席位：买方、卖方各一张小表，认得出的标上类别 */
export function SeatDetail({ row }: { row: DragonRow }) {
  if (row.seat_state === "by_investor") return <p className="text-muted-foreground">这条榜是按投资者类别披露的（自然人、机构、沪深股通各自的合计），没有营业部席位。</p>;
  const seats = seatsOf(row);
  if (!seats.length) return <p className="text-muted-foreground">这一天没有取到这只股票的席位明细。</p>;
  const list = (which: "buy" | "sell") => seats.filter(seat => !seat.side || seat.side === which || seat.side === "both")
    .sort((a, b) => (b[which] ?? 0) - (a[which] ?? 0));
  return <>
    <div className="grid gap-x-6 gap-y-3 md:grid-cols-2">
      {(["buy", "sell"] as const).map(which => {
        const rows = list(which);
        return <table key={which} className="w-full text-left tabular-nums" aria-label={`${row.name}${which === "buy" ? "买方" : "卖方"}席位`}>
          <thead><tr className="text-muted-foreground">
            <th scope="col" className="pb-1 pr-2 font-medium">{which === "buy" ? "买方" : "卖方"}席位 · {rows.length} 家<span className="ml-1.5 font-normal text-micro">万元</span></th>
            <th scope="col" className="pb-1 pr-2 text-right font-medium">买入</th>
            <th scope="col" className="pb-1 pr-2 text-right font-medium">卖出</th>
            <th scope="col" className="pb-1 text-right font-medium">净额</th>
          </tr></thead>
          <tbody>{rows.map((seat, index) => <tr key={index} className="border-t border-border/40">
            <td className="w-full py-1 pr-2 [text-wrap:pretty]" title={seat.seat ?? seat.name}>
              {seat.kind !== "other" && seat.kind !== "institution" && seat.kind !== "northbound" &&
                <span className="mr-1.5 rounded border border-border/60 px-1 text-micro text-2">{seat.name}</span>}
              {seat.seat ? shortSeat(seat.seat) : seat.name}
            </td>
            <td className="whitespace-nowrap py-1 pl-1 pr-2 text-right">{wan(seat.buy)}</td>
            <td className="whitespace-nowrap py-1 pl-1 pr-2 text-right">{wan(seat.sell)}</td>
            <td className={cn("whitespace-nowrap py-1 pl-1 text-right", signColor(seat.net))}>{wan(seat.net, true)}</td>
          </tr>)}</tbody>
        </table>;
      })}
    </div>
    {row.board === "SH" && seats.some(seat => seat.side !== "both") && <p className="mt-2 text-micro text-3">上交所的买方只公布买入额、卖方只公布卖出额，没公布的写「—」。</p>}
    {row.seat_state === "incomplete" && <p className="mt-2 text-warning">这只股票的席位明细加起来和这条榜的买卖额对不上，游资、机构等各项合计没有算它。</p>}
  </>;
}

/** 对照表按类分组成一行行文字：每一类认哪些营业部、各自出自哪篇报道（浮层照着画） */
export function catalogGroups(items: CatalogItem[]) {
  return (["hot", "quant", "retail", "institution", "northbound"] as const).flatMap(kind => {
    const listed = items.filter(item => item.kind === kind);
    if (!listed.length) return [];
    const note = kind === "hot" ? "（只有这些算进游资）" : kind === "quant" || kind === "retail" ? "（另计，不算进游资）" : "";
    return [{ kind, title: KIND_TITLE[kind] + note, lines: listed.map(item => ({ label: item.label,
      text: item.rule ?? item.seats.map((seat, index) => shortSeat(seat) + (item.basis?.[index] ? `（${item.basis[index]}）` : "")).join("、") })) }];
  });
}

/** 席位对照表，点开看 */
function SeatCatalog({ items }: { items: CatalogItem[] }) {
  return <InfoButton label="席位对照表">
    <div className="max-h-80 max-w-sm space-y-2 overflow-auto pr-1 text-caption leading-5">
      <p>龙虎榜只披露营业部。下面的叫法是市场俗称，出自括号里的报道，媒体自己也写「网传」「据传」，不代表账户是谁的。不在表里的营业部不归类，点每行的「席位」照原名看。</p>
      {catalogGroups(items).map(group => <div key={group.kind}>
        <p className="font-medium text-1">{group.title}</p>
        <ul>{group.lines.map(line => <li key={line.label}><span className="text-1">{line.label}</span><span className="text-3">：{line.text}</span></li>)}</ul>
      </div>)}
    </div>
  </InfoButton>;
}

function SourceNotes({ source, gaps }: { source: string; gaps: string[] }) {
  if (!source && !gaps.length) return null;
  return <div className="mt-3 space-y-1 text-micro text-muted-foreground">
    {source && <p>来源 {source}</p>}
    {gaps.length > 0 && <details className="text-warning"><summary className="w-fit cursor-pointer">数据缺口（{gaps.length}）</summary>
      <ul className="mt-1 list-inside list-disc">{gaps.map((gap, i) => <li key={i}>{gap}</li>)}</ul>
    </details>}
  </div>;
}

type Tab = "joint" | SeatScope | "estimates" | "total";
const tabs: { id: Tab; label: string }[] = [
  { id: "joint", label: "游机合力榜" }, { id: "hot", label: "游资榜" },
  { id: "institution", label: "机构榜" }, { id: "northbound", label: "北向榜" },
  { id: "quant", label: "量化榜" }, { id: "retail", label: "拉萨天团" },
  { id: "estimates", label: "席位路径" }, { id: "total", label: "总榜" },
];
const isSeatScope = (tab: Tab): tab is SeatScope => tab !== "joint" && tab !== "estimates" && tab !== "total";
type Sort = "pct" | "hot" | "institution" | "net";
const measure = (row: DragonRow, tab: Tab, sort: Sort) => {
  if (sort === "pct") return row.pct;
  if (sort === "hot" || sort === "institution") return row[sort]?.net;
  return tab === "joint" ? combined(row) : tab === "estimates" ? null : row[tab]?.net;
};

/** 某个分类下列出哪些股票（席位路径另有一张表）：单类的榜只列榜上有这类席位的 */
export function tabRows(rows: DragonRow[], tab: Tab): DragonRow[] {
  return rows.filter(row => {
    if (tab === "estimates") return false;
    if (tab === "joint") return Math.sign(row.hot?.net ?? 0) !== 0 && Math.sign(row.hot?.net ?? 0) === Math.sign(row.institution?.net ?? 0);
    if (tab === "total") return row.total !== null;
    return Boolean(row[tab]?.seats.length);
  });
}

type TrendState = ReturnType<typeof useDragonData<Trend>>;
/** paired：趋势和席位两张卡在同一个面板里（信息流、分享页）—— 说明合成一个 ⓘ、来源只写一次 */
type CardProps = PageProps & { trend: TrendState; paired?: boolean };
const KIND_HELP = "游资只算席位对照表里的知名游资营业部；量化席位和拉萨天团（东方财富证券在西藏的营业部）另计，各自成榜。北向是沪股通专用、深股通专用两个席位。";
const LIST_HELP = "合力榜列出游资和机构同向净买入或同向净卖出的股票。每行的「席位」能看这条榜披露的全部营业部。";

function DragonList({ day, trend, paired }: CardProps) {
  const { data, error, loading, fresh } = useDragonData<Dragon>(dragonQuery.options(day));
  const [picked, setPicked] = useState<Tab>("joint");
  const [beijing, setBeijing] = useState(false);
  const [sort, setSort] = useState<{ field: Sort; ascending: boolean }>({ field: "net", ascending: false });
  /** 展开看完整席位的那一行（一次一行） */
  const [opened, setOpened] = useState("");
  const box = useRef<HTMLDivElement>(null);
  // 展开的席位要是被表格自己的滚动区切掉，把这只股票挪到看得全的位置（只滚表格，不动页面）
  useEffect(() => {
    const area = box.current, group = area?.querySelector<HTMLElement>("[data-open]");
    if (!area || !group) return;
    const outer = area.getBoundingClientRect(), inner = group.getBoundingClientRect(), head = area.querySelector("thead")?.offsetHeight ?? 0;
    if (inner.bottom > outer.bottom) area.scrollTop += Math.min(inner.bottom - outer.bottom, inner.top - outer.top - head);
  }, [opened]);
  // 这一天没有能用的席位（用的交易所名单、手上只有旧对照表分的，或席位表没取全）：按席位分的榜都不列，直接看总榜
  const noSeats = data?.via === "exchange" || Boolean(data?.stale_labels || data?.seats_missing);
  const choices = noSeats ? tabs.filter(item => item.id === "total" || item.id === "estimates") : tabs;
  const tab = choices.some(item => item.id === picked) ? picked : "total";
  const visibleRows = (data?.rows ?? []).filter(row => beijing || !isBeijing(row));
  const labeledRows = visibleRows.filter(row => row.hot?.seats.length);
  const loose = visibleRows.filter(row => row.span === 1 && unreconciled(row)).length;
  const ranked = tabRows(visibleRows, tab).sort((a, b) => {
    const av = number(measure(a, tab, sort.field)), bv = number(measure(b, tab, sort.field));
    if (av === null) return bv === null ? 0 : 1;
    if (bv === null) return -1;
    return (sort.ascending ? 1 : -1) * (av - bv);
  });
  const estimates = (trend.data?.estimates ?? data?.estimates ?? []).filter(row => row.last_date <= day && (beijing || !isBeijing(row)));
  const peak = Math.max(1,...ranked.map(row=>Math.abs(measure(row,tab,"net") ?? 0)));
  const selectedLabel = tabs.find(item => item.id === tab)?.label;
  /** 这个分类列出哪几类席位（合力榜是游资和机构两类，单类的榜就是它自己） */
  const shown: SeatScope[] = tab === "joint" ? ["hot", "institution"] : isSeatScope(tab) ? [tab] : [];
  // 多日榜是几天合计，排在单日榜后面另成一段，不混进单日的名次
  const single = ranked.filter(row => !spanLabel(row.span)), multi = ranked.filter(row => spanLabel(row.span));
  const columns = 4 + (tab === "joint" ? 3 : tab === "total" ? 4 : 1);
  function Sortable({ field, wide, children }: { field: Sort; wide?: boolean; children: string }) {
    const current = sort.field === field;
    return <th scope="col" className={cn("px-2 py-2 text-right font-medium", wide && "rv-wide")}
      aria-sort={current ? (sort.ascending ? "ascending" : "descending") : "none"}>
      <button type="button" className="inline-flex items-center gap-0.5 hover:text-foreground"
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
      {!paired && <ContextHelp>{LIST_HELP}{KIND_HELP}</ContextHelp>}
    </div>
    {visibleRows.length > 0 && !noSeats && <p className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span><strong className="text-foreground">{labeledRows.length} / {visibleRows.length} 只</strong>有认得出的游资席位</span>
      {!!data?.catalog?.length && <span className="inline-flex items-center gap-1">席位对照表<SeatCatalog items={data.catalog} /></span>}
      {loose > 0 && <span className="text-warning">{loose} 只单日榜的席位明细缺或和汇总对不上，各项合计没算它们</span>}
    </p>}
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <div aria-label="龙虎榜分类" className="flex flex-wrap gap-1">
        {choices.map(item => <button key={item.id} type="button" aria-pressed={tab === item.id}
          className={cn("rounded-md px-2 py-1 text-xs", tab === item.id ? "bg-selected font-semibold text-1" : "text-muted-foreground hover:bg-muted")}
          onClick={() => { setPicked(item.id); setSort({ field: "net", ascending: false }); setOpened(""); }}>{item.label}</button>)}
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={beijing} onChange={event => setBeijing(event.target.checked)} />显示北交所
      </label>
    </div>
    {error && tab !== "estimates" && <p role="status" className="mb-2 text-xs text-warning">{error}</p>}
    {data?.via === "exchange" && <p role="status" className="mb-2 text-xs text-warning">
      东财龙虎榜没取到，这一天用的是深交所、上交所的交易公开信息：只有上榜名单、原因和成交额，席位明细、买卖额和涨跌幅缺，不含北交所。
    </p>}
    {(data?.stale_labels || data?.seats_missing) && (serverStale(data)
      ? <p role="status" className="mb-2 text-xs text-muted-foreground">席位正在重新取，取到自动补上，先看总榜。</p>
      : <p role="status" className="mb-2 text-xs text-warning">这一天的席位{data.seats_missing ? "表没取全" : "还没按现在的对照表重新取到"}，游资、机构、北向等各榜先不列，只有总榜。</p>)}
    {tab === "estimates" ? <>
        <p className="mb-2 text-xs text-muted-foreground">近 15 个交易日 · 只跟对照表里的游资席位，只累计单日榜。多日榜旁列，缺报不补零。标签不等于个人，净额不能推断持仓。</p>
        {!trend.data && estimates.length > 0 && <p role="status" className="mb-2 text-xs text-muted-foreground">
          {trend.loading ? "正在汇总历史披露，当前显示所选交易日记录。" : "历史汇总暂未取得，当前显示所选交易日记录。"}
        </p>}
        {!estimates.length ? (trend.loading ? <DataState loading skeleton="table" rows={4} /> : trend.error ? <DataState error={trend.error} errorTitle="游资披露没取到" />
          : <DataState status="empty" emptyText="所选日期附近暂未取得可追踪的游资披露记录。" />) :
          <SeatPaths key={day} rows={estimates}/>}
      </> : !data ? (loading ? <DataState loading skeleton="table" rows={4} source="龙虎榜披露" /> : <DataState status="empty" emptyText="待取得席位披露。" />) :
      !ranked.length ? <p className="py-4 text-xs text-muted-foreground">{tab === "joint" ? "这一天没有游资和机构同向买卖的股票。" : isSeatScope(tab) ? `这一天的榜上没有${KIND_TITLE[tab]}席位。` : "本日暂未取得可核验的总榜记录。"}</p> :
        <div ref={box} className={cn("rv-rank-table overflow-x-auto", opened && "rv-opened")}>
          <table aria-label={selectedLabel} className="rv-dragon-table w-full whitespace-nowrap text-left text-xs">
            <thead className="border-b border-border/60 bg-muted/35 text-muted-foreground"><tr>
              <th scope="col" className="rv-wide w-8 px-2 py-2 font-medium">序</th>
              <th scope="col" className="px-2 py-2 font-medium">股票</th>
              <Sortable field="pct">涨跌幅</Sortable>
              {tab === "joint" ? <><Sortable field="hot" wide>游资净买</Sortable><Sortable field="institution" wide>机构净买</Sortable><Sortable field="net">合计净买</Sortable></>
                : isSeatScope(tab) && <Sortable field="net">净买</Sortable>}
              {tab === "total" && <>
                <th scope="col" className="rv-wide px-2 py-2 text-right font-medium" title="个股成交额；多日榜是异常期间累计">成交额</th>
                <th scope="col" className="rv-wide px-2 py-2 text-right font-medium">买入额</th>
                <th scope="col" className="rv-wide px-2 py-2 text-right font-medium">卖出额</th>
                <Sortable field="net">净买入</Sortable>
              </>}
              <th scope="col" className="px-2 py-2 text-right font-medium">席位</th>
            </tr></thead>
              {[...single, ...multi].map((row, index) => {
                const id = `${row.symbol}/${row.span}`, open = opened === id, reason = shortReason(row.reason);
                return <Fragment key={`${id}/${index}`}>
              {index === single.length && <tbody><tr className="border-b border-border/40"><th scope="rowgroup" colSpan={columns} className="px-2 py-2 text-left font-medium text-muted-foreground">多日累计上榜 · 几天合计，不和单日的比名次</th></tr></tbody>}
              <tbody data-open={open || undefined} className="rv-dragon-group border-b border-border/40 last:border-0">
              <tr>
                <td className="rv-wide px-2 py-2 tabular-nums text-muted-foreground">{index < single.length ? index + 1 : "—"}</td>
                <td className="px-2 py-2"><StockLink code={row.symbol} name={row.name || row.symbol} meta={{ reason: row.reason ?? null }} /> <span className="text-muted-foreground">{row.symbol}</span>
                  {spanLabel(row.span) && !saysSpan(reason) && <span className="ml-1"><ReviewBadge>{spanLabel(row.span)}</ReviewBadge></span>}
                  {row.board === "BJ" && <span className="ml-1"><ReviewBadge>北交所</ReviewBadge></span>}
                  {unreconciled(row) && !noSeats && <span className="ml-1"><ReviewBadge>明细不全</ReviewBadge></span>}
                  {reason && <p title={row.reason} className="max-w-52 truncate text-micro text-muted-foreground">{reason}</p>}
                </td>
                <td className={cn("px-2 py-2 text-right tabular-nums", signColor(row.pct))}>{percent(row.pct)}</td>
                {tab === "joint" ? <>
                  <td className={cn("rv-wide px-2 py-2 text-right tabular-nums", signColor(row.hot?.net))}>{amount(row.hot?.net, true)}</td>
                  <td className={cn("rv-wide px-2 py-2 text-right tabular-nums", signColor(row.institution?.net))}>{amount(row.institution?.net, true)}</td>
                  <td className={cn("rv-scale px-2 py-2 text-right font-semibold tabular-nums", signColor(combined(row)))}>
                    {!!combined(row) && <i aria-hidden data-sign={Math.sign(combined(row)!)} style={{width:100*Math.abs(combined(row)!)/peak+"%"}}/>}
                    {amount(combined(row), true)}
                  </td>
                </> : isSeatScope(tab) && <td className={cn("rv-scale px-2 py-2 text-right font-semibold tabular-nums", signColor(row[tab]?.net))}>
                  {!!row[tab]?.net && <i aria-hidden data-sign={Math.sign(row[tab]!.net!)} style={{width:100*Math.abs(row[tab]!.net!)/peak+"%"}}/>}
                  {amount(row[tab]?.net, true)}
                </td>}
                {tab === "total" && <>
                  <td className="rv-wide px-2 py-2 text-right tabular-nums">{amount(row.amount)}</td>
                  <td className="rv-wide px-2 py-2 text-right tabular-nums">{amount(row.total?.buy)}</td>
                  <td className="rv-wide px-2 py-2 text-right tabular-nums">{amount(row.total?.sell)}</td>
                  <td className={cn("rv-scale px-2 py-2 text-right font-semibold tabular-nums", signColor(row.total?.net))}>
                    {!!row.total?.net && <i aria-hidden data-sign={Math.sign(row.total.net)} style={{width:100*Math.abs(row.total.net)/peak+"%"}}/>}
                    {amount(row.total?.net, true)}
                  </td>
                </>}
                <td className="px-2 py-2 text-right">
                  <button type="button" aria-expanded={open} aria-label={`${row.name || row.symbol}的全部席位`} onClick={() => setOpened(open ? "" : id)}
                    className={cn("inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground", open ? "text-1" : "text-muted-foreground")}>
                    席位<ChevronDown aria-hidden="true" className={cn("h-3 w-3 transition-transform", open && "rotate-180")} />
                  </button>
                </td>
              </tr>
              {tab === "total" && <tr className="rv-narrow"><td colSpan={columns} className="!p-0"><div className="rv-seat-line text-micro text-3">
                <span>成交 {amount(row.amount)}</span><span>买入 {amount(row.total?.buy)}</span><span>卖出 {amount(row.total?.sell)}</span>
              </div></td></tr>}
              {shown.some(kind => row[kind]?.seats.length) && <tr><td colSpan={columns} className="!p-0"><SeatLine row={row} kinds={shown} /></td></tr>}
              {open && <tr><td colSpan={columns} className="!p-0">
                <div className="rv-seat-detail whitespace-normal px-2 py-2 text-xs"><SeatDetail row={row} /></div>
              </td></tr>}
              </tbody>
              </Fragment>;})}
          </table>
        </div>}
    {tab === "estimates" && trend.data ? <SourceNotes source={trend.data.source} gaps={trend.data.gaps} /> :
      data && <SourceNotes source={data.source} gaps={data.gaps} />}
  </GlassCard>;
}

/** 净买入 / 净卖出居前：只排单日榜；只在多日榜上榜的另列一段 */
export function DragonSummary({ day }: PageProps) {
  const { data, error, loading } = useDragonData<Dragon>(dragonQuery.options(day));
  const rank = data?.net_rank;
  if (!rank) return data ? null : loading ? <DataState loading skeleton="table" rows={3} source="龙虎榜名次" /> : error ? <DataState error={error} errorTitle="龙虎榜名次没取到" /> : null;
  if (!rank.buy.length && !rank.sell.length && !rank.multi_day.length) return null;
  const list = (rows: NetRow[]) => rows.length ? <ul>
    {rows.map((x, i) => <li key={`${x.symbol}/${i}`} className="flex items-center gap-2 border-b border-line py-1 text-body last:border-0">
      <span className="min-w-0 flex-1 truncate" title={x.reason}><StockLink code={x.symbol} name={x.name || x.symbol} meta={{ reason: x.reason ?? null }} /> <span className="font-mono text-micro text-3">{x.symbol}</span>
        <span className="ml-2 text-micro text-3">{[shortReason(x.reason), x.span !== 1 && !saysSpan(shortReason(x.reason)) && x.span_label].filter(Boolean).join(" · ")}</span></span>
      <span className={cn("num whitespace-nowrap text-caption", signColor(x.pct))}>{percent(x.pct)}</span>
      <span className={cn("num min-w-14 whitespace-nowrap text-right text-caption", signColor(x.net))}>{amount(x.net, true)}</span>
    </li>)}
  </ul> : <p className="py-1.5 text-caption text-3">这一天没有。</p>;
  return <div className="rv-dragon-detail mt-2">
    <div className="grid gap-4 md:grid-cols-2">
      <div><h4 className="mb-1.5 text-caption font-medium text-2">净买入居前 · 单日榜</h4>{list(rank.buy)}</div>
      <div><h4 className="mb-1.5 text-caption font-medium text-2">净卖出居前 · 单日榜</h4>{list(rank.sell)}</div>
    </div>
    {rank.multi_day.length > 0 && <details className="mt-2">
      <summary className="w-fit cursor-pointer text-caption text-2 hover:text-1">只在多日榜上榜的 {rank.multi_day.length} 只 · 几天合计，不排进上面的名次</summary>
      <div className="mt-1.5">{list(rank.multi_day)}</div>
    </details>}
  </div>;
}

function DragonTrend({ day, trend, paired }: CardProps) {
  const { data, loading, error } = trend;
  const [metric, setMetric] = useState<Metric>("net");
  const p = usePalette();
  const current = data?.series.find(row => row.date === day);
  const pointsAvailable = data?.series.some(row => scopes.some(({ id }) => number(row[id]?.[metric]) !== null));
  const option = useMemo(() => data && {
    animation: false,
    color: [p.primary, p.benchmark, "#669ff2", "#b69cf5"],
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
      <ContextHelp>成交额为买入额与卖出额之和，净额为买入减卖出；趋势只加单日上榜的，不含三日累计等多日榜，缺值处断线。{paired && LIST_HELP}{KIND_HELP}</ContextHelp>
      <div className="ml-auto flex gap-1" aria-label="龙虎榜趋势指标">
        {(["net", "turnover"] as const).map(id => <button type="button" key={id} aria-pressed={id === metric}
          className={cn("rounded-md px-1.5 py-1 text-xs", id === metric ? "bg-selected font-semibold text-1" : "text-muted-foreground hover:bg-muted")}
          onClick={() => setMetric(id)}>{id === "turnover" ? "成交额" : "净额"}</button>)}
      </div>
    </div>
    {current && <div className="rv-dragon-stat mb-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
      {scopes.map(({ id, label }) => {
        const value = number(current?.[id]?.[metric]);
        const change = data?.change?.[id]?.[metric];
        return <div className="rounded border border-border/60 bg-muted/25 p-3" key={id}>
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">{label}{metric === "net" ? "净额" : "成交额"}
              {id === "total" && metric === "net" && !!data?.notes?.length && <InfoButton label="总榜净额的口径" className="-my-2" described>{data.notes.join("")}</InfoButton>}</span>
            {metric === "net" && value !== null && value !== 0 && <span className={signColor(value)}>{value > 0 ? "净买" : "净卖"}</span>}
          </div>
          <p className={cn("mt-0.5 num text-base font-semibold", metric === "net" && signColor(value))}>{amount(value, metric === "net")}</p>
          <p className="text-micro text-muted-foreground" title={data?.change ? `和 ${data.change.prev_date} 比` : undefined}>较前一交易日 <span className={signColor(change?.diff_yi)}>{changeText(change, metric)}</span></p>
        </div>;
      })}
    </div>}
    {current && <DragonAside point={current} metric={metric} />}
    <DragonSummary day={day} />
    {pointsAvailable && option && data ? <ReviewPlot option={option} height={178} label="龙虎榜趋势" dates={data.series.map(d=>d.date)}
      read={i => scopes.map(({id,label})=><span key={id}>{label} <b>{amount(data.series[i]?.[id]?.[metric],metric === "net")}</b></span>)} /> :
      (loading ? <p role="status" className="py-2 text-xs text-muted-foreground">正在读取龙虎榜历史趋势…</p> : error ? <DataState error={error} errorTitle="龙虎榜趋势没取到" /> : <DataState status="empty" emptyText="所选区间暂未取得趋势数据。" />)}
    {data && <SourceNotes source={paired ? "" : data.source} gaps={data.gaps} />}
  </GlassCard>;
}

/** 趋势卡片读数下面的一行：不算进游资的量化席位、拉萨天团各是多少；有没计入的股票也写在这里 */
function DragonAside({ point, metric }: { point: TrendPoint; metric: Metric }) {
  const parts = (["quant", "retail"] as const).flatMap(kind => {
    const value = number(point[kind]?.[metric]);
    return value === null ? [] : [{ kind, value }];
  });
  const uncounted = point.uncounted ?? 0;
  if (!parts.length && !uncounted) return null;
  // 一只对得上的都没有（席位表没取到，或这一天用的交易所原文）：这几项是没有数，不是漏了几只
  const none = uncounted > 0 && number(point.hot?.[metric]) === null;
  return <p className="mb-3 flex flex-wrap gap-x-3 gap-y-1 text-micro text-muted-foreground">
    {parts.length > 0 && <span>不算进游资：{parts.map(({ kind, value }, index) => <span key={kind}>{index > 0 && " · "}{KIND_TITLE[kind]}{kind === "quant" ? "席位" : ""}{" "}
      <span className={cn("tabular-nums", metric === "net" && signColor(value))}>{amount(value, metric === "net")}</span></span>)}</span>}
    {uncounted > 0 && <span className="text-warning">{none ? "这一天没有取到可用的席位明细，游资、机构、北向这几项没有数"
      : `${uncounted} 只单日榜的席位明细缺或和汇总对不上，游资、机构、北向这几项没算它们`}</span>}
  </p>;
}

/** only：只画趋势或席位明细（看板格里各占一格）；不给 = 两块都画 */
export function ReviewDragon({ only, ...props }: PageProps & { only?: "trend" | "seats" }) {
  const trend = useDragonData<Trend>(trendQuery.options(props.day));
  if (only === "trend") return <DragonTrend day={props.day} trend={trend} />;
  if (only === "seats") return <DragonList {...props} trend={trend} />;
  return <div className="grid gap-3">
    <DragonTrend day={props.day} trend={trend} paired />
    <DragonList {...props} trend={trend} paired />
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
