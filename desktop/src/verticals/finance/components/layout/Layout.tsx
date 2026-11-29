import { LedgerBoundary } from "./LedgerBoundary";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigation, useNavigationType } from "react-router-dom";
import {
  Activity, Bell, BookOpenCheck, Flame, Gavel, Zap, CalendarDays, CandlestickChart, ChevronsLeft, ChevronsRight, Eye, EyeOff, FileText, FlaskConical, Home, LayoutGrid, Library, ListFilter, Menu, X, NotebookPen, Radar, Settings, Star, Swords, Thermometer, Wallet,
  Atom, BatteryCharging, BatteryFull, Bot, BrainCircuit, Cable, Car, CircuitBoard, ClipboardCheck, Cpu, Database, Dna, Glasses, History, MemoryStick, Microchip, Pickaxe, Pill, Plane, Rocket, Shield, UtilityPole,
  UsersRound, Search, type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AiPageProvider } from "../../../../core/ai/pageContext";
const WorkBuddyWorkspaceSetup = lazy(() => import("../WorkBuddySetup").then(m => ({ default: m.WorkBuddyWorkspaceSetup })));
const FinanceAiDock = lazy(() => import("@/components/ui/FinanceAiDock").then(m => ({ default: m.FinanceAiDock })));
const FinanceAiTrigger = lazy(() => import("@/components/ui/FinanceAiDock").then(m => ({ default: m.FinanceAiTrigger })));
import { TradingDayBar } from "../TradingDayBar";
import { DataStatusLight } from "../DataStatusLight";
import { CommandPalette } from "../CommandPalette";
import { GlobalHotkeys } from "../GlobalHotkeys";
import { StockDrawer } from "../StockDrawer";
import { TradingDayUrlSync } from "@/lib/tradingDay";
import { useShell } from "@/lib/shell";
import { formatCombo, isImeComposing } from "../../../../core/lib/hotkeys";
import { useAiDockState } from "../../../../core/ai/dockState";
import { ThemeSwitch } from "@/components/ui/ThemeSwitch";
import { WorkspaceJourney } from "../WorkspaceJourney";
import { WorkspaceNavigation } from "../WorkspaceNavigation";
import { UpdateBanner } from "./UpdateBanner";
import { useTheme } from "@/hooks/useTheme";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { storageGet, storageSet } from "@/lib/storage";
import { useAiRuntime } from "@/hooks/useAiRuntime";
import { aiConnectionLabel } from "@/lib/aiConnection";
import { useNotifyUnread } from "@/hooks/useNotifyUnread";
import { MOBILE_TABS, NAV_SECTIONS, isGroup, navPageOf, sectionHome as navSectionHome, withSectors, type NavIcon, type NavSection } from "@/lib/nav";
import sectorsData from "@/data/sectors.json";
import { BRAND_MARK, PRODUCT_NAME } from "@/lib/brand";
import brandLogo from "@/lib/askill-logo.png";

import { readWorkspaceContext, rememberWorkspace, workspaceHref } from "@/lib/workspaceContext";
import { WorkspaceScroll } from "@/lib/workspaceScroll";
import { WorkspaceContextScope } from "@/components/WorkspaceLink";
import { reviewNavigation } from "@/lib/reviewNavigation";

const ICONS: Record<NavIcon, LucideIcon> = {
  Home, Swords, Activity, Flame, Zap, Gavel, Radar, Thermometer, LayoutGrid, CandlestickChart, FlaskConical, ListFilter, Star, Wallet, CalendarDays, Bell, Library, FileText, NotebookPen, Settings, BookOpenCheck,
  History, ClipboardCheck, UsersRound,
  Bot, Cpu, MemoryStick, Cable, CircuitBoard, Microchip, BatteryFull, Plane, Car, Pill,
  UtilityPole, Shield, Atom, Rocket, Dna, Pickaxe, BrainCircuit, Glasses, BatteryCharging, Database,
};

