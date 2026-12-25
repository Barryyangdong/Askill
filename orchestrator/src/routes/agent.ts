/** 取数、界面查询、垂类工具、多空辩论、统一任务、对话与资料导入 —— 会调用大脑或取数的接口 */
import type { Hono } from "hono";
import { z } from "zod";
import { progressOf } from "../guided_progress.ts";
import { startGuidedJob } from "../guided_background.ts";
import { currentPlugin } from "../plugin.ts";
import { resumeUnifiedTask, runUnifiedTask } from "../task_service.ts";
import { deepTargetResolverFor } from "../deep_target_registry.ts";
import { beginChatProgress, readChatProgress } from "../chat_progress.ts";
import { isRemoteRequest } from "../request_origin.ts";
import { markStale, servingStale } from "../snapshot.ts";
import {
  IMPORT_MAX_TOTAL_BYTES, ServiceError, chatSend, confirmChatResearch, debateAdvance, debateRunStream, debateStart, fetchEndpoint,
  guidedToolTurn, ingestFiles, ledgerKinds, ledgerReplace, listEndpoints, listTools, llmProbe, pageQuery, redact,
  runToolRequest, translateHeadlines,
} from "../service.ts";
import { SECURITY_HEADERS } from "../http/respond.ts";
import { abortable, handled, jsonBody, on, queryOf, reply, type ApiEnv } from "../http/router.ts";
import { previousOf } from "./system.ts";
import type { RouteDeps } from "./deps.ts";
import type { PageQueryRequest } from "../contract/page.ts";

/** 对话式工具的后台任务:一条用户消息,长度有上限 */
const GuidedJobMessage = z.string().refine((m) => !!m.trim() && m.length <= 24000);

export function toolRoutes(app: Hono<ApiEnv>, { ctx, jobs }: RouteDeps): void {
  on(app, "GET", "/endpoints", (c) => {
    const q = queryOf(c);
    return reply(c, 200, listEndpoints(ctx, { layer: q.layer, market: q.market, q: q.q, enabled_only: q.enabled_only === "1", for_ui: q.all !== "1" }));
  });
  // 界面查询:页面按**名字**要一屏数据,不点名物理端点(见 service.pageQuery)
  on(app, "GET", "/page/:query", abortable(), async (c) => {
    const q = queryOf(c);
    const { value, stale } = await servingStale(() => pageQuery(ctx, { query: c.var.parts[1]!, symbol: q.symbol, refresh: q.refresh === "1", ...(q.mode ? { mode: q.mode } : {}), signal: c.var.signal }));
    return reply(c, 200, markStale(value, stale));
  });
  // 用户在界面上拨过某个块参数的那次查询走 POST:参数是结构化的,塞查询串会变成字符串猜类型。
  // ⚠️ 能拨哪些键由垂类的 `userArgs` 白名单说了算,这里不放宽(见 service.pickUserArgs)。
  on(app, "POST", "/page/:query", abortable(), jsonBody(), async (c) => {
    const b = c.var.body as PageQueryRequest;
    const { value, stale } = await servingStale(() => pageQuery(ctx, { query: c.var.parts[1]!, symbol: b?.symbol, refresh: b?.refresh === true, blockArgs: b?.blockArgs, ...(b?.mode !== undefined ? { mode: b.mode } : {}), ...(b?.day !== undefined ? { day: b.day } : {}), signal: c.var.signal }));
    return reply(c, 200, markStale(value, stale));
  });
  // 垂类自带的工具:GET 列清单 / POST 跑一个。Core **不知道**这些工具各自是干什么的。
  on(app, "GET", "/tools", (c) => reply(c, 200, { tools: listTools() }));
  on(app, "POST", "/tool/:name", abortable(), jsonBody(), async (c) =>
    reply(c, 200, await runToolRequest(ctx, c.var.parts[1]!, c.var.body as { input?: unknown; llm?: unknown; executionMode?: unknown }, c.var.signal)));
  // 对话式工具：Agent 负责补问和组参数；条件齐备后仍由上面的同一条工具执行链真实运行。
  on(app, "GET", "/guided-progress/:session/:turn", async (c) => reply(c, 200, await progressOf(ctx.dataRoot, c.var.parts[1]!, c.var.parts[2]!)));
  on(app, "POST", "/guided-tool/:name", abortable(), jsonBody(), async (c) =>
    reply(c, 200, await guidedToolTurn(ctx, c.var.parts[1]!, c.var.body as never, c.var.signal)));
  on(app, "POST", "/guided-job/:name", jsonBody(), async (c) => {
    const b = c.var.body, name = c.var.parts[1]!;
    const spec = Object.hasOwn(currentPlugin().tools ?? {}, name) ? currentPlugin().tools?.[name] : undefined;
    if (!spec?.archive) return reply(c, 400, { error: "此工具不支持后台任务" });
    if (!GuidedJobMessage.safeParse(b.message).success) return reply(c, 400, { error: "消息内容无效" });
    const id: string = await startGuidedJob(jobs, name, String(b.session ?? ""), String(b.turn ?? ""), spec.label,
      (signal, phase, output, taskId) => guidedToolTurn(ctx, name, b, signal, phase, output, taskId),
      async (reply, marker) => {
        const p = spec.archive!;
        const tag = `<!-- task:${marker} -->`;
        const body = [`# ${reply.title}`, "", `## ${p.sections[0]}`, reply.question, "", `## ${p.sections[1]}`, reply.hypothesis, "", `## ${p.sections[2]}`, ...(reply.logic ?? []).map(v => `- ${v}`), "", `## ${p.sections[3]}`, reply.report, "", `[查看完整工具结果与图表](/tasks?job=${id})`, "", tag].join("\n");
        const record = { category: p.category, title: reply.title, body, ...(p.sourcePage && ledgerKinds(ctx)[p.kind]?.properties.workspace_source ? { workspace_source: { page: p.sourcePage, job: id } } : {}) };
        // 查重和写入在同一个事务里:已归档过(正文带这个标记)就不再写
        await ledgerReplace(ctx, { kind: p.kind, match: r => String(r.body ?? "").includes(tag), records: (cur) => (cur.length ? cur : [record]) });
      });
    return reply(c, 202, { id });
  });
}

