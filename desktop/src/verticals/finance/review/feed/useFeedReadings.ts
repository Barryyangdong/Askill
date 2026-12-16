import { useMemo } from "react";
import type { ReviewData } from "../../pages/DailyReview";
import type { TodayPanels } from "@/shortline/TodayTab";
import type { Panel } from "@/shortline/api";
import type { FeedReadings, FeedSectionId } from "../readingRules";
import { useLimitSeries, useReviewHistory } from "../useReviewExtras";
import type { BandFallback } from "../blocks/MetricBand";
import { collectReadings } from "./readings";

const done = <T,>(p: Panel<T>): T | null => (p.state === "done" ? p.result : null);

/** 这一屏已经取到的数 → 信息流的读数；外加每章「还有来源没回来」的标记和指标带的现成读数 */
export function useFeedReadings(data: ReviewData, panels: TodayPanels): {
  readings: FeedReadings; pending: Record<FeedSectionId, boolean>; band: BandFallback; comparisonLoading: boolean;
} {
  const history = useReviewHistory(data.day);
  const limits = useLimitSeries(data.day);
  const readings = useMemo(() => collectReadings({
    day: data.day, R: data.R, breadth: data.breadth, history: history.value, limits: limits.value,
    emotion: done(panels.emotion), facts: done(panels.facts), themes: done(panels.themes),
    firstboard: done(panels.firstboard), cycle: done(panels.cycle), ladder: done(panels.ladder),
  }), [data.day, data.R, data.breadth, history.value, limits.value, panels]);
  const waiting = (p: Panel<unknown>) => p.state === "loading";
  const part = (key: keyof ReviewData["parts"]) => data.parts[key].state === "loading";
  const e = done(panels.emotion), f = done(panels.facts);
  return {
    readings,
    comparisonLoading: !data.day || !history.done || !limits.done || part("trend") || waiting(panels.emotion) || waiting(panels.facts),
    pending: {
      market: part("breadth") || part("trend"),
      emotion: waiting(panels.emotion),
      relay: waiting(panels.ladder) && part("limits"),
      themes: waiting(panels.themes),
      risk: waiting(panels.facts),
      background: part("trend"),
    },
    band: {
      limitUp: e?.promotion?.limit_up_count ?? null,
      highest: e?.ladder_gap?.available === false ? null : e?.ladder_gap?.highest ?? null,
      moneyMedian: e?.money_effect?.available === false ? null : e?.money_effect?.median ?? null,
      promotion12: e?.promotion?.available === false ? null : e?.promotion?.tiers?.["1进2"]?.rate ?? null,
      brokenRate: f?.seal_quality?.available === false ? null : f?.seal_quality?.broken_rate ?? null,
      pending: waiting(panels.emotion),
    },
  };
}
