/**
 * 再次打开不空等：第二次打开先摆浏览器记着的那份、再换成新取的；个人的东西不进浏览器存储。
 * 同一份东西不取两遍：近 10 天涨停分档并成一个请求，情绪历史只取一次。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryObserver, type QueryClient } from "@tanstack/react-query";

import { withRenderer, type Renderer } from "./helpers/render.ts";

class MemStorage {
  [k: string]: unknown;
  getItem(k: string) { return Object.hasOwn(this, k) ? String(this[k]) : null; }
  setItem(k: string, v: string) { this[k] = String(v); }
  removeItem(k: string) { delete this[k]; }
}
const F = "/src/verticals/finance";
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
function browser() {
  const localStorage = new MemStorage(), sessionStorage = new MemStorage();
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: { localStorage, sessionStorage, location: { pathname: "/", search: "", hash: "", href: "http://localhost/" }, addEventListener() {}, removeEventListener() {} } });
  return { localStorage, text: () => JSON.stringify(localStorage) + JSON.stringify(sessionStorage) };
}
/** 新开一次页面：内存是空的，浏览器存储还在。返回打开那一刻看到的，和取完以后看到的 */
async function visit(r: Renderer, options: object) {
  const observer = new QueryObserver(r.queryClient() as unknown as QueryClient, options as never);
  const first = observer.getCurrentResult().data as any;
  const off = observer.subscribe(() => {});
  await wait();
  const last = observer.getCurrentResult().data as any;
  off();
  return { first, last };
}

test("时点快照：第二次打开先有上次的快照再换新；自己写的验证条件和由它带出来的缺口不进浏览器，也不说成没写", () => withRenderer(async (r) => {
  const store = browser();
  const { intradayOptions, IntradayView } = await r.load(`${F}/shortline/IntradayTab.tsx`);
  const { backend } = await r.load(`${F}/lib/backend.ts`);
  const { beijingToday } = await r.load("/src/core/lib/beijingTime.ts");
  const { textOf } = await import("./helpers/render.ts");
  let n = 0;
  backend.shortlineIntraday = async () => ({ date: beijingToday(), today: true, trading_day: true, slots: [], auction: null, auction_reason: null, source: `第${++n}次`,
    checks: { set_date: "2026-12-10", items: [{ id: "c1", label: "我的条件甲", direction_label: "向上", reason: "私人理由", points: [] }] }, warnings: [], gaps: ["我的缺口"], basis_labels: {}, generated_at: "" });
  const a = await visit(r, intradayOptions(null));
  assert.deepEqual([a.first, a.last.source, a.last.checks.items.length], [undefined, "第1次", 1]);
  assert.doesNotMatch(store.text(), /我的条件甲|私人理由|我的缺口|2026-12-10/);
  const b = await visit(r, intradayOptions(null));
  assert.deepEqual([b.first.source, b.first.checks, b.first.gaps], ["第1次", null, []]);
  assert.deepEqual([b.last.source, b.last.checks.items.length], ["第2次", 1]);
  const { MemoryRouter } = await r.load("react-router-dom");
  const { createElement } = await import("react");
  const seen = textOf(r.html(() => createElement(MemoryRouter, null, createElement(IntradayView, { r: b.first, onCapture: null, capturing: false, captureMsg: null })), {}));
  assert.match(seen, /验证条件还没读到/);
  assert.doesNotMatch(seen, /没写验证条件/);
  assert.equal((await visit(r, intradayOptions("2026-12-09"))).first, undefined, "看别的日子不拿今天的顶");
}));

test("所属题材：第二次打开先有上次的；没有题材的不记", () => withRenderer(async (r) => {
  browser();
  const { themesQuery } = await r.load(`${F}/lib/stockCharts.ts`);
  const { backend } = await r.load(`${F}/lib/backend.ts`);
  backend.stockThemes = async (symbol: string) => ({ symbol, date: "2026-12-09", source: "x", themes: symbol === "600001" ? [{ name: "银行" }] : [] });
  assert.equal((await visit(r, themesQuery("600001"))).first, undefined);
  assert.equal((await visit(r, themesQuery("600001"))).first.themes[0].name, "银行");
  await visit(r, themesQuery("600002"));
  assert.equal((await visit(r, themesQuery("600002"))).first, undefined);
}));

