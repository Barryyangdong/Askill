/** 交易日期和定稿状态常驻，计算摘要按需展开。 */
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { CONCLUSION_RULES, conclusionParts, type ConclusionPart } from "../conclusion";
import { changeSentence, type FeedReadings } from "../readingRules";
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

export function FeedHero({ heading, readings, loading, meta, notice, map, children }: {
  heading?: HTMLElement | null; readings: FeedReadings; loading: boolean; meta?: ReactNode; notice?: ReactNode; map?: ReactNode; children?: ReactNode;
}) {
  const parts = conclusionOf(readings);
  const sub = changeSentence(readings);
  const strip = <div className="feed-hero-top">
        {meta && <span className="feed-hero-meta">{meta}</span>}
        {notice}
        <details>
          <summary>收盘摘要 <ChevronDown size={13} /></summary>
          <div className="feed-hero-line">
            {parts.length ? <ConclusionParts parts={parts} /> : loading ? "正在取数…" : "暂无可核验读数"}
            <InfoTip label="摘要规则">{CONCLUSION_RULES}</InfoTip>
          </div>
          {sub && <p className="feed-hero-sub num">{sub}</p>}
        </details>
      </div>;
  return (
    <div id="review-hero" className="feed-hero">
      {heading ? createPortal(strip, heading) : strip}
      {children}
      {map}
    </div>
  );
}
