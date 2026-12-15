#!/usr/bin/env node
/**
 * 薄 HTTP API(Phase 1 M3):默认只绑 127.0.0.1(非回环地址绑定需显式 VRA_API_TOKEN 且关闭 cookie 登录,见 isLoopbackHost);**每个请求都要鉴权**:Bearer token(VRA_API_TOKEN 或自动生成写入 .local/api.token)对所有路由有效,
 * 回环下 /login?token= 换来的 cookie 只放行 COOKIE_GET_ROUTES 白名单里的只读 GET;拒绝非本机 Origin / 跨站 / 非 JSON POST(防浏览器 CSRF);同一 service 层;返回只含相对路径,错误脱敏。
 * 用法:node orchestrator/src/api.ts [--port <API_PORT,见 brand.ts>] [--host 127.0.0.1]
 * 路由表在 api_app.ts(Hono),各组路由在 routes/,守卫与中间件在 http/,请求 / 响应的共享契约在 contract/。
 * 薄 UI(M4):GET /login?token=<token> 用 token 换 HttpOnly+SameSite=Strict Cookie 并跳 /ui;GET /ui(运行列表)/ GET /ui/runs/:id(报告 + 查看器链接)。
 *      Cookie 只对白名单只读 GET 有效(COOKIE_GET_ROUTES:/ui、/ui/runs/:id、/runs、/runs/:id/viewer|report|status);其余 GET 与所有 POST 只认 Bearer(防 CSRF);所有响应带 SECURITY_HEADERS。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { backgroundInSeparateProcess, registerBackgroundService, startBackgroundServices } from "./background_services.ts";
import { validatePromptCatalog } from "./prompt_catalog.ts";
import { checkDebatePrompts } from "./debate.ts";
import { installProcessGuards } from "./process_guards.ts";
import { withRequestOrigin } from "./request_origin.ts";
import { startRawRetention } from "./raw_retention.ts";
import { WorkBuddyHandoffs } from "./workbuddy_handoff.ts";
import { CodeBuddyConnects } from "./codebuddy_connect.ts";
import { RESTART_EXIT_CODE, UpdateRunner, launcherRestart } from "./update_apply.ts";
import { BackgroundJobs } from "./background_jobs.ts";
import { ServiceError, closeFetchPools, redact, safePath, serviceContext, warmFetchPool, type ServiceContext } from "./service.ts";
import { NOFOLLOW_FLAG, restrictPrivateFile } from "./fsutil.ts";
import { withFetchPriority } from "./fetch_priority.ts";
import { startScheduler } from "./notify.ts";
import { loadSavedAgentPaths } from "./local_agent_runtime.ts";
import { API_PORT, UI_PORT } from "./brand.ts";
import { createApiApp } from "./api_app.ts";
import { nodeListener } from "./http/node_adapter.ts";

// **composition root**:插件在入口注册,Core 模块一律不 import 它
// (Core 消费者靠副作用 import 硬接某个包,换垂类时靠入口 import 恢复不了 —— ESM 会缓存)。
import "./finance/register_tasks.ts";

export { COOKIE_GET_ROUTES, tokenEquals } from "./http/guards.ts";

/**
 * `backgroundServices: false`:不在本进程启动已注册的后台服务(双进程形态下它们在 worker 进程里跑,
 * 见 background_services.ts)。默认 true,与单进程形态一致。
 */
