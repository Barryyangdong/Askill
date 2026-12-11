/** 用户资料库与研究运行:/reports、/research、/runs、/alerts、/knowledge、/series */
import type { Hono } from "hono";
import { REPORT_MAX_BYTES } from "../report_library.ts";
import { VIEWER_CSP } from "../viewer.ts";
import { cancelResearch } from "../service.ts";
import {
  ServiceError, compareRuns, deleteRun, evidenceAlerts, getEvidence, getReport, knowledgeRecall, listRuns, readRunFile,
  reportDelete, reportDownload, reportPreview, reportUpload, reportsList, researchStatus, startResearch, thermoSeries,
} from "../service.ts";
import { ResearchCancelRequest } from "../contract/jobs.ts";
import type { ResearchStartRequest } from "../contract/research.ts";
import { HTML_TYPE, sendAttachment } from "../http/respond.ts";
import { bodyOf, handled, jsonBody, on, queryOf, reply, type ApiEnv } from "../http/router.ts";
import type { RouteDeps } from "./deps.ts";

function reportMime(ext: string): string {
  if (ext === "PDF") return "application/pdf";
  if (ext === "DOCX") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (ext === "CSV") return "text/csv; charset=utf-8";
  return "text/plain; charset=utf-8";
}

export function libraryRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  // 用户资料:上传后先提取正文并建立本地索引，成功才出现在列表。
  on(app, "GET", "/reports", async (c) => reply(c, 200, await reportsList(ctx)));
  on(app, "POST", "/reports", jsonBody({ limit: Math.ceil(REPORT_MAX_BYTES * 1.4) + 16 * 1024 }), async (c) => reply(c, 200, await reportUpload(ctx, c.var.body)));
  on(app, "POST", "/reports/:id/delete", jsonBody(), async (c) => reply(c, 200, await reportDelete(ctx, { id: c.var.parts[1] })));
  on(app, "GET", "/reports/:id/download", async (c) => {
    const found = await reportDownload(ctx, c.var.parts[1]!);
    if (!found) return reply(c, 404, { error: "no_such_report" });
    sendAttachment(c.env.outgoing, found.data, found.report.name, reportMime(found.report.ext));
    return handled();
  });
  on(app, "GET", "/reports/:id/preview", async (c) => {
    const found = await reportPreview(ctx, c.var.parts[1]!);
    return found ? reply(c, 200, found) : reply(c, 404, { error: "no_such_report" });
  });
}

export function runRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  on(app, "POST", "/research", jsonBody(), async (c) => reply(c, 202, await startResearch(ctx, c.var.body as ResearchStartRequest)));
  on(app, "POST", "/research/cancel",
    jsonBody({ schema: ResearchCancelRequest, invalid: () => { throw new ServiceError("bad_request", "取消只接受研究编号"); } }),
    (c) => reply(c, 200, cancelResearch(ctx, bodyOf(c, ResearchCancelRequest).run_id)));
  // 删除一次研究运行(归档清理,用户反馈 2026-09-06);service 层做终态确认——清单缺失/损坏/未结束、
  // control 明确在跑或读不出来都拒(manifest_missing/manifest_corrupt/run_in_progress/control_unreadable),
  // 删除动作本身失败则是 delete_failed。
  on(app, "DELETE", "/runs/:id", (c) => {
    const r = deleteRun(ctx, c.var.parts[1]!);
    // 404 体带上 error 码:调用方要能把"这条本来就不在了"和"代理/路由返回的 404"分开,
    // 只看状态码分不开(前端会把后者也当成删成功,见 backend.deleteRun)
    return r.deleted ? reply(c, 200, r) : reply(c, 404, { ...r, error: "not_found" });
  });
  on(app, "GET", "/runs", (c) => {
    const q = queryOf(c);
    return reply(c, 200, listRuns(ctx, q.limit ? Number(q.limit) : undefined, q.before));
  });
  // 「昨天以来变了什么」:对齐同一对象最近两次研究。**不足两次会报 need_two_runs**,
  // 调用方据此区分"没变化"与"还没有可比较的第二次"——这两件事完全不同(见 service.evidenceAlerts)。
  on(app, "GET", "/alerts", (c) => {
    const q = queryOf(c);
    return reply(c, 200, evidenceAlerts(ctx, { symbol: String(q.symbol ?? ""), market: q.market, base: q.base, next: q.next }));
  });
  on(app, "GET", "/runs/:id/:sub/*", (c, next) => {
    const [, id, sub] = c.var.parts as [string, string, string];
    const q = queryOf(c);
    if (sub === "status") return reply(c, 200, researchStatus(ctx, id));
    if (sub === "report") return reply(c, 200, getReport(ctx, id));
    if (sub === "compare") return reply(c, 200, compareRuns(ctx, id));
    if (sub === "evidence") return reply(c, 200, getEvidence(ctx, id, { field: q.field, source: q.source, q: q.q, limit: q.limit ? Number(q.limit) : undefined }));
    if (sub === "manifest") { const t = readRunFile(ctx, id, "manifest.json"); return t === null ? reply(c, 404, { error: "no such run" }) : reply(c, 200, t); }
    if (sub === "viewer") { const t = readRunFile(ctx, id, "viewer.html"); return t === null ? reply(c, 404, { error: "no viewer" }) : reply(c, 200, t, HTML_TYPE, VIEWER_CSP); }
    return next();
  });
  on(app, "GET", "/knowledge/:market/:symbol/*", async (c) => reply(c, 200, await knowledgeRecall(ctx, c.var.parts[2]!, c.var.parts[1]!)));
  // 端点观测序列(只读)。⚠️ 端点 id 会被拼进文件路径 —— service 层用**注册表白名单**校验,
  //    不做路径清洗(清洗规则总有想不到的编码形式,白名单没有想不到的情形)
  on(app, "GET", "/series/:id", (c) => reply(c, 200, thermoSeries(ctx, decodeURIComponent(c.var.parts[1]!))));
}
