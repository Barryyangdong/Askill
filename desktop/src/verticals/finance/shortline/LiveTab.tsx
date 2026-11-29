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
import { PageTabs } from "@/components/ui/PageTabs";
import { createContext, useContext, lazy, Suspense, useState, useEffect, useRef, type ReactNode } from "react";
import { BarChart3, Building2, Layers, Radio, Wallet, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAiPage } from "../../../core/ai/pageContext";
import { Section } from "./FactsPanels";
import { finite, pctColor, signed, yi } from "./format";
import { GapsAndSource } from "./ViewBits";
import { useWatchPoll } from "./useWatchPoll";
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

const KIND_STYLE: Record<AlertKind, string> = {
  急拉: "border-danger/50 bg-danger/10 text-danger",
  急跌: "border-success/50 bg-success/10 text-success",
  封板: "border-danger bg-danger/80 text-white",
  开板: "border-warning/60 bg-warning/10 text-warning",
};

function Price({ r }: { r: WatchRow }) {
  if (finite(r.price) === null) return <span className="text-muted-foreground">没取到</span>;
  return (
    <span className="num tabular-nums">
      {r.price}
      {!r.today && <span className="ml-1 text-micro text-muted-foreground" title={r.quote_time ? `行情时间 ${r.quote_time}` : undefined}>非今日</span>}
    </span>
  );
}

