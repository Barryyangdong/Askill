import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createApiServer } from "../src/api.ts";
import { WorkBuddyHandoffs } from "../src/workbuddy_handoff.ts";

test("接入编号逐次生成，服务验证完成前不可领取，终态限时且只可领取一次", () => {
  const handoffs = new WorkBuddyHandoffs();
  const a = handoffs.begin(), b = handoffs.begin();
  assert.notEqual(a, b);
  assert.equal(handoffs.claim(a).state, "waiting");
  assert.equal(handoffs.claim("external").state, "expired");
  handoffs.finish(a, "verified");
  handoffs.finish(b, "failed");
  assert.equal(handoffs.claim(b).state, "failed");
  assert.equal(handoffs.claim(a).state, "verified");
  assert.equal(handoffs.claim(a).state, "expired");
  const stale = handoffs.begin(0);
  assert.equal(handoffs.status(stale, 31 * 60_000), "expired");
  const unset = handoffs.begin(0);
  handoffs.finish(unset, "verified", 1000);
  assert.equal(handoffs.status(unset, 302_000), "expired");
});

test("正式 HTTP 路由核对本机来源、真实探测类型与接入编号，失败不会签发结果", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "askill-handoff-"));
  const token = "handoff-test-only-000000";
  const server = createApiServer({ repoRoot: dataRoot, dataRoot, python: "", node: process.execPath }, { token });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const endpoint = "/local-agents/codebuddy/handoff";
    const post = (url: string, body: unknown, headers: Record<string, string> = {}) => fetch(origin + url, {
      method: "POST", headers: { authorization: "Bearer " + token, origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    assert.equal((await post(endpoint, { action: "begin" }, { origin: "https://example.invalid" })).status, 403);
    assert.equal((await post(endpoint, { action: "begin" }, { "x-askill-remote": "1" })).status, 403);
    const { id } = await (await post(endpoint, { action: "begin" })).json() as { id: string };
    assert.match(id, /^[a-f0-9-]{36}$/);
    const claim = async () => await (await post(endpoint, { action: "claim", id })).json();
    assert.deepEqual(await claim(), { state: "waiting" });
    const wrong = await post("/llm-probe", { workbuddy_handoff: id, llm: { provider: "cli-codex" } });
    assert.equal(wrong.status, 400);
    assert.equal((await wrong.json() as {error:string}).error, "invalid_handoff");
    assert.deepEqual(await claim(), { state: "waiting" });
    await post(endpoint, { action: "fail", id });
    assert.deepEqual(await claim(), { state: "failed" });
    assert.deepEqual(await claim(), { state: "expired" });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
