import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import { collectReadings } from "../src/verticals/finance/review/feed/readings.ts";
import { EMPTY_READINGS, readingChange, type FeedReadings } from "../src/verticals/finance/review/readingRules.ts";

const component = "/src/verticals/finance/review/DayComparison.tsx";
const day = "2026-11-23";
const previousDay = "2026-11-20";
const readings: FeedReadings = {
  ...EMPTY_READINGS, day, previousDay,
  limitUp: 41, limitUpPrev: 40, limitDown: 0, limitDownPrev: 5,
  highest: 4, highestPrev: 3, brokenRate: .27, brokenRatePrev: .22,
  promotion12: .25, promotion12Prev: .30, moneyMedian: -.25, moneyMedianPrev: .75,
  amount: 1.55e12, amountCmp: 1.1e12, amountPrev: 1e12, deepLoss: 8, deepLossPrev: 0,
};
const props = { readings, day, live: false, loading: false, close() {} };
const rowText = (html: string) => [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].slice(1).map(match => textOf(match[1]!));

test("复盘前日对比按显著程度排序，八项各自标单位和阈值，沪深成交额只比较相同口径", async () => {
  await withRenderer(async r => {
    const { DayComparison, DayComparisonDialog } = await r.load(component);
    const entry = r.html(DayComparison, props);
    assert.equal(textOf(entry), "较前日变化 7");
    assert.match(entry, /aria-haspopup="dialog"/);
    const html = r.html(DayComparisonDialog, props);
    assert.match(textOf(html), /前一交易日 2026-11-20 所选交易日 2026-11-23 8 项可比，7 项显著变化 全部 8 重点 7/);
    assert.match(html, /aria-label="关闭较前日变化"/);
    assert.deepEqual(rowText(html), [
      "跌停 显著 5家 0家 −5家 阈值 5家",
      "最高连板 显著 3板 4板 +1板 阈值 1板",
      "炸板率 显著 22.00% 27.00% +5.0个百分点 阈值 5个百分点",
      "1进2 晋级率 显著 30.00% 25.00% −5.0个百分点 阈值 5个百分点",
      "昨涨停涨幅中位数 显著 0.75% -0.25% −1.00个百分点 阈值 1个百分点",
      "沪深成交额 显著 10,000亿 11,000亿 +10.0% 阈值 10%",
      "昨涨停跌幅 ≥ 5% 显著 0家 8家 +8家 阈值 8家",
      "涨停 40家 41家 +1家 阈值 8家",
    ]);
  });
});

test("前一日缺数、分母为零、无显著变化、盘中未定稿各自说明，换日不保留旧读数", async () => {
  await withRenderer(async r => {
    const { DayComparison, DayComparisonDialog } = await r.load(component);
    const show = (values: Partial<FeedReadings>, extra = {}) => textOf(r.html(DayComparisonDialog, {
      ...props, readings: { ...EMPTY_READINGS, day, ...values }, ...extra,
    }));
    assert.match(show({}, { loading: true }), /正在读取两个交易日的数据/);
    assert.match(show({ limitUp: 5 }), /数据不足，暂无可比指标.*涨停 — 5家 缺可比前值/);
    assert.match(show({ limitUpPrev: 0, limitUp: 0 }), /1 项可比，暂无显著变化.*涨停 0家 0家 0家/);
    const noBase = { ...EMPTY_READINGS, day, amountCmp: 1e12, amountPrev: 0 };
    assert.equal(readingChange("amount", noBase).delta, null);
    assert.match(show(noBase), /沪深成交额 0亿 10,000亿 前值为零/);
    assert.equal(textOf(r.html(DayComparison, { ...props, readings: noBase })), "较前日变化 —");
    assert.match(show(readings, { live: true }), /盘中未定稿.*7 项可比，6 项显著变化.*沪深成交额 10,000亿 — 盘中暂不比/);
    assert.doesNotMatch(show(readings, { day: previousDay }), /11,000亿|7 项显著变化/);
    assert.match(show({ promotion12: .2499, promotion12Prev: .20 }), /暂无显著变化.*↑ <5个百分点/);
    assert.match(show({ promotion12: .1999, promotion12Prev: .20 }), /暂无显著变化.*↓ <0\.1个百分点/);
  });
});

