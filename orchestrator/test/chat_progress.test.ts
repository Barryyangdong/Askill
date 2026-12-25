import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { beginChatProgress, readChatProgress, resetChatProgressForTest } from "../src/chat_progress.ts";
import { createApiServer } from "../src/api.ts";
import { serviceContext } from "../src/service.ts";
import "../src/finance/register.ts";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const tmpRoot = (t: { after: (fn: () => void) => void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "askill-progress-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("progress is scoped by data root and request, contains only actual execution state", async (t) => {
  const a = tmpRoot(t), b = tmpRoot(t);
  const id = randomUUID();
  const update = await beginChatProgress(a, id);
  assert.deepEqual(await readChatProgress(a, id), { phase: "waiting", completed: 0 });
  assert.equal(await readChatProgress(b, id), null);
  assert.equal(await readChatProgress(a, randomUUID()), null);
  await assert.rejects(beginChatProgress(a, id));
  await assert.rejects(beginChatProgress(a, "bad"));
  update("tool"); update("waiting"); update("tool"); update("waiting"); await update("complete");
  assert.deepEqual(await readChatProgress(a, id), { phase: "complete", completed: 2 });
  const snapshot = (await readChatProgress(a, id))!;
  snapshot.completed = 999;
  assert.equal((await readChatProgress(a, id))?.completed, 2);
  await update("waiting");
  assert.equal((await readChatProgress(a, id))?.phase, "complete");
});

test("进度带上正在调的工具名：只在调工具时有，等模型时去掉；别的进程也读得到；形状不对的名字不收", async (t) => {
  const root = tmpRoot(t);
  const id = randomUUID();
  const update = await beginChatProgress(root, id);
  update("tool", "market_lookup");
  assert.deepEqual(await readChatProgress(root, id), { phase: "tool", completed: 0, tool: "market_lookup" });
  update("waiting");
  assert.deepEqual(await readChatProgress(root, id), { phase: "waiting", completed: 1 }, "回到等模型时不留着上一个工具名");
  update("tool", "<script>alert(1)</script>");
  assert.deepEqual(await readChatProgress(root, id), { phase: "tool", completed: 1 }, "名字会原样回给页面，只收小写字母、数字、下划线");
  update("waiting");
  update("tool", "search_web");
  await new Promise((r) => setTimeout(r, 500));
  resetChatProgressForTest(); // 换成「另一个进程」:只能从共享存储读
  assert.deepEqual(await readChatProgress(root, id), { phase: "tool", completed: 2, tool: "search_web" });
  await update("complete");
});

test("another process reads the progress from shared storage; frequent updates are throttled, the end state always lands", async (t) => {
  const root = tmpRoot(t);
  const id = randomUUID();
  const update = await beginChatProgress(root, id);
  resetChatProgressForTest(); // 换成「另一个进程」:只能从共享存储读
  assert.deepEqual(await readChatProgress(root, id), { phase: "waiting", completed: 0 });
  update("tool");
  await new Promise((r) => setTimeout(r, 500));
  resetChatProgressForTest();
  assert.deepEqual(await readChatProgress(root, id), { phase: "tool", completed: 0 }, "节流后的那一次也要落下");
  update("waiting"); update("tool"); update("waiting");
  await update("failed");
  resetChatProgressForTest();
  assert.deepEqual(await readChatProgress(root, id), { phase: "failed", completed: 2 });
  await assert.rejects(beginChatProgress(root, id), "同一编号别的进程也不能再占");
});

test("live progress endpoint requires API authorization and never exposes tool parameters", async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "askill-progress-http-"));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  const ctx = { ...serviceContext({ repoRoot: path.resolve("..") }), dataRoot };
  const id = randomUUID();
  const update = await beginChatProgress(ctx.dataRoot, id);
  const server = createApiServer(ctx, { token: "test-progress-token" });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address() as { port: number };
    const url = `http://127.0.0.1:${address.port}/chat/progress/${id}`;
    assert.equal((await fetch(url)).status, 401);
    void update("tool");
    const response = await fetch(url, { headers: { authorization: "Bearer test-progress-token" } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { phase: "tool", completed: 0 });
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
