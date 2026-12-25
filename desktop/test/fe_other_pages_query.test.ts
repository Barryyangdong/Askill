// 个股、今日速览、我的股票、游资选手、设置这几页换到统一查询层以后的行为：
// 有缓存时首帧就有数；独立的读数同时发出；个人数据只在内存、不进浏览器存储。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

type Call = { url: string; resolve: (body: unknown) => void };

/** 把 fetch 换成挂起的假接口：记下每个请求，测试决定什么时候回 */
function stubFetch() {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => new Promise<Response>(done => {
    calls.push({ url: String(input), resolve: body => done(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })) });
  })) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

/** 浏览器存储的替身：谁往里写都记下来 */
function stubStorage() {
  const writes: string[] = [];
  const store = (name: string) => {
    const map = new Map<string, string>();
    return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { writes.push(`${name}:${k}`); map.set(k, v); }, removeItem: (k: string) => { map.delete(k); }, clear: () => map.clear(), key: () => null, get length() { return map.size; } };
  };
  const g = globalThis as Record<string, unknown>;
  const saved = { localStorage: g.localStorage, sessionStorage: g.sessionStorage, indexedDB: g.indexedDB };
  Object.defineProperty(g, "localStorage", { value: store("local"), configurable: true, writable: true });
  Object.defineProperty(g, "sessionStorage", { value: store("session"), configurable: true, writable: true });
  Object.defineProperty(g, "indexedDB", { value: { open: (name: string) => { writes.push(`idb:${name}`); throw new Error("测试里不开 IndexedDB"); } }, configurable: true, writable: true });
  return { writes, restore: () => { for (const [k, v] of Object.entries(saved)) Object.defineProperty(g, k, { value: v, configurable: true, writable: true }); } };
}

const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

test("首帧：查询层里有这只票的财报前瞻就直接画出来，不先转圈", async () => {
  await withRenderer(async r => {
    const { EarningsBriefCard } = await r.load("/src/verticals/finance/components/EarningsBriefCard.tsx");
    const { earningsQuery } = await r.load("/src/verticals/finance/lib/stockQueries.ts");
    const empty = textOf(r.html(EarningsBriefCard, { symbol: "600519", onData: () => {} }));
    assert.doesNotMatch(empty, /2026年三季报/, "没有缓存时还没数");
    const client = r.queryClient();
    client.setQueryData(earningsQuery.key("600519"), {
      symbol: "600519", market: "CN",
      upcoming: { period: "2026-09-30", label: "2026年三季报", date: "2026-10-31", days: 23, note: "东财预约披露日" },
      consensus: null, forecast: null, history: [], reaction: null,
      intraday: false, fetched_at: "2026-10-08T08:00:00Z", cached: false, generated_at: "", gaps: [], sources: [],
    });
    const cached = textOf(r.html(EarningsBriefCard, { symbol: "600519", onData: () => {} }, { client }));
    assert.match(cached, /2026年三季报/);
    assert.match(cached, /2026-10-31/);
    // 换一只票不拿上一只的结果顶着
    assert.doesNotMatch(textOf(r.html(EarningsBriefCard, { symbol: "000001", onData: () => {} }, { client })), /2026年三季报/);
  });
});

const calendarValue = (extra: object = {}) => ({ window: { days: 30, from: "2026-12-09", to: "2027-01-08" }, generated_at: "2026-12-09T02:00:00.000Z", symbols: [], events: [], overdue: [], gaps: [], ...extra });
const calendarPage = async (r: any) => {
  const { Calendar } = await r.load("/src/verticals/finance/pages/Calendar.tsx");
  const { calendarQuery } = await r.load("/src/verticals/finance/lib/query/personal.ts");
  const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
  const { MemoryRouter } = await r.load("react-router-dom");
  return { calendarQuery, page: () => createElement(MemoryRouter, null, createElement(AiPageProvider, null, createElement(Calendar))) };
};

test("首帧：日历页和侧栏、今日速览同一个查询，取过的直接摆；日历只存在 own 键下", async () => {
  await withRenderer(async r => {
    const { page, calendarQuery } = await calendarPage(r);
    assert.equal(calendarQuery(30).queryKey[0], "own", "日历带着持仓公司的事件，归个人数据");
    const client = r.queryClient();
    client.setQueryData(calendarQuery(30).queryKey, calendarValue());
    const text = textOf(r.html(page, {}, { client }));
    assert.match(text, /12-09 至 01-08/); // 页头状态标上的日期范围（完整日期在点开的详情里）
    assert.doesNotMatch(text, /更新中|正在取数/);
  });
});

test("日历有的来源还在后台取：标「更新中」，照样列出哪些正在取", async () => {
  await withRenderer(async r => {
    const { page, calendarQuery } = await calendarPage(r);
    const client = r.queryClient();
    client.setQueryData(calendarQuery(30).queryKey, calendarValue({ stale: true, gaps: ["还有 2 只股票的预约披露、解禁、分红正在取,取到就补上"] }));
    const text = textOf(r.html(page, {}, { client }));
    assert.match(text, /更新中/);
    assert.match(text, /还有 2 只股票的预约披露、解禁、分红正在取/);
    assert.match(text, /这些来源正在取、没取到或没有来源/);
  });
});

