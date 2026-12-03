/**
 * 本机 API 的路由表(Hono)。顺序就是优先级:全局守卫 → 只读页面 → 插件路由 → 各组业务路由 → 404。
 * 各组路由的声明在 src/routes/,写法与中间件见 src/http/router.ts;请求 / 响应的共享契约在 src/contract/。
 */
import type { Hono } from "hono";
import { currentPlugin } from "./plugin.ts";
import { auth, cookieLoginRoute, crossSite } from "./http/guards.ts";
import { readBody, MAX_BODY } from "./http/body.ts";
import { sendError } from "./http/node_adapter.ts";
import { createRouter, handled, reply, segmentsOf, type ApiEnv } from "./http/router.ts";
import type { RouteDeps } from "./routes/deps.ts";
import { uiRoutes } from "./routes/ui.ts";
import { jobRoutes, preferenceRoutes, productRoutes } from "./routes/system.ts";
import { localAgentRoutes } from "./routes/local_agents.ts";
import { debateRoutes, taskRoutes, toolRoutes } from "./routes/agent.ts";
import { libraryRoutes, runRoutes } from "./routes/research.ts";
import { ledgerRoutes, notifyRoutes, viewRoutes } from "./routes/records.ts";

/** 插件自带的接口目前只有这一条需要大请求体(人物包导入要带整包资料) */
const PLUGIN_LARGE_BODY = { method: "POST", pathname: "/mentors/import-pack", limit: 32 * 1024 * 1024 } as const;

export function createApiApp(deps: RouteDeps & { token: string; cookieLogin: boolean }): Hono<ApiEnv> {
  const app = createRouter();
  app.use(async (c, next) => { c.set("parts", segmentsOf(c.env.url.pathname)); await next(); });
  app.use(crossSite());
  app.use(cookieLoginRoute(deps));
  app.use(auth(deps));
  uiRoutes(app, deps);
  // 垂类插件自带的接口(Plugin.apiRoute):按原始方法与路径段交给插件,插件不接就往下走
  app.use(async (c, next) => {
    const { incoming, url, method } = c.env;
    const extensionLimit = method === PLUGIN_LARGE_BODY.method && url.pathname === PLUGIN_LARGE_BODY.pathname ? PLUGIN_LARGE_BODY.limit : MAX_BODY;
    const extension = currentPlugin().apiRoute?.(deps.ctx, method, c.var.parts, (maxBytes = 32_768) => readBody(incoming, Math.min(extensionLimit, maxBytes)));
    if (extension !== undefined) return reply(c, 200, await extension);
    await next();
  });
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
  app.notFound((c) => reply(c, 404, { error: "not found" }));
  app.onError((e, c) => { sendError(c.env.outgoing, e); return handled(); });
  return app;
}
