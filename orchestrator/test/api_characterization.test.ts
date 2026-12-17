/**
 * HTTP 接口的「特征快照」:对真实起来的 API 服务逐组打请求,把状态码、响应头(名字、大小写、顺序)
 * 和脱敏后的响应体与 test/fixtures/api_characterization.json 对比。
 *
 * 用途:换路由框架(手写 if 链 → Hono)这类**行为保持**的重构,快照必须一字不差。
 * 有意改接口行为时才更新快照:`API_CHAR_UPDATE=1 node --test test/api_characterization.test.ts`,
 * 并在提交说明里写清楚是哪条接口、为什么变。
 *
 * 只打不会联网、不会拉起 Python / 本机 Agent 的请求(参数校验失败、本机专用拒绝、读空数据目录等)。
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { createApiServer } from "../src/api.ts";
import { writeJson } from "../src/fsutil.ts";
import { productVersion } from "../src/version.ts";
import { API_COOKIE } from "../src/brand.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const FIXTURE = path.join(HERE, "fixtures", "api_characterization.json");
const TOKEN = "characterization-token-0123456789";

interface Case {
  name: string;
  method: string;
  /** 函数形式:路径里要用前面用例拿到的编号(如刚上传的资料 id) */
  path: string | (() => string);
  headers?: Record<string, string>;
  /** 对象会 JSON 序列化;字符串原样发 */
  body?: unknown;
  /** 不带 Authorization */
  anonymous?: boolean;
  /** 不带默认的 content-type: application/json */
  noJsonType?: boolean;
  /** 只记状态码和头(响应体依赖本机环境) */
  statusOnly?: boolean;
  /** 不对比响应体,只对比体的长度是否为 0 */
  ignoreBody?: boolean;
  /** 从响应体里记下后续用例要用的值 */
  capture?: (body: unknown) => void;
}

const state: { reportId?: string } = {};

/** 最小人物包:两道练习、一条方法(支持例 / 反例各一) */
const MINI_PACK = {
  id: "chartest", name: "特征测试包", summary: "测试用", version: "1",
  quotes: [{ date: "2024-01-02", text: "本人原话", source: "测试", url: "https://example.com/a" }],
  cases: ["2024-01-02", "2024-01-03"].map((date, i) => ({
    id: `c${i + 1}`, date, nextDate: `2024-01-0${i + 3}`, prompt: "当天收盘,明天开不开新仓?",
    market: { pct: 1, d5: 2, d20: 3 }, holdingCount: null, positionPct: null,
    reveal: { action: i ? "no_open" : "open", summary: "次日做法", sources: ["测试"] },
  })),
  methods: [{ id: "m1", title: "方法", principle: "原则", trigger: "触发", limits: "限制", quoteDate: "2024-01-02",
    support: { caseId: "c1", note: "支持" }, counter: { caseId: "c2", note: "反例" } }],
};

const json = { "content-type": "application/json" };
const remote = { "x-askill-remote": "1" };

