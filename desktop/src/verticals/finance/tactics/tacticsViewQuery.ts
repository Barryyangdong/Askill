/**
 * 战法库、我的模式、模式栏目的侧栏共用同一份战法视图：哪边先取到，另一边进来就直接显示，不再各取各的、各转各的。
 * 鼠标移到「模式」入口上就先取（prefetchTacticsView）。只在内存里，不存浏览器（自己的战法和模拟账本不落到本地存储）。
 */
import { useCallback, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { queryKeys } from "@/lib/query/keys";
import { tacticsApi, type TacticsView } from "@/lib/tactics";

export const TACTICS_VIEW_KEY = queryKeys.app.any("tactics-view");
const FRESH_MS = 5 * 60_000;

export const tacticsViewQuery = {
  queryKey: TACTICS_VIEW_KEY,
  queryFn: ({ signal }: { signal: AbortSignal }) => tacticsApi.view(signal),
  staleTime: FRESH_MS,
};

/** 页面自己要一份最新的：正在取的那次直接拿来用，不另发 */
export const fetchTacticsView = (client: QueryClient): Promise<TacticsView> =>
  client.fetchQuery({ ...tacticsViewQuery, staleTime: 0 });

export function prefetchTacticsView(client: QueryClient): void {
  void client.prefetchQuery(tacticsViewQuery);
}

/** 页面手里的那份视图：起点是共用缓存里已有的（有就不转圈），每次更新同时写回缓存，侧栏跟着变 */
export function useSharedTacticsView(): [TacticsView | null, (v: TacticsView) => void, QueryClient] {
  const client = useQueryClient();
  const [view, setLocal] = useState<TacticsView | null>(() => client.getQueryData<TacticsView>(TACTICS_VIEW_KEY) ?? null);
  const setView = useCallback((v: TacticsView) => { setLocal(v); client.setQueryData(TACTICS_VIEW_KEY, v); }, [client]);
  return [view, setView, client];
}
