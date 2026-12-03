/**
 * 全局守卫:跨站防护、鉴权、cookie 登录。在 api_app.ts 里按顺序 `app.use`,先于所有业务路由。
 *
 * 鉴权口径:Bearer token(VRA_API_TOKEN 或自动生成写入 .local/api.token)对所有路由有效;
 * 回环下 /login?token= 换来的 cookie 只放行 COOKIE_GET_ROUTES 白名单里的只读 GET(POST / 其它 GET 仍只认 Bearer,防 CSRF)。
 */
import crypto from "node:crypto";
import type http from "node:http";
import type { MiddlewareHandler } from "hono";
import { API_COOKIE } from "../brand.ts";
import { SECURITY_HEADERS } from "./respond.ts";
import { reply, handled, type ApiEnv } from "./router.ts";

/** Cookie 只对这些只读 GET 路由有效(白名单,而不是"任何 GET");其余路由只认 Bearer */
export const COOKIE_GET_ROUTES: readonly RegExp[] = [/^\/ui$/, /^\/ui\/runs\/[^/]+$/, /^\/runs$/, /^\/runs\/[^/]+\/(viewer|report|status)$/];

/** 常量时间比较:先各自取 SHA-256 再 timingSafeEqual,长度不同也不提前返回 */
export function tokenEquals(given: string | null | undefined, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = crypto.createHash("sha256").update(given, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b) && given.length === expected.length;
}

function cookieToken(req: http.IncomingMessage): string | null {
  const m = new RegExp(`(?:^|;\\s*)${API_COOKIE}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie ?? "");
  return m ? m[1]! : null;
}

/** 浏览器跨站防护:带 Origin 的请求只接受本机来源;POST 必须是 application/json(浏览器表单 / text/plain 的无预检请求一律拒绝) */
export function crossSiteReject(req: http.IncomingMessage): { code: number; error: string } | null {
  const origin = req.headers.origin;
  if (origin !== undefined && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(String(origin))) return { code: 403, error: "forbidden_origin" };
  const sfs = req.headers["sec-fetch-site"];
  if (sfs && sfs !== "same-origin" && sfs !== "none") return { code: 403, error: "forbidden_cross_site" };
  if (req.method === "POST" && !String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return { code: 415, error: "content_type_must_be_json" };
  return null;
}

export function crossSite(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const cs = crossSiteReject(c.env.incoming);
    if (cs) return reply(c, cs.code, { error: cs.error });
    await next();
  };
}

/** GET /login?token=:用 token 换 HttpOnly + SameSite=Strict 的 cookie 并跳 /ui(非回环绑定时关闭) */
export function cookieLoginRoute(opts: { token: string; cookieLogin: boolean }): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (c.env.method !== "GET" || c.env.url.pathname !== "/login") { await next(); return; }
    if (!opts.cookieLogin) return reply(c, 404, { error: "cookie login disabled (non-loopback bind)" });
    if (!tokenEquals(c.env.url.searchParams.get("token"), opts.token)) return reply(c, 401, { error: "unauthorized" });
    c.env.outgoing.writeHead(302, { "Set-Cookie": `${API_COOKIE}=${opts.token}; HttpOnly; SameSite=Strict; Path=/`, Location: "/ui", ...SECURITY_HEADERS });
    c.env.outgoing.end();
    return handled();
  };
}

export function auth(opts: { token: string; cookieLogin: boolean }): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const req = c.env.incoming;
    const bearerOk = tokenEquals(req.headers.authorization ?? "", `Bearer ${opts.token}`);
    const cookieOk = opts.cookieLogin && c.env.method === "GET" && COOKIE_GET_ROUTES.some((re) => re.test(c.env.url.pathname)) && tokenEquals(cookieToken(req), opts.token);
    if (!bearerOk && !cookieOk) return reply(c, 401, { error: "unauthorized" });
    await next();
  };
}