const CASES: Case[] = [
  // ---- 跨站防护与鉴权 ----
  { name: "origin 非本机", method: "GET", path: "/health", headers: { origin: "https://evil.example" } },
  { name: "origin 本机放行", method: "GET", path: "/health", headers: { origin: "http://localhost:5940" } },
  { name: "sec-fetch-site 跨站", method: "GET", path: "/health", headers: { "sec-fetch-site": "cross-site" } },
  { name: "sec-fetch-site same-site 也拒", method: "GET", path: "/health", headers: { "sec-fetch-site": "same-site" } },
  { name: "POST 非 JSON", method: "POST", path: "/research", body: "a=1", noJsonType: true, headers: { "content-type": "text/plain" } },
  { name: "POST 无 content-type", method: "POST", path: "/research", body: "{}", noJsonType: true },
  { name: "无鉴权", method: "GET", path: "/health", anonymous: true },
  { name: "错 token", method: "GET", path: "/health", anonymous: true, headers: { authorization: "Bearer nope" } },
  { name: "跨站先于鉴权", method: "GET", path: "/health", anonymous: true, headers: { origin: "https://evil.example" } },
  { name: "login 错 token", method: "GET", path: "/login?token=bad", anonymous: true },
  { name: "login 成功", method: "GET", path: `/login?token=${TOKEN}`, anonymous: true },
  { name: "POST login 不是登录", method: "POST", path: "/login", body: {} },
  { name: "cookie 访问白名单 /ui", method: "GET", path: "/ui", anonymous: true, headers: { cookie: `${API_COOKIE}=${TOKEN}` } },
  { name: "cookie 访问 /runs", method: "GET", path: "/runs", anonymous: true, headers: { cookie: `${API_COOKIE}=${TOKEN}` } },
  { name: "cookie 访问 /runs/r1/status", method: "GET", path: "/runs/r1/status", anonymous: true, headers: { cookie: `${API_COOKIE}=${TOKEN}` } },
  { name: "cookie 访问非白名单 /health", method: "GET", path: "/health", anonymous: true, headers: { cookie: `${API_COOKIE}=${TOKEN}` } },
  { name: "cookie 访问 /runs/r1/evidence 不在白名单", method: "GET", path: "/runs/r1/evidence", anonymous: true, headers: { cookie: `${API_COOKIE}=${TOKEN}` } },
  { name: "cookie 不能 POST", method: "POST", path: "/research", anonymous: true, headers: { cookie: `${API_COOKIE}=${TOKEN}` }, body: {} },
  // ---- 只读页面 ----
  { name: "ui 列表", method: "GET", path: "/ui" },
  { name: "ui 运行", method: "GET", path: "/ui/runs/r1" },
  { name: "ui 运行不存在", method: "GET", path: "/ui/runs/nope" },
  { name: "ui 坏编码", method: "GET", path: "/ui/runs/%E0%A4%A" },
  { name: "未知路由", method: "GET", path: "/nope" },
  { name: "未知方法", method: "PUT", path: "/health" },
  { name: "尾斜杠精确路由", method: "GET", path: "/health/" },
  { name: "HEAD 不当 GET", method: "HEAD", path: "/health" },
  { name: "OPTIONS", method: "OPTIONS", path: "/health" },
  { name: "TRACE", method: "TRACE", path: "/health" },
  { name: "请求行是绝对地址", method: "GET", path: "http://evil.example:8080/health?x=1" },
  { name: "Host 头不规范", method: "GET", path: "/health", headers: { host: "Bad_Host!" } },
  { name: "路径带反斜杠", method: "GET", path: "/runs\\r1/status" },
  { name: "chat progress 双斜杠", method: "GET", path: "//chat/progress/x" },
  { name: "runs 删除双斜杠", method: "DELETE", path: "//runs//nope/" },
  { name: "ledger 写尾斜杠", method: "POST", path: "/ledger/note/", body: { record: null } },
  { name: "双斜杠精确路由", method: "GET", path: "//health" },
  // ---- 偏好与后台任务 ----
  { name: "preference-backup GET", method: "GET", path: "/preference-backup" },
  { name: "preference-backup POST 坏", method: "POST", path: "/preference-backup", body: { nope: 1 } },
  { name: "source-health", method: "GET", path: "/source-health" },
  { name: "preferences GET", method: "GET", path: "/preferences/ui" },
  { name: "preferences POST 冲突", method: "POST", path: "/preferences/ui", body: { value: { a: 1 }, revision: 99 } },
  { name: "preferences POST 新建", method: "POST", path: "/preferences/charsave", body: { value: { a: 1 }, revision: 0 } },
  { name: "preferences 尾斜杠", method: "GET", path: "/preferences/ui/" },
  { name: "preferences 三段", method: "GET", path: "/preferences/ui/x" },
  { name: "background-jobs 列表", method: "GET", path: "/background-jobs" },
  { name: "background-jobs 不存在", method: "GET", path: "/background-jobs/nope?after=3" },
  { name: "background-jobs 取消", method: "POST", path: "/background-jobs/nope/cancel", body: {} },
  { name: "background-jobs 取消带尾段", method: "POST", path: "/background-jobs/nope/cancel/x", body: {} },
  { name: "background-jobs 参数无效", method: "POST", path: "/background-jobs", body: { kind: "debate", symbol: "../x" } },
  { name: "background-jobs 代码太长", method: "POST", path: "/background-jobs", body: { kind: "debate", symbol: "1".repeat(21) } },
  { name: "background-jobs 种类无效", method: "POST", path: "/background-jobs", body: { kind: "x" } },
  // ---- 产品与更新 ----
  { name: "health", method: "GET", path: "/health" },
  { name: "product", method: "GET", path: "/product" },
  { name: "update GET", method: "GET", path: "/update" },
  { name: "update apply 远程", method: "POST", path: "/update", body: { action: "apply" }, headers: remote },
  { name: "update apply_status 远程", method: "POST", path: "/update", body: { action: "apply_status" }, headers: remote },
  { name: "update apply_status 本机", method: "POST", path: "/update", body: { action: "apply_status" } },
  { name: "update 远程关提示", method: "POST", path: "/update", body: { action: "enable" }, headers: remote },
  { name: "update 未知动作", method: "POST", path: "/update", body: { action: "nope" } },
  { name: "update disable", method: "POST", path: "/update", body: { action: "disable" } },
  { name: "update skip 坏版本", method: "POST", path: "/update", body: { action: "skip", version: "../x" } },
  // ---- 本机 Agent ----
  { name: "local-agents GET", method: "GET", path: "/local-agents?provider=nope", statusOnly: true },
  { name: "handoff 远程", method: "POST", path: "/local-agents/codebuddy/handoff", body: { action: "begin" }, headers: remote },
  { name: "handoff 缺编号", method: "POST", path: "/local-agents/codebuddy/handoff", body: { action: "claim" } },
  { name: "handoff 未知", method: "POST", path: "/local-agents/codebuddy/handoff", body: { action: "x", id: "a" } },
  { name: "handoff claim 外部编号", method: "POST", path: "/local-agents/codebuddy/handoff", body: { action: "claim", id: "external" } },
  { name: "handoff fail", method: "POST", path: "/local-agents/codebuddy/handoff", body: { action: "fail", id: "external" } },
  { name: "handoff 只有编号", method: "POST", path: "/local-agents/codebuddy/handoff", body: { id: "x" } },
  { name: "handoff 非对象体", method: "POST", path: "/local-agents/codebuddy/handoff", body: "[1,2]" },
  { name: "connect 远程", method: "POST", path: "/local-agents/codebuddy/connect", body: { action: "start" }, headers: remote },
  { name: "connect 未知动作", method: "POST", path: "/local-agents/codebuddy/connect", body: { action: "nope" } },
  { name: "connect status 过期", method: "POST", path: "/local-agents/codebuddy/connect", body: { action: "status", id: "x" } },
  { name: "connect cancel 过期", method: "POST", path: "/local-agents/codebuddy/connect", body: { action: "cancel", id: "x" } },
  { name: "match 远程", method: "POST", path: "/local-agents/codebuddy/match", body: { path: "/x" }, headers: remote },
  { name: "match 相对路径", method: "POST", path: "/local-agents/codebuddy/match", body: { path: "x" } },
  { name: "path require_ready 非布尔", method: "POST", path: "/local-agents/codebuddy/path", body: { require_ready: "yes" } },
  { name: "path 远程且 require_ready 非布尔", method: "POST", path: "/local-agents/codebuddy/path", body: { require_ready: 1 }, headers: remote },
  { name: "path 远程", method: "POST", path: "/local-agents/codebuddy/path", body: { path: "/nope" }, headers: remote },
  { name: "settings 未知", method: "GET", path: "/settings/nope" },
  { name: "settings sec-contact", method: "GET", path: "/settings/sec-contact" },
  { name: "settings sec-contact 远程写", method: "POST", path: "/settings/sec-contact", body: { contact: null }, headers: remote },
  // ---- 取数、页面、工具 ----
  { name: "endpoints", method: "GET", path: "/endpoints?q=zzzz-none" },
  { name: "page 未知", method: "GET", path: "/page/nope" },
  { name: "page POST 未知", method: "POST", path: "/page/nope", body: { refresh: true } },
  { name: "tools", method: "GET", path: "/tools" },
  { name: "tool 未知", method: "POST", path: "/tool/nope", body: {} },
  { name: "guided-progress", method: "GET", path: "/guided-progress/a/b" },
  { name: "guided-tool 未知", method: "POST", path: "/guided-tool/nope", body: { message: "x" } },
  { name: "guided-job 空消息", method: "POST", path: "/guided-job/backtest", body: { message: "  " } },
  { name: "guided-job 消息不是字符串", method: "POST", path: "/guided-job/backtest", body: { message: 1 } },
  { name: "guided-job 不支持", method: "POST", path: "/guided-job/nope", body: { message: "x" } },
  { name: "debate stream 坏代码", method: "POST", path: "/debate/stream", body: { symbol: "" } },
  { name: "debate 坏代码", method: "POST", path: "/debate", body: { symbol: "" } },
  { name: "debate advance 不存在", method: "POST", path: "/debate/nope/advance", body: {} },
  { name: "fetch 未知端点", method: "POST", path: "/fetch", body: { endpoint: "nope" } },
  { name: "tasks 无效", method: "POST", path: "/tasks", body: {} },
  { name: "tasks resume 无效", method: "POST", path: "/tasks/resume", body: {} },
  { name: "chat confirm 无效", method: "POST", path: "/chat/confirm-research", body: {} },
  { name: "chat progress", method: "GET", path: "/chat/progress/nope" },
  { name: "chat progress 空", method: "GET", path: "/chat/progress/" },
  { name: "chat 坏进度编号", method: "POST", path: "/chat", body: { progress_id: 3 } },
  { name: "translate 无效", method: "POST", path: "/translate-headlines", body: {} },
  { name: "llm-probe 失效接入", method: "POST", path: "/llm-probe", body: { workbuddy_handoff: "x", llm: { provider: "cli-codebuddy" } } },
  { name: "import 无效", method: "POST", path: "/import", body: {} },
  // ---- 资料库 ----
  { name: "reports 列表", method: "GET", path: "/reports" },
  { name: "reports 上传无效", method: "POST", path: "/reports", body: {} },
  { name: "reports 上传", method: "POST", path: "/reports", body: { name: "笔记.txt", content: Buffer.from("示例资料正文 300308 一些文字").toString("base64") },
    capture: (b) => { state.reportId = (b as { id: string }).id; } },
  { name: "reports 下载", method: "GET", path: () => `/reports/${state.reportId}/download` },
  { name: "reports 预览", method: "GET", path: () => `/reports/${state.reportId}/preview` },
  { name: "reports 删除", method: "POST", path: () => `/reports/${state.reportId}/delete`, body: {} },
  { name: "reports 删除不存在", method: "POST", path: "/reports/nope/delete", body: {} },
  { name: "reports 下载不存在", method: "GET", path: "/reports/nope/download" },
  { name: "reports 预览不存在", method: "GET", path: "/reports/nope/preview" },
  // ---- 研究运行 ----
  { name: "research 无效", method: "POST", path: "/research", body: {} },
  { name: "research cancel 多余字段", method: "POST", path: "/research/cancel", body: { run_id: "x", y: 1 } },
  { name: "research cancel 不存在", method: "POST", path: "/research/cancel", body: { run_id: "nope" } },
  { name: "runs 删除不存在", method: "DELETE", path: "/runs/nope" },
  { name: "runs 列表", method: "GET", path: "/runs?limit=5" },
  { name: "alerts 无代码", method: "GET", path: "/alerts" },
  { name: "runs status", method: "GET", path: "/runs/r1/status" },
  { name: "runs report", method: "GET", path: "/runs/r1/report" },
  { name: "runs compare", method: "GET", path: "/runs/r1/compare" },
  { name: "runs evidence", method: "GET", path: "/runs/r1/evidence?field=price" },
  { name: "runs manifest", method: "GET", path: "/runs/r1/manifest" },
  { name: "runs manifest 不存在", method: "GET", path: "/runs/nope/manifest" },
  { name: "runs viewer", method: "GET", path: "/runs/r1/viewer" },
  { name: "runs viewer 不存在", method: "GET", path: "/runs/nope/viewer" },
  { name: "runs 未知子路径", method: "GET", path: "/runs/r1/nope" },
  { name: "runs 多余尾段", method: "GET", path: "/runs/r1/status/extra" },
  { name: "knowledge", method: "GET", path: "/knowledge/cn/000001" },
  { name: "series 不在白名单", method: "GET", path: "/series/nope" },
  { name: "series 坏编码", method: "GET", path: "/series/%E0%A4%A" },
  // ---- 提醒与视图 ----
  { name: "notify", method: "GET", path: "/notify" },
  { name: "notify 未知动作", method: "POST", path: "/notify/nope", body: {} },
  { name: "notify 四段", method: "POST", path: "/notify/a/b/c", body: {} },
  { name: "view 未知", method: "GET", path: "/view/nope" },
  { name: "view POST 未知", method: "POST", path: "/view/nope", body: {} },
  { name: "view player_sync 远程", method: "GET", path: "/view/player_sync", headers: remote },
  { name: "view player_sync 远程任意方法", method: "PUT", path: "/view/player_sync/x", headers: remote },
  // ---- 台账与登记簿 ----
  { name: "ledger 全部", method: "GET", path: "/ledger" },
  { name: "ledger 种类", method: "GET", path: "/ledger/note" },
  { name: "ledger 未知种类", method: "GET", path: "/ledger/nope" },
  { name: "ledger 写 record null", method: "POST", path: "/ledger/note", body: { record: null } },
  { name: "ledger 写未知种类", method: "POST", path: "/ledger/nope", body: { a: 1 } },
  { name: "ledger 删除缺编号", method: "POST", path: "/ledger/note/delete", body: {} },
  { name: "audit", method: "GET", path: "/audit" },
  { name: "audit register 空", method: "POST", path: "/audit/register", body: {} },
  { name: "audit check-head 空", method: "POST", path: "/audit/check-head", body: {} },
  // ---- 请求体 ----
  { name: "坏 JSON", method: "POST", path: "/research", body: "{bad" },
  { name: "请求体过大", method: "POST", path: "/research", body: JSON.stringify({ pad: "中".repeat(100_000) }) },
  { name: "空请求体", method: "POST", path: "/research/cancel", body: "" },
  // ---- 垂类自带接口(插件路由)----
  { name: "mentors 列表", method: "GET", path: "/mentors" },
  { name: "mentors 新建", method: "POST", path: "/mentors", body: { name: "特征测试人物" } },
  { name: "mentors 看板", method: "GET", path: "/mentors/board/2026-01-05", statusOnly: true },
  { name: "mentors pack-schema", method: "GET", path: "/mentors/pack-schema", ignoreBody: true },
  { name: "mentors 导入无效", method: "POST", path: "/mentors/import-pack", body: { id: 1 } },
  { name: "mentors 导入放宽上限", method: "POST", path: "/mentors/import-pack", body: { id: 1, pad: "x".repeat(300_000) } },
  { name: "mentors 其他接口仍是默认上限", method: "POST", path: "/mentors", body: { name: "x".repeat(300_000) } },
  { name: "mentors 不存在", method: "GET", path: "/mentors/nope" },
  { name: "mentors 未知方法", method: "PUT", path: "/mentors" },
  // ---- 人物接口逐条(用一份最小人物包;今日盘面 / 研判 / 问答要取数或调 AI,由 mentor_* 单测覆盖)----
  { name: "mentors 导入最小包", method: "POST", path: "/mentors/import-pack", body: MINI_PACK },
  { name: "mentors 重复导入同一包", method: "POST", path: "/mentors/import-pack", body: MINI_PACK },
  { name: "mentors 导入保留编号", method: "POST", path: "/mentors/import-pack", body: { ...MINI_PACK, id: "board" } },
  { name: "mentors 导入多余字段", method: "POST", path: "/mentors/import-pack", body: { ...MINI_PACK, extra: 1 } },
  { name: "mentors 导入非 POST", method: "GET", path: "/mentors/import-pack" },
  { name: "mentors 看板无日期", method: "GET", path: "/mentors/board", statusOnly: true },
  { name: "mentors POST 看板", method: "POST", path: "/mentors/board", body: {} },
  { name: "mentors 看板三段", method: "GET", path: "/mentors/board/a/b" },
  { name: "mentors 编号无效", method: "GET", path: "/mentors/Bad_ID" },
  { name: "mentors 路径过长", method: "GET", path: "/mentors/chartest/a/b" },
  { name: "mentors 档案", method: "GET", path: "/mentors/chartest" },
  { name: "mentors 档案 POST 无案例", method: "POST", path: "/mentors/chartest", body: {} },
  { name: "mentors 手记", method: "GET", path: "/mentors/chartest/journal" },
  { name: "mentors 手记写无效", method: "POST", path: "/mentors/chartest/journal", body: {} },
  { name: "mentors 手记其他方法", method: "DELETE", path: "/mentors/chartest/journal" },
  { name: "mentors 人格", method: "GET", path: "/mentors/chartest/persona" },
  { name: "mentors 台账", method: "GET", path: "/mentors/chartest/ledger" },
  { name: "mentors 实盘", method: "GET", path: "/mentors/chartest/deeds" },
  { name: "mentors 实盘月份", method: "GET", path: "/mentors/chartest/deeds/2024-01" },
  { name: "mentors 实盘图片", method: "GET", path: "/mentors/chartest/deeds/image/x.png" },
  { name: "mentors 实盘四段非图片", method: "GET", path: "/mentors/chartest/deeds/a/b" },
  { name: "mentors 实盘五段", method: "GET", path: "/mentors/chartest/deeds/a/b/c" },
  { name: "mentors 实盘只读", method: "POST", path: "/mentors/chartest/deeds", body: {} },
  { name: "mentors 盘中观察复核无效", method: "POST", path: "/mentors/chartest/review-observations", body: {} },
  { name: "mentors 观察项无效", method: "POST", path: "/mentors/chartest/view-watch", body: {} },
  { name: "mentors 对话", method: "GET", path: "/mentors/chartest/dialogues" },
  { name: "mentors 原始记录", method: "GET", path: "/mentors/chartest/records" },
  { name: "mentors 资料", method: "GET", path: "/mentors/chartest/materials" },
  { name: "mentors 资料导入无效", method: "POST", path: "/mentors/chartest/materials", body: {} },
  { name: "mentors 资料其他方法", method: "DELETE", path: "/mentors/chartest/materials" },
  { name: "mentors GET 未知动作", method: "GET", path: "/mentors/chartest/nope" },
  { name: "mentors 计划缺日期", method: "POST", path: "/mentors/chartest/plan", body: {} },
  { name: "mentors 复核缺日期", method: "POST", path: "/mentors/chartest/review", body: {} },
  { name: "mentors 案例不存在", method: "POST", path: "/mentors/chartest/example", body: { caseId: "zz" } },
  { name: "mentors 方法不存在", method: "POST", path: "/mentors/chartest/example", body: { caseId: "c1", methodId: "zz" } },
  { name: "mentors 方法案例", method: "POST", path: "/mentors/chartest/example", body: { caseId: "c1", methodId: "m1" } },
  { name: "mentors 未作答先修改", method: "POST", path: "/mentors/chartest/revise", body: { caseId: "c1", revision: "x" } },
  { name: "mentors 作答缺选择", method: "POST", path: "/mentors/chartest/attempt", body: { caseId: "c1" } },
  { name: "mentors 作答", method: "POST", path: "/mentors/chartest/attempt", body: { caseId: "c1", choice: "open", reason: "广度好", condition: "如果明天放量" } },
  { name: "mentors 重复作答", method: "POST", path: "/mentors/chartest/attempt", body: { caseId: "c1", choice: "no_open", reason: "r", condition: "c" } },
  { name: "mentors 修改", method: "POST", path: "/mentors/chartest/revise", body: { caseId: "c1", revision: "补一句" } },
  { name: "mentors 教练无 AI", method: "POST", path: "/mentors/chartest/coach", body: { caseId: "c1" } },
  { name: "mentors 未知学习操作", method: "POST", path: "/mentors/chartest/nope", body: { caseId: "c1" } },
  { name: "mentors 未知学习操作且未作答", method: "POST", path: "/mentors/chartest/nope", body: { caseId: "c2" } },
  { name: "mentors 档案(作答后)", method: "GET", path: "/mentors/chartest" },
  // ---- 游资二代:看票、聊两句(没有人格档案的人物直接拒绝,不调模型)、公开视图 ----
  { name: "mentors 看过的票", method: "GET", path: "/mentors/chartest/stocks" },
  { name: "mentors 看票无档案", method: "POST", path: "/mentors/chartest/stocks", body: { symbol: "600000" } },
  { name: "mentors 某只票的各版", method: "GET", path: "/mentors/chartest/stocks/600000" },
  { name: "mentors 某只票代码无效", method: "GET", path: "/mentors/chartest/stocks/abc" },
  { name: "mentors 看票路径过长", method: "GET", path: "/mentors/chartest/stocks/600000/x" },
  { name: "mentors 聊天记录", method: "GET", path: "/mentors/chartest/talk" },
  { name: "mentors 聊天无档案", method: "POST", path: "/mentors/chartest/talk", body: { message: "今天怎么看" } },
  { name: "mentors 清空聊天", method: "DELETE", path: "/mentors/chartest/talk" },
  { name: "view 游资大厅", method: "GET", path: "/view/mentor_hall" },
  { name: "view 游资大厅多余参数", method: "GET", path: "/view/mentor_hall?x=1" },
  { name: "view 游资房间不存在", method: "GET", path: "/view/mentor_room?mentor=nope" },
  { name: "view 游资房间日期无效", method: "GET", path: "/view/mentor_room?mentor=nope&date=2026-1-1" },
  { name: "view 游资看票代码无效", method: "GET", path: "/view/mentor_stock?symbol=abc" },
  { name: "view 游资看票", method: "GET", path: "/view/mentor_stock?symbol=600000" },
];

