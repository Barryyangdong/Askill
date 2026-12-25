/**
 * 场景配置：7 个场景各有哪些格子、怎么排。
 * 1–6 的格子直接来自面板注册表（review/panelRegistry.ts 的 scene / grid），一个不落；
 * 0 总览是摘要视图（设计稿那一屏），每格记着它是哪个面板的摘要（focusId），放大时打开那个面板。
 */
import type { ReactNode } from "react";
import { SCENES, type PanelPriority, type SceneId, type SceneMeta } from "../review/panelRegistry";
import { REVIEW_PANELS, reviewPanel, type PanelToday, type TakeawayInput } from "../review/panels";
import type { ReviewData } from "../pages/DailyReview";
import type { ChartFit } from "./PanelFrame";
import { OverviewConclusion, OverviewMetrics, OverviewEvents, OverviewFeedback, OverviewFunnel, OverviewLadder, OverviewThemes, feedbackMeta, ladderMeta } from "./overview";

export interface TileContext { data: ReviewData; today: PanelToday; takeaways: Record<string, string | null>; rhythmScore: number | null }

/** 看板格的定义；C = 渲染时拿到的上下文（盘面是 TileContext，题材看板有自己的） */
export interface TileDef<C = TileContext> {
  key: string;
  title: string;
  /** 放大时打开注册表里的哪个面板；null = 不能放大 */
  focusId: string | null;
  priority: PanelPriority;
  /** grid-column / grid-row（大屏栅格） */
  column: string;
  row: string;
  bare?: boolean;
  flush?: boolean;
  /** 一屏看全：正文不出滚动条，放不下的写明「还有 N 行」并能点开（fitRows.tsx、PanelFrame.tsx） */
  fit?: boolean;
  chart?: ChartFit;
  className?: string;
  meta?: (ctx: C) => ReactNode;
  aside?: (ctx: C) => ReactNode;
  render: (ctx: C) => ReactNode;
}

/** SceneGrid 需要的最小场景形状：栅格模板 + 格子 */
export interface GridScene<C = TileContext> { id: number; columns: string; rows: string; tiles: TileDef<C>[] }

export interface SceneDef extends SceneMeta {
  /** grid-template-columns */
  columns: string;
  tiles: TileDef[];
}

const TWELVE = "repeat(12, minmax(0, 1fr))";
/** 设计稿三列 500 : 940 : 420；第一行结论 : 指标带 = 1.25 : 2，所以中间一列再拆成两份 */
const OVERVIEW_COLUMNS = "minmax(0, 5fr) minmax(0, 2.3fr) minmax(0, 7.1fr) minmax(0, 4.2fr)";

const registryTile = (id: string): Pick<TileDef, "render" | "chart"> => {
  const panel = reviewPanel(id)!;
  return { chart: panel.chart, render: ({ data, today }) => <panel.component data={data} today={today} variant="board" /> };
};

const OVERVIEW_TILES: TileDef[] = [
  { key: "ov-conclusion", title: "今日结论", focusId: null, priority: 1, column: "1 / span 2", row: "1", bare: true, flush: true, className: "imm-hero",
    render: ctx => <OverviewConclusion {...ctx} /> },
  { key: "ov-band", title: "收盘指标带", focusId: "band", priority: 1, column: "3 / span 2", row: "1", bare: true, flush: true,
    render: ctx => <OverviewMetrics {...ctx} /> },
  { key: "ov-intraday", title: "上证指数分时", focusId: "intraday", priority: 1, column: "1", row: "2", ...registryTile("intraday") },
  { key: "ov-ladder", title: "连板天梯", focusId: "ladder", priority: 1, column: "2 / span 2", row: "2", flush: true,
    meta: ({ today }) => ladderMeta(today.panels.ladder), aside: () => <span className="text-3">灰色删除线 = 今日断板</span>,
    render: ctx => <OverviewLadder {...ctx} /> },
  { key: "ov-themes", title: "题材强度", focusId: "themeTree", priority: 2, column: "4", row: "2", flush: true,
    meta: () => "按涨停只数", render: ctx => <OverviewThemes {...ctx} /> },
  { key: "ov-funnel", title: "晋级漏斗", focusId: "ladder", priority: 2, column: "1", row: "3", flush: true,
    meta: () => "昨日各板位 → 今日晋级", render: ctx => <OverviewFunnel {...ctx} /> },
  { key: "ov-events", title: "赚钱与亏钱", focusId: "events", priority: 2, column: "2 / span 2", row: "3", flush: true,
    meta: () => "关键盘面事件", render: ctx => <OverviewEvents {...ctx} /> },
  { key: "ov-feedback", title: "昨日涨停今日反馈", focusId: "moneyEffect", priority: 2, column: "4", row: "3", flush: true,
    meta: ({ today }) => feedbackMeta(today), render: ctx => <OverviewFeedback {...ctx} /> },
];

function sceneTiles(scene: SceneId): TileDef[] {
  if (scene === 0) return OVERVIEW_TILES;
  return REVIEW_PANELS.filter(p => p.scene === scene).map(p => ({
    key: p.id, title: p.title, focusId: p.id, priority: p.priority,
    column: `${p.grid.col} / span ${p.grid.colSpan}`, row: `${p.grid.row} / span ${p.grid.rowSpan}`,
    bare: p.bare, flush: p.flush,
    aside: ({ takeaways }) => takeaways[p.id] ?? null,
    ...registryTile(p.id),
  }));
}

export const SCENE_DEFS: SceneDef[] = SCENES.map(meta => ({
  ...meta, columns: meta.id === 0 ? OVERVIEW_COLUMNS : TWELVE, tiles: sceneTiles(meta.id),
}));

export function allTakeaways(input: TakeawayInput): Record<string, string | null> {
  return Object.fromEntries(REVIEW_PANELS.map(p => [p.id, p.takeaway?.(input) ?? null]));
}
