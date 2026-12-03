/**
 * 本机 API 的路由骨架(Hono)。
 *
 * 分工:
 * - Hono 只做「这条请求归谁」:按方法 + 路径模式分发,全局守卫(跨站、鉴权)用 `app.use` 声明;
 * - 每条路由用 `on(app, 方法, 路径, ...步骤)` 声明,步骤是可复用的中间件:
 *   `localOnly()`(本机专用)、`jsonBody(schema, 上限)`(请求体上限 + zod 校验)、`abortable()`(浏览器停了就中止);
 * - 响应仍由 respond.ts 直接写到 Node 原生响应上,所以状态码、响应头和以前逐字节一致。
 *
 * 路径匹配口径(与改造前的手写分支一致,见 test/api_characterization.test.ts):
 * - **不带参数的路径**按原始路径精确比较:`/health/`、`//health` 都不算 `/health`;
 * - **带参数的路径**按「去掉空段后的分段」比较:`/ledger//note/` 与 `/ledger/note` 是同一条;
 *   参数一律从 `c.var.parts` 取**未解码**的原段,和以前 `pathname.split("/")` 拿到的一样。
 */
import { Hono, type Context } from "hono";
import type http from "node:http";
import type { z } from "zod";
import { readBody, MAX_BODY } from "./body.ts";
import { send, handled, HANDLED_HEADER } from "./respond.ts";
import { isRemoteRequest } from "../request_origin.ts";

export interface ApiBindings {
  incoming: http.IncomingMessage;
  outgoing: http.ServerResponse;
  /** 与改造前同一个解析:`new URL(req.url, "http://localhost")` */
  url: URL;
  /** 原始请求方法(HEAD、TRACE 等不参与路由,但插件路由仍要看到原值) */
  method: string;
}
export interface ApiVariables {
  /** 路径按 `/` 切开、去掉空段,**不解码** */
  parts: string[];
  /** jsonBody 读到并校验过的请求体(原对象,不做转换) */
  body: Record<string, unknown>;
  /** abortable 给的中止信号 */
  signal: AbortSignal;
}
export type ApiEnv = { Bindings: ApiBindings; Variables: ApiVariables };
export type ApiContext = Context<ApiEnv>;
/** 路由上的一个步骤:中间件调 next() 往下走,也可以直接回一个响应 */
export type Step = (c: ApiContext, next: () => Promise<Response>) => Response | Promise<Response>;

/** 参与路由的方法;其余方法(HEAD、PUT、TRACE……)和以前一样只会走到插件路由或 404 */
const ROUTED_METHODS = new Set(["GET", "POST", "DELETE"]);
export const UNROUTED_METHOD = "X-UNROUTED";
export function routedMethod(method: string): string {
  return ROUTED_METHODS.has(method) ? method : UNROUTED_METHOD;
}

/** 去掉空段后的路由路径 */
export function segmentsOf(pathname: string): string[] {
  return pathname.split("/").filter(Boolean);
}

export function createRouter(): Hono<ApiEnv> {
  return new Hono<ApiEnv>({ getPath: (req) => "/" + segmentsOf(new URL(req.url).pathname).join("/") });
}

/** 写 JSON / 文本响应并结束分发 */
export function reply(c: ApiContext, code: number, body: unknown, type?: string, htmlCsp?: string): Response {
  send(c.env.outgoing, code, body, type, htmlCsp);
  return handled();
}

/** 已经直接写过 Node 响应(流式、下载)时用它结束分发 */
export { handled, HANDLED_HEADER };

export interface RoutePath {
  path: string;
  /** 再按原始路径核一次(少数路由以前就是对原始路径做正则 / 前缀判断) */
  raw: RegExp;
}

/**
 * 声明一条路由。最后一个步骤是处理函数,前面的是中间件,按顺序执行。
 * 路径不匹配口径(见文件头)时交给后面的路由,和以前的 if 链一样「第一个命中的处理」。
 */
