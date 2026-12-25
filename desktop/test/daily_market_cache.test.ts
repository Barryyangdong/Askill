import test from "node:test";
import assert from "node:assert/strict";
import { backend } from "../src/verticals/finance/lib/backend.ts";

import { queryClient } from "../src/verticals/finance/lib/query/client.ts";

// 模拟浏览器刷新：清空内存里的查询缓存（本机快照留着），再加载一份新的模块
const fresh = (revision: number) => { queryClient.clear(); return import(`../src/verticals/finance/lib/dailyReviewData.ts?reload=${revision}`); };

function mockStorage(): Storage {
  return Object.create({
    getItem(this: Record<string, string>, key: string) { return this[key] ?? null; },
    setItem(this: Record<string, string>, key: string, value: string) { this[key] = value; },
    removeItem(this: Record<string, string>, key: string) { delete this[key]; },
  });
}

test("部分可用的盘后指数刷新后立即可见；交易阶段、手动刷新与失败使旧快照失效", async t => {
  const storage = mockStorage();
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {sessionStorage: storage} });
  t.after(() => old ? Object.defineProperty(globalThis, "window", old) : Reflect.deleteProperty(globalThis, "window"));
  let now = Date.parse("2026-11-19T17:01:00+08:00");
  t.mock.method(Date, "now", () => now);
  const day = "2026-11-19";
  let fail = false;
  const page = t.mock.method(backend, "page", async () => {
    if (fail) throw new Error("上游暂不可用");
    return {
      query: "review_trend", context: { review_date: day, session_phase: "post_close" },
      blocks: [{ id: "trend", status: "partial", envelope: {
        evidence: [{field: "index_close", value: 3510, raw_ref: "local-debug-path"}],
        extra: { date: day, diagnostics: "provider-diagnostics" }, missing: [{reason: "成交额缺失"}],
      }}],
    };
  });
  const first = await fresh(1);
  await first.readDailyMarket("close", false, "review_trend", day);
  assert.doesNotMatch(JSON.stringify(storage), /local-debug-path|provider-diagnostics/);
  now += 90_000;
  const visit = await fresh(2);
  const value = visit.peekDailyMarket("close", "review_trend", day);
  assert.equal(value.blocks[0].envelope.evidence[0].value, 3510);
  assert.equal(value.blocks[0].envelope.missing[0].reason, "成交额缺失");
  await visit.readDailyMarket("close", false, "review_trend", day);
  assert.equal(page.mock.callCount(), 1);
  assert.equal(visit.peekDailyMarket("live", "review_trend", day), undefined);
  assert.equal(visit.peekDailyMarket("close", "review_trend", "2026-11-18"), undefined);
  fail = true;
  await assert.rejects(visit.readDailyMarket("close", true, "review_trend", day));
  const retry = await fresh(3);
  assert.equal(retry.peekDailyMarket("close", "review_trend", day), undefined);
  fail = false;
  await retry.readDailyMarket("close", false, "review_trend", day);
  assert.equal(page.mock.callCount(), 3);
  now = Date.parse("2026-11-20T09:31:00+08:00");
  assert.equal((await fresh(4)).peekDailyMarket("close", "review_trend", day), undefined);
});

test("往日盘面：后台标了定稿的不再重取，没定稿的过期换新，手动刷新必换新；没指定日子的不当定稿", async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage: mockStorage(), localStorage: mockStorage() } });
  t.after(() => old ? Object.defineProperty(globalThis, "window", old) : Reflect.deleteProperty(globalThis, "window"));
  const day = "2026-11-19";
  let now = Date.parse("2026-11-20T17:01:00+08:00"), final = true, close = 3510;
  t.mock.method(Date, "now", () => now);
  const get = t.mock.method(backend, "page", async (query: string) => ({
    query, context: { review_date: day, session_phase: "closed", live: false }, ...(final && { archive_final: true }),
    blocks: [{ id: "trend", business_date: day, status: "ok", envelope: { evidence: [{ field: "index_close", value: close }] } }],
  }));
  const value = (page: { blocks: { envelope: { evidence: { value: number }[] } }[] }) => page.blocks[0]!.envelope.evidence[0]!.value;
  const visit = await fresh(5);
  await visit.readDailyMarket("close", false, "review_trend", day);
  now += 2 * 86400_000;
  close = 9999;
  const again = await fresh(6);
  assert.equal(value(await again.readDailyMarket("close", false, "review_trend", day)), 3510, "定稿的隔了两天还是那一份");
  assert.equal(get.mock.callCount(), 1);
  assert.equal(value(await again.readDailyMarket("close", true, "review_trend", day)), 9999, "手动刷新要换新");
  final = false;
  await again.readDailyMarket("close", true, "review_trend", day);
  now += 31 * 60_000;
  close = 3600;
  assert.equal(value(await again.readDailyMarket("close", false, "review_trend", day)), 3600, "没定稿的过期就换新");
  final = true;
  await again.readDailyMarket("close", false, "review_trend");
  now += 31 * 60_000;
  assert.equal(again.peekDailyMarket("close", "review_trend"), undefined, "默认日明天会变，不能长期留着");
});

