/**
 * 侧栏「随手看」和页面共用的查询定义：同一份数据全站一个 queryKey、一个取法。
 * 侧栏和页面同时挂上时只发一次请求（TanStack Query 合并正在进行的同一查询）；页面重读（写完、轮询）后侧栏跟着换新。
 *
 * - 页面里还是命令式取数的（useEffect + setState），改成 `queryClient.fetchQuery({ ...xxxQuery(), staleTime: 0 })`：
 *   每次都取新的，但和侧栏正在取的那一次合并，结果也写回缓存。
 * - 个人数据（own / app / kb 前缀）只在内存里，不记进浏览器存储；也不在悬停预取里取（lib/pagePrefetch.ts 会拦）。
 */
import { api } from "../api";
import { backend } from "../backend";
import { hallApi } from "../mentorHall";
import { tacticsApi } from "../tactics";
import { tacticsViewQuery as sharedTacticsView } from "../../tactics/tacticsViewQuery";
import { queryKeys } from "./keys";
import { calendarQuery, ledgerQuery as personalLedger } from "./personal";

const MIN5 = 5 * 60_000;

/** 市场资讯消息台：不给日子 = 服务器默认那天（侧栏「快讯」） */
export const newsDeskQuery = (day?: string) => ({
  queryKey: queryKeys.market.panel("news-desk", day || "latest"),
  queryFn: ({ signal }: { signal: AbortSignal }) => backend.newsDesk(day ? { day } : {}, signal),
  staleTime: 60_000,
});

/** 模式与战法库总览（我的模式、战法库两页和侧栏「模式」） */
export const tacticsViewQuery = () => sharedTacticsView;

/** 资料库列表（资料库页和侧栏「研究 · 最近资料」） */
export const myReportsQuery = () => ({
  queryKey: queryKeys.kb.any("my-reports"),
  queryFn: () => api.myReports(),
  staleTime: MIN5,
});

/** 游资圆桌：date 为空 = 最新一天（游资页不带日期打开时和侧栏「人物」是同一份） */
export const mentorBoardQuery = (date = "") => ({
  queryKey: queryKeys.kb.any("mentor-board", date || "latest"),
  queryFn: ({ signal }: { signal: AbortSignal }) => hallApi.board(date, signal),
  staleTime: MIN5,
});

/**
 * 个人台账、事件日历:定义在 personal.ts(只在内存、写后标旧),侧栏和页面用同一份——同一个键只能有一个取法。
 */
export const ledgerQuery = () => personalLedger;
export { calendarQuery };

/** 一个模式的模拟账本，最近一天（我的模式页「今天」那块和侧栏「次日候选」） */
export const modeBookQuery = (id: string) => ({
  queryKey: queryKeys.app.any("mode-book", id),
  queryFn: ({ signal }: { signal: AbortSignal }) => tacticsApi.modeBookGet(id, undefined, signal),
  staleTime: MIN5,
});
