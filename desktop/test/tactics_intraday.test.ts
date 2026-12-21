import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";

const root = "/src/verticals/finance/tactics/";
const days = ["2026-01-09", "2026-01-12"];
const settings = {
  start: days[0], end: days[1], capital: 200000, scales: [1, 1, .8, 1], cap: 55,
  target: 45, addCap: 65, add: true, review: 950, slots: 3,
};
const stock = { date: days[1], code: "600000", name: "样例", group: "试仓" };
const run = {
  settings, version: 2, kind: "live", run_id: "local",
  result: {
    version: "1.0", source: "模拟行情", asOf: "2026-01-12 10:45",
    summary: { ret: -1, dd: 2.45, final: 198000, entries: 1, avg: 35, fees: 12.31, missing: 1, contribution: { 试仓: -1 } },
    curve: [
      { date: days[0], equity: 202000, holdings: { "600000": 300 }, ret: 1, position_pct: 6 },
      { date: days[1], equity: 198000, holdings: { "600000": 1500 }, ret: -1.98, position_pct: 37 },
    ],
    trades: [{ ...stock, at: 951, buy: true, qty: 1200, remaining: 1500, price: 46.55, why: "确认增持" }],
    signals: [{ ...stock, at: 1045, rule: "底仓·弹性", budget: .14, theme: "高端制造", rank: 2, gap: 1.1, pct: 10.6, vsVwap: 2 }],
    decisions: [{ ...stock, at: 950, action: "晋级", reason: "回到均价上方" }],
    skips: [{ ...stock, rule: "底仓·弹性", why: "等待下一分钟" }],
    coverage: [{ date: days[1], checked: 38, signals: 1, missing: 1 }], warnings: ["缺少分钟"],
  },
};
const state = { version: 2, settings, last_run: { ...run, kind: "run" }, last_live: run, last_solo: null };

test("独立交易日范围、开关、分时区间与自动更新时段", async () => {
  await withRenderer(async r => {
    const { defaultIntraday, validRange, sessionOpen, IntradayControls } = await r.load(root+"IntradayMode.tsx");
    const large = Array.from({length: 251}, (_, i) => new Date(Date.UTC(2024, 7, i+1)).toISOString().slice(0,10));
    assert.equal(defaultIntraday(large).start, large.at(-20));
    assert.equal(defaultIntraday(days).slots, 3);
    assert.equal(validRange(days, settings), null);
    assert.match(validRange(large, { ...settings, start: large[0], end: large.at(-1) }), /250/);
    assert.match(validRange(days, { ...settings, start: "2026-01-10" }), /重选/);
    assert.match(validRange(days, { ...settings, scales: [0,0,0,0] }), /开启/);
    assert.equal(sessionOpen(new Date("2026-01-12T02:30Z")), true);
    assert.equal(sessionOpen(new Date("2026-01-12T04:00Z")), false);
    assert.equal(sessionOpen(new Date("2026-01-11T02:30Z")), false);
    const timing = textOf(r.html(IntradayControls, { settings, days, live: true }));
    assert.match(timing, /最新行情.*最多 3 只.*允许加仓.*晋级目标 45% 增持上限 65%.*09:50/);
    assert.match(timing, /试仓晋级 观察仓小加 重仓追加.*单边滑点 0.10%/);
    const masked = r.html(IntradayControls, { settings: { ...settings, add: false }, days, hide: true });
    assert.match(masked, /type="password"/);
    assert.doesNotMatch(textOf(masked), /200000|晋级目标/);
  });
});

