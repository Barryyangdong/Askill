// 复盘页各块的口径写法：成交额停在前一天、海外指数只有最近一天、不含 ST、仅主板、收盘未封住、龙虎榜单日榜和多日榜分开。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ComponentType } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";

const F = "/src/verticals/finance";
const DAY = "2026-12-23";
type Client = ReturnType<Renderer["queryClient"]>;

async function routed(r: Renderer) {
  const { MemoryRouter } = await r.load("react-router-dom");
  return (View: unknown, props: object, client?: Client) =>
    r.html(() => createElement(MemoryRouter, null, createElement(View as ComponentType<any>, props)), {}, client ? { client } : undefined);
}

test("成交额停在前一天：写清截到哪天，不给和均值比的百分比；当天的照常", async () => {
  await withRenderer(async r => {
    const html = await routed(r);
    const { BackgroundCharts } = await r.load(`${F}/review/blocks/Background.tsx`);
    const { amountPhrase } = await r.load(`${F}/review/readingRules.ts`);
    const trend = (amountDate: string, vsMa20: number | null) => ({ indices: [], amounts: [{ date: amountDate, total: 24800 }], amountDate, lastAmount: 24800, ma20: 26000, ma60: 25000, vsMa20, vsMa60: null, partial: false, missing: [], date: amountDate });
    const render = (t: object) => textOf(html(BackgroundCharts, { page: { context: { review_date: DAY }, blocks: [] }, trend: t, margin: null, valuation: null, done: true, indicatorsDone: true, only: "amount" }));
    assert.match(render(trend("2026-12-22", null)), /12-22/);
    assert.doesNotMatch(render(trend("2026-12-22", null)), /比 20 日均量[高低]/);
    assert.equal(amountPhrase({ day: DAY, amountDate: "2026-12-22", volVsMa20: null }), "沪深两市成交额截到 12-22，当天的还没取到");
  });
});

test("海外指数：最近那天写取于几点；更早的日子说没有存，不拿今天的数顶", async () => {
  await withRenderer(async r => {
    const { GlobalSnapshot } = await r.load(`${F}/review/blocks/Background.tsx`);
    const indices = [{ key: "dji", name: "道琼斯", region: "美国", price: 43210, change_pct: 0.5, fetched_at: "2026-12-23T08:05:00Z", evidence_id: "e", note: null }];
    const now = textOf(r.html(GlobalSnapshot, { latest: true, indices, error: null, done: true }));
    assert.match(now, /道琼斯/);
    assert.match(now, /取于 .*16:05/);
    const past = textOf(r.html(GlobalSnapshot, { latest: false, indices, error: null, done: true }));
    assert.match(past, /海外指数只有最近一天的，这一天没有存/);
    assert.doesNotMatch(past, /道琼斯/);
  });
});

test("涨跌分布：不含 ST 的分布写明和页头家数的差在哪；全市场的不写", async () => {
  await withRenderer(async r => {
    const { BreadthCard } = await r.load(`${F}/review/blocks/BreadthCard.tsx`);
    const breadth = (scope: string) => ({ date: DAY, buckets: [{ key: 1, label: "涨 0~1%", count: 10 }], up: 10, down: 5, flat: 0, up5: 0, down5: 0, limitUp: 0, limitDown: 0, exchanges: [], amount: null, label: "", upShare: 0.6, scope, fromDailyBars: false });
    const text = (scope: string) => textOf(r.html(BreadthCard, { breadth: breadth(scope), page: null, done: true }));
    assert.match(text("ex_st"), /分布不含 ST，和页头的家数差在这里/);
    assert.doesNotMatch(text("all"), /不含 ST，和页头/);
    const { BREADTH_CALIBER } = await r.load(`${F}/shortline/BreadthPanel.tsx`);
    assert.match(BREADTH_CALIBER, /沪深北，不含 ST/);
  });
});

test("炸板池：收盘价就是涨停价的标「收盘未封住」；缺总市值、近一年封板率的格子悬停有原因", async () => {
  await withRenderer(async r => {
    const html = await routed(r);
    const { ReviewBrokenPool, brokenPoolQuery, closedAtLimit } = await r.load(`${F}/components/ReviewBrokenPool.tsx`);
    assert.equal(closedAtLimit({ close: 1.07, pct: 10.309, board: "10cm" }), true);
    assert.equal(closedAtLimit({ close: 1.06, pct: 9.278, board: "10cm" }), false, "差一分不算");
    assert.equal(closedAtLimit({ close: 12, pct: 20, board: "20cm" }), true);
    assert.equal(closedAtLimit({ close: 11, pct: 10, board: "20cm" }), false, "20cm 的票涨 10% 不是涨停价");
    assert.equal(closedAtLimit({ close: null, pct: 10, board: "10cm" }), false);
    const base = { sector: "钢铁", topic: "", stage: "first", turnover: 5, breaks: 2, first_seal: "09:40" };
    const client = r.queryClient();
    client.setQueryData(brokenPoolQuery.key(DAY), { date: DAY, gaps: [], rows: [
      { ...base, code: "601005", name: "重庆钢铁", board: "10cm", close: 1.07, pct: 10.309, total_cap: 9e9, year_seal_rate: 0.5 },
      { ...base, code: "600001", name: "样本股", board: "10cm", close: 10.5, pct: 5, total_cap: null, year_seal_rate: null, lacks: { total_cap: "东财这一行没给总市值", year_seal_rate: "近一年没有摸过涨停" } },
    ] });
    const out = html(ReviewBrokenPool, { day: DAY }, client);
    assert.equal(textOf(out).match(/收盘未封住/g)!.length, 2, "行内一处、口径说明一处");
    assert.match(textOf(out), /重庆钢铁\s+601005\s+收盘未封住/);
    assert.match(out, /title="东财这一行没给总市值"/);
    assert.match(out, /title="近一年没有摸过涨停"/);
    assert.match(textOf(out), /不含 ST/);
    assert.doesNotMatch(textOf(out), /腾讯/);
  });
});

