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
  mode: { strategies: [{ tactic: { fill: { at: "open" } } }, { tactic: { fill: { at: "close" } } }] }, rules_text: [],
  rules: [{ section: "战法 1", text: "首板：每只 20%；一直启用" }, { section: "仓位档位", text: "涨停家数 ≥ 60 家 → 80%；都不满足 → 60%" }, { section: "风控 1", text: "账户当日盈亏 ≤ -3% → 接下来 2 个交易日不开新仓" }],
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

/** 服务端给的一页样本明细（mode_run_samples 的形状；去向的短名也是服务端给的） */
const samplePage = (rows: ModeSample[], over: Record<string, unknown> = {}) => {
  const counts: { key: string; label: string; count: number }[] = [];
  for (const s of rows) { const hit = counts.find((c) => c.key === s.status); if (hit) hit.count += 1; else counts.push({ key: s.status, label: s.status_label.replace(/（.*）$/, "").replace(/，.*$/, ""), count: 1 }); }
  return { total_all: rows.length, counts, total: rows.length, page: 1, pages: 1, size: 50, from: rows.length ? 1 : 0, to: rows.length, rows, ...over };
};
const PREV_REPORT = {
  stats: stats({ n: 350, win_rate: 45.1 }),
  capital: { initial: 200000, final: 130000, total_return_pct: -35, pnl: -70000, realized_pnl: -71000, float_pnl: 1000, flat_days: 20, flat_days_pct: 16 },
  position_impact: { slot_full: 0, crowded: 60, no_quota: 69, no_open: 200, theme_full: 0, already_held: 17, flat_days_pct: 16, risk_triggered: 10 },
  monthly_equity: [{ month: "2026-06", end_equity: 210000, pnl: 10000, return_pct: 5 }],
  monthly: [{ month: "2026-06", n: 50, avg_return: 0.41, win_rate: 52, low_sample: false }],
  strategies: [{ index: 0, name: "首板", id: "preset:first_board", version: null, n: 200, win_rate: 46, profit_loss_ratio: 0.89, avg_return: -0.5, stats: stats({ n: 200, win_rate: 46, profit_loss_ratio: 0.89, avg_return: -0.5 }), selected: 7000, top_ranked: 625, bought: 205, holding: 1, pnl: -40000 },
    // 序号一样但换了战法：不算同一行
    { index: 1, name: "别的战法", id: "t9", version: 1, n: 10, win_rate: 50, profit_loss_ratio: 1, avg_return: 1, stats: stats({ n: 10 }), selected: 1, top_ranked: 1, bought: 1, holding: 0, pnl: 1 }],
  split: { ratio: 0.3, split_date: "2026-10-14", in_sample: side("2026-06-03", "2026-10-13", 88, -30, 260), out_of_sample: side("2026-10-14", "2026-12-03", 37, -11.13, 90), note: "" },
  funnel: { selected: 8000, items: [{ id: "rank_cut", label: "", count: 7000 }, { id: "counted", label: "计入统计", count: 350 }] },
};

async function render(r: any, el: any) {
  const { MemoryRouter } = await r.load("react-router-dom");
  return r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes/mode-report/x"] }, el), {});
}

