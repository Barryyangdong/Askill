// 回测小结（runVerdict.ts）：程序按回测数字拼的一句话和几处提醒。纯函数，逐种情况核对写法；不出现判断和建议的字眼。
import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer } from "./helpers/render.ts";

type Obj = Record<string, any>;
const stats = (over: Obj = {}): Obj => ({
  n: 120, win_rate: 55, profit_loss_ratio: 1.4, avg_return: 0.8, avg_return_ci90: [0.1, 1.5], median_return: 0.3, avg_excess: 0.5,
  max_gain: 20, max_loss: -9, max_consecutive_losses: 3, covered_days: 80, total_days: 120, low_sample: false, low_sample_reason: null, ...over,
});
const CAPITAL = { initial: 200000, final: 236000, total_return_pct: 18, max_drawdown_pct: 12.5 };
const modeRun = (over: Obj = {}): Obj => ({
  run_id: "r1", mode_id: "m1", mode_version: 1, name: "测试模式", status: "done", started_at: "2026-12-03T12:00:00.000Z", finished_at: "2026-12-03T12:00:04.000Z",
  settings: { range: { months: 6 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 },
  stats: stats(), capital: CAPITAL,
  range: { start: "2026-06-03", end: "2026-12-03" }, trading_days: 120, data_as_of: "2026-12-03", refused: null, error: null, notes: [], ...over,
});
const modeReport = (over: Obj = {}): Obj => ({
  stats: stats(), split: null,
  capital: { flat_days_pct: 20, max_drawdown: { pct: 12.5, peak_date: "2026-08-03", trough_date: "2026-09-01", recovered_date: "2026-10-08" } }, ...over,
});
const tacticRun = (over: Obj = {}): Obj => ({
  run_id: "t1", owner: { kind: "tactic", id: "t1", version: 2 }, name: "首板", status: "done", started_at: "2026-12-03T10:02:11.000Z", finished_at: "2026-12-03T10:02:13.000Z",
  settings: { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 },
  stats: stats({ nav_return_pct: 14.2, nav_drawdown_pct: -9.6, nav_closed: 118, nav_trades: 120, nav_win_rate: 52.5, nav_avg_return_pct: 0.71 }),
  default_hold: 5, range: { start: "2025-12-03", end: "2026-12-03" }, trading_days: 243, data_as_of: "2026-12-03", refused: null, error: null, ...over,
});
const JUDGING = /建议|值得|可以买|应该|推荐|目标价|看好|看空/;
const all = (v: Obj) => [v.headline, v.detail, ...v.cautions].join(" ");

test("模式回测小结：区间、本金变成多少、最深回撤、平仓多少笔和胜率；没跑完、隐私模式各有写法", async () => {
  await withRenderer(async (r) => {
    const { modeVerdict } = await r.load("/src/verticals/finance/tactics/runVerdict.ts");
    const v = modeVerdict(modeRun());
    assert.equal(v.headline, "2026-06-03 至 2026-12-03（120 个交易日）按这套规则走下来，200,000 元变成 236,000 元（+18.00%），期间最深回撤 12.50%。");
    // 报告里的笔数只数已平仓的，不写成「买入」
    assert.equal(v.detail, "120 笔已平仓，赚钱的占 55.0%，平均一笔赚的是一笔亏的 1.40 倍。");
    assert.deepEqual(v.cautions, []);
    assert.equal(modeVerdict(modeRun(), null, true).headline, "2026-06-03 至 2026-12-03（120 个交易日）按这套规则走下来，累计 +18.00%，期间最深回撤 12.50%。", "隐私模式不写金额");
    for (const status of ["running", "cancelled", "refused", "failed"]) assert.equal(modeVerdict(modeRun({ status })), null, status);
    assert.equal(modeVerdict(modeRun({ capital: null })), null);
    assert.equal(modeVerdict(modeRun({ range: null, trading_days: null })).headline.startsWith("近 6 个月按这套规则走下来"), true, "没有实际区间时写设置里的区间");
  });
});

test("模式回测小结里「还没卖的」：是记到哪天的数就写哪天；老记录没记这一项时不写时点", async () => {
  await withRenderer(async (r) => {
    const { modeVerdict } = await r.load("/src/verticals/finance/tactics/runVerdict.ts");
    const detail = (holding: number, capital: Obj = {}) => modeVerdict(modeRun({ stats: stats({ holding }), capital: { ...CAPITAL, ...capital } })).detail;
    assert.match(detail(2), /倍；还有 2 只没卖。$/, "老记录");
    assert.match(detail(2, { tracked_days: 0, tracked_through: "2026-12-03" }), /倍；区间结束时还拿着 2 只。$/, "区间结束就是行情最后一天");
    // 区间之后还接着记了几天：平仓笔数和没卖的只数都是记到那天的
    assert.match(detail(1, { tracked_days: 6, tracked_through: "2026-12-11" }), /倍；区间之后没卖掉的接着记到 2026-12-11，到那天还有 1 只没卖。$/);
    assert.match(detail(0, { tracked_days: 6, tracked_through: "2026-12-11" }), /倍；区间之后没卖掉的接着记到 2026-12-11，到那天全部了结。$/);
    assert.match(detail(0, { tracked_days: 0, tracked_through: "2026-12-03" }), /倍。$/, "都卖完了、也没往后记：不多说");
  });
});

test("模式回测小结：没有已平仓的交易时，分清「一笔都没买成」和「买了还没平仓」", async () => {
  await withRenderer(async (r) => {
    const { modeVerdict } = await r.load("/src/verticals/finance/tactics/runVerdict.ts");
    const empty = stats({ n: 0, win_rate: null, profit_loss_ratio: null, max_loss: null, max_consecutive_losses: null, covered_days: 0, low_sample: true });
    const none = modeVerdict(modeRun({ stats: empty, capital: { initial: 200000, final: 200000, total_return_pct: 0, max_drawdown_pct: 0 } }));
    assert.equal(none.detail, "区间里一笔都没买成。");
    assert.match(none.cautions[0], /没有成交不等于规则没问题：先在完整报告的「样本去向」里看是没有入选、择时没通过，还是开盘买不进。/);
    // 平仓 0 笔、还拿着 3 只：资金已经在动，不能说没买成
    const holding = modeVerdict(modeRun({ stats: { ...empty, holding: 3 }, capital: { initial: 200000, final: 202400, total_return_pct: 1.2, max_drawdown_pct: 0.8 } }));
    assert.equal(holding.detail, "区间里没有计入统计的已平仓交易，还有 3 只没卖。");
    assert.deepEqual(holding.cautions, ["没有已平仓的交易，胜率、盈亏比这些数还算不出来。"]);
    assert.doesNotMatch(all(holding), /没买成|没有成交/);
    // 买过、了结了，但除权算不清没计入统计：资金变了，同样不能说没买成
    const excluded = modeVerdict(modeRun({ stats: empty, capital: { initial: 200000, final: 199200, total_return_pct: -0.4, max_drawdown_pct: 0.4 } }));
    assert.equal(excluded.detail, "区间里没有计入统计的已平仓交易。");
    assert.doesNotMatch(all(excluded), /没买成|没有成交/);
  });
});

test("模式回测小结的提醒：样本少、前后两段一赚一亏、只来自很少几个选股日、回撤没收复、多数时间空仓、连亏和大亏；最多三条", async () => {
  await withRenderer(async (r) => {
    const { modeVerdict } = await r.load("/src/verticals/finance/tactics/runVerdict.ts");
    const cautions = (run: Obj, report?: Obj) => modeVerdict(run, report).cautions;
    assert.deepEqual(cautions(modeRun({ stats: stats({ n: 12, low_sample: true }) })), ["已平仓只有 12 笔，不到 20 笔，样本太少，这些数说明不了什么。"]);
    // 笔数够、但挤在不到 5 个选股日里，报告同样标样本不足：不能写成「不到 20 笔」
    const crowded = stats({ n: 35, low_sample: true, low_sample_reason: "独立信号日期少于 5 个，区间不出", covered_days: 4 });
    assert.deepEqual(cautions(modeRun({ stats: crowded }), modeReport({ stats: crowded })), ["平仓的交易只来自 4 个选股日，区间共 120 个交易日，样本太少，这些数说明不了什么。"]);
    assert.deepEqual(cautions(modeRun({ stats: crowded })), ["平仓的交易只来自 4 个选股日，区间共 120 个交易日，样本太少，这些数说明不了什么。"], "完整报告还没取到时用摘要里的选股日数");
    assert.deepEqual(cautions(modeRun({ stats: { ...crowded, covered_days: null }, trading_days: null, range: null })), ["平仓的交易挤在很少几个选股日里，样本太少，这些数说明不了什么。"], "没有选股日数时");
    const split = { ratio: 0.3, split_date: "2026-10-20", in_sample: { equity_return_pct: 25.4 }, out_of_sample: { equity_return_pct: -6.1 } };
    assert.deepEqual(cautions(modeRun(), modeReport({ split })), ["前 70% 的交易日 +25.40%，后 30% -6.10%，一赚一亏，累计为正靠的是前一段。"]);
    assert.deepEqual(cautions(modeRun(), modeReport({ split: { ...split, in_sample: { equity_return_pct: -2.7 }, out_of_sample: { equity_return_pct: 44.6 } } })),
      ["前 70% 的交易日 -2.70%，后 30% +44.60%，一赚一亏，累计为正靠的是后一段。"]);
    // 整体是亏的：不说「靠其中一段撑着」
    const down = (total: number) => modeRun({ capital: { ...CAPITAL, final: 200000 * (1 + total / 100), total_return_pct: total } });
    assert.deepEqual(cautions(down(-16), modeReport({ split: { ...split, in_sample: { equity_return_pct: 5 }, out_of_sample: { equity_return_pct: -20 } } })),
      ["前 70% 的交易日 +5.00%，后 30% -20.00%，一赚一亏，前一段赚的没盖住后一段亏的。"]);
    assert.deepEqual(cautions(down(-5.24), modeReport({ split: { ...split, in_sample: { equity_return_pct: -8 }, out_of_sample: { equity_return_pct: 3 } } })),
      ["前 70% 的交易日 -8.00%，后 30% +3.00%，一赚一亏，后一段赚的没补回前一段亏的。"]);
    assert.deepEqual(cautions(modeRun(), modeReport({ split: { ...split, out_of_sample: { equity_return_pct: 4 } } })), [], "同方向不提");
    assert.deepEqual(cautions(down(-6), modeReport({ split: { ...split, in_sample: { equity_return_pct: 0 }, out_of_sample: { equity_return_pct: -6 } } })), [], "一段正好是 0 不算一赚一亏");
    assert.deepEqual(cautions(modeRun(), modeReport({ split: { ...split, in_sample: { equity_return_pct: 1 }, out_of_sample: { equity_return_pct: -1 } } })), [], "差不到 3 个点不提");
    // 交易日太少、切不出两段：报告给的两段都是空的，照常出小结
    assert.deepEqual(cautions(modeRun(), modeReport({ split: { ratio: 0.3, split_date: null, in_sample: null, out_of_sample: null, note: "交易日太少，切不出两段" } })), []);
    // 样本够、只是选股日少：照实写来自几个选股日，不替读的人下「少数几天决定了结果」的结论（光凭这个数推不出来）
    assert.deepEqual(cautions(modeRun(), modeReport({ stats: stats({ covered_days: 6 }) })), ["平仓的交易只来自 6 个选股日，区间共 120 个交易日。"]);
    assert.deepEqual(cautions(modeRun({ trading_days: 243 }), modeReport({ stats: stats({ covered_days: 24 }) })), ["平仓的交易只来自 24 个选股日，区间共 243 个交易日。"]);
    assert.deepEqual(cautions(modeRun({ trading_days: 243 }), modeReport({ stats: stats({ covered_days: 25 }) })), [], "超过一成的交易日就不提");
    const open = { capital: { flat_days_pct: 20, max_drawdown: { pct: 12.5, peak_date: "2026-10-12", trough_date: "2026-11-20", recovered_date: null } } };
    assert.deepEqual(cautions(modeRun(), modeReport(open)), ["最深的那次回撤（2026-10-12 起）到区间结束还没收复。"]);
    assert.deepEqual(cautions(modeRun(), modeReport({ capital: { flat_days_pct: 72.4, max_drawdown: null } })), ["72% 的交易日是空仓。"]);
    // 只陈述「不到一半、仍为正」，不替它找原因：累计收益里还有没卖的浮动盈亏和各笔仓位大小
    assert.deepEqual(cautions(modeRun({ stats: stats({ win_rate: 41, max_consecutive_losses: 8, max_loss: -19.5 }) })),
      ["赚钱的笔数不到一半，累计仍为正。", "最长连续亏了 8 笔。", "最大的一笔亏了 19.50%。"]);
    const many = cautions(modeRun({ stats: stats({ n: 12, low_sample: true, max_consecutive_losses: 8, max_loss: -19.5 }) }), modeReport({ split, ...open }));
    assert.equal(many.length, 3, "最多三条");
    assert.match(many[0], /样本太少/, "样本少排最前");
  });
});

test("盈利靠几笔撑着时写出是哪几笔：占一半以上写比例，其余合起来是亏的就直说；累计没赚、分散的不提", async () => {
  await withRenderer(async (r) => {
    const { modeVerdict, tacticVerdict } = await r.load("/src/verticals/finance/tactics/runVerdict.ts");
    const wins = (...pnl: number[]) => ({ closed_wins: pnl.length, gross_profit: 1, top_wins: pnl.map((x, i) => ({ code: `60000${i}`, name: `样本${i + 1}`, sell_date: "2026-10-08", pnl: x })) });
    const of = (top: number[], net = 36000, capital: Obj = {}, hide = false) => {
      const base = modeReport();
      return modeVerdict(modeRun(), { ...base, attribution: wins(...top), capital: { ...base.capital, pnl: net, ...capital } }, hide).cautions;
    };
    assert.deepEqual(of([20000, 3000, 2000]), ["累计盈利里，56% 来自 1 笔（样本1）。"]);
    assert.deepEqual(of([16000, 12000, 7000]), ["累计盈利里，78% 来自 2 笔（样本1、样本2）。"], "两笔过半就写两笔，三笔合起来没超过净盈利");
    assert.deepEqual(of([16000, 12000, 9000]), ["除了最赚的 3 笔（样本1、样本2、样本3），其余合起来是亏的。"]);
    assert.deepEqual(of([40000, 12000]), ["除了最赚的 1 笔（样本1），其余合起来是亏的。"]);
    assert.deepEqual(of([18000, 18000, 0]), ["累计盈利里，50% 来自 1 笔（样本1）。"], "正好一半");
    assert.deepEqual(of([35990, 5, 0]), ["累计盈利里，99% 来自 1 笔（样本1）。"], "没到全部就不写成 100%");
    assert.deepEqual(of([9000, 8000, 7000]), [], "两笔不到一半、三笔没超过净盈利：不提");
    assert.deepEqual(of([16000, 12000, 9000], 36000, {}, true), ["除了最赚的 3 笔，其余合起来是亏的。"], "隐私模式不写股票名");
    // 区间之后还接着记：各笔盈亏和净盈利都是记到那天的，不拿区间内的净盈利去除
    assert.deepEqual(of([20000, 3000], 10000, { tracked: { through: "2026-12-11", days: 6, pnl: 36000 } }), ["记到 2026-12-11 的累计盈利里，56% 来自 1 笔（样本1）。"]);
    assert.deepEqual(of([20000, 3000], 10000, { tracked: { through: "2026-12-03", days: 0, pnl: 36000 } }), ["累计盈利里，56% 来自 1 笔（样本1）。"]);
    assert.deepEqual(of([20000], -500), [], "没赚钱不提");
    assert.deepEqual(modeVerdict(modeRun(), modeReport()).cautions, [], "老报告没有这份数据，不提");
    // 单条战法：按每笔贡献的百分点算，和累计收益同一个单位；同一只票的两笔只写一次名字
    const nav = (...rows: [string, number][]) => ({ trades: rows.map(([name, contribution_pp]) => ({ name, code: "600000", contribution_pp })) });
    const st = stats({ nav_return_pct: 14.2, nav_drawdown_pct: -9.6, nav_closed: 118, nav_trades: 120, nav_win_rate: 52.5, nav_avg_return_pct: 0.71 });
    assert.deepEqual(tacticVerdict(tacticRun({ stats: st }), nav(["乙", -3], ["甲", 5], ["甲", 4], ["丙", 1])).cautions, ["累计盈利里，63% 来自 2 笔（甲）。"]);
    assert.deepEqual(tacticVerdict(tacticRun({ stats: st }), nav(["甲", 9], ["乙", 6], ["丙", -8])).cautions, ["除了最赚的 2 笔（甲、乙），其余合起来是亏的。"]);
    assert.deepEqual(tacticVerdict(tacticRun({ stats: { ...st, nav_return_pct: -3 } }), nav(["甲", 5])).cautions, []);
  });
});

test("战法回测小结：每个选股日等额买入的累计收益和回撤；逐笔样本的读数写明出处；没有净值口径的老报告按逐笔统计写", async () => {
  await withRenderer(async (r) => {
    const { tacticVerdict } = await r.load("/src/verticals/finance/tactics/runVerdict.ts");
    const v = tacticVerdict(tacticRun());
    assert.equal(v.headline, "2025-12-03 至 2026-12-03（243 个交易日）每个选股日等额买入入选的票，累计 +14.20%，期间最深回撤 9.60%。");
    assert.equal(v.detail, "120 笔买入、118 笔已平仓，赚钱的占 52.5%，单笔平均 +0.71%。");
    assert.deepEqual(v.cautions, []);
    const st = (over: Obj) => stats({ nav_return_pct: 14.2, nav_drawdown_pct: -9.6, nav_closed: 118, nav_trades: 120, nav_win_rate: 52.5, nav_avg_return_pct: 0.71, ...over });
    assert.deepEqual(tacticVerdict(tacticRun({ stats: st({ nav_closed: 7, nav_trades: 9 }) })).cautions, ["平仓只有 7 笔，不到 20 笔，样本太少，这些数说明不了什么。"]);
    // 选股日数、连亏、最大亏损出自逐笔样本（含那本账里没钱买的、区间之后才卖的），和上面的买入、平仓不是同一批
    assert.deepEqual(tacticVerdict(tacticRun({ stats: st({ covered_days: 5, total_days: 243 }) })).cautions, ["逐笔样本只来自 5 个选股日，区间共 243 个交易日。"]);
    // 平仓笔数够、报告仍标了样本不足（挤在不到 5 个选股日里，或逐笔样本不到 20 笔）：把「样本太少」说出来
    assert.deepEqual(tacticVerdict(tacticRun({ stats: st({ n: 35, covered_days: 4, total_days: 243, low_sample: true }) })).cautions, ["逐笔样本只来自 4 个选股日，区间共 243 个交易日，样本太少，这些数说明不了什么。"]);
    assert.deepEqual(tacticVerdict(tacticRun({ stats: st({ n: 35, covered_days: null, low_sample: true }) })).cautions, ["逐笔样本挤在很少几个选股日里，样本太少，这些数说明不了什么。"]);
    assert.deepEqual(tacticVerdict(tacticRun({ stats: st({ n: 12, low_sample: true }) })).cautions, ["逐笔样本只有 12 笔，不到 20 笔，样本太少，这些数说明不了什么。"]);
    assert.deepEqual(tacticVerdict(tacticRun({ stats: st({ nav_win_rate: 38, max_consecutive_losses: 11, max_loss: -22 }) })).cautions,
      ["赚钱的笔数不到一半，累计仍为正。", "逐笔样本里最长连续亏了 11 笔。", "逐笔样本里最大的一笔亏了 22.00%。"]);
    assert.deepEqual(tacticVerdict(tacticRun({ stats: st({ nav_return_pct: -3, nav_win_rate: 38 }) })).cautions, [], "累计为负时不提「不到一半」");
    // 买了、到区间结束一笔都还没平仓：累计收益是浮动盈亏算出来的，不能写成「一笔都没买成」
    const open = tacticVerdict(tacticRun({ stats: st({ nav_return_pct: 2.4, nav_closed: 0, nav_trades: 3, nav_win_rate: null, nav_avg_return_pct: null }) }));
    assert.equal(open.detail, "3 笔买入，还没有一笔平仓。");
    assert.deepEqual(open.cautions, ["没有已平仓的交易，胜率、单笔平均这些数还算不出来。"]);
    // 早先的记录：有累计收益和已平仓笔数，没有买入笔数
    const old = tacticVerdict(tacticRun({ stats: st({ nav_trades: undefined, nav_avg_return_pct: undefined }) }));
    assert.equal(old.detail, "118 笔已平仓，赚钱的占 52.5%。");
    // 早先的记录里已平仓是 0 笔：有累计收益就是买过，不拿平仓笔数去猜
    const oldOpen = tacticVerdict(tacticRun({ stats: st({ nav_return_pct: 2.4, nav_closed: 0, nav_trades: undefined, nav_win_rate: null, nav_avg_return_pct: null }) }));
    assert.equal(oldOpen.detail, "还没有一笔平仓。");
    assert.doesNotMatch(all(open) + all(oldOpen), /没买成|没有成交/);
    // 更早的报告没有净值口径、或这次净值算不出来（nav_closed 是 0 不是空）：按逐笔统计写
    const legacy = tacticVerdict(tacticRun({ stats: stats() }));
    assert.equal(legacy.headline, "2025-12-03 至 2026-12-03（243 个交易日）共 120 笔样本，平均每笔 +0.80%。");
    assert.equal(legacy.detail, "赚钱的占 55.0%，平均一笔赚的是一笔亏的 1.40 倍。");
    assert.equal(tacticVerdict(tacticRun({ stats: stats({ nav_return_pct: null, nav_closed: 0, nav_trades: 0 }) })).headline, legacy.headline, "净值作废时不写成「一笔都没买成」");
    assert.deepEqual(tacticVerdict(tacticRun({ stats: stats({ n: 9, low_sample: true, low_sample_reason: "样本少于 20 笔，均值、区间、盈亏比和平均超额不出（几笔极端值就能左右结果）" }) })).cautions,
      ["只有 9 笔样本，不到 20 笔，样本太少，这些数说明不了什么。"]);
    assert.deepEqual(tacticVerdict(tacticRun({ stats: stats({ n: 35, low_sample: true, low_sample_reason: "独立信号日期少于 5 个，区间不出" }) })).cautions,
      ["样本挤在很少几个选股日里，这些数说明不了什么。"], "不把回测程序的内部说法原样搬上来");
    // 一笔样本都没有：原因不止一种（没入选、买不进、缺数据、还没卖出），只说事实，不写成「规则没选出票」
    const empty = tacticVerdict(tacticRun({ stats: stats({ n: 0 }) }));
    assert.equal(empty.headline, "2025-12-03 至 2026-12-03（243 个交易日）没有一笔可结算的样本。");
    assert.equal(empty.detail, "胜率、盈亏比和累计收益都没有数。");
    assert.match(empty.cautions[0], /原因不止一种：没有票入选，或入选的都没算进来（开盘涨停买不进、停牌、缺数据、盘中买点没触发、买入后还没卖出）。各有几笔，在完整报告的「样本去向」里。/);
    assert.doesNotMatch(all(empty), /没有选出|没买成/);
    for (const status of ["running", "cancelled", "refused", "failed"]) assert.equal(tacticVerdict(tacticRun({ status })), null, status);
  });
});

test("用到照历史挑过条件的系统战法时，小结第一条就提醒收益偏高；回测的全是挑完之后的行情就不提", async () => {
  await withRenderer(async (r) => {
    const { modeVerdict } = await r.load("/src/verticals/finance/tactics/runVerdict.ts");
    const ref = (index: number, over: Obj = {}): Obj => ({ index, kind: "preset", id: `p${index}`, version: null, name: `系统战法${index}`, experimental: true, latest_version: null, state: "ok", enabled: true, ...over });
    const cautions = (refs: Obj[], run: Obj = {}) => modeVerdict(modeRun(run), null, false, refs).cautions;
    const one = ["「系统战法0」的条件是照这段行情挑出来的，收益偏高。"];
    assert.deepEqual(cautions([ref(0)]), one);
    assert.deepEqual(cautions([ref(0), ref(1), ref(2, { enabled: false })]), ["用到的 2 条系统战法，条件是照这段行情挑出来的，收益偏高。"], "停用的不算");
    assert.deepEqual(cautions([ref(0, { experimental: undefined }), ref(1, { kind: "tactic", version: 2, experimental: undefined })]), [], "原始规则和自己写的战法不提");
    assert.deepEqual(cautions([ref(0)], { range: { start: "2026-12-18", end: "2027-03-01" } }), one, "和挑条件时看过的行情有重叠");
    assert.deepEqual(cautions([ref(0)], { range: { start: "2026-12-21", end: "2027-03-01" } }), [], "全是挑完之后的行情");
    assert.deepEqual(cautions([ref(0)], { range: null, trading_days: null }), one, "老记录没有实际区间，照提");
    const many = cautions([ref(0)], { stats: stats({ n: 12, low_sample: true, win_rate: 41, max_consecutive_losses: 8, max_loss: -19.5 }) });
    assert.deepEqual([many.length, many[0], many[1]], [3, one[0], "已平仓只有 12 笔，不到 20 笔，样本太少，这些数说明不了什么。"], "排在最前，总数仍不超过三条");
  });
});

test("小结只陈述回测里发生了什么：各种情况拼出来的话里都没有判断、建议和目标价", async () => {
  await withRenderer(async (r) => {
    const { modeVerdict, tacticVerdict } = await r.load("/src/verticals/finance/tactics/runVerdict.ts");
    const split = { ratio: 0.3, split_date: "2026-10-20", in_sample: { equity_return_pct: 25.4 }, out_of_sample: { equity_return_pct: -6.1 } };
    const cases = [
      modeVerdict(modeRun()), modeVerdict(modeRun(), null, true),
      modeVerdict(modeRun({ stats: stats({ n: 12, low_sample: true, win_rate: 30, max_consecutive_losses: 9, max_loss: -30 }) }), modeReport({ split, stats: stats({ covered_days: 3 }), capital: { flat_days_pct: 80, max_drawdown: { pct: 30, peak_date: "2026-10-12", recovered_date: null } } })),
      modeVerdict(modeRun({ capital: { ...CAPITAL, final: 168000, total_return_pct: -16, tracked_days: 4, tracked_through: "2026-12-09" }, stats: stats({ holding: 2, win_rate: 30 }) }), modeReport({ split: { ...split, in_sample: { equity_return_pct: 5 }, out_of_sample: { equity_return_pct: -20 } } })),
      modeVerdict(modeRun(), modeReport({ attribution: { closed_wins: 2, gross_profit: 1, top_wins: [{ name: "甲", pnl: 30 }, { name: "乙", pnl: 20 }] }, capital: { flat_days_pct: 0, max_drawdown: null, pnl: 40 } })),
      modeVerdict(modeRun({ stats: stats({ n: 0 }), capital: { initial: 1, final: 1, total_return_pct: 0, max_drawdown_pct: 0 } })),
      modeVerdict(modeRun({ stats: stats({ n: 0, holding: 3 }), capital: { initial: 200000, final: 202400, total_return_pct: 1.2, max_drawdown_pct: 0.8 } })),
      tacticVerdict(tacticRun()), tacticVerdict(tacticRun({ stats: stats() })), tacticVerdict(tacticRun({ stats: stats({ n: 0 }) })),
      tacticVerdict(tacticRun({ stats: stats({ nav_return_pct: 9, nav_closed: 4, nav_trades: 5, nav_win_rate: 25, max_consecutive_losses: 6, max_loss: -40 }) })),
      tacticVerdict(tacticRun({ stats: stats({ nav_return_pct: 2.4, nav_closed: 0, nav_trades: 3 }) })),
      tacticVerdict(tacticRun({ stats: stats({ n: 35, covered_days: 4, low_sample: true, nav_return_pct: 9, nav_closed: 30, nav_trades: 35 }) })),
    ];
    for (const v of cases) { assert.ok(v); assert.doesNotMatch(all(v), JUDGING, all(v)); }
  });
});
