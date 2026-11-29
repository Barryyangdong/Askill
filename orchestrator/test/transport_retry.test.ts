import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { DirectTransportError, chatCompletion } from "../src/engines/direct_transport.ts";
import { parseRetryAfter, withTransportRetry } from "../src/engines/transport_retry.ts";

const httpErr = (status: number, retryAfterMs: number | null = null) =>
  new DirectTransportError("http_error", `模型端点返回 ${status}`, status, status === 429 || status >= 500, retryAfterMs);

test("Retry-After:秒数与 HTTP 日期都认,解析不了为 null", () => {
  assert.equal(parseRetryAfter("3"), 3000);
  assert.equal(parseRetryAfter("1.5"), 1500);
  assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 4_000), 6000);
  assert.equal(parseRetryAfter("soon"), null);
  assert.equal(parseRetryAfter(null), null);
});

test("429 / 5xx 指数退避最多重试 3 次;仍失败抛原错误", async () => {
  const waits: number[] = [];
  let calls = 0;
  await assert.rejects(withTransportRetry(async () => { calls++; throw httpErr(503); },
    { sleep: async (ms) => { waits.push(ms); }, random: () => 1 }), (e: unknown) => e instanceof DirectTransportError && e.status === 503);
  assert.equal(calls, 4);
  assert.deepEqual(waits, [1000, 2000, 4000]);
});

test("尊重 Retry-After;要求等太久就不等了", async () => {
  const waits: number[] = [];
  let calls = 0;
  const r = await withTransportRetry(async () => { calls++; if (calls < 2) throw httpErr(429, 2500); return "ok"; },
    { sleep: async (ms) => { waits.push(ms); } });
  assert.equal(r, "ok");
  assert.deepEqual(waits, [2500]);
  calls = 0;
  await assert.rejects(withTransportRetry(async () => { calls++; throw httpErr(429, 10 * 60_000); }, { sleep: async () => {} }));
  assert.equal(calls, 1, "Retry-After 超过上限:直接按原逻辑报错");
});

test("4xx、超时、取消、非传输错误一律不重试", async () => {
  for (const err of [httpErr(400), httpErr(401), new DirectTransportError("timeout", "超时", null, true),
    new DirectTransportError("cancelled", "取消", null, false), new Error("x")]) {
    let calls = 0;
    await assert.rejects(withTransportRetry(async () => { calls++; throw err; }, { sleep: async () => {} }));
    assert.equal(calls, 1, String(err.message));
  }
});

test("等待期间被取消:立刻以 cancelled 结束,不再重试", async () => {
  const ac = new AbortController();
  let calls = 0;
  const p = withTransportRetry(async () => { calls++; throw httpErr(500); }, { signal: ac.signal, baseDelayMs: 60_000 });
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(p, (e: unknown) => e instanceof DirectTransportError && e.code === "cancelled");
  assert.equal(calls, 1);
});

test("真实 HTTP:429 带 Retry-After 时错误里带上等待毫秒数", async () => {
  const server = http.createServer((_q, s) => { s.writeHead(429, { "retry-after": "7" }); s.end('{"error":"slow down"}'); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    await assert.rejects(chatCompletion({ baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "sk-test-abcdefghijklmnop", model: "m", messages: [{ role: "user", content: "x" }], timeoutMs: 5000 }),
      (e: unknown) => e instanceof DirectTransportError && e.status === 429 && e.retryAfterMs === 7000);
  } finally { await new Promise<void>((r) => server.close(() => r())); }
});
