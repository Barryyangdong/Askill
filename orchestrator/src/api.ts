#!/usr/bin/env node
import {progressOf} from "./guided_progress.ts";
import {startGuidedJob} from "./guided_background.ts";
import {currentPlugin} from "./plugin.ts";
import { preference, savePreference, preferenceBackup, restorePreferences, PREFERENCE_BACKUP_MAX_BYTES } from "./local_preferences.ts";
import { sourceHealth } from "./source_health.ts";
import { backgroundInSeparateProcess, registerBackgroundService, startBackgroundServices } from "./background_services.ts";
import { installProcessGuards } from "./process_guards.ts";
import { envForRequest, isRemoteRequest, withRequestOrigin } from "./request_origin.ts";
import { startRawRetention } from "./raw_retention.ts";
/**
 * 薄 HTTP API(Phase 1 M3):默认只绑 127.0.0.1(非回环地址绑定需显式 VRA_API_TOKEN 且关闭 cookie 登录,见 isLoopbackHost);**每个请求都要鉴权**:Bearer token(VRA_API_TOKEN 或自动生成写入 .local/api.token)对所有路由有效,
 * 回环下 /login?token= 换来的 cookie 只放行 COOKIE_GET_ROUTES 白名单里的只读 GET;拒绝非本机 Origin / 跨站 / 非 JSON POST(防浏览器 CSRF);同一 service 层;返回只含相对路径,错误脱敏。
 * 用法:node orchestrator/src/api.ts [--port <API_PORT,见 brand.ts>] [--host 127.0.0.1]
 * 路由:GET /endpoints[?layer=&market=&q=]  POST /fetch {endpoint, symbol?, args?, session?}  POST /research {symbol, market?, stages?, endpoints?, knowledge?}
 *      GET /runs  GET /runs/:id/status|manifest|report|evidence[?field=&q=]|viewer  GET /knowledge/:market/:symbol  GET /health
 * 薄 UI(M4):GET /login?token=<token> 用 token 换 HttpOnly+SameSite=Strict Cookie 并跳 /ui;GET /ui(运行列表)/ GET /ui/runs/:id(报告 + 查看器链接)。
 *      Cookie 只对白名单只读 GET 有效(COOKIE_GET_ROUTES:/ui、/ui/runs/:id、/runs、/runs/:id/viewer|report|status);其余 GET 与所有 POST 只认 Bearer(防 CSRF);所有响应带 SECURITY_HEADERS。
 */
import fs from "node:fs";
import { productVersion } from "./version.ts";
import http from "node:http";
import { cancelResearch, confirmChatResearch } from "./service.ts";
import path from "node:path";

import crypto from "node:crypto";
import { WorkBuddyHandoffs } from "./workbuddy_handoff.ts";
import { CodeBuddyConnects } from "./codebuddy_connect.ts";
import { RESTART_EXIT_CODE, UpdateRunner } from "./update_apply.ts";
import { UI_PORT } from "./brand.ts";
import { BackgroundJobs } from "./background_jobs.ts";
import { validatePromptCatalog } from "./prompt_catalog.ts";
import { checkDebatePrompts } from "./debate.ts";
import { debateBackground } from "./service.ts";

import { IMPORT_MAX_TOTAL_BYTES, ServiceError, closeFetchPools, auditCheckHead, auditRegister, auditVerify, chatSend, compareRuns, llmProbe, translateHeadlines, evidenceAlerts, guidedToolTurn, listTools, runToolRequest, fetchEndpoint, ingestFiles, debateAdvance, debateStart, ledgerKinds, ledgerLabels, ledgerList, localAgents, productInfo, ledgerRemove, ledgerSnapshot, ledgerUpsert, assertGenericLedgerWrite, pageQuery, getEvidence, credentialStatus, setCodeBuddyLocation, setCredential, getReport, knowledgeRecall, listEndpoints, listRuns, readRunFile, redact, reportDelete, reportDownload, reportPreview, reportUpload, reportsList, researchStatus, safePath, serviceContext, deleteRun, startResearch, thermoSeries, type ServiceContext } from "./service.ts";
import { REPORT_MAX_BYTES } from "./report_library.ts";
import { savedCredential } from "./saved_credentials.ts";
import { NOFOLLOW_FLAG, restrictPrivateFile } from "./fsutil.ts";
import { resumeUnifiedTask, runUnifiedTask } from "./task_service.ts";
import { deepTargetResolverFor } from "./deep_target_registry.ts";
import { notifyAction, notifyOverview, startScheduler } from "./notify.ts";
import { runView, runViewAction, viewActionBodyLimit } from "./views.ts";


// **composition root**:插件在入口注册,Core 模块一律不 import 它
// (Core 消费者靠副作用 import 硬接某个包,换垂类时靠入口 import 恢复不了 —— ESM 会缓存)。
import "./finance/register_tasks.ts";
import { VIEWER_CSP } from "./viewer.ts";
import { loadSavedAgentPaths, probeCodeBuddyForSetup } from "./local_agent_runtime.ts";
import { beginChatProgress, readChatProgress } from "./chat_progress.ts";
import { updateAction, updateStatus } from "./update_check.ts";
import { API_COOKIE, API_PORT, PRODUCT_NAME } from "./brand.ts";
import { debateRunStream } from "./service.ts";
const MAX_BODY = 256 * 1024;

function send(res: http.ServerResponse, code: number, body: unknown, type = "application/json; charset=utf-8", htmlCsp = HTML_CSP): void {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  const csp = type.startsWith("text/html") ? { "Content-Security-Policy": htmlCsp } : {};
  res.writeHead(code, { "Content-Type": type, "Content-Length": Buffer.byteLength(data), ...SECURITY_HEADERS, ...csp });
  res.end(data);
}

