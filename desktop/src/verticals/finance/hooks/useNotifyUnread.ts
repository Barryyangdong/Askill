import { useQuery } from "@tanstack/react-query";
import { pollEvery } from "@/lib/query/pollRules";

import { backend } from "@/lib/backend";
import type { NotifyOverview } from "@/lib/notify";
import { queryClient } from "@/lib/query/client";
import { queryKeys } from "@/lib/query/keys";

const POLL_MS = 120_000;

/** 收件箱总览：侧栏未读数和收件箱页共用这一份 */
export const notifyKey = queryKeys.app.notify();

/**
 * 收件箱写完（标已读、清空、立即运行……）把后端回的最新总览放进查询缓存：侧栏未读数立刻跟上。
 * 取代以前的 NOTIFY_CHANGED 全局事件。
 */
/** 内存里现有的收件箱总览（没有就 null）：收件箱页拿它当首帧 */
export function peekNotify(): NotifyOverview | null {
  return queryClient.getQueryData<NotifyOverview>(notifyKey) ?? null;
}

export function publishNotify(overview: NotifyOverview) {
  queryClient.setQueryData(notifyKey, overview);
}

/**
 * 侧栏「提醒」的未读数:页面在前台时每 2 分钟查一次（切走即停，切回来立刻问一次），收件箱有变化时立刻跟上。
 * 后端没起来时保持上一次的数,不报错。慢回来的旧结果不会盖掉新的（同一查询同时只有一个请求）。
 */
export function useNotifyUnread(): number {
  const read = useQuery({
    queryKey: notifyKey,
    queryFn: ({ signal }) => backend.notify(signal),
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: pollEvery(POLL_MS),
    refetchIntervalInBackground: false,
  });
  return read.data?.inbox.unread ?? 0;
}
