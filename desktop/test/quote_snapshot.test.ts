import assert from "node:assert/strict";
import test from "node:test";
import { api } from "../src/verticals/finance/lib/api.ts";
import { backend, type FetchResult } from "../src/verticals/finance/lib/backend.ts";
import { mergePolledQuotes, quoteFailure, quoteSnapshotTime } from "../src/verticals/finance/lib/quoteSnapshot.ts";

test("轮询合并：这一轮问了却没返回的股票不留上一轮的旧价；没问的（休市市场）保留（审计 C5）", () => {
  const full = { A: { price: 10 }, B: { price: 20 }, HK1: { price: 300 } };
  assert.deepEqual(mergePolledQuotes(full, { A: { price: 11 } }, ["A", "B"]), { A: { price: 11 }, HK1: { price: 300 } }, "B 这轮没回来：显示「—」");
  assert.deepEqual(mergePolledQuotes(full, { A: { price: 11 }, B: { price: 21 } }, ["A", "B"]), { A: { price: 11 }, B: { price: 21 }, HK1: { price: 300 } });
  assert.deepEqual(mergePolledQuotes(full, { A: { price: 11 } }), { A: { price: 11 } }, "首次 / 手动刷新整体替换");
});

test("自动取数要求 fresh，时间跟随价格证据，不把缓存收到时间冒充源时间", async () => {
  const original = backend.fetch;
  const seen: unknown[] = [];
  const stamp = "2026-09-04T01:30:00Z";
  backend.fetch = async (endpoint, opts) => {
    seen.push({ endpoint, opts });
    return { cached: true, fetched_at: "2026-09-05T01:30:00Z", envelope: {
      fetched_at: "2026-09-05T01:30:00Z", evidence: [
        { record_key: "sh600519", field: "price", value: 100, period: "2026-09-04", fetched_at: stamp },
        { record_key: "sh600519", field: "quote_time", value: "20260904093000", period: "2026-09-04" },
      ],
    } } as FetchResult;
  };
  try {
    const quotes = await api.quote("600519", true);
    assert.equal(quotes["600519"]?.price, 100);
    assert.equal(quotes["600519"]?.fetched_at, stamp);
    assert.equal(quotes["600519"]?.quote_time, "20260904093000", "成交时间原样带下去，首页当日盈亏靠它认节假日");
    assert.equal(quoteSnapshotTime(quotes), Date.parse(stamp));
    assert.deepEqual(seen, [{ endpoint: "tx_quotes_batch", opts: { args: { codes: ["600519"] }, refresh: true } }]);
  } finally { backend.fetch = original; }
});

test("轮询用的逐只行情走 live_quotes 视图，不经现取接口；解析和现取的一样", async () => {
  const fetchWas = backend.fetch, liveWas = backend.liveQuotes;
  const stamp = "2026-09-04T01:30:00Z";
  const asked: string[][] = [];
  backend.fetch = async () => { throw new Error("轮询不该走现取接口"); };
  backend.liveQuotes = async (codes) => {
    asked.push(codes);
    return { evidence: [
      { record_key: "sh600519", field: "price", value: 100, period: "2026-09-04", fetched_at: stamp },
      { record_key: "sh600519", field: "turnover_amount", value: 2.5, period: "2026-09-04", fetched_at: stamp },
      { record_key: "sh600519", field: "quote_time", value: "20260904093000", period: "2026-09-04", fetched_at: stamp },
      { record_key: "hk00700", field: "price", value: 300, period: "2026-09-04", fetched_at: stamp },
    ] } as never;
  };
  try {
    const quotes = await api.liveQuote("600519, 00700.HK");
    assert.deepEqual(asked, [["600519", "hk00700"]]);
    assert.deepEqual([quotes["600519"]?.price, quotes["600519"]?.amount_yuan, quotes["600519"]?.fetched_at, quotes["600519"]?.quote_time], [100, 25000, stamp, "20260904093000"]);
    assert.deepEqual([quotes["00700.HK"]?.price, quotes["00700.HK"]?.market, quotes["00700.HK"]?.amount_yuan], [300, "HK", null]);
    assert.deepEqual(await api.liveQuote(""), {});
    assert.equal(asked.length, 1, "没有代码不发请求");
  } finally { backend.fetch = fetchWas; backend.liveQuotes = liveWas; }
});

test("混合市场显示最早快照；空值与缺时间不伪造新时间", () => {
  const old = { price: 10, fetched_at: "2026-09-03T12:00:00Z" };
  const fresh = { price: 20, fetched_at: "2026-09-04T12:00:00Z" };
  assert.equal(quoteSnapshotTime({ old, fresh }), Date.parse(old.fetched_at));
  assert.equal(quoteSnapshotTime({}), null);
  assert.equal(quoteSnapshotTime({ empty: { price: null, fetched_at: fresh.fetched_at } }), null);
  assert.equal(quoteSnapshotTime({ old, unknown: { price: 30 } }), null);
  assert.equal(quoteSnapshotTime({ bad: { price: 30, fetched_at: "bad" } }), null);
});

test("取数失败不把旧价留着当现价：手动刷新失败马上撤价并提示，轮询连续失败才撤（第四轮审计 C1）", () => {
  const prev = { A: { price: 10 }, B: { price: 20 }, HK1: { price: 300 } };
  const manual = quoteFailure(1);
  assert.ok(manual, "手动 / 首次取数第一次失败就要处理（自动取数关着时没有下一拍来纠正）");
  assert.deepEqual(manual.drop(prev), {});
  assert.match(manual.error, /行情获取失败/);
  assert.equal(quoteFailure(1, ["A", "B"]), null, "轮询第一次失败先不打扰");
  const polled = quoteFailure(2, ["A", "B"]);
  assert.ok(polled);
  assert.deepEqual(polled.drop(prev), { HK1: { price: 300 } }, "只撤这一轮问了的，休市市场的快照保留");
});