interface Recorded {
  status: number;
  /** rawHeaders 的名字(保留大小写与顺序),Date 除外 */
  headerNames: string[];
  headers: Record<string, string>;
  body?: unknown;
  bodySha?: string;
  bodyBytes?: number;
}

function fakeRoot(): { repoRoot: string; dataRoot: string } {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-char-"));
  fs.mkdirSync(path.join(repoRoot, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repoRoot, "datasources", "registry.json"));
  const dataRoot = path.join(repoRoot, ".local");
  fs.mkdirSync(path.join(dataRoot, "runs", "r1", "stages"), { recursive: true });
  writeJson(path.join(dataRoot, "runs", "r1", "manifest.json"), { run_id: "r1", symbol: "300308", status: "complete", exit_code: 0, stages: [{ stage: "profile", status: "complete", attempts: 1 }], evidence_count: 1, calculation_count: 0, started_at: "2026-01-01T00:00:00+08:00", finished_at: "2026-01-01T00:10:00+08:00" });
  writeJson(path.join(dataRoot, "runs", "r1", "evidence.json"), [{ id: "ev-111111", field: "price", value: 9, source: "tencent" }]);
  fs.writeFileSync(path.join(dataRoot, "runs", "r1", "report.md"), "# 报告\n");
  fs.writeFileSync(path.join(dataRoot, "runs", "r1", "viewer.html"), "<html></html>");
  return { repoRoot, dataRoot };
}

