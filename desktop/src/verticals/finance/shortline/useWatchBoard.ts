/**
 * 盯盘 · 盘中四个面板的轮询：和 3 秒一轮的盯盘轮询分开，一条查询四个面板共用。
 * 多久再问听后端的 `poll_ms`（交易时段 15 秒，第一次还在取时 2 秒，其余 1–2 分钟）；页面切走时停，切回来立刻问一次；
 * 没取到时隔多久再问走全站那一套（lib/query/pollRules.ts），上一次的内容留着。后端各块按自己的间隔取数，这里问得再勤也不会多打源站。
 * 后台进程常备着读数时，算好新的一轮后端推一条通知（lib/viewStream.ts），这里马上取，轮询放慢成 60 秒兜底；
 * 打开时先摆出浏览器记住的上一次（lib/query/lastSeen.ts），再换成最新的。
 * 取法见 watch/taggedPoll.ts：常备着时 GET 带指纹，没变回 304 沿用上一份。
 */
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PUSHED_FALLBACK_MS, subscribeView, usePushed } from "@/lib/viewStream";
import { queryKeys } from "@/lib/query/keys";
import { lastSeen } from "@/lib/query/lastSeen";
import { pollEvery, refetchOnPush } from "@/lib/query/pollRules";
import { cleanReason } from "./api";
import { taggedPoll } from "./watch/taggedPoll";
import type { WatchBoardView } from "./watchTypes";

export const watchBoardKey = queryKeys.market.watch("board");
const BOARD_VIEW = "shortline_watch_board";
/** 上一次看到的盘中面板：打开时先摆出来（lastSeen.ts） */
const remembered = lastSeen<WatchBoardView>(watchBoardKey);
export const pollBoard = taggedPoll<WatchBoardView>(BOARD_VIEW);

export interface WatchBoard { view: WatchBoardView | null; error: string | null }

export function useWatchBoard(enabled = true): WatchBoard {
  // 后台算好新的一轮时后端推通知，马上取；有推送时轮询只当兜底（viewStream.ts）
  const pushedNow = usePushed(BOARD_VIEW);
  const read = useQuery({
    queryKey: watchBoardKey,
    enabled,
    queryFn: async ({ signal }) => {
      const v = await pollBoard("all", {}, { action: "poll" }, signal);
      remembered.save(v);
      return v;
    },
    ...remembered.initial(),
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: false,
    refetchInterval: pollEvery<WatchBoardView>(query => (pushedNow ? PUSHED_FALLBACK_MS : Math.max(2_000, query.state.data?.poll_ms ?? 15_000))),
  });
  const client = useQueryClient();
  useEffect(() => (enabled ? subscribeView(BOARD_VIEW, () => refetchOnPush(client, watchBoardKey)) : undefined), [enabled, client]);
  return {
    view: read.data ?? null,
    error: read.isError ? cleanReason(read.error instanceof Error ? read.error.message : String(read.error)) || "原因不明" : null,
  };
}
