/**
 * 个股抽屉走势的取数：分时（视图 stock_minute，腾讯 → 东财先后候补）和日 K（视图 stock_daily），两样都走常驻取数进程池，查询键全站一份。
 * - 抽屉一打开两样同时取，切「分时 / 日 K」不用再等；看过的票在本页内留 5 分钟，再打开直接出。
 * - 鼠标在股票名上停一下（INTENT_MS）就先取（prefetchStockCharts），点下去时多半已经到了；
 *   带 `data-stock-code` 的行（列表、看板）由外壳统一接悬停（useStockHoverWarm），不用每处自己接。
 * - 本机服务先回今天早些时候存下的一份（`stale`）、后台去取新的时，隔一两秒再要、没补好就越隔越久（STALE_QUICK_MS），图自己换成新的。
 * - 盘中抽屉开着时订阅这只的分时变更（viewStream.ts 的 `stock_minute:<代码>`）：后台进程取到新的就推通知、页面马上取；
 *   推得了时轮询退成兜底（PUSHED_FALLBACK_MS），推不了（没有后台进程、断线、盯的票太多）照常 30 秒一轮。
 * - 看过的票浏览器记着（lib/query/lastSeen.ts 的 remembered）：再打开（刷新、隔天）先把记着的那份画出来，同时去取新的、原地换掉。
 *   所属题材同样记着。分时只认今天取到的；日 K 认 DAILY_KEEP_DAYS 天内取到的（历史那些根不会变，最后一根和复权由新取的那份纠正）。存之前去掉 stale。
 * 只认 6 位 A 股代码；别的市场抽屉照旧走 kline 工具。
 */
import { useEffect } from "react";
import { hashKey, isServer, type QueryClient } from "@tanstack/react-query";

import type { StockDaily, StockMinute, StockThemes } from "../../../../../orchestrator/src/finance/contract/stock.ts";
import { beijingText, beijingToday } from "../../../core/lib/beijingTime.ts";
import { backend } from "./backend";
import { noteStale, STALE_QUICK_MS, staleOr, staleRefetch } from "./query/cached";
import { queryKeys } from "./query/keys";
import { remembered, type LastSeen } from "./query/lastSeen";
import { pollEvery } from "./query/pollRules";
import { PUSHED_FALLBACK_MS } from "./viewStream";
import { lookBackDay } from "./stockPage";
import { dossierQuery } from "./stockQueries";
import { effectiveCalendar, useTradingDayStore } from "./tradingDay";

export const INTENT_MS = 120;
/** 服务端渲染（测试）里不留计时器，不然进程要干等到点才退 */
const KEEP_MS = isServer ? Infinity : 5 * 60_000;

/** 下一次什么时候再要：回的是旧的就很快再要（隔 1.5 / 3 / 6 / 12 秒，补好就停），否则按平常的节奏 */
const nextAsk = (every: number | false) => pollEvery<unknown>((q) => staleOr(every, staleRefetch(q, STALE_QUICK_MS)));

/** 6 位 A 股代码（去掉 SH / SZ / BJ 前后缀）；不是 A 股返回 null */
export function aShareCode(symbol: string): string | null {
  const m = /^(?:(?:SH|SZ|BJ)\.?)?(\d{6})(?:\.(?:SH|SZ|BJ))?$/i.exec(symbol.trim());
  return m ? m[1]! : null;
}

export const DAILY_KEEP_DAYS = 30;
const dropStale = <T extends object>(v: T): T => { const { stale: _s, ...rest } = v as T & { stale?: boolean }; return rest as T; };
const keptMinute = (v: StockMinute) => Array.isArray(v.points) && v.points.length > 0 && !!v.fetched_at && beijingText(v.fetched_at, "date") === beijingToday();
const keptDaily = (v: StockDaily) => Array.isArray(v.bars) && v.bars.length > 0 && !!v.fetched_at && Date.now() - Date.parse(v.fetched_at) < DAILY_KEEP_DAYS * 86_400_000;
const keptThemes = (v: StockThemes) => Array.isArray(v.themes) && v.themes.length > 0;
const memo = new Map<string, LastSeen<StockMinute> | LastSeen<StockDaily> | LastSeen<StockThemes>>();
function seen<T extends StockMinute | StockDaily | StockThemes>(kind: "minute" | "daily" | "themes", code: string, keep: (v: T) => boolean): LastSeen<T> {
  const id = `${kind}:${code}`;
  let s = memo.get(id) as LastSeen<T> | undefined;
  if (!s) { s = remembered<T>(queryKeys.market.stock(kind, code), dropStale, keep); memo.set(id, s as LastSeen<StockMinute>); }
  return s;
}