function Name({ r }: { r: WatchRow }) {
  const selection = useContext(StockSelection);
  if (selection) return <span className="whitespace-nowrap"><button type="button" aria-label={`查看 ${r.name || r.code} 走势`} aria-pressed={selection.code === normalizeMarketSymbol(r.code)} onClick={() => selection.pick(r)} className="inline-flex min-h-11 min-w-11 items-center font-medium text-primary hover:underline md:min-h-0 md:min-w-0">{r.name || r.code}</button> <span className="font-mono text-micro text-muted-foreground">{r.code}</span></span>;
  // 骨架接线：股票名统一用 StockLink（点开个股抽屉，⌘ 点击开完整页）
  const boards = "boards" in r && typeof r.boards === "number" ? r.boards : undefined;
  return <StockLink code={r.code} name={r.name} showCode meta={{ boards }} />;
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
  if (!rows.length) return <div className="py-6 text-sm text-muted-foreground"><p>{empty}</p>
    {(label === "自选" || label === "持仓") && <JourneyLink className="mt-3 inline-block rounded border border-border px-3 py-1.5 text-1 hover:bg-muted" to={`/my-stocks?tab=${label === "自选" ? "watch" : "hold"}`}>{label === "自选" ? "添加自选" : "管理持仓"}</JourneyLink>}
  </div>;
  return (
    <div className="overflow-x-auto">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <input aria-label={`筛选${label}`} placeholder="名称 / 代码" value={search} onChange={e => setSearch(e.target.value)} className="w-36 rounded border border-border bg-background px-2 py-1 text-xs" />
        <select aria-label={`${label}排序`} value={sort} onChange={e => setSort(e.target.value)} className="rounded border border-border bg-background px-2 py-1 text-xs"><option value="original">默认顺序</option><option value="desc">涨幅优先</option><option value="asc">跌幅优先</option><option value="amount">成交额优先</option></select>
        <span className="text-xs text-muted-foreground">{shown.length} / {rows.length} 只</span>
      </div>
      <table aria-label={label} className="data-table w-full text-left text-xs">
        <thead className="text-micro text-muted-foreground">
          <tr>{cols.map((c) => <th key={c.key} className={cn("whitespace-nowrap px-2 py-1 font-medium", c.className)}>{c.head}</th>)}<th className="px-2 py-1 text-right font-medium">报价时间</th></tr>
        </thead>
        <tbody {...nav.containerProps}>
          {shown.map((r, i) => (
            <tr key={r.code} className="border-t border-border/40" {...nav.rowProps(i)}>
              {cols.map((c) => <td key={c.key} className={cn("whitespace-nowrap px-2 py-1", c.className)}>{(c.cell as (x: R) => ReactNode)(r)}</td>)}
              <td className="whitespace-nowrap px-2 py-1 text-right font-mono text-muted-foreground" title={r.quote_time ?? "来源未提供时间"}>{quoteEpoch(r.quote_time) === null ? "未知" : new Date(quoteEpoch(r.quote_time)!).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}{!r.today && " · 非今日"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!shown.length && <p className="py-4 text-xs text-muted-foreground">没有匹配的股票</p>}
    </div>
  );
}

const NAME: Col = { key: "name", head: "名称", cell: (r: WatchRow) => <Name r={r} /> };
const PRICE: Col = { key: "price", head: "现价", cell: (r: WatchRow) => <Price r={r} />, className: "text-right" };
const PCT: Col = { key: "pct", head: "今日", cell: (r: WatchRow) => <span className={cn("num font-semibold tabular-nums", pctColor(r.pct))}>{signed(r.pct)}</span>, className: "text-right" };
const AMOUNT: Col = { key: "amount", head: "成交额", cell: (r: WatchRow) => <span className="num text-muted-foreground">{yi(r.amount_yuan)}</span>, className: "text-right" };
const PNL: Col = { key: "pnl", head: "浮动盈亏", cell: (r: WatchRow & { pnl_pct: number | null }) => <span className={cn("num tabular-nums", pctColor(r.pnl_pct))}>{signed(r.pnl_pct)}</span>, className: "text-right" };
const BOARDS: Col = { key: "boards", head: "昨日", cell: (r: LadderWatchRow) => <span className="num font-bold text-1">{r.label}</span> };
const SECTOR: Col = { key: "sector", head: "行业", cell: (r: LadderWatchRow) => <span className="text-muted-foreground">{r.sector || "—"}</span> };
const SEAL: Col = { key: "seal", head: "", cell: (r: LadderWatchRow) => (r.at_limit ? <span className="rounded bg-danger/15 px-1.5 py-0.5 text-micro font-bold text-danger">封住</span> : null) };
const RANK: Col = { key: "rank", head: "#", cell: (r: WatchRow & { rank: number }) => <span className="num text-muted-foreground">{r.rank || "—"}</span> };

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
  return <div className="space-y-3 py-2 text-sm">
    <p>自选里还没有 A 股。</p>
    <div className="flex flex-wrap items-center gap-2">
      <SymbolSearch ariaLabel="搜索添加自选股" value={input} onChange={setInput} markets={["CN"]} placeholder="名称 / 代码 / 拼音" onEnter={()=>void save()} disabled={busy}/>
      <button type="button" disabled={busy} className="rounded border border-border px-3 py-2 text-xs text-1" onClick={()=>void save()}>{busy?"正在添加…":"添加自选"}</button>
      <button type="button" onClick={onPublic} className="rounded border border-border px-3 py-2 text-xs">查看公共样本 · 昨日梯队</button>
    </div>
    {message && <p role="status" className="text-xs">{message}</p>}
  </div>;
}

function AlertFeed({ v, threshold, scope, onThreshold, onScope }: { v: WatchView; threshold: number; scope: Scope; onThreshold: (n: number) => void; onScope: (s: Scope) => void }) {
  const shown = filterAlerts(v.alerts, threshold, scope);
  return (
    <Section icon={Zap} title="盘中异动"
      hint={`急拉 / 急跌(${v.rules.window_min} 分钟内 ±${v.rules.surge_pct}%)· 封板 / 开板 · 同一只同一类 ${v.rules.cooldown_min} 分钟内不重复。客观行情事件,不是推荐也不是预测。`}>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <div role="group" aria-label="急拉急跌的幅度" className="inline-flex items-center gap-1 rounded-lg border border-border/60 p-0.5">
          {THRESHOLDS.map((t) => (
            <button key={t} type="button" aria-pressed={threshold === t} onClick={() => onThreshold(t)}
              className={cn("rounded-md px-2 py-0.5 tabular-nums", threshold === t ? "bg-selected font-medium text-1" : "text-muted-foreground hover:text-foreground")}>
              ≥{t}%
            </button>
          ))}
        </div>
        <div role="group" aria-label="异动显示范围" className="inline-flex items-center gap-1 rounded-lg border border-border/60 p-0.5">
          {([["all", "全部"], ["mine", "持仓与自选"]] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={scope === k} onClick={() => onScope(k)}
              className={cn("rounded-md px-2 py-0.5", scope === k ? "bg-selected font-medium text-1" : "text-muted-foreground hover:text-foreground")}>
              {label}
            </button>
          ))}
        </div>
        <span className="text-micro text-muted-foreground">封板 / 开板不受幅度筛选限制</span>
      </div>
      {shown.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          {v.alerts.length ? `按当前筛选没有异动(今天共记下 ${v.alerts.length} 条)。`
            : v.detecting ? "还没有异动。急拉、急跌、封板、开板会实时出现在这里。"
            : `${v.phase_label},不判断异动${v.trading_day === false ? "" : ";连续竞价时段(9:30–11:30、13:00–14:57)页面开着就会盯"}。`}
        </p>
      ) : (
        <ul aria-label="异动列表" className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {shown.map((a, i) => (
            <li key={`${a.ts}-${a.code}-${a.kind}-${i}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span className="font-mono text-muted-foreground">{a.ts}</span>
              <span className={cn("rounded border px-1.5 py-0.5 text-micro font-medium", KIND_STYLE[a.kind])}>{a.kind}</span>
              <span className="font-medium">{a.name}</span>
              <span className="font-mono text-micro text-muted-foreground">{a.code}</span>
              <span className="text-muted-foreground">{a.msg}</span>
              {a.sources.map((s) => <span key={s} className="rounded border border-line-strong bg-selected px-1.5 py-0.5 text-micro text-1">{s}</span>)}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function LiveView({ v, threshold, scope, ladderMin, onThreshold, onScope, onLadderMin, error, paused = false, tabs, onRetry }: {
  v: WatchView; threshold: number; scope: Scope; ladderMin: LadderFilter;
  onThreshold: (n: number) => void; onScope: (s: Scope) => void; onLadderMin: (n: LadderFilter) => void;
  error: string | null;
  /** 页面切到后台:不再取行情,异动也不判断 */
  paused?: boolean;
  tabs?: ReactNode;
  onRetry?: () => void;
}) {
  const [chosenPool, setPoolState] = useState(() => {
    const saved = storageGet("Askill-watch-pool");
    return saved && ["ladder", "watchlist", "holdings", "bigcap", "turnover"].includes(saved) ? saved : null;
  });
  const pool = chosenPool ?? (v.personal_unavailable ? "ladder" : "watchlist");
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
  const setPool = (next: string) => { setSelected(null); setCompareOpen(false); setPoolState(next); storageSet("Askill-watch-pool", next); };
  const detecting = v.detecting && !paused;
  const ls = v.ladder ? ladderStats(v.ladder.rows) : null;
  const ladderRows = (v.ladder?.rows ?? []).filter((r) => r.boards >= ladderMin);
  const poolRows = pool === "watchlist" ? v.watchlist : pool === "holdings" ? v.holdings : pool === "bigcap" ? [...(v.bigcap?.top ?? []), ...(v.bigcap?.bottom ?? [])] : pool === "turnover" ? v.turnover?.rows ?? [] : ladderRows;
  const [coverageNow,setCoverageNow]=useState(Date.now);
  useEffect(()=>{const timer=setInterval(()=>setCoverageNow(Date.now()),10000);return()=>clearInterval(timer);},[]);
  const coverage = quoteCoverage(poolRows, coverageNow);
  const latest = coverage.latest == null ? null : new Date(coverage.latest);
  const quoteDay = latest?.toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
  const reviewDay = v.trading_day === true && v.phase === "closed" ? v.date
    : v.trading_day === false || v.phase === "weekend" ? v.quote_day : null;
  return (
    <StockSelection.Provider value={{ code: selected?.code ?? null, pick: row => { previewOpener.current = document.activeElement as HTMLElement; setCompareOpen(false); setObservationOpen(false); setSelected({ code: row.code, name: row.name }); } }}><div className="space-y-4">
      <div aria-label="交易阶段与报价时间" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded border border-border bg-card p-3 text-xs">
        <span className={cn("inline-flex items-center gap-1.5 rounded border px-2.5 py-0.5",
          detecting ? "border-danger/50 bg-danger/10 text-danger" : "border-border/60 text-muted-foreground")}>
          <Radio className={cn("h-3.5 w-3.5", detecting && "animate-pulse")} />
          {detecting ? `盯盘中 · ${v.phase_label}` : v.phase_label}
        </span>
        {paused
          ? <span role="status" className="text-warning">页面在后台,已暂停刷新(北京时间 {v.clock} 的读数);切回来就接着取</span>
          : <span className="text-muted-foreground">北京时间 <b className="num text-foreground">{v.clock}</b> · {v.detecting ? "每 3 秒刷新" : `每 ${Math.round(v.poll_ms / 1000)} 秒刷新`};实际时效以行情时间为准</span>}
        <span>行情日期 <b>{v.quote_day ?? "未知"}</b></span>
        <span>当前池最后有效报价 <b>{latest ? `${quoteDay} ${latest.toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}` : "未取得"}</b></span>
        {reviewDay && <JourneyLink className="font-medium text-primary hover:underline" to={`/shortline?date=${reviewDay}`}>查看{reviewDay === v.date ? "本" : "上一"}交易日复盘 · {reviewDay}</JourneyLink>}
        {error && <span role="alert" className="text-warning">这次没取到:{error}。先显示上一次的内容,稍后自动重试 {onRetry && <button type="button" onClick={onRetry} className="underline">立即重试</button>}</span>}
        {v.updating && <span role="status" className="text-warning">显示 {v.snapshot_at ? new Date(v.snapshot_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "时间未知"} 的快照，正在更新</span>}
      </div>

      {tabs}
      <div className={cn("watch-workspace", selected && "watch-workspace-selected")}>
        <div className="watch-list min-w-0">
          <PageTabs label="行情池" value={pool} onChange={setPool} options={[
            { key: "ladder", label: "昨日梯队" }, { key: "watchlist", label: "自选" },
            { key: "holdings", label: "持仓" }, { key: "bigcap", label: "大票" },
            { key: "turnover", label: "成交额" },
          ]} />
          {v.personal_unavailable && <p role="status" className="my-2 text-xs text-warning">个人台账暂未读到。仍可查看昨日梯队、大票和成交额样本。</p>}
          {poolRows.length > 0 && <p aria-label="当前池报价覆盖" className="my-2 text-xs text-muted-foreground">当前池 {coverage.total} 只 · 一分钟内 {coverage.fresh} · 较早报价 {coverage.old} · 缺价 {coverage.missing} · 时间未知 {coverage.unknown}</p>}



      <div className="space-y-4" hidden={pool !== "holdings" && pool !== "watchlist"}>
        <div hidden={pool !== "holdings"}><Section icon={Wallet} title="持仓" hint="只列现价、今日涨跌和浮动盈亏 %;股数和成本在「自选与持仓」页。">
          {!v.personal_unavailable && <StockTable label="持仓" rows={v.holdings} cols={[NAME, PRICE, PCT, PNL]} empty="还没有 A 股持仓(B 股、港美股不在这里盯)。" />}
        </Section></div>
        <div hidden={pool !== "watchlist"}><Section icon={Wallet} title="自选">
          {!v.personal_unavailable && (v.watchlist.length ? <StockTable label="自选" rows={v.watchlist} cols={[NAME, PRICE, PCT, AMOUNT]} empty="自选里还没有 A 股。" />
            : <EmptyWatchlist onPublic={()=>setPool("ladder")} onRefresh={onRetry}/>)}
          {v.personal_unavailable && <button type="button" onClick={() => setPool("ladder")} className="text-xs text-primary">查看公共样本 · 昨日梯队</button>}
        </Section></div>
      </div>

      <div hidden={pool !== "ladder"}><Section icon={Layers} title={v.ladder ? `昨日梯队(${v.ladder.sample_date} 涨停 ${v.ladder.rows.length} 只,最高 ${v.ladder.highest} 板)` : "昨日梯队"}
        hint="上一个交易日收盘仍封在涨停的票,今天走得怎么样。「封住」= 现价在涨停价(只在连续竞价和收盘后说)。">
        {!v.ladder ? <p className="text-sm text-muted-foreground">昨日梯队这次没取到,看下面的说明。</p> : (
          <>
            {ls && (
              <p className="mb-2 text-xs text-muted-foreground">
                {ls.sample === 0 ? ladderLine(ls, v) : (
                  <>取到今天行情 <b className="text-foreground">{ls.sample}/{ls.total}</b> 只 · 上涨 <b className="text-danger">{ls.up}</b> · 下跌 <b className="text-success">{ls.down}</b> · 封住 <b className={ls.sealed === null ? "" : "text-danger"}>{ls.sealed ?? "—"}</b></>
                )}
              </p>
            )}
            <div role="group" aria-label="梯队按板位筛" className="mb-2 inline-flex items-center gap-1 rounded-lg border border-border/60 p-0.5 text-xs">
              {([[1, "全部"], [2, "2板以上"], [3, "3板以上"]] as const).map(([n, label]) => (
                <button key={n} type="button" aria-pressed={ladderMin === n} onClick={() => onLadderMin(n)}
                  className={cn("rounded-md px-2 py-0.5", ladderMin === n ? "bg-selected font-medium text-1" : "text-muted-foreground hover:text-foreground")}>
                  {label}
                </button>
              ))}
            </div>
            <StockTable label="昨日梯队" rows={ladderRows} cols={[BOARDS, NAME, SECTOR, PRICE, PCT, SEAL]} empty="这个板位以上没有票。" />
          </>
        )}
      </Section></div>

      <div className="space-y-4" hidden={pool !== "bigcap" && pool !== "turnover"}>
        <div hidden={pool !== "bigcap"}><Section icon={Building2} title={v.bigcap ? `大票涨幅前十(500 亿以上 ${v.bigcap.total} 只)` : "大票涨幅前十"} hint="市值 500 亿以上的票每 30 秒取一次;下面附跌幅前五。">
          {!v.bigcap ? <p className="text-sm text-muted-foreground">大票名单这次没取到。</p> : (
            <>
              <StockTable label="大票涨幅前十" rows={v.bigcap.top} cols={[NAME, PRICE, PCT, AMOUNT]} empty="大票行情还没取到。" />
              {v.bigcap.bottom.length > 0 && (
                <div className="mt-3 border-t border-dashed border-border pt-2">
                  <div className="mb-1 text-micro font-semibold text-muted-foreground">跌幅前五</div>
                  <StockTable label="大票跌幅前五" rows={v.bigcap.bottom} cols={[NAME, PRICE, PCT, AMOUNT]} empty="" />
                </div>
              )}
            </>
          )}
        </Section></div>
        <div hidden={pool !== "turnover"}><Section icon={BarChart3} title={v.turnover ? `昨日成交额前十(${v.turnover.date})` : "昨日成交额前十"} hint="上一个交易日成交额最大的十只,看今天的表现;成交额是今天的。">
          {!v.turnover ? <p className="text-sm text-muted-foreground">昨日成交额前十这次没取到。</p>
            : <StockTable label="昨日成交额前十" rows={v.turnover.rows} cols={[RANK, NAME, PRICE, PCT, AMOUNT]} empty="没有数据。" />}
        </Section></div>
      </div>

        </div>
          {selected && <StockDetail title={selected.name || selected.code} onClose={() => setSelected(null)}>
            <Suspense fallback={<p role="status" className="flex h-80 items-center justify-center text-sm text-muted-foreground">正在打开 {selected.name || selected.code} 的图表…</p>}>
              <LazyKlineCard compact symbol={selected.code} title={selected.name} action={<>
                <button type="button" aria-expanded={compareOpen} onClick={() => setCompareOpen(open => !open)} className="rounded border border-border px-2 py-1 text-xs">双股对比</button>
                <button type="button" aria-expanded={observationOpen} onClick={() => setObservationOpen(open => !open)} className="rounded border border-border px-2 py-1 text-xs">观察记录</button>
                <JourneyLink to={`/observations?symbol=${encodeURIComponent(selected.code)}`} className="text-xs text-primary hover:underline">建立观察计划 →</JourneyLink>
                <JourneyLink to={`/workbench?symbol=${encodeURIComponent(selected.code)}`} className="text-xs text-primary hover:underline">打开个股工作台 →</JourneyLink>
                <button type="button" onClick={() => setSelected(null)} className="rounded border border-border px-2 py-1 text-xs">收起走势</button>
              </>} />
            </Suspense>
      {compareOpen && selected && <Suspense fallback={<p role="status">正在打开对比…</p>}><LazyStockComparison key={selected.code} initialSymbol={selected.code} /></Suspense>}
            {observationOpen && <Suspense fallback={<p role="status">正在打开观察记录…</p>}><LazyObservationCards symbol={selected.code} /></Suspense>}
          </StockDetail>}
        <aside className="watch-events" aria-label="盘中异动"><AlertFeed v={v} threshold={threshold} scope={scope} onThreshold={onThreshold} onScope={onScope} /></aside>
      </div>


      <GapsAndSource gaps={v.notes} source={v.source} />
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

export function LiveTab({tabs}: {tabs?: ReactNode} = {}) {
  const { data, error, live, refresh } = useWatchPoll();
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
    return <>{tabs}<div className="glass p-6 text-sm text-muted-foreground">
      {!live ? <p role="status">页面在后台,先不取行情;切回来就开始取。</p>
        : error ? <><p role="alert">实时动态这次没取到：{error}。稍后自动重试。</p><button type="button" className="mt-2 rounded border border-border px-3 py-2 text-1" onClick={refresh}>立即重试</button></>
        : <p role="status">正在读取行情池与报价…</p>}
    </div></>;
  }
  return <LiveView v={data} threshold={threshold} scope={scope} ladderMin={ladderMin} onThreshold={setThreshold} onScope={setScope} onLadderMin={setLadderMin} error={error} paused={!live} tabs={tabs} onRetry={refresh} />;
}
