/**
 * 情绪复盘的「表头 + 今日情绪几块」：`shortline`(定业务日 + 情绪四项)和按同一天的盘面事实、题材与首板、情绪周期、连板天梯同时发出。
 * 复盘日先用本机核对过的交易日历估（tradingDay.ts 的 reviewDayGuess，和后端同一口径），不等页头那一次往返；
 * 日历没核对过（第一次打开、取不到）才等页头定日子。后端定下的日子和估的不一样时以后端为准。
 * 盘面页（pages/Shortline.tsx）和沉浸式看板共用，同 key 的请求全站只发一次。
 * 页面右上角「刷新」用 useMarketRefresh：屏上所有行情查询带 refresh=1 重取。
 */
import { useMemo, useSyncExternalStore } from "react";
import { useIsFetching, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { refreshQueries } from "@/lib/query/cached";
import { useReviewDayGuess } from "@/lib/tradingDay";
import { queryKeys } from "@/lib/query/keys";
import {
  LOADING, badDayReason, blocksFailed, blocksOf, emotionFailed, emotionOf, shortlinePageQuery,
  type BlockQuery, type DayHead, type Panel,
} from "./api";
import type { TodayPanels } from "./TodayTab";
import type { EmotionResult } from "./types";

const noop = () => () => {};

const BLOCKS: { query: BlockQuery; ids: string[] }[] = [
  { query: "shortline_facts", ids: ["facts"] },
  { query: "shortline_themes", ids: ["themes", "firstboard"] },
  { query: "shortline_cycle", ids: ["cycle"] },
  { query: "shortline_ladder", ids: ["ladder"] },
];

/**
 * date 不给 = 后端解析的默认复盘日。blocks = false：只要复盘日，不取今日情绪那几块。
 * 🔴 屏上的日期一律用后端回来的那天，不用浏览器本地「今天」。
 */
export function useReviewDay({ date, blocks }: { date: string | undefined; blocks: boolean }) {
  const headRead = useQuery(shortlinePageQuery.options({ query: "shortline", ids: ["emotion"], date }));
  // 首帧（含服务端渲染）不算「在取」：市场解读等不等复盘日的分页直接挂上，不先挂一句「正在确定复盘日…」
  const mounted = useSyncExternalStore(noop, () => true, () => false);
  const headBusy = mounted && headRead.isPending;
  const headError = headRead.isError ? headRead.error : null;
  const r = useMemo(() => headRead.data ? emotionOf(headRead.data, date) : headError ? emotionFailed(headError, date) : null,
    [headRead.data, headError, date]);
  const head: DayHead | null = r?.head ?? null;
  const defaultDay = r?.defaultDay ?? null;
  const emotion = (r?.emotion ?? LOADING) as Panel<EmotionResult>;
  // 页头还在路上：先用本机日历估的复盘日（核对过才有），各分页和下面几块凭它同时发请求
  const guess = useReviewDayGuess(date);
  const day = head ? head.day : guess;
  // 这天不能复盘(不是交易日 / 还没到)或没拿到复盘日:整页一句话,其余分页也不去取
  const bad = date && defaultDay && date > defaultDay
    ? `所选日期晚于最近已收盘交易日 ${defaultDay}`
    : headBusy ? null : badDayReason(emotion);
  const noDay = head && !headBusy && !bad && !day ? head.contextError ?? "没拿到复盘日" : null;
  const blocked = bad ?? noDay;

  const ready = blocks && !blocked && Boolean(day);
  const reads = useQueries({
    queries: BLOCKS.map(({ query, ids }) => ({ ...shortlinePageQuery.options({ query, ids, date: day ?? undefined }), enabled: ready })),
  });
  const settled = reads.flatMap(read => [read.data, read.isError ? read.error : null]);
  const panels = useMemo(() => {
    const out: TodayPanels = { emotion, facts: LOADING, themes: LOADING, firstboard: LOADING, cycle: LOADING, ladder: LOADING };
    if (blocks && head && !headBusy && (blocked || !day)) {
      const none = { state: "done", status: "missing", result: null, why: blocked ?? "没拿到复盘日", settled: null, cached: false, fetched_at: null } as const;
      Object.assign(out, { facts: none, themes: none, firstboard: none, cycle: none, ladder: none });
    } else if (ready) {
      BLOCKS.forEach(({ ids }, i) => {
        const data = settled[i * 2] as Parameters<typeof blocksOf>[0] | undefined;
        const error = settled[i * 2 + 1];
        const got = data ? blocksOf(data, ids, day!) : error ? blocksFailed(error, ids) : null;
        if (got) Object.assign(out, got);
      });
    }
    return out;
    // settled 按内容展开进依赖：查询结果没变就是同一份面板
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emotion, blocks, head, headBusy, blocked, day, ready, ...settled]);
  return { head, defaultDay, day, panels, headBusy, bad, noDay, blocked };
}

/** 页面右上角「刷新」：屏上所有行情查询带 refresh=1 重取；busy = 还有行情查询在取 */
export function useMarketRefresh() {
  const client = useQueryClient();
  const busy = useIsFetching({ queryKey: queryKeys.market.all }) > 0;
  return { busy, refresh: () => refreshQueries(client, { queryKey: queryKeys.market.all }) };
}
