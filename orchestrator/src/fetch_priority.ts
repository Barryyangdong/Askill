/**
 * 取数的「谁在等」:页面请求(有人在等)和后台任务(定时任务、后台服务、过期快照的后台补取)分两档,
 * 常驻取数进程池(pyworker.ts)按档位派活 —— 页面请求不再排在后台的慢任务后面。
 *
 * 档位跟着异步上下文走(AsyncLocalStorage):后台服务在 `startBackgroundServices` 里整体标成后台,
 * 它起的定时器、Promise 都继承这个标记,各服务不用自己一处处传。没有标记 = 有人在等(页面请求、命令行)。
 * 后台里替页面备读数、页面直接读结果的服务,自己再标回 `user`。
 *
 * 本文件是 Core:不含任何垂类概念。
 */
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * `interactive` 比 `user` 再高一档:用户当场点开、正盯着等的那一次(比如点开的一张图),由调用处显式给,不随上下文继承。
 * 进程池里排在所有页面批量取数前面,进程都忙时多起一个接它(pyworker.ts 的 now 档)。
 */
export type FetchPriority = "interactive" | "user" | "background";

const RANK: Record<FetchPriority, number> = { background: 0, user: 1, interactive: 2 };

/** 档位高低:合并进同一次取数时按更高的那档排 */
export function fetchPriorityRank(p: FetchPriority): number {
  return RANK[p];
}

const store = new AsyncLocalStorage<FetchPriority>();

/** 在给定档位下执行 fn(fn 里起的定时器、Promise 都继承这个档位) */
export function withFetchPriority<T>(priority: FetchPriority, fn: () => T): T {
  return store.run(priority, fn);
}

/** 当前的档位;没标过 = 有人在等 */
export function currentFetchPriority(): FetchPriority {
  return store.getStore() ?? "user";
}
