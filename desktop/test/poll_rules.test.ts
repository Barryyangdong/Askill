// 没取到以后隔多久再问，全站一套（lib/query/pollRules.ts）；查询层和手写循环（lib/pollLoop.ts）判断相同。
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import type { ApiError as ApiErrorType } from "../src/verticals/finance/lib/backend.ts";
import type { PollQuery } from "../src/verticals/finance/lib/query/pollRules.ts";

// 查询库没有 window 就当自己在做服务端渲染、不定时取：先给一个再加载
Object.defineProperty(globalThis, "window", { configurable: true, value: new EventTarget() });
const { QueryObserver, focusManager } = await import("@tanstack/react-query");
const { accessRegained } = await import("../src/verticals/finance/lib/accessGate.ts");
const { ApiError, backend } = await import("../src/verticals/finance/lib/backend.ts");
const { pollWhileVisible, startPollLoop } = await import("../src/verticals/finance/lib/pollLoop.ts");
const { createQueryClient } = await import("../src/verticals/finance/lib/query/client.ts");
const { backoffMs, mayFetchNow, pollEvery, responseError } = await import("../src/verticals/finance/lib/query/pollRules.ts");

const err = (status: number, retryAfterMs?: number) => new ApiError("没取到", status, "", retryAfterMs);
/** 把排着的微任务跑完（时钟是假的，不能用 setTimeout 等） */
const flush = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };

test("各状态码：401 / 403 停；429 等本机服务说的那么久；其余翻倍、30 秒封顶，不比正常更勤", () => {
  for (const status of [401, 403]) assert.equal(backoffMs(err(status), 1, 3_000), false);
  assert.equal(backoffMs(err(429, 12_000), 1, 3_000), 12_000);
  assert.equal(backoffMs(err(429, 90_000), 1, 3_000), 90_000, "本机服务说的可以超过 30 秒");
  assert.equal(backoffMs(err(429, 500), 1, 3_000), 3_000, "本机服务说得再短也不比正常更勤");
  assert.equal(backoffMs(err(429), 2, 3_000), 12_000, "没说等多久：按普通失败退避");
  for (const status of [0, 404, 500, 502, 503]) assert.deepEqual([1, 2, 3, 4, 99].map((n) => backoffMs(err(status), n, 3_000)), [6_000, 12_000, 24_000, 30_000, 30_000]);
  assert.equal(backoffMs(new Error("x"), 3, 60_000), 60_000, "本来就一分钟一次的不会变快");
});

test("回包里的等待时间带到错误上：正文 retryAfterMs 优先，没有看 Retry-After", async () => {
  const old = globalThis.fetch;
  const reply = (body: unknown, headers = {}) => { globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 429, headers }); };
  try {
    reply({ error: "rate_limited", message: "太快了", retryAfterMs: 7_000 }, { "Retry-After": "60" });
    await assert.rejects(backend.monitor(), (e: ApiErrorType) => e.status === 429 && e.retryAfterMs === 7_000);
    reply({ error: "rate_limited", message: "太快了" }, { "Retry-After": "8" });
    await assert.rejects(backend.monitor(), (e: ApiErrorType) => e.retryAfterMs === 8_000);
  } finally { globalThis.fetch = old; }
  const e = await responseError(new Response("<html>", { status: 502 })) as Error & { status: number; retryAfterMs?: number };
  assert.deepEqual([e.status, e.retryAfterMs], [502, undefined]);
});

/** 挂一个真的查询，按脚本回结果；返回取过几次 */
function watching(replies: (() => unknown)[], every: number) {
  const client = createQueryClient();
  let calls = 0;
  const observer = new QueryObserver(client, {
    queryKey: ["poll"], retry: false,
    queryFn: async () => { const run = replies[Math.min(calls, replies.length - 1)]!; calls += 1; return run(); },
    refetchInterval: pollEvery(every),
  });
  const off = observer.subscribe(() => undefined);
  return { client, calls: () => calls, query: () => client.getQueryCache().find({ queryKey: ["poll"] })! as unknown as PollQuery, stop: () => { off(); client.clear(); } };
}
const ok = () => ({ n: 1 });
const fail = (status: number, retryAfterMs?: number) => () => { throw err(status, retryAfterMs); };

