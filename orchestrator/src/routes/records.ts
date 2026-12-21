/** 定时提醒、垂类视图、用户自有台账与防篡改登记簿 */
import type { Hono } from "hono";
import { notifyAction, notifyOverview } from "../notify.ts";
import { runView, runViewAction, viewActionBodyLimit, viewPrepared, viewStreamable, viewWatch } from "../views.ts";
import { viewStreamHub } from "../view_stream_hub.ts";
import { SECURITY_HEADERS } from "../http/respond.ts";
import { assertGenericLedgerWrite, auditCheckHead, auditRegister, auditVerify, ledgerKinds, ledgerLabels, ledgerList, ledgerRemove, ledgerSnapshot, ledgerUpsert } from "../service.ts";
import { isRemoteRequest } from "../request_origin.ts";
import { markStale, servingStale } from "../snapshot.ts";
import { abortable, handled, jsonBody, on, queryOf, reply, type ApiContext, type ApiEnv, type Step } from "../http/router.ts";
import type { RouteDeps } from "./deps.ts";

export function notifyRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  // 写操作同样一律 POST JSON;群机器人地址只回显打码后的样子
  on(app, "GET", "/notify", async (c) => reply(c, 200, await notifyOverview(ctx)));
  const act: Step = async (c) => reply(c, 200, await notifyAction(ctx, c.var.parts.slice(1).join("/"), c.var.body));
  on(app, "POST", "/notify/:action", jsonBody(), act);
  on(app, "POST", "/notify/:group/:action", jsonBody(), act);
}

const STREAM_MAX_IDS = 8;

/** If-None-Match 里有没有这个 ETag(弱比较,`*` 也算) */
function etagMatches(header: string | string[] | undefined, tag: string): boolean {
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw) return false;
  const bare = (t: string) => t.trim().replace(/^W\//, "");
  return raw.split(",").some((t) => t.trim() === "*" || bare(t) === bare(tag));
}

/**
 * 现成结果序列化后的正文,按结果对象记住。
 * 为什么能记:现成结果的内容完全由指纹决定,同一版快照期间回的是同一个对象、发布后不再原地改
 * (各视图的 prepared 都守着这一条);同一个对象第二次起不用再序列化一遍。
 * 🔴 键必须是对象身份,不能是 ETag:ETag 可能相同而内容不同。对象没人引用了,这份跟着回收。
 */
const encoded = new WeakMap<object, Buffer>();
function encodeOnce(body: unknown): Buffer {
  if (body === null || typeof body !== "object") return Buffer.from(JSON.stringify(body));
  const hit = encoded.get(body);
  if (hit) return hit;
  const data = Buffer.from(JSON.stringify(body));
  encoded.set(body, data);
  return data;
}

/** 带 ETag 回现成结果:一致回 304 不带正文(正文这时才序列化)。只许浏览器自己留、每次先问(不给共享缓存) */
function sendTagged(c: ApiContext, etag: string, body: unknown): Response {
  const res = c.env.outgoing, tag = `"${etag}"`;
  const headers = { ...SECURITY_HEADERS, "Cache-Control": "private, no-cache", ETag: tag };
  if (etagMatches(c.env.incoming.headers["if-none-match"], tag)) { res.writeHead(304, headers); res.end(); return handled(); }
  const data = encodeOnce(body);
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": data.length, ...headers });
  res.end(data);
  return handled();
}