function normalize(text: string, root: string): string {
  return text
    .split(root).join("<ROOT>")
    .split(fs.realpathSync(root)).join("<ROOT>")
    .split(productVersion()).join("<VERSION>")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g, "<TIME>")
    .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/g, "<MINUTE>")
    .replace(/\b[0-9a-f]{64}\b/g, "<SHA256>")
    .replace(/\b[0-9a-f]{32}\b/g, "<HEX32>")
    .replace(/"ts":\d{13}/g, '"ts":0')
    .replace(/person-[0-9a-f]{20}/g, "person-<ID>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<UUID>");
}

function request(port: number, c: Case): Promise<{ status: number; rawHeaders: string[]; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (!c.anonymous) headers.authorization = `Bearer ${TOKEN}`;
    const payload = c.body === undefined ? undefined : typeof c.body === "string" ? c.body : JSON.stringify(c.body);
    if (payload !== undefined && !c.noJsonType) Object.assign(headers, json);
    Object.assign(headers, c.headers ?? {});
    if (payload !== undefined) headers["content-length"] = String(Buffer.byteLength(payload));
    const req = http.request({ host: "127.0.0.1", port, method: c.method, path: typeof c.path === "function" ? c.path() : c.path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (b: Buffer) => chunks.push(b));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, rawHeaders: res.rawHeaders, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(payload);
  });
}

