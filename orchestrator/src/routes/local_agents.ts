/** 本机 Agent 状态、WorkBuddy 接入与设置页的选填凭据 */
import path from "node:path";
import type { Hono } from "hono";
import { ServiceError, credentialStatus, localAgents, setCodeBuddyLocation, setCredential } from "../service.ts";
import { savedCredential } from "../saved_credentials.ts";
import { probeCodeBuddyForSetup } from "../local_agent_runtime.ts";
import { envForRequest } from "../request_origin.ts";
import { CodeBuddyConnectRequestShape, CodeBuddyMatchRequest, CodeBuddyPathRequest, WorkBuddyHandoffRequest } from "../contract/local_agents.ts";
import { bodyOf, jsonBody, localOnly, on, reply, type ApiEnv } from "../http/router.ts";
import type { RouteDeps } from "./deps.ts";

/** 本机专用路由校验失败一律按服务层错误回(400 + 错误码 + 文案),和以前手写校验时一样 */
const fail = (code: string, message: string) => () => { throw new ServiceError(code, message); };

/** 只核 require_ready:给了就必须是布尔值。path 交给服务层(要区分「没给」和「null = 恢复自动检测」) */
const PathRequireReady = CodeBuddyPathRequest.pick({ require_ready: true }).loose();
/** 只比较路径,不读不执行;必须是绝对路径(node:path 的判断只在后端做,所以不放进共享契约) */
const MatchAbsolute = CodeBuddyMatchRequest.refine((b) => path.isAbsolute(b.path));

export function localAgentRoutes(app: Hono<ApiEnv>, { ctx, workBuddyHandoffs, codeBuddyConnects }: RouteDeps): void {
  on(app, "GET", "/local-agents", async (c) => reply(c, 200, await localAgents(ctx, process.env, c.env.url.searchParams.get("provider") ?? undefined)));

  on(app, "POST", "/local-agents/codebuddy/handoff", localOnly(),
    jsonBody({ schema: WorkBuddyHandoffRequest, invalid: fail("bad_request", "缺少本次接入编号") }),
    (c) => {
      const { action, id } = c.var.body;
      if (action === "begin") return reply(c, 200, { id: workBuddyHandoffs.begin() });
      if (action === "claim") return reply(c, 200, workBuddyHandoffs.claim(id as string));
      if (action === "fail") { workBuddyHandoffs.finish(id as string, "failed"); return reply(c, 200, { ok: true }); }
      throw new ServiceError("bad_request", "未知接入操作");
    });

  // 页面上的「一键授权接入」：start 起一次接入（没授权时官方命令行自己打开官方授权页），status 看进度，cancel 取消
  on(app, "POST", "/local-agents/codebuddy/connect", localOnly(),
    jsonBody({ schema: CodeBuddyConnectRequestShape, invalid: fail("bad_request", "未知接入操作") }),
    (c) => {
      const b = c.var.body;
      if (b.action === "start") return reply(c, 200, codeBuddyConnects.start({ site: b.site, allowInstall: b.allow_install }));
      const job = b.action === "status" ? codeBuddyConnects.status(b.id) : codeBuddyConnects.cancel(b.id);
      if (!job) throw new ServiceError("connect_expired", "这次接入已经结束，请重新开始");
      return reply(c, 200, job);
    });

  on(app, "POST", "/local-agents/codebuddy/match", localOnly(),
    jsonBody({ schema: MatchAbsolute, invalid: fail("bad_agent_path", "需要 CLI 文件绝对路径") }),
    async (c) => {
      const expected = bodyOf(c, MatchAbsolute).path;
      // Discover the server's existing runtime. The caller's path is only compared, never read or executed.
      const selected = await probeCodeBuddyForSetup();
      return reply(c, 200, { matches: selected.available && !!selected.cli_path && path.relative(selected.cli_path, expected) === "" });
    });

  // 设置页手动指定 WorkBuddy 位置:{"path": "D:\\Program Files\\WorkBuddy"};{"path": null} = 恢复自动检测
  on(app, "POST", "/local-agents/codebuddy/path",
    jsonBody({ schema: PathRequireReady, invalid: fail("bad_agent_path", "require_ready 必须是布尔值") }),
    async (c) => {
      const b = c.var.body;
      return reply(c, 200, await setCodeBuddyLocation(ctx, Object.hasOwn(b, "path") ? b.path : undefined, envForRequest(c.env.incoming), b.require_ready === true));
    });

  // 设置页的选填凭据(垂类声明,见 Plugin.savedCredentials):GET 只给来源和打码后的样子;POST {<字段>: 值},值为 null = 清除
  on(app, "GET", "/settings/:name", async (c, next) => {
    const name = c.var.parts[1]!;
    return savedCredential(name) ? reply(c, 200, await credentialStatus(ctx, name)) : next();
  });
  on(app, "POST", "/settings/:name", async (c, next) => {
    const name = c.var.parts[1]!;
    if (!savedCredential(name)) return next();
    return jsonBody()(c, async () => reply(c, 200, await setCredential(ctx, name, c.var.body, envForRequest(c.env.incoming))));
  });
}
