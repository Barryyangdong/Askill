/**
 * 个股抽屉：右侧滑出，宽 480，非模态（不加遮罩，列表照常能点、能 J/K）。手机上是底部弹出的卡片。
 * 内容：页头（名称、代码、现价、涨跌、板位、题材）→ 迷你走势（当日 5 分 / 日 K）→ 短线档案摘要（和个股页同一份）→ 所属题材 → 完整页面。
 * 抽屉回答「这是谁」，个股页回答「它怎么走到今天」（见 lib/stockPage.ts 文件头）。板位、涨停原因自己取档案，不再靠打开它的列表传进来：
 * 从 ⌘K、自选、直接链接打开也有；列表传进来的（那一天的板位、原因）只在档案还没回来时先顶着。
 * 状态在 lib/stockDrawer.ts；`StockLink`、命令面板、表格 Enter 都从那里打开。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight, Plus, X } from "lucide-react";

import { api, type Quote } from "@/lib/api";
import { backend } from "@/lib/backend";
import { cn } from "@/lib/utils";
import { chartRequest } from "@/lib/chartRequest";
import { parseKline, type KlineView } from "@/lib/klineView";
import { stockPageHref, useStockDrawer, type StockMeta } from "@/lib/stockDrawer";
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
import { EChart } from "./ui/EChart";
import { chartTokens } from "./ui/echartsTheme";
import { useThemeVersion } from "./ui/chartPalette";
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
        <button type="button" onClick={() => navigate(stockPageHref(symbol))} title={`完整页面  ${formatCombo("mod+enter")}`}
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
      <MiniChart symbol={symbol} />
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
      <button type="button" onClick={() => navigate(stockPageHref(symbol))}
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

/** 取数器的原始报错（退出码、代理地址）不给人看：长的只留一句人话 */
function shortError(msg: string): string {
  if (/ProxyError|ConnectionError|Timeout|限流|不可用|退出码/.test(msg)) return "行情源这次连不上，稍后重试";
  return msg.length > 60 ? `${msg.slice(0, 60)}…` : msg;
}

/** 迷你走势：当日 5 分钟线（收盘价折线）/ 日 K（近 60 根），高 160 */
function MiniChart({ symbol }: { symbol: string }) {
  const [period, setPeriod] = useState<"m5" | "day">("m5");
  const [state, setState] = useState<{ view: KlineView | null; error: string | null; loading: boolean }>({ view: null, error: null, loading: true });
  const [retry, setRetry] = useState(0);
  useThemeVersion();
  useEffect(() => {
    const ctl = new AbortController();
    setState({ view: null, error: null, loading: true });
    // 分钟线只给不复权；日 K 用前复权
    const { body } = chartRequest(symbol, period, period === "m5" ? "none" : "qfq");
    backend.runTool<unknown>("kline", body, ctl.signal, "prefer")
      .then((out) => {
        if (ctl.signal.aborted) return;
        const r = parseKline(out);
        setState(r.ok ? { view: r.view, error: null, loading: false } : { view: null, error: shortError(r.error), loading: false });
      })
      .catch((e: unknown) => { if (!ctl.signal.aborted) setState({ view: null, error: shortError(e instanceof Error ? e.message : String(e)), loading: false }); });
    return () => ctl.abort();
  }, [symbol, period, retry]);

  const option = useMemo(() => {
    const v = state.view;
    if (!v) return null;
    const t = chartTokens();
    const s = v.series;
    if (period === "m5") {
      // 只画最后一个交易日
      const lastDay = s.dates.at(-1)?.slice(0, 10) ?? "";
      const idx = s.dates.map((d, i) => (d.startsWith(lastDay) ? i : -1)).filter((i) => i >= 0);
      const dates = idx.map((i) => s.dates[i]!.slice(11));
      const close = idx.map((i) => s.close[i]);
      const first = idx.length ? s.open[idx[0]!] : null;
      return {
        grid: { left: 4, right: 44, top: 8, bottom: 20 },
        xAxis: { type: "category", data: dates, boundaryGap: false, axisLabel: { interval: Math.max(0, Math.floor(dates.length / 4) - 1) } },
        yAxis: { type: "value", scale: true, splitNumber: 3 },
        tooltip: { trigger: "axis" },
        series: [{ type: "line", data: close, symbol: "none", lineStyle: { width: 1.25, color: t.text1 },
          markLine: first != null ? { silent: true, symbol: "none", lineStyle: { type: "dashed", color: t.text3, width: 1 }, label: { show: false }, data: [{ yAxis: first }] } : undefined }],
      };
    }
    const n = Math.min(60, s.dates.length);
    const from = s.dates.length - n;
    const rows = s.dates.slice(from).map((_, i) => [s.open[from + i], s.close[from + i], s.low[from + i], s.high[from + i]]);
    return {
      grid: { left: 4, right: 44, top: 8, bottom: 20 },
      xAxis: { type: "category", data: s.dates.slice(from).map((d) => d.slice(5)), axisLabel: { interval: Math.max(0, Math.floor(n / 4) - 1) } },
      yAxis: { type: "value", scale: true, splitNumber: 3 },
      tooltip: { trigger: "axis" },
      series: [{ type: "candlestick", data: rows, itemStyle: { color: t.up, color0: t.down, borderColor: t.up, borderColor0: t.down } }],
    };
  }, [state.view, period]);

  return (
    <section className="border-b border-line px-3 py-2">
      <div className="mb-1 flex items-center justify-between">
        <Tabs variant="segment" size="sm" label="走势周期" value={period} onChange={setPeriod}
          options={[{ key: "m5", label: "当日 5 分" }, { key: "day", label: "日 K" }]} />
        {state.view?.fetchedAt && <span className="num text-micro text-3">{state.view.source} · {state.view.last.slice(5)}</span>}
      </div>
      <DataState loading={state.loading} error={state.error} onRetry={() => setRetry((n) => n + 1)} skeleton="chart" rows={1}>
        {option && <EChart option={option} height={160} />}
      </DataState>
    </section>
  );
}
