/** Askill navigation: daily workflow first; existing route URLs stay compatible. */
export const NAV_ICONS = [
  "Home", "Swords", "Activity", "Flame", "Zap", "Gavel", "Radar", "Thermometer", "LayoutGrid", "CandlestickChart",
  "FlaskConical", "ListFilter", "Star", "Wallet", "CalendarDays", "Bell", "Library", "FileText", "NotebookPen", "Settings", "BookOpenCheck",
  "History", "ClipboardCheck", "UsersRound", "Network",
  // 各板块（sectors.json 的 icon 字段）
  "Bot", "Cpu", "MemoryStick", "Cable", "CircuitBoard", "Microchip", "BatteryFull", "Plane", "Car", "Pill",
  "UtilityPole", "Shield", "Atom", "Rocket", "Dna", "Pickaxe", "BrainCircuit", "Glasses", "BatteryCharging", "Database",
] as const;
export type NavIcon = (typeof NAV_ICONS)[number];
export const isNavIcon = (x: unknown): x is NavIcon => typeof x === "string" && (NAV_ICONS as readonly string[]).includes(x);

export interface NavPage { to: string; label: string; icon: NavIcon; activePaths?: readonly string[] }
export interface NavSection {
  /** 一级栏目名；同时是展开状态的存储键的一部分 */
  label: string;
  icon: NavIcon;
  pages: NavPage[];
  related?: NavPage[];
  /** 一级文字进的总览页，不在二级里列（产业研究：点它看全部板块一览，二级直接是各板块） */
  overview?: NavPage;
  /** 二级在 pages 之后接着列各板块（产业研究） */
  listsSectors?: true;
  /** 固定在侧栏底部（接入 AI） */
  pinned?: true;
}

const page=(to:string,label:string,icon:NavIcon):NavPage=>({to,label,icon});
/**
 * 一级栏目按交易日节奏排（2026-11 体验重构）：今日 → 复盘 → 模式 → 个股 → 研究 → 游资 → 我的，设置固定在底部。
 * 2026-12 导航统一（各线合页之后）：
 * - 今日：竞价与盘中是盯盘的回看（同一个组件）；今日速览（原随身看板，/companion）是手机上看一眼的页面，
 *   手机底部「今日」进它，桌面侧栏不列（盯盘已经是那一屏的完整版），⌘K 能搜到。
 * - 复盘：市场解读删掉、次日验证并进日报，都高亮「AI 解读」；近 5 天 / 情绪历史 / 涨停样本 / 结构变化合成「历史与统计」一页。
 * - 今日：事件日历（题材催化、宏观要事）跟市场资讯放在一起（2026-12-22 从「我的」挪来）。
 * - 我的（2026-12-22 整合）：我的票、提醒（收到的 / 我设的）、交易记录（记录 / 分析）、守规矩了吗。
 * - 个股：行情、深度研究、多空辩论是同一个个股页的栏目，侧栏只列一项。
 * - 模式：内置模式和我的模式，每个看今天的计划、实跑战绩和规矩；战法库、规则编辑器收在「高级」（/modes/advanced）。
 * - 研究：产业链、用对话验证想法的 AI 回测、资料库。
 * - activePaths：不在侧栏单列、但打开时高亮这一项的地址（旧地址、同页的另一个入口）。
 * - related：不在侧栏列出、但属于这个栏目的页面（侧栏照样高亮所属栏目；⌘K 里能搜到）。
 */
export const NAV_SECTIONS: NavSection[] = [
  { label: '今日', icon: 'Zap', pages: [
    { ...page('/watch','盯盘','Activity'), activePaths: ['/watch/intraday'] },
    page('/watch/personal','专属盯盘','Radar'),
    page('/intel','市场资讯','Radar'),
    page('/calendar','事件日历','CalendarDays'),
  ], related: [page('/','今日','Activity'), page('/watch/intraday','盯盘回看','Gavel'), page('/companion','今日速览','LayoutGrid')] },
  { label: '复盘', icon: 'Flame', pages: [
    { ...page('/shortline','盘面','Flame'), activePaths: ['/daily-review'] },
    page('/shortline/themes','题材','LayoutGrid'),
    { ...page('/shortline/review','AI 解读','FileText'), activePaths: ['/shortline/verify', '/shortline/weekreview'] },
    { ...page('/shortline/history','历史与统计','History'), activePaths: ['/shortline/weekly', '/shortline/samples', '/shortline/structure'] },
  ] },
  { label: '模式', icon: 'Swords', pages: [
    { ...page('/modes','模式','Swords'), activePaths: ['/candidates'] },
  ] },
  { label: '个股', icon: 'CandlestickChart', pages: [
    { ...page('/workbench','个股','CandlestickChart'), activePaths: ['/s', '/research', '/debate'] },
  ] },
  { label: '研究', icon: 'Network', pages: [
    { ...page('/sectors','产业链','Network'), activePaths: ['/signals'] },
    page('/backtest','AI 回测','FlaskConical'),
    { ...page('/my-reports','资料库','Database'), activePaths: ['/notes'] },
  ] },
  { label: '游资', icon: 'UsersRound', pages: [
    page('/distillation','游资','BookOpenCheck'), page('/player-analysis','选手','UsersRound'),
  ] },
  { label: '我的', icon: 'Star', pages: [
    { ...page('/my-stocks','我的票','Star'), activePaths: ['/watchlist', '/portfolio'] },
    { ...page('/observations','提醒','Bell'), activePaths: ['/inbox'] },
    page('/journal','交易记录','NotebookPen'),
    page('/journal/plans','守规矩了吗','ClipboardCheck'),
  ] },
  { label: '设置', icon: 'Settings', pages: [page('/settings','设置','Settings')], pinned: true },
];

