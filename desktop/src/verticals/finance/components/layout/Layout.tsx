import { LedgerBoundary } from "./LedgerBoundary";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigation, useNavigationType } from "react-router-dom";
import {
  Activity, Bell, BookOpenCheck, Flame, Gavel, Zap, CalendarDays, CandlestickChart, Eye, EyeOff, Network, FileText, FlaskConical, Home, LayoutGrid, Library, ListFilter, Menu, NotebookPen, Radar, Settings, Star, Swords, Thermometer, Wallet,
  Atom, BatteryCharging, BatteryFull, Bot, BrainCircuit, Cable, Car, CircuitBoard, ClipboardCheck, Cpu, Database, Dna, Glasses, History, MemoryStick, Microchip, Pickaxe, Pill, Plane, Rocket, Shield, UtilityPole,
  UsersRound, Search, MessageCircle, type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AiPageProvider } from "../../../../core/ai/pageContext";
import { AiDockGate, AiDockTrigger, AiDockWaiting } from "../../../../core/ai/AiDockEntry";
import { preloadable } from "../../../../core/lib/preloadable";
import { QuietBoundary } from "../ui/QuietBoundary";
// 专属盯盘的全站提醒卡片：首屏不带它的代码
const PersonalAlerts = lazy(() => import("../../shortline/personal/PersonalAlerts").then(m => ({ default: m.PersonalAlerts })));
const WorkBuddyWorkspaceSetup = lazy(() => import("../WorkBuddySetup").then(m => ({ default: m.WorkBuddyWorkspaceSetup })));
const FinanceAiDock = preloadable(() => import("@/components/ui/FinanceAiDock").then(m => m.FinanceAiDock));
import { TradingDayBar } from "../TradingDayBar";
import { DataStatusLight } from "../DataStatusLight";
import { CommandPalette } from "../CommandPalette";
import { GlobalHotkeys } from "../GlobalHotkeys";
import { ToolHost, ToolLauncher } from "../ToolLauncher";
import { useStockDrawer, useDrawerReplayAt } from "@/lib/stockDrawer";
import { StockDrawer } from "../StockDrawer";
import { TradingDayUrlSync } from "@/lib/tradingDay";
import { useShell } from "@/lib/shell";
import { formatCombo, isImeComposing } from "../../../../core/lib/hotkeys";
import { useAiDockState } from "../../../../core/ai/dockState";
import { ThemeSwitch } from "@/components/ui/ThemeSwitch";
import { ContactAuthorButton } from "@/components/ui/ContactAuthor";
import { WorkspaceJourney } from "../WorkspaceJourney";
import { WorkspaceNavigation } from "../WorkspaceNavigation";
import { UpdateBanner } from "./UpdateBanner";
import { useTheme } from "@/hooks/useTheme";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { storageGet, storageSet } from "@/lib/storage";
import { useAiRuntime } from "@/hooks/useAiRuntime";
import { aiConnectionLabel } from "@/lib/aiConnection";
import { useNotifyUnread } from "@/hooks/useNotifyUnread";
import { MOBILE_TABS, NAV_SECTIONS, navPageOf, sectionHome as navSectionHome, withSectors, type NavIcon, type NavSection } from "@/lib/nav";
import sectorsData from "@/data/sectors.json";
import { PRODUCT_NAME } from "@/lib/brand";
import { BrandMark } from "../ui/BrandMark";
import { useQueryClient } from "@tanstack/react-query";
import { prefetchTacticsView } from "../../tactics/tacticsViewQuery";
import { NavGlyph, NavGlyphDefs, PAGE_GLYPH, SECTION_GLYPH } from "./NavGlyph";
const PanelStatus = lazy(() => import("./SidebarDock").then(m => ({ default: m.PanelStatus })));
const PanelDock = lazy(() => import("./SidebarDock").then(m => ({ default: m.PanelDock })));

import { readWorkspaceContext, rememberWorkspace, workspaceHref } from "@/lib/workspaceContext";
import { WorkspaceScroll } from "@/lib/workspaceScroll";
import { WorkspaceContextScope } from "@/components/WorkspaceLink";
import { reviewNavigation } from "@/lib/reviewNavigation";
import { coolPage, prefetchNeighbors, prefetchPage, warmPage } from "@/lib/pagePrefetch";
import "@/lib/pagePrefetchTable";

