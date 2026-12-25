import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { TradingEmpty } from "./TradingEmpty";
import { ListPlus, Plus, RefreshCw, Star, Wallet } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { InfoButton } from "@/components/ui/InfoButton";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatusChip } from "@/components/ui/StatusChip";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { calendarQuery, holdingsQuery, ledgerQuery } from "@/lib/query/personal";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { hydrateWatch, loadWatch, watchNameOf } from "@/lib/watchlist";
import { beijingDay } from "@/lib/homeTasks";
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
  type OverviewHolding, type OverviewRow, type OverviewScope,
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

/** 仅在持仓和观察条件都已读取且确实为空时显示。 */
export function OverviewStart({ onAddWatch, onAddHolding, onAddPlan }: { onAddWatch: () => void; onAddHolding: () => void; onAddPlan: () => void }) {
  return <TradingEmpty icon={Star} title="还没有关注的股票" note="添加自选或持仓，集中查看行情、观察条件和近期事件。">
    <Button variant="primary" icon={<Plus />} onClick={onAddWatch}>加自选</Button>
    <Button icon={<Wallet />} onClick={onAddHolding}>记一笔 / 导入</Button>
    <Button variant="ghost" icon={<ListPlus />} onClick={onAddPlan}>写观察条件</Button>
  </TradingEmpty>;
}