test("涨停分档：没定稿的不当成定稿留着，定稿后不再重取；有缺口的可重试", async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage: mockStorage(), localStorage: mockStorage() } });
  t.after(() => old ? Object.defineProperty(globalThis, "window", old) : Reflect.deleteProperty(globalThis, "window"));
  const day = "2026-11-19";
  let now = Date.parse("2026-11-20T17:01:00+08:00"), final = false, total = 1;
  t.mock.method(Date, "now", () => now);
  const get = t.mock.method(backend, "reviewTiers", async () => ({
    date: day, total, groups: [{ stocks: [{ symbol: "600001" }] }], prev_dates: [], gaps: [], ...(final && { archive_final: true }),
  }));
  const visit = await fresh(8);
  await visit.readDailyTiers(day, false);
  now += 31 * 60_000;
  final = true; total = 2;
  assert.equal((await visit.readDailyTiers(day, false)).total, 2);
  now += 2 * 86400_000;
  assert.equal((await visit.readDailyTiers(day, false)).total, 2);
  assert.equal(get.mock.callCount(), 2);
});

test("浏览器里存过的「收盘归档」清掉，别的缓存留着", async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  const localStorage = mockStorage();
  localStorage.setItem("askill:market:v2:closed-market:x", "1");
  localStorage.setItem("askill:market:v2:closed-tiers:x", "1");
  localStorage.setItem("askill:market:v2:limit-trend:x", "1");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage: mockStorage(), localStorage } });
  t.after(() => old ? Object.defineProperty(globalThis, "window", old) : Reflect.deleteProperty(globalThis, "window"));
  await fresh(20);
  assert.deepEqual(Object.keys(localStorage), ["askill:market:v2:limit-trend:x"]);
});

test("已核验交易日的收盘缺项在刷新页面后保留五分钟和原因；网络错误与错日原因重试", async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  const localStorage = mockStorage();
  Object.defineProperty(globalThis, "window", { configurable: true, value: {sessionStorage:mockStorage(), localStorage} });
  t.after(() => old ? Object.defineProperty(globalThis, "window", old) : Reflect.deleteProperty(globalThis, "window"));
  let now = Date.parse("2026-11-20T10:15:00+08:00");
  t.mock.method(Date, "now", () => now);
  const day = "2026-11-19";
  const reason = `来源没有可核验的 ${day} 收盘数据。`;
  const rankReason = `来源没有可核验的 ${day} 收盘榜单。`;
  let error = reason;
  const get = t.mock.method(backend, "page", async (query: string) => ({
    query, context: {review_date: day, session_phase: "trading", live_available:true, live:false},
    blocks: query === "review_funds" ? ["board_flow", "turnover"].map(id => ({id, status:"missing", error:rankReason}))
      : [{id:"breadth", status:"missing", error}],
  }));
  const first = await fresh(12);
  await first.readDailyMarket("close", false, "review_breadth", day);
  await first.readDailyMarket("close", false, "review_funds", day);
  const visit = await fresh(13);
  now += 299_999;
  assert.equal(visit.peekDailyMarket("close", "review_breadth", day).blocks[0].error, reason);
  assert.deepEqual(visit.peekDailyMarket("close", "review_funds", day).blocks.map((b: {error:string}) => b.error), [rankReason, rankReason]);
  await visit.readDailyMarket("close", false, "review_breadth", day);
  assert.equal(get.mock.callCount(), 2);
  assert.equal(Object.keys(localStorage).length, 0);
  now += 1;
  assert.equal(visit.peekDailyMarket("close", "review_breadth", day), undefined);
  await visit.readDailyMarket("close", false, "review_breadth", day);
  assert.equal(get.mock.callCount(), 3);
  for (const transient of ["网络超时", "来源没有可核验的 2026-11-18 收盘数据。"]) {
    error = transient;
    await visit.readDailyMarket("close", true, "review_breadth", day);
    assert.equal(visit.peekDailyMarket("close", "review_breadth", day), undefined);
    await visit.readDailyMarket("close", false, "review_breadth", day);
  }
  assert.equal(get.mock.callCount(), 7);
});
