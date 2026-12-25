import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createElement } from "react";
import { QueryClient } from "@tanstack/react-query";

import {
  INTENT_MS, PREFETCH_GAP_MS, coolPage, prefetchNeighbors, prefetchPage, registerNeighbors, registerPagePrefetch, resetPagePrefetch, warmPage,
} from "../src/verticals/finance/lib/pagePrefetch.ts";
import { loadRouteCode } from "../src/verticals/finance/lib/routePrefetch.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const noCode = () => undefined;
const tick = () => new Promise(r => setTimeout(r, 0));

function counting(key: readonly unknown[]) {
  let calls = 0;
  return { get calls() { return calls; }, options: { queryKey: key, queryFn: async () => { calls += 1; return { ok: true }; } } };
}

test("悬停入口约 120ms 才预取；没停够就移开不取；取的时候顺带取那一页的代码", async () => {
  resetPagePrefetch();
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const client = new QueryClient();
    const market = counting(["mkt", "page", "shortline"]);
    registerPagePrefetch("/shortline", c => c.prefetchQuery(market.options));
    const code: string[] = [];
    const loadCode = (p: string) => { code.push(p); };
    warmPage(client, "/shortline", { loadCode });
    mock.timers.tick(INTENT_MS - 20);
    coolPage();
    mock.timers.tick(500);
    assert.equal(market.calls, 0, "划过去的不取");
    assert.deepEqual(code, []);
    warmPage(client, "/shortline?date=2026-12-08#x", { loadCode });
    mock.timers.tick(INTENT_MS);
    assert.deepEqual(code, ["/shortline"], "地址里的参数和锚点不影响认哪一页");
  } finally { mock.timers.reset(); }
  await tick();
});

test("同一页短时间内不重复预取；隔够了再取", async () => {
  resetPagePrefetch();
  const client = new QueryClient();
  let runs = 0;
  registerPagePrefetch("/shortline/themes", () => { runs += 1; });
  assert.equal(prefetchPage(client, "/shortline/themes", { now: 1_000, loadCode: noCode }), true);
  assert.equal(prefetchPage(client, "/shortline/themes", { now: 1_000 + PREFETCH_GAP_MS - 1, loadCode: noCode }), false);
  assert.equal(runs, 1);
  assert.equal(prefetchPage(client, "/shortline/themes", { now: 1_000 + PREFETCH_GAP_MS + 1, loadCode: noCode }), true);
  assert.equal(runs, 2);
});

test("标签页在后台、省流量模式不预取", () => {
  resetPagePrefetch();
  const client = new QueryClient();
  let runs = 0;
  registerPagePrefetch("/shortline", () => { runs += 1; });
  const g = globalThis as { document?: unknown };
  const before = g.document;
  g.document = { hidden: true };
  try {
    assert.equal(prefetchPage(client, "/shortline", { loadCode: noCode }), false);
  } finally { g.document = before; }
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { connection: { saveData: true } }, configurable: true });
  try {
    assert.equal(prefetchPage(client, "/shortline", { loadCode: noCode }), false);
  } finally { if (nav) Object.defineProperty(globalThis, "navigator", nav); }
  assert.equal(runs, 0);
});

test("只预取公开读数：个人台账、自选、模式这些查询被拦下，不发请求", async () => {
  resetPagePrefetch();
  const client = new QueryClient();
  const market = counting(["mkt", "view", "shortline_weekly"]);
  const own = counting(["own", "ledger"]);
  const app = counting(["app", "tactics-view"]);
  let refused = "";
  registerPagePrefetch("/my-stocks", async c => {
    await c.prefetchQuery(own.options);
    await c.prefetchQuery(app.options);
    await c.fetchQuery(own.options).catch((e: Error) => { refused = e.message; });
    await c.prefetchQuery(market.options);
  });
  prefetchPage(client, "/my-stocks", { loadCode: noCode });
  await tick(); await tick(); await tick();
  assert.equal(own.calls, 0);
  assert.equal(app.calls, 0);
  assert.equal(client.getQueryData(["own", "ledger"]), undefined, "个人数据不进缓存");
  assert.match(refused, /公开读数/);
  assert.equal(market.calls, 1);
});

test("进了复盘：空闲时顺手预取邻居页（不含自己）", () => {
  resetPagePrefetch();
  const client = new QueryClient();
  const hit: string[] = [];
  registerPagePrefetch("/shortline/themes", () => { hit.push("themes"); });
  registerPagePrefetch("/shortline/history", () => { hit.push("history"); });
  registerNeighbors("/shortline", ["/shortline/themes", "/shortline/history", "/shortline"]);
  let idles = 0;
  const next = prefetchNeighbors(client, "/shortline", { idle: cb => { idles += 1; cb(); }, loadCode: noCode });
  assert.deepEqual(next, ["/shortline/themes", "/shortline/history"]);
  assert.deepEqual(hit, ["themes", "history"]);
  assert.ok(idles >= 2, "每一页都等空闲再取");
  assert.deepEqual(prefetchNeighbors(client, "/settings", { idle: cb => cb(), loadCode: noCode }), []);
});