/** 总览表本体（展示件）：数据从 props 进来，排序、范围、J/K 自己管 */
export function OverviewTable({ rows, sources, holdingsLoading = false, scope, onScope, onPlan }: {
  rows: OverviewRow[]; sources: SourceState; /** 持仓还在读 */ holdingsLoading?: boolean; scope: OverviewScope; onScope: (s: OverviewScope) => void;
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
  /** 这个范围靠的那份数据还没读到：不写个数，也不说「没有」 */
  const unread = (s: OverviewScope): "loading" | "failed" | null => {
    if (s === "event") return sources.eventsLoading ? "loading" : sources.events ? "failed" : null;
    if (s === "held") return sources.holdings ? "failed" : holdingsLoading ? "loading" : null;
    return s === "plan" && sources.plans ? "failed" : null;
  };
  const notes = [
    sources.holdings && `持仓没取到（${sources.holdings}），「持有」一列暂缺。`,
    sources.plans && `观察条件没取到（${sources.plans}）。`,
    sources.events && `近期事件没取到（${sources.events}），不代表没有事件。`,
    sources.quotes && `行情没取到（${sources.quotes}）。`,
  ].filter(Boolean) as string[];

  return <div>
    <div className="ms-chips" role="group" aria-label="范围">
      {SCOPES.map((s) => <button key={s.key} type="button" className="ms-chip" aria-pressed={scope === s.key} onClick={() => onScope(s.key)}>
        {s.label}{!unread(s.key) && <b>{counts[s.key]}</b>}</button>)}
    </div>
    {shown.length === 0
      ? <p className="py-8 text-center text-body text-3">{{ loading: "还在取，取到就列在这里。", failed: "这一项没取到，看不出有哪几只。", none: "这个范围里没有股票。" }[unread(scope) ?? "none"]}</p>
      : <div className="mt-2 overflow-x-auto">
        <table className="ms-table">
          <thead><tr>{COLS.map((c) => <SortTh key={c.key} label={c.label} k={c.key} firstDir={c.firstDir} right={c.right} sort={sort} onSort={onSort} title={c.title} />)}</tr></thead>
          <tbody {...nav.containerProps}>
            {shown.map((r, i) => <tr key={r.code} {...nav.rowProps(i)} data-stock-code={r.code}
              onClick={() => openStock(r.code, { name: r.name })}>
              <td>
                <span className="ms-name">{r.name}</span>{r.name !== r.code && <span className="ms-code">{r.code}</span>}
                {r.inWatch && <span className="ms-tag">自选</span>}
                {r.held && <span className="ms-tag">持有</span>}
              </td>
              <td className="ms-num">
                {r.price !== null
                  ? <><span className={signClass(r.changePct)}>{r.price}</span> <span className={cn("ml-1.5", signClass(r.changePct))}>{r.changePct == null ? "涨跌没取到" : pct(r.changePct)}</span>{r.limit && <span className={cn("ms-tag", signClass(r.limit === "涨停" ? 1 : -1))}>{r.limit}</span>}</>
                  : <span className="ms-muted">{r.quoteNote ?? "取数中…"}</span>}
              </td>
              <td className="ms-num">
                {!r.held ? <span className="ms-muted">{sources.holdings ? "没取到" : ""}</span>
                  : r.holdPct !== null ? <span className={signClass(r.holdPct)}>{pct(r.holdPct)}</span>
                    : <span className="ms-muted" title={r.holdNote ?? undefined}>{r.price === null && !r.quoteNote ? "取数中…" : "算不出"}</span>}
              </td>
              <td>
                {r.plans > 0
                  ? <button type="button" className="link text-caption"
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
  </div>;
}

const isScope = (v: string | null): v is OverviewScope => SCOPES.some((s) => s.key === v);

/** 总览（容器）：取自选、持仓、观察条件、事件和行情，交给展示件 */
export function MyStocksBoard({ tabs, onAddWatch, onAddHolding, infoOpen = false }: { tabs?: ReactNode; onAddWatch: () => void; onAddHolding: () => void; /** 一进来就展开页头的说明和状态（测试用） */ infoOpen?: boolean }) {
  const navigate = useNavigate();
  // 台账、持仓、日历三样同时取，都走查询层的个人查询（只在内存）：外壳读过的台账直接用，再进来先摆上次的
  const client = useQueryClient();
  const ledger = useQuery(ledgerQuery);
  const held = useQuery(holdingsQuery("average"));
  const cal = useQuery(calendarQuery(30));
  const [scope, setScopeState] = useState<OverviewScope>(() => { const v = storageGet(SCOPE_KEY); return isScope(v) ? v : "all"; });
  const setScope = (s: OverviewScope) => { setScopeState(s); storageSet(SCOPE_KEY, s); };
  const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
  // 自选的模块缓存（名字、显示顺序）跟着同一份台账灌
  useEffect(() => { if (ledger.data) void hydrateWatch(Promise.resolve(ledger.data)).catch(() => {}); }, [ledger.data]);
  const watch = useMemo(() => ledger.data ? [...new Set((ledger.data.records.watch ?? []).map((r) => normalizeMarketSymbol(r.symbol)).filter((c): c is string => !!c))] : loadWatch(), [ledger.data]);
  const plans = useMemo(() => ledger.data ? plansFromLedger(ledger.data.records.criterion ?? []) : null, [ledger.data]);
  const holdings = useMemo<OverviewHolding[] | null>(() => held.data ? held.data.holdings.flatMap((h) => { const s = normalizeMarketSymbol(h.symbol); return s ? [{ symbol: s, name: h.name, shares: h.shares, cost_total: h.cost_total }] : []; }) : null, [held.data]);
  const events = cal.data?.events ?? null;
  const errs = { holdings: held.isError && !held.data ? msg(held.error) : null, plans: ledger.isError && !ledger.data ? msg(ledger.error) : null, events: cal.isError && !cal.data ? msg(cal.error) : null };
  const loaded = { ledger: !ledger.isPending, holdings: !held.isPending };

  const codes = useMemo(() => {
    const all = new Set<string>(watch);
    for (const h of holdings ?? []) if (h.shares > 0) all.add(h.symbol);
    for (const p of plans ?? []) if (!p.status || p.status === "pending") all.add(p.symbol);
    return [...all];
  }, [watch, holdings, plans]);
  const quotes = useLiveQuotes(codes, false);
  // 只有取的正是眼前这份名单才算取过：持仓比自选晚到时，名单会先空后满，不能把空名单那次当成「取过了没拿到」
  const quotesSettled = quotes.settled === codes.join(",");
  const rows = useMemo(() => buildOverview({
    watch, holdings, plans, events, quotes: quotes.quotes, quotesSettled, today: beijingDay(),
    nameOf: (c) => watchNameOf(c) ?? "",
  }), [watch, holdings, plans, events, quotes.quotes, quotesSettled]);

  useAiPage({
    key: "my-stocks",
    title: "我的股票",
    context: overviewAiContext(rows),
    suggestions: ["自选里哪几只近期有公司事件", "我的观察条件里哪些快到复核日了", "这几只各自要盯的风险点"],
  });

  const ready = loaded.ledger && loaded.holdings;
  const sources: SourceState = { ...errs, eventsLoading: (events === null && !errs.events) || cal.data?.stale === true, quotes: quotes.error };
  const refresh = () => {
    for (const q of [ledgerQuery, holdingsQuery("average"), calendarQuery(30)]) void client.refetchQueries({ queryKey: q.queryKey, exact: true });
    quotes.refresh();
  };

  const empty = ready && rows.length === 0 && !errs.holdings && !errs.plans;
  const gaps = [errs.holdings && "持仓", errs.plans && "观察条件", errs.events && "近期事件", quotes.error && "行情"].filter(Boolean) as string[];
  return <div>
    <PageHeader title="我的股票" description="持仓只在本机显示，不发给 AI。"
      status={<StatusChip tone={gaps.length ? "warn" : "idle"} text={!ready ? "正在读取…" : gaps.length ? `共 ${rows.length} 只 · 有没取到的` : `共 ${rows.length} 只`} detailLabel="取数状态" defaultOpen={infoOpen}>
        {gaps.length ? <p>{gaps.join("、")}这次没取到，原因写在表格下面；没取到不代表没有。</p> : <p>自选、持仓、观察条件、近期事件和行情都取到了。</p>}
      </StatusChip>}
      info={<InfoButton label="我的股票的说明" defaultOpen={infoOpen}>
        <p>每只股票一行。</p>
        <p>持有盈亏按移动加权平均成本、拿到的现价算，和持仓页口径一致；近期事件只看 30 天内的公司事件。</p>
        <p>点一行打开个股抽屉；焦点在表里时 J / K 上下移动，Enter 打开。</p>
      </InfoButton>}
      actionsLabel="我的股票工具"
      actions={<>
        <ToolbarGroup>
          <IconButton label="重新取数" icon={<RefreshCw />} busy={quotes.loading} disabled={quotes.loading} onClick={refresh} />
          {!empty && <IconButton label="记一笔 / 导入" icon={<Wallet />} onClick={onAddHolding}>记一笔 / 导入</IconButton>}
        </ToolbarGroup>
        {!empty && <ToolbarGroup><IconButton primary label="加自选" icon={<Plus />} onClick={onAddWatch}>加自选</IconButton></ToolbarGroup>}
      </>} />
    {tabs}
    {empty
      ? <OverviewStart onAddWatch={onAddWatch} onAddHolding={onAddHolding} onAddPlan={() => navigate("/observations")} />
      : <OverviewTable rows={rows} sources={sources} holdingsLoading={!loaded.holdings} scope={scope} onScope={setScope} onPlan={(c) => navigate(`/observations?symbol=${encodeURIComponent(c)}`)} />}
  </div>;
}
