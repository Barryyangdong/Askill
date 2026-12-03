/**
 * 历史与统计的面板注册表（纯数据，不引组件）：近 5 天、情绪历史、涨停样本、结构变化四个视图的每一个面板登记一条。
 * 信息流（/shortline/weekly|history|samples|structure 同一条上下滚动的信息流，四章）和全屏看板（/shortline/stats/immersive 的 5 个场景）
 * 都从这里派生，所以「看板不做取舍」是结构保证的：面板只要登记了，就一定落在 1–4 某个场景的某个格子里，也一定排进信息流的某一章。
 * 组件在 shortline/statsPanels.tsx 里按 id 接上；读数规则在 statsReadings.ts。
 */
import type { PanelGrid, PanelPriority } from "../review/panelRegistry.ts";

/** 四章 = 原来的四个统计视图（地址 /shortline/<章节> 仍然有效，打开时直接滚到那一章） */
export type StatsChapterId = "weekly" | "history" | "samples" | "structure";
export type StatsSceneId = 0 | 1 | 2 | 3 | 4;

export interface StatsChapterMeta { id: StatsChapterId; title: string; short: string; scene: Exclude<StatsSceneId, 0> }
export const STATS_CHAPTERS: StatsChapterMeta[] = [
  { id: "weekly", title: "近 5 天", short: "近5天", scene: 1 },
  { id: "history", title: "情绪历史", short: "历史", scene: 2 },
  { id: "samples", title: "涨停样本", short: "样本", scene: 3 },
  { id: "structure", title: "结构变化", short: "结构", scene: 4 },
];
export const isStatsChapter = (v: unknown): v is StatsChapterId => STATS_CHAPTERS.some(c => c.id === v);

export interface StatsPanelMeta {
  id: string;
  title: string;
  chapter: StatsChapterId;
  grid: PanelGrid;
  priority: PanelPriority;
  /** 信息流里：full 整行；half 和相邻的 half 并排（宽屏两列） */
  place: "full" | "half";
  /** 看板格里不画面板头（自带标签的说明条、警示条） */
  bare?: boolean;
  /** 看板格正文贴边 */
  flush?: boolean;
}

export interface StatsSceneMeta { id: StatsSceneId; title: string; short: string; rows: string; rowCount: number }
export const STATS_SCENES: StatsSceneMeta[] = [
  { id: 0, title: "总览", short: "总览", rows: "auto minmax(0, 1fr) minmax(0, 1fr)", rowCount: 3 },
  { id: 1, title: "近 5 天", short: "近5天", rows: "minmax(0, 1fr)", rowCount: 1 },
  { id: 2, title: "情绪历史", short: "历史", rows: "minmax(0, 1fr) minmax(0, 1fr)", rowCount: 2 },
  { id: 3, title: "涨停样本", short: "样本", rows: "auto minmax(0, 1fr)", rowCount: 2 },
  { id: 4, title: "结构变化", short: "结构", rows: "auto minmax(0, 1fr)", rowCount: 2 },
];
export const STATS_SCENE_COUNT = STATS_SCENES.length;

const g = (col: number, row: number, colSpan: number, rowSpan: number): PanelGrid => ({ col, row, colSpan, rowSpan });

/** 顺序 = 信息流里同一章的先后 */
export const STATS_PANELS: StatsPanelMeta[] = [
  // 近 5 天
  { id: "heat", title: "近 5 天情绪热度", chapter: "weekly", grid: g(1, 1, 7, 1), priority: 1, place: "full" },
  { id: "lineage", title: "龙头谱系", chapter: "weekly", grid: g(8, 1, 5, 1), priority: 1, place: "full" },
  // 情绪历史
  { id: "position", title: "历史统计位置", chapter: "history", grid: g(1, 1, 4, 1), priority: 1, place: "half" },
  { id: "diff", title: "复盘日 vs 前一交易日", chapter: "history", grid: g(5, 1, 3, 1), priority: 1, place: "half" },
  { id: "trends", title: "六项读数走势", chapter: "history", grid: g(1, 2, 7, 1), priority: 2, place: "full" },
  { id: "series", title: "逐日读数", chapter: "history", grid: g(8, 1, 5, 2), priority: 3, place: "full", flush: true },
  // 涨停样本
  { id: "caveat", title: "样本口径", chapter: "samples", grid: g(1, 1, 12, 1), priority: 1, place: "full", bare: true },
  { id: "seal", title: "首板封板时间曲线", chapter: "samples", grid: g(1, 2, 5, 1), priority: 1, place: "full" },
  { id: "strategies", title: "按打法分开看", chapter: "samples", grid: g(6, 2, 7, 1), priority: 1, place: "full" },
  // 结构变化
  { id: "verdict", title: "结构结论", chapter: "structure", grid: g(1, 1, 12, 1), priority: 1, place: "full", bare: true },
  { id: "shift", title: "市场结构有没有移位", chapter: "structure", grid: g(1, 2, 5, 1), priority: 1, place: "half" },
  { id: "drift", title: "数据源字段有没有变", chapter: "structure", grid: g(6, 2, 3, 1), priority: 2, place: "half" },
  { id: "regime", title: "制度事件", chapter: "structure", grid: g(9, 2, 4, 1), priority: 2, place: "full" },
];

