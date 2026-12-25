import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import type { CalendarEvent } from "../src/verticals/finance/lib/calendar.ts";
import { buildOverview, holdPnlPct, inScope, limitMark, overviewAiContext, plansFromLedger, type OverviewInput } from "../src/verticals/finance/lib/myStocks.ts";

const ev = (symbol: string, date: string, kind: CalendarEvent["kind"] = "dividend"): CalendarEvent =>
  ({ date, kind, symbol, name: "", title: `${symbol} 事件`, detail: [], source: "s", fetched_at: null });

const input = (patch: Partial<OverviewInput> = {}): OverviewInput => ({
  watch: ["600036", "300750"],
  holdings: [{ symbol: "000001", name: "平安银行", shares: 1000, cost_total: 10000 }, { symbol: "600036", name: "招商银行", shares: 0, cost_total: 0 }],
  plans: [{ id: "c1", symbol: "300750", status: "pending", due: "2026-12-10", statement: "等放量" }, { id: "c2", symbol: "002594", status: "pending", due: "", statement: "看回踩" }, { id: "c3", symbol: "300750", status: "met", due: "2026-11-01", statement: "已命中" }],
  events: [ev("300750", "2026-12-20"), ev("300750", "2026-12-05", "lockup"), ev("300750", "2026-12-01"), ev("600036", "2026-12-06", "criterion")],
  quotes: { "000001": { name: "平安银行", price: 11.5, change_pct: 1.2 }, "300750": { name: "宁德时代", price: 200, change_pct: -0.5 } },
  quotesSettled: true,
  today: "2026-12-03",
  ...patch,
});

test("总览：自选、持有、观察条件合成一张表，股票为行，顺序是自选、只持有、只有计划", () => {
  const rows = buildOverview(input());
  assert.deepEqual(rows.map((r) => r.code), ["600036", "300750", "000001", "002594"]);
  const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
  assert.equal(byCode["600036"]!.held, false, "数量为 0 的不算持有");
  assert.equal(byCode["000001"]!.held, true);
  assert.equal(byCode["000001"]!.holdPct, 15, "(11.5×1000−10000)/10000");
  assert.equal(byCode["300750"]!.plans, 1, "只数观察中的计划");
  assert.equal(byCode["300750"]!.nextDue, "2026-12-10");
  assert.deepEqual(byCode["300750"]!.nextEvent, { date: "2026-12-05", label: "解禁", title: "300750 事件" }, "今天起最近的公司事件，过去的和台账事件不算");
  assert.equal(byCode["600036"]!.nextEvent, null, "台账里的判据不是公司事件");
});

test("总览：行情没取到写原因，不显示 0；还在取时不下结论", () => {
  const rows = buildOverview(input());
  const cmb = rows.find((r) => r.code === "600036")!;
  assert.equal(cmb.price, null);
  assert.equal(cmb.quoteNote, "没取到行情");
  const pending = buildOverview(input({ quotesSettled: false })).find((r) => r.code === "600036")!;
  assert.equal(pending.quoteNote, null);
  const held = buildOverview(input({ quotes: {} })).find((r) => r.code === "000001")!;
  assert.equal(held.holdPct, null);
  assert.match(held.holdNote!, /没取到行情/);
  assert.deepEqual(holdPnlPct({ symbol: "x", name: "", shares: 100, cost_total: -5 }, 10), { pct: null, note: "总成本 ≤ 0，比例算不出" });
  assert.equal(buildOverview(input({ quotes: { "000001": { price: 0, change_pct: 0 } } })).find((r) => r.code === "000001")!.price, null, "价格 0 当没取到");
});

test("涨停跌停：现价正好在涨跌停价上才标；竞价撮合的、没给涨跌停价的、没现价的都不标", () => {
  const q = (price: number | null, quote_time: string | null, limit_up: number | null = 11, limit_down: number | null = 9) => ({ price, change_pct: 0, limit_up, limit_down, quote_time });
  assert.equal(limitMark(q(11, "20261224150000")), "涨停");
  assert.equal(limitMark(q(9, "20261224103000")), "跌停");
  assert.equal(limitMark(q(10.99, "20261224150000")), null);
  assert.equal(limitMark(q(11, "20261225092003")), null, "09:25 前是撮合价，还会变");
  assert.equal(limitMark(q(11, "20261225092500")), "涨停");
  assert.equal(limitMark(q(11, null, null, null)), null);
  assert.equal(limitMark(q(null, "20261224150000")), null);
  assert.equal(limitMark(undefined), null);
  const rows = buildOverview(input({ quotes: { "300750": { name: "宁德时代", price: 240, change_pct: 20, limit_up: 240, limit_down: 160, quote_time: "20261224150000" } } }));
  assert.equal(rows.find((r) => r.code === "300750")!.limit, "涨停");
  assert.equal(rows.find((r) => r.code === "600036")!.limit, null);
});