export function on(app: Hono<ApiEnv>, method: "GET" | "POST" | "DELETE", route: string | RoutePath, ...steps: Step[]): void {
  const pattern = typeof route === "string" ? route : route.path;
  const exact = typeof route === "string" && !/[:*]/.test(route) ? route : null;
  const raw = typeof route === "string" ? null : route.raw;
  app.on(method, pattern, async (c, next) => {
    if ((exact !== null && c.env.url.pathname !== exact) || (raw !== null && !raw.test(c.env.url.pathname))) {
      await next();
      return;
    }
    return run(steps, c, async () => { await next(); return c.res; });
  });
}

/** 依次执行步骤;最后一步再调 next() = 这条路由不接,交给后面的路由(和 if 链里条件不满足时往下走一样) */
function run(steps: Step[], c: ApiContext, passOn: () => Promise<Response>): Promise<Response> {
  const dispatch = async (i: number): Promise<Response> => {
    const step = steps[i];
    return step ? step(c, () => dispatch(i + 1)) : passOn();
  };
  return dispatch(0);
}

// ---------------------------------------------------------------- 声明式中间件

/** 本机专用:远程模式 / 局域网与远程客户端 / 非回环连接一律 403(唯一口径见 request_origin.ts) */
export function localOnly(body: unknown = { error: "remote_forbidden" }): Step {
  return (c, next) => isRemoteRequest(c.env.incoming) ? reply(c, 403, body) : next();
}

/**
 * 读 JSON 请求体:按字节限长(默认 256KB),可选 zod 校验。
 * 校验只判断收不收,**不转换**:处理函数拿到的仍是原对象(很多服务层要分辨「没给」和「给了 null」)。
 * 校验不过时由 `invalid` 决定回什么(沿用各接口原来的错误码与文案)。
 */
export function jsonBody<S extends z.ZodType>(opts: {
  schema?: S;
  limit?: number | ((c: ApiContext) => number | undefined);
  invalid?: (c: ApiContext, issues: z.core.$ZodIssue[]) => Response;
} = {}): Step {
  return async (c, next) => {
    const limit = (typeof opts.limit === "function" ? opts.limit(c) : opts.limit) ?? MAX_BODY;
    const body = await readBody(c.env.incoming, limit);
    if (opts.schema) {
      const parsed = opts.schema.safeParse(body);
      if (!parsed.success) {
        if (!opts.invalid) throw new Error("jsonBody 带了 schema 却没写校验失败怎么回");
        return opts.invalid(c, parsed.error.issues);
      }
    }
    c.set("body", body);
    return next();
  };
}

/** 取 jsonBody 校验过的请求体,类型来自同一个 schema */
export function bodyOf<S extends z.ZodType>(c: ApiContext, _schema?: S): z.input<S> & Record<string, unknown> {
  return c.var.body as z.input<S> & Record<string, unknown>;
}

/** 把浏览器主动停止 / 连接中断变成模型调用的 AbortSignal，避免页面停了后台仍继续计费。 */
export async function withRequestAbort<T>(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const ac = new AbortController();
  const abort = () => ac.abort();
  const responseClosed = () => { if (!res.writableEnded) abort(); };
  req.once("aborted", abort);
  res.once("close", responseClosed);
  try {
    if (req.aborted) ac.abort();
    return await run(ac.signal);
  } finally {
    req.removeListener("aborted", abort);
    res.removeListener("close", responseClosed);
  }
}

/** 中止绑定:之后的步骤从 `c.var.signal` 拿信号 */
export function abortable(): Step {
  return (c, next) => withRequestAbort(c.env.incoming, c.env.outgoing, (signal) => {
    c.set("signal", signal);
    return next();
  });
}

/** 查询串(同名参数取最后一个,和 Object.fromEntries(searchParams) 一致) */
export function queryOf(c: ApiContext): Record<string, string> {
  return Object.fromEntries(c.env.url.searchParams.entries());
}
