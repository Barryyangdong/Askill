import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";

import { backend } from "@/lib/backend";
import type { NotifyOverview } from "@/lib/notify";
import { notifyKey } from "@/hooks/useNotifyUnread";

/**
 * 提醒发到哪：和侧栏未读数、「提醒」页共用那一份总览（同一个查询，不另起一路）。
 * `refresh` 当场重取一次（接上、断开之后各处马上跟着变）；它每次渲染都是同一个函数，可以放心写进 effect 的依赖。
 */
export function useChannels(): { settings: NotifyOverview["settings"] | null; refresh: () => Promise<NotifyOverview | null> } {
  const read = useQuery({
    queryKey: notifyKey,
    queryFn: ({ signal }) => backend.notify(signal),
    staleTime: 30_000,
    retry: false,
  });
  const { refetch } = read;
  const refresh = useCallback(async () => (await refetch()).data ?? null, [refetch]);
  return { settings: read.data?.settings ?? null, refresh };
}
