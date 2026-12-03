/**
 * 今日页（盯盘）的面板注册表（纯数据，不引组件）：盯盘用到的每一个面板登记一条，三种形态都从这里派生：
 * - 信息流（/watch：按交易阶段排几章，上下滚动）读 feed；
 * - 看板（/watch?form=board：自由排版的网格，可存多套模版）读 desc / icon / size / min / single / link；
 * - 全屏看板（/watch/immersive 的 5 个场景）读 scene / grid，不分阶段、不做取舍：每个面板都落在 1–4 某个场景的某个格子里。
 * 回放时面板要哪几路数据写在 needs（回放源带齐了才画，缺的原地写「这块不支持回放」）。
 * 组件按 id 接在 shortline/watch/panelViews.tsx（三种形态同一份）；读数规则在 todayReadings.ts。
 * 加新面板的步骤见 docs/handoff/worklog/benchmark-batch3-frame-done.md。
 */
import type { PanelGrid, PanelPriority } from "../review/panelRegistry.ts";

export type TodayStage = "pre" | "auction" | "live" | "closed";
export const TODAY_STAGES: TodayStage[] = ["pre", "auction", "live", "closed"];
export const STAGE_TEXT: Record<TodayStage, string> = { pre: "盘前", auction: "集合竞价", live: "盘中", closed: "收盘后" };

export type TodayChapterId = "yesterday" | "plan" | "auction" | "band" | "close" | "path" | "market" | "themes";
export interface TodayChapterMeta { id: TodayChapterId; title: string }
export const TODAY_CHAPTERS: TodayChapterMeta[] = [
  { id: "yesterday", title: "昨日复盘" },
  { id: "plan", title: "今日待验证" },
  { id: "auction", title: "竞价" },
  { id: "band", title: "盘中读数" },
  { id: "close", title: "收盘定稿" },
  { id: "path", title: "情绪路径与验证" },
  { id: "market", title: "行情与异动" },
  { id: "themes", title: "题材与排名" },
];
export const todayChapter = (id: TodayChapterId): TodayChapterMeta => TODAY_CHAPTERS.find(c => c.id === id)!;

/** 每个阶段的信息流排哪几章（先看这个阶段最要紧的） */
export const TODAY_FEED: Record<TodayStage, TodayChapterId[]> = {
  pre: ["yesterday", "plan", "market"],
  auction: ["auction", "market"],
  live: ["band", "market", "themes", "path"],
  closed: ["close", "themes", "path", "market"],
};

export type TodaySceneId = 0 | 1 | 2 | 3 | 4;
export interface TodaySceneMeta { id: TodaySceneId; title: string; short: string; rows: string; rowCount: number }
export const TODAY_SCENES: TodaySceneMeta[] = [
  { id: 0, title: "总览", short: "总览", rows: "auto minmax(0, 1fr) minmax(0, 1fr)", rowCount: 3 },
  { id: 1, title: "盘前与竞价", short: "盘前", rows: "auto minmax(0, 1fr) minmax(0, 1fr)", rowCount: 3 },
  { id: 2, title: "盘中读数", short: "盘中", rows: "auto auto minmax(0, 1fr) minmax(0, 1fr)", rowCount: 4 },
  { id: 3, title: "行情与异动", short: "行情", rows: "auto minmax(0, 1fr)", rowCount: 2 },
  { id: 4, title: "题材与排名", short: "题材", rows: "minmax(0, 1fr) minmax(0, 1fr)", rowCount: 2 },
];
export const TODAY_SCENE_COUNT = TODAY_SCENES.length;

/**
 * 盯盘的几路数据：poll = 3 秒一轮的盯盘轮询；intraday = 当天的时点快照；board = 盘中面板那一条轮询；
 * frame = 后端每分钟落的回放帧（面板读数的精简版，只在回放时有，见 shortline/watch/replaySource.ts）。
 */
export type WatchChannel = "poll" | "intraday" | "board" | "frame";
/** 面板联动里能选中的两样东西 */
export type LinkKind = "stock" | "theme";
/** 面板库里的图标（lucide 的名字；组件在 shortline/watch/panelViews.tsx 的 PANEL_ICONS 里对上） */
export type WatchPanelIcon = "activity" | "bar" | "calendar" | "check" | "clock" | "flag" | "gavel" | "layers" | "list" | "radio" | "rank" | "route" | "table" | "trend" | "wind" | "zap";
/** 看板（自由排版）网格：24 列；一格高 BOARD_ROW，格间距 BOARD_GAP（像素） */
export const BOARD_COLS = 24;
export const BOARD_ROW = 24;
export const BOARD_GAP = 8;
export interface BoardSize { w: number; h: number }

