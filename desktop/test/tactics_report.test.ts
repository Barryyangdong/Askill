// 回测报告页：渲染出来断言用户看得到的内容；纯函数（统计格写法、对比、样本去向、筛选排序分页、CSV）单测。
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
  tactic: {},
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
    where: "择股", indicator: "first_seal", condition: "首封时间 ≤ 1000", data_start: "2026-11-23", affected_days: 52, total_days: 60,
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

async function mountView(r: Renderer) {
  const ui = await r.load("/src/verticals/finance/tactics/ReportView.tsx");
  const { MemoryRouter } = await r.load("react-router-dom");
  return (props: Obj) => squash(textOf(r.html(() => createElement(MemoryRouter, {}, createElement(ui.ReportView, props)), {})));
}

test("报告各节都在：头部、规则、统计、档位、分布、按月、样本内外、样本去向、缺数据的条件、明细、页脚", async () => {
  await withRenderer(async (r) => {
    const view = await mountView(r);
    const text = view({ record: record() });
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
    assert.match(text, /择股首封时间≤1000数据起点：2026-11-23\|受影响52\/60个交易日/);
    assert.match(text, /这些交易日里该条件不参与判定，按缺数据处理/);
    // 明细：去向筛选带计数；持有中的显示浮动收益；没买进的不写 0
    assert.match(text, /全部4计入统计2还在持有，没有了结1开盘涨停买不进1/);
    assert.match(text, /2026-09-01浦发银行600000计入统计2026-09-0211\.212026-09-0310\.89断板卖出-2\.98%-3\.35%/);
    assert.match(text, /2026-11-30宁德时代300750还在持有，没有了结2026-09-0211\.21还在持有—\+3\.21%浮动—/);
    assert.match(text, /中京电子002579开盘涨停买不进没买进———/);
    assert.match(text, /第1–4条，共4条/);
    assert.match(text, /导出CSV/);
    // 页脚：免责声明、成交假设、披露逐条
    assert.match(text, /历史统计不代表未来收益，不构成投资建议/);
    assert.match(text, /佣金万2\.5（单边）·滑点0\.1%·跨除权按因子复权/);
    assert.match(text, /T日收盘后选股，T\+1开盘价买入/);
    assert.match(text, /这是历史上符合这套规则的样本的统计，不是买卖建议，也不预测以后。/);
    assert.match(text, /平均收益的90%区间是正态近似，样本之间并不独立，区间偏窄。/);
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

    const none = view({ record: record({}, report({ stats: lowStats(0), tiers: [], monthly: [], samples: [], distribution: [] })) });
    assert.match(none, /胜率没有样本/);
    assert.match(none, /平均收益没有样本/);
    assert.match(none, /覆盖交易日没有样本/);
    assert.match(none, /没有计入统计的样本，画不出分布/);
    assert.match(none, /没有进入每天前几只的样本/);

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
    const clamped = report();
    clamped.header.range.requested_start = "2026-06-01";
    clamped.header.notes = ["请求从 2026-06-01 起，本机面板从 2026-08-20 才有"];
    const preset = view({ record: record({ owner: { kind: "preset", id: "first_board", version: null }, name: "首板" }, clamped) });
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
    assert.match(on, /胜率48\.25%上次45\.00%\+3\.25个点/);
    assert.match(on, /盈亏比1\.31上次1\.50−0\.19/);
    assert.match(on, /笔数143上次120\+23/);
    assert.match(on, /上次\+0\.92%−0\.50个点/);

    const same = view({ record: record({ previous: summary({ run_id: "old" }) }), defaultCompare: true });
    assert.doesNotMatch(same, /只能粗看/);
    assert.match(same, /胜率48\.25%上次48\.25%持平/);
  });
});

