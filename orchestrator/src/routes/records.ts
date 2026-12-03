/** 定时提醒、垂类视图、用户自有台账与防篡改登记簿 */
import type { Hono } from "hono";
import { notifyAction, notifyOverview } from "../notify.ts";
import { runView, runViewAction, viewActionBodyLimit } from "../views.ts";
import { assertGenericLedgerWrite, auditCheckHead, auditRegister, auditVerify, ledgerKinds, ledgerLabels, ledgerList, ledgerRemove, ledgerSnapshot, ledgerUpsert } from "../service.ts";
import { isRemoteRequest } from "../request_origin.ts";
import { abortable, jsonBody, on, queryOf, reply, type ApiEnv, type Step } from "../http/router.ts";
import type { RouteDeps } from "./deps.ts";

export function notifyRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  // 写操作同样一律 POST JSON;群机器人地址只回显打码后的样子
  on(app, "GET", "/notify", (c) => reply(c, 200, notifyOverview(ctx)));
  const act: Step = async (c) => reply(c, 200, await notifyAction(ctx, c.var.parts.slice(1).join("/"), c.var.body));
  on(app, "POST", "/notify/:action", jsonBody(), act);
  on(app, "POST", "/notify/:group/:action", jsonBody(), act);
}

export function viewRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  // 比赛浏览器和定时同步只许本机管(任何方法、任何子路径)
  app.use("/view/player_sync/*", async (c, next) => {
    if (c.var.parts[0] === "view" && c.var.parts[1] === "player_sync" && isRemoteRequest(c.env.incoming)) {
      return reply(c, 403, { error: "local_only", message: "请从本机工作台管理比赛浏览器和定时同步。" });
    }
    await next();
  });
  on(app, "GET", "/view/:name", abortable(), async (c) => reply(c, 200, await runView(ctx, c.var.parts[1]!, queryOf(c), c.var.signal)));
  on(app, "POST", "/view/:name", jsonBody({ limit: (c) => viewActionBodyLimit(c.var.parts[1]!) }), abortable(), async (c) =>
    reply(c, 200, await runViewAction(ctx, c.var.parts[1]!, c.var.body, c.var.signal)));
}

export function ledgerRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  // 🔴 写操作一律用 POST(含删除),不用 DELETE:跨站守卫的"必须 application/json"
  //    这条只覆盖 POST —— 换成 DELETE 就绕过了那道无预检防线,而 cookie 白名单又只放行只读 GET。
  //    路径可读性让位于"所有写操作走同一套防护"。
  on(app, "GET", "/ledger", (c) => {
    // 一次读盘拿两半:分两次调会让 records 与 issues 来自不同快照(见 service.ledgerSnapshot)
    const snap = ledgerSnapshot(ctx);
    return reply(c, 200, { kinds: ledgerKinds(ctx), labels: ledgerLabels(ctx), records: snap.records, issues: snap.issues });
  });
  on(app, "GET", "/ledger/:kind", (c) => reply(c, 200, ledgerList(ctx, c.var.parts[1]!)));
  // 垂类自管的种类不许经通用接口写(见 service);先判种类再读请求体
  const genericWrite = (): Step => (c, next) => { assertGenericLedgerWrite(ctx, c.var.parts[1]!); return next(); };
  on(app, "POST", "/ledger/:kind", genericWrite(), jsonBody(), (c) => {
    const b = c.var.body;
    // 兼容两种写法:{...字段} 或 {record:{...}}。
    // ⚠️ 用 hasOwnProperty 而不是 `b.record ?? b` —— 后者会把显式的 `{"record": null}`
    //    回退成"整个请求体就是记录",把一个结构错误伪装成字段校验错误。
    const rec = Object.prototype.hasOwnProperty.call(b, "record") ? b.record : b;
    return reply(c, 200, ledgerUpsert(ctx, { kind: c.var.parts[1]!, record: rec as Record<string, unknown> }));
  });
  on(app, "POST", "/ledger/:kind/delete", genericWrite(), jsonBody(), (c) =>
    reply(c, 200, ledgerRemove(ctx, { kind: c.var.parts[1]!, id: String(c.var.body.id ?? "") })));

  // ---- 防篡改登记簿(audit_chain.ts):核对只读;登记 / 比链头同样走 POST JSON ----
  on(app, "GET", "/audit", (c) => reply(c, 200, auditVerify(ctx)));
  on(app, "POST", "/audit/register", jsonBody(), (c) => reply(c, 200, auditRegister(ctx, { changed: c.var.body.changed, missing: c.var.body.missing })));
  on(app, "POST", "/audit/check-head", jsonBody(), (c) => reply(c, 200, auditCheckHead(ctx, c.var.body.head)));
}
