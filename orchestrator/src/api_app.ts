/**
 * 本机 API 的路由表(Hono)。顺序就是优先级:全局守卫 → 只读页面 → 插件挂载的路由(Plugin.apiMounts) → 各组业务路由 → 404。
 * 各组路由的声明在 src/routes/,写法与中间件见 src/http/router.ts;请求 / 响应的共享契约在 src/contract/。
 */
import type { Hono } from "hono";
import { currentPlugin, type ApiMount } from "./plugin.ts";
import { auth, cookieLoginRoute, crossSite } from "./http/guards.ts";
import { readBody, MAX_BODY } from "./http/body.ts";
import { sendError } from "./http/node_adapter.ts";
import { createRouter, handled, reply, segmentsOf, type ApiEnv } from "./http/router.ts";
import { NO_ROUTE, segmentTable } from "./http/segment_table.ts";
import type { RouteDeps } from "./routes/deps.ts";
import { uiRoutes } from "./routes/ui.ts";
import { jobRoutes, preferenceRoutes, productRoutes } from "./routes/system.ts";
import { localAgentRoutes } from "./routes/local_agents.ts";
import { debateRoutes, taskRoutes, toolRoutes } from "./routes/agent.ts";
import { libraryRoutes, runRoutes } from "./routes/research.ts";
import { ledgerRoutes, notifyRoutes, viewRoutes } from "./routes/records.ts";
import { voiceRoutes } from "./routes/voice.ts";

export function createApiApp(deps: RouteDeps & { token: string; cookieLogin: boolean }): Hono<ApiEnv> {
  const app = createRouter();
  app.use(async (c, next) => { c.set("parts", segmentsOf(c.env.url.pathname)); await next(); });
  app.use(crossSite());
  app.use(cookieLoginRoute(deps));
  app.use(auth(deps));
  uiRoutes(app, deps);
  pluginMounts(app, deps);
  preferenceRoutes(app, deps);
  jobRoutes(app, deps);
  productRoutes(app, deps);
  localAgentRoutes(app, deps);
  toolRoutes(app, deps);
  debateRoutes(app, deps);
  taskRoutes(app, deps);
  libraryRoutes(app, deps);
  runRoutes(app, deps);
  notifyRoutes(app, deps);
  viewRoutes(app, deps);
  ledgerRoutes(app, deps);
  voiceRoutes(app, deps);
  app.notFound((c) => reply(c, 404, { error: "not found" }));
  app.onError((e, c) => { sendError(c.env.outgoing, e); return handled(); });
  return app;
}

/** 插件路由的请求体:处理函数不写上限时取 32 KB,且不超过挂载点给这条接口的上限 */
const PLUGIN_DEFAULT_BODY = 32_768;

/**
 * 垂类插件的接口(Plugin.apiMounts):一级路径段等于某个 prefix 时,按原始方法与其余路径段查它的路由表;
 * 表里命中就 200 + 返回值,没有一条接就往下交给内置路由。路由表第一次命中时才加载,之后复用。
 */
function pluginMounts(app: Hono<ApiEnv>, deps: RouteDeps): void {
  type Table = ReturnType<typeof segmentTable<RouteDeps["ctx"]>>;
  const tables = new WeakMap<ApiMount, Promise<Table>>();
  const tableOf = (m: ApiMount): Promise<Table> => {
    let t = tables.get(m);
    if (!t) {
      t = m.load().then((routes) => segmentTable(routes));
      tables.set(m, t);
      t.catch(() => tables.delete(m));
    }
    return t;
  };
  app.use(async (c, next) => {
    const { incoming, url, method } = c.env;
    const [first, ...rest] = c.var.parts;
    const mount = currentPlugin().apiMounts?.find((m) => m.prefix === first);
    if (!mount) return next();
    const limit = mount.bodyLimits?.find((b) => b.method === method && url.pathname === `/${mount.prefix}/${b.path}`)?.maxBytes ?? MAX_BODY;
    const table = await tableOf(mount);
    const out = await table({ method, parts: rest, body: (maxBytes = PLUGIN_DEFAULT_BODY) => readBody(incoming, Math.min(limit, maxBytes)) }, deps.ctx);
    if (out === NO_ROUTE) return next();
    return reply(c, 200, out);
  });
}
