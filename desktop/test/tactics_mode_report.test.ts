// 模式报告页：渲染出来断言用户看得到的内容（头部、模式配置、资金、仓位影响、最大回撤起止、按月资金收益、各战法拆分、样本内外、样本去向、样本明细、对比上一次）。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import type { ModeReport, ModeRunRecord, ModeRunSummary, ModeSample, TacticStats } from "../src/verticals/finance/lib/tactics.ts";

const stats = (over: Partial<TacticStats> = {}): TacticStats => ({
  n: 373, win_rate: 43.7, profit_loss_ratio: 0.85, avg_return: -1.08, avg_return_ci90: [-1.7, -0.4], median_return: -0.8, avg_excess: -0.9,
  max_gain: 38.52, max_loss: -27.2, max_consecutive_losses: 10, covered_days: 92, total_days: 125, low_sample: false, low_sample_reason: null, ...over,
});
const sample = (over: Partial<ModeSample> = {}): ModeSample => ({
  event_date: "2026-06-03", code: "002156", name: "通富微电", strategy: 0, strategy_name: "首板", strategy_id: "preset:first_board", strategy_version: null,
  status: "counted", status_label: "计入统计", rank_in_strategy: 1, rank_value: 122.84, themes: null,
  buy_date: "2026-06-04", buy_price: 70.08, shares: 500, amount: 35049.12, position_pct: 17.52, sell_date: "2026-06-05", sell_price: 70.729, exit_reason: "断板卖出",
  return_pct: 0.82, excess_pct: 1.04, pnl: 288.61, holding: false, hold_days: 1, ...over,
});
const SAMPLES: ModeSample[] = [
  sample(),
  sample({ code: "600715", name: "文投控股", strategy: 1, strategy_name: "二板确认", strategy_id: "t2", strategy_version: 3, return_pct: -18.94, pnl: -3962.22, exit_reason: "断板卖出（跌停或停牌顺延 2 日）" }),
  sample({ code: "000530", name: "冰山冷热", status: "holding", status_label: "还在持有，没有了结", sell_date: null, sell_price: null, exit_reason: null, return_pct: null, pnl: null, holding: true, float_pnl: 690, float_return_pct: 2.41 }),
  sample({ code: "002242", name: "九阳股份", status: "no_open", status_label: "空仓未买（仓位档位为 0，或风控禁止开新仓）", buy_date: null, buy_price: null, shares: null, amount: null, position_pct: null, sell_date: null, sell_price: null, exit_reason: null, return_pct: null, excess_pct: null, pnl: null }),
  sample({ code: "=cmd", name: "坏名字,带逗号", status: "no_quota", status_label: "额度不足未买（仓位上限、预留、单票上限或现金不够买一手）", buy_date: null, buy_price: null, shares: null, amount: null, position_pct: null, sell_date: null, sell_price: null, exit_reason: null, return_pct: null, excess_pct: null, pnl: null }),
];
const side = (start: string, end: string, days: number, eq: number, n: number) => ({ start, end, trading_days: days, stats: stats({ n }), equity_return_pct: eq });
const REPORT: ModeReport = {
  header: {
    ran_at: "2026-12-03T21:33:23+09:00", data_as_of: "2026-12-03", range: { requested_start: "2026-06-03", requested_end: "2026-12-03", start: "2026-06-03", end: "2026-12-03" }, trading_days: 125,
    panel: { first: "2026-04-03", last: "2026-12-03", days: 164 }, missing_dates: [], pool_snapshot_days: { count: 8, first: "2026-11-23", note: "更早的日子取不回来。" },
    costs: { commission_bps: 2.5, slippage_pct: 0.1, ex_right: "adjust", note: "佣金按成交金额单边计。", capital: 200000 }, notes: ["回测起点之前只有 39 个面板日可以预热"],
  },
  mode: {}, rules_text: [],
  rules: [{ section: "战法 1", text: "首板：每只 2 成；一直启用" }, { section: "仓位档位", text: "涨停家数 ≥ 60 家 → 8 成；都不满足 → 6 成" }, { section: "风控 1", text: "账户当日盈亏 ≤ -3% → 接下来 2 个交易日不开新仓" }],
  stats: { ...stats(), holding: 5 },
  capital: {
    initial: 200000, final: 115209.58, total_return_pct: -42.4, pnl: -84790.42, realized_pnl: -85215.76, float_pnl: 425.34, pnl_matches: true,
    max_drawdown: { pct: 49.37, amount: 110664.88, peak_date: "2026-06-22", trough_date: "2026-11-27", recovered_date: null, peak_equity: 224151.1, trough_equity: 113486.22, note: "到区间结束还没有回到回撤前的高点" },
    flat_days: 27, flat_days_pct: 21.6, note: "复利总收益 = 区间最后一天的总资产 ÷ 初始资金 − 1",
  },
  position_impact: { slot_full: 0, crowded: 70, no_quota: 69, no_open: 180, theme_full: 1, already_held: 17, flat_days_pct: 21.6, risk_triggered: 16, theme_limit_days: 8, theme_note: "同题材上限只在有涨停原因快照的日子生效：区间 125 个交易日里有 8 个有快照", note: "" },
  curve: [
    { date: "2026-06-03", equity: 200000, cash: 200000, market_value: 0, position_pct: 0, holdings: 0, day_pnl: 0, day_return_pct: 0, drawdown_pct: 0, cap: 6, no_new: false, buys: 0, sells: 0 },
    { date: "2026-06-04", equity: 201200, cash: 165000, market_value: 36200, position_pct: 18, holdings: 1, day_pnl: 1200, day_return_pct: 0.6, drawdown_pct: 0, cap: 6, no_new: false, buys: 1, sells: 0 },
  ],
  monthly_equity: [{ month: "2026-06", end_equity: 219048.09, pnl: 19048.09, return_pct: 9.52 }, { month: "2026-07", end_equity: 180100.5, pnl: -38947.59, return_pct: -17.78 }],
  monthly: [{ month: "2026-06", n: 61, avg_return: 0.41, win_rate: 49.18, low_sample: false }],
  strategies: [
    { index: 0, name: "首板", label: "首板", id: "preset:first_board", version: null, n: 206, win_rate: 44.66, profit_loss_ratio: 0.89, avg_return: -0.75, stats: stats({ n: 206, win_rate: 44.66, profit_loss_ratio: 0.89, avg_return: -0.75 }), selected: 7246, top_ranked: 625, bought: 209, holding: 3, duplicates_removed: 0, pnl: -46003.99, timing_blocked_days: 0, rejected_conditions: [] },
    { index: 1, name: "二板确认", label: "二板确认", id: "t2", version: 3, n: 167, win_rate: 42.51, profit_loss_ratio: 0.8, avg_return: -1.49, stats: stats({ n: 167, win_rate: 42.51, profit_loss_ratio: 0.8, avg_return: -1.49 }), selected: 1044, top_ranked: 480, bought: 169, holding: 2, duplicates_removed: 4, pnl: -39211.77, timing_blocked_days: 3, rejected_conditions: [] },
  ],
  distribution: [{ lo: null, hi: -10, label: "< -10%", count: 30 }, { lo: 0, hi: 5, label: "0% ~ 5%", count: 120 }],
  split: { ratio: 0.3, split_date: "2026-10-14", in_sample: side("2026-06-03", "2026-10-13", 88, -35.18, 274), out_of_sample: side("2026-10-14", "2026-12-03", 37, -11.13, 99), note: "资金收益按切分日前后的总资产算，是同一个账户接着记的。" },
  funnel: {
    selected: 8290, sum: 8290, sum_matches: true, passed_before_rank: 8290, note: "各项相加等于选中数。",
    items: [{ id: "rank_cut", label: "排序后不在该战法每天前几只里", count: 7099 }, { id: "mode_cap", label: "超出模式每天候选上限", count: 440 }, { id: "no_open", label: "空仓未买（仓位档位为 0，或风控禁止开新仓）", count: 180 },
      { id: "no_quota", label: "额度不足未买（仓位上限、预留、单票上限或现金不够买一手）", count: 193 }, { id: "holding", label: "还在持有，没有了结", count: 5 }, { id: "counted", label: "计入统计", count: 373 }],
  },
  samples: SAMPLES,
  risk_log: [{ date: "2026-06-23", rule: 0, action: "no_new", sell: [] }],
  event_days: 125, condition_missing_days: { tier: 0, gate: 2, risk: 0, note: "" },
  statement: "历史统计不代表未来收益，不构成投资建议", disclosures: ["这是程序按模式里的规则逐日记的虚拟账户，不是真实成交；规则和数字都不经过模型。"],
} as unknown as ModeReport;
const summary = (over: Partial<ModeRunSummary> = {}): ModeRunSummary => ({
  run_id: "20261203-213323-a1b2c3", mode_id: "m1", mode_version: 2, name: "首板 + 二板", status: "done", started_at: "2026-12-03T12:33:23.000Z", finished_at: "2026-12-03T12:33:27.000Z",
  settings: { range: { months: 6 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 },
  stats: stats(), capital: { initial: 200000, final: 115209.58, total_return_pct: -42.4, max_drawdown_pct: 49.37 },
  range: { start: "2026-06-03", end: "2026-12-03" }, trading_days: 125, data_as_of: "2026-12-03", refused: null, error: null, notes: [], ...over,
});
const record = (over: Partial<ModeRunRecord> = {}): ModeRunRecord => ({
  ...summary(), rules_text: [], report: REPORT, samples_omitted: false,
  previous: summary({ run_id: "20261202-100000-ffffff", mode_version: 1, started_at: "2026-12-02T01:00:00.000Z", stats: stats({ n: 350, win_rate: 45.1 }), capital: { initial: 200000, final: 130000, total_return_pct: -35, max_drawdown_pct: 40.2 } }),
  links: [{ index: 0, kind: "preset", id: "first_board", run_id: "20261203-190211-a1b2c3" }, { index: 1, kind: "tactic", id: "t2", run_id: null }],
  ...over,
});

async function render(r: any, el: any) {
  const { MemoryRouter } = await r.load("react-router-dom");
  return r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes/mode-report/x"] }, el), {});
}

test("模式报告：头部、模式配置、资金、单笔统计、仓位影响、最大回撤起止和修复、按月资金收益、各战法拆分、样本内外、样本去向、样本明细、页脚声明", async () => {
  await withRenderer(async (r) => {
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const html = await render(r, createElement(ModeReportView, { record: record() }));
    const t = textOf(html);
    // 头部
    assert.match(t, /首板 \+ 二板 v2 模拟盘 出自模式「首板 \+ 二板」第 2 版。程序按这套规则记的虚拟账户，不是你的真实持仓/);
    assert.match(t, /数据截止 2026-12-03 区间 2026-06-03 至 2026-12-03 交易日 125 天 初始资金 200,000/);
    assert.match(t, /回测起点之前只有 39 个面板日可以预热/);
    assert.match(t, /对比上一次/);
    // 模式配置：只读、可折叠
    assert.match(html, /<details[^>]*><summary[^>]*>模式配置/);
    assert.match(t, /模式配置 v2 · 只读，3 行/);
    assert.match(t, /仓位档位 涨停家数 ≥ 60 家 → 8 成；都不满足 → 6 成/);
    // 资金
    assert.match(t, /初始资金 200,000 期末资金 115,210 累计收益 -42\.40% 盈亏 -84,790 最大回撤 -49\.37% 110,665 元 已了结盈亏 -85,216 持仓浮动盈亏 \+425 还在持有 5 笔 空仓日 27 天 占 21\.6%/);
    assert.match(t, /单笔统计/);
    // 仓位影响
    assert.match(t, /仓位影响/);
    assert.match(t, /空仓未买 180 .*额度不足未买 69 .*名额已满未买 0 同刻被挤掉 70 .*同题材已满未买 1 已持有不重复买 17 风控触发 16 次 空仓日占比 21\.6%/);
    assert.match(t, /同题材上限只在有涨停原因快照的日子生效：区间 125 个交易日里有 8 个有快照/);
    assert.match(t, /条件缺数据的交易日：仓位档位 0 天、启用条件 2 天、风控规则 0 天；缺数据按不满足算/);
    assert.match(t, /风控触发的 1 天 2026-06-23 风控 1 · 不开新仓/);
    // 资金曲线与最大回撤
    assert.match(t, /最大回撤 49\.37%：2026-06-22（总资产 224,151）到 2026-11-27（113,486），到区间结束还没有回到回撤前的高点。/);
    // 按月资金收益
    assert.match(t, /按月资金收益.*2026-06 219,048 \+19,048 \+9\.52% 2026-07 180,101 -38,948 -17\.78%/);
    // 各战法拆分：有单独回测的跳战法报告，没有的跳战法库
    assert.match(t, /战法 选中 进前几只 买进 了结笔数 胜率 盈亏比 平均收益 还在持有 盈亏/);
    assert.match(t, /首板 预设 7246 625 209 206 44\.66% 0\.89 -0\.75% 3 -46,004/);
    assert.match(t, /二板确认 v3 没单独回测过 1044 480 169 167/);
    assert.match(t, /二板确认：择时没过 3 天，被判重去掉 4 只/);
    assert.match(html, /href="\/modes\/report\/20261203-190211-a1b2c3"/);
    assert.match(html, /href="\/modes\?view=tactics&amp;tactic=t2"/);
    // 样本内外：多一行资金收益
    assert.match(t, /资金收益 -35\.18% -11\.13%/);
    // 样本去向
    assert.match(t, /选中 8290 → 去掉 7917 → 计入 373/);
    assert.match(t, /超出模式每天候选上限 440/);
    // 样本明细
    assert.match(t, /样本明细 进了各战法每天前几只的 5 条/);
    assert.match(t, /导出 CSV/);
    assert.match(t, /全部 5 计入统计 2 还在持有 1 空仓未买 1 额度不足未买 1/);
    assert.match(t, /通富微电 002156 首板 计入统计 2026-06-04 70\.08 17\.5% 2026-06-05 70\.73 断板卖出 \+0\.82% \+289/);
    assert.match(t, /冰山冷热 000530 首板 还在持有，没有了结 2026-06-04 70\.08 17\.5% 还在持有 — \+2\.41% 浮动 \+690/);
    assert.match(t, /九阳股份 002242 首板 空仓未买（仓位档位为 0，或风控禁止开新仓） 没买进 — — — — —/);
    assert.match(html, /title="点一行看这只股票"/);
    // 页脚
    assert.match(t, /历史统计不代表未来收益，不构成投资建议。 这是这套规则在历史上的确定性结果：虚拟账户，不是真实成交，不给目标价，也不是买卖信号。/);
    assert.match(t, /初始资金 200,000 · 佣金万 2\.5（单边）· 滑点 0\.1%/);
    assert.doesNotMatch(t, /建议买入|建议卖出|推荐买/);
  });
});

test("模式报告的对比上一次：资金和统计格写上次的值和差；两次不是同一版本、区间不同逐条提醒；没有上一次时开关不可用", async () => {
  await withRenderer(async (r) => {
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const t = textOf(await render(r, createElement(ModeReportView, { record: record(), defaultCompare: true })));
    assert.match(t, /上一次： .* · v1 · 2026-06-03 至 2026-12-03/);
    assert.match(t, /两次不是同一个版本的模式/);
    assert.match(t, /期末资金 115,210 上次 130,000，少 14,790/);
    assert.match(t, /累计收益 -42\.40% 上次 -35\.00%，少 7\.40 个百分点/);
    assert.match(t, /最大回撤 -49\.37% 上次 -40\.20%/);
    assert.match(t, /上次 350/);
    const none = await render(r, createElement(ModeReportView, { record: record({ previous: null }), defaultCompare: true }));
    assert.match(textOf(none), /对比上一次 没有上一次/);
    assert.doesNotMatch(textOf(none), /上次 /);
    assert.match(none, /role="switch"[^>]*disabled/);
  });
});

test("模式报告页的几种状态：读取中、没找到、回测中、被拒绝、出错；资金对不上、没带样本明细都写明", async () => {
  await withRenderer(async (r) => {
    const { ModeReportBody } = await r.load("/src/verticals/finance/tactics/ModeReportPage.tsx");
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const show = async (load: object) => textOf(await render(r, createElement(ModeReportBody, { load } as any)));
    assert.match(await show({ state: "loading" }), /正在读取/);
    const missing = await show({ state: "missing", why: "回测记录不存在（每个模式只留最近 20 次）" });
    assert.match(missing, /这份模式回测没找到：回测记录不存在（每个模式只留最近 20 次）/);
    assert.match(missing, /回模式/);
    assert.match(await show({ state: "ready", record: record({ status: "running", report: null, stats: null, capital: null }) }), /回测中/);
    const refused = await show({ state: "ready", record: record({ status: "refused", report: null, stats: null, capital: null, refused: { reason: "面板 2026-08-07 还没有算派生列", remedy: "先补面板" } }) });
    assert.match(refused, /这次没跑成，没有生成统计。 面板 2026-08-07 还没有算派生列 怎么办：先补面板/);
    assert.match(refused, /历史统计不代表未来收益，不构成投资建议/);
    const failed = await show({ state: "ready", record: record({ status: "failed", report: null, stats: null, capital: null, error: "模式跑不了：引用的战法已经删掉了" }) });
    assert.match(failed, /回测出错，没有生成统计。 模式跑不了：引用的战法已经删掉了/);
    const back = await render(r, createElement(ModeReportBody, { load: { state: "ready", record: record() } }));
    assert.match(back, /href="\/modes\?view=modes&amp;m=m1"/, "回到这个模式");

    const bad = { ...REPORT, capital: { ...REPORT.capital, pnl_matches: false } };
    assert.match(textOf(await render(r, createElement(ModeReportView, { record: record({ report: bad }) }))), /对不上总盈亏。这份报告的资金数不可信/);
    assert.match(textOf(await render(r, createElement(ModeReportView, { record: record({ samples_omitted: true, report: { ...REPORT, samples: [] } }) }))), /这次读取没有带样本明细/);
  });
});

test("模式报告的纯函数：去向筛选的顺序和短名、按去向筛选和排序、CSV（防公式注入）、文件名、战法报告链接", async () => {
  await withRenderer(async (r) => {
    const m = await r.load("/src/verticals/finance/tactics/modeReportModel.ts");
    const counts = m.modeStatusCounts(SAMPLES, REPORT.funnel.items);
    assert.deepEqual(counts.map((c: any) => `${c.label}:${c.count}`), ["计入统计:2", "还在持有:1", "空仓未买:1", "额度不足未买:1"]);
    assert.equal(m.shortStatus("同刻被挤掉（同一时刻候选多于空余名额）"), "同刻被挤掉");
    assert.deepEqual(m.selectModeSamples(SAMPLES, "counted", null).map((s: any) => s.code), ["002156", "600715"]);
    assert.deepEqual(m.selectModeSamples(SAMPLES, "counted", { key: "pnl", dir: "asc" }).map((s: any) => s.code), ["600715", "002156"]);
    assert.equal(m.selectModeSamples(SAMPLES, "all", { key: "return", dir: "desc" })[0].code, "000530", "还在持有的按浮动收益排");
    const csv: string = m.modeSamplesCsv(SAMPLES);
    assert.ok(csv.startsWith("﻿事件日,代码,名称,战法,战法版本,去向,"));
    const lines = csv.trim().split("\r\n");
    assert.equal(lines.length, 6);
    assert.equal(lines[1], "2026-06-03,002156,通富微电,首板,预设,计入统计,1,2026-06-04,70.08,500,35049.12,17.52,2026-06-05,70.729,断板卖出,1,0.82,1.04,288.61,,");
    assert.match(lines[2]!, /,二板确认,v3,/);
    assert.match(lines[3]!, /,2\.41,690$/, "还在持有的只写浮动收益和浮动盈亏");
    assert.match(lines[5]!, /^2026-06-03,'=cmd,"坏名字,带逗号",/);
    assert.equal(m.modeCsvFileName({ name: "首板 + 二板", mode_version: 2, run_id: "20261203-213323-a1b2c3" }), "首板_+_二板_v2_20261203-213323-a1b2c3.csv");
    assert.deepEqual(m.strategyHref({ kind: "preset", id: "first_board", run_id: "x1" }), { to: "/modes/report/x1", report: true });
    assert.deepEqual(m.strategyHref({ kind: "preset", id: "first_board", run_id: null }), { to: "/modes?view=tactics&preset=first_board", report: false });
    assert.equal(m.strategyHref(undefined), null);
    assert.match(m.drawdownText({ pct: 12.5, amount: 1, peak_date: "2026-06-01", trough_date: "2026-06-10", recovered_date: "2026-07-01", peak_equity: 210000, trough_equity: 183750, note: null }), /2026-07-01 回到回撤前的高点/);
    assert.equal(m.drawdownText({ pct: 0, amount: 0, peak_date: null, trough_date: null, recovered_date: null, peak_equity: null, trough_equity: null, note: null }), "区间里总资产没有回撤过。");
    assert.deepEqual(m.modeCompareNote({ previous: null, range: null, settings: summary().settings, mode_version: 1 }).available, false);
    const cmp = m.modeCompareNote({ previous: summary({ settings: { ...summary().settings, capital: 500000 }, range: { start: "2026-01-01", end: "2026-06-01" } }), range: summary().range, settings: summary().settings, mode_version: 2 });
    assert.deepEqual(cmp.caveats, ["两次区间不同，只能粗看", "两次的初始资金不同"]);
  });
});