export interface TodayPanelMeta {
  id: string;
  title: string;
  /** 面板库里的一句说明 */
  desc: string;
  icon: WatchPanelIcon;
  scene: Exclude<TodaySceneId, 0>;
  grid: PanelGrid;
  priority: PanelPriority;
  /** 各阶段的信息流里排在哪一章；hero = 页头结论卡下面；不写的阶段不出现 */
  feed: Partial<Record<TodayStage, TodayChapterId | "hero">>;
  /** 看板里的默认尺寸和最小尺寸（单位：格） */
  size: BoardSize;
  min: BoardSize;
  /** 一个模版里只放一个（没有自己的筛选状态，放两个是一样的内容） */
  single?: boolean;
  /** 回放时要哪几路数据；回放源带齐了才画 */
  needs: WatchChannel[];
  /** 任何回放源都不支持时写原因（如「收盘定稿进度只对当天有意义」） */
  noReplay?: string;
  /** 联动：emits = 在这个面板里点了会选中什么；consumes = 这个面板跟着什么换内容。都没有的面板头上不画联动编号 */
  emits?: LinkKind[];
  consumes?: LinkKind[];
  /** 只在看今天时有（读实时轮询） */
  live?: boolean;
  bare?: boolean;
  flush?: boolean;
}

const g = (col: number, row: number, colSpan: number, rowSpan: number): PanelGrid => ({ col, row, colSpan, rowSpan });
const ALL = (chapter: TodayChapterId | "hero") => ({ pre: chapter, auction: chapter, live: chapter, closed: chapter });

const sz = (w: number, h: number): BoardSize => ({ w, h });
const STOCK: LinkKind[] = ["stock"];
const BOTH: LinkKind[] = ["stock", "theme"];