test("日历的取法：没补齐就过几秒再取；重新取数以后只认那一刻之后的，补齐就停", async () => {
  await withRenderer(async r => {
    const { calendarQuery } = await r.load("/src/verticals/finance/lib/query/personal.ts");
    const { forceFetch } = await r.load("/src/verticals/finance/lib/query/cached.ts");
    const client = r.queryClient() as any;
    const urls: string[] = [];
    const replies = [calendarValue(), calendarValue({ stale: true, generated_at: "T1" }), calendarValue({ stale: true, generated_at: "T2" }), calendarValue(), calendarValue()];
    const old = globalThis.fetch;
    globalThis.fetch = (async (url: unknown) => { urls.push(String(url).replace(/^.*\/view/, "")); return new Response(JSON.stringify(replies.shift()), { headers: { "content-type": "application/json" } }); }) as typeof fetch;
    try {
      const q = () => calendarQuery(30);
      const wait = () => q().refetchInterval(client.getQueryCache().find({ queryKey: q().queryKey }));
      const again = () => client.fetchQuery({ ...q(), staleTime: 0 });
      await again();
      assert.equal(wait(), false);
      await forceFetch(client, q());
      assert.equal(wait(), 3_000);
      await again();
      assert.equal(wait(), 6_000);
      await again();
      assert.equal(wait(), false);
      await again();
      assert.deepEqual(urls, ["/calendar?days=30", "/calendar?days=30&refresh=1", "/calendar?days=30&since=T1", "/calendar?days=30&since=T1", "/calendar?days=30"]);
    } finally { globalThis.fetch = old; client.clear(); }
  });
});

test("并发：个股页预取的行情、K 线、短线档案同时发出，谁也不等谁；只取公开读数", async () => {
  await withRenderer(async r => {
    const { prefetchStockPage } = await r.load("/src/verticals/finance/components/StockPage.tsx");
    const fake = stubFetch();
    try {
      const client = r.queryClient();
      prefetchStockPage(client, "600519");
      await tick();
      const urls = fake.calls.map(c => c.url);
      assert.ok(urls.some(u => /\/api\/fetch$/.test(u)), "行情：" + urls.join(" | "));
      assert.ok(urls.some(u => /\/tool\/kline/.test(u)), "K 线：" + urls.join(" | "));
      assert.ok(urls.some(u => /stock_shortline/.test(u)), "短线档案：" + urls.join(" | "));
      assert.ok(!urls.some(u => /ledger|holdings|portfolio|journal|watchlist/.test(u)), "不预取个人数据：" + urls.join(" | "));
      for (const c of fake.calls) c.resolve({});
      await tick();
      client.clear();
    } finally { fake.restore(); }
  });
});

test("并发：今日速览预取当天快讯；不带任何个人读数", async () => {
  await withRenderer(async r => {
    const { prefetchCompanion } = await r.load("/src/verticals/finance/pages/Companion.tsx");
    const fake = stubFetch();
    try {
      const client = r.queryClient();
      prefetchCompanion(client);
      await tick();
      const urls = fake.calls.map(c => c.url);
      assert.ok(urls.length >= 1, "至少取当天快讯");
      assert.ok(!urls.some(u => /ledger|holdings|portfolio|journal|watchlist|calendar|notify/.test(u)), "不预取个人数据：" + urls.join(" | "));
      for (const c of fake.calls) c.resolve({});
      await tick();
      client.clear();
    } finally { fake.restore(); }
  });
});

test("并发：个股消息栏目的近几日按交易日历定，不等短线档案回来", async () => {
  await withRenderer(async r => {
  const { flashDays } = await r.load("/src/verticals/finance/stock/StockNews.tsx");
  const dates = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09"];
  assert.deepEqual(flashDays(dates, "2026-12-09", undefined), ["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09"]);
  assert.deepEqual(flashDays(dates, "2026-12-07", undefined), ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07"], "看往日时不取那天之后的");
  assert.deepEqual(flashDays([], undefined, ["2026-12-08", "2026-12-09"]), ["2026-12-08", "2026-12-09"], "日历没取到才退回档案的窗口");
  });
});

test("个人数据只在内存：台账、持仓、组合取过以后浏览器存储里没有它们；写操作把个人缓存标旧", async () => {
  await withRenderer(async r => {
    const storage = stubStorage();
    const fake = stubFetch();
    try {
      const { ledgerQuery, holdingsQuery, readLedger } = await r.load("/src/verticals/finance/lib/query/personal.ts");
      const { markPersonalStale } = await r.load("/src/verticals/finance/lib/query/client.ts");
      const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
      assert.equal(ledgerQuery.queryKey[0], "own");
      assert.equal(holdingsQuery("average").queryKey[0], "own");
      const client = r.queryClient();
      const ledger = readLedger(client);
      const held = client.fetchQuery(holdingsQuery("average"));
      await tick();
      assert.equal(fake.calls.length, 2, "台账和持仓同时取");
      for (const c of fake.calls) c.resolve({ kinds: {}, holdings: [{ symbol: "600519", qty: 100, cost: 1500 }] });
      await Promise.all([ledger, held]);
      await tick();
      assert.ok(client.getQueryData(ledgerQuery.queryKey), "内存里有");
      assert.deepEqual(storage.writes, [], "没有写进 localStorage / sessionStorage / IndexedDB");

      markPersonalStale(client, "/ledger/watchlist");
      assert.equal(client.getQueryState(ledgerQuery.queryKey)?.isInvalidated, true, "改了台账，下次读重新取");
      client.setQueryData(queryKeys.market.stock("quote", "600519"), { price: 1 });
      markPersonalStale(client, "/ledger/watchlist");
      assert.equal(client.getQueryState(queryKeys.market.stock("quote", "600519"))?.isInvalidated, false, "公开读数不受影响");

      client.clear();
    } finally { fake.restore(); storage.restore(); }
  });
});
