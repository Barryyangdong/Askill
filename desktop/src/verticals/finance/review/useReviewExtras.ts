/** 指标带和结论行要的两份按日序列：情绪历史（近 20 日，带分位）和涨跌停趋势（近 15 日）。都走查询层，和其他页共用请求。 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { limitsQuery } from "@/components/ReviewMarketCharts";
import { shortlineViewQuery } from "@/shortline/useView";
import type { HistoryResult } from "@/shortline/viewTypes";

export type LimitPoint = Awaited<ReturnType<typeof limitsQuery.read>>[number];

export const HISTORY_DAYS = 20;
/** 只要那一天的读数、不用分位的（盯盘「昨日复盘」）：要这么多天就够，本机服务最少给 5 天 */
export const RECENT_DAYS = 5;

/** 一份按日查询的读法：value / error / done（回来了或失败了），retry 只重取没取到的 */
function useDayRead<T>(options: { queryKey: readonly unknown[] }, enabled: boolean) {
  const client = useQueryClient();
  const query = useQuery({ ...(options as Parameters<typeof useQuery>[0]), enabled });
  const error = query.isError ? (query.error instanceof Error ? query.error.message : String(query.error)) : "";
  return {
    value: (query.data as T | undefined) ?? null,
    error,
    done: query.isSuccess || query.isError,
    /** 没取到时再读一遍（不带 refresh：成功的结果在缓存里，失败的不缓存） */
    retry: () => { void client.refetchQueries({ queryKey: options.queryKey, exact: true }); },
  };
}

/** 情绪历史近 20 日：「较昨日」和分位都从这一份来。后台每天备好、定稿的日子在数据仓里，直接要整份 */
export function useReviewHistory(day: string | null, days = HISTORY_DAYS) {
  return useDayRead<HistoryResult>(shortlineViewQuery.options({ id: "shortline_history", day: day ?? "", days }), Boolean(day));
}

export function useLimitSeries(day: string | null) {
  return useDayRead<LimitPoint[]>(limitsQuery.options(day ?? ""), Boolean(day));
}

export { historyReading } from "./percentile";