test("模式报告：头部、模式配置、资金、单笔统计、仓位影响、最大回撤起止和修复、按月资金收益、各战法拆分、样本内外、样本去向、样本明细、页脚声明", async () => {
  await withRenderer(async (r) => {
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const html = await render(r, createElement(ModeReportView, { record: record(), samplesFirst: samplePage(SAMPLES) }));
    const t = textOf(html);
    // 头部
    assert.match(t, /首板 \+ 二板 v2 模拟盘 出自模式「首板 \+ 二板」第 2 版。程序按这套规则记的虚拟账户，不是你的真实持仓/);
    assert.match(t, /数据截止 2026-12-03 区间 2026-06-03 至 2026-12-03 交易日 125 天 初始资金 200,000/);
    assert.match(t, /回测起点之前只有 39 个面板日可以预热/);
    assert.match(t, /对比上一次/);
    // 模式配置：只读、可折叠
    assert.match(html, /<details[^>]*><summary[^>]*>模式配置/);
    assert.match(t, /模式配置 v2 · 只读，3 行/);
    assert.match(t, /仓位档位 涨停家数 ≥ 60 家 → 80%；都不满足 → 60%/);
    // 资金
    assert.match(t, /初始资金 200,000 期末资金 115,210 累计收益 -42\.40% 盈亏 -84,790 最大回撤 -49\.37% 110,665 元 已了结盈亏 -85,216 持仓浮动盈亏 \+425 还在持有 5 笔 现金分红 没有数 这份报告是旧口径，没有单独记分红 空仓日 27 天 占 21\.6%/);
    assert.match(t, /单笔统计/);
    // 仓位影响
    assert.match(t, /仓位影响/);
    assert.match(t, /空仓未买 180 .*额度不足未买 69 .*名额已满未买 0 同刻被挤掉 70 .*同题材已满未买 1 已持有不重复买 17 风控触发 16 次 空仓日占比 21\.6%/);
    assert.match(t, /同题材上限只在有涨停原因快照的日子生效：区间 125 个交易日里有 8 个有快照/);
    assert.match(t, /条件缺数据的交易日：仓位档位 0 天、启用条件 2 天、风控规则 0 天；缺数据按不满足算/);
    assert.match(t, /风控记录 1 条 2026-06-23 风控 1 · 不开新仓/);
    // 资金曲线与最大回撤
    assert.match(t, /最大回撤 49\.37%：2026-06-22（总资产 224,151）到 2026-11-27（113,486），到区间结束还没有回到回撤前的高点。/);
    // 按月资金收益
    assert.match(t, /按月资金收益.*2026-06 219,048 \+19,048 \+9\.52% 2026-07 180,101 -38,948 -17\.78%/);
    // 各战法拆分：有单独回测的跳战法报告，没有的跳战法库
    assert.match(t, /战法 选中 进前几只 买进 了结笔数 胜率 盈亏比 平均收益 还在持有 盈亏/);
    assert.match(t, /首板 预设 7246 625 209 206 44\.66% 0\.89 -0\.75% 3 -46,004/);
    assert.match(t, /二板确认 v3 无匹配报告 1044 480 169 167/);
    assert.match(t, /二板确认：择时没过 3 天，被判重去掉 4 只/);
    assert.match(html, /href="\/modes\/report\/20261203-190211-a1b2c3\?m=m1&amp;sourceRun=20261203-213323-a1b2c3"/);
    assert.match(html, /href="\/modes\?m=m1&amp;tactic=t2&amp;version=3"/);
    // 样本内外：多一行资金收益
    assert.match(t, /资金收益 -35\.18% -11\.13%/);
    // 样本去向
    assert.match(t, /选中 8290 → 去掉 7917 → 计入 373/);
    assert.match(t, /超出模式每天候选上限 440/);
    // 样本明细
    assert.match(t, /样本明细 进了各战法每天前几只的 5 条/);
    assert.match(t, /导出 CSV/);
    assert.match(t, /全部 5 计入统计 2 还在持有 1 空仓未买 1 额度不足未买 1/);
    assert.match(t, /事件日 股票 题材 战法 去向 买入 买入时间 仓位 卖出 卖出原因 收益 盈亏/);
    assert.match(t, /通富微电 002156 — 首板 计入统计 2026-06-04 70\.08 开盘 17\.5% 2026-06-05 70\.73 断板卖出 \+0\.82% \+289/);
    assert.match(t, /冰山冷热 000530 — 首板 还在持有，没有了结 2026-06-04 70\.08 开盘 17\.5% 还在持有 — \+2\.41% 浮动 \+690/);
    assert.match(t, /九阳股份 002242 — 首板 空仓未买（仓位档位为 0，或风控禁止开新仓） 没买进 — — — — — —/);
    assert.doesNotMatch(t, /分钟数据覆盖/);
    assert.match(html, /title="点一行看这只股票"/);
    assert.match(html, /<tbody[^>]*tabindex="0"[^>]*data-row-nav=""/);
    assert.match(t, /点一下表格后： J K 上下移动， Enter 打开这只股票/);
    // 时间：几点跑的按这台电脑的时区并写出时区；日期是交易日（北京时间）
    assert.match(t, /回测时间 (?:\d{4}-)?\d\d-\d\d \d\d:\d\d （UTC[+-]?[\d:]*）/);
    assert.match(t, /回测时间按这台电脑的时区（ UTC[+-]?[\d:]* ）显示；数据截止、区间和表里的日期都是交易日，北京时间。/);
    // 资金曲线：图例写在图上方，最大回撤的起止和峰谷都有字
    assert.match(t, /最大回撤的起止、峰值和谷值标在图上/);
    assert.doesNotMatch(t, /绿色一段是最大回撤/);
    // 页脚
    assert.match(t, /历史统计不代表未来收益，不构成投资建议。 这是这套规则在历史上的确定性结果：虚拟账户，不是真实成交，不给目标价，也不是买卖信号。/);
    assert.match(t, /初始资金 200,000 · 佣金万 2\.5（单边）· 滑点 0\.1%/);
    assert.doesNotMatch(t, /建议买入|建议卖出|推荐买/);
  });
});

