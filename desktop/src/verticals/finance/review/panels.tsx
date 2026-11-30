/**
 * 盘面面板注册表：review/panelRegistry.ts 的每条元数据在这里接上组件和一句话读数。
 * 信息流（review/sections.tsx）和沉浸式看板（immersive/）都只读这一张表：
 * 新增面板 = 在 panelRegistry.ts 登记一条 + 在这里给组件，两种模式同时出现，不会漏掉一边。
 *
 * 组件吃同一份输入（PanelProps）：盘面数据 ReviewData + 今日情绪那几块 PanelToday（市场快照页没有，为 null）。
 * variant = "board" 时由看板格画外框和标题，组件只出正文（Panel / EChart 读 panelVariant 上下文）。
 */
import { cloneElement, isValidElement, type ComponentType, type ReactElement, type ReactNode } from "react";
import { ReviewIndexIntraday, ReviewLimitTrend } from "@/components/ReviewMarketCharts";
import { ReviewBoardMetrics } from "@/components/ReviewBoardMetrics";
import { ReviewBrokenPool } from "@/components/ReviewBrokenPool";
import { ReviewSentimentRhythm, phaseOf } from "@/components/ReviewSentimentRhythm";
import { ReviewAbnormalAlerts } from "@/components/ReviewAbnormalAlerts";
import { ReviewDragon } from "@/components/ReviewDragon";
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
import { DragonSummary, LianbanTable } from "./blocks/Lianban";
import { MetricBand } from "./blocks/MetricBand";
import { PANEL_META, type PanelMeta } from "./panelRegistry";
import type { PanelVariant } from "./panelVariant";

/** 复盘页带来的「今日情绪」那几块（周期、反馈、天梯、题材树、首板）和两个跳转 */
export interface PanelToday {
  /** 业务日（后端确认过的复盘日） */
  day: string | null;
  panels: TodayPanels;
  refreshNonce: number;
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
  return dated(p, day => <ReviewAbnormalAlerts key={day} day={day} revision={p.data.refreshNonce} only={only} />);
};

const done = <T,>(p: TodayPanels[keyof TodayPanels] | undefined): T | null => (p && p.state === "done" ? (p.result as T | null) : null);