export function createApiServer(ctx: ServiceContext, opts: { token: string; cookieLogin?: boolean; backgroundServices?: boolean }): http.Server {
  if (!opts.token || opts.token.length < 16) throw new Error("API token 必须 ≥ 16 字符(默认随机生成并写入 .local/api.token)");
  const cookieLogin = opts.cookieLogin !== false;  // 非本机绑定(明文 HTTP)时由 main 关闭:cookie 会被网络观察者截获
  const jobs = new BackgroundJobs(ctx.dataRoot);
  const workBuddyHandoffs = new WorkBuddyHandoffs();
  // 一键更新:成功后等页面拿到结论再退出,由启动器用新代码整套重启
  const updates = new UpdateRunner(() => ({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot, busy: () => jobs.busy(),
    ...launcherRestart() }), (job) => {
    console.log(`[update] ${job.state} ${job.from} -> ${job.to || "?"}${job.code ? " " + job.code : ""}`);
    if (job.state === "done" && job.restart === "auto") setTimeout(() => process.exit(RESTART_EXIT_CODE), 3000).unref?.();
  });
  // 页面发起的 WorkBuddy 接入：经页面代理回到本服务，所以用启动器告诉我们的页面端口
  const codeBuddyConnects = new CodeBuddyConnects({ repoRoot: ctx.repoRoot,
    uiOrigin: () => `http://127.0.0.1:${/^\d{1,5}$/.test(process.env.VRA_UI_PORT ?? "") ? process.env.VRA_UI_PORT : UI_PORT}` });
  const app = createApiApp({ ctx, jobs, updates, workBuddyHandoffs, codeBuddyConnects, token: opts.token, cookieLogin });
  const listener = nodeListener(app);
  // 整个请求处理包在 withRequestOrigin 里:拿不到 req 的服务层也能知道这次是不是远程(局域网)来的
  const server = http.createServer((req, res) => withRequestOrigin(req, () => listener(req, res)));
  let stopServices: (()=>void) | undefined;
  if (opts.backgroundServices !== false) server.once("listening",()=>{stopServices=startBackgroundServices(ctx);});
  server.once("close",()=>{
    try {stopServices?.();}
    catch (error) {
      const details = error instanceof AggregateError ? error.errors.map(String).join("; ") : String(error);
      console.error(`[api] 后台服务停止失败:${redact(details, 200)}`);
    }
    finally {jobs.close();}
  });
  return server;
}

/** token:VRA_API_TOKEN 优先;否则随机生成并写入 <dataRoot>/api.token(0600),客户端从该文件读 */
export function resolveToken(ctx: ServiceContext, env: NodeJS.ProcessEnv = process.env): { token: string; source: "env" | "file" | "generated"; file: string } {
  const file = safePath(ctx, "api.token");  // 文件本身若是符号链接 → safePath 拒绝(不跟随读 / 写数据区外文件)
  if (env.VRA_API_TOKEN && env.VRA_API_TOKEN.length >= 16) return { token: env.VRA_API_TOKEN, source: "env", file };
  if (fs.existsSync(file)) {
    if (!fs.lstatSync(file).isFile()) throw new ServiceError("path_symlink", "api.token 不是普通文件");
    restrictPrivateFile(file);
    const t = fs.readFileSync(file, "utf8").trim();
    if (t.length >= 16) return { token: t, source: "file", file };
  }
  const token = crypto.randomBytes(24).toString("hex");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | NOFOLLOW_FLAG, 0o600);
  fs.writeSync(fd, token + "\n");
  fs.closeSync(fd);
  restrictPrivateFile(file);
  return { token, source: "generated", file };
}

/** 回环地址判定(绑定前置检查与 cookie 登录开关共用同一口径) */
export function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

/**
 * 解析 `--port`。
 * 🔴 **必须能接受 0**（0 = 让系统分配一个空闲端口，嵌入式启动方可用它避开"端口被占"）。
 *    原来写的是 `Number(x || 8765) || 8765` —— `0` 是 falsy，两个 `||` 各吃掉它一次,
 *    于是 `--port 0` 会**静默变成 8765**：不报错、看着正常、绑到了另一个端口。
 */
export function parsePortArg(args: readonly string[], fallback = API_PORT): number {
  const i = args.indexOf("--port");
  if (i < 0 || i + 1 >= args.length) return fallback;
  const raw = args[i + 1]!;
  if (!/^\d+$/.test(raw)) return fallback;
  const n = Number(raw);
  return n >= 0 && n <= 65535 ? n : fallback;
}

/**
 * 这个文件是不是被当入口跑的。
 * 源码开发走 `api.ts`，若以后部署编译产物也要识别 `api.js` / `api.mjs` / `api.cjs`。
 */