function sendFile(res: http.ServerResponse, file: string, name: string, type: string): void {
  // 校验和打开必须落在同一个文件描述符上；若在 lstat 与读取之间把文件换成符号链接，
  // 仅靠路径检查仍可能把资料库之外的文件下载出去。
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("download target is not a regular file");
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      ...SECURITY_HEADERS,
    });
    const stream = fs.createReadStream(file, { fd, autoClose: true });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

function reportMime(ext: string): string {
  if (ext === "PDF") return "application/pdf";
  if (ext === "DOCX") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (ext === "CSV") return "text/csv; charset=utf-8";
  return "text/plain; charset=utf-8";
}

/** 所有响应统一带:不缓存、不发 Referer(登录 URL 含 token)、禁止 MIME 嗅探 */
const SECURITY_HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" } as const;

/**
 * HTML 响应额外的 CSP。
 * 🔴 `viewer.html` 是**运行产物**,内容来自生成链;它以 text/html 在 API 这个源上渲染,
 *    一旦里面混进 `<script>`,脚本就在"已认证的源"里跑 —— 可以用 cookie 拉别的运行报告再发出去。
 *    普通 HTML 禁止脚本；viewer 路由另用源码内固定脚本的哈希白名单，仍保持隔离源与禁止联网。
 */
const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; sandbox";

/**
 * /ui 与 /ui/runs/:id 是本服务自己拼的页面(运行 ID、报告正文都先转义),不带脚本,只靠普通链接互相跳转。
 * 纯 `sandbox` 会把页面变成不透明来源:点页面里的链接时浏览器把请求当成跨站
 * (Sec-Fetch-Site: cross-site 被拒成 403;SameSite=Strict 的 cookie 也不带,成 401)(#27)。
 * 这两页加 allow-same-origin 让同源链接照常带 cookie;仍不许脚本(没有 allow-scripts、没有 script-src)、表单和外部资源。
 */
const UI_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; sandbox allow-same-origin";

/** Cookie 只对这些只读 GET 路由有效(白名单,而不是"任何 GET");其余路由只认 Bearer */
export const COOKIE_GET_ROUTES: readonly RegExp[] = [/^\/ui$/, /^\/ui\/runs\/[^/]+$/, /^\/runs$/, /^\/runs\/[^/]+\/(viewer|report|status)$/];

/** `max` 只对明确需要大体积的路由放宽(导入要带 base64 文件);其余一律用默认 256KB */
function readBody(req: http.IncomingMessage, max = MAX_BODY): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    // 🔴 按**字节**计,不按字符计。原来 `buf += c` 先把 chunk 解码成字符串,再拿 `buf.length`
    //    (UTF-16 码元数)跟字节上限比 —— 一个中文字 3 字节只算 1,256KB 的上限实际能塞进约 768KB。
    //    顺带:攒 Buffer 也避免了在 chunk 边界上把多字节字符切成两半。
    const chunks: Buffer[] = [];
    let bytes = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      if (over) return; // 已经判超限了:继续把数据读完丢掉,别再累计也别再攒
      bytes += c.length;
      if (bytes > max) {
        // 超限之后:**继续读、但一律丢掉**。
        // 🔴 两条更"干脆"的做法都试过,都是错的:
        //    ① `req.destroy()` —— 掐断连接,客户端拿到 EPIPE / "network error",
        //       看不到那句"请求体过大",只会以为网断了;
        //    ② `req.pause()` —— 不读了但也不收,客户端卡在上传上、连接被长期占住;
        //       想在响应 flush 之后再 destroy socket 也不行:客户端还在写,照样 EPIPE。
        //    ⇒ 只有边读边丢才能同时做到:内存有界(丢掉不攒)、客户端写得完、
        //      写完就能读到我们回的 413。这也是通用 HTTP 服务器的常规做法。
        if (!over) {
          over = true;
          chunks.length = 0;
          reject(new ServiceError("body_too_large", "请求体过大"));
        }
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => { const buf = Buffer.concat(chunks).toString("utf8"); if (!buf.trim()) return resolve({}); try { const v = JSON.parse(buf); resolve(v && typeof v === "object" && !Array.isArray(v) ? v : {}); } catch { reject(new ServiceError("bad_json", "请求体不是合法 JSON")); } });
    req.on("error", reject);
  });
}

