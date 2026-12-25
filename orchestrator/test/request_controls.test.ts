import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import fs from "node:fs";
import os from "node:os";

import { apiEffort, apiRequestControls } from "../src/chat.ts";
import { chatCompletion, controlParams } from "../src/engines/direct_transport.ts";
import { agentTurnFor } from "../src/service.ts";
import { apiCapabilityOf, loadProviderProfile, validateProfile, type ProviderProfileFile, type RequestControls } from "../src/providers.ts";

/**
 * 「想多深、最多写多长」这两个设置要真的到模型接口。
 *
 * 🔴 原来它们只传给本机 CLI:辩论、回测报告明明写了「不要思考」,发给模型 API 的请求里却没有任何对应参数,
 *    那家默认按最深的档位想,思考过程比成品长好几倍、全按输出价计费。这里守着三件事:
 *    模板声明了才发、没声明的接口请求体不变、模板不能借它改掉请求主体。
 */

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CONTROLS: RequestControls = {
  effort: { none: { thinking: { type: "disabled" } }, low: { thinking: { type: "enabled" }, reasoning_effort: "low" } },
  output_cap: "max_tokens",
};

test("档位和上限按模板声明的参数名发出去；模板没声明的档位不发", () => {
  assert.deepEqual(controlParams({ controls: CONTROLS, effort: "none", maxTokens: 1500.9 }), { thinking: { type: "disabled" }, max_tokens: 1500 });
  assert.deepEqual(controlParams({ controls: CONTROLS, effort: "low" }), { thinking: { type: "enabled" }, reasoning_effort: "low" });
  assert.deepEqual(controlParams({ controls: CONTROLS, effort: "high" }), {}, "模板没写 high：按那家默认，不发");
  assert.deepEqual(controlParams({ effort: "none", maxTokens: 800 }), {}, "没有模板声明：一个参数都不发");
  assert.deepEqual(controlParams({ controls: { effort: CONTROLS.effort }, maxTokens: 800 }), {}, "没声明上限参数名：不发上限");
  assert.deepEqual(controlParams({ controls: CONTROLS, maxTokens: 0 }), {});
});

test("请求体：声明了才带；没声明时和以前一模一样", async () => {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "好" }, finish_reason: "stop" }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseURL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  const base = { baseURL, apiKey: "sk-test-1234567890abcdefghij", model: "m", messages: [{ role: "user" as const, content: "你好" }], timeoutMs: 5_000 };
  try {
    await chatCompletion({ ...base, controls: CONTROLS, effort: "none", maxTokens: 1200 });
    await chatCompletion({ ...base, effort: "none", maxTokens: 1200 });
    await chatCompletion({ ...base, controls: CONTROLS });
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  assert.deepEqual(bodies[0], { model: "m", messages: base.messages, thinking: { type: "disabled" }, max_tokens: 1200 });
  assert.deepEqual(bodies[1], { model: "m", messages: base.messages }, "接口没有模板声明：不带任何额外参数");
  assert.deepEqual(bodies[2], { model: "m", messages: base.messages }, "调用方没说档位和上限：不带");
});

test("一份稿里单独一轮可以换档位和上限:给了就用这一轮的,没给用开工时定的", async () => {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "写好了一段。" }, finish_reason: "stop" }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "va-turn-controls-"));
  try {
    const llm = { provider: "deepseek", apiKey: "sk-test-1234567890abcdefghij", model: "m", baseURL: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1` };
    const agent = await agentTurnFor({ repoRoot: REPO, dataRoot, python: "python3", node: process.execPath }, { llm, executionMode: "agent" }, { apiDefaults: { thinkingEnabled: false }, maxTokens: 3000, preambleText: "开场", skipGate: true });
    await agent.turn("写一段", "s1");
    await agent.turn("写一段", "s2", undefined, { apiDefaults: { thinkingEnabled: true, reasoningEffort: "low" }, maxTokens: 8000 });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
  const params = bodies.map(({ messages: _messages, model: _model, ...rest }) => rest);
  assert.deepEqual(params, [
    { thinking: { type: "disabled" }, max_tokens: 3000 },
    { thinking: { type: "enabled" }, reasoning_effort: "low", max_tokens: 8000 },
  ]);
  assert.deepEqual(bodies[0]!.messages, bodies[1]!.messages, "只换这两项,开场和正文一字不变(吃得到模型那边的缓存)");
});

test("调用方的「不要思考 / 少想」换成档位", () => {
  assert.equal(apiEffort({ thinkingEnabled: false, reasoningEffort: "low" }), "none", "明说不要思考的优先");
  assert.equal(apiEffort({ reasoningEffort: "low" }), "low");
  assert.equal(apiEffort({ reasoningEffort: "medium" }), "high");
  assert.equal(apiEffort({ thinkingEnabled: true }), "high");
  assert.equal(apiEffort({}), undefined, "都没说：不发，按那家默认");
  assert.deepEqual(apiRequestControls({ apiDefaults: { thinkingEnabled: false, maxTokens: 800 } }), { effort: "none", maxTokens: 800 }, "只给模型 API 的缺省");
  assert.deepEqual(apiRequestControls({ reasoningEffort: "medium", maxTokens: 300, apiDefaults: { thinkingEnabled: false, maxTokens: 800 } }), { effort: "high", maxTokens: 300 }, "调用方明说的优先");
  assert.deepEqual(apiRequestControls({}), {});
});

test("DeepSeek 模板声明了三档和上限参数，随能力一起给到调用方", () => {
  const cap = apiCapabilityOf(loadProviderProfile(REPO, path.join(REPO, ".local-no-such"), "deepseek").profile);
  assert.ok(cap.usable);
  assert.deepEqual(cap.controls?.effort?.none, { thinking: { type: "disabled" } });
  assert.equal(cap.controls?.output_cap, "max_tokens");
});

test("模板不能借这两类参数改掉请求主体", () => {
  const prof = (controls: unknown): ProviderProfileFile => ({ id: "x", name: "X", base_url: "https://example.com/v1", env_key: "X_API_KEY", default_model: "m", request_controls: controls as RequestControls });
  assert.doesNotThrow(() => validateProfile(prof(CONTROLS), "t"));
  assert.throws(() => validateProfile(prof({ effort: { none: { model: "别的模型" } } }), "t"), /schema/, "档位参数里不许出现 model");
  assert.throws(() => validateProfile(prof({ effort: { none: { messages: [] } } }), "t"), /schema/);
  assert.throws(() => validateProfile(prof({ output_cap: "messages" }), "t"), /schema/, "上限参数名不许是请求主体的键");
  assert.throws(() => validateProfile(prof({ effort: { max: { a: 1 } } }), "t"), /schema/, "只认 none / low / high 三档");
  assert.throws(() => validateProfile(prof({ effort: { none: {} } }), "t"), /schema/, "空的档位等于没写，当场说");
});