/**
 * 分时图旁那一行（抽屉框下、个股页标题右边）：几点更新；取数用了候补（腾讯没取到用的东财）时接上那一句；正在换新的写「更新中」。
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
  queryFn: async () => { const v = await backend.stockMinute(code); noteStale(hashKey(queryKeys.market.stock("minute", code)), v); seen<StockMinute>("minute", code, keptMinute).save(v); return v; },
  ...(code ? seen<StockMinute>("minute", code, keptMinute).initial() : {}),
  refetchInterval: nextAsk(live ? (pushed ? PUSHED_FALLBACK_MS : 30_000) : false),
  staleTime: 20_000, gcTime: KEEP_MS,
});

export const dailyQuery = (code: string) => ({
  queryKey: queryKeys.market.stock("daily", code),
  queryFn: async () => { const v = await backend.stockDaily(code); noteStale(hashKey(queryKeys.market.stock("daily", code)), v); seen<StockDaily>("daily", code, keptDaily).save(v); return v; },
  ...(code ? seen<StockDaily>("daily", code, keptDaily).initial() : {}),
  refetchInterval: nextAsk(false),
  staleTime: 60_000, gcTime: KEEP_MS,
});

/** 所属题材（stock_themes）：本机的题材名单，一天才变一次 */
export const themesQuery = (symbol: string) => ({
  queryKey: queryKeys.market.stock("themes", symbol),
  queryFn: async ({ signal }: { signal?: AbortSignal }) => {
    const v = await backend.stockThemes(symbol, signal);
    if (keptThemes(v)) seen<StockThemes>("themes", symbol, keptThemes).save(v);
    return v;
  },
  ...(symbol ? seen<StockThemes>("themes", symbol, keptThemes).initial() : {}),
  staleTime: 10 * 60_000,
});

/** 鼠标停一下再取：划过一串名字不会每只都取。同一时刻只有一只在等 */
let intent: ReturnType<typeof setTimeout> | null = null;
export function warmStock(client: QueryClient, symbol: string, date?: string): void {
  coolStock();
  intent = setTimeout(() => { intent = null; prefetchStockCharts(client, symbol, date); }, INTENT_MS);
}
export function coolStock(): void {
  if (intent != null) { clearTimeout(intent); intent = null; }
}

/**
 * 先把分时、日 K、短线档案、所属题材都取上（已经在缓存里且没过期的不重取）：抽屉里各块一起出来。
 * `date` 是抽屉会带着打开的那一天（复盘页的股票名带着复盘日）：档案按天存，预取的要和抽屉要的是同一份，不然白取一次
 * （带的就是此刻这个交易日时，抽屉要的是不带日子的那份，见 lookBackDay）。
 */
export function prefetchStockCharts(client: QueryClient, symbol: string, date?: string): void {
  const code = aShareCode(symbol);
  if (!code) return;
  void client.prefetchQuery(minuteQuery(code));
  void client.prefetchQuery(dailyQuery(code));
  void client.prefetchQuery(dossierQuery.options({ symbol: code, date: lookBackDay(date, effectiveCalendar(useTradingDayStore.getState())) }));
  void client.prefetchQuery(themesQuery(code));
}

/** 会打开个股抽屉的东西：列表行、侧栏条目标 `data-stock-code`，股票名链接（StockLink）标 `data-stock-link` */
export const STOCK_TARGET = "[data-stock-code],[data-stock-link]";

/** 股票名链接带着哪一天去开抽屉，写在 `data-stock-day` 上：按下去的那次预取要和抽屉要的档案是同一天的 */
const stockOf = (target: EventTarget | null, selector: string): { el: Element; code: string; day?: string } | null => {
  const el = target instanceof Element ? target.closest(selector) : null;
  const code = el?.getAttribute("data-stock-code") ?? el?.getAttribute("data-stock-link");
  return el && code ? { el, code, day: el.getAttribute("data-stock-day") ?? undefined } : null;
};

/**
 * 外壳挂一次：鼠标停在带 `data-stock-code` 的行上就先取分时和日 K（同 StockLink 的悬停预取）；
 * 按下去（鼠标、手指都算）就立刻取，不等松手后的点击 —— 抽屉打开时图多半已经在路上或到了。
 * `onIntent`：要点开股票的苗头一出现（停在行上、按下去）就叫一声，抽屉用它确认正文的代码已经在取。
 */
export function useStockHoverWarm(client: QueryClient, onIntent?: () => void): void {
  useEffect(() => {
    const over = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const hit = stockOf(e.target, "[data-stock-code]");
      if (!hit || (e.relatedTarget instanceof Node && hit.el.contains(e.relatedTarget))) return;
      onIntent?.();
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
      onIntent?.();
      prefetchStockCharts(client, hit.code, hit.day);
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("pointerdown", down, true);
    return () => {
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("pointerdown", down, true);
    };
  }, [client, onIntent]);
}
