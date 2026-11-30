/**
 * 盘面面板注册表（纯数据，不引组件）：盘面页的每一个面板登记一条。
 * 信息流（review/sections.tsx 的 6 段）和沉浸式看板（immersive/ 的 7 个场景）都从这里派生，
 * 所以「沉浸式不做取舍」是结构保证的：面板只要登记了，就一定落在 1–6 某个场景的某个格子里。
 * 组件和一句话读数在 review/panels.tsx 里按 id 接上。
 */

export type ReviewSectionId = "market" | "emotion" | "relay" | "themes" | "risk" | "background";
/** 沉浸式场景：0 总览（摘要视图，可以重复），1–6 覆盖全部面板 */
export type SceneId = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type PanelSceneId = Exclude<SceneId, 0>;
/** 1 核心 / 2 重要 / 3 明细 */
export type PanelPriority = 1 | 2 | 3;

/** 场景内 12 列栅格的位置与跨度（列、行都从 1 数） */
export interface PanelGrid { col: number; row: number; colSpan: number; rowSpan: number }

export interface PanelMeta {
  id: string;
  title: string;
  section: ReviewSectionId;
  scene: PanelSceneId;
  grid: PanelGrid;
  priority: PanelPriority;
  /** 信息流里和谁排在同一块（同一个键的相邻面板合成一块渲染） */
  feedBlock: string;
  /** 看板格里不画 36px 面板头（指标带这类自带标签的条） */
  bare?: boolean;
  /** 看板格正文贴边（表格、指标带） */
  flush?: boolean;
  /** 有图表的面板：格子高度里留给图表以外内容的像素，和图表的最小高度 */
  chart?: { reserve: number; min?: number };
}

export const GRID_COLUMNS = 12;

export interface SectionMeta { id: ReviewSectionId; title: string }
export const REVIEW_SECTION_META: SectionMeta[] = [
  { id: "market", title: "市场全景" },
  { id: "emotion", title: "短线情绪" },
  { id: "relay", title: "涨停与接力" },
  { id: "themes", title: "题材与资金" },
  { id: "risk", title: "风险与验证" },
  { id: "background", title: "市场背景" },
];

export interface SceneMeta {
  id: SceneId;
  title: string;
  /** 顶栏导航上的短名 */
  short: string;
  /** 对应信息流的哪一段（总览没有） */
  section: ReviewSectionId | null;
  /** grid-template-rows（按 1920×1080 设计，1440×900 同一套比例） */
  rows: string;
  /** 行数（校验用） */
  rowCount: number;
  /** 顶栏关键读数取哪个面板的一句话读数（按顺序找第一个有数的） */
  keyPanels: string[];
}

const SIX = "repeat(6, minmax(0, 1fr))";
export const SCENES: SceneMeta[] = [
  { id: 0, title: "总览", short: "总览", section: null, rows: "124px minmax(0, 1.55fr) minmax(0, 1fr)", rowCount: 3, keyPanels: [] },
  { id: 1, title: "市场全景", short: "市场", section: "market", rows: "auto auto minmax(0, 1fr)", rowCount: 3, keyPanels: ["limits", "breadth"] },
  { id: 2, title: "短线情绪", short: "情绪", section: "emotion", rows: SIX, rowCount: 6, keyPanels: ["rhythm", "moneyEffect"] },
  { id: 3, title: "涨停与接力", short: "接力", section: "relay", rows: SIX, rowCount: 6, keyPanels: ["ladder"] },
  { id: 4, title: "题材与资金", short: "题材", section: "themes", rows: SIX, rowCount: 6, keyPanels: ["themeTree"] },
  { id: 5, title: "风险与验证", short: "风险", section: "risk", rows: SIX, rowCount: 6, keyPanels: ["events"] },
  { id: 6, title: "市场背景", short: "背景", section: "background", rows: SIX, rowCount: 6, keyPanels: ["amounts", "trendTable"] },
];
export const SCENE_COUNT = SCENES.length;

const g = (col: number, row: number, colSpan: number, rowSpan: number): PanelGrid => ({ col, row, colSpan, rowSpan });