const ICONS: Record<NavIcon, LucideIcon> = {
  Home, Swords, Activity, Flame, Zap, Gavel, Radar, Thermometer, LayoutGrid, CandlestickChart, FlaskConical, ListFilter, Star, Wallet, CalendarDays, Bell, Library, FileText, NotebookPen, Settings, BookOpenCheck,
  History, ClipboardCheck, UsersRound, Network,
  Bot, Cpu, MemoryStick, Cable, CircuitBoard, Microchip, BatteryFull, Plane, Car, Pill,
  UtilityPole, Shield, Atom, Rocket, Dna, Pickaxe, BrainCircuit, Glasses, BatteryCharging, Database,
};

// 产业研究的二级接上各板块（名单和图标就是产业研究页读的那份）
const SECTIONS = withSectors(NAV_SECTIONS, sectorsData.sectors);
const MAIN_SECTIONS = SECTIONS.filter((s) => !s.pinned);
const PINNED_SECTIONS = SECTIONS.filter((s) => s.pinned);

export function Layout() {
  const [density, setDensity] = useState(() => storageGet("Askill-table-density") === "comfortable" ? "comfortable" : "compact");
  const { pathname, search, hash, key, state } = useLocation();
  const incomingHandoff = /^#workbuddy=([a-f0-9-]{36})$/.exec(hash)?.[1];
  const [workBuddyHandoff, setWorkBuddyHandoff] = useState(incomingHandoff);
  useEffect(() => { if (incomingHandoff) setWorkBuddyHandoff(incomingHandoff); }, [incomingHandoff]);
  const navigationType = useNavigationType();
  const [context, setContext] = useState(() => readWorkspaceContext(storageGet("Askill-workspace-context")));
  useEffect(() => {
    setContext(previous => {
      const next = rememberWorkspace(previous, pathname, search);
      storageSet("Askill-workspace-context", JSON.stringify(next));
      return next;
    });
  }, [pathname, search]);
  const visibleSymbol = useStockDrawer(s => s.current?.symbol);
  const replay = useDrawerReplayAt(s => !!s.at);
  const sidebarDestination = (to: string) => {
    if (to === "/workbench" && visibleSymbol && !replay) return { to: workspaceHref(to, {symbol: visibleSymbol}) };
    // 游资：从侧栏进去不带任何参数，由页面自己定看谁（上次选的 → 当天已看盘的第一位）和默认栏目「今天怎么看」
    if (to === "/distillation") return { to };
    if (/^\/shortline(?:\/|$)/.test(pathname) && /^\/shortline(?:\/|$)/.test(to)) {
      if (pathname === to) return { to: pathname + search + hash, state, replace: true };
      return reviewNavigation(to, search, state);
    }
    return { to: workspaceHref(to, context) };
  };
  const navigation = useNavigation();
  const client = useQueryClient();
  /** 导航入口：鼠标停 120ms 先取那一页的代码和公开读数；手指按下就取（手机没有悬停） */
  const prefetchProps = (to: string) => ({
    onMouseEnter: () => warmPage(client, to), onMouseLeave: coolPage, onFocus: () => warmPage(client, to), onBlur: coolPage,
    onTouchStart: () => { prefetchPage(client, to); },
  });
  // 进了一页：空闲时顺手预取它的邻居（进复盘取题材、历史与统计）
  useEffect(() => { prefetchNeighbors(client, pathname); }, [client, pathname]);
  const aiRuntime = useAiRuntime();
  useTheme(); // 确保主题 hook 在此挂载，把 data-theme / class 写到 <html>
  const privacy = usePrivacyMode();
  const navRef = useRef<HTMLDivElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLButtonElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const scrollController = useRef<WorkspaceScroll | null>(null);
  useLayoutEffect(() => {
    const main = mainRef.current;
    const content = main?.querySelector<HTMLElement>(".workspace-content");
    if (!main || !content) return;
    if (!scrollController.current) {
      scrollController.current = new WorkspaceScroll(pathname, key, main, {
        observe: callback => { const observer = new ResizeObserver(callback); observer.observe(content); return () => observer.disconnect(); },
        later: (callback, ms) => { const timer = window.setTimeout(callback, ms); return () => window.clearTimeout(timer); },
      });
    } else if (scrollController.current.navigate(pathname, key, navigationType)) {
      main.focus({ preventScroll: true });
    }
  }, [pathname, key, navigationType]);
  useEffect(() => () => { scrollController.current?.dispose(); scrollController.current = null; }, []);
  const [mobile, setMobile] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches);
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeMobileNav = () => {
    setMobileOpen(false);
    // The opener is inert until React commits the closed state.
    requestAnimationFrame(() => menuRef.current?.focus());
  };
  const [collapsed, setCollapsed] = useState(() => storageGet("vr-sidebar") === "collapsed");
  const here = navPageOf(pathname, SECTIONS);
  // 面板跟着当前页所在的栏目；不属于任何栏目的页（提醒、任务中心）沿用上一个栏目
  const [lastSection, setLastSection] = useState<NavSection>(() => here?.section ?? MAIN_SECTIONS[0]!);
  useEffect(() => { if (here) setLastSection(here.section); }, [here?.section]);
  const current = here?.section ?? lastSection;
  /** 收起面板后，悬停或聚焦图标时浮出来看一眼的栏目 */
  const [peek, setPeek] = useState<NavSection | null>(null);

  useEffect(() => {
    storageSet("vr-sidebar", collapsed ? "collapsed" : "expanded");
  }, [collapsed]);

  // 面板里的页面列表和随手看会滚动。窗口偏矮时当前页可能落在可视区外 —— 路由变化后把当前项拉回视野。
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !active) return;
    const n = nav.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    const breathingRoom = 8;
    if (a.top < n.top + breathingRoom) nav.scrollTop -= n.top + breathingRoom - a.top;
    if (a.bottom > n.bottom - breathingRoom) nav.scrollTop += a.bottom - (n.bottom - breathingRoom);
  }, [pathname, collapsed]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const update = () => {
      setMobile(query.matches);
      setMobileOpen(false);
      if (query.matches && sidebarRef.current?.contains(document.activeElement)) {
        requestAnimationFrame(() => menuRef.current?.focus());
      }
    };
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => { setMobileOpen(false); setPeek(null); }, [pathname]);
  // 浮出的面板：Escape 关掉
  useEffect(() => {
    if (!peek) return;
    const key = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Escape") { e.preventDefault(); setPeek(null); }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [peek]);
  useEffect(() => {
    if (!mobileOpen || !mobile) return;
    sidebarRef.current?.querySelector<HTMLElement>("a,button")?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") { event.preventDefault(); closeMobileNav(); }
      if (event.key !== "Tab") return;
      const items = [...(sidebarRef.current?.querySelectorAll<HTMLElement>("a,button:not(:disabled)") ?? [])];
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [mobile, mobileOpen]);
  const compact = collapsed && !mobile;
  useEffect(() => { if (!compact) setPeek(null); }, [compact]);
  /** 面板这会儿显示哪个栏目：展开时是当前栏目；收起时只有浮出来的那个 */
  const shown = compact ? peek : current;
  const unread = useNotifyUnread();
  const openPalette = useShell((x) => x.openPalette);
  // AI 侧栏并排打开时顶栏变窄：状态灯只留灯和字，不显示时间
  const dockSide = useAiDockState((x) => x.open) && !mobile && typeof window !== "undefined" && window.innerWidth >= 1280;


  /** 选中一个目的页：收起浮出的面板；手机上关抽屉并把焦点交给正文 */
  const picked = () => {
    setPeek(null);
    if (mobile) { setMobileOpen(false); requestAnimationFrame(() => mainRef.current?.focus()); }
  };

  /** 图标栏的一项：图标 + 栏目名，点它进这个栏目的首页；收起面板时悬停 / 聚焦就浮出这个栏目的面板 */
  const railItem = (s: NavSection) => {
    const on = current === s;
    return <Link key={s.label} {...sidebarDestination(navSectionHome(s))} aria-label={s.label} title={s.label}
      aria-current={on ? "true" : undefined} data-on={on || undefined}
      onMouseEnter={() => { if (compact) setPeek(s); warmPage(client, navSectionHome(s)); }} onMouseLeave={coolPage}
      onFocus={() => { if (compact) setPeek(s); warmPage(client, navSectionHome(s)); }} onBlur={coolPage}
      onTouchStart={() => { prefetchPage(client, navSectionHome(s)); }}
      onPointerEnter={() => { if (navSectionHome(s).startsWith("/modes")) prefetchTacticsView(client); }}
      onClick={e => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        if (navSectionHome(s) === "/distillation" && pathname === "/distillation") mainRef.current?.scrollTo({ top: 0 });
        picked();
      }}
      className="sb-rb">
      <span className="sb-tile"><NavGlyph name={SECTION_GLYPH[s.label] ?? "board"} /></span><span className="sb-lb">{s.label}</span>
    </Link>;
  };

  const pageLinks = (s: NavSection) => s.pages.map(({ to, label }) => (
    <Link key={to} {...sidebarDestination(to)} {...prefetchProps(to)} aria-label={label} aria-current={here?.page.to === to ? "page" : undefined}
      onClick={picked} className="workspace-nav-link sb-pg">
      <NavGlyph name={PAGE_GLYPH[to] ?? SECTION_GLYPH[s.label] ?? "board"} size={16} /><span className="truncate">{label}</span>
    </Link>
  ));

  /** 密度、隐私、主题：桌面在顶栏，手机收进侧栏抽屉底部（顶栏只留标题、交易日和搜索） */
  const displayToggles = <>
    <button type="button" aria-label={density === "compact" ? "切换为舒适表格" : "切换为紧凑表格"} title={density === "compact" ? "当前：紧凑行情表" : "当前：舒适行情表"}
      onClick={() => { const next = density === "compact" ? "comfortable" : "compact"; setDensity(next); storageSet("Askill-table-density", next); }} className="rounded p-1.5 text-muted-foreground hover:bg-muted"><ListFilter className="h-3.5 w-3.5" /></button>
    <button onClick={privacy.toggle} aria-pressed={privacy.on}
      aria-label={privacy.on ? "关闭隐私模式" : "打开隐私模式"}
      title={privacy.on
        ? "隐私模式已打开：金额、股数显示成 ••••。点一下或按 . 恢复显示"
        : "隐私模式（快捷键 .）：录屏、截图前打开，金额和股数显示成 ••••，百分比照常。只遮屏幕显示，不影响计算和发给 AI 的内容；对话按措辞识别，个别说法可能遮不到"}
      className={cn("rounded p-1.5 hover:bg-muted", privacy.on ? "text-1" : "text-muted-foreground hover:text-foreground")}>
      {privacy.on ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
    </button>
    <ThemeSwitch />
  </>;

  return (
    <WorkspaceContextScope.Provider value={context}><AiPageProvider>
      <TradingDayUrlSync />
      <GlobalHotkeys />
      <CommandPalette />
      <StockDrawer />
      <QuietBoundary name="专属盯盘提醒"><Suspense fallback={null}><PersonalAlerts mobile={mobile} /></Suspense></QuietBoundary>
      <ToolHost />
      {/* biome-ignore lint/a11y/useValidAnchor: 跳到正文的链接，href 留给不跑脚本时用，点击时改为移动焦点 */}
      <a className="workspace-skip" href="#workspace-main" onClick={e => {
        e.preventDefault(); setMobileOpen(false);
        requestAnimationFrame(() => mainRef.current?.focus());
      }}>跳到内容</a>
      {/* has-mobile-tabbar：告诉 AI 半屏抽屉底部导航有多高，抽屉停在它上面，不盖住底部 Tab */}
      <div data-panel={(!!shown && !compact) || undefined} className={cn("workspace-shell flex h-dvh overflow-hidden", mobile && "has-mobile-tabbar")}>
        {mobile && mobileOpen && <button className="fixed inset-0 z-40 bg-black/60" tabIndex={-1}
          aria-label="关闭导航遮罩" onClick={closeMobileNav} />}
        <aside ref={sidebarRef} aria-label="产品侧栏" data-collapsed={compact || undefined} data-peek={(compact && !!peek) || undefined}
          onMouseLeave={() => { if (compact) setPeek(null); }}
          className={cn("workspace-sidebar z-50 flex shrink-0", mobile && (mobileOpen ? "fixed inset-y-0 left-0" : "hidden"))}>
          <NavGlyphDefs />
          <nav aria-label="工作台导航" className="sb-rail">
            <Link to="/" aria-label={`${PRODUCT_NAME} 首页`} title={PRODUCT_NAME} className="sb-logo" onClick={picked}><BrandMark size={20} /></Link>
            {MAIN_SECTIONS.map(railItem)}
            <span className="sb-sp" />
            {compact && <button type="button" onClick={() => setCollapsed(false)} aria-label="展开侧栏" title="展开侧栏" className="sb-rib">
              <NavGlyph name="panel" size={18} />
            </button>}
            {/* 联系作者：放在设置上面，和「设置」「AI」一样是常驻的全局入口 */}
            <ContactAuthorButton className="sb-rb">
              <span className="sb-tile"><MessageCircle className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" /></span>
              <span className="sb-lb">联系作者</span>
            </ContactAuthorButton>
            {PINNED_SECTIONS.map(railItem)}
            <Link to="/settings" data-ai-identity data-testid="ai-runtime-badge" onClick={picked}
              aria-label={`AI 接入：${aiConnectionLabel(aiRuntime)}`} title={`${aiConnectionLabel(aiRuntime)} · 查看或更改已保存的 AI 接入`}
              data-status={aiRuntime.status === "ok" ? "ok" : "off"} className="sb-ai">AI</Link>
          </nav>
          {shown && <div key={shown.label} role="group" aria-label={`${shown.label}栏目`} className="sb-panel">
            <div className="sb-ph">
              <h2>{shown.label}</h2>
              {!mobile && <button type="button" onClick={() => { setCollapsed(!compact); setPeek(null); }}
                aria-label={compact ? "固定侧栏面板" : "收起侧栏"} title={compact ? "固定面板" : "收起面板"} className="sb-icon-btn">
                <NavGlyph name="panel" size={16} />
              </button>}
              {mobile && <button type="button" aria-label="关闭导航" className="sb-icon-btn" onClick={closeMobileNav}><NavGlyph name="close" size={16} /></button>}
            </div>
            <Suspense fallback={<p className="sb-sub">&nbsp;</p>}><PanelStatus section={shown.label} /></Suspense>
            <div ref={navRef} className="sb-scroll">
              <div aria-label={`${shown.label}的页面`} role="group" className="sb-pages">{pageLinks(shown)}</div>
              <Suspense fallback={null}><PanelDock section={shown.label} onPick={picked} /></Suspense>
            </div>
            {mobile
              ? <div aria-label="显示设置" role="group" className="sb-pf flex items-center gap-1">{displayToggles}
                  {/* 手机顶栏只留标题、交易日和搜索；AI 入口在这里（以及搜索里的「打开 AI」） */}
                  <span onClick={() => setMobileOpen(false)}><AiDockTrigger label="AI" onIntent={() => void FinanceAiDock.preload()} /></span>
                  <span className="ml-auto whitespace-nowrap"><DataStatusLight compact /></span></div>
              : <button type="button" onClick={() => openPalette("")} className="sb-pf sb-search" aria-keyshortcuts="Meta+K Control+K">
                  <NavGlyph name="search" size={14} /><span>搜索</span><kbd>{formatCombo("mod+k")}</kbd>
                </button>}
          </div>}
        </aside>
        <div inert={mobile && mobileOpen} className="workspace-frame flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="workspace-topbar flex h-11 shrink-0 items-center justify-between gap-3 px-3 md:px-4">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <button ref={menuRef} aria-label="打开导航" onClick={() => setMobileOpen(true)} className="p-1 md:hidden"><Menu className="h-4 w-4" /></button>
              <span className="truncate font-medium text-1 md:hidden">{here?.page.label ?? here?.section.label ?? "工作台"}</span>
              {/* ⌘K 搜索框：点它或直接敲代码都进命令面板 */}
              <button type="button" onClick={() => openPalette("")} aria-label="搜索代码、名称、拼音、页面或命令" aria-keyshortcuts="Meta+K Control+K"
                className="hidden h-7 w-36 min-w-0 shrink items-center gap-2 rounded bg-layer px-2 text-caption text-3 hover:text-2 md:flex xl:w-56">
                <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 truncate text-left">代码 / 名称 / 拼音</span>
                <kbd className="font-sans text-micro">{formatCombo("mod+k")}</kbd>
              </button>
              <span className="hidden h-4 w-px bg-line md:block" aria-hidden="true" />
              <div className="hidden shrink-0 whitespace-nowrap md:block"><TradingDayBar /></div>
            </div>
            <div className="flex items-center gap-1 md:hidden">
              <TradingDayBar compact />
              <button type="button" onClick={() => openPalette("")} aria-label="搜索" className="grid h-8 w-8 place-items-center rounded text-2 hover:bg-layer"><Search className="h-4 w-4" strokeWidth={1.75} /></button>
              {/* 手机上的 AI 入口：放在顶栏里随文档流排，不浮在内容上（以前浮动的按钮会压住吸顶的章节导航） */}
              {mobile && <ToolLauncher />}
            </div>
            <div className="hidden shrink-0 items-center gap-1 whitespace-nowrap md:flex">
              <DataStatusLight compact={dockSide} />
              <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
              <Link to="/tasks" aria-current={pathname === "/tasks" || pathname === "/notes" ? "page" : undefined} aria-label="任务中心" title="任务中心" className="rounded p-1.5 text-muted-foreground hover:bg-muted"><Activity className="h-4 w-4"/></Link>
              <Link to="/inbox" aria-current={pathname === "/inbox" ? "page" : undefined} aria-label={`提醒${unread?`，${unread}条未读`:''}`} title="提醒" className="relative rounded p-1.5 text-muted-foreground hover:bg-muted"><Bell className="h-4 w-4"/>{unread>0&&<span className="status-dot absolute right-0.5 top-0.5 bg-accent"/>}</Link>
              {displayToggles}
              <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
              <ToolLauncher />
            </div>
          </header>
          <WorkspaceNavigation />
          <UpdateBanner />
          <main onScroll={() => scrollController.current?.onScroll()}
            onWheel={() => scrollController.current?.cancel()}
            onTouchStart={() => scrollController.current?.cancel()}
            onPointerDown={() => scrollController.current?.cancel()}
            onKeyDown={e => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) scrollController.current?.cancel(); }} data-density={density} ref={mainRef} id="workspace-main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto">
            <div className="workspace-content" aria-busy={navigation.state !== "idle"}>
              {!pathname.startsWith("/shortline") && <WorkspaceJourney />}
              <NavPending busy={navigation.state !== "idle"} />
              {workBuddyHandoff && <Suspense fallback={null}><WorkBuddyWorkspaceSetup key={workBuddyHandoff} id={workBuddyHandoff} /></Suspense>}
              <LedgerBoundary pathname={pathname}><Outlet /></LedgerBoundary>
            </div>
          </main>
          {mobile && <nav aria-label="底部导航" className="mobile-tabbar grid shrink-0 grid-cols-5 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)]">
            {MOBILE_TABS.map((t) => {
              const Icon = ICONS[t.icon];
              const active = here?.section.label === t.section;
              return <Link key={t.to} {...sidebarDestination(t.to)} {...prefetchProps(t.to)} aria-current={active ? "page" : undefined}
                className={cn("relative flex h-14 flex-col items-center justify-center gap-0.5 text-micro", active ? "text-1" : "text-3")}>
                {active && <span aria-hidden="true" className="absolute inset-x-6 top-0 h-0.5 bg-accent" />}
                <Icon className="h-5 w-5" strokeWidth={1.75} />{t.label}
              </Link>;
            })}
          </nav>}
        </div>
        <div inert={mobile && mobileOpen} className="flex h-full shrink-0">{pathname !== "/" && <AiDockGate><FinanceAiDock fallback={<AiDockWaiting />} failed={<AiDockWaiting failed />} /></AiDockGate>}</div>
      </div>
    </AiPageProvider></WorkspaceContextScope.Provider>
  );
}

/**
 * 换页时的提示：300ms 内打开的不提示（不闪一下）；再久就在内容区顶上画一条细进度线，不推开下面的内容。
 * 文字留给读屏。
 */
function NavPending({ busy }: { busy: boolean }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!busy) { setShown(false); return; }
    const t = window.setTimeout(() => setShown(true), 300);
    return () => window.clearTimeout(t);
  }, [busy]);
  if (!busy) return null;
  return <div role="status" className="nav-pending" data-shown={shown || undefined}><span className="sr-only">正在打开页面…</span></div>;
}
