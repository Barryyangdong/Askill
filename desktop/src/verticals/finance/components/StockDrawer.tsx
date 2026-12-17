/**
 * 个股抽屉：右侧滑出，宽 480，非模态（不加遮罩，列表照常能点、能 J/K）。手机上是底部弹出的卡片。
 * 内容：页头（名称、代码、现价、涨跌、板位、题材）→ 走势（分时 / 日 K，和个股页同一套图；盯盘回放时画到回放那一刻）→ 短线档案摘要（和个股页同一份）→ 所属题材 → 完整页面。
 * 抽屉回答「这是谁」，个股页回答「它怎么走到今天」（见 lib/stockPage.ts 文件头）。板位、涨停原因自己取档案，不再靠打开它的列表传进来：
 * 从 ⌘K、自选、直接链接打开也有；列表传进来的（那一天的板位、原因）只在档案还没回来时先顶着。
 * 状态在 lib/stockDrawer.ts；`StockLink`、命令面板、表格 Enter 都从那里打开。
 * 关：右上角叉号、Esc、点抽屉外面任何地方（点的是另一只股票就换成那只，不关；点在弹窗、AI 侧栏里不关；拖动选字不关）、切到别的页面。
 * 关的时候淡出一下（CLOSE_MS），不是一下子没了。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowUpRight, Check, FileSearch, Plus, Scale, X } from "lucide-react";

import { useQuery } from "@tanstack/react-query";
import { errorText } from "@/lib/query/client";
import { quoteQuery } from "@/lib/stockQueries";
import { cn } from "@/lib/utils";
import { journeyHref } from "@/lib/workspaceJourney";
import { useDrawerReplayAt, stockPageHref, useStockDrawer, type StockMeta } from "@/lib/stockDrawer";
import { queryClient } from "@/lib/query/client";
import { STOCK_TARGET, themesQuery, useStockHoverWarm } from "@/lib/stockCharts";
import { addWatch, loadWatch } from "@/lib/watchlist";
import { sessionPhaseNow } from "@/lib/tradingCalendar";
import { useTradingDay } from "@/lib/tradingDay";
import { useAiDockState } from "../../../core/ai/dockState";
import { useThemeCatalog } from "@/shortline/themeCatalog";
import { Num } from "./ui/Num";
import { stockTaskHref, watchHref } from "@/lib/researchTools";
import { recordTool } from "@/lib/toolAccess";
import { ToolLauncher } from "./ToolLauncher";
import { IconButton } from "./ui/IconButton";
import { Toolbar, ToolbarSeparator } from "./ui/Toolbar";
import { Delta } from "./ui/Delta";
import { MarketBadge } from "./ui/MarketBadge";
import { DrawerCharts } from "./StockDrawerCharts";
import { formatCombo, isImeComposing } from "../../../core/lib/hotkeys";
import { StockTakesCard } from "@/mentor/StockTakesCard";
import { DossierChips, DossierSummary, hasDossier, useStockDossier } from "@/stock/Dossier";

export const DRAWER_WIDTH = 480;
/** 关的时候淡出多久（和 index.css 的 drawer-out 一致） */
export const CLOSE_MS = 140;

/** 点在这些东西上不算「点了抽屉外面」：会打开另一只股票的（由它换只）、弹窗和浮层、AI 侧栏 */
export const KEEP_OPEN = `${STOCK_TARGET},[data-stock-keep],#ai-dock,[data-overlay-open],[role="dialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper]`;
/** 按下到松开挪了这么多像素就是在拖（选字、拖面板），不关 */
const DRAG_PX = 6;

/** 游资的看法说的是最新一天的盘：翻到往日时不摆，免得拿后来的话对过去的图；复盘当天点开照常有 */
export const takesShown = (day: string | undefined, latest: string): boolean => !day || day >= latest;

/**
 * 这一下点击该不该关抽屉：点在抽屉里、点在 KEEP_OPEN 上、拖动了、这一下点击里又打开了一只（seq 变了），都不关。
 * 纯函数，测试直接调。
 */