test("四组打法支持仓位倍率和「单看这一组」，切换仓位后不显示旧组合贡献", async () => {
  await withRenderer(async r => {
    const { IntradayCards } = await r.load(root+"IntradayMode.tsx");
    const html = r.html(IntradayCards, { settings, state, canTest: true });
    assert.match(textOf(html), /乌江望月 · 盘中版 4 组竞争 3 个名额.*容量补涨.*试仓.*入选 1 次.*回流仓位倍率 80%.*早盘接力/);
    assert.equal(html.match(/aria-label="单看这一组 · /g)?.length, 4);
    assert.match(textOf(html), /组合收益贡献 -1.00 个百分点/);
    assert.equal(html.match(/role="checkbox"/g)?.length, 4);
    const next = r.html(IntradayCards, { settings: { ...settings, scales:[0,1,.9,1] }, state });
    assert.match(textOf(next), /3 组竞争 3 个名额/);
    assert.doesNotMatch(textOf(next), /组合内/);
  });
});

test("曲线联动当日入选、晋级、成交、未成交及行情缺口，隐私状态不绘制资金曲线", async () => {
  await withRenderer(async r => {
    const { IntradayReview, operation } = await r.load(root+"IntradayReview.tsx");
    const html = r.html(IntradayReview, { run, stale: true, hide: false });
    const snapshot = r.html(IntradayReview, { run: { ...run, result: { ...run.result,
      feed: {day: days[1], cutoff: 945, quotes: 5000, universe: 5100, minutes: 100, missing_minutes: 1},
      trades: [{ ...run.result.trades[0], addKind: "晋级" }],
    }}});
    assert.match(textOf(snapshot), /选股截至 2026-01-12 09:45.*有效报价 5000\/5100.*分时 100 只.*试仓晋级 1 次.*重仓追加 0 次/);
    assert.match(textOf(html), /规则 1.0.*配置 v2.*参数已变更.*截至 2026-01-12 10:45.*累计收益 -1.00%.*最大回撤 -2.45%.*198,000/);
    assert.match(textOf(html), /持有 1\/3.*1,500 股.*复核 38.*当日缺 1 份分时.*09:50 晋级.*回到均价上方.*09:51 加仓.*1,200 股 × 46.55.*10:45 入选.*预算 14.0%.*高端制造.*昨成交额行业第 2.*等待下一分钟/);
    assert.match(html, /aria-label="拖动查看交易日"/);
    const masked = r.html(IntradayReview, { run, hide:true });
    assert.doesNotMatch(masked, /拖动查看交易日|198,000|200,000|1,500|1,200|46.55|12.31|<polyline/);
    assert.match(textOf(masked), /••••/);
    const one = r.html(IntradayReview, { run: { ...run, result: { ...run.result, curve: run.result.curve.slice(1) } } });
    assert.doesNotMatch(one, /NaN|拖动查看交易日/);
    assert.equal(operation({ buy:false, remaining: 1200 }), "减仓");
    assert.equal(operation({ buy:false, remaining: 0 }), "清仓");
  });
});

test("嵌进模式页时一屏只说一遍「不构成投资建议」：盘中选股只写不会真实下单，免责交给页面底部的出处那一行", async () => {
  await withRenderer(async r => {
    const { IntradayMode } = await r.load(root+"IntradayMode.tsx");
    const props = { state: { data: state, error: null, refetch: () => undefined }, panel: null, active: false, hide: false, coverage: null,
      page: "run", select: () => undefined, prepareHistory: () => undefined, preparing: false };
    assert.match(textOf(r.html(IntradayMode, props)), /按规矩模拟，不会真实下单。历史统计不代表未来收益，不构成投资建议。/);
    const embedded = textOf(r.html(IntradayMode, { ...props, embedded: true }));
    assert.match(embedded, /按规矩模拟，不会真实下单。/);
    assert.doesNotMatch(embedded, /不构成投资建议/);
    const { IntradayToday, IntradayRecord } = await r.load("/src/verticals/finance/modes/ModeIntraday.tsx");
    for (const page of [IntradayToday, IntradayRecord]) {
      const text = textOf(r.html(page, {}));
      assert.equal(text.match(/不构成投资建议/g)?.length, 1, "一屏一遍");
      assert.match(text, /出自「乌江望月 · 盘中版」第 1 版/);
    }
  });
});