test("模式报告的分红和区间后跟踪：现金分红一格和明细；已了结、浮动记到哪天；对账用区间后跟踪的总盈亏并写明口径；盘中买点的明细", async () => {
  await withRenderer(async (r) => {
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const rep = {
      ...REPORT,
      mode: { strategies: [{ tactic: { fill: { at: "intraday" }, buy_groups: [{ name: "竞价弱转强", items: [] }] } }], risk: [{ when: "intraday", at: 1030, conditions: [], action: "clear_all" }] },
      capital: { ...REPORT.capital, dividends: 184, dividend_log: [{ date: "2026-07-10", code: "600519", name: "贵州茅台", cash: 184, bonus_shares: 0, per10_cash: 230, per10_shares: 0, shares_after: 8 }],
        tracked: { through: "2026-12-08", days: 3, final: 116000, pnl: REPORT.capital.realized_pnl + REPORT.capital.float_pnl, total_return_pct: -42, still_holding: 1, curve: [], note: "" } },
      funnel: { ...REPORT.funnel, items: [...REPORT.funnel.items, { id: "no_minute", label: "缺分钟数据（买入日这只股票不在分钟池，或分钟线还没回补到那天）", count: 4 }, { id: "no_trigger", label: "盘中买点没有触发", count: 9 }] },
      risk_log: [{ date: "2026-07-03", rule: 0, action: "clear_all", sell: ["600519"], when: "intraday", at: 1030 }, { date: "2026-07-04", rule: 1, action: "sell_matched", sell: ["000001"] }],
    } as unknown as ModeReport;
    const rows = [{ ...SAMPLES[0]!, strategy: 0, buy_time: 933, buy_group: 0, buy_time_text: "09:33", buy_group_text: "第 1 组「竞价弱转强」", theme_text: "有色金属概念、锗" }];
    const t = textOf(await render(r, createElement(ModeReportView, { record: record({ report: rep }), samplesFirst: samplePage(rows) })));
    assert.match(t, /已了结盈亏 -85,216 记到 2026-12-08 持仓浮动盈亏 \+425 还在持有 5 笔，记到 2026-12-08 现金分红 184 1 笔，已记进现金，不扣红利税/);
    assert.match(t, /区间后跟踪 区间到 2026-12-03 为止；之后不再选股，已经选出的候选和没卖掉的持仓接着记到 2026-12-08（3 个交易日），到那天还有 1 只没卖。/);
    assert.match(t, /记到 2026-12-08 的总盈亏 -84,790\.\d\d（-42\.00%）；已了结 -85,215\.\d\d 加浮动 \+425\.\d\d 等于 -84,790\.\d\d，对账用这个数，不用期末资金减初始资金。/);
    assert.match(t, /期末资金 115,210、累计收益、资金曲线和最大回撤只算到 2026-12-03。/);
    assert.doesNotMatch(t, /对不上/);
    assert.match(t, /现金分红和送转明细（ 1 笔） 2026-07-10 贵州茅台 600519 ：每 10 股派 230 元；记进现金 184\.00 元/);
    assert.match(t, /2026-07-03 风控 1（盘中 10:30） · 清仓，卖出 1 只 2026-07-04 风控 2 · 卖出满足条件的持仓，卖出 1 只/);
    assert.match(t, /分钟数据覆盖 这次回测用到了 1 分钟线 买入日缺分钟数据： 4 笔 不顺延、不计入统计 盘中买点没触发： 9 笔/);
    assert.match(t, /事件日 股票 题材 战法 去向 买入 买入时间 触发的买点组 仓位/);
    assert.match(t, /有色金属概念、锗 首板 计入统计 2026-06-04 70\.08 09:33 第 1 组「竞价弱转强」 17\.5%/);
    // 对不上就写明不可信
    // 区间就结束在面板最后一天：不往后跟踪，写成对账口径
    const { trackedText } = await r.load("/src/verticals/finance/tactics/modeReportModel.ts");
    const flat = trackedText({ ...rep.capital, tracked: { ...rep.capital.tracked!, days: 0, through: rep.header.range.end } }, rep.header.range.end)!;
    assert.equal(flat.title, "对账口径");
    const cents = trackedText({ ...rep.capital, tracked: { ...rep.capital.tracked!, days: 0, pnl: rep.capital.realized_pnl + rep.capital.float_pnl - 0.04 } }, rep.header.range.end)!;
    assert.match(cents.lines.join(""), /相差 0\.04 元来自逐笔金额的四舍五入/);
    assert.match(flat.lines.join(""), /面板上没有更晚的交易日，不往后跟踪；还有 1 只没卖.*就是期末资金减初始资金/);
    const bad = { ...rep, capital: { ...rep.capital, tracked: { ...rep.capital.tracked!, pnl: 1 } } } as ModeReport;
    assert.match(textOf(await render(r, createElement(ModeReportView, { record: record({ report: bad }), samplesFirst: samplePage(rows) }))), /已了结加浮动和区间后跟踪的总盈亏对不上/);
  });
});