export function shouldCloseOnClick(o: { insideDrawer: boolean; keep: boolean; moved: number; seqAtDown: number; seqNow: number }): boolean {
  return !o.insideDrawer && !o.keep && o.moved <= DRAG_PX && o.seqAtDown === o.seqNow;
}

/** 所属题材先列几条，其余点「全部」展开 */
export const THEMES_SHOWN = 10;
type ThemeSourceRow = { name: string; level: 1 | 2; parent: string | null };
/**
 * 所属题材合在一起（同名只留一条，先来的说法为准）：从哪个页面点进来带的题材 → 近期涨停时的题材（短线档案）→
 * 自己在题材管理里加的 → 题材全集里成分股有它的（盯盘「全部题材」同一份名单）。
 */
export function drawerThemes(src: { context: readonly string[]; recent: readonly string[]; own: readonly string[]; all: readonly ThemeSourceRow[] }): { name: string; sub: string }[] {
  const out = new Map<string, string>();
  const put = (name: string, sub: string) => { if (name && !out.has(name)) out.set(name, sub); };
  for (const n of src.context) put(n, "");
  for (const n of src.recent) put(n, "近期涨停");
  for (const n of src.own) put(n, "我的题材");
  for (const t of src.all) put(t.name, t.level === 1 ? "行业" : t.parent ?? "");
  return [...out].map(([name, sub]) => ({ name, sub }));
}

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
  const location = useLocation();
  useStockHoverWarm(queryClient);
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

  // 点抽屉外面关：按下时记下位置和「打开了几次」，这一下点击的处理都跑完以后再看 —— 点的是另一只股票，它已经换只了，就不关
  useEffect(() => {
    if (!current) return;
    let down: { x: number; y: number; seq: number; keep: boolean; inside: boolean } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) { down = null; return; }
      const t = e.target instanceof Element ? e.target : null;
      down = { x: e.clientX, y: e.clientY, seq: useStockDrawer.getState().seq,
        inside: Boolean(t && ref.current?.contains(t)), keep: Boolean(t?.closest(KEEP_OPEN)) || !t?.isConnected };
    };
    const onClick = (e: MouseEvent) => {
      const d = down;
      down = null;
      if (!d) return;
      const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y);
      // 等这一下点击里别的处理（打开另一只、换页）跑完
      window.setTimeout(() => {
        const s = useStockDrawer.getState();
        if (s.current && shouldCloseOnClick({ insideDrawer: d.inside, keep: d.keep, moved, seqAtDown: d.seq, seqNow: s.seq })) s.close();
      }, 0);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("click", onClick, true);
    return () => { document.removeEventListener("pointerdown", onDown, true); document.removeEventListener("click", onClick, true); };
  }, [Boolean(current)]);

  // 切到别的页面就关（同一页里换分页、换参数不关）
  const path = useRef(location.pathname);
  useEffect(() => {
    if (path.current === location.pathname) return;
    path.current = location.pathname;
    if (useStockDrawer.getState().current) close();
  }, [location.pathname, close]);

  // 关的时候留一小会儿做淡出
  const [leaving, setLeaving] = useState<typeof current>(null);
  const last = useRef(current);
  useEffect(() => {
    if (current) { last.current = current; setLeaving(null); return; }
    if (!last.current) return;
    setLeaving(last.current);
    last.current = null;
    const t = window.setTimeout(() => setLeaving(null), CLOSE_MS);
    return () => window.clearTimeout(t);
  }, [current]);

  const shown = current ?? leaving;
  if (!shown) return null;
  const right = !mobile && wide && dockOpen ? dockWidth : 0;
  return (
    <aside ref={ref} aria-label={`${shown.meta.name || shown.symbol} 个股抽屉`} data-stock-drawer aria-hidden={current ? undefined : true}
      style={mobile ? undefined : { right, width: DRAWER_WIDTH }}
      className={cn(
        "stock-drawer floating fixed z-30 flex flex-col overflow-hidden",
        !current && "stock-drawer-out pointer-events-none",
        mobile ? "inset-x-0 bottom-0 h-[85dvh] rounded-b-none" : "bottom-2 top-12 mr-2 rounded-lg",
      )}>
      <DrawerMode key={shown.symbol} symbol={shown.symbol} meta={shown.meta} onClose={close} />
    </aside>
  );
}

