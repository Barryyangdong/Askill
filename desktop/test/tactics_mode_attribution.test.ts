import test from "node:test";
import assert from "node:assert/strict";
import { textOf, withRenderer } from "./helpers/render.ts";

const path = "/src/verticals/finance/tactics/";
const report = {
  header: { range: { end: "2026-05-04" } },
  capital: { pnl_matches: true, pnl: -100, tracked: { through: "2026-05-06", pnl: 200 } },
  strategies: [{ index: 0, name: "甲战法", version: 2, pnl: 300 }, { index: 1, name: "乙战法", version: null, pnl: -100 }],
  attribution: { closed_wins: 7, gross_profit: 1000, top_wins: [310, 220, 175, 110, 85].map((pnl, i) => ({
    name: "样本" + (i + 1), code: "000001", strategy_name: "甲战法", strategy: 0, sell_date: "2026-05-06", pnl,
  })) },
  position_impact: { slot_full: 2, crowded: 3, no_quota: 6, theme_full: 4, already_held: 9, no_open: 0 },
  mode: { max_holdings: 2 }, execution_stress: { avg_invested: 43.5 }, event_days: 4,
  curve: [300, -250, -250, 100].map((day_pnl, i) => ({ date: "2026-05-0" + (i + 1), day_pnl, holdings: i % 2 + 1 })),
  monthly_equity: [{ month: "2026-05", pnl: -100 }], samples: [],
};

test("模式贡献以跟踪截止为准，已平仓前五笔占正盈利合计，名额和额度支持定位", async () => {
  await withRenderer(async r => {
    const { ModeAttribution } = await r.load(path + "ModeAttribution.tsx");
    const html = r.html(ModeAttribution, { report });
    const text = textOf(html);
    assert.match(text, /90\.0% 前 5 笔占盈利总额.*盈利 7 笔.*1,000\.00 元/);
    assert.match(text, /样本1 甲战法 2026-05-06 \+310\.00.*样本5/);
    assert.match(text, /含持仓浮盈亏 · 截至 2026-05-06.*\+200\.00.*甲战法 v2 \+300\.00 \+150\.0%.*乙战法 预设 -100\.00 -50\.0%/);
    assert.match(text, /11 条因名额或额度受限/);
    assert.match(text, /区间内收盘 · 平均仓位 43\.5% · 名额用满 2 天/);
    assert.match(html, /aria-label="查看同轮被挤出的 3 条信号"/);
    assert.match(html, /aria-label="查看额度不足的 6 条信号"/);
    assert.doesNotMatch(html, /aria-label="查看暂停开仓/);
    assert.doesNotMatch(text, /未对平/);
  });
});

test("净亏损保留正负方向，净额为零或对账异常不显示贡献比例", async () => {
  await withRenderer(async r => {
    const { ModeAttribution } = await r.load(path + "ModeAttribution.tsx");
    const show = (net: number, gain: number | null) => textOf(r.html(ModeAttribution, {
      report: { ...report, capital: { pnl_matches: true, pnl: net }, strategies: [{ ...report.strategies[0], pnl: gain }, report.strategies[1]] },
    }));
    assert.match(show(-80, 20), /甲战法 v2 \+20\.00 \+25\.0%.*乙战法 预设 -100\.00 -125\.0%.*按净亏损绝对值计算/);
    assert.match(show(0, 100), /甲战法 v2 \+100\.00 —.*净盈亏为零/);
    assert.match(show(1, 100), /乙战法 预设 -100\.00 —.*战法与账户盈亏未对平/);
    assert.match(show(-100, null), /甲战法 v2 — —.*缺少完整盈亏/);
  });
});

test("旧报告按盈利日展示，缺失分项和不完整交易数据不填零，不拿样本第一页做全量统计", async () => {
  await withRenderer(async r => {
    const { ModeAttribution } = await r.load(path + "ModeAttribution.tsx");
    const show = (over: object) => textOf(r.html(ModeAttribution, { report: { ...report, attribution: undefined, ...over } }));
    const old = show({ position_impact: { slot_full: 2, crowded: 3 }, samples: [{ pnl: 99999, status: "counted" }] });
    assert.match(old, /75\.0% 最大单日占盈利总额.*盈利 2 日.*400\.00 元.*按账户净值变化 · 截至 2026-05-04/);
    assert.match(old, /— 条因名额或额度受限.*额度不足 —/);
    assert.doesNotMatch(old, /逐笔|99,999/);
    assert.match(show({ curve: [] }), /没有盈利月/);
    assert.doesNotMatch(show({ curve: [] }), /名额用满 0 天/);
    assert.match(show({ curve: [{ day_pnl: null }] }), /缺少完整的盈利记录/);
    assert.match(show({ attribution: { ...report.attribution, top_wins: [] } }), /缺少完整的盈利记录/);
    assert.match(show({ attribution: { closed_wins: 0, gross_profit: 0, top_wins: [] } }), /没有盈利的已平仓交易/);
  });
});

test("隐私模式隐藏报告、金额、战法名和图形", async () => {
  await withRenderer(async r => {
    const { ModeAttribution } = await r.load(path + "ModeAttribution.tsx");
    const { ModeReportView } = await r.load(path + "ModeReportView.tsx");
    assert.equal(r.html(ModeAttribution, { report, hide: true }), "");
    const text = textOf(r.html(ModeReportView, { record: { run_id: "r", report }, hide: true }));
    assert.match(text, /隐私模式已隐藏报告/);
    assert.doesNotMatch(text, /样本1|战法|\d/);
  });
});
