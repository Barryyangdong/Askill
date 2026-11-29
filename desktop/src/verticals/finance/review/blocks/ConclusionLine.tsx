import { exchangeHeadline } from "@/lib/marketReview";
import { cn } from "@/lib/utils";
import type { ReviewData } from "../../pages/DailyReview";
import { CONCLUSION_RULES, conclusionParts, type ConclusionInput } from "../conclusion";
import { historyReading, useReviewHistory } from "../useReviewExtras";
import { InfoTip } from "./InfoTip";

/** 从这一屏的数据里取结论行要的几项（情绪历史优先，当日整屏补位） */
export function useConclusionInput(data: ReviewData): { input: ConclusionInput; loading: boolean } {
  const history = useReviewHistory(data.day, data.refreshNonce);
  const h = history.value;
  const read = (key: string) => historyReading(h, data.day, key);
  const head = exchangeHeadline(data.breadth) ?? data.breadth;
  const zt = read("limit_up"), br = read("broken_rate"), p12 = read("promotion_1to2"), top = read("highest_board");
  const S = data.R.short;
  return {
    input: {
      breadthLabel: head?.label ?? null, upShare: head?.upShare ?? null,
      limitUp: S?.zt ?? zt.value, limitUpPrev: zt.prev,
      highest: S?.maxBoards ?? top.value,
      promotion12: p12.value ?? S?.promotion?.find(t => t.from === 1)?.rate ?? null, promotion12Prev: p12.prev,
      brokenRate: br.value, brokenRatePrev: br.prev,
    },
    loading: !history.done && !data.ovDone,
  };
}

/** 顶部一行结论：「普涨 · 涨停 146 · 最高 5 板 · 1进2 32% ↑ · 炸板率 14% ↓」，规则在 ⓘ 里 */
export function ConclusionLine({ data, meta }: { data: ReviewData; meta?: React.ReactNode }) {
  const { input, loading } = useConclusionInput(data);
  const parts = conclusionParts(input);
  return (
    <div className="review-conclusion" aria-label="盘面结论">
      <p className="review-conclusion-text">
        {parts.length === 0
          ? <span className="text-3">{loading ? <span className="skeleton inline-block h-4 w-64 align-middle" aria-label="加载中" /> : "还没有可以下结论的读数"}</span>
          : parts.map((p, i) => <span key={p.key} className="whitespace-nowrap">
              {i > 0 && <span className="mx-2 text-4" aria-hidden="true">·</span>}
              <span className={cn("num", p.key === "breadth" ? "font-semibold text-1" : "text-1")}>{p.text}</span>
              {p.trend && <span className={cn("ml-0.5", p.hotter ? "text-up" : "text-down")} aria-label={p.trend === "up" ? "比前一交易日高" : "比前一交易日低"}>{p.trend === "up" ? "↑" : "↓"}</span>}
            </span>)}
        <InfoTip label="结论行的规则">{CONCLUSION_RULES}</InfoTip>
      </p>
      {meta && <div className="review-conclusion-meta">{meta}</div>}
    </div>
  );
}