test("查询层：没取到越隔越久，取到了回到原来的间隔", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  focusManager.setFocused(true);
  const w = watching([ok, fail(502), fail(0), ok, ok], 1_000);
  const after = async (ms: number) => { mock.timers.tick(ms); await flush(); mock.timers.tick(0); await flush(); return w.calls(); };
  try {
    assert.equal(await after(0), 1);
    assert.equal(await after(1_000), 2, "平常 1 秒一次；这次没取到");
    assert.equal(await after(1_999), 2);
    assert.equal(await after(1), 3, "第一次没取到：2 秒");
    assert.equal(await after(3_999), 3);
    assert.equal(await after(1), 4, "连着两次：4 秒；这次取到了");
    assert.equal(await after(1_000), 5, "回到 1 秒");
  } finally { w.stop(); focusManager.setFocused(undefined); mock.timers.reset(); }
});

test("查询层：被拒就停，权限回来只再发一次；没人在看的不发；页面藏着不发", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  focusManager.setFocused(true);
  const w = watching([fail(403), ok], 1_000);
  const after = async (ms: number) => { mock.timers.tick(ms); await flush(); mock.timers.tick(0); await flush(); return w.calls(); };
  try {
    await after(0);
    assert.equal(await after(120_000), 1, "两分钟里一次都不多问");
    accessRegained();
    assert.equal(await after(0), 2);
    assert.equal(await after(1_000), 3, "接着按原来的间隔");
    focusManager.setFocused(false);
    assert.equal(await after(60_000), 3, "藏起来就不发");
  } finally { w.stop(); focusManager.setFocused(undefined); }
  const gone = watching([fail(401), ok], 1_000);
  try {
    mock.timers.tick(0); await flush();
    assert.equal(gone.calls(), 1);
    const before = gone.calls();
    gone.stop();
    accessRegained(); await flush();
    assert.equal(gone.calls(), before, "已经离开那一页：不替它发");
  } finally { mock.timers.reset(); }
});

test("推送来了：正常就取；被拒、限流、还在退避里都不抢", () => {
  const now = 1_000_000;
  const query = (error: Error | null, at = now): PollQuery => ({ queryHash: "x", state: { data: 1, status: error ? "error" : "success", error, dataUpdatedAt: 0, dataUpdateCount: 1, errorUpdateCount: error ? 1 : 0, errorUpdatedAt: at } });
  assert.equal(mayFetchNow(undefined, now), true);
  assert.equal(mayFetchNow(query(null), now), true);
  assert.equal(mayFetchNow(query(err(403), 0), now), false);
  assert.equal(mayFetchNow(query(err(429, 60_000), now - 59_000), now), false);
  assert.equal(mayFetchNow(query(err(429, 60_000), now - 60_000), now), true);
  assert.equal(mayFetchNow(query(err(502), now - 1_000), now), false);
  assert.equal(mayFetchNow(query(err(502), now - 6_000), now), true);
});

test("手写循环：同一套判断——退避、恢复、限流时切回页面不提前、点刷新可以提前", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const plan: (number | Error)[] = [err(502), err(502), 1_000, err(429, 20_000), 1_000, 1_000];
  let calls = 0;
  const fails: [number | false, number][] = [];
  const loop = startPollLoop({
    shouldRun: () => true, idleMs: 1_000,
    tick: async () => { const step = plan[calls++] ?? 1_000; if (typeof step !== "number") throw step; return step; },
    onFail: (_e, next, n) => fails.push([next, n]),
  });
  const after = async (ms: number) => { mock.timers.tick(ms); await flush(); return calls; };
  try {
    assert.equal(await after(0), 1);
    assert.equal(await after(2_000), 2);
    assert.equal(await after(3_999), 2);
    assert.equal(await after(1), 3, "取到了");
    assert.equal(await after(1_000), 4, "回到 1 秒，这次被限流");
    loop.kick();
    assert.equal(await after(19_999), 4, "切回页面也不提前");
    loop.kick(true);
    assert.equal(await after(0), 5, "用户点的刷新马上发");
    assert.deepEqual(fails, [[2_000, 1], [4_000, 2], [20_000, 1]]);
  } finally { loop.stop(); mock.timers.reset(); }
});

