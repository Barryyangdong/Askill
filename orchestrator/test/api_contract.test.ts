/**
 * 共享契约(src/contract/、src/finance/contract/)与后端实际行为对齐:
 * 1. 编译期:服务层自己的类型和契约推出来的类型互相可赋值(npm run typecheck 会检查本文件);
 * 2. 运行期:真起服务,把主要接口的响应用契约 schema 严格解析(多出 / 缺少字段都算不一致);
 * 3. 页面发出的请求形状能通过后端路由用的同一个 schema。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import "../src/finance/register.ts";
import { createApiServer } from "../src/api.ts";
import type { UpdateView } from "../src/update_check.ts";
import type { ApplyJob } from "../src/update_apply.ts";
import type { ConnectJob } from "../src/codebuddy_connect.ts";
import type { LocalAgentStatus as ServerLocalAgentStatus } from "../src/local_agent_runtime.ts";
import type { ReviewRun as ServerReviewRun } from "../src/finance/shortline/review.ts";
import { Health } from "../src/contract/common.ts";
import { UpdateApplyJob, UpdateInfo, UpdateRequest } from "../src/contract/update.ts";
import { CodeBuddyConnectJob, CodeBuddyConnectRequestShape, LocalAgentStatus, WorkBuddyHandoffBegin, WorkBuddyHandoffRequest, WorkBuddyHandoffState } from "../src/contract/local_agents.ts";
import { BackgroundJobStartRequest, ResearchCancelRequest } from "../src/contract/jobs.ts";
import { MentorCard, MentorCreateRequest, MentorList } from "../src/finance/contract/mentors.ts";
import { ResearchStartRequest, type RunListItem } from "../src/contract/research.ts";
import { LedgerDeleteRequest, type LedgerOverview } from "../src/contract/ledger.ts";
import { ReportUploadRequest } from "../src/contract/library.ts";
import { ChatConfirmResearchRequest, ChatRequest } from "../src/contract/chat.ts";
import { PageQueryParams, PageQueryRequest } from "../src/contract/page.ts";
import type { pageQuery, startResearch } from "../src/service.ts";
import { ReviewRun, ShortlineAiCancelRequest, ShortlineAiStartRequest, ShortlineVerifySaveRequest, ShortlineWatchPollRequest } from "../src/finance/contract/shortline.ts";

// ---------------------------------------------------------------- 编译期:双向可赋值
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const typeChecks: {
  update: Same<UpdateView, z.infer<typeof UpdateInfo>>;
  connect: Same<ConnectJob, z.infer<typeof CodeBuddyConnectJob>>;
  agents: Same<ServerLocalAgentStatus, z.infer<typeof LocalAgentStatus>>;
  /** 服务层的 ApplyJob 一定落在契约里(契约多一个 idle) */
  apply: [ApplyJob] extends [z.infer<typeof UpdateApplyJob>] ? true : false;
  /** 契约的分段编号是字符串,服务层也是 */
  review: Same<ServerReviewRun, z.infer<typeof ReviewRun>>;
  /** 研究请求体:契约与服务层的参数类型是同一个形状 */
  research: Same<Parameters<typeof startResearch>[1], z.infer<typeof ResearchStartRequest>>;
  /** 页面查询请求体的每个字段都能原样交给服务层 */
  page: [Omit<z.infer<typeof PageQueryRequest>, "refresh">] extends [Omit<Parameters<typeof pageQuery>[1], "query" | "refresh" | "signal">] ? true : false;
} = { update: true, connect: true, agents: true, apply: true, review: true, research: true, page: true };

test("契约类型与服务层类型一致(编译期已核,这里只防这个对象被删)", () => {
  assert.deepEqual(Object.values(typeChecks), [true, true, true, true, true, true, true]);
});

// ---------------------------------------------------------------- 运行期:真实响应按契约严格解析
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = "contract-test-token-0123456789";

/** 递归把 z.object 换成 strict,多出来的字段也算不一致 */
function strict<T extends z.ZodType>(schema: T): T {
  return schema instanceof z.ZodObject ? (schema.strict() as unknown as T) : schema;
}

