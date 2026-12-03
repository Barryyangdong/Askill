import { JourneyLink } from "@/components/JourneyLink";
import { StockDetail } from "@/components/StockDetail";
import { SymbolSearch } from "@/components/SymbolSearch";
import { addWatch } from "@/lib/watchlist";
import { StockLink } from "@/components/StockLink";
import { openStock, useStockDrawer } from "@/lib/stockDrawer";
import { useRowNav } from "../../../core/lib/useRowNav";
/**
 * 盯盘 · 实时动态:持仓与自选、昨日梯队、大票、昨日成交额前十的当下读数,和盘中异动流。
 * 移植自 Vibe AStock v2.0.0 的「实时动态」「昨日梯队」两页(合成一页);异动规则同 VA:
 * 3 分钟内涨跌 ≥ 1.5% 记急拉 / 急跌,碰到 / 离开涨停价记封板 / 开板,同一只同一类 5 分钟不重复。
 * 只列客观读数,不排序打分、不给买卖倾向。
 */
import { useSearchParams } from "react-router-dom";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { storageGet, storageSet } from "@/lib/storage";
import { Tabs } from "@/components/ui/Tabs";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { MarketBadge } from "@/components/ui/MarketBadge";
import { DataState } from "@/components/ui/DataState";
import { MonitorStatus } from "@/components/MonitorStatus";
import { MarketCoverage } from "@/components/MarketCoverage";
import { createContext, useContext, lazy, Suspense, useState, useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useAiPage } from "../../../core/ai/pageContext";
import { finite, signed, yi } from "./format";
import type { WatchPoll } from "./useWatchPoll";
import { quoteCoverage, quoteEpoch } from "./quoteCoverage";
import type { AlertKind, LadderWatchRow, WatchAlert, WatchRow, WatchView } from "./watchTypes";

const LazyKlineCard = lazy(() => import("@/components/KlineCard").then(m => ({ default: m.KlineCard })));
const LazyObservationCards = lazy(() => import("@/components/ObservationCards").then(m => ({ default: m.ObservationCards })));
const LazyStockComparison = lazy(() => import("@/components/StockComparison").then(m => ({ default: m.StockComparison })));
const StockSelection = createContext<{ code: string | null; pick: (row: WatchRow) => void } | null>(null);

export const THRESHOLDS = [1.5, 3, 5];
export type Scope = "all" | "mine";
export type LadderFilter = 1 | 2 | 3;

/** 急拉急跌按幅度筛;封板开板没有幅度,一直留着。「持仓与自选」只看来源里带这两样的 */
export function filterAlerts(alerts: WatchAlert[], threshold: number, scope: Scope): WatchAlert[] {
  return alerts.filter((a) => {
    const c = finite(a.change_pct);
    if (c !== null && Math.abs(c) < threshold - 1e-9) return false;
    return scope === "all" || a.sources.includes("持仓") || a.sources.includes("自选");
  });
}

/** 昨日涨停的票今天怎么样:只数行情时间是今天的;封住与否后端不说(午休、竞价、休市)时是 null,不当 0 */
export function ladderStats(rows: LadderWatchRow[]) {
  const today = rows.filter((r) => r.today && finite(r.pct) !== null);
  return {
    total: rows.length, sample: today.length,
    up: today.filter((r) => r.pct! > 0).length,
    down: today.filter((r) => r.pct! < 0).length,
    sealed: rows.some((r) => r.at_limit !== null) ? rows.filter((r) => r.at_limit === true).length : null,
  };
}

/** 梯队统计那一行;今天一只都没取到时说清楚下面是哪天的读数,不写「上涨 0 · 下跌 0」 */
function ladderLine(ls: ReturnType<typeof ladderStats>, v: WatchView): string {
  if (ls.sample === 0) {
    const old = v.quote_day && v.quote_day !== v.date ? `,下面是 ${v.quote_day} 的读数(标「非今日」)` : "";
    return `今天还没取到这 ${ls.total} 只的行情${old}`;
  }
  return `取到今天行情 ${ls.sample}/${ls.total} 只 · 上涨 ${ls.up} · 下跌 ${ls.down} · 封住 ${ls.sealed ?? "—"}`;
}

/** 异动类型：封板 = 涨停实底，开板 = 炸板描边，急拉 / 急跌 = 涨跌色文字 */
function KindTag({ kind }: { kind: AlertKind }) {
  if (kind === "封板") return <MarketBadge kind="limitUp">封板</MarketBadge>;
  if (kind === "开板") return <MarketBadge kind="broken">开板</MarketBadge>;
  return <span className={cn("text-micro font-medium", kind === "急拉" ? "text-up" : "text-down")}>{kind}</span>;
}

