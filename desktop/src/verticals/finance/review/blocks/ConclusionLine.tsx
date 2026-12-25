import { exchangeHeadline } from "@/lib/marketReview";
import type { ReviewData } from "../../pages/DailyReview";
import type { ConclusionInput } from "../conclusion";
import { historyReading, useReviewHistory } from "../useReviewExtras";

/** 从这一屏的数据里取结论行要的几项（情绪历史优先，当日整屏补位） */
export function useConclusionInput(data: ReviewData): { input: ConclusionInput; loading: boolean } {
  const history = useReviewHistory(data.day);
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