// 独立分支，回放不挂载实时行情、当前题材或完整收盘档案。
function DrawerMode(props: { symbol: string; meta: StockMeta; onClose: () => void }) {
  const at = useDrawerReplayAt(s => s.at);
  if (!at) return <DrawerBody {...props} />;
  return <>
    <header className="flex h-12 items-center gap-2 border-b border-line px-3">
      <h2 className="font-semibold text-1">{props.meta.name || props.symbol}</h2>
      <span className="num text-xs text-3">{props.symbol}</span>
      <IconButton className="ml-auto" label="关闭个股抽屉" icon={<X />} onClick={props.onClose} />
    </header>
    <div className="overflow-auto">
      <p className="num px-3 pt-3 text-sm text-2">回放 · {at.date} {at.clock}</p>
      {at.date && at.clock && <DrawerCharts symbol={props.symbol} day={at.date} />}
      <p className="px-3 py-2 text-caption text-3">仅显示当时可见走势，收盘前日 K 截至前一交易日。退出回放可查实时档案。</p>
    </div>
  </>;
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
  const dossierDay = meta.date ?? (td.pinned && !td.isLatest ? td.date : undefined);
  const dossier = useStockDossier(symbol, dossierDay);
  const boards = meta.boards ?? dossier.data?.streak ?? null;
  // 报价走统一查询层（lib/stockQueries.ts）：和个股页同一份，记住上一次——打开抽屉先摆上次的价，同时去取新的。
  // 交易时段里 15 秒刷一次；收盘后不刷
  const quoteRead = useQuery({ ...quoteQuery.options(symbol), enabled: !dossierDay, refetchInterval: () => (sessionPhaseNow(calendar) === "trading" ? 15_000 : false) });
  const quote = { q: dossierDay ? null : quoteRead.data ?? null, error: quoteRead.isError ? errorText(quoteRead.error) : null, loading: !dossierDay && quoteRead.isPending };
  const [watching, setWatching] = useState(() => loadWatch().includes(symbol));
  const [watchMsg, setWatchMsg] = useState<string | null>(null);
  const { themes: catalog } = useThemeCatalog();

  const q = quote.q;
  const name = q?.name || meta.name || symbol;
  const themesQ = useQuery({ ...themesQuery(symbol), enabled: hasDossier(symbol) });
  const themeRows = useMemo(() => drawerThemes({
    context: meta.themes ?? [],
    recent: dossier.data?.themes.map((t) => t.tag) ?? [],
    own: catalog.filter((t) => t.stocks.some((s) => s.code === symbol)).map((t) => t.name),
    all: themesQ.data?.themes ?? [],
  }), [catalog, meta.themes, symbol, dossier.data, themesQ.data]);
  const themes = themeRows.map((t) => t.name);
  const [allThemes, setAllThemes] = useState(false);
  useEffect(() => setAllThemes(false), [symbol]);
  const limitUp = q?.price != null && q.limit_up != null && q.price >= q.limit_up;
  const limitDown = q?.price != null && q.limit_down != null && q.price <= q.limit_down;

  const [savingWatch, setSavingWatch] = useState(false);
  const addToWatch = async () => {
    if (savingWatch || watching) return;
    setSavingWatch(true);
    try { await addWatch(symbol); setWatching(true); setWatchMsg("已加入自选"); }
    catch (e) { setWatchMsg(e instanceof Error ? e.message : "没加上"); }
    finally { setSavingWatch(false); }
  };

  return <>
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line/70 pl-4 pr-2">
      <h2 className="min-w-0 truncate text-title font-semibold text-1">{name}</h2>
      <span className="num text-caption tracking-wide text-3">{symbol}</span>
      <Toolbar label="个股抽屉工具" className="ml-auto">
        <IconButton label="完整页面" shortcut={formatCombo("mod+enter")} icon={<ArrowUpRight />} tooltipAlign="end" onClick={openFull} />
        <ToolLauncher source="drawer" />
        <ToolbarSeparator />
        <IconButton label="关闭个股抽屉" shortcut="Esc" icon={<X />} tooltipAlign="end" onClick={onClose} />
      </Toolbar>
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
        {dossierDay && <p className="num text-caption text-2">{dossierDay} · 历史档案</p>}
        {!dossierDay && !quote.loading && !q && <p className="mt-1 text-caption text-3">现价没取到{quote.error ? `：${quote.error}` : "，行情源这次没有返回这只"}</p>}
        {q && <dl className="mt-3 grid grid-cols-4 gap-x-3 border-t border-line/70 pt-2 text-caption">
          {[["换手", q.turnover_pct, "%"], ["成交额", q.amount_yuan, ""], ["流通值", q.float_mcap_yi == null ? null : q.float_mcap_yi * 1e8, ""], ["市盈", q.pe_ttm, ""]].map(([label, v, unit]) => (
            <div key={label as string} className="min-w-0">
              <dt className="text-micro tracking-wider text-3">{label}</dt>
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
      {hasDossier(symbol) && takesShown(dossierDay, td.latest) && <section className="border-b border-line">
        <h3 className="px-3 pt-2 text-caption font-semibold text-2">游资怎么看</h3>
        <StockTakesCard symbol={symbol} />
      </section>}
      <section className="px-3 py-2">
        <h3 className="mb-1 text-caption font-semibold text-2">所属题材</h3>
        {themeRows.length
          ? <>
            <ul className="divide-y divide-line">{(allThemes ? themeRows : themeRows.slice(0, THEMES_SHOWN)).map((t) => <li key={t.name}>
              <Link to={`/shortline/themes?theme=${encodeURIComponent(t.name)}`} className="flex h-8 items-center justify-between gap-2 text-body text-1 hover:text-1">
                <span className="truncate">{t.name}</span>
                <span className="ml-auto shrink-0 text-caption text-3">{t.sub}</span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-3" strokeWidth={1.75} />
              </Link></li>)}</ul>
            {themeRows.length > THEMES_SHOWN && <button type="button" onClick={() => setAllThemes((v) => !v)} className="mt-1 h-7 text-caption text-2 hover:text-1">
              {allThemes ? "收起" : `全部 ${themeRows.length} 个`}
            </button>}
            {themesQ.data?.date && <p className="mt-1 text-micro text-3">{themesQ.data.source}，{themesQ.data.date} 的名单</p>}
          </>
          : themesQ.isPending && hasDossier(symbol)
            ? <div className="space-y-2 py-1" aria-label="读取中">{[0, 1, 2].map((i) => <span key={i} className="skeleton block h-5 w-2/3" />)}</div>
            : <p className="text-body text-3">{themesQ.data?.note ?? (themesQ.error ? `题材名单没读到：${themesQ.error instanceof Error ? themesQ.error.message : String(themesQ.error)}` : "没有记录。")}可以在题材管理里把它加进某个题材。</p>}
      </section>
    </div>
    <footer className="stock-actions">
      <Link to={stockTaskHref("debate", {symbol, meta}, location, td.verified ? td.latest : undefined)} onClick={() => recordTool("debate", "drawer")}><Scale />多空辩论</Link>
      <Link to={stockTaskHref("research", {symbol, meta}, location, td.verified ? td.latest : undefined)} onClick={() => recordTool("research", "drawer")}><FileSearch />深度研究</Link>
      <button type="button" onClick={openFull} title={formatCombo("mod+enter")}><ArrowUpRight />完整个股页</button>
      {watching ? <Link to={watchHref(symbol)}><Check />查看自选</Link>
        : <button type="button" onClick={() => void addToWatch()} disabled={savingWatch}><Plus />{savingWatch ? "保存中…" : "加入自选"}</button>}
      {watchMsg && <span role="status" className={watching ? "sr-only" : "text-warn"}>{watchMsg}</span>}
    </footer>
  </>;
}
