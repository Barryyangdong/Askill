/**
 * 页面代码预取：首屏起来、浏览器空闲时，把各页面的代码一个个先取下来（只取代码，不取数据、不渲染）。
 * 之后点侧栏换页不用再等代码下载和解析，「正在打开页面」基本不出现。
 *
 * - 直接调路由表里各页的 lazy()：和路由用的是同一个 import，换页时路由再调一次就是现成的。
 * - 一次一个、每个都等空闲再取，不和首屏的请求、渲染抢；省流量模式不取。
 * - 只在打包好的页面里做：开发服务器取一页要现编译，一次全取反而拖慢。
 */
type RouteLike = { lazy?: unknown; children?: RouteLike[] };

/** 路由表里所有的页面加载函数（同一个函数只算一次） */
export function lazyLoaders(routes: readonly RouteLike[]): Array<() => unknown> {
  const out = new Set<() => unknown>();
  const visit = (rs: readonly RouteLike[]) => {
    for (const r of rs) {
      if (typeof r.lazy === "function") out.add(r.lazy as () => unknown);
      if (r.children) visit(r.children);
    }
  };
  visit(routes);
  return [...out];
}

type Idle = (cb: () => void) => void;
const idle: Idle = (cb) => {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(cb, { timeout: 3000 });
  else setTimeout(cb, 200);
};

/** 依次取完返回；单个失败（断网、更新后旧文件没了）跳过，换页时路由自己会再取并报错 */
export async function prefetchRoutes(routes: readonly RouteLike[], opts: { idle?: Idle; startDelayMs?: number } = {}): Promise<number> {
  const conn = (globalThis.navigator as { connection?: { saveData?: boolean } } | undefined)?.connection;
  if (conn?.saveData) return 0;
  const wait = opts.idle ?? idle;
  await new Promise((r) => setTimeout(r, opts.startDelayMs ?? 1500));
  let done = 0;
  for (const load of lazyLoaders(routes)) {
    await new Promise<void>((r) => wait(r));
    try { await load(); done += 1; } catch { /* 跳过 */ }
  }
  return done;
}