/** 打开高级里的战法、预设（工作台的链接都写成 /modes?…，落到 /modes/advanced）；已在高级里时沿用当前模式、分页和日期，避免重复触发先前的编辑和模拟操作。 */
export function modeDeckHref(location: { pathname: string; search: string }, target: string): string {
  if (!target.startsWith("/modes?")) return target;
  const next = new URLSearchParams(target.slice("/modes?".length));
  if (location.pathname === "/modes/advanced") {
    const current = new URLSearchParams(location.search);
    for (const key of ["m", "pane", "date"]) {
      const value = current.get(key);
      if (value && !next.has(key)) next.set(key, value);
    }
    if (current.get("workspace") === "tactics") next.set("workspace", "tactics");
  }
  return "/modes/advanced?" + next;
}

/** 手机底部 5 个 Tab：其余页面（研究、游资）从侧栏抽屉（二级导航）或搜索进 */
export const MOBILE_TABS: { label: string; to: string; icon: NavIcon; section: string }[] = [
  { label: '今日', to: '/companion', icon: 'Zap', section: '今日' },
  { label: '复盘', to: '/shortline', icon: 'Flame', section: '复盘' },
  { label: '模式', to: '/modes', icon: 'Swords', section: '模式' },
  { label: '个股', to: '/workbench', icon: 'CandlestickChart', section: '个股' },
  { label: '我的', to: '/my-stocks', icon: 'Star', section: '我的' },
];

/** 有二级栏目的一级（展开 / 收起、收起侧栏时弹出二级） */
export const isGroup = (s: NavSection) => s.pages.length > 1 || !!s.listsSectors;

/** 一级文字点进去的页面：有总览页进总览，否则进第一个二级 */
export const sectionHome = (s: NavSection) => (s.overview ?? s.pages[0]!).to;
/** 一级栏目下所有能认出来的页面（总览页 + 二级） */
export const sectionPages = (s: NavSection) => [...(s.overview ? [s.overview, ...s.pages] : s.pages), ...(s.related??[])];

/** 侧栏里一个板块：地址里的 key、名字、图标（sectors.json 里写的；不认识的名字用格子图标） */
export interface SectorLink { key: string; label: string; icon?: string }

/** 把各板块按名单顺序接到产业研究的二级里；其他栏目原样返回 */
export function withSectors(sections: NavSection[], sectors: readonly SectorLink[]): NavSection[] {
  return sections.map((s) => s.listsSectors
    ? { ...s, pages: [...s.pages, ...sectors.map((x): NavPage => ({ to: `/sectors/${x.key}`, label: x.label, icon: isNavIcon(x.icon) ? x.icon : "LayoutGrid" }))] }
    : s);
}

/**
 * 这个地址属于哪个页面：本身或它下面的子路径（/intel/news 算市场资讯）。首页只认 "/" 本身。
 * 几个都对得上时取地址最长的那个：接了板块以后 /sectors/humanoid 算「人形机器人」，不算产业研究总览。
 */
export function navPageOf(pathname: string, sections: NavSection[] = NAV_SECTIONS): { section: NavSection; page: NavPage } | null {
  let best: { section: NavSection; page: NavPage } | null = null;
  let bestLength = 0;
  for (const section of sections) {
    for (const page of sectionPages(section)) {
      for (const path of [page.to, ...(page.activePaths ?? [])]) {
        if (path.length > bestLength && (pathname === path || (path !== "/" && pathname.startsWith(`${path}/`)))) {
          best = { section, page };
          bestLength = path.length;
        }
      }
    }
  }
  return best;
}

/** 顶栏显示的当前位置 */
export const navTitle = (pathname: string, sections: NavSection[] = NAV_SECTIONS) => navPageOf(pathname, sections)?.page.label ?? "工作空间";

/** 搬了家的旧地址跳去哪：原来的查询参数和锚点照带（如 `?symbol=`），再切到新页面里对应的分页（覆盖原来的 tab）。 */
export function movedUrl(to: string, search: string, hash: string, tab?: string, set?: Record<string, string>): string {
  const q = new URLSearchParams(search);
  if (tab) q.set("tab", tab);
  for (const [k, v] of Object.entries(set ?? {})) q.set(k, v);
  const s = q.toString();
  return `${to}${s ? `?${s}` : ""}${hash}`;
}
