/**
 * 盘面面板注册表：review/panelRegistry.ts 的每条元数据在这里接上组件和一句话读数。
 * 信息流（review/sections.tsx）和沉浸式看板（immersive/）都只读这一张表：
 * 新增面板 = 在 panelRegistry.ts 登记一条 + 在这里给组件，两种模式同时出现，不会漏掉一边。
 *
 * 组件吃同一份输入（PanelProps）：盘面数据 ReviewData + 今日情绪那几块 PanelToday（市场快照页没有，为 null）。
 * variant = "board" 时由看板格画外框和标题，组件只出正文（Panel / EChart 读 panelVariant 上下文）。
 */
import { cloneElement, isValidElement, type ComponentType, type ReactElement, type ReactNode } from "react";
import { ReviewIndexIntraday, ReviewLimitTrend, hasMarketCharts } from "@/components/ReviewMarketCharts";
import { ReviewBoardMetrics, hasBoardMetrics } from "@/components/ReviewBoardMetrics";
import { ReviewBrokenPool, hasBrokenPool } from "@/components/ReviewBrokenPool";
import { ReviewSentimentRhythm, phaseOf, rhythmQuery } from "@/components/ReviewSentimentRhythm";
import { ReviewAbnormalAlerts, abnormalQuery } from "@/components/ReviewAbnormalAlerts";
import { ReviewDragon, hasDragon } from "@/components/ReviewDragon";
import { shortlineViewQuery } from "@/shortline/useView";
import { DataState } from "@/components/ui/DataState";
import { exchangeHeadline, yiText } from "@/lib/marketReview";
import { ConsecPremiumCard, CycleCard, MoneyEffectCard } from "@/shortline/EmotionCards";
import { BoardSystemSection, Ledger, LossEffectSection, Matrix, SealQualitySection, ThemeTreeView, Themes } from "@/shortline/FactsPanels";
import { FirstBoardPanel } from "@/shortline/FirstBoardPanel";
import { ReviewCheckSummary } from "@/shortline/ReviewCheckSummary";
import { Slot, type TodayPanels } from "@/shortline/TodayTab";
import { signed } from "@/shortline/format";
import type { ConsecPremium, MoneyEffect } from "@/shortline/types";
import type { ReviewData } from "../pages/DailyReview";
import { BackgroundCharts, GlobalSnapshot, aboveCount, type BackgroundPart } from "./blocks/Background";
import { BreadthCard } from "./blocks/BreadthCard";
import { IndexQuotes } from "./blocks/IndexQuotes";
import { LadderBoard } from "./blocks/LadderBoard";
import { LianbanTable } from "./blocks/Lianban";
import { MetricBand } from "./blocks/MetricBand";
import { PANEL_META, type PanelMeta } from "./panelRegistry";
import { NewsReviewPanel, newsReviewQuery } from "../news/NewsReviewPanel";
import type { PanelVariant } from "./panelVariant";

/** 复盘页带来的「今日情绪」那几块（周期、反馈、天梯、题材树、首板）和两个跳转 */
export interface PanelToday {
  /** 业务日（后端确认过的复盘日） */
  day: string | null;
  panels: TodayPanels;
  onThemes?: (tag?: string) => void;
  onVerify?: () => void;
}

export interface PanelProps {
  data: ReviewData;
  today: PanelToday | null;
  variant: PanelVariant;
}

/** 一句话读数能用到的东西：这一屏的数据，加上各面板自己取、又被顶栏用到的读数 */
export interface TakeawayInput {
  data: ReviewData;
  today: PanelToday | null;
  /** 情绪节奏当天的读数（0–100），由沉浸式页取（和情绪节奏面板同一份缓存） */
  rhythmScore?: number | null;
}

export interface ReviewPanel extends PanelMeta {
  component: ComponentType<PanelProps>;
  /** 一句话读数：没数时返回 null，不拿 0 顶上 */
  takeaway?: (input: TakeawayInput) => string | null;
  /**
   * 本机已有这块要的数据（这一屏已取到的、各面板查询的内存缓存 / 浏览器记住的）：信息流里懒挂载的块直接画、不等滚到附近。
   * 不给 = 没有现成数据可判断，照旧滚到附近才挂。
   */
  local?: (input: TakeawayInput) => boolean;
}

