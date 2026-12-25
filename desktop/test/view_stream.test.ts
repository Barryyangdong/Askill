import assert from "node:assert/strict";
import test, { afterEach, beforeEach, mock } from "node:test";
import { accessRegained } from "../src/verticals/finance/lib/accessGate.ts";

/** 假的 EventSource：记下建过的连接，测试里手动发消息 */
class FakeSource {
  static all: FakeSource[] = [];
  static get last() { return FakeSource.all.at(-1)!; }
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  ready: ((e: { data: string }) => void) | null = null;
  readyState = 1;
  url: string;
  constructor(url: string) { this.url = url; FakeSource.all.push(this); }
  addEventListener(type: string, fn: (e: { data: string }) => void) { if (type === "ready") this.ready = fn; }
  close() { this.readyState = 2; }
  /** 本机服务回了非 200：浏览器关掉、不再重连 */
  refused() { this.readyState = 2; this.onerror!(); }
}
(globalThis as { EventSource?: unknown }).EventSource = FakeSource;
const { subscribeView, PUSH_JITTER_MS, STREAM_GATHER_MS } = await import("../src/verticals/finance/lib/viewStream.ts");

const realFetch = globalThis.fetch;
let replies: Response[] = [];
let asked: string[] = [];
const offs: (() => void)[] = [];
const sub = (id: string, fn = () => {}) => { const off = subscribeView(id, fn); offs.push(off); return off; };
const flush = async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };
const after = async (ms: number) => { mock.timers.tick(ms); await flush(); };
const idsOf = (url: string) => decodeURIComponent(url.split("ids=")[1]!);

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  mock.method(Math, "random", () => 0.5);
  FakeSource.all = []; replies = []; asked = [];
  globalThis.fetch = (async (url: string) => { asked.push(String(url)); return replies.shift() ?? new Response("", { status: 502 }); }) as typeof fetch;
});
afterEach(async () => {
  for (const off of offs.splice(0)) off();
  await after(STREAM_GATHER_MS);
  mock.restoreAll(); mock.timers.reset();
  globalThis.fetch = realFetch;
});

test("收到变更通知后随机等 0–400ms 再取；等的时候又来通知并成一次；推不了的不取", async () => {
  let hits = 0;
  sub("shortline_watch_board", () => { hits++; });
  await after(STREAM_GATHER_MS);
  const es = FakeSource.last;
  assert.match(es.url, /ids=shortline_watch_board/);
  const push = (stamp: string | null) => es.onmessage!({ data: JSON.stringify({ id: "shortline_watch_board", stamp }) });
  push("a");
  assert.equal(hits, 0, "不马上取");
  push("b");
  mock.timers.tick(PUSH_JITTER_MS / 2 - 1);
  assert.equal(hits, 0);
  mock.timers.tick(1);
  assert.equal(hits, 1, "两条通知并成一次");
  push(null);
  mock.timers.tick(PUSH_JITTER_MS);
  assert.equal(hits, 1, "推不了的不取");
  mock.method(Math, "random", () => 0.999);
  push("c");
  mock.timers.tick(PUSH_JITTER_MS - 1);
  assert.equal(hits, 2, "最多等 400ms");
});

test("换页时一口气退订又订上：只换一次连接；最后没变就不换", async () => {
  const a = sub("a"); sub("b");
  await after(STREAM_GATHER_MS);
  assert.deepEqual(FakeSource.all.map((s) => idsOf(s.url)), ["a,b"]);
  a(); const c = sub("c"); await after(100); c(); sub("d");
  await after(STREAM_GATHER_MS);
  assert.deepEqual(FakeSource.all.map((s) => idsOf(s.url)), ["a,b", "b,d"]);
  sub("e")(); await after(STREAM_GATHER_MS);
  assert.equal(FakeSource.all.length, 2, "订了又退：名单没变，连接不动");
});

