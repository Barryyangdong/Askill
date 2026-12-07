/**
 * 个股抽屉：右侧滑出，宽 480，非模态（不加遮罩，列表照常能点、能 J/K）。手机上是底部弹出的卡片。
 * 内容：页头（名称、代码、现价、涨跌、板位、题材）→ 走势（分时 / 日 K，和个股页同一套图；盯盘回放时画到回放那一刻）→ 短线档案摘要（和个股页同一份）→ 所属题材 → 完整页面。
 * 抽屉回答「这是谁」，个股页回答「它怎么走到今天」（见 lib/stockPage.ts 文件头）。板位、涨停原因自己取档案，不再靠打开它的列表传进来：
 * 从 ⌘K、自选、直接链接打开也有；列表传进来的（那一天的板位、原因）只在档案还没回来时先顶着。
 * 状态在 lib/stockDrawer.ts；`StockLink`、命令面板、表格 Enter 都从那里打开。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowUpRight, Plus, X } from "lucide-react";

import { api, type Quote } from "@/lib/api";
import { useQuery } from "@tanstack/react-query";
import { backend } from "@/lib/backend";
import { cn } from "@/lib/utils";
import { queryKeys } from "@/lib/query/keys";
import { looksLikeAShare } from "@/lib/chartRequest";
import { journeyHref } from "@/lib/workspaceJourney";
import { stockPageHref, useDrawerReplayAt, useStockDrawer, type StockMeta } from "@/lib/stockDrawer";
import { addWatch, loadWatch } from "@/lib/watchlist";
import { sessionPhaseNow } from "@/lib/tradingCalendar";
import { useTradingDay } from "@/lib/tradingDay";
import { useAiDockState } from "../../../core/ai/dockState";
import { useThemeCatalog } from "@/shortline/themeCatalog";
import { Num } from "./ui/Num";
import { Delta } from "./ui/Delta";
import { MarketBadge } from "./ui/MarketBadge";
import { Tabs } from "./ui/Tabs";
import { DataState } from "./ui/DataState";
import { KlineCard } from "./KlineCard";
import { StockMinuteChart } from "./StockMinuteChart";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { formatCombo, isImeComposing } from "../../../core/lib/hotkeys";
import { DossierChips, DossierSummary, hasDossier, useStockDossier } from "@/stock/Dossier";

export const DRAWER_WIDTH = 480;

function useMedia(query: string) {
  const [m, setM] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const q = window.matchMedia(query);
    const on = () => setM(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, [query]);
  return m;
}

export function StockDrawer() {
  const current = useStockDrawer((s) => s.current);
  const close = useStockDrawer((s) => s.close);
  const mobile = useMedia("(max-width: 767px)");
  const wide = useMedia("(min-width: 1280px)");
  const dockOpen = useAiDockState((s) => s.open);
  const dockWidth = useAiDockState((s) => s.width);
  const ref = useRef<HTMLElement>(null);

  // Esc 关；但别抢走输入框、浮层自己的 Esc
  useEffect(() => {
    if (!current) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isImeComposing(e)) return;
      if (document.querySelector("[data-overlay-open]")) return;
      e.preventDefault();
      close();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [current, close]);

  if (!current) return null;
  const right = !mobile && wide && dockOpen ? dockWidth : 0;
  return (
    <aside ref={ref} aria-label={`${current.meta.name || current.symbol} 个股抽屉`} data-stock-drawer
      style={mobile ? undefined : { right, width: DRAWER_WIDTH }}
      className={cn(
        "stock-drawer floating fixed z-30 flex flex-col overflow-hidden",
        mobile ? "inset-x-0 bottom-0 h-[85dvh] rounded-b-none" : "bottom-2 top-12 mr-2 rounded-lg",
      )}>
      <DrawerBody key={current.symbol} symbol={current.symbol} meta={current.meta} onClose={close} />
    </aside>
  );
}

function DrawerBody({ symbol, meta, onClose }: { symbol: string; meta: StockMeta; onClose: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  // 完整页面：带上下文打开的（题材页历史样本）带着那一天去个股页、能返回来源；其余是普通个股页
  const fullPage = meta.journey
    ? journeyHref(`/workbench?symbol=${encodeURIComponent(symbol)}${meta.date ? `&date=${encodeURIComponent(meta.date)}` : ""}`, location.pathname, location.search, { ...meta.journey, hash: location.hash })
    : stockPageHref(symbol);
  // 去了完整页就是同一只票的整页，抽屉收起来，不压在页面上
  const openFull = () => { onClose(); navigate(fullPage); };
  const td = useTradingDay();
  const { calendar } = td;
  const dossierDay = td.pinned && !td.isLatest ? td.date : undefined;
  const dossier = useStockDossier(symbol, dossierDay);
  const boards = meta.boards ?? dossier.data?.streak ?? null;
  const [quote, setQuote] = useState<{ q: Quote | null; error: string | null; loading: boolean }>({ q: null, error: null, loading: true });
  const [watching, setWatching] = useState(() => loadWatch().includes(symbol));
  const [watchMsg, setWatchMsg] = useState<string | null>(null);
  const { themes: catalog } = useThemeCatalog();

  useEffect(() => {
    let alive = true;
    const load = () => api.quote(symbol)
      .then((m) => { if (alive) setQuote({ q: m[symbol] ?? Object.values(m)[0] ?? null, error: null, loading: false }); })
      .catch((e: unknown) => { if (alive) setQuote((p) => ({ q: p.q, error: e instanceof Error ? e.message : String(e), loading: false })); });
    void load();
    // 交易时段里 15 秒刷一次；收盘后不刷
    const t = window.setInterval(() => { if (sessionPhaseNow(calendar) === "trading") void load(); }, 15_000);
    return () => { alive = false; window.clearInterval(t); };
  }, [symbol, calendar]);

  const q = quote.q;
  const name = q?.name || meta.name || symbol;
  const themes = useMemo(() => {
    const own = catalog.filter((t) => t.stocks.some((s) => s.code === symbol)).map((t) => t.name);
    return [...new Set([...(meta.themes ?? []), ...own])];
  }, [catalog, meta.themes, symbol]);
  const limitUp = q?.price != null && q.limit_up != null && q.price >= q.limit_up;
  const limitDown = q?.price != null && q.limit_down != null && q.price <= q.limit_down;

  const addToWatch = async () => {
    try { await addWatch(symbol); setWatching(true); setWatchMsg("已加入自选"); }
    catch (e) { setWatchMsg(e instanceof Error ? e.message : "没加上"); }
  };

  return <>
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
      <h2 className="min-w-0 truncate text-title font-semibold text-1">{name}</h2>
      <span className="font-mono text-caption text-3">{symbol}</span>
      <div className="ml-auto flex items-center gap-0.5">
        <button type="button" onClick={openFull} title={`完整页面  ${formatCombo("mod+enter")}`}
          className="flex h-7 items-center gap-1 rounded px-2 text-caption text-2 hover:bg-layer hover:text-1">
          完整页面 <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
        <button type="button" onClick={onClose} aria-label="关闭个股抽屉" title="关闭  Esc" className="grid h-7 w-7 place-items-center rounded text-3 hover:bg-layer hover:text-1">
          <X className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>
    </header>
    <div className="min-h-0 flex-1 overflow-auto">
      <section className="border-b border-line px-3 pb-3 pt-2">
        <div className="flex items-end gap-3">
          {quote.loading && !q ? <span className="skeleton inline-block h-9 w-32" aria-label="读取中" /> : q && <>
            <Num value={q.price} digits={2} colorBy="sign" base={q.last_close ?? undefined} flash className="text-hero font-semibold leading-none" />
            <div className="flex flex-col gap-0.5 pb-0.5 text-body">
              <Delta value={q.change_pct} unit="%" />
              {q.price != null && q.last_close != null && <Delta value={q.price - q.last_close} arrow={false} className="text-caption" />}
            </div>
          </>}
          <div className="ml-auto flex items-center gap-1 pb-1">
            {limitUp && <MarketBadge kind="limitUp" />}
            {limitDown && <MarketBadge kind="limitDown" />}
            {boards != null && boards > 0 && <MarketBadge kind="board" n={boards} title={meta.boards != null ? (meta.date ? `${meta.date} 的连板数` : undefined) : `${dossier.data?.date ?? ""} 的连板数`} />}
          </div>
        </div>
        {!quote.loading && !q && <p className="mt-1 text-caption text-3">现价没取到{quote.error ? `：${quote.error}` : "，行情源这次没有返回这只"}</p>}
        {q && <dl className="mt-2 grid grid-cols-4 gap-x-3 text-caption">
          {[["换手", q.turnover_pct, "%"], ["成交额", q.amount_yuan, ""], ["流通值", q.float_mcap_yi == null ? null : q.float_mcap_yi * 1e8, ""], ["市盈", q.pe_ttm, ""]].map(([label, v, unit]) => (
            <div key={label as string} className="min-w-0">
              <dt className="text-micro text-3">{label}</dt>
              <dd><Num value={v as number | null} unit={unit as string} scale={unit ? "none" : "auto"} className="text-2" /></dd>
            </div>
          ))}
        </dl>}
        {themes.length > 0 && <div className="mt-2 flex flex-wrap gap-1">
          {themes.slice(0, 6).map((t) => (
            <Link key={t} to={`/shortline/themes?theme=${encodeURIComponent(t)}`} className="rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2 hover:bg-selected hover:text-1">{t}</Link>
          ))}
        </div>}
      </section>
      <DrawerCharts symbol={symbol} day={dossierDay} />
      {hasDossier(symbol) ? <section className="border-b border-line">
        <h3 className="flex items-center gap-2 px-3 pt-2 text-caption font-semibold text-2">短线档案<span className="font-normal text-3">近 20 个交易日</span></h3>
        <div className="px-3 pt-1.5"><DossierChips d={dossier.data} /></div>
        {meta.reason && !dossier.data && <p className="px-3 pt-1.5 text-caption text-2">{meta.date ? `${meta.date.slice(5)} ` : ""}涨停原因：{meta.reason}</p>}
        <DossierSummary symbol={symbol} date={dossierDay} />
      </section> : null}
      <section className="px-3 py-2">
        <h3 className="mb-1 text-caption font-semibold text-2">所属题材</h3>
        {themes.length
          ? <ul className="divide-y divide-line">{themes.map((t) => <li key={t}>
              <Link to={`/shortline/themes?theme=${encodeURIComponent(t)}`} className="flex h-8 items-center justify-between text-body text-1 hover:text-1">
                <span>{t}</span><ArrowUpRight className="h-3.5 w-3.5 text-3" strokeWidth={1.75} />
              </Link></li>)}</ul>
          : <p className="text-body text-3">没有记录。可以在题材管理里把它加进某个题材。</p>}
      </section>
    </div>
    <footer className="flex h-11 shrink-0 items-center gap-2 border-t border-line px-3">
      <button type="button" onClick={openFull}
        className="flex h-7 items-center gap-1.5 rounded bg-accent px-2.5 text-caption font-medium text-white hover:bg-accent/90">
        完整个股页 <kbd className="hidden font-sans text-micro opacity-80 md:inline">{formatCombo("mod+enter")}</kbd>
      </button>
      <button type="button" onClick={addToWatch} disabled={watching}
        className="flex h-7 items-center gap-1 rounded border border-line-strong px-2 text-caption text-1 hover:bg-layer disabled:text-3 disabled:hover:bg-transparent">
        <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />{watching ? "已在自选" : "加入自选"}
      </button>
      {watchMsg && <span role="status" className="text-caption text-3">{watchMsg}</span>}
      <Link to={`/workbench?symbol=${encodeURIComponent(symbol)}&tab=research`} className="ml-auto text-caption text-2 hover:text-1">研究</Link>
      <Link to={`/workbench?symbol=${encodeURIComponent(symbol)}&tab=debate`} className="text-caption text-2 hover:text-1">多空</Link>
    </footer>
  </>;
}

/**
 * 走势：分时（价、均价、昨收、累计主力净流入，和个股页同一块）/ 日 K（和个股页同一个组件，紧凑版）。
 * 盘中、回放默认分时，其余默认日 K。回放时分时只画到回放的那一分钟、日 K 只画到回放的那一天；
 * 看过去的交易日（顶栏翻日或回放更早的日子）时，源站只给最近一个交易日的分时，写明看不了，不拿别的日子冒充。
 */
