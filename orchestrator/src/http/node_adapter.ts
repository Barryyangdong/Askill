/**
 * 把 Hono 应用挂到 Node 原生 http 服务上,外加统一的错误出口。
 *
 * 没用 @hono/node-server 的 getRequestListener,原因都是它会改变本服务对外的行为:
 * - 它按 Host 头拼请求地址,Host 不规范或路径里有反斜杠时直接回空的 400(本服务从不看 Host);
 * - 非 GET 请求在响应结束后 500ms 内没读完就强关连接,请求体超限时客户端还没写完就 EPIPE,看不到 413(见 body.ts);
 * - 默认替换进程里的全局 Request / Response。
 * 这里请求地址只取路径与查询串,请求体由路由自己从 Node 原生请求上读,响应也直接写原生响应。
 */
import type http from "node:http";
import type { Hono } from "hono";
import { ServiceError, redact } from "../service.ts";
import { send } from "./respond.ts";
import { HANDLED_HEADER, routedMethod, type ApiEnv } from "./router.ts";

/**
 * 错误到 HTTP 的唯一映射。
 * - URIError(网址里的 %xx 解不开)→ 400 bad_path;
 * - ServiceError:body_too_large → 413 + Connection: close;resume_not_found → 404;其余一律 400;
 * - 其他 → 500 internal(细节只进日志,且脱敏)。
 */
export function sendError(res: http.ServerResponse, e: unknown): void {
  if (e instanceof URIError) return send(res, 400, { error: "bad_path", message: "网址编码无效，请从栏目入口重新打开" });
  if (e instanceof ServiceError) {
    // 🔴 请求体过大要回 **413**,不能混在 400 里。
    //    上一版注释写着"照常回一个 413",代码却走统一的 400 —— 又一次**声称与代码不符**
    //    (自己的测试只断言了 error 码、没断言状态码,所以放过去了)。
    if (e.code === "body_too_large") {
      // Connection: close = 这条连接用完不复用;剩下的请求体由 readBody **边读边丢**,
      // 客户端写完就能读到这个响应(不要在这里 destroy socket —— 它还在写,会变成 EPIPE)
      res.setHeader("Connection", "close");
      return send(res, 413, { error: e.code, message: redact(e.message, 200) });
    }
    if (e.code === "resume_not_found") return send(res, 404, { error: e.code, message: redact(e.message, 200) });
    // 其余 ServiceError 一律 400 —— **这是刻意的,别再按"语义更准"逐个改状态码**。
    // 复审两轮都提过删除那组:run_in_progress / control_unreadable 像 409,delete_failed(EACCES/EBUSY)像 5xx。
    // 不改的判据是"有没有消费者因此行为不同":调用方(desktop backend.ts)一律读 `error` 码做分支,
    // 没有任何一处按 4xx/5xx 决定重试或告警;把四个码拆到三种状态只会让这组更不齐,
    // 而 `error` 码本身已经把原因说得比状态码细。要改就四个一起改,并同时改前端与文档。
    return send(res, 400, { error: e.code, message: redact(e.message, 200) });
  }
  console.error(`[api] internal error: ${redact(e instanceof Error ? e.stack ?? e.message : String(e), 600)}`);
  return send(res, 500, { error: "internal" });
}

export function nodeListener(app: Hono<ApiEnv>): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> {
  return async (incoming, outgoing) => {
    let url: URL;
    try {
      url = new URL(incoming.url ?? "/", "http://localhost");
    } catch (e) {
      return sendError(outgoing, e);
    }
    const method = incoming.method ?? "";
    // 字符串拼接而不是 new URL(path, base):路径以 `//` 开头时后者会把第一段当成主机名
    const request = new Request("http://localhost" + url.pathname + url.search, { method: routedMethod(method) });
    const res = await app.fetch(request, { incoming, outgoing, url, method });
    if (res.headers.has(HANDLED_HEADER) || outgoing.headersSent) return;
    // 所有路由都直接写原生响应;走到这里说明某条路由回了普通 Response,照常写出去
    const body = Buffer.from(await res.arrayBuffer());
    outgoing.writeHead(res.status, Object.fromEntries(res.headers.entries()));
    outgoing.end(body);
  };
}
