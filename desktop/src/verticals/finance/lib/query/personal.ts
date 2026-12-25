/**
 * 个人数据的查询：台账（自选、观察条件、论点、笔记……）、持仓、事件日历、研究归档。
 *
 * 🔴 只在内存里（TanStack Query 的缓存）：不 remember、不进 localStorage / sessionStorage / IndexedDB，也不拿去预取——预取只预取公开读数。
 * 同一份数据全站一个查询键：外壳读过台账，进页面不再等第二遍。
 */
import { hashKey, type QueryClient } from "@tanstack/react-query";
import { backend } from "../backend.ts";
import type { CostMethod } from "../holdings.ts";
import { noteStale, staleRefetch, takeRefresh } from "./cached.ts";
import { queryKeys } from "./keys.ts";
import { pollEvery } from "./pollRules.ts";

/** 台账整份：各页面共用一个查询键；10 秒内不重取 */
export const ledgerQuery = {
  queryKey: queryKeys.own.any("ledger"),
  queryFn: () => backend.ledger(),
  staleTime: 10_000,
  // 没读到就报没读到，由用户点重试；不自动再打一遍
  retry: false,
};

/**
 * 非组件代码取台账：新鲜就用缓存，正在取就并进那一次。
 * fresh = 一定去服务器读(仍并进正在取的那一次):页面自己的「重读」用它——写完正文、跨窗口核对冲突时
 * 不能拿 10 秒内的缓存当最新(首屏照样先摆缓存那份,见各页 useState 初值)。
 */
export function readLedger(client: QueryClient, opts: { fresh?: boolean } = {}) {
  return client.fetchQuery(opts.fresh ? { ...ledgerQuery, staleTime: 0 } : ledgerQuery);
}

/** 持仓（按成本法）：总览、自选页「持仓」标记共用 */
export const holdingsQuery = (method: CostMethod) => ({
  queryKey: queryKeys.own.any("holdings", method),
  queryFn: () => backend.holdings(method),
  staleTime: 30_000,
});

/** 点过「重新取数」、后台还没取完的日历（按查询）：接着要的时候带上那一刻，本机服务只把之后取的当新的 */
const calendarSince = new Map<string, string>();

/**
 * 事件日历：自选、持仓的公司事件和到期的观察、待办（日历页、侧栏、总览、今日速览都用它）。
 * 本机服务先给手上的、后台补缺的（stale），补齐前过几秒再取一次；「重新取数」走 forceFetch。
 */
export const calendarQuery = (days: number) => {
  const queryKey = queryKeys.own.any("calendar", days);
  const hash = hashKey(queryKey);
  return {
    queryKey,
    queryFn: async () => {
      const refresh = takeRefresh(queryKey);
      const since = refresh ? undefined : calendarSince.get(hash);
      const value = await backend.calendar({ days, refresh, since });
      const stale = noteStale(hash, value);
      if (!stale) calendarSince.delete(hash);
      else if (refresh) calendarSince.set(hash, value.generated_at);
      return value;
    },
    staleTime: 5 * 60_000,
    refetchInterval: pollEvery<unknown>((query) => staleRefetch(query)),
  };
};

/** 任务页一页放多少条深研 */
export const RUN_PAGE_SIZE = 50;
export const taskRunsKey = (before?: string) => queryKeys.own.any("task-runs", before ?? null);
/** 研究归档（最近的运行，before = 往前翻一页）：任务按钮、任务页、个股页读的是同一份。多取一条是为了知道还有没有下一页 */
export const runsQuery = (before?: string) => ({
  queryKey: taskRunsKey(before),
  queryFn: ({ signal }: { signal: AbortSignal }) => backend.runs(RUN_PAGE_SIZE + 1, signal, before),
  staleTime: 30_000,
});