export const TODAY_PANELS: TodayPanelMeta[] = [
  // 1 盘前与竞价
  { id: "yesterday", title: "昨日复盘", desc: "前一个交易日的涨停、最高连板、炸板率、1进2、昨涨停今日中位。", icon: "calendar",
    scene: 1, grid: g(1, 1, 12, 1), priority: 1, feed: { pre: "yesterday" }, flush: true, size: sz(12, 5), min: sz(8, 4), single: true, needs: ["intraday"] },
  { id: "plan", title: "今日待验证", desc: "昨晚写下的验证条件，只列条件。", icon: "check",
    scene: 1, grid: g(1, 2, 4, 1), priority: 1, feed: { pre: "plan" }, size: sz(8, 9), min: sz(6, 5), single: true, needs: ["intraday"] },
  { id: "auction", title: "昨日涨停股 · 竞价强弱", desc: "09:25 竞价快照里昨日涨停股的中位、高开占比和分板位读数。", icon: "gavel",
    scene: 1, grid: g(5, 2, 5, 1), priority: 1, feed: { auction: "auction" }, size: sz(11, 12), min: sz(8, 7), single: true, needs: ["intraday"] },
  { id: "auctionTop", title: "竞价最强 10 只", desc: "昨日涨停股按此刻涨幅排的前 10 只。", icon: "rank",
    scene: 1, grid: g(10, 2, 3, 2), priority: 2, feed: { auction: "auction" }, live: true, flush: true, size: sz(6, 13), min: sz(5, 7), single: true, needs: ["poll"], emits: STOCK },
  { id: "ladderNames", title: "昨日梯队", desc: "昨日涨停股按板位分组的名单，带此刻涨幅。", icon: "layers",
    scene: 1, grid: g(1, 3, 9, 1), priority: 2, feed: { pre: "plan" }, live: true, flush: true, size: sz(12, 8), min: sz(8, 5), single: true, needs: ["poll"], emits: STOCK },
  // 2 盘中读数
  { id: "close", title: "收盘定稿", desc: "收盘快照、涨停池定稿、盘后榜单三步的进度和「开始复盘」入口。", icon: "flag",
    scene: 2, grid: g(1, 1, 12, 1), priority: 1, feed: { closed: "close" }, bare: true, size: sz(24, 4), min: sz(14, 4), single: true, needs: [], noReplay: "收盘定稿进度只对当天的实时状态有意义" },
  { id: "band", title: "盘中指标带", desc: "涨停、炸板、跌停、最高板、1进2 和昨日涨停股此刻的强弱。", icon: "activity",
    scene: 2, grid: g(1, 2, 12, 1), priority: 1, feed: { live: "band", closed: "close" }, bare: true, size: sz(24, 3), min: sz(12, 3), single: true, needs: ["intraday"] },
  // 实时连板天梯图：信息流里排在竞价、盘中两个阶段「行情与异动」一章的最前面（登记在行情池之前）
  { id: "liveLadder", title: "实时连板天梯", desc: "昨日连板梯队按晋级几板分赛道，个股按此刻涨跌幅定高度。", icon: "trend",
    scene: 2, grid: g(1, 3, 6, 2), priority: 1, feed: { auction: "market", live: "market" }, live: true, flush: true, size: sz(14, 17), min: sz(9, 11), needs: ["poll"], emits: STOCK },
  // 涨跌分布与量能：信息流里并在「盘中读数」一章（收盘后在「收盘定稿」），排在指标带下面
  { id: "breadth", title: "涨跌分布与量能", desc: "全市场 11 档涨跌家数、上涨下跌比例和两市成交额（含推算全天）。", icon: "bar",
    scene: 2, grid: g(7, 3, 6, 1), priority: 1, feed: { live: "band", closed: "close" }, live: true, flush: true, size: sz(10, 9), min: sz(8, 8), single: true, needs: ["board"] },
  { id: "path", title: "情绪路径", desc: "各时点昨日涨停股中位涨幅和全市场涨停家数。", icon: "route",
    scene: 2, grid: g(7, 4, 3, 1), priority: 1, feed: { live: "path", closed: "path" }, size: sz(10, 8), min: sz(6, 6), single: true, needs: ["intraday"] },
  { id: "checks", title: "明日验证 · 盘中读数", desc: "昨晚的验证条件拿各时点读数先对一对。", icon: "check",
    scene: 2, grid: g(10, 4, 3, 1), priority: 2, feed: { live: "path", closed: "path" }, size: sz(8, 10), min: sz(6, 5), single: true, needs: ["intraday"] },
  // 3 行情与异动
  { id: "status", title: "交易阶段与报价", desc: "交易阶段、北京时间、刷新间隔、最后报价和数据提示。", icon: "radio",
    scene: 3, grid: g(1, 1, 12, 1), priority: 1, feed: ALL("hero"), live: true, bare: true, size: sz(24, 2), min: sz(12, 2), single: true, needs: [], noReplay: "报价时间和刷新状态只对当下的实时轮询有意义" },
  { id: "pool", title: "行情池", desc: "昨日梯队、自选、持仓、大票四个池的现价和涨跌。", icon: "table",
    scene: 3, grid: g(1, 2, 7, 1), priority: 1, feed: ALL("market"), live: true, flush: true, size: sz(12, 14), min: sz(8, 8), needs: ["poll"], emits: STOCK },
  { id: "alerts", title: "盘中异动", desc: "急拉、急跌、封板、开板的实时流，可按幅度和范围筛。", icon: "zap",
    scene: 3, grid: g(8, 2, 5, 1), priority: 1, feed: ALL("market"), live: true, flush: true, size: sz(7, 13), min: sz(5, 7), needs: ["poll"], emits: STOCK },
  // 4 题材与排名（读 shortline_watch_board 那一条轮询）：信息流里在盘中、收盘后两个阶段的「题材与排名」一章
  { id: "themes", title: "题材涨停", desc: "按涨停家数排前几个题材，一个题材一栏，栏里是已涨停的个股。", icon: "layers",
    scene: 4, grid: g(1, 1, 7, 1), priority: 1, feed: { live: "themes", closed: "themes" }, live: true, flush: true, size: sz(24, 12), min: sz(10, 8), needs: ["board"], emits: BOTH },
  { id: "ranks", title: "综合排名", desc: "涨幅、跌幅、涨速、成交额四个榜各前 20，可按板块过滤。", icon: "rank",
    scene: 4, grid: g(8, 1, 5, 1), priority: 2, feed: { live: "themes", closed: "themes" }, live: true, flush: true, size: sz(12, 14), min: sz(9, 8), needs: ["board"], emits: STOCK },
  { id: "vane", title: "昨日风向标", desc: "昨日涨停最多的几个题材里，最高板和首封最早的票今天的表现。", icon: "wind",
    scene: 4, grid: g(1, 2, 7, 1), priority: 2, feed: { live: "themes", closed: "themes" }, live: true, flush: true, size: sz(11, 13), min: sz(10, 7), needs: ["board"], emits: BOTH },
  { id: "slots", title: "各时点读数", desc: "09:25 到 15:00 六个时点快照的完整读数表。", icon: "clock",
    scene: 4, grid: g(8, 2, 5, 1), priority: 3, feed: {}, flush: true, size: sz(13, 11), min: sz(9, 6), single: true, needs: ["intraday"] },
];

