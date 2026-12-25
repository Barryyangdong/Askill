// 个股抽屉的走势：看过的票浏览器记着，再打开先画出来、同时去取新的（lib/stockCharts.ts）。
import assert from "node:assert/strict";
import { test } from "node:test";

class MemStorage {
  [k: string]: unknown;
  getItem(k: string) { return Object.hasOwn(this, k) ? String(this[k]) : null; }
  setItem(k: string, v: string) { this[k] = String(v); }
  removeItem(k: string) { delete this[k]; }
}
import { withRenderer, type Renderer } from "./helpers/render.ts";

/** 在测试渲染器里加载(要走 vite 的路径解析),浏览器的 localStorage 换成内存里的 */
async function load(r: Renderer) {
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: { ...(globalThis as { window?: object }).window, localStorage: new MemStorage(), location: { pathname: "/" } } });
  const { minuteQuery, dailyQuery } = await r.load("/src/verticals/finance/lib/stockCharts.ts");
  const { remembered } = await r.load("/src/verticals/finance/lib/query/lastSeen.ts");
  const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
  const { backend } = await r.load("/src/verticals/finance/lib/backend.ts");
  return { minuteQuery, dailyQuery, remembered, queryKeys, backend };
}

const minute = (symbol: string, fetched_at: string) => ({ symbol, source: "腾讯分时", date: "x", prev_close: 1, points: [{ time: "09:30", price: 1, avg: 1, main_net: null }], gaps: [], fetched_at });
const daily = (symbol: string, fetched_at: string) => ({ symbol, source: "腾讯日线", bars: [{ date: "2026-01-02", open: 1, high: 1, low: 1, close: 1, volume: 1 }], gaps: [], fetched_at });

test("分时只认今天取到的：今天的再打开先画出来，别的日子的不拿出来", () => withRenderer(async (r) => {
  const { minuteQuery, remembered, queryKeys } = await load(r);
  remembered(queryKeys.market.stock("minute", "600001")).save(minute("600001", new Date().toISOString()));
  assert.equal(minuteQuery("600001").initialData()?.points.length, 1);
  assert.ok(typeof minuteQuery("600001").initialDataUpdatedAt() === "number", "带着当初存下的时刻，查询库据此马上去取新的");
  remembered(queryKeys.market.stock("minute", "600002")).save(minute("600002", "2026-01-02T10:00:00+08:00"));
  assert.equal(minuteQuery("600002").initialData(), undefined);
}));

test("日 K 认 30 天内取到的", () => withRenderer(async (r) => {
  const { dailyQuery, remembered, queryKeys } = await load(r);
  remembered(queryKeys.market.stock("daily", "600003")).save(daily("600003", new Date(Date.now() - 5 * 86_400_000).toISOString()));
  assert.equal(dailyQuery("600003").initialData()?.bars.length, 1);
  remembered(queryKeys.market.stock("daily", "600004")).save(daily("600004", new Date(Date.now() - 40 * 86_400_000).toISOString()));
  assert.equal(dailyQuery("600004").initialData(), undefined);
}));

test("取到的存下来，存之前去掉 stale（记着的那份不该让页面再追着要）", () => withRenderer(async (r) => {
  const { minuteQuery, backend } = await load(r);
  const real = backend.stockMinute;
  (backend as { stockMinute: unknown }).stockMinute = async () => ({ ...minute("600005", new Date().toISOString()), stale: true });
  try {
    const got = await minuteQuery("600005").queryFn();
    assert.equal(got.stale, true, "这一次照样告诉页面是旧的");
    const kept = minuteQuery("600005");
    await new Promise((r) => setTimeout(r, 1_100));   // 绕过同一份 1 秒内共用读取
    assert.equal(kept.initialData()?.stale, undefined);
    assert.equal(kept.initialData()?.points.length, 1);
  } finally { (backend as { stockMinute: unknown }).stockMinute = real; }
}));
