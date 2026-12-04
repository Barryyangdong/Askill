/**
 * 盯盘 · 盘中四个面板的轮询：和 3 秒一轮的盯盘轮询分开，一条查询四个面板共用。
 * 多久再问听后端的 `poll_ms`（交易时段 15 秒，第一次还在取时 2 秒，其余 1–2 分钟）；页面切走时停，切回来立刻问一次；
 * 失败 30 秒后再试，上一次的内容留着。后端各块按自己的间隔取数，这里问得再勤也不会多打源站。
 */
import { useQuery } from "@tanstack/react-query";
import { callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { cleanReason } from "./api";
import type { WatchBoardView } from "./watchTypes";

export const watchBoardKey = queryKeys.market.watch("board");

export interface WatchBoard { view: WatchBoardView | null; error: string | null }

export function useWatchBoard(enabled = true): WatchBoard {
  const read = useQuery({
    queryKey: watchBoardKey,
    enabled,
    queryFn: ({ signal }) => callBackend<WatchBoardView>("/view/shortline_watch_board", { method: "POST", signal, body: JSON.stringify({ action: "poll" }) }),
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: false,
    refetchInterval: query => (query.state.status === "error" ? 30_000 : Math.max(2_000, query.state.data?.poll_ms ?? 15_000)),
  });
  return {
    view: read.data ?? null,
    error: read.isError ? cleanReason(read.error instanceof Error ? read.error.message : String(read.error)) || "原因不明" : null,
  };
}