test("按地址取那一页的代码：匹配上的路由调它的 lazy()，没匹配上的不调", async () => {
  const calls: string[] = [];
  const routes = [{ children: [
    { path: "/shortline", lazy: async () => { calls.push("shortline"); } },
    { path: "/shortline/:tab", lazy: async () => { calls.push("tab"); } },
    { path: "/watch", lazy: async () => { calls.push("watch"); } },
  ] }];
  assert.equal(await loadRouteCode("/shortline/themes", routes), 1);
  assert.deepEqual(calls, ["tab"]);
  assert.equal(await loadRouteCode("/nowhere", routes), 0);
});

test("侧栏和页面用同一份查询：同时打开只请求一次，页面重读后侧栏显示新的", async () => {
  await withRenderer(async r => {
    const { tacticsApi } = await r.load("/src/verticals/finance/lib/tactics.ts");
    const { queryClient } = await r.load("/src/verticals/finance/lib/query/client.ts");
    const { tacticsViewQuery, ledgerQuery } = await r.load("/src/verticals/finance/lib/query/shared.ts");
    const { PanelDock } = await r.load("/src/verticals/finance/components/layout/SidebarDock.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const view = (name: string) => ({ modes: [{ id: "m1", name, version: 1, book: null, last_run: null }], tactics: [], presets: [], running: [] });
    let calls = 0;
    const original = tacticsApi.view;
    tacticsApi.view = async () => { calls += 1; await tick(); return view(calls === 1 ? "低吸模式" : "低吸模式二版"); };
    try {
      queryClient.clear();
      // 侧栏的 useQuery 和页面的 fetchQuery 同时发起
      await Promise.all([queryClient.prefetchQuery(tacticsViewQuery()), queryClient.fetchQuery({ ...tacticsViewQuery(), staleTime: 0 })]);
      assert.equal(calls, 1);
      const dock = () => textOf(r.html(() => createElement(MemoryRouter, null, createElement(PanelDock, { section: "模式", onPick: () => {} })), {}, { client: queryClient }));
      assert.match(dock(), /低吸模式/);
      // 页面写完重读：侧栏跟着换新
      await queryClient.fetchQuery({ ...tacticsViewQuery(), staleTime: 0 });
      assert.equal(calls, 2);
      assert.match(dock(), /低吸模式二版/);
      // 台账：工作台启动时读的那份就是侧栏「我的」显示的那份
      queryClient.setQueryData(ledgerQuery().queryKey, { records: { criterion: [{ id: "c1", statement: "放量过前高", status: "pending", symbol: "002058" }] }, issues: {}, kinds: {}, labels: { fields: {}, enums: {} } });
      const mine = textOf(r.html(() => createElement(MemoryRouter, null, createElement(PanelDock, { section: "我的", onPick: () => {} })), {}, { client: queryClient }));
      assert.match(mine, /观察中 1/);
      assert.match(mine, /放量过前高/);
    } finally { tacticsApi.view = original; queryClient.clear(); }
  });
});

test("复盘预取：先定默认复盘日，再取盘面那几组块和排题材线的前四天名单，queryKey 和页面一字不差", async () => {
  await withRenderer(async r => {
    const { backend } = await r.load("/src/verticals/finance/lib/backend.ts");
    const { queryClient } = await r.load("/src/verticals/finance/lib/query/client.ts");
    const { shortlinePageQuery } = await r.load("/src/verticals/finance/shortline/api.ts");
    const { prefetchReviewToday } = await r.load("/src/verticals/finance/lib/reviewPrefetch.ts");
    const day = "2026-12-08";
    const { useTradingDayStore } = await r.load("/src/verticals/finance/lib/tradingDay.ts");
    const before = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07"];
    const calendar = useTradingDayStore.getState().calendar;
    useTradingDayStore.setState({ calendar: { tradingDates: [...before, day], latest: day, verifiedFrom: before[0], phase: null } });
    const asked: string[] = [];
    const original = backend.page;
    backend.page = async (query: string, opts: { blockArgs?: Record<string, { date: string }> } = {}) => {
      const asks = opts.blockArgs?.ladder?.date;
      asked.push(asks && asks !== day ? `${query}:${asks}` : query);
      const ids = query === "shortline" ? ["emotion"] : Object.keys(opts.blockArgs ?? {});
      return { context: { review_date: day }, blocks: ids.map(id => ({ id, status: "ok", envelope: { extra: { result: { date: day } } } })) };
    };
    try {
      queryClient.clear();
      await prefetchReviewToday(queryClient);
      assert.deepEqual(asked.sort(), ["shortline", "shortline_cycle", "shortline_facts", "shortline_ladder", ...before.map(d => `shortline_ladder:${d}`), "shortline_themes"]);
      for (const [query, ids] of [["shortline_facts", ["facts"]], ["shortline_themes", ["themes", "firstboard"]], ["shortline_cycle", ["cycle"]], ["shortline_ladder", ["ladder"]]] as const) {
        assert.ok(queryClient.getQueryData(shortlinePageQuery.key({ query, ids: [...ids], date: day })), `${query} 进了页面会用的那个 key`);
      }
    } finally { backend.page = original; useTradingDayStore.setState({ calendar }); queryClient.clear(); }
  });
});