export const todayPanelMeta = (id: string): TodayPanelMeta | undefined => TODAY_PANELS.find(p => p.id === id);
/** 某个阶段某一章里的面板（按登记顺序） */
export const todayPanelsOf = (stage: TodayStage, chapter: TodayChapterId): TodayPanelMeta[] => TODAY_PANELS.filter(p => p.feed[stage] === chapter);

/** 总览一屏：结论 + 读数带，下面是 1–3 场景里面板的摘要视图（放大时打开那个面板） */
export interface TodayOverviewTile { key: string; panel: string | null; title: string; column: string; row: string; bare?: boolean; flush?: boolean }
export const TODAY_OVERVIEW: TodayOverviewTile[] = [
  { key: "ov-hero", panel: null, title: "此刻", column: "1 / span 5", row: "1", bare: true, flush: true },
  { key: "ov-band", panel: null, title: "盘中读数", column: "6 / span 7", row: "1", bare: true, flush: true },
  { key: "ov-path", panel: "path", title: "情绪路径", column: "1 / span 5", row: "2" },
  { key: "ov-checks", panel: "checks", title: "明日验证 · 盘中读数", column: "1 / span 5", row: "3" },
  { key: "ov-pool", panel: "pool", title: "行情池", column: "6 / span 4", row: "2 / span 2", flush: true },
  { key: "ov-alerts", panel: "alerts", title: "盘中异动", column: "10 / span 3", row: "2 / span 2", flush: true },
];

/** 面板是否参与联动（点了会选中东西，或跟着选中换内容） */
export const panelLinks = (p: Pick<TodayPanelMeta, "emits" | "consumes">): boolean => Boolean(p.emits?.length || p.consumes?.length);

/** 注册表自检：重复 id、越界、格子重叠、阶段章节没有面板、总览指向不存在的面板、看板尺寸不合规 */
export function todayBoardIssues(panels: TodayPanelMeta[] = TODAY_PANELS, scenes: TodaySceneMeta[] = TODAY_SCENES, overview: TodayOverviewTile[] = TODAY_OVERVIEW): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const p of panels) {
    if (seen.has(p.id)) issues.push(`重复的面板 ${p.id}`);
    seen.add(p.id);
    const scene = scenes.find(s => s.id === p.scene);
    if (!scene || scene.id === 0) { issues.push(`${p.id} 不在 1–${scenes.length - 1} 场景里`); continue; }
    const { col, row, colSpan, rowSpan } = p.grid;
    if (col < 1 || colSpan < 1 || col + colSpan - 1 > 12) issues.push(`${p.id} 列越界`);
    if (row < 1 || rowSpan < 1 || row + rowSpan - 1 > scene.rowCount) issues.push(`${p.id} 行越界`);
    if (!p.desc.trim()) issues.push(`${p.id} 没写说明`);
    if (p.min.w < 1 || p.min.h < 1 || p.size.w < p.min.w || p.size.h < p.min.h || p.size.w > BOARD_COLS) issues.push(`${p.id} 看板尺寸不合规`);
    if (p.noReplay && p.needs.length) issues.push(`${p.id} 写了不支持回放的原因，又登记了回放要的数据`);
  }
  for (const scene of scenes.filter(s => s.id !== 0)) {
    const cells = new Map<string, string>();
    for (const p of panels.filter(x => x.scene === scene.id)) {
      for (let c = p.grid.col; c < p.grid.col + p.grid.colSpan; c++) for (let r = p.grid.row; r < p.grid.row + p.grid.rowSpan; r++) {
        const key = `${c}:${r}`;
        const other = cells.get(key);
        if (other && other !== p.id) issues.push(`场景 ${scene.title}：${p.id} 和 ${other} 重叠在 ${key}`);
        cells.set(key, p.id);
      }
    }
  }
  for (const stage of TODAY_STAGES) for (const c of TODAY_FEED[stage]) {
    if (!panels.some(p => p.feed[stage] === c)) issues.push(`${STAGE_TEXT[stage]}的「${todayChapter(c).title}」没有面板`);
  }
  for (const t of overview) if (t.panel && !panels.some(p => p.id === t.panel)) issues.push(`总览格 ${t.key} 指向不存在的面板 ${t.panel}`);
  return issues;
}