function record(c: Case, r: { status: number; rawHeaders: string[]; body: Buffer }, root: string): Recorded {
  const headerNames: string[] = [];
  const headers: Record<string, string> = {};
  for (let i = 0; i < r.rawHeaders.length; i += 2) {
    const name = r.rawHeaders[i]!;
    if (/^(date|keep-alive)$/i.test(name)) continue;
    headerNames.push(name);
    const lower = name.toLowerCase();
    let value = r.rawHeaders[i + 1]!;
    if (lower === "content-length" && (c.statusOnly || c.ignoreBody)) value = "<LEN>";
    // 长度跟着脱敏后的正文记:正文里的版本号、临时目录换成占位后长度也按换完的算,发新版本号变长(2.9.3 → 2.10.0)
    // 或换台机器临时目录不同都不会让快照对不上;头里的长度和正文对不上时原样记,真出错照样对不上快照
    else if (lower === "content-length" && Number(value) === r.body.length) value = String(Buffer.byteLength(normalize(r.body.toString("utf8"), root)));
    headers[lower] = normalize(value, root);
  }
  const out: Recorded = { status: r.status, headerNames, headers };
  if (c.statusOnly) return out;
  if (c.ignoreBody) { out.bodyBytes = r.body.length > 0 ? 1 : 0; return out; }
  const text = normalize(r.body.toString("utf8"), root);
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* 非 JSON 原样记 */ }
  if (text.length > 1500) { out.bodySha = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16); out.bodyBytes = Buffer.byteLength(text); }
  else out.body = parsed;
  return out;
}

