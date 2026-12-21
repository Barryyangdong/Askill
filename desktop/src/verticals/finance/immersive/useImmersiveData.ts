/**
 * 沉浸式复盘的取数：和盘面页（pages/Shortline.tsx 的 ReviewWorkspace）同一套口径、同一批接口，
 * 所以走的是同一份缓存 —— 从盘面进来不会再取一遍。
 * 日期 / 时态来自全局交易日（usePageTradingDay，和地址 ?date=&mode= 双向同步）。
 */
import { useQueryClient } from "@tanstack/react-query";
import { refreshQueries } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { useReviewDay } from "@/shortline/useReviewDay";
import { usePageTradingDay } from "@/lib/tradingDay";

/** blocks = false：只要复盘日（题材以外的看板，如历史与统计），不取盘面那几块 */
export function useImmersiveDay({ blocks = true }: { blocks?: boolean } = {}) {
  const td = usePageTradingDay();
  // 跟着最新 → 不带日期（后端默认复盘日）；钉了某天 → 那天
  const date = td.pinned ? td.date : undefined;
  const live = td.mode === "intraday" && !date;
  const { day, defaultDay, panels, headBusy, blocked } = useReviewDay({ date, blocks });
  // 只要「重取」这个动作，不订阅有没有在取：订阅了的话每个查询开始、结束，整个看板都重画一遍
  const client = useQueryClient();

  return {
    td, date, live, day, panels, headBusy, blocked, refresh: () => { void refreshQueries(client, { queryKey: queryKeys.market.all }); },
    /** 盘面那一屏的入参：钉了日子等后端确认过再取（非交易日不白取一遍） */
    marketReady: !date || Boolean(day),
    recentDay: live ? null : defaultDay ?? td.latest,
    mode: live ? "live" as const : "close" as const,
  };
}
export type ImmersiveDay = ReturnType<typeof useImmersiveDay>;
