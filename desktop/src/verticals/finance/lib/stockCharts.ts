/**
 * 个股抽屉走势的取数：分时（视图 stock_minute）和日 K（视图 stock_daily），两样都走常驻取数进程池，查询键全站一份。
 * - 抽屉一打开两样同时取，切「分时 / 日 K」不用再等；看过的票在本页内留 5 分钟，再打开直接出。
 * - 鼠标在股票名上停一下（INTENT_MS）就先取（prefetchStockCharts），点下去时多半已经到了。
 * 只认 6 位 A 股代码；别的市场抽屉照旧走 kline 工具。
 */
import type { QueryClient } from "@tanstack/react-query";

import { backend } from "./backend";
import { queryKeys } from "./query/keys";

export const INTENT_MS = 120;
const KEEP_MS = 5 * 60_000;

/** 6 位 A 股代码（去掉 SH / SZ / BJ 前后缀）；不是 A 股返回 null */
export function aShareCode(symbol: string): string | null {
  const m = /^(?:(?:SH|SZ|BJ)\.?)?(\d{6})(?:\.(?:SH|SZ|BJ))?$/i.exec(symbol.trim());
  return m ? m[1]! : null;
}

export const minuteQuery = (code: string, live = false) => ({
  queryKey: queryKeys.market.stock("minute", code),
  // 不接 signal：抽屉关了、组件重挂了也让这次取完进缓存（接了 signal 查询库会在没人用时掐掉，悬停预取就白取了）
  queryFn: () => backend.stockMinute(code),
  refetchInterval: live ? 30_000 : (false as const),
  staleTime: 20_000, gcTime: KEEP_MS, retry: 1,
});

export const dailyQuery = (code: string) => ({
  queryKey: queryKeys.market.stock("daily", code),
  queryFn: () => backend.stockDaily(code),
  staleTime: 60_000, gcTime: KEEP_MS, retry: 1,
});

/** 鼠标停一下再取：划过一串名字不会每只都取。同一时刻只有一只在等 */
let intent: ReturnType<typeof setTimeout> | null = null;
export function warmStock(client: QueryClient, symbol: string): void {
  coolStock();
  intent = setTimeout(() => { intent = null; prefetchStockCharts(client, symbol); }, INTENT_MS);
}
export function coolStock(): void {
  if (intent != null) { clearTimeout(intent); intent = null; }
}

/** 先把分时和日 K 取上（已经在缓存里且没过期的不重取） */
export function prefetchStockCharts(client: QueryClient, symbol: string): void {
  const code = aShareCode(symbol);
  if (!code) return;
  void client.prefetchQuery(minuteQuery(code));
  void client.prefetchQuery(dailyQuery(code));
}
