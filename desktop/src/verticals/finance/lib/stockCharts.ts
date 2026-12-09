/**
 * 个股抽屉走势的取数：分时（视图 stock_minute）和日 K（视图 stock_daily），两样都走常驻取数进程池，查询键全站一份。
 * - 抽屉一打开两样同时取，切「分时 / 日 K」不用再等；看过的票在本页内留 5 分钟，再打开直接出。
 * - 鼠标在股票名上停一下（INTENT_MS）就先取（prefetchStockCharts），点下去时多半已经到了；
 *   带 `data-stock-code` 的行（列表、看板）由外壳统一接悬停（useStockHoverWarm），不用每处自己接。
 * - 服务端先回今天早些时候存下的一份（`stale`）、后台去取新的时，STALE_RETRY_MS 后再要一次，图自己换成新的。
 * 只认 6 位 A 股代码；别的市场抽屉照旧走 kline 工具。
 */
import { useEffect } from "react";
import type { QueryClient } from "@tanstack/react-query";

import { backend } from "./backend";
import { queryKeys } from "./query/keys";

export const INTENT_MS = 120;
const KEEP_MS = 5 * 60_000;
export const STALE_RETRY_MS = 1_500;

/** 下一次什么时候再要：回的是旧的就很快再要一次，否则按平常的节奏 */
export function nextPoll(data: { stale?: boolean } | undefined, base: number | false): number | false {
  return data?.stale ? STALE_RETRY_MS : base;
}

/** 6 位 A 股代码（去掉 SH / SZ / BJ 前后缀）；不是 A 股返回 null */
export function aShareCode(symbol: string): string | null {
  const m = /^(?:(?:SH|SZ|BJ)\.?)?(\d{6})(?:\.(?:SH|SZ|BJ))?$/i.exec(symbol.trim());
  return m ? m[1]! : null;
}

export const minuteQuery = (code: string, live = false) => ({
  queryKey: queryKeys.market.stock("minute", code),
  // 不接 signal：抽屉关了、组件重挂了也让这次取完进缓存（接了 signal 查询库会在没人用时掐掉，悬停预取就白取了）
  queryFn: () => backend.stockMinute(code),
  refetchInterval: (q: { state: { data?: { stale?: boolean } } }) => nextPoll(q.state.data, live ? 30_000 : false),
  staleTime: 20_000, gcTime: KEEP_MS, retry: 1,
});

export const dailyQuery = (code: string) => ({
  queryKey: queryKeys.market.stock("daily", code),
  queryFn: () => backend.stockDaily(code),
  refetchInterval: (q: { state: { data?: { stale?: boolean } } }) => nextPoll(q.state.data, false),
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

/** 会打开个股抽屉的东西：列表行、侧栏条目标 `data-stock-code`，股票名链接（StockLink）标 `data-stock-link` */
export const STOCK_TARGET = "[data-stock-code],[data-stock-link]";

const stockOf = (target: EventTarget | null, selector: string): { el: Element; code: string } | null => {
  const el = target instanceof Element ? target.closest(selector) : null;
  const code = el?.getAttribute("data-stock-code") ?? el?.getAttribute("data-stock-link");
  return el && code ? { el, code } : null;
};

/**
 * 外壳挂一次：鼠标停在带 `data-stock-code` 的行上就先取分时和日 K（同 StockLink 的悬停预取）；
 * 按下去（鼠标、手指都算）就立刻取，不等松手后的点击 —— 抽屉打开时图多半已经在路上或到了。
 */
export function useStockHoverWarm(client: QueryClient): void {
  useEffect(() => {
    const over = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const hit = stockOf(e.target, "[data-stock-code]");
      if (!hit || (e.relatedTarget instanceof Node && hit.el.contains(e.relatedTarget))) return;
      warmStock(client, hit.code);
    };
    const out = (e: PointerEvent) => {
      const hit = stockOf(e.target, "[data-stock-code]");
      if (!hit || (e.relatedTarget instanceof Node && hit.el.contains(e.relatedTarget))) return;
      coolStock();
    };
    const down = (e: PointerEvent) => {
      const hit = stockOf(e.target, STOCK_TARGET);
      if (!hit) return;
      coolStock();
      prefetchStockCharts(client, hit.code);
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("pointerdown", down, true);
    return () => {
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("pointerdown", down, true);
    };
  }, [client]);
}