test("报告页的几种状态：回测中、被拒绝原样写原因和怎么办、出错、找不到", async () => {
  await withRenderer(async (r) => {
    const page = await r.load("/src/verticals/finance/tactics/ReportPage.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (load: Obj) => r.html(() => createElement(MemoryRouter, {}, createElement(page.TacticReportBody, { load })), {});
    const view = (load: Obj) => squash(textOf(html(load)));
    assert.match(view({ state: "ready", record: record({ status: "running", finished_at: null, stats: null }, null) }), /二板确认v3回测中/);
    const refused = html({ state: "ready", record: record({ status: "refused", stats: null, refused: { reason: "面板 2026-08-07 还没有算派生列", remedy: "先把面板补完再回测" } }, null) });
    assert.match(squash(textOf(refused)), /这次没跑成，没有生成统计。面板2026-08-07还没有算派生列怎么办：先把面板补完再回测/);
    assert.match(refused, /href="\/modes\?view=tactics&amp;tactic=t1"/);
    assert.match(view({ state: "ready", record: record({ status: "failed", stats: null, error: "战法回测内部执行失败（KeyError）" }, null) }), /回测出错，没有生成统计。战法回测内部执行失败（KeyError）/);
    const missing = html({ state: "missing", why: "没有这次回测" });
    assert.match(squash(textOf(missing)), /这份回测没找到：没有这次回测.*回模式研究/);
    assert.match(missing, /href="\/modes\?view=tactics"/);
    const preset = html({ state: "ready", record: record({ owner: { kind: "preset", id: "first_board", version: null } }) });
    assert.match(preset, /href="\/modes\?view=tactics&amp;preset=first_board"/);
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

    const d = m.statDeltas(stats(), stats({ win_rate: 50, n: 143, avg_return: null }));
    const dk = (k: string) => d.find((x: Obj) => x.key === k);
    assert.equal(dk("win_rate").deltaText, "−1.75 个点");
    assert.equal(dk("n").deltaText, "持平");
    assert.equal(dk("avg_return").delta, null);
    assert.equal(dk("avg_return").deltaText, "没法比");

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

test("纯函数：样本筛选、排序、分页和 CSV", async () => {
  await withRenderer(async (r) => {
    const m = await r.load(MODEL);
    assert.deepEqual(m.statusCounts(SAMPLES).map((x: Obj) => [x.key, x.count]), [["counted", 2], ["holding", 1], ["limit_open", 1]]);
    assert.deepEqual(m.selectSamples(SAMPLES, "counted", null).map((s: Obj) => s.code), ["600000", "000001"]);
    // 收益从大到小：持有中的按浮动收益参与，没买进的（没有数）排最后
    assert.deepEqual(m.selectSamples(SAMPLES, "all", { key: "return", dir: "desc" }).map((s: Obj) => s.code), ["000001", "300750", "600000", "002579"]);
    assert.deepEqual(m.selectSamples(SAMPLES, "all", { key: "return", dir: "asc" }).map((s: Obj) => s.code), ["600000", "300750", "000001", "002579"]);
    assert.deepEqual(m.selectSamples(SAMPLES, "all", { key: "event_date", dir: "desc" }).map((s: Obj) => s.code)[0], "300750");

    const many = Array.from({ length: 120 }, (_, i) => i);
    assert.deepEqual([m.pageOf(many, 1).rows.length, m.pageOf(many, 3).rows.length, m.pageOf(many, 3).from, m.pageOf(many, 3).to, m.pageOf(many, 3).pages], [50, 20, 101, 120, 3]);
    assert.equal(m.pageOf(many, 99).page, 3);     // 越界落到最后一页
    assert.equal(m.pageOf(many, 0).page, 1);
    assert.deepEqual([m.pageOf([], 1).pages, m.pageOf([], 1).from, m.pageOf([], 1).to], [1, 0, 0]);

    assert.equal(m.csvField('甲,乙'), '"甲,乙"');
    assert.equal(m.csvField('他说"好"'), '"他说""好"""');
    assert.equal(m.csvField("两\n行"), '"两\n行"');
    assert.equal(m.csvField("=1+1"), "'=1+1");
    assert.equal(m.csvField(null), "");
    assert.equal(m.csvField(-2.98), "-2.98");
    assert.equal(m.csvField("000001"), "000001");
    const csv: string = m.samplesCsv([SAMPLES[0], SAMPLES[2], sample({ name: "ST 甲,乙", exit_reason: '止损 "7%"' })]);
    assert.equal(csv.charCodeAt(0), 0xfeff);
    const lines = csv.slice(1).split("\r\n");
    assert.equal(lines[0], "事件日,代码,名称,去向,买入日,买入价,卖出日,卖出价,卖出原因,收益%,超额%,浮动收益%");
    assert.equal(lines[1], "2026-09-01,600000,浦发银行,计入统计,2026-09-02,11.211,2026-09-03,10.889,断板卖出,-2.98,-3.35,");
    // 持有中：收益列空着，浮动收益单独一列
    assert.equal(lines[2], "2026-11-30,300750,宁德时代,还在持有，没有了结,2026-09-02,11.211,,,,,,3.21");
    assert.equal(lines[3], '2026-09-01,600000,"ST 甲,乙",计入统计,2026-09-02,11.211,2026-09-03,10.889,"止损 ""7%""",-2.98,-3.35,');
    assert.equal(lines.at(-1), "");
    // 每个持有档各带一列：已了结给那一档的净收益，还在持有、除权剔除写状态，没买进的空着
    const tiered = sample({ tiers: { 1: { status: "done", sell_date: "2026-09-03", sell_price: 10.889, exit_reason: "到期", return_pct: -2.98, excess_pct: -3.35, holding: false, float_return_pct: null },
      5: { status: "holding", sell_date: null, sell_price: null, exit_reason: null, return_pct: null, excess_pct: null, holding: true, float_return_pct: 1.2 },
      10: { status: "ex_right", sell_date: null, sell_price: null, exit_reason: "持有期跨除权且无法复权", return_pct: null, excess_pct: null, holding: false, float_return_pct: null } } });
    assert.deepEqual([m.tierCell(tiered, 1), m.tierCell(tiered, 5), m.tierCell(tiered, 10), m.tierCell(tiered, 3), m.tierCell(sample({ tiers: {} }), 1)], [-2.98, "还在持有", "除权剔除", null, null]);
    const wide = m.samplesCsv([tiered], [1, 5, 10]).slice(1).split("\r\n");
    assert.match(wide[0], /浮动收益%,1 日档收益%,5 日档收益%,10 日档收益%$/);
    assert.match(wide[1], /,-2\.98,还在持有,除权剔除$/);
    assert.equal(m.csvFileName(record({ name: "二板/确认 A" })), "二板_确认_A_v3_20261203-190211-abc123.csv");
    assert.equal(m.backHref(record()), "/modes?view=tactics&tactic=t1");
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
