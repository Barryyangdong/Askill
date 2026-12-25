/**
 * 页面代码预取：首屏起来、浏览器空闲时，把最常去的几页的代码一个个先取下来（只取代码，不取数据、不渲染）。
 * 其余页面等鼠标停到入口上再取（lib/pagePrefetch.ts），不一打开就把全站下一遍。
 *
 * - 直接调路由表里那一页的 lazy()：和路由用的是同一个 import，换页时路由再调一次就是现成的。
 * - 一次一个、每个都等空闲再取，不和首屏的请求、渲染抢；省流量模式不取。
 * - 只在打包好的页面里做：开发服务器取一页要现编译。
 */
import { matchRoutes, type RouteObject } from "react-router-dom";

import { MOBILE_TABS } from "./nav.ts";

type RouteLike = { path?: string; lazy?: unknown; children?: RouteLike[] };

/** 最常去的几页：手机底栏那五个（桌面上也是各栏目的第一页） */
export const COMMON_PAGES: readonly string[] = MOBILE_TABS.map((t) => t.to);

type Idle = (cb: () => void) => void;
const idle: Idle = (cb) => {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(cb, { timeout: 3000 });
  else setTimeout(cb, 200);
};

/** 依次取完返回取到几页；单个失败（断网、更新后旧文件没了）跳过，换页时路由自己会再取并报错 */
export async function prefetchRoutes(paths: readonly string[], opts: { idle?: Idle; startDelayMs?: number; routes?: readonly RouteLike[] } = {}): Promise<number> {
  const conn = (globalThis.navigator as { connection?: { saveData?: boolean } } | undefined)?.connection;
  if (conn?.saveData) return 0;
  const wait = opts.idle ?? idle;
  await new Promise((r) => setTimeout(r, opts.startDelayMs ?? 1500));
  let done = 0;
  for (const path of paths) {
    await new Promise<void>((r) => wait(r));
    done += await loadRouteCode(path, opts.routes);
  }
  return done;
}

// ---------------------------------------------------------------- 按地址取一页的代码

/** 路由表（main.tsx 起来时交进来；路由表引用 Layout，Layout 不能反过来引用路由表） */
let routeTable: readonly RouteLike[] = [];
export function setRouteTable(routes: readonly RouteLike[]): void {
  routeTable = routes;
}

/**
 * 取下这个地址那一页的代码（悬停在导航入口上时用）。和路由用的是同一个 lazy()，模块只下载一次；
 * 已经加载过、路由把 lazy 收走了的，什么都不做。失败不报，换页时路由自己会再取并报错。
 */
export async function loadRouteCode(pathname: string, routes: readonly RouteLike[] = routeTable): Promise<number> {
  const matches = matchRoutes(routes as RouteObject[], pathname) ?? [];
  let loaded = 0;
  for (const { route } of matches) {
    const lazy = (route as RouteLike).lazy;
    if (typeof lazy !== "function") continue;
    try { await (lazy as () => unknown)(); loaded += 1; } catch { /* 跳过 */ }
  }
  return loaded;
}