const OFF = { available: false } as const;
const Empty = ({ text }: { text: string }) => <DataState status="empty" emptyText={text} />;
const NoDay = () => <Empty text="复盘日还没确定，先不取数。" />;
const NoToday = () => <Empty text="这一页没有今日情绪数据。" />;

function dated(p: PanelProps, node: (day: string) => ReactNode) {
  return p.data.day ? <>{node(p.data.day)}</> : <NoDay />;
}
function withToday(p: PanelProps, node: (t: PanelToday) => ReactNode) {
  return p.today ? <>{node(p.today)}</> : <NoToday />;
}
/** ReviewData 里预先拼好的节点（行业分布、资金两榜）：按需要补一个 only 属性 */
function pick(node: ReactNode, props: Record<string, unknown>) {
  return isValidElement(node) ? cloneElement(node as ReactElement<Record<string, unknown>>, props) : <>{node}</>;
}
const background = (only: BackgroundPart) => function BackgroundPanel({ data: d }: PanelProps) {
  if (d.variant === "historical") return <Empty text={`${d.day ?? "这一天"}没有市场背景的收盘归档。`} />;
  return <>
    {d.indicatorsError && only !== "trend" && only !== "amount" && <DataState error={d.indicatorsError} errorTitle="趋势与估值没取到" className="mb-2" />}
    <BackgroundCharts page={d.page} trend={d.R.trend} margin={d.R.margin} valuation={d.R.valuation} done={d.ovDone} indicatorsDone={d.indicatorsDone} only={only} />
  </>;
};
const abnormal = (only: "near" | "disclosures" | "monitor") => function AbnormalPanel(p: PanelProps) {
  return dated(p, day => <ReviewAbnormalAlerts key={day} day={day} only={only} />);
};

const done = <T,>(p: TodayPanels[keyof TodayPanels] | undefined): T | null => (p && p.state === "done" ? (p.result as T | null) : null);
/** 今日情绪那几块里这一块已经回来了 */
const got = (key: keyof TodayPanels) => ({ today }: TakeawayInput) => today?.panels[key].state === "done";
/** 按日自己取数的面板：本机有这一天的内容 */
const cached = (has: (day: string) => boolean) => ({ data }: TakeawayInput) => Boolean(data.day && has(data.day));
const background_ = ({ data }: TakeawayInput) => data.ovDone && data.indicatorsDone;
/** 明日验证这一天的视图在内存里（写动作会改它，不进浏览器存储） */
export const hasVerify = (day: string) => shortlineViewQuery.has({ id: "shortline_verify", day, days: undefined });

