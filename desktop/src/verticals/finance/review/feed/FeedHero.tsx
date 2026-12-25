/** 页头：交易日期和定稿状态放进标题行；标题下面常显一句话（这一天怎么了），再往下是指标带和总览。 */
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { dayLine } from "../dayLine";
import type { FeedReadings } from "../readingRules";
import { DayLine } from "./DayLine";

export function FeedHero({ heading, readings, loading, settling = false, meta, notice, map, onTheme, onReview, children }: {
  heading?: HTMLElement | null; readings: FeedReadings; loading: boolean;
  /** 一句话要用的读数还有没回来的 */
  settling?: boolean;
  meta?: ReactNode; notice?: ReactNode; map?: ReactNode;
  /** 点一句话里的题材名：进题材页看这条线 */
  onTheme?: (tag: string) => void;
  /** 句尾的「AI 解读」 */
  onReview?: () => void;
  children?: ReactNode;
}) {
  const strip = <div className="feed-hero-top">
    {meta && <span className="feed-hero-meta">{meta}</span>}
    {notice}
  </div>;
  return (
    <div id="review-hero" className="feed-hero">
      {heading ? createPortal(strip, heading) : strip}
      <DayLine parts={dayLine(readings)} loading={loading} settling={settling} onTheme={onTheme} onReview={onReview} />
      {children}
      {map}
    </div>
  );
}
