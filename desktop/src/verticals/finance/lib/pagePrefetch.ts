/**
 * 页面公开读数预取：鼠标停在侧栏 / 底部导航的入口上约 120ms，先把那一页的代码和公开读数取上，点下去时多半已经到了。
 * 进了某一页，空闲时再顺手预取它的「邻居」（如进复盘顺手取题材、历史与统计）。照个股名悬停预取（lib/stockCharts.ts）的做法。
 *
 * 登记表：地址 → 预取函数 `(client) => …`。各页在自己的文件里导出预取函数，登记只要一行（见 pagePrefetchTable.ts）：
 *   registerPagePrefetch("/shortline", fromModule(() => import("@/pages/Shortline"), m => m.prefetchReview));
 *
 * 规矩：
 * - 只取全市场公开读数（queryKey 以 `mkt` 开头）。交给预取函数的 client 拦住别的前缀（个人台账、持仓、自选、模式……），
 *   预取函数一律用 `client.prefetchQuery(def.options(params))` / `client.fetchQuery(...)`，不要用 cachedQuery 的 read()（绕过拦截）。
 * - 同一页 PREFETCH_GAP_MS 内不重复预取；已经新鲜的查询 prefetchQuery 本来就不重取。
 * - 标签页在后台（document.hidden）、省流量模式、2G 网络不预取。
 * - 预取失败不报：页面打开时照常取、照常显示原因。
 */
import type { QueryClient, QueryKey } from "@tanstack/react-query";

import { MARKET } from "./query/keys.ts";
import { loadRouteCode } from "./routePrefetch.ts";

export type PagePrefetch = (client: QueryClient) => unknown;

export const INTENT_MS = 120;
export const PREFETCH_GAP_MS = 60_000;

const table = new Map<string, PagePrefetch[]>();
const neighbors = new Map<string, string[]>();
const lastRun = new Map<string, number>();

const pathOf = (to: string) => to.replace(/[?#].*$/, "").replace(/(.)\/$/, "$1") || "/";

/** 登记一页的预取函数（同一页可以登记多个，按登记顺序都调）；返回撤销函数（测试用） */
export function registerPagePrefetch(path: string, prefetch: PagePrefetch): () => void {
  const key = pathOf(path);
  const list = table.get(key) ?? [];
  list.push(prefetch);
  table.set(key, list);
  return () => {
    const now = table.get(key)?.filter(fn => fn !== prefetch) ?? [];
    if (now.length) table.set(key, now); else table.delete(key);
  };
}

/** 进了 path 这一页以后，空闲时顺手预取哪些页（只取公开读数和代码） */
export function registerNeighbors(path: string, next: readonly string[]): void {
  neighbors.set(pathOf(path), next.map(pathOf));
}

/** 预取函数在页面模块里：用到时才加载模块（顺带就是那一页的代码），再调模块导出的预取函数 */
export function fromModule<M>(load: () => Promise<M>, pick: (module: M) => PagePrefetch | undefined): PagePrefetch {
  return async client => pick(await load())?.(client);
}

/** 只放行公开读数的查询：个人数据（own / app / kb）一律不预取 */
export function isPublicKey(key: QueryKey | undefined): boolean {
  return Array.isArray(key) && key[0] === MARKET;
}

/** 交给预取函数的 client：prefetchQuery / fetchQuery / ensureQueryData 只放行公开读数，其余方法照原样 */
export function publicOnly(client: QueryClient): QueryClient {
  return new Proxy(client, {
    get(target, prop) {
      if (prop === "prefetchQuery") {
        return (options: { queryKey?: QueryKey }) => isPublicKey(options?.queryKey) ? target.prefetchQuery(options as never) : Promise.resolve();
      }
      if (prop === "fetchQuery" || prop === "ensureQueryData") {
        return (options: { queryKey?: QueryKey }) => isPublicKey(options?.queryKey)
          ? (target[prop] as (o: unknown) => Promise<unknown>)(options)
          : Promise.reject(new Error("预取只取公开读数"));
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** 这会儿适不适合预取：标签页在后台、省流量、2G 都不取 */
export function canPrefetch(): boolean {
  const doc = globalThis.document as { hidden?: boolean } | undefined;
  if (doc?.hidden) return false;
  const conn = (globalThis.navigator as { connection?: { saveData?: boolean; effectiveType?: string } } | undefined)?.connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType === "slow-2g" || conn?.effectiveType === "2g") return false;
  return true;
}

export interface PrefetchOptions {
  now?: number;
  /** 测试用：替换取代码的函数 */
  loadCode?: (path: string) => unknown;
}

/**
 * 预取一页：那一页的代码 + 登记过的公开读数。同一页 PREFETCH_GAP_MS 内只做一次；不适合预取时不做。
 * 返回 true = 这次做了。
 */
export function prefetchPage(client: QueryClient, to: string, opts: PrefetchOptions = {}): boolean {
  if (!canPrefetch()) return false;
  const path = pathOf(to);
  const now = opts.now ?? Date.now();
  const last = lastRun.get(path);
  if (last !== undefined && now - last < PREFETCH_GAP_MS) return false;
  lastRun.set(path, now);
  if (lastRun.size > 100) lastRun.delete(lastRun.keys().next().value!);
  void Promise.resolve((opts.loadCode ?? loadRouteCode)(path)).catch(() => undefined);
  const guarded = publicOnly(client);
  for (const prefetch of table.get(path) ?? []) {
    try { void Promise.resolve(prefetch(guarded)).catch(() => undefined); } catch { /* 预取失败不报 */ }
  }
  return true;
}

/** 鼠标停一下再取：划过一串入口不会每个都取。同一时刻只有一个在等 */
let intent: ReturnType<typeof setTimeout> | null = null;
export function warmPage(client: QueryClient, to: string, opts: PrefetchOptions = {}): void {
  coolPage();
  intent = setTimeout(() => { intent = null; prefetchPage(client, to, opts); }, INTENT_MS);
}
export function coolPage(): void {
  if (intent != null) { clearTimeout(intent); intent = null; }
}

type Idle = (cb: () => void) => void;
const idle: Idle = (cb) => {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(cb, { timeout: 3000 });
  else setTimeout(cb, 300);
};

/** 进了一页：空闲时把它的邻居一个个预取上（不和这一页自己的首屏请求抢） */
export function prefetchNeighbors(client: QueryClient, pathname: string, opts: PrefetchOptions & { idle?: Idle } = {}): string[] {
  const next = (neighbors.get(pathOf(pathname)) ?? []).filter(p => p !== pathOf(pathname));
  const wait = opts.idle ?? idle;
  let i = 0;
  const step = () => {
    const path = next[i++];
    if (!path) return;
    prefetchPage(client, path, opts);
    wait(step);
  };
  if (next.length) wait(step);
  return next;
}

/** 测试用：清空登记表和去重记录 */
export function resetPagePrefetch(): void {
  table.clear(); neighbors.clear(); lastRun.clear(); coolPage();
}
