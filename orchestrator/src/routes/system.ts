/** 本机设置、后台任务、产品信息与新版提示 */
import { recordPage } from "../guided_records.ts";
import type { Hono } from "hono";
import { preference, savePreference, preferenceBackup, restorePreferences, PREFERENCE_BACKUP_MAX_BYTES } from "../local_preferences.ts";
import { sourceHealth } from "../source_health.ts";
import { productVersion } from "../version.ts";
import { debateBackground, productInfo } from "../service.ts";
import { updateAction, updateStatus } from "../update_check.ts";
import { BackgroundJobStartRequest } from "../contract/jobs.ts";
import { UpdateApplyAction } from "../contract/update.ts";
import { bodyOf, jsonBody, on, queryOf, reply, type ApiEnv } from "../http/router.ts";
import { isRemoteRequest } from "../request_origin.ts";
import type { RouteDeps } from "./deps.ts";

/** 「上一次的结论」形状对才带上,不对就当没给(不拒绝请求) */
export function previousOf(v: unknown): { text: string; at: string } | undefined {
  return v && typeof v === "object" && "text" in v && "at" in v && typeof v.text === "string" && typeof v.at === "string"
    ? { text: v.text.slice(0, 6000), at: v.at.slice(0, 32) } : undefined;
}

export function preferenceRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  on(app, "GET", "/preference-backup", async (c) => reply(c, 200, await preferenceBackup(ctx.dataRoot)));
  on(app, "POST", "/preference-backup", jsonBody({ limit: PREFERENCE_BACKUP_MAX_BYTES }), async (c) => reply(c, 200, await restorePreferences(ctx.dataRoot, c.var.body)));
  on(app, "GET", "/source-health", (c) => reply(c, 200, sourceHealth(ctx.dataRoot)));
  on(app, "GET", "/preferences/:key", async (c) => reply(c, 200, await preference(ctx.dataRoot, c.var.parts[1]!)));
  on(app, "POST", "/preferences/:key", jsonBody(), async (c) => {
    const b = c.var.body;
    try { return reply(c, 200, await savePreference(ctx.dataRoot, c.var.parts[1]!, b.value, Number(b.revision))); }
    catch { return reply(c, 409, { error: "设置保存失败或版本已变化，请重新载入。" }); }
  });
}

export function jobRoutes(app: Hono<ApiEnv>, { ctx, jobs }: RouteDeps): void {
  on(app, "GET", "/background-jobs", async (c) => reply(c, 200, await jobs.list()));
  on(app, "GET", "/background-jobs/:id/records", async (c) => {
    const id = c.var.parts[1]!;
    const job = await jobs.get(id);
    const page = job?.key.startsWith("guided:") ? await recordPage(ctx.dataRoot, id, queryOf(c)) : null;
    return reply(c, page ? 200 : 404, page ?? { error: "任务未保留明细" });
  });
  on(app, "GET", "/background-jobs/:id", async (c) => {
    const job = await jobs.get(c.var.parts[1]!, Math.max(0, Number(queryOf(c).after) || 0));
    return reply(c, job ? 200 : 404, job ?? { error: "任务不存在" });
  });
  on(app, "POST", "/background-jobs/:id/cancel/*", async (c) => reply(c, 200, { requested: await jobs.cancel(c.var.parts[1]!) }));
  on(app, "POST", "/background-jobs",
    jsonBody({ schema: BackgroundJobStartRequest, invalid: (c) => reply(c, 400, { error: "任务参数无效" }) }),
    async (c) => {
      const b = bodyOf(c, BackgroundJobStartRequest);
      const symbol = String(b.symbol);
      const previous = previousOf(b.previous);
      const id = await jobs.start(`debate:${symbol}`, symbol, (signal, emit) => debateBackground(ctx, { symbol, depth: String(b.depth ?? "2"), previous, llm: b.llm, executionMode: b.executionMode }, signal, emit, id));
      return reply(c, 202, { id });
    });
}

export function productRoutes(app: Hono<ApiEnv>, { ctx, updates }: RouteDeps): void {
  on(app, "GET", "/health", (c) => reply(c, 200, { ok: true, version: productVersion() }));
  // 设置页要看的有效配置。**只读** —— 不提供任何写入密钥的入口(见 service.productInfo)
  on(app, "GET", "/product", (c) => reply(c, 200, productInfo(ctx)));
  // 新版提示:GET 到点了才去 GitHub 查(每天一次,没查成隔一小时再试,5 秒超时);POST {action: disable|enable|skip|check, version?}
  on(app, "GET", "/update", async (c) => reply(c, 200, await updateStatus({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot })));
  on(app, "POST", "/update", jsonBody(), async (c) => {
    const b = c.var.body;
    // 换代码只许在这台电脑上点;远程访问(手机、云端链接)不行
    const apply = UpdateApplyAction.safeParse(b.action);
    if (apply.success) {
      if (isRemoteRequest(c.env.incoming)) return reply(c, 403, { error: "remote_forbidden" });
      return reply(c, 200, apply.data === "apply" ? updates.start() : updates.status() ?? { state: "idle" });
    }
    return reply(c, 200, await updateAction({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot }, b));
  });
}