const VIEWS: Record<string, Pick<ReviewPanel, "component" | "takeaway">> = {
  band: { component: ({ data }) => <MetricBand data={data} /> },
  intraday: { component: p => dated(p, day => <ReviewIndexIntraday day={day} revision={p.data.refreshNonce} />) },
  limits: {
    component: p => dated(p, day => <ReviewLimitTrend day={day} revision={p.data.refreshNonce} />),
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
    component: p => dated(p, day => <ReviewSentimentRhythm key={day} day={day} revision={p.data.refreshNonce} />),
    takeaway: ({ rhythmScore }) => (rhythmScore == null ? null : `情绪 ${Math.round(rhythmScore)} ${phaseOf(rhythmScore)}`),
  },
  cycle: {
    component: p => withToday(p, t => <Slot p={t.panels.cycle} title="涨停池周期位置">{c => <CycleCard cy={c.cycle ?? OFF} />}</Slot>),
    takeaway: ({ today }) => {
      const n = done<{ cycle?: { day_n?: number } }>(today?.panels.cycle)?.cycle?.day_n;
      return n == null ? null : `第 ${n} 天`;
    },
  },
  moneyEffect: {
    component: p => withToday(p, t => <Slot p={t.panels.emotion} title="昨日涨停股表现">{r => <MoneyEffectCard me={r.money_effect ?? (OFF as MoneyEffect)} />}</Slot>),
    takeaway: ({ today }) => {
      const me = done<{ money_effect?: MoneyEffect }>(today?.panels.emotion)?.money_effect;
      return me?.available && me.median != null ? `昨涨停 ${signed(me.median)}` : null;
    },
  },
  consecPremium: {
    component: p => withToday(p, t => <Slot p={t.panels.emotion} title="连板溢价">{r => <ConsecPremiumCard cp={r.consec_premium ?? (OFF as ConsecPremium)} />}</Slot>),
  },
  feedback: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="昨日强势股分板位反馈">{f => <Matrix fm={f.feedback} />}</Slot>) },
  lossEffect: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="昨日涨停股亏损分布">{f => <LossEffectSection le={f.loss_effect} />}</Slot>) },

  ladder: {
    component: p => withToday(p, t => <LadderBoard p={t.panels.ladder} />),
    takeaway: ({ today, data }) => {
      const top = done<{ ladder?: { highest?: number | null } }>(today?.panels.ladder)?.ladder?.highest ?? data.R.short?.maxBoards;
      return top == null ? null : `最高 ${top} 板`;
    },
  },
  firstboard: {
    component: p => withToday(p, t => <Slot p={t.panels.firstboard} title="首板明细">{fb => <FirstBoardPanel fb={fb} embedded />}</Slot>),
    takeaway: ({ today }) => {
      const n = done<{ first_count?: number }>(today?.panels.firstboard)?.first_count;
      return n == null ? null : `${n} 只`;
    },
  },
  boardMetrics: { component: p => dated(p, day => <ReviewBoardMetrics key={day} day={day} revision={p.data.refreshNonce} />) },
  lianban: {
    component: ({ data: d }) => {
      const S = d.R.short;
      if (!S) return d.ovDone ? <Empty text="这一天的涨停池没取到，连板股明细列不出来。" /> : <DataState loading skeleton="table" />;
      if (!S.stocks.some(x => (x.boards ?? 0) >= 2)) return <Empty text="这一天没有 2 板以上的连板股。" />;
      return <LianbanTable short={S} page={d.page} />;
    },
    takeaway: ({ data }) => {
      const n = data.R.short?.stocks.filter(x => (x.boards ?? 0) >= 2).length;
      return n ? `${n} 只` : null;
    },
  },
  seal: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="封板质量">{f => <SealQualitySection sq={f.seal_quality} />}</Slot>) },
  boardSystem: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="不同涨跌幅制度表现">{f => <BoardSystemSection bb={f.by_board} />}</Slot>) },
  brokenPool: { component: p => dated(p, day => <ReviewBrokenPool key={day} day={day} revision={p.data.refreshNonce} />) },

  themeTree: {
    component: p => withToday(p, t => <Slot p={t.panels.themes} title="当日题材">{r => <ThemeTreeView t={r.tree} onOpenThemes={t.onThemes} />}</Slot>),
    takeaway: ({ today }) => {
      const top = done<{ tree?: { themes?: { tag: string; limit_up: number }[] } }>(today?.panels.themes)?.tree?.themes?.[0];
      return top ? `${top.tag} ${top.limit_up}` : null;
    },
  },
  tiers: { component: ({ data }) => <>{data.tiersCard}</> },
  timing: { component: p => withToday(p, t => <Slot p={t.panels.facts} title="首封时段与行业分布">{f => <Themes ts={f.themes} />}</Slot>) },
  flow: { component: ({ data }) => pick(data.fundsCards, { only: "flow" }) },
  turnover: { component: ({ data }) => pick(data.fundsCards, { only: "turnover" }) },
  dragonTrend: {
    component: p => dated(p, day => <ReviewDragon key={day} day={day} revision={p.data.refreshNonce} only="trend"
      summary={p.data.R.dragon ? <DragonSummary dragon={p.data.R.dragon} page={p.data.page} done={p.data.fundsDone} /> : undefined} />),
  },
  dragonSeats: { component: p => dated(p, day => <ReviewDragon key={day} day={day} revision={p.data.refreshNonce} only="seats" />) },

  abnormalNear: { component: abnormal("near") },
  abnormalDisclosures: { component: abnormal("disclosures") },
  abnormalMonitor: { component: abnormal("monitor") },
  events: {
    component: p => withToday(p, t => <Slot p={t.panels.facts} title="关键盘面事件">{f => <Ledger el={f.events} />}</Slot>),
    takeaway: ({ today }) => {
      const el = done<{ events?: { available?: boolean; loss_events?: unknown[]; events?: unknown[] } }>(today?.panels.facts)?.events;
      if (!el || el.available === false) return null;
      return el.loss_events ? `亏钱 ${el.loss_events.length} 起` : el.events ? `${el.events.length} 起` : null;
    },
  },
  checks: {
    component: p => withToday(p, t => t.day
      ? <ReviewCheckSummary day={t.day} refreshNonce={t.refreshNonce} onOpen={t.onVerify ?? (() => {})} />
      : <NoDay />),
  },

  trendTable: {
    component: background("trend"),
    takeaway: ({ data }) => {
      const idx = data.R.trend?.indices ?? [];
      return idx.length ? `20 日线上 ${aboveCount(idx, "ma20")}` : null;
    },
  },
  amounts: {
    component: background("amount"),
    takeaway: ({ data }) => (data.R.trend?.lastAmount != null ? `成交 ${yiText(data.R.trend.lastAmount)}` : null),
  },
  margin: { component: background("margin") },
  valuation: {
    component: background("valuation"),
    takeaway: ({ data }) => (data.R.valuation?.pe != null ? `市盈率 ${data.R.valuation.pe}` : null),
  },
  global: { component: ({ data: d }) => <GlobalSnapshot standalone={d.standalone} indices={d.global.indices} error={d.global.error} done={d.global.done} /> },
};

/** 全部面板（顺序 = 信息流顺序）。VIEWS 里缺组件会在这里直接抛错，单测也会拦住 */
export const REVIEW_PANELS: ReviewPanel[] = PANEL_META.map(meta => {
  const view = VIEWS[meta.id];
  if (!view) throw new Error(`面板 ${meta.id} 登记了但没有组件`);
  return { ...meta, ...view };
});
export const reviewPanel = (id: string): ReviewPanel | undefined => REVIEW_PANELS.find(p => p.id === id);
/** 组件表里多出来、注册表里没有的 id（应为空；单测用） */
export const ORPHAN_VIEWS = Object.keys(VIEWS).filter(id => !PANEL_META.some(p => p.id === id));