/** 一级栏目的展开按钮：实心三角，收起时朝下（点开往下展开），展开后朝上（点它收回）。Simon 10-09：不要往右的箭头。 */
const Caret = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 10 10" aria-hidden="true" className={cn("h-2.5 w-2.5 transition-transform", open && "rotate-180")}>
    <path d="M1.5 3.25h7L5 7.5z" fill="currentColor" />
  </svg>
);

// 一级栏目的展开状态，按栏目名各存一个键。
// 🔴 键名带版本号（v3 = 2026-10 合并成两级之后）：旧版三个组（资讯雷达 / 产业信号 / 板块中心）的记忆不再适用。
//    没存过 = 跟着当前页走：当前页在这组里就展开，否则收起 —— 一打开先看到一层干净的总览。
const groupKey = (label: string) => `vr-nav3-${label}`;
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
  const sidebarDestination = (to: string) => {
    if (to === "/distillation") {
      const next = new URLSearchParams({view: "desk"});
      if (pathname === to) {
        const current = new URLSearchParams(search);
        for (const key of ["mentor", "date"]) {
          const value = current.get(key);
          if (value) next.set(key, value);
        }
      }
      return {to: to + "?" + next};
    }
    if (/^\/shortline(?:\/|$)/.test(pathname) && /^\/shortline(?:\/|$)/.test(to)) {
      if (pathname === to) return { to: pathname + search + hash, state, replace: true };
      return reviewNavigation(to, search, state);
    }
    return { to: workspaceHref(to, context) };
  };
  const navigation = useNavigation();
  const aiRuntime = useAiRuntime();
  useTheme(); // 确保主题 hook 在此挂载，把 data-theme / class 写到 <html>
  const privacy = usePrivacyMode();
  const navRef = useRef<HTMLElement | null>(null);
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
  /** 用户点过的展开 / 收起（没点过的组跟着当前页走） */
  const [openGroups, setOpenGroups] = useState<Record<string, boolean | undefined>>(() =>
    Object.fromEntries(SECTIONS.filter(isGroup).map((s) => {
      const v = storageGet(groupKey(s.label));
      return [s.label, v === "open" ? true : v === "closed" ? false : undefined];
    })));
  const here = navPageOf(pathname, SECTIONS);
  const isOpen = (s: NavSection) => openGroups[s.label] ?? here?.section === s;
  const toggleGroup = (s: NavSection) => {
    const next = !isOpen(s);
    setOpenGroups((prev) => ({ ...prev, [s.label]: next }));
    storageSet(groupKey(s.label), next ? "open" : "closed");
  };
  /** 侧栏收成图标时，点一级图标在旁边弹出它的二级栏目 */
  const [flyout, setFlyout] = useState<{ label: string; top: number } | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const flyoutOpener = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    storageSet("vr-sidebar", collapsed ? "collapsed" : "expanded");
  }, [collapsed]);

  // 品牌区、「接入 AI」和底部链接固定，导航本身会滚动。窗口偏矮、二级栏目又展开时，
  // 当前页可能刚好落在可视区外 —— 路由变化后把当前项拉回视野。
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
  useEffect(() => { setMobileOpen(false); setFlyout(null); }, [pathname]);
  // 弹出的二级栏目：打开时焦点进第一项；Escape 关掉并把焦点还给图标；点别处关掉
  useEffect(() => {
    if (!flyout) return;
    flyoutRef.current?.querySelector<HTMLElement>("a")?.focus();
    const key = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Escape") { e.preventDefault(); setFlyout(null); flyoutOpener.current?.focus(); }
    };
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!flyoutRef.current?.contains(t) && !flyoutOpener.current?.contains(t)) setFlyout(null);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("mousedown", down);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", down); };
  }, [flyout]);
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
  useEffect(() => { if (!compact) setFlyout(null); }, [compact]);
  const unread = useNotifyUnread();
  const openPalette = useShell((x) => x.openPalette);
  // AI 侧栏并排打开时顶栏变窄：状态灯只留灯和字，不显示时间
  const dockSide = useAiDockState((x) => x.open) && !mobile && typeof window !== "undefined" && window.innerWidth >= 1280;


  /** 选中一个目的页：关掉弹出的二级；手机上关抽屉并把焦点交给正文。展开 / 收起组不走这里，抽屉不关。 */
  const picked = () => {
    setFlyout(null);
    if (mobile) { setMobileOpen(false); requestAnimationFrame(() => mainRef.current?.focus()); }
  };
  const linkBase = "workspace-nav-link flex min-w-0 items-center text-sm transition-colors";
  const idle = "text-2 hover:bg-layer hover:text-1";

  const pageLinks = (s: NavSection) => s.pages.map(({ to, icon, label }) => {
    const PIcon = ICONS[icon];
    return <Link key={to} {...sidebarDestination(to)} aria-label={label} aria-current={here?.page.to === to ? "page" : undefined}
      onClick={picked}
      className={cn("workspace-nav-link flex items-center gap-2 px-2 py-1 text-xs", here?.page.to === to ? "font-medium" : "text-2 hover:bg-layer hover:text-1")}>
      <PIcon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} /><span>{label}</span>
    </Link>;
  });

  const renderSection = (s: NavSection) => {
    const Icon = ICONS[s.icon];
    const inSection = here?.section === s;
    if (!isGroup(s)) {
      const { to } = s.pages[0]!;
      return <Link key={s.label} {...sidebarDestination(to)} aria-label={s.label} aria-current={inSection ? "page" : undefined} title={compact ? s.label : undefined}
        onClick={e => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
          if (to === "/distillation" && pathname === to) mainRef.current?.scrollTo({top: 0});
          picked();
        }}
        className={cn(linkBase, compact ? "justify-center p-2" : "gap-2.5 px-2.5 py-1.5", inSection ? "font-medium" : idle)}>
        <span className="relative shrink-0"><Icon className="h-4 w-4" /></span>{!compact && <span>{s.label}</span>}
      </Link>;
    }
    if (compact) {
      return <button key={s.label} type="button" aria-label={`${s.label}（打开二级栏目）`} title={s.label}
        aria-haspopup="true" aria-expanded={flyout?.label === s.label}
        data-section-active={inSection ? "closed" : undefined}
        onClick={(e) => {
          if (flyout?.label === s.label) { setFlyout(null); return; }
          flyoutOpener.current = e.currentTarget;
          setFlyout({ label: s.label, top: e.currentTarget.getBoundingClientRect().top });
        }}
        className={cn(linkBase, "w-full justify-center p-2", inSection ? "font-medium" : idle)}>
        <span className="relative shrink-0"><Icon className="h-4 w-4" /></span>
      </button>;
    }
    const open = isOpen(s);
    return <div key={s.label}>
      <div className="flex items-center">
        {/* 一级文字进这组的总览页或第一个页面；旁边的三角只展开 / 收起，不跳页 */}
        <Link {...sidebarDestination(navSectionHome(s))} aria-label={s.label} onClick={() => {
          if (openGroups[s.label] === false && navSectionHome(s) === "/shortline") toggleGroup(s);
          picked();
        }}
          aria-current={s.overview && here?.page.to === s.overview.to ? "page" : undefined}
          data-section-active={inSection ? (open ? "open" : "closed") : undefined}
          className={cn(linkBase, "flex-1 gap-2.5 px-2.5 py-1.5", inSection ? "font-medium" : idle)}>
          <span className="relative shrink-0"><Icon className="h-4 w-4" /></span><span>{s.label}</span>
        </Link>
        <button type="button" aria-label={`${open ? "收起" : "展开"}${s.label}的二级栏目`} aria-expanded={open} onClick={() => toggleGroup(s)}
          className="rounded p-1.5 text-3 hover:bg-layer hover:text-1">
          <Caret open={open} />
        </button>
      </div>
      {open && <div className="mb-1 ml-4 mt-0.5 space-y-0.5 border-l border-line pl-2">{pageLinks(s)}</div>}
    </div>;
  };
  const flyoutSection = flyout ? SECTIONS.find((s) => s.label === flyout.label) ?? null : null;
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
      <a className="workspace-skip" href="#workspace-main" onClick={e => {
        e.preventDefault(); setMobileOpen(false);
        requestAnimationFrame(() => mainRef.current?.focus());
      }}>跳到内容</a>
      <div className="flex h-dvh overflow-hidden">
        {mobile && mobileOpen && <button className="fixed inset-0 z-40 bg-black/60" tabIndex={-1}
          aria-label="关闭导航遮罩" onClick={closeMobileNav} />}
        <aside ref={sidebarRef} aria-label="产品侧栏" className={cn(
          "workspace-sidebar z-50 flex shrink-0 flex-col",
          mobile ? (mobileOpen ? "fixed inset-y-0 left-0 w-[216px]" : "hidden") : compact ? "w-14" : "w-[216px]",
        )}>
          <div className={cn("border-b border-border", compact ? "p-3" : "px-4 py-3")}>
            <div className="flex items-center justify-between">
              <Link to="/" aria-label={`${PRODUCT_NAME} 首页`} className="flex items-center gap-2.5">
                <img src={brandLogo} alt="" width={28} height={28} className="size-7 shrink-0" />
                {!compact && <span className="workspace-brand text-base font-semibold tracking-wide">{BRAND_MARK[0]}{BRAND_MARK[1]}</span>}
              </Link>
              {mobile && <button aria-label="关闭导航" className="p-1" onClick={closeMobileNav}><X className="h-4 w-4" /></button>}
            </div>
            {!compact && <div data-ai-identity className="mt-1.5">
              <Link to="/settings" data-testid="ai-runtime-badge" title="查看或更改已保存的 AI 接入" className="flex min-w-0 items-center gap-1.5 text-micro text-3 hover:text-1">
                <span className="status-dot" style={{ background: `hsl(var(${aiRuntime.status === "ok" ? "--live" : "--offline"}))` }} aria-hidden="true" /><span className="truncate">{aiConnectionLabel(aiRuntime)}</span>
              </Link>
            </div>}
          </div>
          <nav ref={navRef} aria-label="工作台导航" className={cn("min-h-0 flex-1 space-y-0.5 overflow-auto py-2", compact ? "px-1.5" : "px-2")}>
            {MAIN_SECTIONS.map(renderSection)}
          </nav>
          {/* 设置固定在导航下方，不随导航滚动 */}
          <div className={cn("border-t border-border py-1.5", compact ? "px-1.5" : "px-2")}>{PINNED_SECTIONS.map(renderSection)}</div>
          {mobile && <div aria-label="显示设置" role="group" className="flex items-center gap-1 border-t border-line px-2 py-1.5">{displayToggles}
            {/* 手机顶栏只留标题、交易日和搜索；AI 入口在这里（以及搜索里的「打开 AI」） */}
            <span onClick={() => setMobileOpen(false)}><Suspense fallback={null}><FinanceAiTrigger /></Suspense></span>
            <span className="ml-auto"><DataStatusLight compact /></span></div>}
          {flyoutSection && compact && (
            <div ref={flyoutRef} role="group" aria-label={`${flyoutSection.label}的二级栏目`}
              style={{ top: Math.max(8, Math.min(flyout!.top, window.innerHeight - 48 * flyoutSection.pages.length - 56)) }}
              className="floating fixed left-[60px] z-50 max-h-[calc(100dvh-16px)] w-44 space-y-0.5 overflow-y-auto p-1.5">
              {flyoutSection.overview
                ? <Link to={flyoutSection.overview.to} onClick={picked} aria-current={here?.page.to === flyoutSection.overview.to ? "page" : undefined}
                    className="block rounded px-2 pb-1 text-micro font-medium text-3 hover:text-1">{flyoutSection.label}</Link>
                : <p className="px-2 pb-1 text-micro font-medium text-3">{flyoutSection.label}</p>}
              {pageLinks(flyoutSection)}
            </div>
          )}
          {/* 抖音、上游项目、GitHub 已移到 设置 → 关于；这里只留收起按钮 */}
          {!mobile && <div className={cn("flex border-t border-line", compact ? "justify-center p-1.5" : "justify-end px-2 py-1.5")}>
            <button onClick={() => setCollapsed(!collapsed)} aria-label={compact ? "展开侧栏" : "收起侧栏"} title={compact ? "展开侧栏" : "收起侧栏"}
              className="grid h-7 w-7 place-items-center rounded text-3 hover:bg-layer hover:text-1">
              {compact ? <ChevronsRight className="h-3.5 w-3.5" strokeWidth={1.75} /> : <ChevronsLeft className="h-3.5 w-3.5" strokeWidth={1.75} />}
            </button>
          </div>}
        </aside>
        <div inert={mobile && mobileOpen} className="flex min-w-0 flex-1 flex-col overflow-hidden">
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
              {mobile && <Suspense fallback={null}><FinanceAiTrigger /></Suspense>}
            </div>
            <div className="hidden shrink-0 items-center gap-1 whitespace-nowrap md:flex">
              <DataStatusLight compact={dockSide} />
              <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
              <Link to="/tasks" aria-current={pathname === "/tasks" ? "page" : undefined} aria-label="任务进度" title="任务进度" className="rounded p-1.5 text-muted-foreground hover:bg-muted"><Activity className="h-4 w-4"/></Link>
              <Link to="/inbox" aria-current={pathname === "/inbox" ? "page" : undefined} aria-label={`提醒${unread?`，${unread}条未读`:''}`} title="提醒" className="relative rounded p-1.5 text-muted-foreground hover:bg-muted"><Bell className="h-4 w-4"/>{unread>0&&<span className="status-dot absolute right-0.5 top-0.5 bg-accent"/>}</Link>
              {displayToggles}
              <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
              <Suspense fallback={null}><FinanceAiTrigger /></Suspense>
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
              {navigation.state !== "idle" && <p role="status" className="mb-3 text-sm text-muted-foreground">正在打开页面…</p>}
              {workBuddyHandoff && <Suspense fallback={null}><WorkBuddyWorkspaceSetup key={workBuddyHandoff} id={workBuddyHandoff} /></Suspense>}
              <LedgerBoundary pathname={pathname}><Outlet /></LedgerBoundary>
            </div>
          </main>
          {mobile && <nav aria-label="底部导航" className="mobile-tabbar grid shrink-0 grid-cols-5 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)]">
            {MOBILE_TABS.map((t) => {
              const Icon = ICONS[t.icon];
              const active = here?.section.label === t.section;
              return <Link key={t.to} {...sidebarDestination(t.to)} aria-current={active ? "page" : undefined}
                className={cn("relative flex h-14 flex-col items-center justify-center gap-0.5 text-micro", active ? "text-1" : "text-3")}>
                {active && <span aria-hidden="true" className="absolute inset-x-6 top-0 h-0.5 bg-accent" />}
                <Icon className="h-5 w-5" strokeWidth={1.75} />{t.label}
              </Link>;
            })}
          </nav>}
        </div>
        <div inert={mobile && mobileOpen} className="flex h-full shrink-0">{pathname !== "/" && <Suspense fallback={null}><FinanceAiDock /></Suspense>}</div>
      </div>
    </AiPageProvider></WorkspaceContextScope.Provider>
  );
}