/** 浏览器跨站防护:带 Origin 的请求只接受本机来源;POST 必须是 application/json(浏览器表单 / text/plain 的无预检请求一律拒绝) */
function crossSiteReject(req: http.IncomingMessage): { code: number; error: string } | null {
  const origin = req.headers.origin;
  if (origin !== undefined && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(String(origin))) return { code: 403, error: "forbidden_origin" };
  const sfs = req.headers["sec-fetch-site"];
  if (sfs && sfs !== "same-origin" && sfs !== "none") return { code: 403, error: "forbidden_cross_site" };
  if (req.method === "POST" && !String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return { code: 415, error: "content_type_must_be_json" };
  return null;
}

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const UI_CSS = "body{font-family:-apple-system,'PingFang SC',sans-serif;margin:0;background:#f6f7f9;color:#1f2328}header{background:#1f2d3d;color:#fff;padding:14px 20px}main{padding:16px 20px}table{border-collapse:collapse;background:#fff;font-size:14px}th,td{border:1px solid #e2e8f0;padding:6px 10px;text-align:left}th{background:#eef2f7}a{color:#1d4ed8}pre{background:#fff;border:1px solid #e2e8f0;padding:12px;white-space:pre-wrap;font-size:13px}.tag{padding:1px 6px;border-radius:4px;background:#e2e8f0}.complete{background:#d1fae5}.failed{background:#fee2e2}.incomplete,.stale{background:#fef3c7}";

/** 常量时间比较:先各自取 SHA-256 再 timingSafeEqual,长度不同也不提前返回 */
export function tokenEquals(given: string | null | undefined, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = crypto.createHash("sha256").update(given, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b) && given.length === expected.length;
}

function cookieToken(req: http.IncomingMessage): string | null {
  const m = new RegExp(`(?:^|;\\s*)${API_COOKIE}=([A-Za-z0-9_-]+)`).exec(req.headers.cookie ?? "");
  return m ? m[1] : null;
}

function uiIndex(ctx: ServiceContext): string {
  const rows = listRuns(ctx, 200).map((r) => `<tr><td><a href="/ui/runs/${esc(r.run_id)}">${esc(r.run_id)}</a></td><td>${esc(r.symbol)}</td><td><span class="tag ${esc(r.status)}">${esc(r.status)}</span></td><td>${esc(r.started_at)}</td><td>${esc(r.finished_at)}</td><td><a href="/runs/${esc(r.run_id)}/viewer">查看器</a></td></tr>`).join("");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${PRODUCT_NAME} · 运行列表</title><style>${UI_CSS}</style></head><body><header><h1>${PRODUCT_NAME} · 运行列表</h1><div>本机只读页面,只列出运行记录。</div></header><main><table><thead><tr><th>run_id</th><th>主体</th><th>状态</th><th>开始</th><th>结束</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="6">(尚无运行;用 node orchestrator/src/run.ts 跑一次)</td></tr>'}</tbody></table></main></body></html>`;
}

function uiRun(ctx: ServiceContext, id: string): string | null {
  const st = researchStatus(ctx, id);
  if (!st.exists) return null;
  const rep = getReport(ctx, id);
  const reportText = rep.report ?? (rep.availability === "unvalidated" ? "报告尚未通过最终校验，正文暂不可用。本地草稿保留供排查。" : "这次运行尚无报告文件。");
  const stages = st.stages.map((s) => `<li>${esc(s.stage)} <span class="tag ${esc(s.status)}">${esc(s.status)}</span> × ${s.attempts}</li>`).join("");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${PRODUCT_NAME} · ${esc(id)}</title><style>${UI_CSS}</style></head><body><header><h1>${esc(st.run_id)} · <span class="tag ${esc(st.status)}">${esc(st.status)}</span></h1><div><a style="color:#9cf" href="/ui">← 运行列表</a> · 证据 ${st.evidence_count ?? "-"} · 计算 ${st.calculation_count ?? "-"} · ${st.viewer && rep.availability === "ready" ? `<a style="color:#9cf" href="/runs/${esc(id)}/viewer">打开证据查看器</a>` : "查看器尚不可用"}</div></header><main><h2>阶段</h2><ul>${stages}</ul><h2>report.md</h2><pre>${esc(reportText)}</pre></main></body></html>`;
}

/** 把浏览器主动停止 / 连接中断变成模型调用的 AbortSignal，避免页面停了后台仍继续计费。 */
async function withRequestAbort<T>(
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

/** 本机专用操作的唯一口径(远程模式 / 局域网与远程客户端 / 非回环连接都算远程),见 request_origin.ts */
const remoteSetupRequest = (req: http.IncomingMessage) => isRemoteRequest(req);

/**
 * `backgroundServices: false`:不在本进程启动已注册的后台服务(双进程形态下它们在 worker 进程里跑,
 * 见 background_services.ts)。默认 true,与单进程形态一致。
 */
export function createApiServer(ctx: ServiceContext, opts: { token: string; cookieLogin?: boolean; backgroundServices?: boolean }): http.Server {
  if (!opts.token || opts.token.length < 16) throw new Error("API token 必须 ≥ 16 字符(默认随机生成并写入 .local/api.token)");
  const cookieLogin = opts.cookieLogin !== false;  // 非本机绑定(明文 HTTP)时由 main 关闭:cookie 会被网络观察者截获
  const jobs = new BackgroundJobs(ctx.dataRoot);
  const workBuddyHandoffs = new WorkBuddyHandoffs();
  // 页面发起的 WorkBuddy 接入：经页面代理回到本服务，所以用启动器告诉我们的页面端口
  // 一键更新:成功后等页面拿到结论再退出,由启动器用新代码整套重启
  const updates = new UpdateRunner(() => ({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot, busy: () => jobs.busy(),
    canRestart: process.env.VRA_LAUNCHER_RESTART === "1" }), (job) => {
    console.log(`[update] ${job.state} ${job.from} -> ${job.to || "?"}${job.code ? " " + job.code : ""}`);
    if (job.state === "done" && job.restart === "auto") setTimeout(() => process.exit(RESTART_EXIT_CODE), 3000).unref?.();
  });
  const codeBuddyConnects = new CodeBuddyConnects({ repoRoot: ctx.repoRoot,
    uiOrigin: () => `http://127.0.0.1:${/^\d{1,5}$/.test(process.env.VRA_UI_PORT ?? "") ? process.env.VRA_UI_PORT : UI_PORT}` });
  // 整个请求处理包在 withRequestOrigin 里:拿不到 req 的服务层也能知道这次是不是远程(局域网)来的
  const server = http.createServer((req, res) => withRequestOrigin(req, () => handle(req, res)));
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<unknown> => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const cs = crossSiteReject(req);
      if (cs) return send(res, cs.code, { error: cs.error });
      // 鉴权:Bearer 对所有路由有效;Cookie(由 /login 用 token 换取)只对 COOKIE_GET_ROUTES 白名单里的只读 GET 有效(POST / 其它 GET 仍只认 Bearer,防 CSRF)
      const bearerOk = tokenEquals(req.headers.authorization ?? "", `Bearer ${opts.token}`);
      if (req.method === "GET" && url.pathname === "/login") {
        if (!cookieLogin) return send(res, 404, { error: "cookie login disabled (non-loopback bind)" });
        if (!tokenEquals(url.searchParams.get("token"), opts.token)) return send(res, 401, { error: "unauthorized" });
        res.writeHead(302, { "Set-Cookie": `${API_COOKIE}=${opts.token}; HttpOnly; SameSite=Strict; Path=/`, Location: "/ui", ...SECURITY_HEADERS });
        return res.end();
      }
      const cookieOk = cookieLogin && req.method === "GET" && COOKIE_GET_ROUTES.some((re) => re.test(url.pathname)) && tokenEquals(cookieToken(req), opts.token);
      if (!bearerOk && !cookieOk) return send(res, 401, { error: "unauthorized" });
      if (req.method === "GET" && url.pathname === "/ui") return send(res, 200, uiIndex(ctx), "text/html; charset=utf-8", UI_CSP);
      if (req.method === "GET" && /^\/ui\/runs\/[^/]+$/.test(url.pathname)) { const t = uiRun(ctx, decodeURIComponent(url.pathname.split("/")[3])); return t === null ? send(res, 404, { error: "no such run" }) : send(res, 200, t, "text/html; charset=utf-8", UI_CSP); }
      const parts = url.pathname.split("/").filter(Boolean);
      const extensionLimit=req.method==="POST" && url.pathname==="/mentors/import-pack" ? 32*1024*1024 : MAX_BODY;
      const extension = currentPlugin().apiRoute?.(ctx, req.method ?? "", parts, (maxBytes = 32_768) => readBody(req, Math.min(extensionLimit, maxBytes)));
      if (extension !== undefined) return send(res, 200, await extension);
      const q = Object.fromEntries(url.searchParams.entries());
      if (url.pathname === "/preference-backup" && req.method === "GET") return send(res,200,preferenceBackup(ctx.dataRoot));
      if (url.pathname === "/preference-backup" && req.method === "POST") return send(res,200,restorePreferences(ctx.dataRoot,await readBody(req,PREFERENCE_BACKUP_MAX_BYTES)));
      if (req.method === "GET" && url.pathname === "/source-health") return send(res,200,sourceHealth(ctx.dataRoot));
      if (parts[0] === "preferences" && parts.length === 2) {
        if (req.method === "GET") return send(res,200,preference(ctx.dataRoot,parts[1]));
        if (req.method === "POST") {
          const b=await readBody(req);
          try { return send(res,200,savePreference(ctx.dataRoot,parts[1],b.value,Number(b.revision))); }
          catch { return send(res,409,{error:"设置保存失败或版本已变化，请重新载入。"}); }
        }
      }
      if (req.method === "GET" && url.pathname === "/background-jobs") return send(res, 200, jobs.list());
      if (req.method === "GET" && parts[0] === "background-jobs" && parts.length === 2) {
        const job = jobs.get(parts[1], Math.max(0, Number(q.after) || 0));
        return send(res, job ? 200 : 404, job ?? { error: "任务不存在" });
      }
      if (req.method === "POST" && parts[0] === "background-jobs" && parts[2] === "cancel") return send(res, 200, { requested: jobs.cancel(parts[1]) });
      if (req.method === "POST" && url.pathname === "/background-jobs") {
        const b = await readBody(req);
        if (b.kind !== "debate" || !/^[A-Za-z0-9.]{1,20}$/.test(String(b.symbol ?? ""))) return send(res, 400, { error: "任务参数无效" });
        const symbol = String(b.symbol);
        const previous = b.previous && typeof b.previous === "object" && "text" in b.previous && "at" in b.previous && typeof b.previous.text === "string" && typeof b.previous.at === "string" ? { text: b.previous.text.slice(0,6000), at: b.previous.at.slice(0,32) } : undefined;
        const id = jobs.start(`debate:${symbol}`, symbol, (signal, emit) => debateBackground(ctx, { symbol, depth: String(b.depth ?? "2"), previous, llm: b.llm, executionMode: b.executionMode }, signal, emit, id));
        return send(res, 202, { id });
      }
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, version: productVersion() });
      // 设置页要看的有效配置。**只读** —— 不提供任何写入密钥的入口(见 service.productInfo)
      if (req.method === "GET" && url.pathname === "/product") return send(res, 200, productInfo(ctx));
      // 新版提示:GET 到点了才去 GitHub 查(每天一次,没查成隔一小时再试,5 秒超时);POST {action: disable|enable|skip|check, version?}
      if (req.method === "GET" && url.pathname === "/update") return send(res, 200, await updateStatus({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot }));
      if (req.method === "POST" && url.pathname === "/update") {
        const b = await readBody(req);
        // 换代码只许在这台电脑上点;远程访问(手机、云端链接)不行
        if (b.action === "apply" || b.action === "apply_status") {
          if (remoteSetupRequest(req)) return send(res, 403, { error: "remote_forbidden" });
          return send(res, 200, b.action === "apply" ? updates.start() : updates.status() ?? { state: "idle" });
        }
        return send(res, 200, await updateAction({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot }, b));
      }
      if (req.method === "GET" && url.pathname === "/local-agents") return send(res, 200, await localAgents(ctx, process.env, url.searchParams.get('provider') ?? undefined));
      if (req.method === "POST" && url.pathname === "/local-agents/codebuddy/handoff") {
        if (remoteSetupRequest(req)) {
          return send(res, 403, { error: "remote_forbidden" });
        }
        const { action, id } = await readBody(req);
        if (action === "begin") return send(res, 200, { id: workBuddyHandoffs.begin() });
        if (typeof id !== "string") throw new ServiceError("bad_request", "缺少本次接入编号");
        if (action === "claim") return send(res, 200, workBuddyHandoffs.claim(id));
        if (action === "fail") { workBuddyHandoffs.finish(id, "failed"); return send(res, 200, { ok: true }); }
        throw new ServiceError("bad_request", "未知接入操作");
      }
      // 页面上的「一键授权接入」：start 起一次接入（没授权时官方命令行自己打开官方授权页），status 看进度，cancel 取消
      if (req.method === "POST" && url.pathname === "/local-agents/codebuddy/connect") {
        if (remoteSetupRequest(req)) return send(res, 403, { error: "remote_forbidden" });
        const b = await readBody(req);
        if (b.action === "start") return send(res, 200, codeBuddyConnects.start({ site: b.site, allowInstall: b.allow_install }));
        const job = b.action === "status" ? codeBuddyConnects.status(b.id) : b.action === "cancel" ? codeBuddyConnects.cancel(b.id) : null;
        if (job === null) throw new ServiceError("bad_request", "未知接入操作");
        if (!job) throw new ServiceError("connect_expired", "这次接入已经结束，请重新开始");
        return send(res, 200, job);
      }
      if (req.method === "POST" && url.pathname === "/local-agents/codebuddy/match") {
        if (remoteSetupRequest(req)) {
          return send(res, 403, { error: "remote_forbidden" });
        }
        const expected = (await readBody(req)).path;
        if (typeof expected !== "string" || !path.isAbsolute(expected)) throw new ServiceError("bad_agent_path", "需要 CLI 文件绝对路径");
        // Discover the server's existing runtime. The caller's path is only compared, never read or executed.
        const selected = await probeCodeBuddyForSetup();
        return send(res, 200, { matches: selected.available && !!selected.cli_path && path.relative(selected.cli_path, expected) === "" });
      }
      // 设置页手动指定 WorkBuddy 位置:{"path": "D:\\Program Files\\WorkBuddy"};{"path": null} = 恢复自动检测
      if (req.method === "POST" && url.pathname === "/local-agents/codebuddy/path") {
        const b = await readBody(req);
        if (Object.hasOwn(b, "require_ready") && typeof b.require_ready !== "boolean") throw new ServiceError("bad_agent_path", "require_ready 必须是布尔值");
        return send(res, 200, await setCodeBuddyLocation(ctx, Object.hasOwn(b, "path") ? b.path : undefined, envForRequest(req), b.require_ready === true));
      }
      // 设置页的选填凭据(垂类声明,见 Plugin.savedCredentials):GET 只给来源和打码后的样子;POST {<字段>: 值},值为 null = 清除
      if (parts[0] === "settings" && parts.length === 2 && parts[1] && savedCredential(parts[1])) {
        if (req.method === "GET") return send(res, 200, credentialStatus(ctx, parts[1]));
        if (req.method === "POST") return send(res, 200, setCredential(ctx, parts[1], await readBody(req), envForRequest(req)));
      }
      if (req.method === "GET" && url.pathname === "/endpoints") return send(res, 200, listEndpoints(ctx, { layer: q.layer, market: q.market, q: q.q, enabled_only: q.enabled_only === "1", for_ui: q.all !== "1" }));
      // 界面查询:页面按**名字**要一屏数据,不点名物理端点(见 service.pageQuery)
      if (req.method === "GET" && parts[0] === "page" && parts[1] && parts.length === 2) {
        return await withRequestAbort(req, res, async (signal) => send(res, 200, await pageQuery(ctx, { query: parts[1], symbol: q.symbol, refresh: q.refresh === "1", ...(q.mode ? { mode: q.mode } : {}), signal })));
      }
      // 用户在界面上拨过某个块参数的那次查询走 POST:参数是结构化的,塞查询串会变成字符串猜类型。
      // ⚠️ 能拨哪些键由垂类的 `userArgs` 白名单说了算,这里不放宽(见 service.pickUserArgs)。
      if (req.method === "POST" && parts[0] === "page" && parts[1] && parts.length === 2) {
        return await withRequestAbort(req, res, async (signal) => {
          const b = (await readBody(req)) as { symbol?: string; refresh?: boolean; blockArgs?: Record<string, Record<string, unknown>>; mode?: string };
          return send(res, 200, await pageQuery(ctx, { query: parts[1], symbol: b?.symbol, refresh: b?.refresh === true, blockArgs: b?.blockArgs, ...(b?.mode !== undefined ? { mode: b.mode } : {}), signal }));
        });
      }
      // 多空辩论:开一场 → 逐个阶段推进(一次一个,界面据此逐段显示)
      // 垂类自带的工具:GET 列清单 / POST 跑一个。Core **不知道**这些工具各自是干什么的。
      if (req.method === "GET" && url.pathname === "/tools") {
        return send(res, 200, { tools: listTools() });
      }
      if (req.method === "POST" && parts[0] === "tool" && parts[1] && parts.length === 2) {
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req) as { input?: unknown; llm?: unknown; executionMode?: unknown };
          return send(res, 200, await runToolRequest(ctx, parts[1], b, signal));
        });
      }
      // 对话式工具：Agent 负责补问和组参数；条件齐备后仍由上面的同一条工具执行链真实运行。
      if(req.method === "GET" && parts[0] === "guided-progress" && parts.length === 3) {
        return send(res,200,progressOf(ctx.dataRoot,parts[1]!,parts[2]!));
      }
      if (req.method === "POST" && parts[0] === "guided-tool" && parts[1] && parts.length === 2) {
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req);
          return send(res, 200, await guidedToolTurn(ctx, parts[1], b as never, signal));
        });
      }
      if (req.method === "POST" && parts[0] === "guided-job" && parts[1] && parts.length === 2) {
        const b=await readBody(req),name=parts[1];
        const spec=Object.hasOwn(currentPlugin().tools??{},name)?currentPlugin().tools?.[name]:undefined;
        if(!spec?.archive)return send(res,400,{error:"此工具不支持后台任务"});
        if(typeof b.message!=="string"||!b.message.trim()||b.message.length>24000)return send(res,400,{error:"消息内容无效"});
        const id:string=startGuidedJob(jobs,name,String(b.session??""),String(b.turn??""),spec.label,
          (signal,phase,output)=>guidedToolTurn(ctx,name,b,signal,phase,output),
          (reply,marker)=>{
            const p=spec.archive!;
            const tag=`<!-- task:${marker} -->`;
            if((ledgerList(ctx,p.kind)[p.kind]??[]).some(r=>String(r.body??"").includes(tag)))return;
            const body=[`# ${reply.title}`,"",`## ${p.sections[0]}`,reply.question,"",`## ${p.sections[1]}`,reply.hypothesis,"",`## ${p.sections[2]}`,...(reply.logic??[]).map(v=>`- ${v}`),"",`## ${p.sections[3]}`,reply.report,"",`[查看完整工具结果与图表](/tasks?job=${id})`,"",tag].join("\n");
            ledgerUpsert(ctx,{kind:p.kind,record:{category:p.category,title:reply.title,body,...(p.sourcePage&&ledgerKinds(ctx)[p.kind]?.properties.workspace_source?{workspace_source:{page:p.sourcePage,job:id}}:{})}});
          });
        return send(res,202,{id});
      }
      if (req.method === "POST" && url.pathname === "/debate/stream") {
        return await withRequestAbort(req, res, async signal => {
          const b = await readBody(req);
          res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" });
          res.flushHeaders();
          const emit = (event: unknown) => {
            if (res.destroyed || res.writableEnded) return;
            if (res.writableLength > 1024 * 1024) { res.destroy(); return; }
            res.write(JSON.stringify(event) + "\n");
          };
          const heartbeat = setInterval(() => emit({ type: "heartbeat" }), 5000);
          try {
            await debateRunStream(ctx, { symbol: String(b.symbol ?? ""), depth: String(b.depth ?? "2"), previous: b.previous && typeof b.previous === "object" && "text" in b.previous && "at" in b.previous && typeof b.previous.text === "string" && typeof b.previous.at === "string" ? { text: b.previous.text.slice(0,6000), at: b.previous.at.slice(0,32) } : undefined, llm: b.llm, executionMode: b.executionMode }, signal, emit);
          } catch (error) {
            emit({ type: "error", message: error instanceof ServiceError ? redact(error.message, 200) : "连接中断或生成未完成；已完成的内容仍保留，请重试。" });
          } finally { clearInterval(heartbeat); if (!res.destroyed) res.end(); }
        });
      }
      if (req.method === "POST" && url.pathname === "/debate") {
        return await withRequestAbort(req, res, async (signal) => {
          const b = (await readBody(req)) as { symbol?: string; session?: string; depth?: string; llm?: unknown; executionMode?: unknown };
          return send(res, 200, await debateStart(ctx, {
            symbol: String(b?.symbol ?? ""),
            ...(b?.session ? { session: b.session } : {}),
            ...(b?.depth ? { depth: String(b.depth) } : {}),
            ...(b?.executionMode !== undefined ? { executionMode: b.executionMode } : {}),
            ...(b?.llm !== undefined ? { llm: b.llm } : {}),
          }, signal));
        });
      }
      if (req.method === "POST" && parts[0] === "debate" && parts[1] && parts[2] === "advance") {
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req);
          return send(res, 200, await debateAdvance(ctx, { id: parts[1],
            ...(b.executionMode !== undefined ? { executionMode: b.executionMode } : {}),
            ...(b.llm !== undefined ? { llm: b.llm } : {}) }, signal));
        });
      }
      if (req.method === "POST" && url.pathname === "/fetch") {
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req);
          return send(res, 200, await fetchEndpoint(ctx, { ...b, signal } as never));
        });
      }
      // 统一任务入口：客户端只提交高层 task；路由器自行决定 deterministic / Quick / Deep。
      // Deep 只经适配器启动既有六阶段编排；旧 /research 保持兼容。
      if (req.method === "POST" && url.pathname === "/tasks") {
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req);
          return send(res, 200, await runUnifiedTask(ctx, b, signal, {
            deepTargetResolver: deepTargetResolverFor(ctx.dataRoot),
          }));
        });
      }
      if (req.method === "POST" && url.pathname === "/tasks/resume") {
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req);
          return send(res, 200, await resumeUnifiedTask(ctx, b, signal, {
            deepTargetResolver: deepTargetResolverFor(ctx.dataRoot),
          }));
        });
      }
      // Normal Agent chat uses product tools; direct mode and internal probes stay separate.
      if (req.method === "POST" && url.pathname === "/chat/confirm-research") {
        const b = await readBody(req);
        return send(res, 200, confirmChatResearch(ctx, b));
      }
      if (req.method === "GET" && url.pathname.startsWith("/chat/progress/")) {
        return send(res, 200, readChatProgress(ctx.dataRoot, url.pathname.slice("/chat/progress/".length)));
      }
      if (req.method === "POST" && url.pathname === "/chat") {
        // body 里可带 `llm`(界面上选的模型 + 用户自己的 key)。
        // 🔴 key 只在这一次请求的内存里流转 —— 不写配置、不进日志、不入账本。
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req);
          let progress: ReturnType<typeof beginChatProgress> | undefined;
          if (b.progress_id !== undefined) {
            try { progress = beginChatProgress(ctx.dataRoot, b.progress_id); }
            catch { throw new ServiceError("bad_progress_id", "任务状态编号无效或已占用"); }
          }
          try {
            const result = await chatSend(ctx, b as never, signal, progress);
            progress?.("complete");
            return send(res, 200, result);
          } catch (error) { progress?.("failed"); throw error; }
        });
      }
      // 外部 RSS 标题翻译：与自由对话分开，后端固定 developer 指令、schema 与一次性线程。
      if (req.method === "POST" && url.pathname === "/translate-headlines") {
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req);
          return send(res, 200, await translateHeadlines(ctx, b as never, signal));
        });
      }
      // 连接探针：后端固定令牌、不召回资料、不复用线程 —— 设置页「测试并保存」专用，不是第二个聊天入口（#40）。
      if (req.method === "POST" && url.pathname === "/llm-probe") {
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req);
          const id = b.workbuddy_handoff;
          if (id !== undefined && (typeof id !== "string" || workBuddyHandoffs.status(id) !== "waiting" ||
              (b.llm as { provider?: unknown } | undefined)?.provider !== "cli-codebuddy" || remoteSetupRequest(req))) {
            throw new ServiceError("invalid_handoff", "本次 WorkBuddy 接入已失效，请重新连接");
          }
          const probe = await llmProbe(ctx, b as never, signal);
          if (probe.ok && typeof id === "string") workBuddyHandoffs.finish(id, "verified");
          return send(res, 200, probe);
        });
      }
      // 资料导入:上传截图 / 文本 → agent 转写成台账**草稿**(不直接落库,见 ingest.ts)。
      // base64 会把体积放大约 1/3,再留些余量给 JSON 外壳
      if (req.method === "POST" && url.pathname === "/import") {
        return await withRequestAbort(req, res, async (signal) => {
          const b = await readBody(req, Math.ceil(IMPORT_MAX_TOTAL_BYTES * 1.4));
          return send(res, 200, await ingestFiles(ctx, b as never, signal));
        });
      }
      // 用户资料:上传后先提取正文并建立本地索引，成功才出现在列表。
      if (req.method === "GET" && url.pathname === "/reports") return send(res, 200, reportsList(ctx));
      if (req.method === "POST" && url.pathname === "/reports") {
        const b = await readBody(req, Math.ceil(REPORT_MAX_BYTES * 1.4) + 16 * 1024);
        return send(res, 200, await reportUpload(ctx, b));
      }
      if (req.method === "POST" && parts[0] === "reports" && parts[1] && parts[2] === "delete" && parts.length === 3) {
        await readBody(req);
        return send(res, 200, await reportDelete(ctx, { id: parts[1] }));
      }
      if (req.method === "GET" && parts[0] === "reports" && parts[1] && parts[2] === "download" && parts.length === 3) {
        const found = reportDownload(ctx, parts[1]);
        return found ? sendFile(res, found.path, found.report.name, reportMime(found.report.ext)) : send(res, 404, { error: "no_such_report" });
      }
      if (req.method === "GET" && parts[0] === "reports" && parts[1] && parts[2] === "preview" && parts.length === 3) {
        const found = reportPreview(ctx, parts[1]);
        return found ? send(res, 200, found) : send(res, 404, { error: "no_such_report" });
      }
      if (req.method === "POST" && url.pathname === "/research") { const b = await readBody(req); return send(res, 202, startResearch(ctx, b as never)); }
      if (req.method === "POST" && url.pathname === "/research/cancel") {
        const b = await readBody(req);
        if (Object.keys(b).some((key) => key !== "run_id")) throw new ServiceError("bad_request", "取消只接受研究编号");
        return send(res, 200, cancelResearch(ctx, b.run_id));
      }
      if (req.method === "DELETE" && parts[0] === "runs" && parts[1] && parts.length === 2) {
        // 删除一次研究运行(归档清理,用户反馈 2026-09-06);service 层做终态确认——清单缺失/损坏/未结束、
        // control 明确在跑或读不出来都拒(manifest_missing/manifest_corrupt/run_in_progress/control_unreadable),
        // 删除动作本身失败则是 delete_failed。
        const r = deleteRun(ctx, parts[1]);
        // 404 体带上 error 码:调用方要能把"这条本来就不在了"和"代理/路由返回的 404"分开,
        // 只看状态码分不开(前端会把后者也当成删成功,见 backend.deleteRun)
        return r.deleted ? send(res, 200, r) : send(res, 404, { ...r, error: "not_found" });
      }
      if (req.method === "GET" && url.pathname === "/runs") return send(res, 200, listRuns(ctx, q.limit ? Number(q.limit) : undefined, q.before));
      // 「昨天以来变了什么」:对齐同一对象最近两次研究。**不足两次会报 need_two_runs**,
      // 调用方据此区分"没变化"与"还没有可比较的第二次"——这两件事完全不同(见 service.evidenceAlerts)。
      if (req.method === "GET" && url.pathname === "/alerts") {
        return send(res, 200, evidenceAlerts(ctx, { symbol: String(q.symbol ?? ""), market: q.market, base: q.base, next: q.next }));
      }
      if (req.method === "GET" && parts[0] === "runs" && parts[1] && parts[2]) {
        const id = parts[1];
        if (parts[2] === "status") return send(res, 200, researchStatus(ctx, id));
        if (parts[2] === "report") return send(res, 200, getReport(ctx, id));
        if (parts[2] === "compare") return send(res, 200, compareRuns(ctx, id));
        if (parts[2] === "evidence") return send(res, 200, getEvidence(ctx, id, { field: q.field, source: q.source, q: q.q, limit: q.limit ? Number(q.limit) : undefined }));
        if (parts[2] === "manifest") { const t = readRunFile(ctx, id, "manifest.json"); return t === null ? send(res, 404, { error: "no such run" }) : send(res, 200, t); }
        if (parts[2] === "viewer") { const t = readRunFile(ctx, id, "viewer.html"); return t === null ? send(res, 404, { error: "no viewer" }) : send(res, 200, t, "text/html; charset=utf-8", VIEWER_CSP); }
      }
      if (req.method === "GET" && parts[0] === "knowledge" && parts[1] && parts[2]) return send(res, 200, knowledgeRecall(ctx, parts[2], parts[1]));
      // 端点观测序列(只读)。⚠️ 端点 id 会被拼进文件路径 —— service 层用**注册表白名单**校验,
      //    不做路径清洗(清洗规则总有想不到的编码形式,白名单没有想不到的情形)
      if (req.method === "GET" && parts[0] === "series" && parts[1] && parts.length === 2) {
        return send(res, 200, thermoSeries(ctx, decodeURIComponent(parts[1])));
      }

      // ---- 定时提醒与收件箱(notify.ts)----
      // 写操作同样一律 POST JSON;群机器人地址只回显打码后的样子
      if (req.method === "GET" && url.pathname === "/notify") return send(res, 200, notifyOverview(ctx));
      if (req.method === "POST" && parts[0] === "notify" && parts.length >= 2 && parts.length <= 3) {
        const b = await readBody(req);
        return send(res, 200, await notifyAction(ctx, parts.slice(1).join("/"), b));
      }

      // ---- 垂类视图(views.ts):按名字要一屏整理好的只读数据 ----
      if (parts[0]==="view" && parts[1]==="player_sync" && remoteSetupRequest(req)) {
        return send(res,403,{error:"local_only",message:"请从本机工作台管理比赛浏览器和定时同步。"});
      }
      if (req.method === "GET" && parts[0] === "view" && parts[1] && parts.length === 2) {
        return await withRequestAbort(req, res, async (signal) => send(res, 200, await runView(ctx, parts[1], q, signal)));
      }
      if (req.method === "POST" && parts[0] === "view" && parts[1] && parts.length === 2) {
        const b = await readBody(req, viewActionBodyLimit(parts[1]));
        return await withRequestAbort(req, res, async (signal) => send(res, 200, await runViewAction(ctx, parts[1], b, signal)));
      }

      // ---- 用户自有台账 ----
      // 🔴 写操作一律用 POST(含删除),不用 DELETE:crossSiteReject 的"必须 application/json"
      //    这条只覆盖 POST —— 换成 DELETE 就绕过了那道无预检防线,而 cookie 白名单又只放行只读 GET。
      //    路径可读性让位于"所有写操作走同一套防护"。
      if (req.method === "GET" && url.pathname === "/ledger") {
        // 一次读盘拿两半:分两次调会让 records 与 issues 来自不同快照(见 service.ledgerSnapshot)
        const snap = ledgerSnapshot(ctx);
        return send(res, 200, { kinds: ledgerKinds(ctx), labels: ledgerLabels(ctx), records: snap.records, issues: snap.issues });
      }
      if (req.method === "GET" && parts[0] === "ledger" && parts[1] && parts.length === 2) return send(res, 200, ledgerList(ctx, parts[1]));
      if (req.method === "POST" && parts[0] === "ledger" && parts[1] && parts.length === 2) {
        assertGenericLedgerWrite(ctx, parts[1]); // 垂类自管的种类不许经通用接口写(见 service)
        const b = await readBody(req);
        // 兼容两种写法:{...字段} 或 {record:{...}}。
        // ⚠️ 用 hasOwnProperty 而不是 `b.record ?? b` —— 后者会把显式的 `{"record": null}`
        //    回退成"整个请求体就是记录",把一个结构错误伪装成字段校验错误。
        const rec = Object.prototype.hasOwnProperty.call(b, "record") ? b.record : b;
        return send(res, 200, ledgerUpsert(ctx, { kind: parts[1], record: rec as Record<string, unknown> }));
      }
      if (req.method === "POST" && parts[0] === "ledger" && parts[1] && parts[2] === "delete" && parts.length === 3) {
        assertGenericLedgerWrite(ctx, parts[1]);
        const b = await readBody(req);
        return send(res, 200, ledgerRemove(ctx, { kind: parts[1], id: String(b.id ?? "") }));
      }

      // ---- 防篡改登记簿(audit_chain.ts):核对只读;登记 / 比链头同样走 POST JSON ----
      if (req.method === "GET" && url.pathname === "/audit") return send(res, 200, auditVerify(ctx));
      if (req.method === "POST" && url.pathname === "/audit/register") {
        const b = await readBody(req);
        return send(res, 200, auditRegister(ctx, { changed: b.changed, missing: b.missing }));
      }
      if (req.method === "POST" && url.pathname === "/audit/check-head") {
        const b = await readBody(req);
        return send(res, 200, auditCheckHead(ctx, b.head));
      }
      return send(res, 404, { error: "not found" });
    } catch (e) {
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
  };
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
  // 进程级兜底:漏网的 Promise 拒绝只记日志;未捕获异常 → 停止接请求、停后台服务 → 非 0 退出,由启动器的守护器重启
  installProcessGuards({
    shutdown: (done) => {
      srv.close(() => done());
      srv.closeAllConnections();
    },
  });
  // 定时提醒只在真正的后台进程里按点跑(测试里 createApiServer 不会启动它);VRA_SCHEDULER=off 可关
  if (!separate && process.env.VRA_SCHEDULER !== "off") startScheduler(ctx);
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
