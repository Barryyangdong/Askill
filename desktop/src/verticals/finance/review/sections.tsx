/**
 * 盘面的 6 段版面：一份配置，盘面（当日 / 归档 / 历史）、市场快照共用。
 * 每段是若干块，每块只吃 ReviewData（日期、时段、各块数据和完成状态），自己决定画什么；
 * 当日、归档、历史三种来源的差异在 ReviewData 里，不在 JSX 里分三遍写。
 * 复盘页把「今日情绪」那几块（周期、天梯、封板质量、题材树、首封时段、关键事件）作为插槽塞进对应段落。
 * 每段有哪些面板、按什么顺序，来自面板注册表（review/panelRegistry.ts + review/panels.tsx），沉浸式看板读的是同一张表。
 */
import { Fragment, type ReactNode } from "react";
import { Activity, ChartNoAxesCombined, Landmark, Layers3, ShieldCheck, Telescope, type LucideIcon } from "lucide-react";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { ReviewMarketCharts } from "@/components/ReviewMarketCharts";
import { ReviewBoardMetrics } from "@/components/ReviewBoardMetrics";
import { ReviewBrokenPool } from "@/components/ReviewBrokenPool";
import { ReviewSentimentRhythm } from "@/components/ReviewSentimentRhythm";
import { ReviewAbnormalAlerts } from "@/components/ReviewAbnormalAlerts";
import { ReviewDragon } from "@/components/ReviewDragon";
import { DataState } from "@/components/ui/DataState";
import { Notice } from "@/components/ui/Notice";
import type { ReviewData } from "../pages/DailyReview";
import { IndexQuotes } from "./blocks/IndexQuotes";
import { BackgroundCharts } from "./blocks/Background";
import { DragonSummary, LianbanTable } from "./blocks/Lianban";
import { blockWhy } from "./blocks/common";
import { REVIEW_SECTION_META, feedBlocksOf, type ReviewSectionId } from "./panelRegistry";
import { PanelVariantContext } from "./panelVariant";
import { reviewPanel } from "./panels";

export type { ReviewSectionId };

/** 复盘页塞进各段的插槽（今日情绪那几块）；市场快照页不传 */
export interface SectionSlots {
  /** 情绪段右栏（涨停池周期位置） */
  emotionAside?: ReactNode;
  /** 情绪段下半（昨日强势股反馈、分板位反馈） */
  emotion?: ReactNode;
  /** 接力段：连板天梯 + 晋级漏斗（带 id="review-ladder"） */
  ladder?: ReactNode;
  /** 接力段：封板质量与涨跌幅制度 */
  seal?: ReactNode;
  /** 题材段开头：当日题材树 */
  themes?: ReactNode;
  /** 题材段：首封时段分布 */
  timing?: ReactNode;
  /** 风险段末尾：关键盘面事件、次日验证入口 */
  risk?: ReactNode;
}

/** 一块：panels = 这一块画的是注册表里的哪几个面板（提示条、链接这类不是面板的为空） */
interface BlockDef { key: string; panels: string[]; render: (d: ReviewData, slots: SectionSlots) => ReactNode }
export interface SectionDef { id: ReviewSectionId; title: string; icon: LucideIcon; blocks: BlockDef[] }
export type SectionRenderer = (section: SectionDef, content: ReactNode) => ReactNode;
type FeedRender = BlockDef["render"];

/** 整屏取数出了问题：一条状态（没取到给原因和重试；缺了几块只列名字，原因在悬停里） */
function DataNotices({ d }: { d: ReviewData }) {
  const page = d.page;
  if (d.pageErr && !page) return <DataState error={d.pageErr} errorTitle="这一屏没取到" onRetry={d.onRetry} className="mb-2" />;
  const missing = page?.blocks.filter(b => b.status === "failed" || b.status === "missing") ?? [];
  const partial = page?.blocks.filter(b => b.status === "partial") ?? [];
  const fallback = page?.blocks.filter(b => b.via_fallback) ?? [];
  if (!d.pageErr && !missing.length && !partial.length && !fallback.length) return null;
  const parts = [
    missing.length ? `缺 ${missing.map(b => b.title).join("、")}` : "",
    partial.length ? `${partial.map(b => b.title).join("、")} 只取到一部分` : "",
    fallback.length ? `${fallback.map(b => b.title).join("、")} 换了备用来源` : "",
  ].filter(Boolean);
  const detail = [d.pageErr ?? "", ...missing.map(b => `${b.title}:${blockWhy(b)}`), ...fallback.map(b => `${b.title}:${b.via_fallback!.note}`)].filter(Boolean).join("\n");
  return <Notice className="mb-2 text-caption text-2"><span title={detail}>{d.pageErr ? "部分指标未取得" : "数据不全"} · {parts.join(" · ")}</span></Notice>;
}

const dated = (d: ReviewData, node: (day: string) => ReactNode) => d.day ? node(d.day) : null;

const SECTION_ICONS: Record<ReviewSectionId, LucideIcon> = {
  market: ChartNoAxesCombined, emotion: Activity, relay: Layers3, themes: Landmark, risk: ShieldCheck, background: Telescope,
};

