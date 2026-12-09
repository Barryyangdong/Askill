import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ListPlus, Plus, RefreshCw, Star, Wallet } from "lucide-react";
import { backend } from "@/lib/backend";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { hydrateWatch, loadWatch, watchNameOf } from "@/lib/watchlist";
import { beijingDay } from "@/lib/homeTasks";
import type { CalendarEvent } from "@/lib/calendar";
import { useLiveQuotes } from "@/hooks/useLiveQuotes";
import { useTableSort } from "@/hooks/useTableSort";
import { sortRows, type SortDir, type SortValue } from "@/lib/tableSort";
import { SortTh } from "@/components/ui/SortTh";
import { signClass } from "@/components/ui/numFormat";
import { openStock, useStockDrawer } from "@/lib/stockDrawer";
import { useRowNav } from "../../../core/lib/useRowNav";
import { useAiPage } from "../../../core/ai/pageContext";
import { storageGet, storageSet } from "@/lib/storage";
import {
  SCOPES, buildOverview, inScope, overviewAiContext, plansFromLedger,
  type OverviewHolding, type OverviewPlan, type OverviewRow, type OverviewScope,
} from "@/lib/myStocks";
import { cn } from "@/lib/utils";
import "./myStocks.css";

const SCOPE_KEY = "vr-my-stocks-scope";
const pct = (v: number | null) => (v == null ? "" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);
const md = (d: string) => d.slice(5);

const COLS: { key: string; label: string; firstDir?: SortDir; right?: boolean; title?: string; value: (r: OverviewRow) => SortValue }[] = [
  { key: "name", label: "股票", firstDir: "asc", value: (r) => r.name },
  { key: "price", label: "现价", right: true, title: "按涨跌幅排序", value: (r) => r.changePct },
  { key: "hold", label: "持有盈亏", right: true, value: (r) => r.holdPct },
  { key: "plan", label: "观察条件", firstDir: "asc", title: "按最近的复核日排序", value: (r) => r.nextDue ?? (r.plans ? "9999" : null) },
  { key: "event", label: "近期事件", firstDir: "asc", title: "按事件日期排序", value: (r) => r.nextEvent?.date ?? null },
];
const KEYS = COLS.map((c) => c.key);

/** 四个来源各自的取数状态：没取到的写原因，不当成「没有」 */
export interface SourceState { holdings: string | null; plans: string | null; events: string | null; eventsLoading: boolean; quotes: string | null }

/** 起步页：什么都还没有时给三步和一个主操作 */
export function OverviewStart({ onAddWatch, onAddHolding, onAddPlan }: { onAddWatch: () => void; onAddHolding: () => void; onAddPlan: () => void }) {
  return <section className="ms-start" aria-label="开始使用我的股票">
    <h2>把要盯的股票放到一张表里</h2>
    <p>自选、持仓、观察条件和近期公司事件会合成这一张表，每只股票一行。数据只存在这台电脑上。</p>
    <div className="ms-steps">
      <div className="ms-step"><span>1</span><b>加几只自选</b><p>代码、名称、拼音首字母都行，一次粘一串。</p>
        <button type="button" className="ms-btn" data-primary="" onClick={onAddWatch}><Plus />加自选</button></div>
      <div className="ms-step"><span>2</span><b>记下已有的持仓</b><p>记一笔「期初持仓」，或从截图、表格导入。持仓不发给 AI。</p>
        <button type="button" className="ms-btn" onClick={onAddHolding}><Wallet />记持仓</button></div>
      <div className="ms-step"><span>3</span><b>写一条观察条件</b><p>写下要等什么条件、哪天回来复核，到期会提醒。</p>
        <button type="button" className="ms-btn" onClick={onAddPlan}><ListPlus />写观察条件</button></div>
    </div>
  </section>;
}

