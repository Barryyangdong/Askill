/**
 * 个股抽屉走势的取数：分时（视图 stock_minute，腾讯 → 东财先后候补）和日 K（视图 stock_daily），两样都走常驻取数进程池，查询键全站一份。
 * - 抽屉一打开两样同时取，切「分时 / 日 K」不用再等；看过的票在本页内留 5 分钟，再打开直接出。
 * - 鼠标在股票名上停一下（INTENT_MS）就先取（prefetchStockCharts），点下去时多半已经到了；
 *   带 `data-stock-code` 的行（列表、看板）由外壳统一接悬停（useStockHoverWarm），不用每处自己接。
 * - 服务端先回今天早些时候存下的一份（`stale`）、后台去取新的时，STALE_RETRY_MS 后再要一次，图自己换成新的。
 * - 盘中抽屉开着时订阅这只的分时变更（viewStream.ts 的 `stock_minute:<代码>`）：服务端取到新的就推通知、页面马上取；
 *   推得了时轮询退成兜底（PUSHED_FALLBACK_MS），推不了（本机版、断线、盯的票太多）照常 30 秒一轮。
 * - 看过的票浏览器记着（lib/query/lastSeen.ts 的 remembered）：再打开（刷新、隔天）先把记着的那份画出来，同时去取新的、原地换掉。
 *   分时只认今天取到的；日 K 认 DAILY_KEEP_DAYS 天内取到的（历史那些根不会变，最后一根和复权由新取的那份纠正）。存之前去掉 stale。
 * 只认 6 位 A 股代码；别的市场抽屉照旧走 kline 工具。
 */
import { useEffect } from "react";
import type { QueryClient } from "@tanstack/react-query";

import type { StockDaily, StockMinute } from "../../../../../orchestrator/src/finance/contract/stock.ts";
import { beijingText, beijingToday } from "../../../core/lib/beijingTime.ts";
import { backend } from "./backend";
import { queryKeys } from "./query/keys";
import { remembered, type LastSeen } from "./query/lastSeen";
import { PUSHED_FALLBACK_MS } from "./viewStream";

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

export const DAILY_KEEP_DAYS = 30;
const dropStale = <T extends { stale?: boolean }>(v: T): T => { const { stale: _s, ...rest } = v; return rest as T; };
const keptMinute = (v: StockMinute) => Array.isArray(v.points) && v.points.length > 0 && !!v.fetched_at && beijingText(v.fetched_at, "date") === beijingToday();
const keptDaily = (v: StockDaily) => Array.isArray(v.bars) && v.bars.length > 0 && !!v.fetched_at && Date.now() - Date.parse(v.fetched_at) < DAILY_KEEP_DAYS * 86_400_000;
const memo = new Map<string, LastSeen<StockMinute> | LastSeen<StockDaily>>();
function seen<T extends StockMinute | StockDaily>(kind: "minute" | "daily", code: string, keep: (v: T) => boolean): LastSeen<T> {
  const id = `${kind}:${code}`;
  let s = memo.get(id) as LastSeen<T> | undefined;
  if (!s) { s = remembered<T>(queryKeys.market.stock(kind, code), dropStale, keep); memo.set(id, s as LastSeen<StockMinute>); }
  return s;
}

/**
 * 分时图旁那一行（抽屉框下、个股页标题右边）：几点更新；服务端用了候补（腾讯没取到用的东财）时接上那一句；正在换新的写「更新中」。
 * 平时不写来源。
 */
export function minuteNote(d: Pick<StockMinute, "fetched_at" | "fallback">, refreshing = false): string {
  return [d.fetched_at ? `${beijingText(d.fetched_at, "time")} 更新` : null, d.fallback ?? null, refreshing ? "更新中" : null].filter(Boolean).join(" · ");
}

/** 抽屉分时的变更订阅名 */
export const minuteStreamId = (code: string) => `stock_minute:${code}`;

export const minuteQuery = (code: string, live = false, pushed = false) => ({
  queryKey: queryKeys.market.stock("minute", code),
  // 不接 signal：抽屉关了、组件重挂了也让这次取完进缓存（接了 signal 查询库会在没人用时掐掉，悬停预取就白取了）
  queryFn: async () => { const v = await backend.stockMinute(code); seen<StockMinute>("minute", code, keptMinute).save(v); return v; },
  ...(code ? seen<StockMinute>("minute", code, keptMinute).initial() : {}),
  refetchInterval: (q: { state: { data?: { stale?: boolean } } }) => nextPoll(q.state.data, live ? (pushed ? PUSHED_FALLBACK_MS : 30_000) : false),
  staleTime: 20_000, gcTime: KEEP_MS, retry: 1,
});

export const dailyQuery = (code: string) => ({
  queryKey: queryKeys.market.stock("daily", code),
  queryFn: async () => { const v = await backend.stockDaily(code); seen<StockDaily>("daily", code, keptDaily).save(v); return v; },
  ...(code ? seen<StockDaily>("daily", code, keptDaily).initial() : {}),
  refetchInterval: (q: { state: { data?: { stale?: boolean } } }) => nextPoll(q.state.data, false),
  staleTime: 60_000, gcTime: KEEP_MS, retry: 1,
});

/** 短线档案（stock_shortline）：今天的读数用了几分钟前的那份时（stale），一两秒后再要一次就是新的 */
export const dossierQuery = (symbol: string, date?: string) => ({
  queryKey: queryKeys.market.stock("dossier", symbol, date ?? "latest"),
  queryFn: ({ signal }: { signal?: AbortSignal }) => backend.stockDossier(symbol, date, signal),
  refetchInterval: (q: { state: { data?: { stale?: boolean } } }) => nextPoll(q.state.data, false),
  staleTime: 60_000, retry: 1,
});

/** 所属题材（stock_themes）：本机的题材名单，一天才变一次 */
export const themesQuery = (symbol: string) => ({
  queryKey: queryKeys.market.stock("themes", symbol),
  queryFn: ({ signal }: { signal?: AbortSignal }) => backend.stockThemes(symbol, signal),
  staleTime: 10 * 60_000, retry: 1,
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

/** 先把分时、日 K、短线档案、所属题材都取上（已经在缓存里且没过期的不重取）：抽屉里各块一起出来 */
export function prefetchStockCharts(client: QueryClient, symbol: string): void {
  const code = aShareCode(symbol);
  if (!code) return;
  void client.prefetchQuery(minuteQuery(code));
  void client.prefetchQuery(dailyQuery(code));
  void client.prefetchQuery(dossierQuery(code));
  void client.prefetchQuery(themesQuery(code));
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
