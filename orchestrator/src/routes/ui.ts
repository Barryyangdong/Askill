/** 本服务自带的只读页面:GET /ui(运行列表)、GET /ui/runs/:id(报告 + 查看器链接)。cookie 登录可访问 */
import type { Hono } from "hono";
import { PRODUCT_NAME } from "../brand.ts";
import { getReport, listRuns, researchStatus, type ServiceContext } from "../service.ts";
import { HTML_TYPE, UI_CSP } from "../http/respond.ts";
import { on, reply, type ApiEnv } from "../http/router.ts";
import type { RouteDeps } from "./deps.ts";

const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const UI_CSS = "body{font-family:-apple-system,'PingFang SC',sans-serif;margin:0;background:#f6f7f9;color:#1f2328}header{background:#1f2d3d;color:#fff;padding:14px 20px}main{padding:16px 20px}table{border-collapse:collapse;background:#fff;font-size:14px}th,td{border:1px solid #e2e8f0;padding:6px 10px;text-align:left}th{background:#eef2f7}a{color:#1d4ed8}pre{background:#fff;border:1px solid #e2e8f0;padding:12px;white-space:pre-wrap;font-size:13px}.tag{padding:1px 6px;border-radius:4px;background:#e2e8f0}.complete{background:#d1fae5}.failed{background:#fee2e2}.incomplete,.stale{background:#fef3c7}";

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

export function uiRoutes(app: Hono<ApiEnv>, { ctx }: RouteDeps): void {
  on(app, "GET", "/ui", (c) => reply(c, 200, uiIndex(ctx), HTML_TYPE, UI_CSP));
  on(app, "GET", { path: "/ui/runs/:id", raw: /^\/ui\/runs\/[^/]+$/ }, (c) => {
    const t = uiRun(ctx, decodeURIComponent(c.env.url.pathname.split("/")[3]!));
    return t === null ? reply(c, 404, { error: "no such run" }) : reply(c, 200, t, HTML_TYPE, UI_CSP);
  });
}