export function viewRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  // 比赛浏览器和定时同步只许本机管(任何方法、任何子路径)
  app.use("/view/player_sync/*", async (c, next) => {
    if (c.var.parts[0] === "view" && c.var.parts[1] === "player_sync" && isRemoteRequest(c.env.incoming)) {
      return reply(c, 403, { error: "local_only", message: "请从本机工作台管理比赛浏览器和定时同步。" });
    }
    await next();
  });
  // 内容完全由指纹决定的视图(见 ViewDef.prepared)带 ETag,没变回 304;其余照常跑
  on(app, "GET", "/view/:name", abortable(), async (c) => {
    const name = c.var.parts[1]!, query = queryOf(c);
    const hit = await viewPrepared(ctx, name, query);
    if (hit) return sendTagged(c, hit.etag, hit.body);
    // 页面在等的读:公共读数过期时先回上一份、后台补(snapshot.ts servingStale);用过旧快照的结果标 stale,页面过几秒再取
    const { value, stale } = await servingStale(() => runView(ctx, name, query, c.var.signal));
    return reply(c, 200, markStale(value, stale));
  });
  // 变更通知(Server-Sent Events):页面订阅几个视图,内容一变就收到 {id, stamp},再去取那一屏(只推通知、不推内容)。
  // 本进程所有连接共用一个 hub(view_stream_hub.ts):每拍每个视图只算一次指纹
  const hub = viewStreamHub(ctx);
  on(app, "GET", "/view-stream", (c) => {
    const ids = [...new Set((queryOf(c).ids ?? "").split(",").filter(Boolean))];
    if (!ids.length || ids.length > STREAM_MAX_IDS || !ids.every(viewStreamable)) {
      return reply(c, 400, { error: "bad_query", message: `ids 要写 1–${STREAM_MAX_IDS} 个能推变更的视图名,逗号分隔` });
    }
    const req = c.env.incoming, res = c.env.outgoing;
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" });
    // 带参数的那几份:告诉视图有人在看(比如后台开始盯着这只),断开时收尾
    const unwatch = ids.map((id) => viewWatch(ctx, id));
    // 代理和浏览器空闲太久会掐断连接:hub 隔一会儿写一行注释
    const member = hub.join(ids, {
      send: (id, stamp) => { res.write(`data: ${JSON.stringify({ id, stamp })}\n\n`); },
      ping: () => { res.write(": ping\n\n"); },
    });
    // 先告诉页面哪些此刻推得了(null 的照常轮询);断线后浏览器 3 秒自动重连
    res.write(`retry: 3000\nevent: ready\ndata: ${JSON.stringify(member.initial)}\n\n`);
    let stopped = false;
    const stop = () => { if (stopped) return; stopped = true; member.leave(); for (const u of unwatch) u(); };
    /** 关掉这条连接(收尾同断开) */
    const closeThis = () => { stop(); if (!res.writableEnded) res.end(); };
    req.once("close", stop); res.once("close", stop); res.once("error", closeThis);
    return handled();
  });
  on(app, "POST", "/view/:name", jsonBody({ limit: (c) => viewActionBodyLimit(c.var.parts[1]!) }), abortable(), async (c) =>
    reply(c, 200, await runViewAction(ctx, c.var.parts[1]!, c.var.body, c.var.signal)));
}

export function ledgerRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  // 🔴 写操作一律用 POST(含删除),不用 DELETE:跨站守卫的"必须 application/json"
  //    这条只覆盖 POST —— 换成 DELETE 就绕过了那道无预检防线,而 cookie 白名单又只放行只读 GET。
  //    路径可读性让位于"所有写操作走同一套防护"。
  on(app, "GET", "/ledger", async (c) => {
    // 一次读盘拿两半:分两次调会让 records 与 issues 来自不同快照(见 service.ledgerSnapshot)
    const snap = await ledgerSnapshot(ctx);
    return reply(c, 200, { kinds: ledgerKinds(ctx), labels: ledgerLabels(ctx), records: snap.records, issues: snap.issues });
  });
  on(app, "GET", "/ledger/:kind", async (c) => reply(c, 200, await ledgerList(ctx, c.var.parts[1]!)));
  // 垂类自管的种类不许经通用接口写(见 service);先判种类再读请求体
  const genericWrite = (): Step => (c, next) => { assertGenericLedgerWrite(ctx, c.var.parts[1]!); return next(); };
  on(app, "POST", "/ledger/:kind", genericWrite(), jsonBody(), async (c) => {
    const b = c.var.body;
    // 兼容两种写法:{...字段} 或 {record:{...}}。
    // ⚠️ 用 hasOwnProperty 而不是 `b.record ?? b` —— 后者会把显式的 `{"record": null}`
    //    回退成"整个请求体就是记录",把一个结构错误伪装成字段校验错误。
    const rec = Object.prototype.hasOwnProperty.call(b, "record") ? b.record : b;
    return reply(c, 200, await ledgerUpsert(ctx, { kind: c.var.parts[1]!, record: rec as Record<string, unknown> }));
  });
  on(app, "POST", "/ledger/:kind/delete", genericWrite(), jsonBody(), async (c) =>
    reply(c, 200, await ledgerRemove(ctx, { kind: c.var.parts[1]!, id: String(c.var.body.id ?? "") })));

  // ---- 防篡改登记簿(audit_chain.ts):核对只读;登记 / 比链头同样走 POST JSON ----
  on(app, "GET", "/audit", async (c) => reply(c, 200, await auditVerify(ctx)));
  on(app, "POST", "/audit/register", jsonBody(), async (c) => reply(c, 200, await auditRegister(ctx, { changed: c.var.body.changed, missing: c.var.body.missing })));
  on(app, "POST", "/audit/check-head", jsonBody(), async (c) => reply(c, 200, await auditCheckHead(ctx, c.var.body.head)));
}
