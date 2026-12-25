/**
 * 任务中心的两份列表：后台任务（辩论、回测）和深度研究。走查询层，各自缓存、各自轮询；
 * 深研那一份和个股页读的是同一份（query/personal.ts 的 runsQuery）。详情只在任务页按需读（Tasks.tsx 里按 seq 增量取）。
 */
import { useQuery } from "@tanstack/react-query";
import { backend, type BackgroundJob, type RunListItem } from "./backend";
import { queryKeys } from "./query/keys";
import { runsQuery } from "./query/personal";
import { pollEvery } from "./query/pollRules";
import { taskRows } from "./taskResults";

export const taskJobsKey = queryKeys.own.any("task-jobs");

/** 有进行中的任务 5 秒看一次，没有时 45 秒；翻到更早的深研那一页不再轮询 */
export function useTaskLists(before?: string) {
  const options = { staleTime: 0, refetchOnWindowFocus: true, refetchOnReconnect: true };
  const interval = (active: boolean) => active ? 5_000 : 45_000;
  const jobs = useQuery({
    ...options, queryKey: taskJobsKey,
    queryFn: ({ signal }) => backend.backgroundJobs(signal),
    refetchInterval: pollEvery<BackgroundJob[]>(q => interval(taskRows(q.state.data ?? [], []).some(row => row.group === "active"))),
  });
  const runs = useQuery({
    ...runsQuery(before), ...options,
    refetchInterval: pollEvery<RunListItem[]>(q => before ? false : interval(taskRows([], q.state.data ?? []).some(row => row.group === "active"))),
  });
  return { jobs, runs };
}