export const statsPanelMeta = (id: string): StatsPanelMeta | undefined => STATS_PANELS.find(p => p.id === id);
export const statsPanelsOf = (chapter: StatsChapterId): StatsPanelMeta[] => STATS_PANELS.filter(p => p.chapter === chapter);
export const sceneOfChapter = (chapter: StatsChapterId): StatsSceneId => STATS_CHAPTERS.find(c => c.id === chapter)!.scene;
export const statsPanelScene = (p: StatsPanelMeta): StatsSceneId => sceneOfChapter(p.chapter);

/** 总览一屏：结论 + 读数带，下面都是 1–4 场景里某个面板的摘要视图（放大时打开那个面板） */
export interface StatsOverviewTile { key: string; panel: string | null; title: string; column: string; row: string; bare?: boolean; flush?: boolean }
export const STATS_OVERVIEW: StatsOverviewTile[] = [
  { key: "ov-hero", panel: null, title: "统计结论", column: "1 / span 5", row: "1", bare: true, flush: true },
  { key: "ov-band", panel: null, title: "关键读数", column: "6 / span 7", row: "1", bare: true, flush: true },
  { key: "ov-heat", panel: "heat", title: "近 5 天情绪热度", column: "1 / span 6", row: "2" },
  { key: "ov-position", panel: "position", title: "历史统计位置", column: "7 / span 3", row: "2" },
  { key: "ov-diff", panel: "diff", title: "复盘日 vs 前一交易日", column: "10 / span 3", row: "2" },
  { key: "ov-seal", panel: "seal", title: "首板封板时间曲线", column: "1 / span 5", row: "3" },
  { key: "ov-lineage", panel: "lineage", title: "龙头谱系", column: "6 / span 4", row: "3" },
  { key: "ov-shift", panel: "shift", title: "市场结构有没有移位", column: "10 / span 3", row: "3" },
];

/** 注册表自检：重复 id、越界、同场景格子重叠、章节没有面板、总览指向不存在的面板。返回问题列表（空 = 没问题） */
export function statsBoardIssues(panels: StatsPanelMeta[] = STATS_PANELS, scenes: StatsSceneMeta[] = STATS_SCENES, overview: StatsOverviewTile[] = STATS_OVERVIEW): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const p of panels) {
    if (seen.has(p.id)) issues.push(`重复的面板 ${p.id}`);
    seen.add(p.id);
    const chapter = STATS_CHAPTERS.find(c => c.id === p.chapter);
    if (!chapter) { issues.push(`${p.id} 排进了不存在的章节`); continue; }
    const scene = scenes.find(s => s.id === chapter.scene);
    if (!scene || scene.id === 0) { issues.push(`${p.id} 不在 1–${scenes.length - 1} 场景里`); continue; }
    const { col, row, colSpan, rowSpan } = p.grid;
    if (col < 1 || colSpan < 1 || col + colSpan - 1 > 12) issues.push(`${p.id} 列越界`);
    if (row < 1 || rowSpan < 1 || row + rowSpan - 1 > scene.rowCount) issues.push(`${p.id} 行越界`);
  }
  for (const scene of scenes.filter(s => s.id !== 0)) {
    const cells = new Map<string, string>();
    for (const p of panels.filter(x => STATS_CHAPTERS.find(c => c.id === x.chapter)?.scene === scene.id)) {
      for (let c = p.grid.col; c < p.grid.col + p.grid.colSpan; c++) for (let r = p.grid.row; r < p.grid.row + p.grid.rowSpan; r++) {
        const key = `${c}:${r}`;
        const other = cells.get(key);
        if (other && other !== p.id) issues.push(`场景 ${scene.title}：${p.id} 和 ${other} 重叠在 ${key}`);
        cells.set(key, p.id);
      }
    }
  }
  for (const c of STATS_CHAPTERS) if (!panels.some(p => p.chapter === c.id)) issues.push(`章节 ${c.title} 没有面板`);
  for (const t of overview) if (t.panel && !panels.some(p => p.id === t.panel)) issues.push(`总览格 ${t.key} 指向不存在的面板 ${t.panel}`);
  return issues;
}
