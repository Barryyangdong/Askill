/**
 * 题材页面板注册表（纯数据，不引组件）：题材复盘的每一个面板登记一条。
 * 信息流（题材页：页头格局条 + 左栏导航 + 右栏按章滚动）和沉浸式看板（/shortline/themes/immersive 的 4 个场景）都从这里派生，
 * 所以「沉浸式不做取舍」是结构保证的：面板只要登记了，就一定落在 1–3 某个场景的某个格子里，也一定排进信息流的某个位置。
 * 组件在 shortline/themeBoardPanels.tsx 里按 id 接上；读数规则在 themeReadings.ts。
 */
import type { PanelGrid, PanelPriority } from "../review/panelRegistry.ts";

/** 右栏信息流的章节（跟着所选题材走） */
export type ThemeChapterId = "trend" | "members" | "drivers" | "news" | "outlook";
/** 沉浸式场景：0 总览（摘要视图，可以重复），1–3 覆盖全部面板 */
export type ThemeSceneId = 0 | 1 | 2 | 3;

/**
 * 信息流里放哪：
 *   hero = 页头格局条（不随所选题材变）
 *   rail = 左栏题材导航
 *   chapter = 右栏某一章
 */
export type ThemeFeedPlace = { at: "hero" } | { at: "rail" } | { at: "chapter"; chapter: ThemeChapterId };

export interface ThemePanelMeta {
  id: string;
  title: string;
  scene: Exclude<ThemeSceneId, 0>;
  grid: PanelGrid;
  priority: PanelPriority;
  feed: ThemeFeedPlace;
  /** 看板格里不画面板头（读数条、格局条这类自带标签的条） */
  bare?: boolean;
  /** 看板格正文贴边（表格、矩阵） */
  flush?: boolean;
  /** 跟着所选题材变（看板格头上写题材名） */
  perTheme?: boolean;
}

export interface ThemeChapterMeta { id: ThemeChapterId; title: string; short: string }
export const THEME_CHAPTERS: ThemeChapterMeta[] = [
  { id: "trend", title: "梯队与走势", short: "梯队" },
  { id: "members", title: "成分股", short: "成分" },
  { id: "drivers", title: "驱动线索", short: "驱动" },
  { id: "news", title: "题材消息", short: "消息" },
  { id: "outlook", title: "预期与实测", short: "预期" },
];

export interface ThemeSceneMeta { id: ThemeSceneId; title: string; short: string; rows: string; rowCount: number }
export const THEME_SCENES: ThemeSceneMeta[] = [
  { id: 0, title: "总览", short: "总览", rows: "auto minmax(0, 1.25fr) minmax(0, 1fr)", rowCount: 3 },
  { id: 1, title: "题材轮动", short: "轮动", rows: "auto minmax(0, 1fr)", rowCount: 2 },
  { id: 2, title: "题材详情", short: "详情", rows: "auto minmax(0, 1.15fr) minmax(0, 1fr)", rowCount: 3 },
  { id: 3, title: "消息与预期", short: "消息", rows: "minmax(0, 1fr)", rowCount: 1 },
];
export const THEME_SCENE_COUNT = THEME_SCENES.length;

const g = (col: number, row: number, colSpan: number, rowSpan: number): PanelGrid => ({ col, row, colSpan, rowSpan });

/** 顺序 = 信息流里同一位置的先后 */
export const THEME_PANELS: ThemePanelMeta[] = [
  // 1 题材轮动（不随所选题材变）
  { id: "landscape", title: "题材格局", scene: 1, grid: g(1, 1, 12, 1), priority: 1, feed: { at: "hero" }, bare: true, flush: true },
  { id: "rotation", title: "轮动矩阵", scene: 1, grid: g(1, 2, 7, 1), priority: 1, feed: { at: "rail" }, flush: true },
  { id: "strength", title: "题材强度", scene: 1, grid: g(8, 2, 3, 1), priority: 2, feed: { at: "hero" }, flush: true },
  { id: "directory", title: "题材目录", scene: 1, grid: g(11, 2, 2, 1), priority: 3, feed: { at: "rail" }, flush: true },
  // 2 题材详情（所选题材）
  { id: "readings", title: "题材读数", scene: 2, grid: g(1, 1, 12, 1), priority: 1, feed: { at: "chapter", chapter: "trend" }, bare: true, flush: true, perTheme: true },
  { id: "tiers", title: "梯队", scene: 2, grid: g(1, 3, 4, 1), priority: 1, feed: { at: "chapter", chapter: "trend" }, perTheme: true },
  { id: "chart", title: "走势对照", scene: 2, grid: g(1, 2, 7, 1), priority: 1, feed: { at: "chapter", chapter: "trend" }, perTheme: true },
  { id: "members", title: "成分股", scene: 2, grid: g(8, 2, 5, 2), priority: 1, feed: { at: "chapter", chapter: "members" }, flush: true, perTheme: true },
  { id: "drivers", title: "驱动线索", scene: 2, grid: g(5, 3, 3, 1), priority: 2, feed: { at: "chapter", chapter: "drivers" }, perTheme: true },
  // 3 消息与预期（所选题材）
  { id: "news", title: "题材消息", scene: 3, grid: g(1, 1, 7, 1), priority: 2, feed: { at: "chapter", chapter: "news" }, perTheme: true },
  { id: "outlook", title: "预期与实测", scene: 3, grid: g(8, 1, 5, 1), priority: 2, feed: { at: "chapter", chapter: "outlook" }, perTheme: true },
];

export const themePanelMeta = (id: string): ThemePanelMeta | undefined => THEME_PANELS.find(p => p.id === id);
export const themePanelsOfChapter = (chapter: ThemeChapterId): ThemePanelMeta[] =>
  THEME_PANELS.filter(p => p.feed.at === "chapter" && p.feed.chapter === chapter);

/** 总览一屏的格子：都是 1–3 场景里某个面板的摘要视图（放大时打开那个面板） */
export interface ThemeOverviewTile { key: string; panel: string; column: string; row: string; bare?: boolean; flush?: boolean }
export const THEME_OVERVIEW: ThemeOverviewTile[] = [
  { key: "ov-landscape", panel: "landscape", column: "1 / -1", row: "1", bare: true, flush: true },
  { key: "ov-rotation", panel: "rotation", column: "1 / span 5", row: "2 / span 2", flush: true },
  { key: "ov-tiers", panel: "tiers", column: "6 / span 4", row: "2" },
  { key: "ov-strength", panel: "strength", column: "10 / span 3", row: "2", flush: true },
  { key: "ov-members", panel: "members", column: "6 / span 7", row: "3", flush: true },
];

/** 注册表自检：重复 id、越界、同场景格子重叠、信息流漏排、章节没有面板、总览指向不存在的面板。返回问题列表（空 = 没问题） */
export function themeBoardIssues(panels: ThemePanelMeta[] = THEME_PANELS, scenes: ThemeSceneMeta[] = THEME_SCENES, overview: ThemeOverviewTile[] = THEME_OVERVIEW): string[] {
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
    if (p.feed.at === "chapter" && !THEME_CHAPTERS.some(c => p.feed.at === "chapter" && c.id === p.feed.chapter)) issues.push(`${p.id} 排进了不存在的章节`);
  }
  for (const scene of scenes) {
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
  for (const c of THEME_CHAPTERS) if (!panels.some(p => p.feed.at === "chapter" && p.feed.chapter === c.id)) issues.push(`章节 ${c.title} 没有面板`);
  for (const t of overview) if (!panels.some(p => p.id === t.panel)) issues.push(`总览格 ${t.key} 指向不存在的面板 ${t.panel}`);
  return issues;
}