export function isEntryPath(argv1: string | undefined): boolean {
  return /[\\/]api\.(ts|js|mjs|cjs)$/.test(argv1 ?? "");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const port = parsePortArg(args);
  const host = args.includes("--host") ? args[args.indexOf("--host") + 1] : "127.0.0.1";
  const loopback = isLoopbackHost(host);
  if (!loopback && !process.env.VRA_API_TOKEN) { console.error("[api] 非回环地址绑定必须显式设置 VRA_API_TOKEN"); process.exit(2); }
  const ctx = serviceContext();
  // 提示词目录启动时整体校验一次:缺文件、frontmatter 或变量对不上就不起服务,别等到用户点了 AI 才报错
  try { validatePromptCatalog(); checkDebatePrompts(); }
  catch (e) { console.error(`[api] ${e instanceof Error ? e.message : String(e)}`); process.exit(2); }
  loadSavedAgentPaths(ctx.dataRoot);
  // 双进程形态(启动器设 VRA_BACKGROUND_PROCESS=separate):定时任务与后台服务都在 worker.ts 进程里,
  // 本进程只处理 HTTP —— 这里一个定时器也不起,HTTP 崩溃重启不打断后台采集,反之亦然。
  const separate = backgroundInSeparateProcess();
  if (!separate) {
    // 原始响应保留策略(默认 7 天 + 总量 2 GB,见 raw_retention.ts):启动后与每天清理一次。
    // 只在真正的后台进程里注册;测试里的 createApiServer 不会清理测试数据目录。
    registerBackgroundService("raw-retention", (c) => startRawRetention(c.dataRoot));
    // 常驻取数进程池(service.ts runPagedFetch)按需拉起;服务停止时关掉。本进程意外退出时池自己会同步杀掉子进程。
    registerBackgroundService("pyworker", () => () => { void closeFetchPools(); });
  }
  const tk = resolveToken(ctx);
  const srv = createApiServer(ctx, { token: tk.token, cookieLogin: loopback, backgroundServices: !separate });
  // 页面请求同样会用到常驻取数进程池:服务关闭时关掉(双进程形态下没有后台服务替它收尾)
  if (separate) srv.once("close", () => { void closeFetchPools(); });
  // 起来就把常驻取数进程备好:重启后第一个打开页面的人不用等 Python 启动
  if (separate) srv.once("listening", () => warmFetchPool(ctx));
  // 进程级兜底:漏网的 Promise 拒绝只记日志;未捕获异常 → 停止接请求、停后台服务 → 非 0 退出,由启动器的守护器重启
  installProcessGuards({
    shutdown: (done) => {
      srv.close(() => done());
      srv.closeAllConnections();
    },
  });
  // 定时提醒只在真正的后台进程里按点跑(测试里 createApiServer 不会启动它);VRA_SCHEDULER=off 可关
  if (!separate && process.env.VRA_SCHEDULER !== "off") {
    // 定时任务的取数按「后台」档排队(fetch_priority.ts):单进程形态下页面请求先派
    withFetchPriority("background", () => startScheduler(ctx));
  }
  // 🔴 打印**实际绑上的端口**,不是请求的那个 —— `--port 0` 时请求的是 0,
  //    调用方（桌面外壳）就是靠这一行知道该连哪儿的
  srv.listen(port, host, () => {
    // 🔴 **整行都用实际端口**。只改前半段的话,给用户点的那个登录链接仍然写着 `:0`,
    //    照着点必然打不开 —— 而这一行看起来是「已经修好了」的。
    const p = actualPort(srv, port);
    console.error(`[api] listening http://${host}:${p}  token 来源=${tk.source}(文件 .local/api.token;请求头 Authorization: Bearer <token>;${loopback ? `浏览器打开 http://${host}:${p}/login?token=<token> 进入运行列表页 /ui` : "非本机绑定:cookie 登录已关闭,只认 Bearer"})`);
  });
}

/** 实际绑定的端口;取不到就退回请求值(只可能发生在非 TCP 的 address() 上) */
function actualPort(srv: http.Server, requested: number): number {
  const a = srv.address();
  return a && typeof a === "object" ? a.port : requested;
}

if (isEntryPath(process.argv[1])) {
  main().catch((e) => { console.error(`[api] ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
}