/** 顺序 = 信息流里的顺序；同一段内相邻且 feedBlock 相同的面板在信息流里合成一块 */
export const PANEL_META: PanelMeta[] = [
  // 1 市场全景
  { id: "band", title: "收盘指标带", section: "market", scene: 1, grid: g(1, 1, 12, 1), priority: 1, feedBlock: "band", bare: true, flush: true },
  { id: "intraday", title: "上证指数分时", section: "market", scene: 1, grid: g(1, 3, 5, 1), priority: 1, feedBlock: "charts", chart: { reserve: 64, min: 180 } },
  { id: "limits", title: "涨跌停家数", section: "market", scene: 1, grid: g(10, 3, 3, 1), priority: 1, feedBlock: "charts", chart: { reserve: 40, min: 180 } },
  { id: "indices", title: "主要指数", section: "market", scene: 1, grid: g(1, 2, 12, 1), priority: 2, feedBlock: "indices", bare: true, flush: true },
  { id: "breadth", title: "个股涨跌分布", section: "market", scene: 1, grid: g(6, 3, 4, 1), priority: 1, feedBlock: "breadth", chart: { reserve: 208, min: 150 } },
  // 2 短线情绪
  { id: "rhythm", title: "市场情绪节奏", section: "emotion", scene: 2, grid: g(1, 1, 6, 3), priority: 1, feedBlock: "rhythm", chart: { reserve: 64, min: 160 } },
  { id: "cycle", title: "涨停池周期位置", section: "emotion", scene: 2, grid: g(7, 1, 3, 3), priority: 1, feedBlock: "rhythm" },
  { id: "moneyEffect", title: "昨日涨停股表现", section: "emotion", scene: 2, grid: g(10, 1, 3, 3), priority: 1, feedBlock: "today-emotion" },
  { id: "consecPremium", title: "连板溢价", section: "emotion", scene: 2, grid: g(10, 4, 3, 3), priority: 2, feedBlock: "today-emotion" },
  { id: "feedback", title: "昨日强势股分板位反馈", section: "emotion", scene: 2, grid: g(1, 4, 5, 3), priority: 2, feedBlock: "today-emotion" },
  { id: "lossEffect", title: "昨日涨停股亏损分布", section: "emotion", scene: 2, grid: g(6, 4, 4, 3), priority: 2, feedBlock: "today-emotion" },
  // 3 涨停与接力
  { id: "ladder", title: "连板天梯", section: "relay", scene: 3, grid: g(1, 1, 8, 4), priority: 1, feedBlock: "ladder", flush: true },
  { id: "firstboard", title: "首板明细", section: "relay", scene: 3, grid: g(1, 5, 3, 2), priority: 3, feedBlock: "ladder" },
  { id: "boardMetrics", title: "打板指标", section: "relay", scene: 3, grid: g(9, 1, 4, 3), priority: 2, feedBlock: "metrics", chart: { reserve: 300, min: 150 } },
  { id: "lianban", title: "连板股成交明细", section: "relay", scene: 3, grid: g(7, 5, 2, 2), priority: 3, feedBlock: "lianban" },
  { id: "seal", title: "封板质量", section: "relay", scene: 3, grid: g(9, 4, 4, 2), priority: 2, feedBlock: "seal" },
  { id: "boardSystem", title: "不同涨跌幅制度表现", section: "relay", scene: 3, grid: g(9, 6, 4, 1), priority: 3, feedBlock: "seal" },
  { id: "brokenPool", title: "炸板池", section: "relay", scene: 3, grid: g(4, 5, 3, 2), priority: 2, feedBlock: "broken" },
  // 4 题材与资金
  { id: "themeTree", title: "当日题材", section: "themes", scene: 4, grid: g(1, 1, 5, 3), priority: 1, feedBlock: "tree" },
  { id: "tiers", title: "涨停行业分布", section: "themes", scene: 4, grid: g(6, 1, 4, 3), priority: 2, feedBlock: "tiers" },
  { id: "timing", title: "首封时段与行业分布", section: "themes", scene: 4, grid: g(10, 1, 3, 3), priority: 2, feedBlock: "timing" },
  { id: "flow", title: "行业资金流向", section: "themes", scene: 4, grid: g(1, 4, 3, 3), priority: 2, feedBlock: "funds" },
  { id: "turnover", title: "个股成交额前 20", section: "themes", scene: 4, grid: g(4, 4, 3, 3), priority: 3, feedBlock: "funds" },
  { id: "dragonTrend", title: "龙虎榜成交趋势", section: "themes", scene: 4, grid: g(7, 4, 3, 3), priority: 2, feedBlock: "dragon", chart: { reserve: 210, min: 150 } },
  { id: "dragonSeats", title: "龙虎榜席位明细", section: "themes", scene: 4, grid: g(10, 4, 3, 3), priority: 3, feedBlock: "dragon" },
  // 5 风险与验证
  { id: "abnormalNear", title: "严重异动预警", section: "risk", scene: 5, grid: g(6, 1, 4, 3), priority: 1, feedBlock: "alerts" },
  { id: "abnormalDisclosures", title: "严重异动公告", section: "risk", scene: 5, grid: g(6, 4, 4, 3), priority: 2, feedBlock: "alerts" },
  { id: "abnormalMonitor", title: "严重异动监控中", section: "risk", scene: 5, grid: g(10, 1, 3, 3), priority: 2, feedBlock: "alerts" },
  { id: "events", title: "关键盘面事件", section: "risk", scene: 5, grid: g(1, 1, 5, 6), priority: 1, feedBlock: "today-risk" },
  { id: "checks", title: "昨日条件验证", section: "risk", scene: 5, grid: g(10, 4, 3, 3), priority: 1, feedBlock: "today-risk" },
  // 6 市场背景
  { id: "trendTable", title: "主要指数的中长期位置", section: "background", scene: 6, grid: g(1, 1, 8, 3), priority: 1, feedBlock: "charts" },
  { id: "amounts", title: "两市成交额趋势", section: "background", scene: 6, grid: g(1, 4, 4, 3), priority: 2, feedBlock: "charts", chart: { reserve: 40, min: 150 } },
  { id: "margin", title: "两融余额", section: "background", scene: 6, grid: g(5, 4, 4, 3), priority: 2, feedBlock: "charts", chart: { reserve: 130, min: 120 } },
  { id: "valuation", title: "沪深300 估值与国债收益率", section: "background", scene: 6, grid: g(9, 1, 4, 3), priority: 2, feedBlock: "charts" },
  { id: "global", title: "全球指数", section: "background", scene: 6, grid: g(9, 4, 4, 3), priority: 3, feedBlock: "global" },
];