test("打板指标常显当前范围；涨跌停家数写不含 ST；分时读的是这一分钟的成交", async () => {
  await withRenderer(async r => {
    const html = await routed(r);
    const { ReviewBoardMetrics } = await r.load(`${F}/components/ReviewBoardMetrics.tsx`);
    assert.match(html(ReviewBoardMetrics, { day: DAY }), /title="这一块按哪个范围统计[^"]*"[^>]*>仅主板</);
    const { ReviewLimitTrend, ReviewIndexIntraday, limitsQuery, minutesQuery, sessionTimes } = await r.load(`${F}/components/ReviewMarketCharts.tsx`);
    const limits = r.queryClient();
    limits.setQueryData(limitsQuery.key(DAY), [{ date: "2026-12-22", up: 40, down: 5 }, { date: DAY, up: 50, down: 3 }]);
    assert.match(html(ReviewLimitTrend, { day: DAY }, limits), /口径：[^"]*东财收盘涨停池和跌停池口径，不含 ST/);
    const client = r.queryClient();
    client.setQueryData(minutesQuery.key(DAY), { day: DAY, baseline: 3500, complete: true, points: sessionTimes.map(() => ({ price: 3510, amount: 2e9 })) });
    assert.match(textOf(html(ReviewIndexIntraday, { day: DAY }, client)), /这一分钟成交 20.00 亿/);
  });
});

test("封板质量按首封、末封分开写；看点写挑出几条；整体晋级率带分子分母", async () => {
  await withRenderer(async r => {
    const html = await routed(r);
    const { SealQualitySection, Ledger } = await r.load(`${F}/shortline/FactsPanels.tsx`);
    const seal = textOf(html(SealQualitySection, { sq: { available: true, total: 40, never_broken: 30, opening_seconds: 6, late_seal: 3 } }));
    assert.match(seal, /开盘秒板 6 家 （9:35 前首封）/);
    assert.match(seal, /14:30 后才最终封住 3 家 （末次封板时间）/);
    const e = { code: "600001", name: "样本股", tag: "炸板", text: "炸板", detail: "" };
    const ledger = textOf(html(Ledger, { el: { available: true, loss_events: [e, { ...e, code: "600002" }], split_events: [], gain_events: [] } }));
    assert.match(ledger, /挑出 2 条/);
    assert.doesNotMatch(ledger, /\d 起/);
    const { PromotionCard } = await r.load(`${F}/shortline/EmotionCards.tsx`);
    assert.match(textOf(html(PromotionCard, { pr: { available: true, overall: { base: 32, promoted: 8, rate: 0.25 }, tiers: {} } })), /25(\.0)?% 整体晋级率 8\/32/);
  });
});

const flows = (net: number | null) => ({ buy: net, sell: 0, net, turnover: net });
const dragonRow = (symbol: string, name: string, span: number | null, net: number) => ({ symbol, name, board: "SH", pct: 3, span, reason: "日涨幅偏离值达到 7%", amount: 1e9, seat_complete: true,
  total: flows(net), hot: { ...flows(net), seats: [{ name: "席位", net, buy: net, sell: 0 }] }, institution: { ...flows(net), seats: [{ name: "机构专用", net, buy: net, sell: 0 }] } });

test("龙虎榜明细：多日榜排在单日榜后面另成一段、不占名次，三日和其他多日都标出来", async () => {
  await withRenderer(async r => {
    const html = await routed(r);
    const { ReviewDragon, dragonQuery } = await r.load(`${F}/components/ReviewDragon.tsx`);
    const client = r.queryClient();
    client.setQueryData(dragonQuery.key(DAY), { date: DAY, estimates: [], gaps: [], source: "东方财富",
      rows: [dragonRow("600003", "三日股", 3, 9e8), dragonRow("600009", "多日股", null, 8e8), dragonRow("600001", "单日大", 1, 2e8), dragonRow("600002", "单日小", 1, 1e8)] });
    const text = textOf(html(ReviewDragon, { day: DAY, only: "seats" }, client));
    const at = (s: string) => { const i = text.indexOf(s); assert.ok(i >= 0, s); return i; };
    const order = ["单日大", "单日小", "多日累计上榜 · 几天合计，不和单日的比名次", "三日股", "多日股"].map(at);
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.match(text, /1 单日大/);
    assert.match(text, /— 三日股.*三日累计/);
    assert.match(text, /— 多日股.*多日累计/);
  });
});

test("龙虎榜趋势：净买入居前用单日榜名次，多日的另列；较前一日净额只写差额，成交额有百分比才括注", async () => {
  await withRenderer(async r => {
    const html = await routed(r);
    const { ReviewDragon, dragonQuery, trendQuery, changeText } = await r.load(`${F}/components/ReviewDragon.tsx`);
    assert.equal(changeText({ diff_yi: -12.5, pct: -30 }, "net"), "−12.5 亿", "净额不写百分比");
    assert.equal(changeText({ diff_yi: 3.2, pct: 4 }, "turnover"), "+3.2 亿（+4.00%）");
    assert.equal(changeText({ diff_yi: 3.2, pct: null }, "turnover"), "+3.2 亿");
    assert.equal(changeText({ diff_yi: null, pct: null }, "turnover"), "—");
    assert.equal(changeText(undefined, "net"), "—");
    const net = (symbol: string, name: string, value: number, span: number | null, span_label: string) => ({ symbol, name, board: "SH", pct: 2, span, span_label, reason: "原因", net: value });
    const client = r.queryClient();
    client.setQueryData(dragonQuery.key(DAY), { date: DAY, rows: [], estimates: [], gaps: [], source: "东方财富",
      net_rank: { buy: [net("600000", "浦发银行", 1.2e8, 1, "单日")], sell: [net("600004", "白云机场", -5e7, 1, "单日")], multi_day: [net("600009", "上海机场", 9e8, null, "多日累计")] } });
    const cell = { turnover: { diff_yi: 3.2, pct: 4 }, net: { diff_yi: -1.5, pct: null } };
    const point = { turnover: 9e9, net: -1e8 };
    client.setQueryData(trendQuery.key(DAY), { date: DAY, gaps: [], source: "东方财富", estimates: [], notes: ["总榜净额按单日榜逐股加总。"],
      change: { prev_date: "2026-12-22", total: cell, hot: cell, institution: cell },
      series: [{ date: "2026-12-22", total: point, hot: point, institution: point }, { date: DAY, total: point, hot: point, institution: point }] });
    const out = html(ReviewDragon, { day: DAY, only: "trend" }, client), text = textOf(out);
    assert.match(text, /净买入居前 · 单日榜 浦发银行/);
    assert.match(text, /净卖出居前 · 单日榜 白云机场/);
    assert.match(text, /只在多日榜上榜的 1 只 · 几天合计，不排进上面的名次 上海机场 600009 原因 · 多日累计/, "原因里没写明是几天的，标出多日累计");
    assert.match(text, /较前一交易日 (−1.5 亿|\+3.2 亿（\+4.00%）)/);
    assert.match(out, /data-stock-link="600000"/);
  });
});

test("历史涨跌分布：没写分布范围的旧存档作废重取；东财顶上的分布半小时后再看一次", async t => {
  const box: Record<string, string> = {};
  const storage = { getItem: (k: string) => box[k] ?? null, setItem: (k: string, v: string) => { box[k] = v; }, removeItem: (k: string) => { delete box[k]; }, key: (i: number) => Object.keys(box)[i] ?? null, get length() { return Object.keys(box).length; } };
  await withRenderer(async r => {
    const { historicalBreadthQuery: q } = await r.load(`${F}/lib/historicalBreadth.ts`);
    const { backend } = await r.load(`${F}/lib/backend.ts`);
    const { queryClient } = await r.load(`${F}/lib/query/client.ts`);
    const old = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: storage, sessionStorage: storage } });
    t.after(() => old ? Object.defineProperty(globalThis, "window", old) : Reflect.deleteProperty(globalThis, "window"));
    let scope: string | undefined, now = Date.parse("2026-12-24T17:00:00+08:00");
    t.mock.method(Date, "now", () => now);
    const get = t.mock.method(backend, "fetch", async () => ({ envelope: { status: "ok", missing: [], extra: { date: DAY, ...(scope && { distribution_scope: scope }) },
      evidence: Array.from({ length: 23 }, (_, i) => ({ field: "market_dist_count", value: 1, record_key: `dist|${i - 11}`, note: "档", period: DAY })) } }));
    // 清掉内存里的一份 = 刷新页面，只剩本机存的
    await q.read(DAY);
    queryClient.clear();
    assert.equal(q.peek(DAY), undefined, "旧口径的不认");
    scope = "ex_st";
    await q.read(DAY);
    queryClient.clear();
    assert.equal(q.peek(DAY)?.scope, "ex_st");
    await q.read(DAY);
    assert.equal(get.mock.callCount(), 2);
    now += 31 * 60_000;
    await q.read(DAY);
    assert.equal(get.mock.callCount(), 3);
  });
});