test("快讯：第二次打开先有上次的；后台标了旧的、一条都没有的都不记；看别的日子不拿这天的顶", () => withRenderer(async (r) => {
  browser();
  const { newsDeskQuery } = await r.load(`${F}/news/queries.ts`);
  const { backend } = await r.load(`${F}/lib/backend.ts`);
  const day = "2026-12-09";
  let n = 0, extra: object = { stale: true };
  backend.newsDesk = async (q: { day: string }) => ({ day: q.day, items: [{ id: `第${++n}次` }], ...extra });
  const open = (d: string) => visit(r, newsDeskQuery.options(d));
  const ids = (d: any) => d?.items.map((x: any) => x.id);
  await open(day);
  extra = { items: [] };
  assert.equal((await open(day)).first, undefined);
  extra = {};
  const a = await open(day);
  assert.deepEqual([ids(a.first), ids(a.last)], [undefined, ["第3次"]]);
  assert.deepEqual(ids((await open(day)).first), ["第3次"]);
  assert.equal((await open("2026-12-08")).first, undefined);
}));

test("游资大厅：第二次打开先有上次的、当场再取一次；自己加的人那份名单不进浏览器", () => withRenderer(async (r) => {
  const store = browser();
  const { mentorHallQuery } = await r.load(`${F}/lib/query/shared.ts`);
  const { worldApi } = await r.load(`${F}/lib/mentorWorld.ts`);
  const { mentorApi } = await r.load(`${F}/lib/distillation.ts`);
  let n = 0;
  worldApi.hall = async () => ({ date: `第${++n}次`, mentors: [{ id: "a" }], table: [] });
  mentorApi.list = async () => [{ id: "mine", name: "我自己加的人" }];
  // 游资页自己发的那份「我加的人」：照页面登记的查询取一次
  const { Distillation } = await r.load(`${F}/pages/Distillation.tsx`);
  const { MemoryRouter } = await r.load("react-router-dom");
  const { createElement } = await import("react");
  const client = r.queryClient();
  client.setQueryData(mentorHallQuery.queryKey, { date: null, mentors: [], table: [] });
  r.html(() => createElement(MemoryRouter, null, createElement(Distillation)), {}, { client });
  const mine = (client as unknown as QueryClient).getQueryCache().find({ queryKey: ["kb", "mentor-load", "list"] });
  assert.match(JSON.stringify(await mine!.fetch()), /我自己加的人/);
  assert.doesNotMatch(store.text(), /我自己加的人/);
  assert.equal((await visit(r, mentorHallQuery)).first, undefined);
  const b = await visit(r, mentorHallQuery);
  assert.deepEqual([b.first.date, b.last.date], ["第1次", "第2次"], "几分钟内再开也重取：看法随时会多出来");
}));

test("涨停分档：近几天的并成一个请求，没存下的那天单独取；定稿的下次打开直接用、不再发请求", () => withRenderer(async (r) => {
  browser();
  const { dailyTiersQuery } = await r.load(`${F}/lib/dailyReviewData.ts`);
  const { backend } = await r.load(`${F}/lib/backend.ts`);
  const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
  const tiers = (date: string, final: boolean) => ({ date, total: 1, groups: [{ stocks: [{ symbol: "600001" }] }], gaps: [], generated_at: "", prev_dates: [], ...(final && { archive_final: true }) });
  const batches: string[][] = [], singles: string[] = [];
  backend.reviewTiersDays = async (d: string[]) => { batches.push(d); return { days: d.filter((x) => x !== days[3]).map((x) => tiers(x, true)) }; };
  backend.reviewTiers = async ({ date }: { date: string }) => { singles.push(date); return tiers(date, false); };
  const open = () => { const client = r.queryClient() as unknown as QueryClient; return Promise.all(days.map(async (d) => {
    const o = new QueryObserver(client, dailyTiersQuery.options(d)); const first = o.getCurrentResult().data as any; const off = o.subscribe(() => {}); await wait(40); const last = o.getCurrentResult().data as any; off(); return [first?.date, last?.date];
  })); };
  assert.deepEqual(await open(), days.map((d) => [undefined, d]));
  assert.deepEqual([batches, singles], [[days], [days[3]]]);
  assert.deepEqual((await open()).slice(0, 3), days.slice(0, 3).map((d) => [d, d]));
  assert.equal(batches.length, 1, "定稿的三天不再要");
  singles.length = 0;
  await dailyTiersQuery.read("2026-11-30");
  assert.deepEqual([batches.length, singles], [1, ["2026-11-30"]], "只要一天的直接取");
}));

test("情绪历史：指标带只要近 20 日那一份，不先取 5 日", () => withRenderer(async (r) => {
  const { useReviewHistory } = await r.load(`${F}/review/useReviewExtras.ts`);
  const client = r.queryClient();
  r.html(() => { useReviewHistory("2026-12-09"); return null; }, {}, { client });
  const asked = (client as unknown as QueryClient).getQueryCache().getAll().map((q) => q.queryKey.slice(0, 5));
  assert.deepEqual(asked, [["mkt", "view", "shortline_history", "2026-12-09", 20]]);
}));