test("模式报告的对比上一次：资金和统计格写上次的值和差；两次不是同一版本、区间不同逐条提醒；没有上一次时开关不可用", async () => {
  await withRenderer(async (r) => {
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const t = textOf(await render(r, createElement(ModeReportView, { record: record(), defaultCompare: true })));
    assert.match(t, /上一次： .* · v1 · 2026-06-03 至 2026-12-03/);
    assert.match(t, /两次不是同一个版本的模式/);
    assert.match(t, /初始资金 200,000 上次 200,000 持平/);
    assert.match(t, /期末资金 115,210 上次 130,000 ↓14,790/);
    assert.match(t, /累计收益 -42\.40% 盈亏 -84,790 上次 -35\.00% ↓7\.40/);
    assert.match(t, /最大回撤 -49\.37% 110,665 元 上次 -40\.20% ↑9\.17/, "回撤按幅度比：变深是 ↑");
    assert.match(t, /上次 350/);
    // 上一次的报告文件读不到：已了结、浮动、空仓日没法比，各表不加差值列，写明
    assert.match(t, /已了结盈亏 -85,216 上次 没有数 没法比/);
    assert.match(t, /上一次的报告文件读不到，下面各表没有差值可比/);
    assert.doesNotMatch(t, /较上次/);

    // 上一次的报告在：资金剩下三格、仓位影响各格、按月资金、按月单笔、各战法、样本内外、样本去向都能比
    const fullHtml = await render(r, createElement(ModeReportView, { record: record({ previous_report: PREV_REPORT as any }), defaultCompare: true }));
    const f = textOf(fullHtml);
    assert.doesNotMatch(f, /上一次的报告文件读不到/);
    assert.match(f, /已了结盈亏 -85,216 上次 -71,000 ↓14,216 持仓浮动盈亏 \+425 还在持有 5 笔 上次 \+1,000 ↓575 现金分红 没有数 这份报告是旧口径，没有单独记分红 上次 没有数 没法比 空仓日 27 天 占 21\.6% 上次 20 天 ↑7/);
    assert.match(f, /空仓未买 180 仓位档位为 0，或风控禁止开新仓 上次 200 ↓20/);
    assert.match(f, /同刻被挤掉 70 同一时刻候选多于空余名额 上次 60 ↑10/);
    assert.match(f, /风控触发 16 次 上次 10 ↑6 空仓日占比 21\.6% 上次 16\.0% ↑5\.60/);
    assert.match(f, /月份 月末总资产 较上次 当月盈亏 较上次 当月收益 较上次 2026-06 219,048 ↑9,048 \+19,048 ↑9,048 \+9\.52% ↑4\.52 2026-07 180,101 没法比 -38,948 没法比 -17\.78% 没法比/);
    assert.match(f, /2026-06 61 ↑11 \+0\.41% 持平 49\.18% ↓2\.82/);
    assert.match(f, /首板 预设 7246 ↑246 625 持平 209 ↑4 206 ↑6 44\.66% ↓1\.34 0\.89 持平 -0\.75% ↓0\.25 3 ↑2 -46,004 ↓6,004/);
    assert.match(f, /二板确认 v3 无匹配报告 1044 没法比 480 没法比/, "序号一样但不是同一条战法，不硬比");
    assert.match(f, /资金收益 -35\.18% ↓5\.18 -11\.13% 持平/);
    assert.match(f, /笔数 274 ↑14 99 ↑9/);
    assert.match(f, /选中 8290 ↑290 100\.0%/);
    assert.match(f, /排序后不在该战法每天前几只里 7099 ↑99/);
    assert.match(f, /超出模式每天候选上限 440 没法比/);
    assert.match(f, /计入统计 373 ↑23/);
    // 只改文字颜色，不铺底色
    for (const m of fullHtml.matchAll(/<(?:span|td)[^>]*data-delta="[^"]*"[^>]*>/g)) assert.doesNotMatch(m[0], /bg-|background/);
    assert.match(fullHtml, /text-up[^"]*"[^>]*data-delta="up"/);
    assert.match(fullHtml, /text-down[^"]*"[^>]*data-delta="down"/);
    const none = await render(r, createElement(ModeReportView, { record: record({ previous: null }), defaultCompare: true }));
    assert.match(textOf(none), /对比上一次 没有上一次/);
    assert.doesNotMatch(textOf(none), /上次 /);
    assert.match(none, /role="switch"[^>]*disabled/);
  });
});

test("模式报告隐私状态只显示提示和返回链接，已载入的报告及错误均不显示", async () => {
  await withRenderer(async r => {
    const { ModeReportBody } = await r.load("/src/verticals/finance/tactics/ModeReportPage.tsx");
    for (const load of [{ state: "ready", record: record() }, { state: "missing", why: "测试敏感金额 115,210" }, { state: "loading" }]) {
      const html = await render(r, createElement(ModeReportBody, { load, hide: true }));
      assert.match(textOf(html), /隐私模式.*交易模式/);
      assert.match(html, /href="\/modes"/);
      assert.doesNotMatch(html, /200,000|115,210|资金曲线|对比上一次|样本明细|导出|测试敏感金额|首板 \+ 二板|正在读取/);
    }
  });
});

test("模式报告页的几种状态：读取中、没找到、回测中（能取消）、已取消、被拒绝、出错；资金对不上写明；明细没取到不写成没有", async () => {
  await withRenderer(async (r) => {
    const { ModeReportBody } = await r.load("/src/verticals/finance/tactics/ModeReportPage.tsx");
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const show = async (load: object) => textOf(await render(r, createElement(ModeReportBody, { load } as any)));
    assert.match(await show({ state: "loading" }), /正在读取/);
    const missing = await show({ state: "missing", why: "回测记录不存在（每个模式只留最近 20 次）" });
    assert.match(missing, /这份模式回测没找到：回测记录不存在（每个模式只留最近 20 次）/);
    assert.match(missing, /交易模式/);
    const running = record({ status: "running", report: null, stats: null, capital: null, finished_at: null });
    assert.match(await show({ state: "ready", record: running }), /回测中/);
    assert.doesNotMatch(await show({ state: "ready", record: running }), /取消/, "没给取消动作时不画按钮");
    const cancelHtml = await render(r, createElement(ModeReportBody, { load: { state: "ready", record: running }, cancel: { onCancel() {}, busy: false, error: "" } } as any));
    assert.match(textOf(cancelHtml), /回测中 取消/);
    assert.match(cancelHtml, /<button[^>]*title="停掉这次回测；不留半截的统计"/);
    assert.match(textOf(await render(r, createElement(ModeReportBody, { load: { state: "ready", record: running }, cancel: { onCancel() {}, busy: false, error: "进程没停下来" } } as any))), /没取消成：进程没停下来/);
    const cancelled = await show({ state: "ready", record: record({ status: "cancelled", report: null, stats: null, capital: null }) });
    assert.match(cancelled, /这次回测已取消，没有生成统计。/);
    assert.match(cancelled, /取消的回测不留半截结果/);
    assert.match(cancelled, /历史统计不代表未来收益，不构成投资建议/);
    assert.match(missing, /模式删了会先进回收区，30 天内恢复它，回测也跟着回来/);
    const refused = await show({ state: "ready", record: record({ status: "refused", report: null, stats: null, capital: null, refused: { reason: "面板 2026-08-07 还没有算派生列", remedy: "先补面板" } }) });
    assert.match(refused, /这次没跑成，没有生成统计。 面板 2026-08-07 还没有算派生列 怎么办：先补面板/);
    assert.match(refused, /历史统计不代表未来收益，不构成投资建议/);
    const failed = await show({ state: "ready", record: record({ status: "failed", report: null, stats: null, capital: null, error: "模式跑不了：引用的战法已经删掉了" }) });
    assert.match(failed, /回测出错，没有生成统计。 模式跑不了：引用的战法已经删掉了/);
    const back = await render(r, createElement(ModeReportBody, { load: { state: "ready", record: record() } }));
    assert.match(textOf(back), /交易模式.*模式报告/);
    assert.doesNotMatch(back, /回交易模式|←|战法库/);
    assert.match(back, /href="\/modes\?m=m1"/, "回到这个模式");

    const bad = { ...REPORT, capital: { ...REPORT.capital, pnl_matches: false } };
    assert.match(textOf(await render(r, createElement(ModeReportView, { record: record({ report: bad }) }))), /对不上总盈亏。这份报告的资金数不可信/);
    // 首屏不带样本明细：明细那一节写正在读取（自己去取），不写成没有样本
    const lazy = textOf(await render(r, createElement(ModeReportView, { record: record({ samples_omitted: true, report: { ...REPORT, samples: [] } }) })));
    assert.match(lazy, /正在读取样本明细…/);
    assert.doesNotMatch(lazy, /没有进入每天前几只的样本/);
  });
});

test("模式报告的纯函数：资金格和仓位影响的差值、战法报告链接、最大回撤的一句话、两次能不能比；样本的筛选排序和 CSV 不在页面上", async () => {
  await withRenderer(async (r) => {
    const m = await r.load("/src/verticals/finance/tactics/modeReportModel.ts");
    const ui = await r.load("/src/verticals/finance/tactics/Samples.tsx");
    for (const gone of ["modeStatusCounts", "selectModeSamples", "modeSamplesCsv", "modeCsvFileName", "modeSampleSortValue"]) assert.equal(m[gone], undefined, `${gone} 应该只在服务端`);
    assert.deepEqual(ui.modeShownReturn(SAMPLES[2]), { value: 2.41, floating: true });
    assert.deepEqual([ui.modeShownPnl(SAMPLES[2]), ui.modeShownPnl(SAMPLES[0])], [690, 288.61]);
    // 不对比：没有上次那一行
    assert.ok(m.capitalCells(REPORT).every((c: any) => c.delta === undefined && c.prevText === undefined));
    assert.ok(m.impactCells(REPORT.position_impact).every((c: any) => c.delta === undefined));
    const cap = m.capitalCells(REPORT, summary().capital, PREV_REPORT.capital);
    const by = (k: string) => cap.find((c: any) => c.key === k);
    assert.deepEqual([by("final").prevText, by("final").delta.dir], ["115,210", "flat"]);
    assert.deepEqual([by("realized").delta.text, by("flat").delta.text], ["↓14,216", "↑7"]);
    // 上一次的摘要里没有数：写没有数、没法比，不当成 0
    const noPrev = m.capitalCells(REPORT, { initial: null, final: null, total_return_pct: null, max_drawdown_pct: null }, null);
    assert.ok(noPrev.every((c: any) => c.prevText === "没有数" && c.delta.dir === "none"));
    // 上一次没有仓位影响这一块（null）：各格没法比
    assert.ok(m.impactCells(REPORT.position_impact, null).every((c: any) => c.delta.dir === "none"));
    assert.equal(m.impactCells(REPORT.position_impact, PREV_REPORT.position_impact).find((c: any) => c.key === "no_quota").delta.text, "持平");
    assert.deepEqual(m.strategyHref({ kind: "preset", id: "first_board", run_id: "x1" }), { to: "/modes/report/x1", report: true });
    assert.deepEqual(m.strategyHref({ kind: "preset", id: "first_board", run_id: null }), { to: "/modes?preset=first_board", report: false });
    assert.equal(m.strategyHref(undefined), null);
    assert.match(m.drawdownText({ pct: 12.5, amount: 1, peak_date: "2026-06-01", trough_date: "2026-06-10", recovered_date: "2026-07-01", peak_equity: 210000, trough_equity: 183750, note: null }), /2026-07-01 回到回撤前的高点/);
    assert.equal(m.drawdownText({ pct: 0, amount: 0, peak_date: null, trough_date: null, recovered_date: null, peak_equity: null, trough_equity: null, note: null }), "区间里总资产没有回撤过。");
    assert.deepEqual(m.modeCompareNote({ previous: null, range: null, settings: summary().settings, mode_version: 1 }).available, false);
    const cmp = m.modeCompareNote({ previous: summary({ settings: { ...summary().settings, capital: 500000 }, range: { start: "2026-01-01", end: "2026-06-01" } }), range: summary().range, settings: summary().settings, mode_version: 2 });
    assert.deepEqual(cmp.caveats, ["两次区间不同，只能粗看", "两次的初始资金不同"]);
  });
});


test("组合的冲击成本和流动性均展示分母与测算边界", async () => {
  await withRenderer(async (r) => {
    const { ModeStressView } = await r.load("/src/verticals/finance/tactics/ModeStress.tsx");
    const stress = {
      gross: 300000, fees: 127.5, avg_invested: 75.5, underwater: 18, limit: null, assumed_limit: 1,
      limited: 0, measured: 11, filled: 13, max_ratio: 1.6321,
      scale: [{ multiple: 5, over: 4 }], slippage: [{ bps: 10, drag: 300, return_pct: -1.5 }],
    };
    const text = textOf(await r.html(ModeStressView, { stress }));
    assert.match(text, /税费合计 127\.50 .*最长回撤期 18 个交易日.*1\.6321%.*未设硬上限/);
    assert.match(text, /5× 4 \/ 11 笔.*可测 11 \/ 13 笔买入/);
    assert.match(text, /10 bp 300\.00 -1\.50%/);
  });
});

// ------------------------------------------------------------------ 2026-12-24：没连上不等于没找到、没跑成能回去重跑、资金曲线提到前面

test("模式报告没读到分两种：明确没有才写「没找到」；没连上写「暂时没读到」并自动重试；回测中断线写明不用重新提交", async () => {
  await withRenderer(async (r) => {
    const { ModeReportBody } = await r.load("/src/verticals/finance/tactics/ModeReportPage.tsx");
    const show = async (props: object) => textOf(await render(r, createElement(ModeReportBody, props as any)));
    const offline = await show({ load: { state: "offline", why: "网络没连上" }, onRetry() {} });
    assert.match(offline, /暂时没读到这份模式回测：网络没连上 正在自动重试，连上后这里自己显示。回测记录不会因为这次没读到而丢。/);
    assert.match(offline, /现在再读一次/);
    assert.doesNotMatch(offline, /没找到|只留最近 20 次/);
    const running = record({ status: "running", report: null, stats: null, capital: null, finished_at: null });
    assert.match(await show({ load: { state: "ready", record: running, stale: true } }), /回测中.*暂时没读到进度，正在重新连接。回测在后台照常跑，不用重新提交。/);
    assert.doesNotMatch(await show({ load: { state: "ready", record: running } }), /暂时没读到进度/);
  });
});

test("没跑成、出错、取消的模式报告给「回到模式回测，重新回测」，落在这个模式的回测页签", async () => {
  await withRenderer(async (r) => {
    const { ModeReportBody } = await r.load("/src/verticals/finance/tactics/ModeReportPage.tsx");
    const html = (rec: ModeRunRecord) => render(r, createElement(ModeReportBody, { load: { state: "ready", record: rec } } as any));
    for (const rec of [
      record({ status: "cancelled", report: null, stats: null, capital: null }),
      record({ status: "refused", report: null, stats: null, capital: null, refused: { reason: "面板没算好", remedy: "等回补结束" } }),
      record({ status: "failed", report: null, stats: null, capital: null, error: "内部执行失败" }),
    ]) assert.match(await html(rec), /<a class="ts-jump" href="\/modes\?m=m1&amp;pane=history"[^>]*>回到模式回测，重新回测<\/a>/, rec.status);
    assert.doesNotMatch(await html(record()), /重新回测/, "跑成了的报告不需要");
  });
});

test("模式报告先看钱：资金、资金曲线排在模式配置和各项统计前面", async () => {
  await withRenderer(async (r) => {
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const t = textOf(await render(r, createElement(ModeReportView, { record: record() })));
    const at = (word: string) => { const i = t.indexOf(word); assert.ok(i >= 0, word); return i; };
    assert.ok(at("资金曲线") < at("单笔统计"), "曲线在单笔统计前");
    assert.ok(at("资金曲线") < at("仓位影响"), "曲线在仓位影响前");
    assert.ok(at("资金曲线") < at("各战法拆分"), "曲线在各战法拆分前");
  });
});

test("资金各格怎么算收进「资金」标题旁的说明按钮；计算程序的原话不动", async () => {
  await withRenderer(async (r) => {
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const squash = (s: string) => s.replace(/\s+/g, "");
    const html = await render(r, createElement(ModeReportView, { record: record() }));
    assert.match(html, /<button[^>]*aria-label="资金各项怎么算"/);
    const text = squash(textOf(html));
    for (const line of [
      "累计收益：区间最后一天的总资产 ÷ 初始资金 − 1，已扣费用和滑点。总资产 = 现金 + 持仓按当日收盘价的市值，所以含还没卖的持仓的浮动盈亏",
      "最大回撤：按每天收盘的总资产算：从之前的最高点跌到之后最低点的最大幅度",
      "已了结盈亏：已经卖出的各笔盈亏相加",
      "持仓浮动盈亏：还没卖的持仓按最后一天收盘价算的盈亏",
      "空仓日：收盘时一只股票都没持有的交易日",
    ]) assert.ok(text.includes(squash(line)), line);
    assert.ok(text.includes(squash("回测起点之前只有 39 个面板日可以预热")));
  });
});

test("头部的版本编号：一行直白的标题，点开才是几串编号；没有记下版本的旧报告写明只能当参考；不出现「引擎」「运行签名」「核验口径」", async () => {
  await withRenderer(async (r) => {
    const { ModeReportView } = await r.load("/src/verticals/finance/tactics/ModeReportView.tsx");
    const provenance = { snapshot: "0a055194e1f2aa", engine: "e77", rule: "r19", signature: "s42", execution: "strict" };
    const stamped = record({ report: { ...REPORT, header: { ...REPORT.header, provenance } } as ModeReport });
    const head = (html: string) => textOf(html.slice(0, html.indexOf("模式配置")));

    const withIds = head(await render(r, createElement(ModeReportView, { record: stamped })));
    assert.match(withIds, /严格执行 · 数据和规则的版本编号/);
    assert.match(withIds, /行情数据 0a055194e1f2aa 计算程序 e77 规则 r19 这次回测 s42/);
    assert.match(withIds, /「对比上一次」只拿同一版规则、同一段区间、同样费用、同一份行情数据算出来的报告来比/);
    // 「涨停池快照」是另一回事（哪几天有涨停池数据），照旧写；这里说的是版本编号那几行
    assert.doesNotMatch(withIds, /快照 [0-9a-f]|引擎|运行签名|核验口径|同快照/);

    const old = head(await render(r, createElement(ModeReportView, { record: record() })));
    assert.match(old, /这份报告是早先算的，没有记下规则和行情数据的版本，只能当参考/);
    assert.doesNotMatch(old, /版本编号|旧口径 · 仅供复核/);
  });
});