export const panelMeta = (id: string): PanelMeta | undefined => PANEL_META.find(p => p.id === id);
export const panelsOfScene = (scene: SceneId): PanelMeta[] => PANEL_META.filter(p => p.scene === scene);
export const panelsOfSection = (section: ReviewSectionId): PanelMeta[] => PANEL_META.filter(p => p.section === section);

/** 信息流的一块：同一段内相邻且 feedBlock 相同的面板 */
export interface FeedBlockMeta { key: string; panels: string[] }
export function feedBlocksOf(section: ReviewSectionId): FeedBlockMeta[] {
  const blocks: FeedBlockMeta[] = [];
  for (const p of panelsOfSection(section)) {
    const last = blocks.at(-1);
    if (last && last.key === p.feedBlock) last.panels.push(p.id);
    else blocks.push({ key: p.feedBlock, panels: [p.id] });
  }
  return blocks;
}

/** 注册表自检：重复 id、越界、同场景格子重叠、段和场景对不上。返回问题列表（空 = 没问题） */
export function registryIssues(panels: PanelMeta[] = PANEL_META, scenes: SceneMeta[] = SCENES): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const p of panels) {
    if (seen.has(p.id)) issues.push(`重复的面板 ${p.id}`);
    seen.add(p.id);
    const scene = scenes.find(s => s.id === p.scene);
    if (!scene || scene.id === 0) { issues.push(`${p.id} 不在 1–6 场景里`); continue; }
    if (scene.section !== p.section) issues.push(`${p.id} 的段 ${p.section} 和场景 ${scene.title} 对不上`);
    const { col, row, colSpan, rowSpan } = p.grid;
    if (col < 1 || colSpan < 1 || col + colSpan - 1 > GRID_COLUMNS) issues.push(`${p.id} 列越界`);
    if (row < 1 || rowSpan < 1 || row + rowSpan - 1 > scene.rowCount) issues.push(`${p.id} 行越界`);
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
    for (const id of scene.keyPanels) if (!panels.some(p => p.id === id && p.scene === scene.id)) issues.push(`场景 ${scene.title} 的关键读数面板 ${id} 不在本场景`);
  }
  for (const section of new Set(panels.map(p => p.section))) {
    const keys = feedBlocksOf(section).map(b => b.key);
    if (new Set(keys).size !== keys.length) issues.push(`${section} 段里同一个信息流块被别的面板隔开了`);
  }
  return issues;
}