const VIEWS: Record<string, Pick<ReviewPanel, "component" | "takeaway" | "local">> = {
  band: { component: ({ data }) => <MetricBand data={data} /> },
  intraday: { component: p => dated(p, day => <ReviewIndexIntraday day={day} />), local: cached(hasMarketCharts) },
  limits: {
    component: p => dated(p, day => <ReviewLimitTrend day={day} />),
    local: cached(hasMarketCharts),
    takeaway: ({ data }) => (data.R.short?.zt != null ? `涨停 ${data.R.short.zt}` : null),
  },
  indices: {
    component: ({ data: d }) => d.variant === "historical"
      ? <Empty text={`${d.day ?? "这一天"}没有主要指数的收盘归档。`} />
      // 各组查询各自结束（不互相等）：指数只看趋势那一组，涨跌分布只看涨跌面那一组
      : <IndexQuotes indices={d.R.trend?.indices ?? []} done={d.parts.trend.state !== "loading"} error={d.parts.trend.error ?? ""} onRetry={d.onRetryParts} />,
  },
  breadth: {
    component: ({ data: d }) => <BreadthCard breadth={d.breadth} page={d.page} done={d.parts.breadth.state !== "loading"}
      error={d.breadthError || (d.breadth ? "" : d.parts.breadth.error ?? "")} onRetry={d.onRetryParts} />,
    takeaway: ({ data }) => {
      const head = exchangeHeadline(data.breadth) ?? data.breadth;
      return head?.up != null ? `上涨 ${head.up}` : null;
    },
  },

  rhythm: {
    component: p => dated(p, day => <ReviewSentimentRhythm key={day} day={day} />),
    local: cached(day => rhythmQuery.has(day)),
    takeaway: ({ rhythmScore }) => (rhythmScore == null ? null : `情绪 ${Math.round(rhythmScore)} ${phaseOf(rhythmScore)}`),
  },
  cycle: {
    component: p => withToday(p, t => <Slot p={t.panels.cycle} title="涨停池周期位置">{c => <CycleCard cy={c.cycle ?? OFF} />}</Slot>),
    local: got("cycle"),
    takeaway: ({ today }) => {
      const n = done<{ cycle?: { day_n?: number } }>(today?.panels.cycle)?.cycle?.day_n;
      return n == null ? null : `第 ${n} 天`;
    },
  },
  moneyEffect: {
    component: p => withToday(p, t => <Slot p={t.panels.emotion} title="昨日涨停股表现">{r => <MoneyEffectCard me={r.money_effect ?? (OFF as MoneyEffect)} />}</Slot>),
    local: got("emotion"),
    takeaway: ({ today }) => {
      const me = done<{ money_effect?: MoneyEffect }>(today?.panels.emotion)?.money_effect;
      return me?.available && me.median != null ? `昨涨停 ${signed(me.median)}` : null;
    },
  },
  consecPremium: {
    component: p => withToday(p, t => <Slot p={t.panels.emotion} title="连板溢价">{r => <ConsecPremiumCard cp={r.consec_premium ?? (OFF as ConsecPremium)} />}</Slot>),
    local: got("emotion"),
  },
  feedback: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="昨日强势股分板位反馈">{f => <Matrix fm={f.feedback} />}</Slot>), local: got("facts") },
  lossEffect: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="昨日涨停股亏损分布">{f => <LossEffectSection le={f.loss_effect} />}</Slot>), local: got("facts") },

  ladder: {
    component: p => withToday(p, t => <LadderBoard p={t.panels.ladder} />),
    local: got("ladder"),
    takeaway: ({ today, data }) => {
      const top = done<{ ladder?: { highest?: number | null } }>(today?.panels.ladder)?.ladder?.highest ?? data.R.short?.maxBoards;
      return top == null ? null : `最高 ${top} 板`;
    },
  },
  firstboard: {
    component: p => withToday(p, t => <Slot p={t.panels.firstboard} title="首板明细">{fb => <FirstBoardPanel fb={fb} embedded />}</Slot>),
    local: got("firstboard"),
    takeaway: ({ today }) => {
      const n = done<{ first_count?: number }>(today?.panels.firstboard)?.first_count;
      return n == null ? null : `${n} 只`;
    },
  },
  boardMetrics: { component: p => dated(p, day => <ReviewBoardMetrics key={day} day={day} />), local: cached(hasBoardMetrics) },
  lianban: {
    component: ({ data: d }) => {
      const S = d.R.short;
      if (!S) return d.ovDone ? <Empty text="这一天的涨停池没取到，连板股明细列不出来。" /> : <DataState loading skeleton="table" />;
      if (!S.stocks.some(x => (x.boards ?? 0) >= 2)) return <Empty text="这一天没有 2 板以上的连板股。" />;
      return <LianbanTable short={S} page={d.page} />;
    },
    local: ({ data }) => Boolean(data.R.short),
    takeaway: ({ data }) => {
      const n = data.R.short?.stocks.filter(x => (x.boards ?? 0) >= 2).length;
      return n ? `${n} 只` : null;
    },
  },
  seal: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="封板质量">{f => <SealQualitySection sq={f.seal_quality} />}</Slot>), local: got("facts") },
  boardSystem: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="不同涨跌幅制度表现">{f => <BoardSystemSection bb={f.by_board} />}</Slot>), local: got("facts") },
  brokenPool: { component: p => dated(p, day => <ReviewBrokenPool key={day} day={day} />), local: cached(hasBrokenPool) },

  themeTree: {
    component: p => withToday(p, t => <Slot p={t.panels.themes} title="当日题材">{r => <ThemeTreeView t={r.tree} onOpenThemes={t.onThemes} />}</Slot>),
    local: got("themes"),
    takeaway: ({ today }) => {
      const top = done<{ tree?: { themes?: { tag: string; limit_up: number }[] } }>(today?.panels.themes)?.tree?.themes?.[0];
      return top ? `${top.tag} ${top.limit_up}` : null;
    },
  },
  newsPairing: { component: p => dated(p, day => <NewsReviewPanel key={day} day={day} />), local: cached(day => newsReviewQuery.has(day)) },
  tiers: { component: ({ data }) => <>{data.tiersCard}</> },
  timing: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="首封时段与行业分布">{f => <Themes ts={f.themes} />}</Slot>), local: got("facts") },
  flow: { component: ({ data }) => pick(data.fundsCards, { only: "flow" }), local: ({ data }) => data.fundsDone },
  turnover: { component: ({ data }) => pick(data.fundsCards, { only: "turnover" }), local: ({ data }) => data.fundsDone },
  dragonTrend: {
    component: p => dated(p, day => <ReviewDragon key={day} day={day} only="trend" />),
    local: cached(day => hasDragon(day, "trend")),
  },
  dragonSeats: { component: p => dated(p, day => <ReviewDragon key={day} day={day} only="seats" />), local: cached(day => hasDragon(day, "seats")) },

  abnormalNear: { component: abnormal("near"), local: cached(day => abnormalQuery.has(day)) },
  abnormalDisclosures: { component: abnormal("disclosures"), local: cached(day => abnormalQuery.has(day)) },
  abnormalMonitor: { component: abnormal("monitor"), local: cached(day => abnormalQuery.has(day)) },
  events: {
    component: p => withToday(p, t => <Slot p={t.panels.facts} title="关键盘面事件">{f => <Ledger el={f.events} />}</Slot>),
    local: got("facts"),
    takeaway: ({ today }) => {
      const el = done<{ events?: { available?: boolean; loss_events?: unknown[]; split_events?: unknown[]; gain_events?: unknown[] } }>(today?.panels.facts)?.events;
      if (!el || el.available === false) return null;
      // 名单每类有名额上限，条数不是发生了几次，也不分赚亏计数
      const n = [el.loss_events, el.split_events, el.gain_events].reduce((s, x) => s + (x?.length ?? 0), 0);
      return n ? `${n} 条看点` : null;
    },
  },
  checks: {
    component: p => withToday(p, t => t.day
      ? <ReviewCheckSummary day={t.day} onOpen={t.onVerify ?? (() => {})} />
      : <NoDay />),
    local: ({ today }) => Boolean(today?.day && hasVerify(today.day)),
  },

  trendTable: {
    component: background("trend"),
    local: background_,
    takeaway: ({ data }) => {
      const idx = data.R.trend?.indices ?? [];
      return idx.length ? `20 日线上 ${aboveCount(idx, "ma20")}` : null;
    },
  },
  amounts: {
    component: background("amount"),
    local: background_,
    takeaway: ({ data }) => {
      const T = data.R.trend;
      if (T?.lastAmount == null) return null;
      return `${T.amountDate && data.day && T.amountDate !== data.day ? `${T.amountDate.slice(5)} ` : ""}成交 ${yiText(T.lastAmount)}`;
    },
  },
  margin: { component: background("margin"), local: background_ },
  valuation: {
    component: background("valuation"),
    local: background_,
    takeaway: ({ data }) => (data.R.valuation?.pe != null ? `市盈率 ${data.R.valuation.pe}` : null),
  },
  global: { component: ({ data: d }) => <GlobalSnapshot latest={d.global.latest} indices={d.global.indices} error={d.global.error} done={d.global.done} onDemand={() => d.demand("global")} />, local: ({ data }) => data.global.done },
};

/** 全部面板（顺序 = 信息流顺序）。VIEWS 里缺组件会在这里直接抛错，单测也会拦住 */
export const REVIEW_PANELS: ReviewPanel[] = PANEL_META.map(meta => {
  const view = VIEWS[meta.id];
  if (!view) throw new Error(`面板 ${meta.id} 登记了但没有组件`);
  return { ...meta, ...view };
});
export const reviewPanel = (id: string): ReviewPanel | undefined => REVIEW_PANELS.find(p => p.id === id);
/** 一块（信息流里的一个单元，可能含几块面板）是不是每块都有现成数据：有就直接画，不等滚到附近 */
export function panelsLocal(ids: readonly string[], input: TakeawayInput): boolean {
  return ids.length > 0 && ids.every(id => reviewPanel(id)?.local?.(input) ?? false);
}
/** 组件表里多出来、注册表里没有的 id（应为空；单测用） */
export const ORPHAN_VIEWS = Object.keys(VIEWS).filter(id => !PANEL_META.some(p => p.id === id));