export function debateRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  // 多空辩论:流式一次跑完(NDJSON,心跳 5 秒);或开一场 → 逐个阶段推进(一次一个,界面据此逐段显示)
  on(app, "POST", "/debate/stream", abortable(), jsonBody(), async (c) => {
    const b = c.var.body, res = c.env.outgoing;
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    const emit = (event: unknown) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.writableLength > 1024 * 1024) { res.destroy(); return; }
      res.write(JSON.stringify(event) + "\n");
    };
    const heartbeat = setInterval(() => emit({ type: "heartbeat" }), 5000);
    try {
      await debateRunStream(ctx, { symbol: String(b.symbol ?? ""), depth: String(b.depth ?? "2"), previous: previousOf(b.previous), llm: b.llm, executionMode: b.executionMode }, c.var.signal, emit);
    } catch (error) {
      emit({ type: "error", message: error instanceof ServiceError ? redact(error.message, 200) : "连接中断或生成未完成；已完成的内容仍保留，请重试。" });
    } finally { clearInterval(heartbeat); if (!res.destroyed) res.end(); }
    return handled();
  });
  on(app, "POST", "/debate", abortable(), jsonBody(), async (c) => {
    const b = c.var.body as { symbol?: string; session?: string; depth?: string; llm?: unknown; executionMode?: unknown };
    return reply(c, 200, await debateStart(ctx, {
      symbol: String(b?.symbol ?? ""),
      ...(b?.session ? { session: b.session } : {}),
      ...(b?.depth ? { depth: String(b.depth) } : {}),
      ...(b?.executionMode !== undefined ? { executionMode: b.executionMode } : {}),
      ...(b?.llm !== undefined ? { llm: b.llm } : {}),
    }, c.var.signal));
  });
  on(app, "POST", "/debate/:id/advance/*", abortable(), jsonBody(), async (c) => {
    const b = c.var.body;
    return reply(c, 200, await debateAdvance(ctx, { id: c.var.parts[1]!,
      ...(b.executionMode !== undefined ? { executionMode: b.executionMode } : {}),
      ...(b.llm !== undefined ? { llm: b.llm } : {}) }, c.var.signal));
  });
}