function DrawerCharts({ symbol, day }: { symbol: string; day: string | undefined }) {
  const { calendar } = useTradingDay();
  const replayAt = useDrawerReplayAt((s) => s.at);
  const chartDay = replayAt?.date ?? day;
  const inSession = !chartDay && sessionPhaseNow(calendar) === "trading";
  const [mode, setMode] = useState<"minute" | "kline" | null>(null);
  const shown = mode ?? (inSession || replayAt ? "minute" : "kline");
  const aShare = looksLikeAShare(symbol);
  return (
    <section aria-label="走势" className="border-b border-line px-3 py-2">
      {aShare && <div className="mb-1.5 flex items-center justify-between gap-2">
        <Tabs variant="segment" size="sm" label="走势" value={shown} onChange={setMode}
          options={[{ key: "minute", label: "分时" }, { key: "kline", label: "日 K" }]} />
        {replayAt && <span className="num text-micro text-3">回放 {replayAt.date ? `${replayAt.date.slice(5)} ` : ""}{replayAt.clock ?? ""}</span>}
      </div>}
      {aShare && shown === "minute"
        ? <DrawerMinute symbol={symbol} live={inSession} day={chartDay ?? null} clock={replayAt?.clock ?? null} />
        : <KlineCard key={`${symbol}-${chartDay ?? ""}`} compact symbol={symbol} asOf={chartDay} />}
    </section>
  );
}

