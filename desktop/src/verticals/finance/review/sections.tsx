/**
 * 盘面的 6 段版面：一份配置，盘面（当日 / 归档 / 历史）、市场快照共用。
 * 每段是若干块，每块只吃 ReviewData（日期、时段、各块数据和完成状态），自己决定画什么；
 * 当日、归档、历史三种来源的差异在 ReviewData 里，不在 JSX 里分三遍写。
 * 复盘页把「今日情绪」那几块（周期、天梯、封板质量、题材树、首封时段、关键事件）作为插槽塞进对应段落。
 * 每段有哪些块、每块是哪几个面板、按什么顺序，只有一份：面板注册表的信息流版面 FEED_UNITS（review/panelRegistry.ts）。
 * 盘面信息流（shortline/ReviewBoard.tsx）和这里的 6 段都按它排；这里只决定某一块「怎么画」：
 *   · FEED_RENDER：几块要用原来的合成版式（并排的图、复盘页塞进来的插槽）；
 *   · COVERED：插槽一次画了相邻几块（今日情绪那几块），被盖住的块在这里不再单画；
 *   · 局部视图（part，如三所家数）由主体面板一起画；其余按注册表逐个画面板组件。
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
import { FEED_UNITS, REVIEW_SECTION_META, feedUnitsOf, type ReviewSectionId } from "./panelRegistry";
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
 * 合成版式（键 = FEED_UNITS 的 id）：沿用原来的版式（并排的图、复盘页塞进来的插槽）。
 * 没写在这里的块按注册表逐个画面板组件（variant="feed"）—— 新登记的面板不用再来这里加一行。
 */
const FEED_RENDER: Record<string, FeedRender> = {
  "market.charts": d => dated(d, day => <ReviewMarketCharts day={day} revision={d.refreshNonce} />),
  "market.indices": d => d.variant === "historical" ? null : <IndexQuotes indices={d.R.trend?.indices ?? []} done={d.ovDone} />,
  "emotion.rhythm": (d, s) => <div className="mb-2 grid min-w-0 grid-cols-1 items-start gap-2 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
    {dated(d, day => <ReviewSentimentRhythm key={day} day={day} revision={d.refreshNonce} />)}{s.emotionAside}
  </div>,
  "emotion.money": (_d, s) => s.emotion,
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
  "risk.events": (_d, s) => s.risk,
  "background.charts": d => d.variant === "historical"
    ? <p className="text-body text-3">{d.day} 尚无市场背景收盘归档。</p>
    : <>
      {d.indicatorsError && <DataState error={d.indicatorsError} errorTitle="趋势与估值没取到" className="mb-2" />}
      <BackgroundCharts page={d.page} trend={d.R.trend} margin={d.R.margin} valuation={d.R.valuation} done={d.ovDone} indicatorsDone={d.indicatorsDone} />
    </>,
};

/** 不是面板的块（FEED_UNITS 里标了 aux 的：提示条、链接） */
const AUX_RENDER: Record<string, FeedRender> = {
  "market.notices": d => <DataNotices d={d} />,
  "market.live": d => d.liveAvailable && !d.standalone
    ? <Link to="/watch" className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">看今日盘中</Link> : null,
};

/**
 * 插槽一次画了相邻几块时，被盖住的块（键）→ 画它的那一块（值）。
 * 复盘页的今日情绪插槽是整段一起画的；信息流把它们拆开逐块画（ReviewBoard 的 views），不读这张表。
 */
export const COVERED: Record<string, string> = {
  "emotion.cycle": "emotion.rhythm",
  "emotion.premium": "emotion.money",
  "emotion.matrix": "emotion.money",
  "emotion.loss": "emotion.money",
  "relay.firstboard": "relay.ladder",
  "relay.system": "relay.seal",
  "risk.check": "risk.events",
};

const nothing: FeedRender = () => null;

/** 这一块有没有单独的合成版式（信息流没单独写画法时沿用）；没有 = 按注册表逐个画面板 */
export function composedRender(unitId: string): FeedRender | undefined {
  return FEED_RENDER[unitId] ?? AUX_RENDER[unitId];
}

/** 版面自检：合成版式、插槽覆盖的键都是 FEED_UNITS 里的块，覆盖关系指向同一章里排在前面的块 */
export function sectionIssues(): string[] {
  const ids = FEED_UNITS.map(u => u.id);
  const issues: string[] = [];
  for (const key of [...Object.keys(FEED_RENDER), ...Object.keys(AUX_RENDER), ...Object.keys(COVERED)]) {
    if (!ids.includes(key)) issues.push(`${key} 不是信息流版面（FEED_UNITS）里的块`);
  }
  for (const [key, by] of Object.entries(COVERED)) {
    if (!(by in FEED_RENDER)) issues.push(`${key} 由 ${by} 画，但 ${by} 没有合成版式`);
    if (key.split(".")[0] !== by.split(".")[0] || ids.indexOf(by) > ids.indexOf(key)) issues.push(`${key} 要由同一章里排在前面的块来画`);
  }
  for (const u of FEED_UNITS) if (u.aux && !(u.id in AUX_RENDER)) issues.push(`${u.id} 是提示块，但这里没写画法`);
  return issues;
}

function feedPanels(ids: string[]): FeedRender {
  return d => <PanelVariantContext.Provider value="feed">
    {ids.map(id => { const View = reviewPanel(id)!.component; return <View key={id} data={d} today={null} variant="feed" />; })}
  </PanelVariantContext.Provider>;
}

/** 6 段版面：从信息流版面 FEED_UNITS 派生（局部视图跳过：主体面板已经画了），不在这里另列一遍分组 */
export const REVIEW_SECTIONS: SectionDef[] = REVIEW_SECTION_META.map(({ id, title }) => ({
  id, title, icon: SECTION_ICONS[id],
  blocks: feedUnitsOf(id).filter(unit => !unit.part).map(unit => ({
    key: unit.id.slice(id.length + 1),
    panels: unit.panels,
    render: unit.id in COVERED ? nothing : composedRender(unit.id) ?? feedPanels(unit.panels),
  })),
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
