/**
 * 个人数据的查询：台账（自选、观察条件、论点、笔记……）、持仓、事件日历、研究归档。
 *
 * 🔴 只在内存里（TanStack Query 的缓存）：不 remember、不进 localStorage / sessionStorage / IndexedDB，也不拿去预取——预取只预取公开读数。
 * 同一份数据全站一个查询键：外壳读过台账，进页面不再等第二遍。
 */
import type { QueryClient } from "@tanstack/react-query";
import { backend } from "../backend.ts";
import type { CostMethod } from "../holdings.ts";
import { queryKeys } from "./keys.ts";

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

/** 事件日历：自选、持仓的公司事件和到期的观察、待办（侧栏也用 10 天这一份） */
export const calendarQuery = (days: number) => ({
  queryKey: queryKeys.own.any("calendar", days),
  queryFn: () => backend.calendar({ days }),
  staleTime: 5 * 60_000,
});

/** 研究归档（最近 N 次运行）：个股页的栏目近况用 */
export const runsQuery = (limit: number) => ({
  queryKey: queryKeys.kb.any("runs", limit),
  queryFn: ({ signal }: { signal: AbortSignal }) => backend.runs(limit, signal),
  staleTime: 30_000,
});

/** 内存里现有的那份日历（没有就 null）：自己取数的页面拿它当首帧 */
export function peekCalendar(client: QueryClient, days: number) {
  return client.getQueryData<Awaited<ReturnType<typeof backend.calendar>>>(calendarQuery(days).queryKey) ?? null;
}
/** 自己取到的日历放回查询层：侧栏、今日速览、总览下次直接用 */
export function publishCalendar(client: QueryClient, days: number, value: Awaited<ReturnType<typeof backend.calendar>>) {
  client.setQueryData(calendarQuery(days).queryKey, value);
}
