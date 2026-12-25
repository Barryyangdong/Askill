// 个股抽屉页头的价：带着往日打开（翻到往日的复盘、题材页历史样本）时是那天的收盘价和涨跌幅，不再空着；
// 带的是最近一个交易日（复盘当天点开）时照常是报价。预取的档案要和抽屉要的是同一天的。
import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import { boardText, dayReading, limitGap, limitGapText, lookBackDay, quoteAfter, quoteSessionDay, reasonTags, usesLiveQuote } from "../src/verticals/finance/lib/stockPage.ts";

const BARS = [
  { date: "2026-12-22", close: 17.26 }, { date: "2026-12-23", close: 18.98 }, { date: "2026-12-24", close: 20.88 },
];

// 2026-12-24 周四、12-25 周五都是交易日
const CAL = { tradingDates: ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"], latest: "2026-12-25", phase: null };
const at = (hm: string, day = "2026-12-25") => new Date(`${day}T${hm}:00+08:00`);

test("报价此刻说的是哪个交易日：开盘前还是上一个交易日，09:00 起、盘中、收盘后是今天，周末是周五", () => {
  assert.equal(quoteSessionDay(CAL, at("05:10")), "2026-12-24", "开盘前看到的还是昨天的收盘");
  assert.equal(quoteSessionDay(CAL, at("09:05")), "2026-12-25", "竞价前后报价就不是昨天的了");
  assert.equal(quoteSessionDay(CAL, at("10:30")), "2026-12-25");
  assert.equal(quoteSessionDay(CAL, at("15:30")), "2026-12-25");
  assert.equal(quoteSessionDay(CAL, at("11:00", "2026-12-26")), "2026-12-25", "周六看到的是周五的收盘");
});

test("页头用报价还是那天的收盘：没带日子、带的就是报价说的那天用报价；更早的日子用收盘", () => {
  assert.equal(usesLiveQuote(undefined, "2026-12-24"), true);
  assert.equal(usesLiveQuote("2026-12-24", "2026-12-24"), true, "收盘后点开当天的复盘，报价就是那天的收盘");
  assert.equal(usesLiveQuote("2026-12-23", "2026-12-24"), false);
  // 盘中翻看昨天的复盘：报价已经是今天的，不拿它顶替昨天的收盘
  assert.equal(usesLiveQuote("2026-12-24", quoteSessionDay(CAL, at("10:30"))), false);
  assert.equal(usesLiveQuote("2026-12-24", quoteSessionDay(CAL, at("05:10"))), true);
  assert.equal(usesLiveQuote("2026-12-24", null), false, "日历没有的时候不冒充");
  // 报价自己带的日期更晚（日历没认出的开市日）也不用
  assert.equal(quoteAfter("20261225093500", "2026-12-24"), true);
  assert.equal(quoteAfter("20261224150003", "2026-12-24"), false);
  assert.equal(quoteAfter(null, "2026-12-24"), false);
  assert.equal(quoteAfter("20261225093500", undefined), false);
});

test("带着日子打开算不算回看：带的就是此刻这个交易日不算（盯盘带着今天、收盘后的复盘带着当天），更早的才算", () => {
  assert.equal(lookBackDay("2026-12-25", CAL, at("10:30")), undefined, "盘中从盯盘点开：看此刻，默认分时");
  assert.equal(lookBackDay("2026-12-24", CAL, at("10:30")), "2026-12-24", "盘中翻看昨天的复盘：回看昨天");
  assert.equal(lookBackDay("2026-12-25", CAL, at("20:00")), undefined, "收盘后点开当天的复盘");
  assert.equal(lookBackDay("2026-12-24", CAL, at("05:10")), undefined, "开盘前报价还是昨天的收盘");
  assert.equal(lookBackDay("2026-12-25", CAL, at("11:00", "2026-12-26")), undefined, "周六看周五");
  assert.equal(lookBackDay("2026-12-24", CAL, at("11:00", "2026-12-26")), "2026-12-24");
  assert.equal(lookBackDay("2026-12-28", CAL, at("10:30")), "2026-12-28", "还没到的日子原样交回，由页面说无效");
  assert.equal(lookBackDay(undefined, CAL, at("10:30")), undefined);
});

test("某一天的收盘读数：收盘价、前一根收盘、涨跌幅；日线里没有那天、第一根没有前收都写不出数", () => {
  const r = dayReading(BARS, "2026-12-24")!;
  assert.equal(r.close, 20.88);
  assert.equal(r.prev, 18.98);
  assert.equal(r.pct!.toFixed(2), "10.01");
  assert.deepEqual(dayReading(BARS, "2026-12-22"), { date: "2026-12-22", close: 17.26, prev: null, pct: null }, "第一根没有前收，只给收盘价");
  assert.equal(dayReading(BARS, "2026-11-03"), null, "更早没有日线");
  assert.equal(dayReading(BARS, "2026-12-25")!.date, "2026-12-24", "日线还没到那天：取之前最近的一根，日期照实给");
  assert.equal(dayReading(undefined, "2026-12-24"), null);
  assert.equal(dayReading(BARS, undefined), null);
});

test("抽屉页头：往日是那天的收盘价和涨跌幅，写明哪天收盘；那天在涨停池就标涨停和连板", async () => {
  await withRenderer(async (r) => {
    const { StockDrawerPrice } = await r.load("/src/verticals/finance/components/StockDrawerPrice.tsx");
    const past = textOf(r.html(StockDrawerPrice, { live: false, quote: null, day: "2026-12-23", past: dayReading(BARS, "2026-12-23"), pastLimitUp: true, boards: 2 }));
    assert.match(past, /18\.98/);
    assert.match(past, /\+9\.97%/);
    assert.match(past, /\+1\.72/);
    assert.match(past, /2026-12-23 收盘 · 前复权/);
    assert.match(past, /涨停/);
    assert.match(past, /2\s*板/);
    assert.doesNotMatch(past, /历史档案|换手|成交额/, "往日不摆今天的换手和成交额");
    const missing = textOf(r.html(StockDrawerPrice, { live: false, quote: null, day: "2026-06-01", past: null, boards: null }));
    assert.match(missing, /2026-06-01 · 这天的收盘价没取到/);
    const gap = textOf(r.html(StockDrawerPrice, { live: false, quote: null, day: "2026-12-25", past: dayReading(BARS, "2026-12-25"), boards: null }));
    assert.match(gap, /2026-12-24 收盘 · 前复权 日线里没有 12-25 这一天/, "用的是前一根就写明");
    const other = textOf(r.html(StockDrawerPrice, { live: false, quote: null, day: "2026-12-23", past: null, hasDaily: false, boards: null }));
    assert.match(other, /2026-12-23 · 下面的图画到这一天/, "港美股没有那份日线，不说成没取到");
    const waiting = r.html(StockDrawerPrice, { live: false, quote: null, day: "2026-12-23", past: null, pastLoading: true, boards: null });
    assert.match(waiting, /aria-label="读取中"/);
    assert.doesNotMatch(textOf(waiting), /没取到/, "还在取的时候不说没取到");
  });
});

test("抽屉页头：用报价时照旧是现价、涨跌和四格读数；报价没取到写明", async () => {
  await withRenderer(async (r) => {
    const { StockDrawerPrice } = await r.load("/src/verticals/finance/components/StockDrawerPrice.tsx");
    const q = { symbol: "002017", name: "东信和平", price: 20.88, last_close: 18.98, change_pct: 10.01, limit_up: 20.88, limit_down: 17.08,
      turnover_pct: 21.4, amount_yuan: 2.5e9, float_mcap_yi: 121.2, pe_ttm: 88.1 };
    const live = textOf(r.html(StockDrawerPrice, { live: true, quote: q, day: "2026-12-24", past: null, boards: 2 }));
    assert.match(live, /20\.88/);
    assert.match(live, /\+10\.01%/);
    assert.match(live, /换手.*成交额.*流通值.*市盈/);
    assert.match(live, /涨停/);
    assert.doesNotMatch(live, /收盘 · 前复权|历史档案/, "复盘当天点开不再写成历史档案");
    const none = textOf(r.html(StockDrawerPrice, { live: true, quote: null, quoteError: null, past: null, boards: null }));
    assert.match(none, /现价没取到/);
    const fresh = textOf(r.html(StockDrawerPrice, { live: true, quote: { ...q, name: "N新股", price: 54.3, change_pct: 186.1, limit_up: -1, limit_down: -1 }, day: "2026-12-24", past: null, boards: null }));
    assert.match(fresh, /54\.30/);
    assert.doesNotMatch(fresh, /涨停|跌停/, "上市头几天没有涨跌幅限制（源站给 -1）：不标涨停、跌停");
  });
});

test("预取的档案和抽屉要的是同一天的：股票名带着日子，悬停、按下、点击都按那天取", async () => {
  await withRenderer(async (r) => {
    const { prefetchStockCharts } = await r.load("/src/verticals/finance/lib/stockCharts.ts");
    const keys: string[] = [];
    const client = { prefetchQuery: (o: { queryKey: unknown[] }) => { keys.push(o.queryKey.slice(2, 5).join(":")); return Promise.resolve(); } };
    prefetchStockCharts(client, "002017", "2026-12-23");
    assert.ok(keys.includes("dossier:002017:2026-12-23"), `按那天取档案：${keys.join(" ")}`);
    assert.ok(!keys.includes("dossier:002017:latest"), "不再白取一份不带日子的");
    keys.length = 0;
    prefetchStockCharts(client, "002017");
    assert.ok(keys.includes("dossier:002017:latest"));
    // 盯盘的股票名带着今天：抽屉按此刻看，要的是不带日子的那份
    const { effectiveCalendar, useTradingDayStore } = await r.load("/src/verticals/finance/lib/tradingDay.ts");
    const now = quoteSessionDay(effectiveCalendar(useTradingDayStore.getState()))!;
    keys.length = 0;
    prefetchStockCharts(client, "002017", now);
    assert.ok(keys.includes("dossier:002017:latest"), `${now} 就是此刻这个交易日：${keys.join(" ")}`);
    const { StockLink } = await r.load("/src/verticals/finance/components/StockLink.tsx");
    const html = r.html(StockLink, { code: "002017", name: "东信和平", meta: { date: "2026-12-23" } });
    assert.match(html, /data-stock-link="002017"/);
    assert.match(html, /data-stock-day="2026-12-23"/, "按下去那次预取靠它知道是哪天");
    assert.doesNotMatch(r.html(StockLink, { code: "002017", name: "东信和平" }), /data-stock-day/);
  });
});

test("「12天6板」和连板数不是一回事：不一样时把连板数补在后面；涨停原因拆成一个个词", () => {
  assert.equal(boardText({ label: "12天6板", boards: 2 }), "12天6板（连 2 板）");
  assert.equal(boardText({ label: "3板", boards: 3 }), "3板");
  assert.equal(boardText({ label: "4天2板", boards: 1 }), "4天2板", "只有一板不用补");
  assert.equal(boardText({ label: null, boards: 2 }), "2板");
  assert.equal(boardText({ label: null, boards: null }), "涨停");
  assert.deepEqual(reasonTags({ reason: "机器人关节模组壳体+低空经济+创新基金", tags: [] }), ["机器人关节模组壳体", "低空经济", "创新基金"]);
  assert.deepEqual(reasonTags({ reason: "a+b", tags: ["CPO", "光模块", "CPO"] }), ["CPO", "光模块"], "有整理好的词就用它，去重");
  assert.deepEqual(reasonTags(null), []);
  assert.deepEqual(reasonTags({ reason: null, tags: [] }), []);
});

test("读数卡：封在涨停价、跌停价上直说「已涨停」「已跌停」，不写「距涨停 0.00%」", () => {
  assert.deepEqual(limitGapText(limitGap({ price: 20.88, limit_up: 20.88, limit_down: 17.08 })), { up: "已涨停", down: null });
  assert.deepEqual(limitGapText(limitGap({ price: 17.08, limit_up: 20.88, limit_down: 17.08 })), { up: null, down: "已跌停" });
  assert.deepEqual(limitGapText(limitGap({ price: 19, limit_up: 20.88, limit_down: 17.08 })), { up: null, down: null });
  assert.deepEqual(limitGapText({ up: null, down: null }), { up: null, down: null }, "取不到不乱写");
});
