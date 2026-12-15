import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import "../src/finance/register.ts";
import "../src/finance/tactic_modes.ts";
import { coordination, setCoordinationBackend } from "../src/coordination.ts";
import { INTERRUPTED, settleRunLists, tacticsAction, type RunStatus, type RunSummary } from "../src/finance/tactics.ts";
import type { ServiceContext } from "../src/service.ts";
import { setUserStoreBackend, userStore } from "../src/user_store.ts";

function setup(t: TestContext): ServiceContext {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tactics-settle-"));
  t.after(() => {
    setCoordinationBackend(null);
    setUserStoreBackend(null);
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  return { repoRoot: dataRoot, dataRoot, python: "python3", node: process.execPath };
}

const modeId = "a0000000-b000-c000-d000-123456789abc";
const key = "preset-first_board";
const runId = "20261214-101010-aaaaaa";
for (const item of [
  { kind: "tactics", doc: "tactics", id: key, action: { action: "runs", preset: "first_board" }, status: "done",
    hold: `tactics/run/${key}`, owner: { owner: { kind: "preset", id: "first_board", version: null } } },
  { kind: "tactic-modes", doc: "modes", id: modeId, action: { action: "mode_runs", id: modeId }, status: "cancelled",
    hold: `tactics/mode-run/${modeId}`, owner: { mode_id: modeId } },
]) {
  test(`${item.kind} 历史：查占位时另一份 API 已写完，返回最新摘要且不读整份报告`, async (t) => {
    const ctx = setup(t);
    const store = userStore(ctx.dataRoot);
    const current = { run_id: runId, ...item.owner, status: "running" };
    const old = { ...current, run_id: "20261213-101010-bbbbbb" };
    const put = (status: string) => store.docs.put(item.kind, item.doc,
      JSON.stringify({ schema: 1, runs: { [item.id]: [old, { ...current, status, finished_at: status === "running" ? null : "2026-12-14" }] } }));
    await put("running");
    let reads = 0, checks = 0;
    setUserStoreBackend(() => ({
      ...store,
      docs: { ...store.docs, get(kind, id) { reads++; return store.docs.get(kind, id); } },
      files: { ...store.files, async get() { assert.fail("历史只应读取摘要"); } },
    }));
    const backend = coordination(ctx.dataRoot);
    setCoordinationBackend(() => ({
      ...backend,
      async held(name) {
        assert.equal(name, item.hold);
        checks++;
        await put(item.status);
        return false;
      },
    }));
    const result = await tacticsAction(ctx, item.action, new AbortController().signal) as { runs: RunSummary[] };
    assert.equal(result.runs[0]?.status, item.status);
    assert.equal(result.runs[0]?.finished_at, "2026-12-14");
    assert.equal(result.runs[1]?.error, INTERRUPTED);
    assert.equal(checks, 1);
    assert.equal(reads, 2);
  });
}

test("列表：多条过期记录只复读一次摘要，不串用其他战法同号终态，不误判同一战法的新占位", async (t) => {
  const ctx = setup(t);
  const stale = { run_id: runId, status: "running" as RunStatus };
  const active = { ...stale, run_id: "20261214-121010-cccccc" };
  const backend = coordination(ctx.dataRoot);
  let checks = 0, reloads = 0;
  setCoordinationBackend(() => ({
    ...backend,
    async held(name) { checks++; return name === "a"; },
    async getFlag() { return active.run_id; },
  }));
  const runs = { a: [stale, active], b: [stale], c: [stale] };
  const settled = await settleRunLists(ctx, runs, (id) => id, async () => {
    reloads++;
    assert.equal(checks, 3);
    return { runs: { a: [active], b: [{ ...stale, status: "done" as const }], c: [stale] } };
  });
  assert.deepEqual(settled.a?.map((r) => r.status), ["failed", "running"]);
  assert.equal(settled.b?.[0]?.status, "done");
  assert.equal(settled.c?.[0]?.status, "failed");
  assert.equal(reloads, 1);
  assert.equal(stale.status, "running");
  await settleRunLists(ctx, { a: [active] }, (id) => id, async () => assert.fail("仍在运行时无需复读"));
});