test("前日取紧邻的交易日，空行不向前借数，跳日的成交额和推算口径不混比", () => {
  const old = "2026-11-19";
  const market = { breadth: null, short: null, margin: null, valuation: null, flow: null, turnover: null, dragon: null };
  const series = [
    { date: old, values: { limit_up: 130, highest_board: 7, money_effect: 3 } },
    { date: previousDay, values: { limit_up: null, highest_board: 4, money_effect: null } },
    { date: day, values: { limit_up: 32, highest_board: 5, money_effect: 1 } },
  ];
  const src = {
    day, breadth: null, history: { series, context: { available: false } } as never,
    limits: [{ date: old, up: 130, down: 50 }, { date: previousDay, up: null, down: null }, { date: day, up: 32, down: 0 }],
  };
  const latest = { date: day, total: 1e12 }, stale = { date: old, total: 2e12 };
  const trend = { amountDate: day, lastAmount: latest.total, amounts: [stale, latest], indices: [] };
  const data = collectReadings({ ...src, R: { ...market, trend: trend as never } });
  assert.equal(data.previousDay, previousDay);
  assert.equal(data.highestPrev, 4);
  assert.deepEqual([data.amountPrev, data.limitDownPrev, data.limitUpPrev, data.moneyMedianPrev], [null, null, null, null]);
  const missing = collectReadings({ ...src, R: { ...market, trend: { ...trend, amountDate: old, amounts: [stale] } as never } });
  assert.equal(missing.amountCmp, null);
  const mixed = collectReadings({ ...src, R: { ...market, trend: null },
    history: { series: [{ ...series[1], origin: "tdx" }, series[2]] } as never });
  assert.equal(mixed.highestPrev, null);
});

test("收盘指标带沿用比较窗前值，盘中不把沪深盘中量和全天量比较，独立看板可自行归一", async () => {
  await withRenderer(async r => {
    const { MetricBand } = await r.load("/src/verticals/finance/review/blocks/MetricBand.tsx");
    const done = { state: "done" };
    const data = { day, breadth: null, parts: { breadth: done, trend: done, limits: done },
      R: { short: null, trend: { indices: [], amounts: [{ date: previousDay, total: 1e12 }, { date: day, total: 1.2e12 }],
        amountDate: day, lastAmount: 1.2e12, partial: false } } };
    const render = (extra = {}) => textOf(r.html(MetricBand, { data, ...extra }));
    const close = render({ readings });
    for (const key of ["amount", "limitUp", "limitDown", "highest", "brokenRate", "moneyMedian", "promotion12"] as const) {
      const { text } = readingChange(key, readings);
      assert.ok(close.includes(text), key + " ← " + close);
    }
    assert.doesNotMatch(render({ readings, live: true }), /\+10\.0%|\+20\.0%/);
    assert.doesNotMatch(render({ readings: { ...readings, amountPrev: null } }), /\+10\.0%|\+20\.0%/);
    assert.match(render(), /\+20\.0%/);
  });
});

test("涨停人数只打开同日期、同口径的全量名单，部分明细或跨日读数不给下钻", async () => {
  await withRenderer(async r => {
    const { DayComparisonDialog, dailyLimitRoster } = await r.load(component);
    const stocks = [{ code: "600001", name: "样本甲", boards: 3 }, { code: "600002", name: "样本乙", boards: 1 }];
    const pool = { date: day, dates: { zt: day }, zt: 2, completePoolCount: 2, stocks };
    const values = { ...props, readings: { ...readings, limitUp: 2 }, pool };
    const html = (extra = {}) => r.html(DayComparisonDialog, { ...values, ...extra });
    assert.match(html(), /aria-label="查看当日涨停名单 · 2家"/);
    assert.deepEqual(dailyLimitRoster(values).members, stocks);
    const ladder = { date: day, settled: true, ladder: { available: true, total_limit_up: 2, levels: stocks.map(s => ({ boards: s.boards, stocks: [s] })) } };
    assert.match(html({ pool: null, ladder }), /查看当日涨停名单/);
    for (const override of [
      { live: true }, { day: previousDay }, { pool: { ...pool, dates: { zt: previousDay } } },
      { pool: { ...pool, completePoolCount: null }, ladder },
      { pool: { ...pool, stocks: [stocks[0], stocks[0]] } },
      { pool: { ...pool, stocks: stocks.slice(0, 1) } },
      { pool: null, ladder: { ...ladder, settled: false } },
      { pool: null, ladder: { ...ladder, ladder: { ...ladder.ladder, levels: ladder.ladder.levels.slice(0, 1) } } },
    ]) assert.doesNotMatch(html(override), /查看当日涨停名单/);
  });
});