/**
 * 信息流里几个面板合成一块时怎么画（键 = 段.块）：合成的块沿用原来的版式（并排的图、复盘页塞进来的插槽）。
 * 没写在这里的块按注册表逐个画面板组件（variant="feed"）—— 新登记的面板不用再来这里加一行。
 */
const FEED_RENDER: Record<string, FeedRender> = {
  "market.charts": d => dated(d, day => <ReviewMarketCharts day={day} revision={d.refreshNonce} />),
  "market.indices": d => d.variant === "historical" ? null : <IndexQuotes indices={d.R.trend?.indices ?? []} done={d.ovDone} />,
  "emotion.rhythm": (d, s) => <div className="mb-2 grid min-w-0 grid-cols-1 items-start gap-2 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
    {dated(d, day => <ReviewSentimentRhythm key={day} day={day} revision={d.refreshNonce} />)}{s.emotionAside}
  </div>,
  "emotion.today-emotion": (_d, s) => s.emotion,
  "relay.ladder": (_d, s) => s.ladder,
  "relay.metrics": d => dated(d, day => <ReviewBoardMetrics key={day} day={day} revision={d.refreshNonce} />),
  "relay.lianban": d => <LianbanTable short={d.R.short} page={d.page} />,
  "relay.seal": (_d, s) => s.seal,
  "relay.broken": d => dated(d, day => <ReviewBrokenPool key={day} day={day} revision={d.refreshNonce} />),
  "themes.tree": (_d, s) => s.themes,
  "themes.tiers": d => d.tiersCard,
  "themes.timing": (_d, s) => s.timing,
  "themes.funds": d => d.fundsCards,
  "themes.dragon": d => dated(d, day => <ReviewDragon key={day} day={day} revision={d.refreshNonce}
    summary={d.R.dragon ? <DragonSummary dragon={d.R.dragon} page={d.page} done={d.fundsDone} /> : undefined} />),
  "risk.alerts": d => dated(d, day => <ReviewAbnormalAlerts key={day} day={day} revision={d.refreshNonce} />),
  "risk.today-risk": (_d, s) => s.risk,
  "background.charts": d => d.variant === "historical"
    ? <p className="text-body text-3">{d.day} 尚无市场背景收盘归档。</p>
    : <>
      {d.indicatorsError && <DataState error={d.indicatorsError} errorTitle="趋势与估值没取到" className="mb-2" />}
      <BackgroundCharts page={d.page} trend={d.R.trend} margin={d.R.margin} valuation={d.R.valuation} done={d.ovDone} indicatorsDone={d.indicatorsDone} />
    </>,
};

/** 不是面板的块（提示条、链接）：排在某个面板块后面 */
const AUX_BLOCKS: { section: ReviewSectionId; after: string; key: string; render: FeedRender }[] = [
  { section: "market", after: "band", key: "notices", render: d => <DataNotices d={d} /> },
  { section: "market", after: "breadth", key: "live", render: d => d.liveAvailable && !d.standalone
    ? <Link to="/watch" className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">看今日盘中</Link> : null },
];

function feedPanels(ids: string[]): FeedRender {
  return d => <PanelVariantContext.Provider value="feed">
    {ids.map(id => { const View = reviewPanel(id)!.component; return <View key={id} data={d} today={null} variant="feed" />; })}
  </PanelVariantContext.Provider>;
}

/** 6 段版面：从面板注册表派生（review/panelRegistry.ts 的 section / feedBlock），不在这里另列一遍面板 */
export const REVIEW_SECTIONS: SectionDef[] = REVIEW_SECTION_META.map(({ id, title }) => ({
  id, title, icon: SECTION_ICONS[id],
  blocks: feedBlocksOf(id).flatMap(block => [
    { key: block.key, panels: block.panels, render: FEED_RENDER[`${id}.${block.key}`] ?? feedPanels(block.panels) },
    ...AUX_BLOCKS.filter(aux => aux.section === id && aux.after === block.key).map(aux => ({ key: aux.key, panels: [], render: aux.render })),
  ]),
}));

function defaultRenderer(section: SectionDef, content: ReactNode) {
  const Icon = section.icon;
  return <section id={`review-${section.id}`} tabIndex={-1} aria-labelledby={`review-heading-${section.id}`} className="review-chapter">
    <h2 id={`review-heading-${section.id}`}><Icon size={16} strokeWidth={1.75} aria-hidden="true" />{section.title}</h2>
    {content}
  </section>;
}

/** 按配置画 6 段；renderSection 决定每段的外壳（复盘页加锚点和插槽位置，快照页用默认） */
export function ReviewSections({ data, renderSection = defaultRenderer, slots = {} }: { data: ReviewData; renderSection?: SectionRenderer; slots?: SectionSlots }) {
  return <>{REVIEW_SECTIONS.map(section => <Fragment key={section.id}>
    {renderSection(section, <>{section.blocks.map(block => <Fragment key={block.key}>{block.render(data, slots)}</Fragment>)}</>)}
  </Fragment>)}</>;
}

export { defaultRenderer as renderReviewSection };