/** 分时点截到回放的那一分钟（13:00 和 11:30 是同一刻度，按时间字符串比就行） */
export function cutMinute<T extends { time: string }>(points: readonly T[], clock: string | null): T[] {
  return clock ? points.filter((p) => p.time.slice(0, 5) <= clock) : [...points];
}

function DrawerMinute({ symbol, live, day, clock }: { symbol: string; live: boolean; day: string | null; clock: string | null }) {
  const q = useQuery({
    queryKey: queryKeys.market.stock("minute", symbol),
    queryFn: ({ signal }) => backend.stockMinute(symbol, signal),
    refetchInterval: live ? 30_000 : false,
    staleTime: 20_000, retry: 1,
  });
  const d = q.data;
  const wrongDay = Boolean(d && day && d.date && d.date !== day);
  const data = useMemo(() => (d && !wrongDay ? { ...d, points: cutMinute(d.points, clock) } : null), [d, wrongDay, clock]);
  return <>
    <DataState loading={q.isPending} error={q.isError ? q.error : null} errorTitle="分时没取到" onRetry={() => void q.refetch()}
      empty={!!d && (wrongDay || !data?.points.length)}
      emptyText={wrongDay ? `源站只给最近一个交易日（${d!.date}）的分时，${day} 的分时看不了；切到日 K 看那一天` : clock ? `${clock} 之前还没有分时` : d?.gaps[0] ?? "这只今天还没有分时"}
      skeleton="chart">
      {data && data.points.length > 0 && <StockMinuteChart data={data} />}
    </DataState>
    {d && !wrongDay && <p className="mt-1 text-micro text-3">{d.date ? `${d.date} · ` : ""}{d.source}{d.fetched_at ? ` · ${beijingText(d.fetched_at, "time")}` : ""} · 黄线是均价，下面是累计主力净流入。只画行情，不画买卖点。</p>}
  </>;
}