test("手写循环：被拒就停着，权限回来再问；页面藏着不发，露出来马上问；停掉以后都不再发", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const was = Object.getOwnPropertyDescriptor(globalThis, "document");
  const page = Object.assign(new EventTarget(), { hidden: true });
  Object.defineProperty(globalThis, "document", { configurable: true, value: page });
  let calls = 0;
  const stop = pollWhileVisible(async () => { calls += 1; if (calls === 1) throw err(401); return 1_000; }, 1_000);
  const after = async (ms: number) => { mock.timers.tick(ms); await flush(); return calls; };
  try {
    assert.equal(await after(30_000), 0);
    page.hidden = false; page.dispatchEvent(new Event("visibilitychange"));
    assert.equal(await after(0), 1);
    assert.equal(await after(600_000), 1, "被拒：不定时重发");
    accessRegained();
    assert.equal(await after(0), 2);
    assert.equal(await after(1_000), 3);
    stop();
    accessRegained(); page.dispatchEvent(new Event("visibilitychange"));
    assert.equal(await after(60_000), 3);
  } finally {
    stop(); mock.timers.reset();
    if (was) Object.defineProperty(globalThis, "document", was); else Reflect.deleteProperty(globalThis, "document");
  }
});

test("多空辩论跟进度：断一下、限流都接着问，进度不重复；任务没了才报错；离开页面算断开", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const old = globalThis.fetch;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const urls: string[] = [];
  const run = async (replies: Response[], signal?: AbortSignal) => {
    globalThis.fetch = (async (url: string) => { urls.push(String(url)); return replies.shift() ?? json({ status: "running", events: [] }); }) as typeof fetch;
    const seen: unknown[] = [];
    let end: unknown;
    void backend.debateRun("600519", "quick", (e) => seen.push(e), signal, undefined, "job-1").then((v) => { end = v; }, (e: unknown) => { end = e; });
    const after = async (ms: number) => { mock.timers.tick(ms); await new Promise((r) => setImmediate(r)); };
    await after(0);
    return { seen, after, end: () => end };
  };
  try {
    const good = await run([
      json({ status: "running", events: [{ seq: 1, event: { type: "state", state: {} } }] }),
      json({}, 502), json({ retryAfterMs: 15_000 }, 429),
      json({ status: "completed", events: [{ seq: 2, event: { type: "done", state: { id: "d" } } }] }),
    ]);
    await good.after(1_000);
    await good.after(2_000);
    assert.equal(urls.length, 3);
    assert.equal(good.end(), undefined, "502、429 都不算失败");
    await good.after(14_999);
    assert.equal(urls.length, 3);
    await good.after(1);
    assert.match(urls.at(-1)!, /after=1$/, "从上次看到的地方接着要");
    assert.deepEqual([good.seen.length, good.end()], [2, { id: "d" }]);

    const lost = await run([json({ error: "not_found", message: "没有这个任务" }, 404)]);
    assert.equal((lost.end() as ApiErrorType).status, 404);

    const leave = new AbortController();
    const left = await run([], leave.signal);
    leave.abort();
    await left.after(0);
    assert.equal((left.end() as DOMException).name, "AbortError");
    const n = urls.length;
    await left.after(60_000);
    assert.equal(urls.length, n);
  } finally { globalThis.fetch = old; mock.timers.reset(); }
});
