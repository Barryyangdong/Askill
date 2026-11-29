/**
 * 盘面的 6 段版面：一份配置，盘面（当日 / 归档 / 历史）、市场快照共用。
 * 每段是若干块，每块只吃 ReviewData（日期、时段、各块数据和完成状态），自己决定画什么；
 * 当日、归档、历史三种来源的差异在 ReviewData 里，不在 JSX 里分三遍写。
 * 复盘页把「今日情绪」那几块（周期、天梯、封板质量、题材树、首封时段、关键事件）作为插槽塞进对应段落。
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
import { MetricBand } from "./blocks/MetricBand";
import { BreadthCard } from "./blocks/BreadthCard";
import { IndexQuotes } from "./blocks/IndexQuotes";
import { BackgroundCharts, GlobalSnapshot } from "./blocks/Background";
import { DragonSummary, LianbanTable } from "./blocks/Lianban";
import { blockWhy } from "./blocks/common";

export type ReviewSectionId = "market" | "emotion" | "relay" | "themes" | "risk" | "background";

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

interface BlockDef { key: string; render: (d: ReviewData, slots: SectionSlots) => ReactNode }
export interface SectionDef { id: ReviewSectionId; title: string; icon: LucideIcon; blocks: BlockDef[] }
export type SectionRenderer = (section: SectionDef, content: ReactNode) => ReactNode;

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

export const REVIEW_SECTIONS: SectionDef[] = [
  { id: "market", title: "市场全景", icon: ChartNoAxesCombined, blocks: [
    { key: "band", render: d => <MetricBand data={d} /> },
    { key: "notices", render: d => <DataNotices d={d} /> },
    { key: "charts", render: d => dated(d, day => <ReviewMarketCharts day={day} revision={d.refreshNonce} />) },
    { key: "indices", render: d => d.variant === "historical" ? null : <IndexQuotes indices={d.R.trend?.indices ?? []} done={d.ovDone} /> },
    { key: "breadth", render: d => <BreadthCard breadth={d.breadth} page={d.page} done={d.ovDone} error={d.breadthError} onRetry={d.onRetry} /> },
    { key: "live", render: d => d.liveAvailable && !d.standalone ? <Link to="/watch" className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">看今日盘中</Link> : null },
  ] },
  { id: "emotion", title: "短线情绪", icon: Activity, blocks: [
    { key: "rhythm", render: (d, s) => <div className="mb-2 grid min-w-0 grid-cols-1 items-start gap-2 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      {dated(d, day => <ReviewSentimentRhythm key={day} day={day} revision={d.refreshNonce} />)}{s.emotionAside}
    </div> },
    { key: "today", render: (_d, s) => s.emotion },
  ] },
  { id: "relay", title: "涨停与接力", icon: Layers3, blocks: [
    { key: "ladder", render: (_d, s) => s.ladder },
    { key: "metrics", render: d => dated(d, day => <ReviewBoardMetrics key={day} day={day} revision={d.refreshNonce} />) },
    { key: "lianban", render: d => <LianbanTable short={d.R.short} page={d.page} /> },
    { key: "seal", render: (_d, s) => s.seal },
    { key: "broken", render: d => dated(d, day => <ReviewBrokenPool key={day} day={day} revision={d.refreshNonce} />) },
  ] },
  { id: "themes", title: "题材与资金", icon: Landmark, blocks: [
    { key: "tree", render: (_d, s) => s.themes },
    { key: "tiers", render: d => d.tiersCard },
    { key: "timing", render: (_d, s) => s.timing },
    { key: "funds", render: d => d.fundsCards },
    { key: "dragon", render: d => dated(d, day => <ReviewDragon key={day} day={day} revision={d.refreshNonce}
      summary={d.R.dragon ? <DragonSummary dragon={d.R.dragon} page={d.page} done={d.fundsDone} /> : undefined} />) },
  ] },
  { id: "risk", title: "风险与验证", icon: ShieldCheck, blocks: [
    { key: "alerts", render: d => dated(d, day => <ReviewAbnormalAlerts key={day} day={day} revision={d.refreshNonce} />) },
    { key: "today", render: (_d, s) => s.risk },
  ] },
  { id: "background", title: "市场背景", icon: Telescope, blocks: [
    { key: "charts", render: d => d.variant === "historical"
      ? <p className="text-body text-3">{d.day} 尚无市场背景收盘归档。</p>
      : <>
        {d.indicatorsError && <DataState error={d.indicatorsError} errorTitle="趋势与估值没取到" className="mb-2" />}
        <BackgroundCharts page={d.page} trend={d.R.trend} margin={d.R.margin} valuation={d.R.valuation} done={d.ovDone} indicatorsDone={d.indicatorsDone} />
      </> },
    { key: "global", render: d => <GlobalSnapshot standalone={d.standalone} indices={d.global.indices} error={d.global.error} done={d.global.done} /> },
  ] },
];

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
