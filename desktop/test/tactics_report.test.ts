// 回测报告页：渲染出来断言用户看得到的内容；纯函数（统计格写法、对比差值、样本去向）单测。
// 样本明细的筛选、排序、分页和 CSV 在服务端做，测试在 orchestrator/test/tactics.test.ts；这里只测拿到一页以后怎么画。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";

const MODEL = "/src/verticals/finance/tactics/reportModel.ts";
const squash = (s: string) => s.replace(/\s+/g, "");

type Obj = Record<string, any>;

const stats = (over: Obj = {}): Obj => ({
  n: 143, win_rate: 48.25, profit_loss_ratio: 1.31, avg_return: 0.42, avg_return_ci90: [-0.35, 1.19], median_return: -0.18, avg_excess: 0.31,
  max_gain: 21.4, max_loss: -12.7, max_consecutive_losses: 6, covered_days: 52, total_days: 60, low_sample: false, low_sample_reason: null, ...over,
});
const lowStats = (n: number): Obj => stats({
  n, win_rate: n ? 41.67 : null, profit_loss_ratio: null, avg_return: null, avg_return_ci90: null, median_return: n ? -0.6 : null, avg_excess: null,
  max_gain: n ? 8.8 : null, max_loss: n ? -5.5 : null, max_consecutive_losses: n ? 3 : null, covered_days: n ? 9 : null, total_days: n ? 60 : null,
  low_sample: true, low_sample_reason: n ? `只有 ${n} 笔，少于 20 笔，均值类读数不给` : "没有样本",
});
const sample = (over: Obj = {}): Obj => ({
  event_date: "2026-09-01", code: "600000", name: "浦发银行", status: "counted", status_label: "计入统计", buy_date: "2026-09-02", buy_price: 11.211,
  sell_date: "2026-09-03", sell_price: 10.889, exit_reason: "断板卖出", return_pct: -2.98, excess_pct: -3.35, holding: false, float_return_pct: null, ...over,
});
const SAMPLES = [
  sample(),
  sample({ event_date: "2026-09-02", code: "000001", name: "平安银行", return_pct: 6.05, excess_pct: 5.5, exit_reason: "到期卖出" }),
  sample({ event_date: "2026-11-30", code: "300750", name: "宁德时代", status: "holding", status_label: "还在持有，没有了结", sell_date: null, sell_price: null, exit_reason: null, return_pct: null, excess_pct: null, holding: true, float_return_pct: 3.21 }),
  sample({ event_date: "2026-09-05", code: "002579", name: "中京电子", status: "limit_open", status_label: "开盘涨停买不进", buy_date: null, buy_price: null, sell_date: null, sell_price: null, exit_reason: null, return_pct: null, excess_pct: null }),
];
const report = (over: Obj = {}): Obj => ({
  header: {
    ran_at: "2026-12-03T19:02:11+08:00", data_as_of: "2026-12-02",
    range: { requested_start: "2026-09-01", requested_end: "2026-12-02", start: "2026-09-01", end: "2026-12-02" },
    trading_days: 60, panel: { first: "2026-08-20", last: "2026-12-02", days: 68 },
    missing_dates: [{ date: "2026-10-20", reason: "前收对不上昨收，中间缺了交易日" }],
    no_package_weekdays: { count: 2, dates: ["2026-10-01", "2026-10-02"], note: "源站没有盘后包的工作日" },
    pool_snapshot_days: { count: 7, first: "2026-11-23", note: "更早的日子没有涨停池快照" },
    costs: { commission_bps: 2.5, slippage_pct: 0.1, ex_right: "adjust", note: "佣金按成交金额单边计" },
    notes: [],
  },
  tactic: { fill: { at: "open", skip_limit_open: true, defer_days: 0 } },
  rules_text: ["【选股范围】独立个股"],
  rules: [{ section: "选股范围", text: "独立个股" }, { section: "择股", text: "（全部满足）收盘涨停：是；连板数 = 1 板" }, { section: "回测成交", text: "T 日收盘后选股，T+1 开盘价买入" }],
  default_hold: 5,
  stats: stats(),
  tiers: [
    { hold_days: 1, stats: stats({ n: 150, win_rate: 44.1 }), holding: 0, ex_right_dropped: 0 },
    { hold_days: 5, stats: stats(), holding: 8, ex_right_dropped: 1 },
  ],
  distribution: [{ lo: null, hi: -10, label: "低于 -10%", count: 3 }, { lo: -10, hi: 0, label: "-10% ~ 0%", count: 71 }, { lo: 0, hi: 10, label: "0% ~ 10%", count: 64 }, { lo: 10, hi: null, label: "10% 及以上", count: 5 }],
  monthly: [{ month: "2026-09", n: 41, avg_return: 0.8, win_rate: 51.2, low_sample: false }, { month: "2026-12", n: 5, avg_return: -1.53, win_rate: 20, low_sample: true }],
  split: {
    ratio: 0.3, split_date: "2026-11-05",
    in_sample: { start: "2026-09-01", end: "2026-11-04", trading_days: 42, stats: stats({ n: 101, win_rate: 46.53 }) },
    out_of_sample: { start: "2026-11-05", end: "2026-12-02", trading_days: 18, stats: stats({ n: 42, win_rate: 52.38 }) },
    note: "按事件日的先后切，两段各自统计。",
  },
  funnel: {
    selected: 1830,
    items: [
      { id: "missing", label: "条件缺数据，无法判定", count: 12 },
      { id: "consecutive", label: "连续入选只算首次（前一交易日已入选）", count: 0 },
      { id: "rank_cut", label: "排序后不在每天前几只里", count: 1530 },
      { id: "no_buy_data", label: "买入日还没有行情（面板只到这里）", count: 5 },
      { id: "halted", label: "买入日停牌", count: 1 },
      { id: "limit_open", label: "开盘涨停买不进", count: 131 },
      { id: "ex_right", label: "持有期跨除权且无法复权，剔除", count: 0 },
      { id: "holding", label: "还在持有，没有了结", count: 8 },
      { id: "counted", label: "计入统计", count: 143 },
    ],
    sum: 1830, sum_matches: true, passed_before_rank: 1818,
    missing_by_condition: [{ condition: "连板数 = 1 板", count: 12 }],
    missing_examples: [{ event_date: "2026-09-01", code: "600519", name: "贵州茅台", conditions: ["连板数 = 1 板"] }],
    timing_blocked_days: 4, timing_missing_days: 1, note: "漏斗按默认持有档统计；各项相加等于选中数。",
  },
  samples: SAMPLES,
  event_days: 60,
  rejected_conditions: [{
    where: "择股", indicator: "first_seal", condition: "首封时间 ≤ 10:00", data_start: "2026-11-23", affected_days: 52, total_days: 60,
    reason: "这个指标本机从 2026-11-23 起才有", handling: "这些交易日里该条件不参与判定，按缺数据处理",
  }],
  disclosures: ["这是历史上符合这套规则的样本的统计，不是买卖建议，也不预测以后。", "平均收益的 90% 区间是正态近似，样本之间并不独立，区间偏窄。"],
  ...over,
});
const summary = (over: Obj = {}): Obj => ({
  run_id: "20261203-190211-abc123", owner: { kind: "tactic", id: "t1", version: 3 }, name: "二板确认", status: "done",
  started_at: "2026-12-03T19:02:10+08:00", finished_at: "2026-12-03T19:02:11+08:00",
  settings: { range: { months: 3 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 },
  stats: stats(), default_hold: 5, range: { start: "2026-09-01", end: "2026-12-02" }, trading_days: 60, data_as_of: "2026-12-02", refused: null, error: null, ...over,
});
const record = (over: Obj = {}, rep: Obj | null = report()): Obj => ({ ...summary(), tactic: {}, rules_text: [], report: rep, previous: null, ...over });
/** 服务端给的一页样本明细（run_samples 的形状） */
const samplePage = (rows: Obj[], over: Obj = {}): Obj => {
  const counts: Obj[] = [];
  for (const s of rows) { const hit = counts.find((c) => c.key === s.status); if (hit) hit.count += 1; else counts.push({ key: s.status, label: s.status_label, count: 1 }); }
  return { total_all: rows.length, counts, total: rows.length, page: 1, pages: 1, size: 50, from: rows.length ? 1 : 0, to: rows.length, rows, ...over };
};

async function mountView(r: Renderer) {
  const ui = await r.load("/src/verticals/finance/tactics/ReportView.tsx");
  const { MemoryRouter } = await r.load("react-router-dom");
  return (props: Obj) => squash(textOf(r.html(() => createElement(MemoryRouter, {}, createElement(ui.ReportView, props)), {})));
}

test("报告各节都在：头部、规则、统计、档位、分布、按月、样本内外、样本去向、缺数据的条件、明细、页脚", async () => {
  await withRenderer(async (r) => {
    const view = await mountView(r);
    const text = view({ record: record(), samplesFirst: samplePage(SAMPLES) });
    // 头部：哪条战法哪个版本、数据截止、区间和交易日、缺口日及原因
    assert.match(text, /二板确认v3/);
    assert.match(text, /出自战法「二板确认」第3版/);
    assert.match(text, /数据截止2026-12-02/);
    assert.match(text, /区间2026-09-01至2026-12-02交易日60天/);
    assert.match(text, /2026-10-20前收对不上昨收，中间缺了交易日/);
    assert.match(text, /有2个工作日源站没有盘后包/);
    assert.match(text, /涨停池快照：本机有7天，从2026-11-23起/);
    // 规则逐行用 Python 给的文字
    assert.match(text, /本次用的规则v3·只读，3行/);
    assert.match(text, /择股（全部满足）收盘涨停：是；连板数=1板/);
    // 统计格
    assert.match(text, /胜率48\.25%/);
    assert.match(text, /盈亏比1\.31/);
    assert.match(text, /笔数143/);
    assert.match(text, /平均收益\+0\.42%90%区间-0\.35%~\+1\.19%（正态近似，偏窄）/);
    assert.match(text, /中位收益-0\.18%/);
    assert.match(text, /平均超额\+0\.31%相对同期上证指数/);
    assert.match(text, /最大单笔盈利\+21\.40%/);
    assert.match(text, /最大单笔亏损-12\.70%/);
    assert.match(text, /最长连亏6笔/);
    assert.match(text, /覆盖交易日52\/60/);
    // 档位：默认档标出来，还在持有和除权剔除各自一列
    assert.match(text, /1日15044\.10%/);
    assert.match(text, /5日默认14348\.25%1\.31\+0\.42%-0\.18%\+0\.31%\+21\.40%-12\.70%81/);
    // 分布的每档笔数有文字版
    assert.match(text, /低于-10%3-10%~0%710%~10%6410%及以上5/);
    // 按月：样本少的月份标出来
    assert.match(text, /2026-0941\+0\.80%51\.20%/);
    assert.match(text, /2026-12样本少5-1\.53%20\.00%/);
    // 样本内外
    assert.match(text, /后30%的交易日留作样本外，从2026-11-05起/);
    assert.match(text, /笔数10142胜率46\.53%52\.38%/);
    assert.match(text, /按事件日的先后切，两段各自统计。/);
    // 样本去向：选中 → 去掉 → 计入，逐项列出，0 的也在
    assert.match(text, /选中1830→去掉1687→计入143/);
    assert.match(text, /−条件缺数据，无法判定120\.7%/);
    assert.match(text, /−连续入选只算首次（前一交易日已入选）00\.0%/);
    assert.match(text, /−排序后不在每天前几只里153083\.6%/);
    assert.match(text, /−开盘涨停买不进1317\.2%/);
    assert.match(text, /−买入日停牌10\.1%/);
    assert.match(text, /计入统计1437\.8%/);
    assert.match(text, /排序前条件满足：1818个股票·日择时没过：4天择时缺数据：1天/);
    assert.match(text, /缺数据的是哪些条件（1条）连板数=1板12/);
    assert.match(text, /2026-09-01贵州茅台600519：连板数=1板/);
    assert.doesNotMatch(text, /各项相加对不上选中数/);
    // 缺数据的条件
    assert.match(text, /择股首封时间≤10:00数据起点：2026-11-23\|受影响52\/60个交易日/);
    assert.match(text, /这些交易日里该条件不参与判定，按缺数据处理/);
    // 明细：去向筛选带计数；持有中的显示浮动收益；没买进的不写 0
    assert.match(text, /全部4计入统计2还在持有，没有了结1开盘涨停买不进1/);
    assert.match(text, /事件日股票题材去向买入买入时间卖出卖出原因收益超额/, "开盘买的战法没有「触发的买点组」一列");
    assert.match(text, /2026-09-01浦发银行600000—计入统计2026-09-0211\.21开盘2026-09-0310\.89断板卖出-2\.98%-3\.35%/);
    assert.match(text, /2026-11-30宁德时代300750—还在持有，没有了结2026-09-0211\.21开盘还在持有—\+3\.21%浮动—/);
    assert.match(text, /中京电子002579—开盘涨停买不进没买进—————/);
    assert.doesNotMatch(text, /分钟数据覆盖/, "没用到分钟线就不显示分钟数据覆盖");
    assert.match(text, /2026-09-02平安银行000001—计入统计2026-09-0211\.21开盘/);
    assert.match(text, /第1–4条，共4条/);
    assert.match(text, /导出CSV/);
    // 键盘怎么用写在表下面；表体能拿到焦点
    assert.match(text, /点一下表格后：JK上下移动，Enter打开这只股票/);
    // 两种时间的口径写明：几点跑的按这台电脑的时区，日期是交易日（北京时间）
    assert.match(text, /回测时间(?:\d{4}-)?\d\d-\d\d\d\d:\d\d（UTC[+-]?[\d:]*）/);
    assert.match(text, /回测时间按这台电脑的时区（UTC[+-]?[\d:]*）显示；数据截止、区间和表里的日期都是交易日，北京时间。/);
    // 页脚：免责声明、成交假设、披露逐条
    assert.match(text, /历史统计不代表未来收益，不构成投资建议/);
    assert.match(text, /佣金万2\.5（单边）·滑点0\.1%·跨除权按因子复权/);
    assert.match(text, /T日收盘后选股，T\+1开盘价买入/);
    assert.match(text, /这是历史上符合这套规则的样本的统计，不是买卖建议，也不预测以后。/);
    assert.match(text, /平均收益的90%区间是正态近似，样本之间并不独立，区间偏窄。/);
  });
});

test("盘中买点的战法：样本去向有缺分钟数据和买点没触发；明细多买入时间、触发的买点组、题材；有分钟数据覆盖说明", async () => {
  await withRenderer(async (r) => {
    const view = await mountView(r);
    const items = [
      { id: "missing", label: "条件缺数据，无法判定", count: 0 }, { id: "rank_cut", label: "排序后不在每天前几只里", count: 50 },
      { id: "no_minute", label: "缺分钟数据（买入日这只股票不在分钟池，或分钟线还没回补到那天）", count: 7 },
      { id: "no_trigger", label: "盘中买点没有触发", count: 12 }, { id: "counted", label: "计入统计", count: 31 },
    ];
    const rep = report({
      tactic: { fill: { at: "intraday", skip_limit_open: true, defer_days: 0 }, buy_groups: [{ name: "竞价弱转强", items: [] }] },
      funnel: { ...report().funnel, selected: 100, items, sum: 100, sum_matches: true },
      minute: { used: true, missing_hold_days: 3, note: "missing_hold_days = 要用分钟线判「跌破分时均价」、而那天这只持仓没有分钟线的持仓·日数" },
    });
    const rows = [
      { ...SAMPLES[0], buy_time: 932, buy_group: 0, theme: "碳基半导体", buy_time_text: "09:32", buy_group_text: "第 1 组「竞价弱转强」", theme_text: "碳基半导体" },
      { ...SAMPLES[3], status: "no_minute", status_label: "缺分钟数据（买入日这只股票不在分钟池，或分钟线还没回补到那天）", theme_text: null },
    ];
    const text = view({ record: record({}, rep), samplesFirst: { ...samplePage(rows), counts: [{ key: "counted", label: "计入统计", count: 1 }, { key: "no_minute", label: "缺分钟数据", count: 1 }] } });
    assert.match(text, /−缺分钟数据（买入日这只股票不在分钟池，或分钟线还没回补到那天）77\.0%/);
    assert.match(text, /−盘中买点没有触发1212\.0%/);
    assert.match(text, /分钟数据覆盖这次回测用到了1分钟线买入日缺分钟数据：7笔不顺延、不计入统计盘中买点没触发：12笔跌破分时均价没判的持仓·日：3那天这只持仓没有分钟线，这个卖点不判/);
    assert.doesNotMatch(text, /missing_hold_days/);
    assert.match(text, /只覆盖分钟池：当日或前两个交易日触及过涨停的沪深股票/);
    assert.match(text, /事件日股票题材去向买入买入时间触发的买点组卖出/);
    assert.match(text, /浦发银行600000碳基半导体计入统计2026-09-0211\.2109:32第1组「竞价弱转强」2026-09-03/);
    assert.match(text, /中京电子002579—缺分钟数据（买入日这只股票不在分钟池，或分钟线还没回补到那天）没买进——/);
    assert.match(text, /全部2计入统计1缺分钟数据1/);
  });
});

test("样本不足 20 笔时均值类写原因，不写 0；没有样本、没切样本外、条件都有数据也各有写法", async () => {
  await withRenderer(async (r) => {
    const view = await mountView(r);
    const low = view({ record: record({}, report({ stats: lowStats(12), tiers: [{ hold_days: 5, stats: lowStats(12), holding: 0, ex_right_dropped: 0 }], split: null, rejected_conditions: [] })) });
    assert.match(low, /盈亏比样本不足20笔/);
    assert.match(low, /平均收益样本不足20笔/);
    assert.match(low, /平均超额样本不足20笔/);
    assert.match(low, /胜率41\.67%/);          // 胜率、中位数照给
    assert.match(low, /中位收益-0\.60%/);
    assert.match(low, /只有12笔，少于20笔，均值类读数不给/);
    assert.doesNotMatch(low, /平均收益\+?0\.00%/);
    assert.match(low, /没有切样本外/);
    assert.match(low, /所有条件在整个区间都有数据/);

    const none = view({ record: record({}, report({ stats: lowStats(0), tiers: [], monthly: [], samples: [], distribution: [] })), samplesFirst: samplePage([]) });
    assert.match(none, /胜率没有样本/);
    assert.match(none, /平均收益没有样本/);
    assert.match(none, /覆盖交易日没有样本/);
    assert.match(none, /没有计入统计的样本，画不出分布/);
    assert.match(none, /没有进入每天前几只的样本/);
    // 明细还没取到（首屏不等它）：写正在读取，不写成没有样本
    assert.match(low, /正在读取样本明细…/);
    assert.doesNotMatch(low, /没有进入每天前几只的样本/);

    const noSplitDate = view({ record: record({}, report({ split: { ...report().split, split_date: null } })) });
    assert.match(noSplitDate, /交易日太少，切不出样本外/);

    const noStart = view({ record: record({}, report({ rejected_conditions: [{ ...report().rejected_conditions[0], data_start: null }] })) });
    assert.match(noStart, /数据起点：本机没有这个指标/);

    const bad = view({ record: record({}, report({ funnel: { ...report().funnel, sum: 1829, sum_matches: false } })) });
    assert.match(bad, /各项相加对不上选中数（相加1829，选中1830）/);
  });
});

test("区间被夹过要写出来；预设写「预设」；对比上一次：没有上一次时关着并说明，有时逐格写上次的值和差值", async () => {
  await withRenderer(async (r) => {
    const view = await mountView(r);
    const ui = await r.load("/src/verticals/finance/tactics/ReportView.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const clamped = report();
    clamped.header.range.requested_start = "2026-06-01";
    clamped.header.notes = ["请求从 2026-06-01 起，本机面板从 2026-08-20 才有"];
    const preset = view({ record: record({ owner: { kind: "preset", id: "first_board", version: null }, name: "首板" }, clamped) });
    assert.match(preset, /用这条战法新建模式/);
    assert.match(preset, /首板预设/);
    assert.match(preset, /要的是2026-06-01至2026-12-02，本机面板只有2026-08-20至2026-12-02/);
    assert.doesNotMatch(preset, /面板还在补/);
    // 回补进行中跑的回测：头部多一条实际区间说明，并写明哪一段已下载、还没算好
    const busy = report();
    busy.header.notes = ["请求从 2025-12-03 起；2025-04-07 至 2026-04-02 的行情已下载但派生数据还没算好（面板正在回补历史），这次用已算好的最长连续段，实际从 2026-04-03 起算"];
    busy.header.panel = { first: "2026-04-03", last: "2026-12-02", days: 163, files: { first: "2025-04-07", last: "2026-12-02", days: 404 },
      pending: { count: 241, first: "2025-04-07", last: "2026-04-02", reason: "要等这一轮回补结束后一起算" },
      updating: { active: true, inferred: false, pid: 1, since: null, action: "build", range: null, phase: "fetch", current: "2025-04-07", text: "另一个任务正在回补历史 2024-12-02 至 2026-04-02" } };
    const busyText = view({ record: record({}, busy) });
    assert.match(busyText, /这次用已算好的最长连续段，实际从2026-04-03起算/);
    assert.match(busyText, /跑这次回测时面板还在补：另一个任务正在回补历史2024-12-02至2026-04-02。2025-04-07至2026-04-02的行情已下载、派生数据还没算好，这次没用到/);
    assert.match(preset, /请求从2026-06-01起，本机面板从2026-08-20才有/);
    assert.match(preset, /对比上一次没有上一次/);
    assert.doesNotMatch(preset, /上次48/);

    const prev = summary({ run_id: "old", owner: { kind: "tactic", id: "t1", version: 2 }, stats: stats({ n: 120, win_rate: 45, avg_return: 0.92, profit_loss_ratio: 1.5 }), range: { start: "2026-06-01", end: "2026-09-01" } });
    const off = view({ record: record({ previous: prev }) });
    assert.doesNotMatch(off, /上次45\.00%/);      // 开关没开就不显示
    assert.doesNotMatch(off, /没有上一次/);
    const on = view({ record: record({ previous: prev }), defaultCompare: true });
    assert.match(on, /上一次：.*·v2·2026-06-01至2026-09-01/);
    assert.match(on, /两次区间不同，只能粗看/);
    assert.match(on, /两次不是同一个版本的规则/);
    assert.match(on, /差值=这次减上一次，↑变大、↓变小，只说数字的方向。/);
    assert.match(on, /胜率48\.25%上次45\.00%↑3\.25/);
    assert.match(on, /盈亏比1\.31上次1\.50↓0\.19/);
    assert.match(on, /笔数143上次120↑23/);
    assert.match(on, /上次\+0\.92%↓0\.50/);
    // 上一次那份报告读不到：各表不加差值列，写明原因
    assert.match(on, /上一次的报告文件读不到，下面各表没有差值可比/);
    assert.doesNotMatch(on, /较上次/);

    // 上一次的报告在：档位、按月、样本内外、样本去向各表多出「较上次」一列，按同一行（持有天数、月份、去向）比
    const previous_report = {
      default_hold: 5, stats: prev.stats,
      tiers: [{ hold_days: 5, stats: stats({ n: 120, win_rate: 45, avg_return: 0.92, profit_loss_ratio: 1.5 }), holding: 3, ex_right_dropped: 1 }],
      monthly: [{ month: "2026-09", n: 30, avg_return: 1.3, win_rate: 51.2, low_sample: false }],
      split: { ...report().split, in_sample: { ...report().split.in_sample, stats: stats({ n: 90, win_rate: 50 }) }, out_of_sample: { ...report().split.out_of_sample, stats: stats({ n: 42, win_rate: 52.38 }) } },
      funnel: { selected: 1700, items: [{ id: "rank_cut", label: "排序后不在每天前几只里", count: 1500 }, { id: "counted", label: "计入统计", count: 120 }] },
    };
    const full = r.html(() => createElement(MemoryRouter, {}, createElement(ui.ReportView, { record: record({ previous: prev, previous_report }), defaultCompare: true })), {});
    const ft = squash(textOf(full));
    assert.doesNotMatch(ft, /上一次的报告文件读不到/);
    // 档位：5 日档和上次的 5 日档比；1 日档上次没有，写没法比
    assert.match(ft, /5日默认143↑2348\.25%↑3\.251\.31↓0\.19\+0\.42%↓0\.50-0\.18%持平\+0\.31%持平\+21\.40%持平-12\.70%持平8↑51持平/);
    assert.match(ft, /1日150没法比44\.10%没法比/);
    // 按月：同月比；上次没有的月份没法比
    assert.match(ft, /2026-0941↑11\+0\.80%↓0\.5051\.20%持平/);
    assert.match(ft, /2026-12样本少5没法比-1\.53%没法比20\.00%没法比/);
    // 样本内外：样本内比样本内，样本外比样本外
    assert.match(ft, /笔数101↑1142持平胜率46\.53%↓3\.4752\.38%持平/);
    // 样本去向：按去向比；上次没有的去向没法比
    assert.match(ft, /选中1830↑130100\.0%/);
    assert.match(ft, /−排序后不在每天前几只里1530↑3083\.6%/);
    assert.match(ft, /−条件缺数据，无法判定12没法比0\.7%/);
    assert.match(ft, /计入统计143↑237\.8%/);
    // 差值只改文字颜色：变大用涨色、变小用跌色、持平和没法比是灰字；不铺底色
    assert.match(full, /class="num whitespace-nowrap text-up[^"]*"[^>]*data-delta="up">↑23</);
    assert.match(full, /class="num whitespace-nowrap text-down[^"]*"[^>]*data-delta="down">↓0\.50</);
    assert.match(full, /class="num whitespace-nowrap text-3[^"]*"[^>]*data-delta="flat">持平</);
    assert.doesNotMatch(full, /data-delta[^>]*class="[^"]*bg-/);
    for (const m of full.matchAll(/<(?:span|td)[^>]*data-delta="[^"]*"[^>]*>/g)) assert.doesNotMatch(m[0], /bg-|background/);
    // 上一次没切样本外：样本内外那张表写明没法比
    const noPrevSplit = squash(textOf(r.html(() => createElement(MemoryRouter, {}, createElement(ui.ReportView, { record: record({ previous: prev, previous_report: { ...previous_report, split: null } }), defaultCompare: true })), {})));
    assert.match(noPrevSplit, /上一次没有切出样本外，这张表没法比。/);

    const same = view({ record: record({ previous: summary({ run_id: "old" }) }), defaultCompare: true });
    assert.doesNotMatch(same, /只能粗看/);
    assert.match(same, /胜率48\.25%上次48\.25%持平/);
    // 开关没开：哪张表都没有「较上次」
    assert.doesNotMatch(squash(textOf(r.html(() => createElement(MemoryRouter, {}, createElement(ui.ReportView, { record: record({ previous: prev, previous_report: { default_hold: 5, stats: prev.stats, tiers: [], monthly: [], split: null, funnel: null } }) })), {}))), /较上次/);
  });
});

test("报告页的几种状态：回测中（能取消）、已取消、被拒绝原样写原因和怎么办、出错、找不到", async () => {
  await withRenderer(async (r) => {
    const page = await r.load("/src/verticals/finance/tactics/ReportPage.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (load: Obj) => r.html(() => createElement(MemoryRouter, {}, createElement(page.TacticReportBody, { load })), {});
    const view = (load: Obj) => squash(textOf(html(load)));
    const runningRec = record({ status: "running", finished_at: null, stats: null }, null);
    const trail = (query: string) => r.html(() => createElement(MemoryRouter,
      { initialEntries: ["/modes/report/record?" + query] }, createElement(page.TacticReportBody, {
        load: { state: "ready", record: runningRec },
      })), {});
    const fromMode = trail("m=m1&pane=rules&sourceRun=20261203-213323-a1b2c3&tactic=other&version=5&simulate=another");
    assert.match(fromMode, /aria-label="报告位置"/);
    assert.match(textOf(fromMode), /交易模式.*模式报告.*战法详情.*战法报告/);
    assert.match(fromMode, /href="\/modes\?m=m1&amp;pane=rules"/);
    assert.match(fromMode, /href="\/modes\/mode-report\/20261203-213323-a1b2c3"/);
    assert.match(fromMode, /href="\/modes\?m=m1&amp;pane=rules&amp;tactic=t1&amp;version=3"/);
    assert.doesNotMatch(fromMode, /战法库|←|tactic=other|simulate=/);
    assert.doesNotMatch(trail("m=m1&sourceRun=..%2F..%2Fsettings&returnTo=%2Fsettings"), /mode-report|settings/);
    assert.match(view({ state: "ready", record: runningRec }), /二板确认v3回测中/);
    // 回测中旁边有「取消」；正在取消时按钮不能再点；没取消成写原因
    const withCancel = (cancel: Obj) => r.html(() => createElement(MemoryRouter, {}, createElement(page.TacticReportBody, { load: { state: "ready", record: runningRec }, cancel })), {});
    const idle = withCancel({ onCancel() {}, busy: false, error: "" });
    assert.match(squash(textOf(idle)), /回测中取消/);
    assert.match(idle, /<button[^>]*title="停掉这次回测；不留半截的统计"[^>]*>/);
    assert.doesNotMatch(idle, /<button[^>]*disabled=""[^>]*title="停掉这次回测/);
    assert.match(withCancel({ onCancel() {}, busy: true, error: "" }), /<button[^>]*disabled=""[^>]*>/);
    assert.match(squash(textOf(withCancel({ onCancel() {}, busy: false, error: "这次回测已经结束了" }))), /没取消成：这次回测已经结束了/);
    // 已取消：写明没有统计、不留半截结果；不出现统计格
    const cancelled = view({ state: "ready", record: record({ status: "cancelled", stats: null }, null) });
    assert.match(cancelled, /这次回测已取消，没有生成统计。/);
    assert.match(cancelled, /取消的回测不留半截结果/);
    assert.doesNotMatch(cancelled, /胜率|回测出错/);
    const refused = html({ state: "ready", record: record({ status: "refused", stats: null, refused: { reason: "面板 2026-08-07 还没有算派生列", remedy: "先把面板补完再回测" } }, null) });
    assert.match(squash(textOf(refused)), /这次没跑成，没有生成统计。面板2026-08-07还没有算派生列怎么办：先把面板补完再回测/);
    assert.match(refused, /href="\/modes\?tactic=t1&amp;version=3"/);
    assert.match(view({ state: "ready", record: record({ status: "failed", stats: null, error: "战法回测内部执行失败（KeyError）" }, null) }), /回测出错，没有生成统计。战法回测内部执行失败（KeyError）/);
    const missing = html({ state: "missing", why: "没有这次回测" });
    assert.match(squash(textOf(missing)), /这份回测没找到：没有这次回测.*交易模式/);
    assert.match(missing, /href="\/modes"/);
    const preset = html({ state: "ready", record: record({ owner: { kind: "preset", id: "first_board", version: null } }) });
    assert.match(preset, /href="\/modes\?preset=first_board"/);
  });
});

test("独立战法报告按地址匹配个人模式和战法版本，找不到时不借用其他模式", async () => {
  await withRenderer(async r => {
    const { TacticReportBody } = await r.load("/src/verticals/finance/tactics/ReportPage.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const { tacticsViewQuery } = await r.load("/src/verticals/finance/tactics/tacticsViewQuery.ts");
    const client = r.queryClient();
    const own = { id:"m2", name:"我的组合", refs:[{kind:"tactic",id:"t1",version:3}] };
    client.setQueryData(tacticsViewQuery.queryKey, {
      modes:[{id:"m1", name:"其他组合", refs:[]}, own], examples:[{id:"system", example:{}, name:"系统组合", refs:[]}],
    });
    const draw = (id: string, version = 3, extra = "") => r.html(() => createElement(MemoryRouter,
      { initialEntries: ["/modes/report/record?m=" + id + "&pane=rules" + extra] },
      createElement(TacticReportBody, { load:{state:"ready",record:record({owner:{kind:"tactic",id:"t1",version}})} })), {}, {client});
    const current = draw("m2");
    assert.match(textOf(current), /查看「我的组合」.*另建模式/);
    assert.match(current, /href="\/modes\?m=m2&amp;pane=rules"/);
    assert.doesNotMatch(current, /addTo=|其他组合/);
    const library = draw("m2", 3, "&workspace=tactics&date=2026-12-18");
    assert.match(library, /href="\/modes\?m=m2&amp;workspace=tactics&amp;pane=rules&amp;date=2026-12-18"[^>]*>战法库<\/a>/);
    assert.match(library, /href="\/modes\?m=m2&amp;pane=rules&amp;date=2026-12-18"[^>]*>查看「我的组合」<\/a>/);
    assert.match(library, /href="\/modes\?m=m2&amp;workspace=tactics&amp;pane=rules&amp;date=2026-12-18&amp;tactic=t1&amp;version=3"[^>]*>战法详情<\/a>/);
    const other = draw("m2", 2);
    assert.match(textOf(other), /加入「我的组合」/);
    assert.match(other, /simulate=t1&amp;version=2.*&amp;m=m2&amp;pane=rules&amp;addTo=m2/);
    for (const id of ["removed", "system", "..%2Fsettings"]) {
      const html = draw(id);
      assert.match(textOf(html), /用这条战法新建模式/);
      assert.doesNotMatch(html, /addTo=|其他组合|我的组合|settings/);
    }
    client.clear();
  });
});

test("隐私模式下战法报告保留逐日明细和样本，不画净值曲线或提供曲线定位", async () => {
  await withRenderer(async r => {
    const { TacticReportBody } = await r.load("/src/verticals/finance/tactics/ReportPage.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const nav = {
      available:true, hold_days:5, trades:[], skipped:0, closed:0, return_pct:0, max_drawdown_pct:0,
      win_rate:null, avg_return_pct:null, points:["2026-09-01","2026-09-02"].map(date => ({
        date, nav:1, return_pct:0, day_pct:0, drawdown_pct:0, cash_pct:100, buys:0, sells:0, holdings:0,
      })),
    };
    const load = {state:"ready", record:record({}, report({nav}))};
    const draw = (hide: boolean) => r.html(() => createElement(MemoryRouter, {},
      createElement(TacticReportBody, {load, hide})), {});
    const shown = draw(false);
    assert.match(shown, /aria-label="收益曲线"/);
    assert.match(textOf(shown), /净值 1\.00 → 1\.0000.*查看收益曲线/);
    const hidden = draw(true);
    assert.match(textOf(hidden), /隐私模式已隐藏净值曲线.*当日明细.*点日期查看当日明细.*样本研究/);
    assert.doesNotMatch(hidden, /aria-label="收益曲线"|查看收益曲线|定位曲线|1\.0000|aria-valuetext="2026-09-02，累计收益/);
  });
});

test("组合战法贡献隐藏时，正负金额显示为相同的中性色", async () => {
  await withRenderer(async r => {
    const { ModePerformance } = await r.load("/src/verticals/finance/tactics/ModeDesk.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const mode = {id:"m1", version:1, last_run:{run_id:"run",status:"done"},
      refs:[{index:0, kind:"tactic",id:"t1",version:3,name:"我的战法",enabled:true}]};
    const draw = (pnl: number, hide: boolean) => r.html(() => createElement(MemoryRouter, {},
      createElement(ModePerformance, { mode, hide, cells:[], record:{
        run_id:"run", mode_version:1, report:{
          capital:{initial:200000,flat_days_pct:0,max_drawdown:{pct:0}},
          strategies:[{index:0,id:"t1",version:3,n:10,win_rate:40,pnl}],
        },
      } })), {});
    assert.match(draw(8123, false), /text-up">\+8,123/);
    assert.match(draw(-8123, false), /text-down">-8,123/);
    const hidden = draw(-8123, true);
    assert.match(textOf(hidden), /我的战法.*••••/);
    assert.doesNotMatch(hidden, /8,123|text-up|text-down/);
    assert.equal(hidden, draw(8123, true));
  });
});

test("纯函数：统计格写法、对比差值、样本去向占比", async () => {
  await withRenderer(async (r) => {
    const m = await r.load(MODEL);
    const cells = m.statCells(lowStats(12));
    const by = (k: string) => cells.find((c: Obj) => c.key === k);
    assert.equal(by("avg_return").text, "样本不足 20 笔");
    assert.equal(by("avg_return").value, null);
    assert.equal(by("win_rate").text, "41.67%");
    assert.equal(m.statCells(lowStats(0)).find((c: Obj) => c.key === "win_rate").text, "没有样本");
    // 样本够但某个读数是 null（比如没有亏损，盈亏比算不出）：不说成样本不足
    assert.equal(m.statCells(stats({ profit_loss_ratio: null })).find((c: Obj) => c.key === "profit_loss_ratio").text, "没算出来");
    // 报告给了盈亏比没有数的原因：照写
    const noLoss = m.statCells(stats({ profit_loss_ratio: null, profit_loss_ratio_reason: "没有亏损的样本，盈亏比没有分母" })).find((c: Obj) => c.key === "profit_loss_ratio");
    assert.deepEqual([noLoss.text, noLoss.missing, noLoss.value], ["没有亏损的样本，盈亏比没有分母", true, null]);
    assert.equal(m.statText(stats(), "max_loss"), "-12.70%");

    const cmp = await r.load("/src/verticals/finance/tactics/compare.ts");
    const d = cmp.statDeltas(stats(), stats({ win_rate: 50, n: 143, avg_return: null }));
    const dk = (k: string) => d.find((x: Obj) => x.key === k);
    assert.deepEqual([dk("win_rate").delta.dir, dk("win_rate").delta.text, dk("win_rate").prevText], ["down", "↓1.75", "50.00%"]);
    assert.match(dk("win_rate").delta.title, /上次 50\.00%，这次少 1\.75 个百分点/);
    assert.deepEqual([dk("n").delta.dir, dk("n").delta.text], ["flat", "持平"]);
    assert.deepEqual([dk("avg_return").delta.dir, dk("avg_return").delta.text], ["none", "没法比"]);
    // deltaOf：四种单位；任一边没有数是没法比，不当成 0；差得比显示精度还小算持平
    assert.deepEqual([cmp.deltaOf(12, 9, "int").text, cmp.deltaOf(9, 12, "int").text, cmp.deltaOf(5, 5, "int").text], ["↑3", "↓3", "持平"]);
    assert.equal(cmp.deltaOf(1234567, 1000000, "money").text, "↑234,567");
    assert.match(cmp.deltaOf(1234567, 1000000, "money").title, /这次多 234,567 元/);
    assert.equal(cmp.deltaOf(1.31, 1.5, "num").text, "↓0.19");
    assert.equal(cmp.deltaOf(0.4201, 0.42, "pp").dir, "flat");
    for (const [a, b] of [[null, 1], [1, null], [undefined, 1], [NaN, 1], [1, Infinity]] as const) assert.equal(cmp.deltaOf(a, b, "pp").dir, "none");
    assert.equal(cmp.deltaOf(0, 0, "int").dir, "flat");
    // statDelta：上一次没有这一行
    assert.deepEqual([cmp.statDelta(stats(), null, "win_rate").dir, cmp.statDelta(stats(), undefined, "n").title], ["none", "上一次没有这一行"]);
    assert.equal(cmp.statDelta(stats(), stats({ n: 100 }), "n").text, "↑43");
    assert.equal(cmp.prevRow([{ k: 1 }, { k: 2 }], (x: Obj) => x.k === 2).k, 2);
    assert.equal(cmp.prevRow(null, () => true), null);
    assert.deepEqual([cmp.prevFunnelCount({ items: [{ id: "a", label: "", count: 7 }] }, "a"), cmp.prevFunnelCount({ items: [] }, "a"), cmp.prevFunnelCount(null, "a")], [7, null, null]);

    const f = m.funnelRows(report().funnel);
    assert.equal(f.selected, 1830); assert.equal(f.counted, 143); assert.equal(f.removed, 1687);
    assert.equal(f.dropped.length, 8);
    assert.equal(f.dropped.find((x: Obj) => x.id === "rank_cut").shareText, "83.6%");
    assert.equal(f.dropped.find((x: Obj) => x.id === "halted").shareText, "0.1%");
    assert.equal(m.sharePct(1 / 3049), "<0.1%");
    assert.equal(m.sharePct(0), "0.0%");
    // 选中是 0：占比不出 NaN
    const empty = m.funnelRows({ ...report().funnel, selected: 0, items: report().funnel.items.map((x: Obj) => ({ ...x, count: 0 })) });
    assert.ok(empty.dropped.every((x: Obj) => x.share === null && x.shareText === "—"));
    assert.equal(empty.countedRow.shareText, "—");

    assert.deepEqual(m.compareNote(record()), { available: false, reason: "没有上一次", version: "", range: "", caveats: [] });
    assert.equal(m.compareNote(record({ previous: summary({ status: "refused", stats: null }) })).reason, "上一次没有跑出统计");
    const c = m.compareNote(record({ previous: summary({ settings: { range: { months: 3 }, commission_bps: 5, slippage_pct: 0.1, oos_ratio: 0.3 } }) }));
    assert.deepEqual(c.caveats, ["两次的佣金、滑点或样本外比例不同"]);
  });
});

test("样本明细：翻页状态、筛选计数、读取中和读不到；收益列显示哪个数；回报告的地址", async () => {
  await withRenderer(async (r) => {
    const ui = await r.load("/src/verticals/finance/tactics/Samples.tsx");
    const m = await r.load(MODEL);
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (props: Obj) => r.html(() => createElement(MemoryRouter, {}, createElement(ui.TacticSamples, props)), {});
    // 服务端给的是第 3 页（共 120 条）：页码、条数、上一页 / 下一页
    const p3 = html({ record: { run_id: "r1" }, first: samplePage(SAMPLES.slice(0, 2), { total_all: 131, total: 120, page: 3, pages: 3, from: 101, to: 120, counts: [{ key: "counted", label: "计入统计", count: 120 }, { key: "holding", label: "还在持有，没有了结", count: 11 }] }) });
    const t3 = squash(textOf(p3));
    assert.match(t3, /排序后进了每天前几只的131条/);
    assert.match(t3, /全部131计入统计120还在持有，没有了结11/);
    assert.match(t3, /第101–120条，共120条/);
    assert.match(t3, /上一页3\/3下一页/);
    // 表体能拿到焦点，写了键盘怎么用；每行能点
    assert.match(p3, /<tbody[^>]*tabindex="0"[^>]*data-row-nav=""[^>]*aria-keyshortcuts="J K Enter"/);
    assert.match(p3, /aria-label="样本明细，J K 上下移动，回车打开这只股票"/);
    // 没给第一页：正在读取，导出按钮先不能点
    const loading = html({ record: { run_id: "r1" } });
    assert.match(squash(textOf(loading)), /正在读取样本明细…/);
    assert.match(loading, /<button[^>]*disabled=""[^>]*>[\s\S]*?导出 CSV/);
    // 这个去向下没有 / 一条都没有
    assert.match(squash(textOf(html({ record: { run_id: "r1" }, first: samplePage([], { total_all: 9 }) }))), /这个去向下没有样本。/);
    assert.match(squash(textOf(html({ record: { run_id: "r1" }, first: samplePage([]) }))), /没有进入每天前几只的样本。/);

    assert.deepEqual(ui.shownReturn(SAMPLES[0]), { value: -2.98, floating: false });
    assert.deepEqual(ui.shownReturn(SAMPLES[2]), { value: 3.21, floating: true });
    assert.equal(m.tacticDetailHref(record().owner, m.reportOrigin("")), "/modes?tactic=t1&version=3");
    // 筛选、排序、分页和 CSV 不在页面上再算一遍
    for (const gone of ["selectSamples", "samplesCsv", "pageOf", "csvField", "statusCounts"]) assert.equal(m[gone], undefined, `${gone} 应该只在服务端`);
  });
});

test("回测样本不登记给 AI：tactics 目录不引用页面上下文登记", () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/verticals/finance/tactics");
  const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(ts|tsx)$/.test(f));
  assert.ok(files.length > 0);
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    assert.doesNotMatch(src, /core\/ai\/pageContext|useAiPage|useAiDraft|AiPageProvider/, `${f} 不该把战法或回测样本登记进 AI 的页面上下文`);
  }
});


test("样本去向仅在明细支持该状态且数量对得上时开放筛选", async () => {
  await withRenderer(async r => {
    const { ReportView } = await r.load("/src/verticals/finance/tactics/ReportView.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const samplesFirst = samplePage(SAMPLES, { counts: [
      { key: "counted", label: "计入统计", count: 143 },
      { key: "limit_open", label: "开盘涨停买不进", count: 20 },
    ] });
    const html = r.html(() => createElement(MemoryRouter, {}, createElement(ReportView, { record: record(), samplesFirst })), {});
    assert.match(html, /aria-label="查看计入统计的 143 条样本"/);
    assert.doesNotMatch(html, /aria-label="查看(?:开盘涨停买不进|排序后不在每天前几只里)的/);
  });
});

test("收益报告分开显示路径收益与单笔收益，当日贡献只读取截至当天的持仓标记", async () => {
  await withRenderer(async r => {
    const nav = {
      available: true, hold_days: 2, skipped: 1, return_pct: 2, max_drawdown_pct: 0,
      avg_return_pct: 6, win_rate: 100, closed: 1,
      points: [
        { date:"2026-11-30", nav:1, return_pct:0, day_pct:0, drawdown_pct:0, buys:0, sells:0, holdings:0, cash_pct:100 },
        { date:"2026-12-01", nav:1.01, return_pct:1, day_pct:1, drawdown_pct:0, buys:1, sells:0, holdings:1, cash_pct:50/1.01 },
        { date:"2026-12-02", nav:1.02, return_pct:2, day_pct:1/1.01, drawdown_pct:0, buys:1, sells:1, holdings:1, cash_pct:53/1.02 },
      ],
      trades: [
        { code:"600002", name:"模拟甲", event_date:"2026-11-30", buy_date:"2026-12-01", sell_date:"2026-12-02",
          allocated:.5, weight_pct:50, return_pct:6, marks:[2,6], contribution_pp:3, buy_price:10, sell_price:10.6 },
        { code:"600003", name:"模拟乙", event_date:"2026-12-01", buy_date:"2026-12-02", sell_date:null,
          allocated:.5, weight_pct:50/1.01, return_pct:-2, marks:[-2], contribution_pp:-1, buy_price:20 },
      ],
    };
    const { dayLots } = await r.load("/src/verticals/finance/tactics/returnPath.ts");
    const calendar = new Map(nav.points.map((p, i) => [p.date, i]));
    assert.deepEqual(dayLots(nav, calendar, 0), []);
    const a = dayLots(nav, calendar, 1);
    assert.equal(a.length, 1);
    assert.equal(a[0].action, "买入");
    assert.equal(a[0].returnPct, 2);
    assert.equal(a[0].contribution, 1);
    const b = dayLots(nav, calendar, 2);
    assert.equal(b[0].action, "卖出");
    assert.equal(b[0].returnPct, 6);
    assert.equal(b[0].contribution + b[1].contribution, nav.points[2]!.day_pct);
    const view = await mountView(r);
    const text = view({ record: record({}, report({ nav })) });
    assert.match(text, /累计收益率\+2\.00%净值1\.00→1\.0200/);
    assert.match(text, /单笔平均收益\+6\.00%仅已平仓/);
    assert.match(text, /1笔因可用现金不足未买入/);
    assert.match(text, /当日明细.*卖出模拟甲.*买入模拟乙/);
    assert.match(text, /合计贡献\+2\.00个百分点.*样本研究/);
    assert.doesNotMatch(text, /旧报告/);
    const old = view({ record: record() });
    assert.match(old, /旧报告.*按原区间重新回测/);
    assert.doesNotMatch(view({ record: record({ forward:"frozen" }) }), /按原区间重新回测/);
    const invalid = view({ record: record({}, report({ nav: { available:false, reason:"缺少收盘价" } })) });
    assert.match(invalid, /累计收益率—缺少收盘价/);
    assert.doesNotMatch(invalid, /累计收益率[+-]?0\.00%/);
  });
});

// ------------------------------------------------------------------ 2026-12-24：没连上不等于没找到、没跑成能回去重跑、读数缺了写原因

test("报告没读到分两种：服务端明确说没有才写「没找到」；网络抖动写「暂时没读到」并自动重试，回测中断线写明不用重新提交", async () => {
  await withRenderer(async (r) => {
    const page = await r.load("/src/verticals/finance/tactics/ReportPage.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (props: Obj) => r.html(() => createElement(MemoryRouter, {}, createElement(page.TacticReportBody, props)), {});
    const offline = textOf(html({ load: { state: "offline", why: "网络没连上" }, onRetry() {} }));
    assert.match(offline, /暂时没读到这份回测：网络没连上 正在自动重试，连上后这里自己显示。回测记录不会因为这次没读到而丢。/);
    assert.match(offline, /现在再读一次/);
    assert.doesNotMatch(offline, /没找到|只留最近 20 次/, "没连上时不说成记录没了");
    const runningRec = record({ status: "running", finished_at: null, stats: null }, null);
    assert.match(textOf(html({ load: { state: "ready", record: runningRec, stale: true } })), /回测中.*暂时没读到进度，正在重新连接。回测在后台照常跑，不用重新提交。/);
    assert.doesNotMatch(textOf(html({ load: { state: "ready", record: runningRec } })), /暂时没读到进度/);

    const m = await r.load("/src/verticals/finance/tactics/reportLoad.ts");
    const { ApiError } = await r.load("/src/verticals/finance/lib/backend.ts");
    assert.equal(m.settledError(new ApiError("回测记录不存在", 404, "not_found")), true);
    assert.equal(m.settledError(new ApiError("没有权限", 403, "forbidden")), true);
    for (const e of [new ApiError("网络没连上", 0, "network"), new ApiError("网关超时", 504), new ApiError("太频繁", 429), new ApiError("请求超时", 408), new TypeError("Failed to fetch")]) {
      assert.equal(m.settledError(e), false, String(e));
    }
  });
});

test("回测报告的读取循环：头一次没连上先不说话，第二次起写原因并接着读；读到过的断了线留着；跑完、没有这份、不让看都不再问", async () => {
  await withRenderer(async (r) => {
    const { watchRun } = await r.load("/src/verticals/finance/tactics/reportLoad.ts");
    const { ApiError } = await r.load("/src/verticals/finance/lib/backend.ts");
    const offline = () => new TypeError("Failed to fetch");
    const watch = async (replies: unknown[]) => {
      let load: Obj = { state: "loading" }, reads = 0;
      const seen: string[] = [];
      const stop = watchRun(async () => {
        const reply = replies[Math.min(reads++, replies.length - 1)];
        if (reply instanceof Error) throw reply;
        return { status: reply };
      }, (next: (prev: Obj) => Obj) => { load = next(load); seen.push(load.state + (load.stale ? "·旧" : "")); }, 4);
      await new Promise((done) => setTimeout(done, 400));
      stop();
      return { seen, reads };
    };
    assert.deepEqual(await watch([offline(), offline(), "running", offline(), "done"]),
      { seen: ["loading", "offline", "ready", "ready·旧", "ready"], reads: 5 }, "跑完就停，不再读第六次");
    assert.deepEqual(await watch([new ApiError("回测记录不存在", 404, "not_found")]), { seen: ["missing"], reads: 1 });
    assert.deepEqual(await watch([new ApiError("没有权限", 403, "forbidden")]), { seen: ["missing"], reads: 1 }, "不让看：等权限回来，不反复问");
  });
});

test("没跑成、出错、取消的战法报告给「回去重新回测」，直接回到这条战法这个版本", async () => {
  await withRenderer(async (r) => {
    const page = await r.load("/src/verticals/finance/tactics/ReportPage.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (rec: Obj) => r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes/report/x?m=m1&pane=history"] },
      createElement(page.TacticReportBody, { load: { state: "ready", record: rec } })), {});
    for (const rec of [
      record({ status: "cancelled", stats: null }, null),
      record({ status: "refused", stats: null, refused: { reason: "面板没算好", remedy: "等回补结束" } }, null),
      record({ status: "failed", stats: null, error: "内部执行失败" }, null),
    ]) {
      const out = html(rec);
      assert.match(out, /<a class="ts-jump" href="\/modes\?m=m1&amp;pane=history&amp;tactic=t1&amp;version=3"[^>]*>回去重新回测<\/a>/, rec.status);
    }
    assert.doesNotMatch(html(record()), /回去重新回测/, "跑成了的报告不需要");
  });
});

test("平均超额缺的是基准时写「无可比基准」和原因，不写成「没算出来」；样本太少仍按样本不足写", async () => {
  await withRenderer(async (r) => {
    const m = await r.load(MODEL);
    const cell = (s: Obj) => m.statCells(s).find((c: Obj) => c.key === "avg_excess");
    const none = cell(stats({ avg_excess: null }));
    assert.deepEqual([none.text, none.sub, none.missing, none.value], ["无可比基准", "盘中成交的样本没有同一时点的指数价", true, null]);
    assert.match(none.hint, /盘中买入或盘中卖出，没有同一时点的上证指数价，平均超额不硬算。其余读数不受影响/);
    assert.equal(cell(lowStats(12)).text, "样本不足 20 笔");
    assert.deepEqual([cell(stats()).text, cell(stats()).sub], ["+0.31%", "相对同期上证指数"]);
    const view = await mountView(r);
    const shown = view({ record: record({ stats: stats({ avg_excess: null }) }, report({ stats: stats({ avg_excess: null }) })) });
    assert.match(shown, /平均超额无可比基准盘中成交的样本没有同一时点的指数价/);
    assert.doesNotMatch(shown, /平均超额没算出来/);
  });
});

test("统计各格的算法收进标题旁的说明按钮，手机上点得开；计算程序写的话原样出来", async () => {
  await withRenderer(async (r) => {
    const ui = await r.load("/src/verticals/finance/tactics/ReportView.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const base = report();
    // 跑的时候数据还在补：头部那句提示也写出来
    const rec = record({}, report({
      header: { ...base.header, notes: ["请求从 2026-06-01 起，本机面板从 2026-08-20 才有，实际从 2026-09-01 起算"],
        panel: { ...base.header.panel, pending: { count: 3, first: "2026-08-17", last: "2026-08-19", reason: "要等这一轮回补结束后一起算" }, updating: null } },
    }));
    const html = r.html(() => createElement(MemoryRouter, {}, createElement(ui.ReportView, { record: rec })), {});
    // 说明按钮在「统计」标题旁；每格怎么算逐条列在它的说明里（读屏不用点开也读得到）
    assert.match(html, /<button[^>]*aria-label="各读数怎么算"/);
    const text = squash(textOf(html));
    for (const line of [
      "胜率：盈利笔数 ÷ 计入笔数，持平不算盈利",
      "中位收益：把每笔净收益从小到大排，正中间的那一笔；不受个别大赚大亏的影响",
      "最大单笔亏损：净收益最低的那一笔",
      "最长连亏：按买入日先后排，连续亏损的最多笔数",
      "覆盖交易日：有样本计入的交易日 ÷ 区间交易日",
    ]) assert.ok(text.includes(squash(line)), line);
    assert.ok(text.includes(squash("买入日还没有行情（面板只到这里）")));
    assert.ok(text.includes(squash("本机面板从 2026-08-20 才有")));
    assert.ok(text.includes(squash("面板缺的日子")));
    assert.ok(text.includes(squash("的行情已下载、派生数据还没算好，这次没用到")));
  });
});