test("连接被回绝：没有权限的不再连，等权限回来；浏览器自己会重连的网络断不插手", async () => {
  sub("a");
  await after(STREAM_GATHER_MS);
  const es = FakeSource.last;
  es.readyState = 0; es.onerror!();
  await after(60_000);
  assert.equal(asked.length, 0);
  es.refused();
  replies = [new Response(JSON.stringify({ error: "forbidden" }), { status: 403 })];
  await after(3_000);
  assert.equal(asked.length, 1);
  await after(600_000);
  assert.deepEqual([asked.length, FakeSource.all.length], [1, 1], "十分钟里一次都不多问");
  sub("b"); await after(STREAM_GATHER_MS);
  assert.deepEqual([asked.length, FakeSource.all.length], [1, 1], "又订了别的也不去碰");
  replies = [new Response("", { headers: { "content-type": "text/event-stream; charset=utf-8" } })];
  accessRegained(); await flush();
  assert.equal(idsOf(asked[1]!), "a,b");
  assert.equal(idsOf(FakeSource.last.url), "a,b", "问通了按最新的名单连上");
});

test("连接被回绝：正在更新的越隔越久，限流听本机服务的，好了就连上", async () => {
  sub("a");
  await after(STREAM_GATHER_MS);
  FakeSource.last.refused();
  replies = [new Response("", { status: 502 }), new Response(JSON.stringify({ retryAfterMs: 50_000 }), { status: 429 }), new Response("", { headers: { "content-type": "text/event-stream" } })];
  await after(3_000);
  await after(5_999);
  assert.equal(asked.length, 1);
  await after(1);
  assert.equal(asked.length, 2);
  await after(49_999);
  assert.equal(asked.length, 2);
  await after(1);
  assert.deepEqual([asked.length, FakeSource.all.length], [3, 2]);
});

test("换连接、断线重连的那一会儿变过：连上后补一次通知；没变过、刚订上、不再看的都不补", async () => {
  const hits: string[] = [];
  const drain = () => after(PUSH_JITTER_MS);
  const ready = (stamps: Record<string, string | null>) => FakeSource.last.ready!({ data: JSON.stringify(stamps) });
  const offAlerts = sub("personal_watch:events", () => { hits.push("alerts"); });
  await after(STREAM_GATHER_MS);
  ready({ "personal_watch:events": "a" });
  await drain();
  assert.deepEqual(hits, [], "刚订上：页面自己取过，不补");

  // 换到别的页面，多订了一个视图：连接换了一条，换的时候规则状态变过
  const first = FakeSource.last;
  const offBoard = sub("shortline_watch_board", () => { hits.push("board"); });
  await after(STREAM_GATHER_MS);
  assert.notEqual(FakeSource.last, first, "订阅变了，换一条连接");
  ready({ "personal_watch:events": "b", "shortline_watch_board": "x" });
  await drain();
  assert.deepEqual(hits, ["alerts"], "中间变过的补一次，新订的不补");

  // 断线后浏览器自己重连，同一条连接再来一次 ready
  FakeSource.last.readyState = 0; FakeSource.last.onerror!();
  ready({ "personal_watch:events": "b", "shortline_watch_board": "y" });
  await drain();
  assert.deepEqual(hits, ["alerts", "board"], "断线时没变的不补，变了的补");
  FakeSource.last.onmessage!({ data: JSON.stringify({ id: "personal_watch:events", stamp: "c" }) });
  await drain();
  ready({ "personal_watch:events": "c", "shortline_watch_board": "y" });
  await drain();
  assert.deepEqual(hits, ["alerts", "board", "alerts"], "收到过通知的那一版，重连后不再补");

  // 本机服务那会儿在更新：连接被回绝，问通了换一条新连接，中间变过的也补
  replies = [new Response("", { headers: { "content-type": "text/event-stream" } })];
  FakeSource.last.refused();
  await after(3_000);
  ready({ "personal_watch:events": "d", "shortline_watch_board": "y" });
  await drain();
  assert.deepEqual(hits.splice(0), ["alerts", "board", "alerts", "alerts"]);

  // 离开看板再回来、全部关掉再打开：那是重新打开，页面自己会取
  offBoard();
  await after(STREAM_GATHER_MS);
  ready({ "personal_watch:events": "d" });
  const again = sub("shortline_watch_board", () => { hits.push("board"); });
  await after(STREAM_GATHER_MS);
  ready({ "personal_watch:events": "d", "shortline_watch_board": "z" });
  await drain();
  offAlerts(); again();
  await after(STREAM_GATHER_MS);
  sub("personal_watch:events", () => { hits.push("alerts"); });
  await after(STREAM_GATHER_MS);
  ready({ "personal_watch:events": "e" });
  await drain();
  assert.deepEqual(hits, []);
});