export function taskRoutes(app: Hono<ApiEnv>, { ctx, workBuddyHandoffs }: RouteDeps): void {
  // 结果自带 stale(过期的公共快照先顶上、后台在补)
  // 请求体里不许带 upstream:后台备好的端点只回现成的,从这里不能催着真取
  on(app, "POST", "/fetch", abortable(), jsonBody(), async (c) => reply(c, 200, (await servingStale(() => fetchEndpoint(ctx, { ...c.var.body, signal: c.var.signal, upstream: undefined } as never))).value));
  // 统一任务入口：客户端只提交高层 task；路由器自行决定 deterministic / Quick / Deep。
  // Deep 只经适配器启动既有六阶段编排；旧 /research 保持兼容。
  on(app, "POST", "/tasks", abortable(), jsonBody(), async (c) =>
    reply(c, 200, await runUnifiedTask(ctx, c.var.body, c.var.signal, { deepTargetResolver: deepTargetResolverFor(ctx.dataRoot) })));
  on(app, "POST", "/tasks/resume", abortable(), jsonBody(), async (c) =>
    reply(c, 200, await resumeUnifiedTask(ctx, c.var.body, c.var.signal, { deepTargetResolver: deepTargetResolverFor(ctx.dataRoot) })));
  // Normal Agent chat uses product tools; direct mode and internal probes stay separate.
  on(app, "POST", "/chat/confirm-research", jsonBody(), async (c) => reply(c, 200, await confirmChatResearch(ctx, c.var.body)));
  on(app, "GET", { path: "/chat/progress/*", raw: /^\/chat\/progress\// }, async (c) =>
    reply(c, 200, await readChatProgress(ctx.dataRoot, c.env.url.pathname.slice("/chat/progress/".length))));
  // body 里可带 `llm`(界面上选的模型 + 用户自己的 key)。
  // 🔴 key 只在这一次请求的内存里流转 —— 不写配置、不进日志、不入账本。
  on(app, "POST", "/chat", abortable(), jsonBody(), async (c) => {
    const b = c.var.body;
    let progress: Awaited<ReturnType<typeof beginChatProgress>> | undefined;
    if (b.progress_id !== undefined) {
      try { progress = await beginChatProgress(ctx.dataRoot, b.progress_id); }
      catch { throw new ServiceError("bad_progress_id", "任务状态编号无效或已占用"); }
    }
    try {
      const result = await chatSend(ctx, b as never, c.var.signal, progress);
      await progress?.("complete");
      return reply(c, 200, result);
    } catch (error) { await progress?.("failed"); throw error; }
  });
  // 外部 RSS 标题翻译：与自由对话分开，后端固定 developer 指令、schema 与一次性线程。
  on(app, "POST", "/translate-headlines", abortable(), jsonBody(), async (c) => reply(c, 200, await translateHeadlines(ctx, c.var.body as never, c.var.signal)));
  // 连接探针：后端固定令牌、不召回资料、不复用线程 —— 设置页「测试并保存」专用，不是第二个聊天入口（#40）。
  on(app, "POST", "/llm-probe", abortable(), jsonBody(), async (c) => {
    const b = c.var.body;
    const id = b.workbuddy_handoff;
    if (id !== undefined && (typeof id !== "string" || workBuddyHandoffs.status(id) !== "waiting" ||
        (b.llm as { provider?: unknown } | undefined)?.provider !== "cli-codebuddy" || isRemoteRequest(c.env.incoming))) {
      throw new ServiceError("invalid_handoff", "本次 WorkBuddy 接入已失效，请重新连接");
    }
    const probe = await llmProbe(ctx, b as never, c.var.signal);
    if (probe.ok && typeof id === "string") workBuddyHandoffs.finish(id, "verified");
    return reply(c, 200, probe);
  });
  // 资料导入:上传截图 / 文本 → agent 转写成台账**草稿**(不直接落库,见 ingest.ts)。
  // base64 会把体积放大约 1/3,再留些余量给 JSON 外壳
  on(app, "POST", "/import", abortable(), jsonBody({ limit: Math.ceil(IMPORT_MAX_TOTAL_BYTES * 1.4) }), async (c) =>
    reply(c, 200, await ingestFiles(ctx, c.var.body as never, c.var.signal)));
}