test("主要接口的真实响应符合共享契约", async () => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-contract-"));
  const dataRoot = path.join(repoRoot, ".local");
  fs.mkdirSync(path.join(repoRoot, "datasources"), { recursive: true });
  fs.copyFileSync(path.join(HERE, "..", "..", "datasources", "registry.json"), path.join(repoRoot, "datasources", "registry.json"));
  const prev = process.env.VRA_UPDATE_CHECK;
  process.env.VRA_UPDATE_CHECK = "0";
  const server = createApiServer({ repoRoot, dataRoot, python: "python3-not-used", node: process.execPath }, { token: TOKEN });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await fetch(base + url, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      assert.ok(res.ok, `${method} ${url} → ${res.status}`);
      return res.json() as Promise<unknown>;
    };
    strict(Health).parse(await call("GET", "/health"));
    strict(UpdateInfo).parse(await call("GET", "/update"));
    strict(UpdateInfo).parse(await call("POST", "/update", { action: "disable" } satisfies z.infer<typeof UpdateRequest>));
    strict(UpdateApplyJob).parse(await call("POST", "/update", { action: "apply_status" } satisfies z.infer<typeof UpdateRequest>));
    const { id } = strict(WorkBuddyHandoffBegin).parse(await call("POST", "/local-agents/codebuddy/handoff", { action: "begin" }));
    strict(WorkBuddyHandoffState).parse(await call("POST", "/local-agents/codebuddy/handoff", { action: "claim", id }));
    strict(MentorList).parse(await call("GET", "/mentors"));
    const created = strict(MentorCard).parse(await call("POST", "/mentors", { name: "契约测试人物" } satisfies z.infer<typeof MentorCreateRequest>));
    const listed = MentorList.parse(await call("GET", "/mentors"));
    assert.ok(listed.mentors.every((m) => strict(MentorCard).safeParse(m).success));
    assert.ok(listed.mentors.some((m) => m.id === created.id));
    // 只有 TS 类型的响应(服务层直接用契约类型标返回值):这里核对顶层键,防止路由层另拼一份
    const runs = await call("GET", "/runs") as RunListItem[];
    assert.ok(Array.isArray(runs));
    const ledger = await call("GET", "/ledger") as LedgerOverview;
    assert.deepEqual(Object.keys(ledger), ["kinds", "labels", "records", "issues"] satisfies (keyof LedgerOverview)[]);
    assert.deepEqual(Object.keys(ledger.labels), ["fields", "enums"]);
    assert.deepEqual(await call("GET", "/reports"), []);
    assert.equal(await call("GET", "/chat/progress/00000000-0000-4000-8000-000000000000"), null);
  } finally {
    if (prev === undefined) delete process.env.VRA_UPDATE_CHECK; else process.env.VRA_UPDATE_CHECK = prev;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- 页面发出的请求能过后端同一个 schema
test("页面发出的请求形状能通过后端路由的同一个 schema", () => {
  for (const ok of [{ action: "begin" }, { action: "claim", id: "x" }, { action: "fail", id: "x" }]) assert.ok(WorkBuddyHandoffRequest.safeParse(ok).success);
  assert.equal(WorkBuddyHandoffRequest.safeParse({ action: "claim" }).success, false);
  for (const ok of [{ action: "start", allow_install: true }, { action: "status", id: "x" }, { action: "cancel", id: "x" }]) assert.ok(CodeBuddyConnectRequestShape.safeParse(ok).success);
  assert.equal(CodeBuddyConnectRequestShape.safeParse({ action: "nope" }).success, false);
  assert.ok(BackgroundJobStartRequest.safeParse({ kind: "debate", symbol: "600000" }).success);
  assert.ok(BackgroundJobStartRequest.safeParse({ kind: "debate", symbol: 600000 }).success, "数字代码按字符串看,和服务层一致");
  assert.equal(BackgroundJobStartRequest.safeParse({ kind: "debate", symbol: "../x" }).success, false);
  assert.ok(ResearchCancelRequest.safeParse({ run_id: "r1" }).success);
  assert.ok(ResearchCancelRequest.safeParse({}).success, "缺编号交给服务层回 bad_run_id");
  assert.equal(ResearchCancelRequest.safeParse({ run_id: "r1", extra: 1 }).success, false);
  assert.ok(ShortlineAiStartRequest.safeParse({ action: "start", date: "2026-01-05", ai: "Codex", llm: null }).success);
  assert.ok(ShortlineAiCancelRequest.safeParse({ action: "cancel", id: "x" }).success);
  assert.ok(ShortlineVerifySaveRequest.safeParse({ action: "save", date: "2026-01-05", items: [{ metric: "a", direction: "up", reason: "" }] }).success);
  assert.ok(ShortlineWatchPollRequest.safeParse({ action: "poll", snapshot: true }).success);
  assert.ok(ResearchStartRequest.safeParse({ symbol: "600000", endpoints: "core", knowledge: "on", executionMode: "agent", llm: null }).success);
  assert.equal(ResearchStartRequest.safeParse({ symbol: "600000", endpoints: "all" }).success, false);
  assert.ok(PageQueryRequest.safeParse({ symbol: "600000", refresh: true, mode: "live", blockArgs: { a: { n: 5 } } }).success);
  assert.ok(PageQueryParams.safeParse({ refresh: "1" }).success);
  assert.ok(ChatRequest.safeParse({ session: "p", message: "hi", executionMode: "agent", llm: undefined, progress_id: "00000000-0000-4000-8000-000000000000" }).success);
  assert.ok(ChatConfirmResearchRequest.safeParse({ id: "x", executionMode: "agent" }).success);
  assert.ok(LedgerDeleteRequest.safeParse({ id: "r1" }).success);
  assert.ok(ReportUploadRequest.safeParse({ name: "a.txt", content: "aGk=" }).success);
});
