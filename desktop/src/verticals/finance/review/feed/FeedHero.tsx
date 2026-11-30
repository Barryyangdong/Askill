/**
 * 信息流页头：今日结论（程序按规则拼，规则在 ⓘ 里）+ 较昨日的一句变化 + 日期与定稿状态，下面接指标带。
 * 结论区的淡色光晕按当天强弱取色：强 = 涨色、弱 = 跌色、其余中性。
 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { CONCLUSION_RULES, conclusionParts, type ConclusionPart } from "../conclusion";
import { changeSentence, moodOf, type FeedReadings } from "../readingRules";
import { InfoTip } from "../blocks/InfoTip";

export function conclusionOf(r: FeedReadings): ConclusionPart[] {
  return conclusionParts({
    breadthLabel: r.breadthLabel, upShare: r.upShare, limitUp: r.limitUp, limitUpPrev: r.limitUpPrev, highest: r.highest,
    promotion12: r.promotion12, promotion12Prev: r.promotion12Prev, brokenRate: r.brokenRate, brokenRatePrev: r.brokenRatePrev,
  });
}

/** 结论行的几段；compact = 吸顶条里的短版（只留前三段） */
export function ConclusionParts({ parts, compact = false }: { parts: ConclusionPart[]; compact?: boolean }) {
  const shown = compact ? parts.slice(0, 3) : parts;
  // 分隔点跟在前一段后面：换行时不会出现在行首
  return <>{shown.map((p, i) => <span key={p.key} className="whitespace-nowrap">
    <span className={cn("num", p.key === "breadth" && "feed-conclusion-lead")}>{p.text}</span>
    {p.trend && <span className={cn("feed-conclusion-arrow", p.hotter ? "text-up" : "text-down")} aria-label={p.trend === "up" ? "比前一交易日高" : "比前一交易日低"}>{p.trend === "up" ? "↑" : "↓"}</span>}
    {i < shown.length - 1 && <span className="feed-sep" aria-hidden="true">·</span>}
  </span>)}</>;
}

export function FeedHero({ readings, loading, meta, notice, children }: {
  readings: FeedReadings; loading: boolean; meta?: ReactNode; notice?: ReactNode; children?: ReactNode;
}) {
  const parts = conclusionOf(readings);
  const sub = changeSentence(readings);
  return (
    <div id="review-hero" className="feed-hero">
      <div className="feed-hero-card" data-mood={moodOf(readings)} aria-label="盘面结论">
        <div className="feed-hero-top">
          <span className="feed-kicker">今日结论 · 程序按规则生成<InfoTip label="结论行的规则">{CONCLUSION_RULES}</InfoTip></span>
          {meta && <span className="feed-hero-meta">{meta}</span>}
        </div>
        <p className="feed-hero-line">
          {parts.length ? <ConclusionParts parts={parts} />
            : loading ? <span className="skeleton inline-block h-6 w-80 max-w-full align-middle" aria-label="加载中" />
            : <span className="text-3">还没有可以下结论的读数</span>}
        </p>
        <p className="feed-hero-sub num">{sub || (loading ? <span className="skeleton inline-block h-3 w-64 align-middle" aria-hidden="true" /> : "前一交易日的读数还没取到，暂时比不了。")}</p>
        {notice}
      </div>
      {children}
    </div>
  );
}