async function withServer<T>(opts: { cookieLogin?: boolean }, fn: (port: number, root: string) => Promise<T>): Promise<T> {
  const { repoRoot, dataRoot } = fakeRoot();
  const server = createApiServer({ repoRoot, dataRoot, python: "python3-not-used", node: process.execPath }, { token: TOKEN, ...opts });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return await fn((server.address() as { port: number }).port, repoRoot);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
}

const COOKIE_OFF_CASES: Case[] = [
  { name: "cookie 关闭时 login", method: "GET", path: `/login?token=${TOKEN}`, anonymous: true },
  { name: "cookie 关闭时 cookie 无效", method: "GET", path: "/ui", anonymous: true, headers: { cookie: `${API_COOKIE}=${TOKEN}` } },
];

test("API 特征快照:每组路由的状态码、响应头与响应体保持不变", async () => {
  const prevUpdate = process.env.VRA_UPDATE_CHECK;
  process.env.VRA_UPDATE_CHECK = "0";
  // 开发机上指定 Python / 大脑的环境变量会让产品配置多出 env 一层(「product」的响应体跟着变):快照按没设时录,跑的时候先拿掉
  const ENV_LAYER = ["VRA_PYTHON", "VRA_PROVIDER"] as const;
  const prevEnv = ENV_LAYER.map((k) => [k, process.env[k]] as const);
  for (const k of ENV_LAYER) delete process.env[k];
  const actual: Record<string, Recorded> = {};
  try {
    await withServer({}, async (port, root) => {
      for (const c of CASES) {
        assert.ok(!(c.name in actual), `重复用例名:${c.name}`);
        const r = await request(port, c);
        actual[c.name] = record(c, r, root);
        c.capture?.(JSON.parse(r.body.toString("utf8")));
      }
    });
    await withServer({ cookieLogin: false }, async (port, root) => {
      for (const c of COOKIE_OFF_CASES) actual[c.name] = record(c, await request(port, c), root);
    });
  } finally {
    if (prevUpdate === undefined) delete process.env.VRA_UPDATE_CHECK; else process.env.VRA_UPDATE_CHECK = prevUpdate;
    for (const [k, v] of prevEnv) if (v !== undefined) process.env[k] = v;
  }
  if (process.env.API_CHAR_UPDATE === "1") {
    fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
    fs.writeFileSync(FIXTURE, JSON.stringify(actual, null, 2) + "\n");
    return;
  }
  const expected = JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as Record<string, Recorded>;
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
  for (const name of Object.keys(expected)) assert.deepEqual(actual[name], expected[name], `用例「${name}」与快照不一致`);
});