function Price({ r }: { r: WatchRow }) {
  if (finite(r.price) === null) return <span className="text-muted-foreground">没取到</span>;
  return (
    <span className="whitespace-nowrap">
      <Num value={r.price} grouping={false} digits={2} flash />
      {!r.today && <span className="ml-1 text-micro text-3" title={r.quote_time ? `行情时间 ${r.quote_time}` : undefined}>非今日</span>}
    </span>
  );
}

function Name({ r }: { r: WatchRow }) {
  const selection = useContext(StockSelection);
  if (selection) return <span className="whitespace-nowrap"><button type="button" aria-label={`查看 ${r.name || r.code} 走势`} aria-pressed={selection.code === normalizeMarketSymbol(r.code)} onClick={() => selection.pick(r)} className="stock-name inline-flex min-h-11 min-w-11 items-center hover:underline md:min-h-0 md:min-w-0">{r.name || r.code}</button> <span className="font-mono text-micro text-3">{r.code}</span></span>;
  // 股票名统一用 StockLink（点开个股抽屉，⌘ 点击开完整页）
  const boards = "boards" in r && typeof r.boards === "number" ? r.boards : undefined;
  return <StockLink code={r.code} name={r.name} showCode meta={{ boards }} className="stock-name" />;
}

type Col = { key: string; head: string; cell: (r: never) => ReactNode; className?: string };
function StockTable<R extends WatchRow>({ rows, cols, empty, label }: { rows: R[]; cols: Col[]; empty: string; label: string }) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("original");
  const shown = rows.filter(r => `${r.name} ${r.code}`.toLowerCase().includes(search.trim().toLowerCase()));
  if (sort !== "original") shown.sort((a, b) => {
    const av = finite(sort === "amount" ? a.amount_yuan : a.pct), bv = finite(sort === "amount" ? b.amount_yuan : b.pct);
    if (av === null) return bv === null ? 0 : 1;
    if (bv === null) return -1;
    return sort === "asc" ? av - bv : bv - av;
  });
  // J/K 移动当前行，Enter 打开个股抽屉；抽屉开着时跟着当前行换股票
  const nav = useRowNav({ count: shown.length, onOpen: (i) => { const r = shown[i]; if (r) openStock(r.code, { name: r.name }); },
    onActiveChange: (i) => { const r = shown[i]; if (r) useStockDrawer.getState().follow(r.code, { name: r.name }); } });
  if (!rows.length) return <DataState status="empty" emptyText={empty} className="py-4"
    emptyAction={(label === "自选" || label === "持仓") && <JourneyLink className="inline-flex h-7 items-center rounded border border-line-strong px-2.5 text-caption text-1 hover:bg-layer" to={`/my-stocks?tab=${label === "自选" ? "watch" : "hold"}`}>{label === "自选" ? "添加自选" : "管理持仓"}</JourneyLink>} />;
  return (
    <div className="overflow-x-auto">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <input aria-label={`筛选${label}`} placeholder="名称 / 代码" value={search} onChange={e => setSearch(e.target.value)} className="h-7 w-32 rounded border border-line-strong bg-selected px-2 text-caption" />
        <select aria-label={`${label}排序`} value={sort} onChange={e => setSort(e.target.value)} className="h-7 rounded border border-line-strong bg-selected px-1.5 text-caption"><option value="original">默认顺序</option><option value="desc">涨幅优先</option><option value="asc">跌幅优先</option><option value="amount">成交额优先</option></select>
        <span className="num text-caption text-3">{shown.length} / {rows.length} 只</span>
      </div>
      <table aria-label={label} className="data-table watch-table w-full text-left text-body">
        <thead className="text-caption text-3">
          <tr>{cols.map((c) => <th key={c.key} className={cn("whitespace-nowrap px-2 py-1.5 font-medium", c.className)}>{c.head}</th>)}<th className="px-2 py-1.5 text-right font-medium">报价时间</th></tr>
        </thead>
        <tbody {...nav.containerProps}>
          {shown.map((r, i) => (
            <tr key={r.code} className="border-t border-line" {...nav.rowProps(i)}>
              {cols.map((c) => <td key={c.key} data-col={c.key} className={cn("whitespace-nowrap px-2 py-1.5", c.className)}>{(c.cell as (x: R) => ReactNode)(r)}</td>)}
              <td data-col="time" className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-caption text-3" title={r.quote_time ?? "来源未提供时间"}>{quoteEpoch(r.quote_time) === null ? "未知" : new Date(quoteEpoch(r.quote_time)!).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}{!r.today && " · 非今日"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!shown.length && <p className="py-4 text-caption text-3">没有匹配的股票</p>}
    </div>
  );
}

const NAME: Col = { key: "name", head: "名称", cell: (r: WatchRow) => <Name r={r} /> };
const PRICE: Col = { key: "price", head: "现价", cell: (r: WatchRow) => <Price r={r} />, className: "text-right" };
const PCT: Col = { key: "pct", head: "今日", cell: (r: WatchRow) => <span className="font-semibold"><Num value={r.pct} unit="%" signed colorBy="sign" flash /></span>, className: "text-right" };
const AMOUNT: Col = { key: "amount", head: "成交额", cell: (r: WatchRow) => <span className="num text-2">{yi(r.amount_yuan)}</span>, className: "text-right" };
const PNL: Col = { key: "pnl", head: "浮动盈亏", cell: (r: WatchRow & { pnl_pct: number | null }) => <Num value={r.pnl_pct} unit="%" signed colorBy="sign" />, className: "text-right" };
const BOARDS: Col = { key: "boards", head: "昨日", cell: (r: LadderWatchRow) => <span className="num font-semibold text-1">{r.label}</span> };
const SECTOR: Col = { key: "sector", head: "行业", cell: (r: LadderWatchRow) => <span className="text-2">{r.sector || "—"}</span> };
const SEAL: Col = { key: "seal", head: "", cell: (r: LadderWatchRow) => (r.at_limit ? <MarketBadge kind="limitUp">封住</MarketBadge> : null) };
const RANK: Col = { key: "rank", head: "#", cell: (r: WatchRow & { rank: number }) => <span className="num text-3">{r.rank || "—"}</span> };

function EmptyWatchlist({onPublic,onRefresh}: {onPublic:()=>void;onRefresh?:()=>void}) {
  const [input,setInput] = useState("");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const save = async () => {
    const symbol = normalizeMarketSymbol(input);
    if (!symbol || !/^\d{6}$/.test(symbol) || /^[29]00/.test(symbol)) {
      setMessage("请先选中一只 A 股，或输入完整股票代码。");
      return;
    }
    if (busy) return;
    setBusy(true);
    try { await addWatch(symbol); setMessage(`${symbol} 已加入自选，正在更新行情。`); onRefresh?.(); }
    catch { setMessage("自选暂未保存，请重试。"); }
    finally { setBusy(false); }
  };
  return <div className="space-y-3 py-2 text-body">
    <p className="text-2">自选里还没有 A 股。</p>
    <div className="flex flex-wrap items-center gap-2">
      <SymbolSearch ariaLabel="搜索添加自选股" value={input} onChange={setInput} markets={["CN"]} placeholder="名称 / 代码 / 拼音" onEnter={()=>void save()} disabled={busy}/>
      <button type="button" disabled={busy} className="inline-flex h-8 items-center rounded border border-line-strong px-3 text-caption text-1 hover:bg-layer" onClick={()=>void save()}>{busy?"正在添加…":"添加自选"}</button>
      <button type="button" onClick={onPublic} className="inline-flex h-8 items-center rounded px-3 text-caption text-2 hover:bg-layer hover:text-1">查看公共样本 · 昨日梯队</button>
    </div>
    {message && <p role="status" className="text-xs">{message}</p>}
  </div>;
}

export function AlertFeed({ v, threshold, scope, onThreshold, onScope }: { v: WatchView; threshold: number; scope: Scope; onThreshold: (n: number) => void; onScope: (s: Scope) => void }) {
  const shown = filterAlerts(v.alerts, threshold, scope);
  return (
    <Panel title="盘中异动" meta={v.alerts.length ? `${v.alerts.length} 条` : undefined} dense className="watch-feed"
      actions={<span className="text-micro text-3" title={`急拉 / 急跌（${v.rules.window_min} 分钟内 ±${v.rules.surge_pct}%）· 封板 / 开板 · 同一只同一类 ${v.rules.cooldown_min} 分钟内不重复。客观行情事件，不是推荐也不是预测。`}>口径</span>}>
      <div className="flex flex-wrap items-center gap-2 px-3 pt-2">
        <Tabs variant="chip" size="sm" label="急拉急跌的幅度" value={String(threshold)} onChange={k => onThreshold(Number(k))}
          options={THRESHOLDS.map(t => ({ key: String(t), label: `≥${t}%` }))} />
        <Tabs variant="chip" size="sm" label="异动显示范围" value={scope} onChange={onScope}
          options={[{ key: "all", label: "全部" }, { key: "mine", label: "持仓与自选" }]} />
      </div>
      {shown.length === 0 ? (
        <p role="status" className="px-3 py-3 text-body text-3">
          {v.alerts.length ? `按当前筛选没有异动（今天共记下 ${v.alerts.length} 条）。`
            : v.detecting ? "还没有异动。急拉、急跌、封板、开板会实时出现在这里。"
            : `${v.phase_label}，不判断异动${v.trading_day === false ? "" : "；连续竞价时段（9:30–11:30、13:00–14:57）页面开着就会盯"}。`}
        </p>
      ) : (
        <ol aria-label="异动列表" className="watch-feed-list">
          {shown.map((a, i) => (
            <li key={`${a.ts}-${a.code}-${a.kind}-${i}`}>
              <span className="font-mono text-caption text-3">{a.ts}</span>
              <span className="watch-feed-kind"><KindTag kind={a.kind} /></span>
              <span className="min-w-0">
                <span className="stock-name">{a.name}</span> <span className="font-mono text-micro text-3">{a.code}</span>
                <span className="block truncate text-caption text-2" title={a.msg}>{a.msg}</span>
              </span>
              <span className="text-micro text-3">{a.sources.join(" · ")}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="px-3 pb-2 text-micro text-3">封板 / 开板不受幅度筛选限制</p>
    </Panel>
  );
}

/** 数据源状态入口：行情缺口、来源、后台监测、覆盖率收在一个按钮里，不在页面里堆提示 */
export function WatchStatusEntry({ notes, source }: { notes: string[]; source?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="watch-status" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary aria-label="数据状态">
        <span className={cn("status-dot", notes.length ? "bg-warn" : "bg-live")} aria-hidden="true" />
        <span>{notes.length ? `数据 · ${notes.length} 条提示` : "数据正常"}</span>
      </summary>
      <div className="watch-status-card floating">
        {notes.length > 0 && <ul className="space-y-1">{notes.map(n => <li key={n} className="text-caption text-2">{n}</li>)}</ul>}
        {source && <p className="mt-2 text-micro text-3">来源：{source}</p>}
        {open && <div className="mt-3 space-y-3"><MonitorStatus /><MarketCoverage /></div>}
      </div>
    </details>
  );
}

/** 行情池的四个视图（segment）；以前的「成交额」并进「大票」下面 */
const POOLS = ["ladder", "watchlist", "holdings", "bigcap"] as const;
type Pool = typeof POOLS[number];

/** 状态行：交易阶段、北京时间、行情日期、最后报价、数据状态入口（今日页各阶段共用） */
/** 收盘后看本交易日复盘；休市日看上一交易日复盘；盘中不给链接 */
export const reviewDayOf = (v: WatchView): string | null =>
  v.trading_day === true && v.phase === "closed" ? v.date
    : v.trading_day === false || v.phase === "weekend" ? v.quote_day : null;

/** 各行情池里最新一笔报价的时间（今日页的状态行不跟某一个池走，取全部池） */
function latestQuoteOf(v: WatchView): Date | null {
  const rows = [...(v.ladder?.rows ?? []), ...v.watchlist, ...v.holdings, ...(v.bigcap?.top ?? []), ...(v.bigcap?.bottom ?? []), ...(v.turnover?.rows ?? [])];
  const latest = quoteCoverage(rows, Date.now()).latest;
  return latest == null ? null : new Date(latest);
}

/** 没传 latest / reviewDay 时按整份读数自己算（今日页信息流把状态行提到页首，不经行情池） */
export function TodayStatusBar({ v, paused = false, error = null, onRetry, latest: latestProp, quoteDay: quoteDayProp, reviewDay: reviewDayProp }: {
  v: WatchView; paused?: boolean; error?: string | null; onRetry?: () => void; latest?: Date | null; quoteDay?: string; reviewDay?: string | null;
}) {
  const latest = latestProp === undefined ? latestQuoteOf(v) : latestProp;
  const quoteDay = quoteDayProp ?? latest?.toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const reviewDay = reviewDayProp === undefined ? reviewDayOf(v) : reviewDayProp;
  const detecting = v.detecting && !paused;
  return (
    <div aria-label="交易阶段与报价时间" className="today-status">
        <span className="inline-flex items-center gap-1.5 text-1">
          <span className={cn("status-dot", detecting ? "bg-live" : paused ? "bg-warn" : "bg-flat")} aria-hidden="true" />
          {detecting ? `盯盘中 · ${v.phase_label}` : v.phase_label}
        </span>
        {paused
          ? <span role="status" className="text-warn">页面在后台，已暂停刷新（北京时间 {v.clock} 的读数）；切回来就接着取</span>
          : <span className="text-2">北京时间 <b className="num font-medium text-1">{v.clock}</b> · {v.detecting ? "每 3 秒刷新" : `每 ${Math.round(v.poll_ms / 1000)} 秒刷新`}；实际时效以行情时间为准</span>}
        <span className="text-3">行情日期 <span className="num text-2">{v.quote_day ?? "未知"}</span></span>
        <span className="text-3">最后报价 <span className="num text-2">{latest ? `${quoteDay} ${latest.toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}` : "未取得"}</span></span>
        {reviewDay && <JourneyLink className="text-2 underline-offset-2 hover:text-1 hover:underline" to={`/shortline?date=${reviewDay}`}>查看{reviewDay === v.date ? "本" : "上一"}交易日复盘 · {reviewDay}</JourneyLink>}
        {error && <span role="alert" className="text-warn">这次没取到：{error}。先显示上一次的内容，稍后自动重试 {onRetry && <button type="button" onClick={onRetry} className="underline">立即重试</button>}</span>}
        {v.updating && <span role="status" className="text-warn">显示 {v.snapshot_at ? new Date(v.snapshot_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "时间未知"} 的快照，正在更新</span>}
        <span className="ml-auto"><WatchStatusEntry notes={v.notes} source={v.source} /></span>
      </div>
  );
}

export function LiveView({ v, threshold, scope, ladderMin, onThreshold, onScope, onLadderMin, error, paused = false, band, middle, onRetry, hideStatus = false, alerts = true }: {
  v: WatchView; threshold: number; scope: Scope; ladderMin: LadderFilter;
  onThreshold: (n: number) => void; onScope: (s: Scope) => void; onLadderMin: (n: LadderFilter) => void;
  error: string | null;
  /** 页面切到后台:不再取行情,异动也不判断 */
  paused?: boolean;
  /** 顶部指标带（盘中读数），由页面按交易阶段给 */
  band?: ReactNode;
  /** 中间栏（情绪路径、明日验证的盘中读数） */
  middle?: ReactNode;
  onRetry?: () => void;
  /** 状态行已经在上面画过（盘前 / 竞价视图）时不再重复 */
  hideStatus?: boolean;
  /** 异动流另放（看板里行情池、异动各占一格）时不画 */
  alerts?: boolean;
}) {
  const [chosenPool, setPoolState] = useState<Pool | null>(() => {
    const saved = storageGet("Askill-watch-pool");
    return saved === "turnover" ? "bigcap" : saved && (POOLS as readonly string[]).includes(saved) ? saved as Pool : null;
  });
  const pool: Pool = chosenPool ?? (v.personal_unavailable ? "ladder" : "watchlist");
  const [compareOpen, setCompareOpen] = useState(false);
  const [observationOpen, setObservationOpen] = useState(false);
  const [query, setQuery] = useSearchParams();
  const previewOpener = useRef<HTMLElement | null>(null);
  const code = normalizeMarketSymbol(query.get("symbol"));

  const selected = code ? { code, name: [...v.watchlist, ...v.holdings, ...(v.ladder?.rows ?? []), ...(v.bigcap?.top ?? []), ...(v.bigcap?.bottom ?? []), ...(v.turnover?.rows ?? [])].find(r => normalizeMarketSymbol(r.code) === code)?.name ?? "" } : null;
  const setSelected = (value: { code: string; name: string } | null) => setQuery(previous => {
    const next = new URLSearchParams(previous);
    if (value) next.set("symbol", value.code); else next.delete("symbol");
    return next;
  });
  const setPool = (next: Pool) => { setSelected(null); setCompareOpen(false); setPoolState(next); storageSet("Askill-watch-pool", next); };
  const ls = v.ladder ? ladderStats(v.ladder.rows) : null;
  const ladderRows = (v.ladder?.rows ?? []).filter((r) => r.boards >= ladderMin);
  const poolRows = pool === "watchlist" ? v.watchlist : pool === "holdings" ? v.holdings : pool === "bigcap" ? [...(v.bigcap?.top ?? []), ...(v.bigcap?.bottom ?? []), ...(v.turnover?.rows ?? [])] : ladderRows;
  const [coverageNow,setCoverageNow]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>setCoverageNow(Date.now()),10000);return()=>clearInterval(timer);},[]);
  const coverage = quoteCoverage(poolRows, coverageNow);
  const latest = coverage.latest == null ? null : new Date(coverage.latest);
  const quoteDay = latest?.toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const reviewDay = reviewDayOf(v);
  return (
    <StockSelection.Provider value={{ code: selected?.code ?? null, pick: row => { previewOpener.current = document.activeElement as HTMLElement; setCompareOpen(false); setObservationOpen(false); setSelected({ code: row.code, name: row.name }); } }}><div className="today-desk">
      {!hideStatus && <TodayStatusBar v={v} paused={paused} error={error} onRetry={onRetry} latest={latest} quoteDay={quoteDay} reviewDay={reviewDay} />}
      {band}

      <div className={cn("today-grid", middle ? "today-grid-3" : alerts ? "today-grid-2" : "today-grid-1", selected && "today-grid-selected")}>
        <section className="watch-list panel min-w-0" aria-label="行情池">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
            <Tabs variant="segment" size="sm" label="行情池" value={pool} onChange={setPool} options={[
              { key: "ladder", label: "昨日梯队" }, { key: "watchlist", label: "自选" },
              { key: "holdings", label: "持仓" }, { key: "bigcap", label: "大票" },
            ]} />
            {poolRows.length > 0 && <span aria-label="当前池报价覆盖" className="num ml-auto text-micro text-3" title={`一分钟内 ${coverage.fresh} · 较早报价 ${coverage.old} · 缺价 ${coverage.missing} · 时间未知 ${coverage.unknown}`}>当前池 {coverage.total} 只 · 一分钟内 {coverage.fresh} · 较早报价 {coverage.old} · 缺价 {coverage.missing} · 时间未知 {coverage.unknown}</span>}
          </div>
          <div className="px-3 pb-3">
          {v.personal_unavailable && <p role="status" className="my-2 text-caption text-warn">个人台账暂未读到。仍可查看昨日梯队、大票和成交额样本。</p>}

          <div hidden={pool !== "holdings"} className="pt-2"><h3 className="sr-only">持仓</h3>
            {!v.personal_unavailable && <StockTable label="持仓" rows={v.holdings} cols={[NAME, PRICE, PCT, PNL]} empty="还没有 A 股持仓（B 股、港美股不在这里盯）。" />}
          </div>
          <div hidden={pool !== "watchlist"} className="pt-2"><h3 className="sr-only">自选</h3>
            {!v.personal_unavailable && (v.watchlist.length ? <StockTable label="自选" rows={v.watchlist} cols={[NAME, PRICE, PCT, AMOUNT]} empty="自选里还没有 A 股。" />
              : <EmptyWatchlist onPublic={()=>setPool("ladder")} onRefresh={onRetry}/>)}
            {v.personal_unavailable && <button type="button" onClick={() => setPool("ladder")} className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">查看公共样本 · 昨日梯队</button>}
          </div>

          <div hidden={pool !== "ladder"} className="pt-2">
            <h3 className="mb-1 text-caption font-medium text-2">{v.ladder ? `昨日梯队（${v.ladder.sample_date} 涨停 ${v.ladder.rows.length} 只，最高 ${v.ladder.highest} 板）` : "昨日梯队"}</h3>
            {!v.ladder ? <p className="text-body text-3">昨日梯队这次没取到，看数据状态里的说明。</p> : (
              <>
                {ls && (
                  <p className="mb-2 text-caption text-2">
                    {ls.sample === 0 ? ladderLine(ls, v) : (
                      <>取到今天行情 <b className="num font-medium text-1">{ls.sample}/{ls.total}</b> 只 · 上涨 <Num value={ls.up} digits={0} colorBy="up" flash /> · 下跌 <Num value={ls.down} digits={0} colorBy="down" flash /> · 封住 <b className={cn("num font-medium", ls.sealed === null ? "text-2" : "text-up")}>{ls.sealed ?? "—"}</b></>
                    )}
                  </p>
                )}
                <Tabs variant="chip" size="sm" label="梯队按板位筛" value={String(ladderMin)} onChange={k => onLadderMin(Number(k) as LadderFilter)} className="mb-2"
                  options={[{ key: "1", label: "全部" }, { key: "2", label: "2板以上" }, { key: "3", label: "3板以上" }]} />
                <StockTable label="昨日梯队" rows={ladderRows} cols={[BOARDS, NAME, SECTOR, PRICE, PCT, SEAL]} empty="这个板位以上没有票。" />
              </>
            )}
          </div>

          <div hidden={pool !== "bigcap"} className="space-y-3 pt-2">
            <h3 className="text-caption font-medium text-2">{v.bigcap ? `大票涨幅前十（500 亿以上 ${v.bigcap.total} 只）` : "大票涨幅前十"}</h3>
            {!v.bigcap ? <p className="text-body text-3">大票名单这次没取到。</p> : (
              <>
                <StockTable label="大票涨幅前十" rows={v.bigcap.top} cols={[NAME, PRICE, PCT, AMOUNT]} empty="大票行情还没取到。" />
                {v.bigcap.bottom.length > 0 && <div className="border-t border-line pt-2">
                  <div className="mb-1 text-micro text-3">跌幅前五</div>
                  <StockTable label="大票跌幅前五" rows={v.bigcap.bottom} cols={[NAME, PRICE, PCT, AMOUNT]} empty="" />
                </div>}
              </>
            )}
            <div className="border-t border-line pt-2">
              <h3 className="mb-1 text-caption font-medium text-2">{v.turnover ? `昨日成交额前十（${v.turnover.date}）` : "昨日成交额前十"}</h3>
              {!v.turnover ? <p className="text-body text-3">昨日成交额前十这次没取到。</p>
                : <StockTable label="昨日成交额前十" rows={v.turnover.rows} cols={[RANK, NAME, PRICE, PCT, AMOUNT]} empty="没有数据。" />}
            </div>
          </div>
          </div>
        </section>
        {selected && <StockDetail title={selected.name || selected.code} onClose={() => setSelected(null)}>
          <Suspense fallback={<p role="status" className="flex h-80 items-center justify-center text-body text-3">正在打开 {selected.name || selected.code} 的图表…</p>}>
            <LazyKlineCard compact symbol={selected.code} title={selected.name} action={<>
              <button type="button" aria-expanded={compareOpen} onClick={() => setCompareOpen(open => !open)} className="h-7 rounded border border-line-strong px-2 text-caption">双股对比</button>
              <button type="button" aria-expanded={observationOpen} onClick={() => setObservationOpen(open => !open)} className="h-7 rounded border border-line-strong px-2 text-caption">观察记录</button>
              <JourneyLink to={`/observations?symbol=${encodeURIComponent(selected.code)}`} className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">建立观察计划</JourneyLink>
              <JourneyLink to={`/workbench?symbol=${encodeURIComponent(selected.code)}`} className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">个股工作台</JourneyLink>
              <button type="button" onClick={() => setSelected(null)} className="h-7 rounded border border-line-strong px-2 text-caption">收起走势</button>
            </>} />
          </Suspense>
          {compareOpen && selected && <Suspense fallback={<p role="status">正在打开对比…</p>}><LazyStockComparison key={selected.code} initialSymbol={selected.code} /></Suspense>}
          {observationOpen && <Suspense fallback={<p role="status">正在打开观察记录…</p>}><LazyObservationCards symbol={selected.code} /></Suspense>}
        </StockDetail>}
        {middle && <div className="today-middle min-w-0 space-y-2">{middle}</div>}
        {alerts && <aside className="watch-events" aria-label="盘中异动"><AlertFeed v={v} threshold={threshold} scope={scope} onThreshold={onThreshold} onScope={onScope} /></aside>}
      </div>
    </div></StockSelection.Provider>
  );
}

/** 异动的名单标签里表示「在持仓里」的那个(后端 watch.ts sourcesOf) */
const HOLDING_TAG = "持仓";

/**
 * 给 AI 的页面上下文。🔴 持仓不发给 AI(沿用旧版「个人交易记录不接入任何 AI」):
 * 不列持仓和浮动盈亏;只因为在持仓里才进名单的异动整条不给,其余异动去掉「持仓」标签。
 */
export function liveSummary(v: WatchView): string {
  const row = (r: WatchRow) => `${r.name}(${r.code}) ${finite(r.price) === null ? "没取到" : `${r.price} ${signed(r.pct)}${r.today ? "" : "(非今日行情)"}`}`;
  const alerts = v.alerts.flatMap((a) => {
    if (!a.sources.includes(HOLDING_TAG)) return [a];
    const sources = a.sources.filter((s) => s !== HOLDING_TAG);
    return sources.length ? [{ ...a, sources }] : [];
  });
  const out = [`盯盘 · 实时动态,北京时间 ${v.date} ${v.clock},${v.phase_label}${v.detecting ? ",正在判断异动" : ",不判断异动"}。`];
  out.push(`异动规则:${v.rules.window_min} 分钟内涨跌 ≥${v.rules.surge_pct}% 记急拉 / 急跌,碰到 / 离开涨停价记封板 / 开板,同一只同一类 ${v.rules.cooldown_min} 分钟不重复。`);
  out.push(alerts.length ? `今天记下的异动(新的在前,最多列 30 条):${alerts.slice(0, 30).map((a) => `${a.ts} ${a.kind} ${a.name}(${a.code}) ${a.msg}${a.sources.length ? ` [${a.sources.join("、")}]` : ""}`).join(";")}` : "今天还没记下异动。");
  out.push("用户的持仓按产品规则不发给 AI,这里不列;只因为在持仓里才盯的异动也不列。");
  if (v.watchlist.length) out.push(`自选:${v.watchlist.map(row).join(";")}`);
  if (v.ladder) {
    const s = ladderStats(v.ladder.rows);
    out.push(`昨日梯队(${v.ladder.sample_date} 涨停 ${s.total} 只,最高 ${v.ladder.highest} 板):${ladderLine(s, v)}。2 板以上:${v.ladder.rows.filter((r) => r.boards >= 2).map((r) => `${r.label} ${row(r)}${r.sector ? ` · ${r.sector}` : ""}${r.at_limit ? " 封住" : ""}`).join(";") || "无"}`);
  }
  if (v.bigcap) out.push(`大票(500 亿以上 ${v.bigcap.total} 只)涨幅前十:${v.bigcap.top.map(row).join(";") || "没取到"}`);
  if (v.turnover) out.push(`昨日成交额前十(${v.turnover.date}):${v.turnover.rows.map(row).join(";")}`);
  if (v.notes.length) out.push(`缺口:${v.notes.join(";")}`);
  return out.join("\n");
}

/** 盘中实时那一块（行情池 + 异动流）。页面按交易阶段决定外面再包什么 */
export function LiveTab({ poll, band, middle, hideStatus }: { poll: WatchPoll; band?: ReactNode; middle?: ReactNode; hideStatus?: boolean }) {
  const { data, error, live, refresh } = poll;
  const [threshold, setThreshold] = useState(THRESHOLDS[0]!);
  const [scope, setScope] = useState<Scope>("all");
  const [ladderMin, setLadderMin] = useState<LadderFilter>(1);
  useAiPage(data ? {
    key: "watch:live",
    title: `盯盘 · 实时动态 ${data.date}`,
    context: liveSummary(data),
    suggestions: ["昨日涨停的票今天整体强不强", "这些异动集中在哪些题材", "自选里有没有跟着梯队走弱的"],
  } : null);
  if (!data) {
    return !live ? <DataState status="empty" emptyText="页面在后台，先不取行情；切回来就开始取。" />
      : error ? <DataState error={`实时动态这次没取到：${error}。稍后自动重试。`} errorTitle="实时动态没取到" onRetry={refresh} />
      : <DataState loading skeleton="table" rows={8} source="行情池与报价" />;
  }
  return <LiveView v={data} threshold={threshold} scope={scope} ladderMin={ladderMin} onThreshold={setThreshold} onScope={setScope} onLadderMin={setLadderMin} error={error} paused={!live} band={band} middle={middle} onRetry={refresh} hideStatus={hideStatus} />;
}

/** 看板里的行情池一格：和盯盘页同一个组件，只是异动流另占一格、状态行放在别处 */
export function PoolTile({ poll }: { poll: WatchPoll }) {
  const { data, error, live, refresh } = poll;
  const [ladderMin, setLadderMin] = useState<LadderFilter>(1);
  if (!data) return <TileWaiting poll={poll} />;
  return <LiveView v={data} threshold={THRESHOLDS[0]!} scope="all" ladderMin={ladderMin} onThreshold={() => {}} onScope={() => {}} onLadderMin={setLadderMin}
    error={error} paused={!live} onRetry={refresh} hideStatus alerts={false} />;
}

/** 看板里的异动流一格（阈值、范围自己记） */
export function AlertTile({ poll }: { poll: WatchPoll }) {
  const [threshold, setThreshold] = useState(THRESHOLDS[0]!);
  const [scope, setScope] = useState<Scope>("all");
  if (!poll.data) return <TileWaiting poll={poll} />;
  return <AlertFeed v={poll.data} threshold={threshold} scope={scope} onThreshold={setThreshold} onScope={setScope} />;
}

function TileWaiting({ poll }: { poll: WatchPoll }) {
  return !poll.live ? <DataState status="empty" emptyText="页面在后台,先不取行情;切回来就开始取。" />
    : poll.error ? <DataState error={`实时动态这次没取到：${poll.error}。稍后自动重试。`} errorTitle="实时动态没取到" onRetry={poll.refresh} />
    : <DataState loading skeleton="table" rows={6} source="行情池与报价" />;
}
