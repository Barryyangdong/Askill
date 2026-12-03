/**
 * 今日页（盯盘）的面板注册表（纯数据，不引组件）：盘前、竞价、盘中、收盘后四个阶段用到的每一个面板登记一条。
 * 信息流（/watch：按交易阶段排几章，上下滚动）和全屏看板（/watch/immersive 的 4 个场景）都从这里派生。
 * 看板不分阶段、不做取舍：四个阶段出现过的面板全部落在 1–3 某个场景的某个格子里（回看历史日才有的「各时点读数」也在）。
 * 组件在 immersive/TodayImmersive.tsx、shortline/TodayDesk.tsx 里按 id 接上；读数规则在 todayReadings.ts。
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

export type TodaySceneId = 0 | 1 | 2 | 3;
export interface TodaySceneMeta { id: TodaySceneId; title: string; short: string; rows: string; rowCount: number }
export const TODAY_SCENES: TodaySceneMeta[] = [
  { id: 0, title: "总览", short: "总览", rows: "auto minmax(0, 1fr) minmax(0, 1fr)", rowCount: 3 },
  { id: 1, title: "盘前与竞价", short: "盘前", rows: "auto minmax(0, 1fr) minmax(0, 1fr)", rowCount: 3 },
  { id: 2, title: "盘中读数", short: "盘中", rows: "auto auto minmax(0, 1fr) minmax(0, 1fr)", rowCount: 4 },
  { id: 3, title: "行情与异动", short: "行情", rows: "auto minmax(0, 1fr) minmax(0, 1fr)", rowCount: 3 },
];
export const TODAY_SCENE_COUNT = TODAY_SCENES.length;

export interface TodayPanelMeta {
  id: string;
  title: string;
  scene: Exclude<TodaySceneId, 0>;
  grid: PanelGrid;
  priority: PanelPriority;
  /** 各阶段的信息流里排在哪一章；hero = 页头结论卡下面；不写的阶段不出现（回看历史日的页面另有排法） */
  feed: Partial<Record<TodayStage, TodayChapterId | "hero">>;
  /** 只在看今天时有（读实时轮询）；回看历史日时看板里写明原因 */
  live?: boolean;
  bare?: boolean;
  flush?: boolean;
}

const g = (col: number, row: number, colSpan: number, rowSpan: number): PanelGrid => ({ col, row, colSpan, rowSpan });
const ALL = (chapter: TodayChapterId | "hero") => ({ pre: chapter, auction: chapter, live: chapter, closed: chapter });

export const TODAY_PANELS: TodayPanelMeta[] = [
  // 1 盘前与竞价
  { id: "yesterday", title: "昨日复盘", scene: 1, grid: g(1, 1, 12, 1), priority: 1, feed: { pre: "yesterday" }, flush: true },
  { id: "plan", title: "今日待验证", scene: 1, grid: g(1, 2, 4, 1), priority: 1, feed: { pre: "plan" } },
  { id: "auction", title: "昨日涨停股 · 竞价强弱", scene: 1, grid: g(5, 2, 5, 1), priority: 1, feed: { auction: "auction" } },
  { id: "auctionTop", title: "竞价最强 10 只", scene: 1, grid: g(10, 2, 3, 2), priority: 2, feed: { auction: "auction" }, live: true, flush: true },
  { id: "ladderNames", title: "昨日梯队", scene: 1, grid: g(1, 3, 9, 1), priority: 2, feed: { pre: "plan" }, live: true, flush: true },
  // 2 盘中读数
  { id: "close", title: "收盘定稿", scene: 2, grid: g(1, 1, 12, 1), priority: 1, feed: { closed: "close" }, bare: true },
  { id: "band", title: "盘中指标带", scene: 2, grid: g(1, 2, 12, 1), priority: 1, feed: { live: "band", closed: "close" }, bare: true },
  // 实时连板天梯图：信息流里排在竞价、盘中两个阶段「行情与异动」一章的最前面（登记在行情池之前）
  { id: "liveLadder", title: "实时连板天梯", scene: 2, grid: g(1, 3, 6, 2), priority: 1, feed: { auction: "market", live: "market" }, live: true, flush: true },
  // 涨跌分布与量能：信息流里并在「盘中读数」一章（收盘后在「收盘定稿」），排在指标带下面
  { id: "breadth", title: "涨跌分布与量能", scene: 2, grid: g(7, 3, 3, 1), priority: 1, feed: { live: "band", closed: "close" }, live: true, flush: true },
  { id: "path", title: "情绪路径", scene: 2, grid: g(10, 3, 3, 1), priority: 1, feed: { live: "path", closed: "path" } },
  { id: "checks", title: "明日验证 · 盘中读数", scene: 2, grid: g(7, 4, 3, 1), priority: 2, feed: { live: "path", closed: "path" } },
  { id: "slots", title: "各时点读数", scene: 2, grid: g(10, 4, 3, 1), priority: 3, feed: {}, flush: true },
  // 3 行情与异动
  { id: "status", title: "交易阶段与报价", scene: 3, grid: g(1, 1, 12, 1), priority: 1, feed: ALL("hero"), live: true, bare: true },
  { id: "pool", title: "行情池", scene: 3, grid: g(1, 2, 5, 1), priority: 1, feed: ALL("market"), live: true, flush: true },
  { id: "alerts", title: "盘中异动", scene: 3, grid: g(6, 2, 3, 1), priority: 1, feed: ALL("market"), live: true, flush: true },
  // 盘中面板（读 shortline_watch_board 那一条轮询）：信息流里在盘中、收盘后两个阶段的「题材与排名」一章
  { id: "themes", title: "题材涨停", scene: 3, grid: g(1, 3, 8, 1), priority: 1, feed: { live: "themes", closed: "themes" }, live: true, flush: true },
  { id: "ranks", title: "综合排名", scene: 3, grid: g(9, 2, 4, 1), priority: 2, feed: { live: "themes", closed: "themes" }, live: true, flush: true },
  { id: "vane", title: "昨日风向标", scene: 3, grid: g(9, 3, 4, 1), priority: 2, feed: { live: "themes", closed: "themes" }, live: true, flush: true },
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

/** 注册表自检：重复 id、越界、格子重叠、阶段章节没有面板、总览指向不存在的面板 */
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