test("总览：范围筛选", () => {
  const rows = buildOverview(input());
  assert.deepEqual(rows.filter((r) => inScope(r, "held")).map((r) => r.code), ["000001"]);
  assert.deepEqual(rows.filter((r) => inScope(r, "plan")).map((r) => r.code), ["300750", "002594"]);
  assert.deepEqual(rows.filter((r) => inScope(r, "event")).map((r) => r.code), ["300750"]);
});

test("总览给 AI：只因持仓才出现的股票整行不给，给出去的行也不带持有和盈亏", () => {
  const text = overviewAiContext(buildOverview(input()));
  assert.ok(!text.includes("000001") && !text.includes("平安银行"), "只在持仓里的不给");
  assert.ok(!/持有|盈亏|15%/.test(text.replace("持仓按规则不发给 AI", "")), "不带持有标记和盈亏");
  assert.match(text, /宁德时代\(300750\) 现价200 -0.5% 自选 观察条件1条，最近复核2026-12-10 近期解禁 2026-12-05/);
  assert.match(text, /002594/, "只有观察条件的可以给");
  assert.match(text, /600036\) 没取到行情/);
});

test("台账观察条件转成总览用的形", () => {
  assert.deepEqual(plansFromLedger([{ id: "a", symbol: "600519", status: "pending", due: "2026-12-01", statement: "s" }, { id: "b" }]),
    [{ id: "a", symbol: "600519", status: "pending", due: "2026-12-01", statement: "s" }]);
});

test("总览表：用户看得到股票、标记、原因和范围计数；空表给起步页", async () => {
  await withRenderer(async (r) => {
    const { OverviewTable, OverviewStart } = await r.load("/src/verticals/finance/components/MyStocksBoard.tsx");
    const rows = buildOverview(input());
    const sources = { holdings: null, plans: null, events: null, eventsLoading: false, quotes: null };
    const text = textOf(r.html(OverviewTable, { rows, sources, scope: "all", onScope: () => {}, onPlan: () => {} }));
    for (const s of ["全部 4", "持有 1", "有观察条件 2", "30 天内有事 1", "宁德时代", "自选", "持有", "+15.00%", "没取到行情", "1 条 · 12-10 复核", "12-05 解禁"]) assert.ok(text.includes(s), s);
    const failed = textOf(r.html(OverviewTable, { rows, sources: { ...sources, events: "超时" }, scope: "all", onScope: () => {}, onPlan: () => {} }));
    assert.match(failed, /近期事件没取到（超时），不代表没有事件/);
    assert.doesNotMatch(failed, /30 天内有事 \d/, "没取到就不写个数");
    // 日历、持仓还在读：不先写「0」，选中那一档也不说「没有股票」
    const none = rows.map((x) => ({ ...x, held: false, nextEvent: null }));
    const show = (scope: string, over: object, extra: object = {}) => textOf(r.html(OverviewTable, { rows: none, sources: { ...sources, ...over }, scope, onScope: () => {}, onPlan: () => {}, ...extra }));
    const waiting = show("event", { eventsLoading: true }, { holdingsLoading: true });
    assert.doesNotMatch(waiting, /(持有|30 天内有事) \d/);
    assert.match(waiting, /有观察条件 2/, "已经读到的照写");
    assert.match(waiting, /还在取，取到就列在这里/);
    assert.match(show("event", { events: "超时" }), /这一项没取到，看不出有哪几只/);
    assert.match(show("event", {}), /30 天内有事 0.*这个范围里没有股票/s, "读到了确实没有才这么说");
    const start = textOf(r.html(OverviewStart, { onAddWatch: () => {}, onAddHolding: () => {}, onAddPlan: () => {} }));
    for (const s of ["还没有关注的股票", "加自选", "记一笔 / 导入", "写观察条件"]) assert.ok(start.includes(s), s);
  });
});