/** 总览表本体（展示件）：数据从 props 进来，排序、范围、J/K 自己管 */
export function OverviewTable({ rows, sources, scope, onScope, onPlan }: {
  rows: OverviewRow[]; sources: SourceState; scope: OverviewScope; onScope: (s: OverviewScope) => void;
  /** 点「观察条件」格：去看这只的计划 */
  onPlan: (code: string) => void;
}) {
  const { sort, onSort } = useTableSort("vr-sort-my-stocks", KEYS);
  const shown = useMemo(() => sortRows(rows.filter((r) => inScope(r, scope)), sort, (r, k) => COLS.find((c) => c.key === k)?.value(r)), [rows, scope, sort]);
  const nav = useRowNav({
    count: shown.length,
    onOpen: (i) => { const r = shown[i]; if (r) openStock(r.code, { name: r.name }); },
    onActiveChange: (i) => { const r = shown[i]; if (r) useStockDrawer.getState().follow(r.code, { name: r.name }); },
  });
  const counts = Object.fromEntries(SCOPES.map((s) => [s.key, rows.filter((r) => inScope(r, s.key)).length])) as Record<OverviewScope, number>;
  const notes = [
    sources.holdings && `持仓没取到（${sources.holdings}），「持有」一列暂缺。`,
    sources.plans && `观察条件没取到（${sources.plans}）。`,
    sources.events && `近期事件没取到（${sources.events}），不代表没有事件。`,
    sources.quotes && `行情没取到（${sources.quotes}）。`,
  ].filter(Boolean) as string[];

  return <div>
    <div className="ms-chips" role="group" aria-label="范围">
      {SCOPES.map((s) => <button key={s.key} type="button" className="ms-chip" aria-pressed={scope === s.key} onClick={() => onScope(s.key)}>
        {s.label}<b>{counts[s.key]}</b></button>)}
    </div>
    {shown.length === 0
      ? <p className="py-8 text-center text-body text-3">这个范围里没有股票。</p>
      : <div className="mt-2 overflow-x-auto">
        <table className="ms-table">
          <thead><tr>{COLS.map((c) => <SortTh key={c.key} label={c.label} k={c.key} firstDir={c.firstDir} right={c.right} sort={sort} onSort={onSort} title={c.title} />)}</tr></thead>
          <tbody {...nav.containerProps}>
            {shown.map((r, i) => <tr key={r.code} {...nav.rowProps(i)} data-stock-code={r.code} title="点开个股抽屉；J / K 上下移动，Enter 打开"
              onClick={() => openStock(r.code, { name: r.name })}>
              <td>
                <span className="font-medium text-1">{r.name}</span><span className="ms-code">{r.code}</span>
                {r.inWatch && <span className="ms-tag">自选</span>}
                {r.held && <span className="ms-tag">持有</span>}
              </td>
              <td className="ms-num">
                {r.price !== null
                  ? <><span className={signClass(r.changePct)}>{r.price}</span> <span className={cn("ml-1.5", signClass(r.changePct))}>{r.changePct == null ? "涨跌没取到" : pct(r.changePct)}</span></>
                  : <span className="ms-muted">{r.quoteNote ?? "取数中…"}</span>}
              </td>
              <td className="ms-num">
                {!r.held ? <span className="ms-muted">{sources.holdings ? "没取到" : ""}</span>
                  : r.holdPct !== null ? <span className={signClass(r.holdPct)}>{pct(r.holdPct)}</span>
                    : <span className="ms-muted" title={r.holdNote ?? undefined}>{r.price === null && !r.quoteNote ? "取数中…" : "算不出"}</span>}
              </td>
              <td>
                {r.plans > 0
                  ? <button type="button" className="text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current"
                    onClick={(e) => { e.stopPropagation(); onPlan(r.code); }}>{r.plans} 条{r.nextDue ? ` · ${md(r.nextDue)} 复核` : ""}</button>
                  : <span className="ms-muted">{sources.plans ? "没取到" : ""}</span>}
              </td>
              <td>
                {r.nextEvent
                  ? <span className="text-caption text-2"><span className="num text-1">{md(r.nextEvent.date)}</span> {r.nextEvent.label}</span>
                  : <span className="ms-muted">{sources.eventsLoading ? "取数中…" : sources.events ? "没取到" : ""}</span>}
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>}
    {notes.length > 0 && <div className="ms-status" role="status">{notes.map((n) => <p key={n}>{n}</p>)}</div>}
    <p className="ms-note">持有盈亏按移动加权平均成本、拿到的现价算，和持仓页口径一致；近期事件只看 30 天内的公司事件。点一行打开个股抽屉，J / K 上下移动。</p>
  </div>;
}

const isScope = (v: string | null): v is OverviewScope => SCOPES.some((s) => s.key === v);

/** 总览（容器）：取自选、持仓、观察条件、事件和行情，交给展示件 */
export function MyStocksBoard({ tabs, onAddWatch, onAddHolding }: { tabs?: ReactNode; onAddWatch: () => void; onAddHolding: () => void }) {
  const navigate = useNavigate();
  const [watch, setWatch] = useState<string[]>(loadWatch);
  const [holdings, setHoldings] = useState<OverviewHolding[] | null>(null);
  const [plans, setPlans] = useState<OverviewPlan[] | null>(null);
  const [events, setEvents] = useState<CalendarEvent[] | null>(null);
  const [errs, setErrs] = useState<{ holdings: string | null; plans: string | null; events: string | null }>({ holdings: null, plans: null, events: null });
  const [loaded, setLoaded] = useState({ ledger: false, holdings: false });
  const [epoch, setEpoch] = useState(0);
  const [scope, setScopeState] = useState<OverviewScope>(() => { const v = storageGet(SCOPE_KEY); return isScope(v) ? v : "all"; });
  const setScope = (s: OverviewScope) => { setScopeState(s); storageSet(SCOPE_KEY, s); };
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

  useEffect(() => {
    let off = false;
    const ledger = backend.ledger();
    void hydrateWatch(ledger).then(() => { if (!off) setWatch(loadWatch()); }, () => {});
    ledger.then(
      (l) => { if (!off) { setPlans(plansFromLedger(l.records.criterion ?? [])); setErrs((x) => ({ ...x, plans: null })); } },
      (e) => { if (!off) setErrs((x) => ({ ...x, plans: msg(e) })); },
    ).finally(() => { if (!off) setLoaded((x) => ({ ...x, ledger: true })); });
    backend.holdings("average").then(
      (v) => { if (!off) { setHoldings(v.holdings.flatMap((h) => { const s = normalizeMarketSymbol(h.symbol); return s ? [{ symbol: s, name: h.name, shares: h.shares, cost_total: h.cost_total }] : []; })); setErrs((x) => ({ ...x, holdings: null })); } },
      (e) => { if (!off) setErrs((x) => ({ ...x, holdings: msg(e) })); },
    ).finally(() => { if (!off) setLoaded((x) => ({ ...x, holdings: true })); });
    // 事件要逐只查，慢；表先出来，事件到了再补上
    backend.calendar({ days: 30 }).then(
      (r) => { if (!off) { setEvents(r.events); setErrs((x) => ({ ...x, events: null })); } },
      (e) => { if (!off) setErrs((x) => ({ ...x, events: msg(e) })); },
    );
    return () => { off = true; };
  }, [epoch]);

  const codes = useMemo(() => {
    const all = new Set<string>(watch);
    for (const h of holdings ?? []) if (h.shares > 0) all.add(h.symbol);
    for (const p of plans ?? []) if (!p.status || p.status === "pending") all.add(p.symbol);
    return [...all];
  }, [watch, holdings, plans]);
  const quotes = useLiveQuotes(codes, false);
  const rows = useMemo(() => buildOverview({
    watch, holdings, plans, events, quotes: quotes.quotes, quotesSettled: quotes.settled !== null, today: beijingDay(),
    nameOf: (c) => watchNameOf(c) ?? "",
  }), [watch, holdings, plans, events, quotes.quotes, quotes.settled]);

  useAiPage({
    key: "my-stocks",
    title: "我的股票",
    context: overviewAiContext(rows),
    suggestions: ["自选里哪几只近期有公司事件", "我的观察条件里哪些快到复核日了", "这几只各自要盯的风险点"],
  });

  const ready = loaded.ledger && loaded.holdings;
  const sources: SourceState = { ...errs, eventsLoading: events === null && !errs.events, quotes: quotes.error };
  const refresh = () => { setEpoch((n) => n + 1); quotes.refresh(); };

  return <div>
    {tabs}
    <div className="ms-bar">
      <span className="text-caption text-3">{ready ? `共 ${rows.length} 只` : "正在读取…"}</span>
      <span className="ms-bar-actions">
        <button type="button" className="ms-btn" onClick={onAddWatch}><Star />加自选</button>
        <button type="button" className="ms-btn" onClick={onAddHolding}><Wallet />记一笔 / 导入</button>
        <button type="button" className="ms-btn" onClick={refresh} disabled={quotes.loading} aria-label="重新取数"><RefreshCw className={cn(quotes.loading && "animate-spin")} /></button>
      </span>
    </div>
    {ready && rows.length === 0 && !errs.holdings && !errs.plans
      ? <OverviewStart onAddWatch={onAddWatch} onAddHolding={onAddHolding} onAddPlan={() => navigate("/observations")} />
      : <OverviewTable rows={rows} sources={sources} scope={scope} onScope={setScope} onPlan={(c) => navigate(`/observations?symbol=${encodeURIComponent(c)}`)} />}
  </div>;
}
