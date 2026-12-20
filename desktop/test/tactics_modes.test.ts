// 模式页：切换条、概览九格、已启用战法、当日账本、次日计划、仓位与候选、编辑抽屉里的表单。
// 渲染出来断言用户看得到的内容；账本和次日计划是模拟数据，不登记给 AI、不进台账。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import type {
  Indicator, ModeBookDay, ModeBookSummary, ModeReport, ModeRunRecord, ModeRunSummary, ModeSim, ModeSpec, ModeView, MyTactic, PanelStatus, PresetTactic, TacticAst, TacticStats,
} from "../src/verticals/finance/lib/tactics.ts";

const AST: TacticAst = {
  name: "首板", scope: "stock", pool_exclude: [], timing: { mode: "all", items: [] }, theme: { mode: "all", items: [] },
  stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }] }, rank: { by: "amount", dir: "desc", top: 5, skip_prev_selected: true },
  fill: { at: "open", skip_limit_open: true, defer_days: 0 }, exits: [], hold_days: [1, 5], default_hold: 5, expire_at: "close", defer_on_limit_down: true,
};
const stats = (over: Partial<TacticStats> = {}): TacticStats => ({
  n: 373, win_rate: 43.7, profit_loss_ratio: 0.85, avg_return: -1.08, avg_return_ci90: [-1.7, -0.4], median_return: -0.8, avg_excess: -0.9,
  max_gain: 38.52, max_loss: -27.2, max_consecutive_losses: 10, covered_days: 92, total_days: 125, low_sample: false, low_sample_reason: null, ...over,
});
const SPEC: ModeSpec = {
  name: "首板 + 二板",
  strategies: [
    { ref: { kind: "tactic", id: "t1", version: 2 }, enabled: true, pick_cap: "auto", lot: 2, gate: { mode: "always", items: [] }, reserve: 0 },
    { ref: { kind: "preset", id: "second_board" }, enabled: true, pick_cap: 3, lot: "equal", gate: { mode: "all", items: [{ ind: "zt_count", op: ">=", value: 30 }] }, reserve: 2 },
  ],
  tiers: [{ weight: 8, conditions: [{ ind: "zt_count", op: ">=", value: 60 }] }, { weight: 3, conditions: [{ ind: "zt_count", op: "<", value: 30 }] }],
  default_tier: 6, max_holdings: 5, max_per_stock: 2, max_per_theme: 2, pick_cap: 6, take_order: "round_robin",
  risk: [{ when: "close", conditions: [{ ind: "acct_drawdown_pct", op: ">=", value: 10 }], action: "no_new", value: 2 }],
  open_gate: null,
};
/** 开仓判定的默认配置（Python 的 gate.DEFAULT 的形状） */
const GATE_DEFAULT = {
  emotion: { items: [{ ind: "zt_count", lo: 20, hi: 100, weight: 20 }, { ind: "zb_rate", lo: 50, hi: 15, weight: 15 }], tiers: [20, 40, 60, 80] },
  long_short: { criteria: [{ ind: "sh_index_pct", op: ">=" as const, value: 0 }, { ind: "zb_rate", op: "<=" as const, value: 35 }], long_min: 4, short_max: 1 },
  score: { items: [{ ind: "emotion_index", lo: 0, hi: 100, weight: 40 }] },
  rules: [{ ind: "prev_top_dt", op: "is" as const, value: true }],
  risk: { low_min: 65, high_max: 35 }, enforce: false,
};
/** 某一天收盘后的开仓读数 */
const GATE_READING = {
  date: "2026-12-03", session: "close", session_label: "收盘",
  emotion: { index: 59.8, tier: "neutral", tier_label: "中性", tiers: [20, 40, 60, 80], tier_labels: ["冰点", "低迷", "中性", "活跃", "高潮"],
    items: [{ ind: "zt_count", label: "涨停家数", raw: 88, zero_at: 20, full_at: 100, weight: 20, score: 85, missing: false }, { ind: "zb_rate", label: "炸板率", raw: null, zero_at: 50, full_at: 15, weight: 15, score: null, missing: true }] },
  long_short: { verdict: "neutral", label: "中性日", met: 3, unknown: 0, total: 5, long_min: 4, short_max: 1, criteria: [{ ind: "sh_index_pct", text: "上证指数涨跌幅 ≥ 0%", raw: -0.21, met: false }] },
  score: { value: 52.3, items: [{ ind: "emotion_index", label: "情绪指数", raw: 59.8, zero_at: 0, full_at: 100, weight: 40, score: 59.8, missing: false }] },
  rules: [{ ind: "prev_top_dt", text: "昨日最高板今日跌停", raw: false, hit: false }],
  blocked: false, blocked_text: null, risk: "mid" as const, risk_label: "中",
  statement: "这是按固定公式把当日读数折算成的分数和档位，只描述已经发生的盘面，不构成投资建议，也不预测以后",
};
const RULES = [
  { section: "战法 1", text: "我的首板：每天最多 5 只候选（按战法自己的「每天取前几只」）；每只 2 成；一直启用；不预留" },
  { section: "战法 2", text: "二板确认：每天最多 3 只候选；每只按最多持有只数等分当天的仓位上限；全部满足才启用：涨停家数 ≥ 30 家；预留 2 成" },
  { section: "仓位档位", text: "每天收盘后从上往下判，先满足的一档生效：涨停家数 ≥ 60 家 → 8 成；否则 涨停家数 < 30 家 → 3 成；都不满足 → 6 成" },
  { section: "名额", text: "最多同时持有 5 只；单票不超过 2 成；同题材最多 2 只" },
  { section: "候选", text: "模式每天最多 6 只候选；各战法轮流各取一只" },
  { section: "风控 1", text: "每天收盘后判，全部满足时：账户自峰值回撤 ≥ 10% → 接下来 2 个交易日不开新仓" },
  { section: "记账", text: "T 日收盘后选出候选，T+1 按各战法的成交假设买入" },
];
const run = (over: Partial<ModeRunSummary> = {}): ModeRunSummary => ({
  run_id: "20261203-213323-a1b2c3", mode_id: "m1", mode_version: 1, name: "首板 + 二板", status: "done",
  started_at: "2026-12-03T12:33:23.000Z", finished_at: "2026-12-03T12:33:27.000Z",
  settings: { range: { months: 6 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 },
  stats: stats(), capital: { initial: 200000, final: 115209.58, total_return_pct: -42.4, max_drawdown_pct: 49.37 },
  range: { start: "2026-06-03", end: "2026-12-03" }, trading_days: 125, data_as_of: "2026-12-03", refused: null, error: null, notes: [], ...over,
});
const book = (over: Partial<ModeBookSummary> = {}): ModeBookSummary => ({
  enabled: true, start: "2026-11-03", capital: 200000, commission_bps: 2.5, slippage_pct: 0.1, enabled_at: "2026-12-03T12:40:00.000Z",
  mode_version: 1, as_of: "2026-12-03", days: 23, equity: 167320.7, day_pnl: 32.11, total_pnl: -32679.3, total_pnl_pct: -16.34, position_pct: 17.5, holdings: 1,
  updated_at: "2026-12-03T12:41:00.000Z", error: null, pending: null, notes: [], reset: null, updating: false, ...over,
});
const mode = (over: Partial<ModeView> = {}): ModeView => ({
  id: "m1", version: 1, name: "首板 + 二板",
  versions: [{ version: 1, created_at: "2026-12-03T12:00:00.000Z", name: "首板 + 二板", spec: SPEC, rules_text: RULES.map((r) => `【${r.section}】${r.text}`), rules: RULES }],
  refs: [
    { index: 0, kind: "tactic", id: "t1", version: 2, name: "我的首板", latest_version: 3, state: "stale", enabled: true },
    { index: 1, kind: "preset", id: "second_board", version: null, name: "二板确认", latest_version: null, state: "ok", enabled: true },
  ],
  problems: ["「我的首板」已经有 v3，这个模式还用 v2"], last_run: run(), run_count: 2, running: false, book: book(), ...over,
});
const PANEL: PanelStatus = {
  empty: false, first: "2026-04-03", last: "2026-12-03", days: 164, no_package: [], failed: {}, gaps: [], pool_days: ["2026-11-23"],
  columns: {}, built_at: null, source_first_day: "2022-01-04", note: "", updating: null, update_error: null, update_last_at: null,
};
const SIM: ModeSim = {
  statement: "历史统计不代表未来收益，不构成投资建议", as_of: "2026-12-03", start: "2026-11-03", requested_start: "2026-11-01", days: 23,
  initial_capital: 200000, equity: 167320.7, cash: 138020.7, market_value: 29300, position_pct: 17.5,
  day_pnl: -1832.11, day_pnl_pct: -1.08, total_pnl: -32679.3, total_pnl_pct: -16.34, peak_equity: 200000, drawdown_pct: 16.34,
  holdings: [{
    code: "000530", name: "冰山冷热", strategy: 0, strategy_name: "我的首板", strategy_id: "t1", strategy_version: 2, event_date: "2026-12-01", buy_date: "2026-12-02",
    buy_price: 5.72, shares: 5000, cost: 28610, last_price: 5.86, last_price_date: "2026-12-03", market_value: 29300, float_pnl: 690, hold_float_pct: 2.41, hold_days: 1, weight_pct: 17.5, themes: null,
  }],
  buys_today: [],
  sells_today: [{ code: "600715", name: "文投控股", strategy: 1, strategy_name: "二板确认", buy_date: "2026-11-27", price: 2.737, shares: 6200, amount: 16958.11, reason: "断板卖出（跌停或停牌顺延 2 日）", return_pct: -18.94, pnl: -3962.22, at: "盘中或收盘" }],
  skipped_today: [{ code: "002242", name: "九阳股份", strategy: 0, strategy_name: "我的首板", event_date: "2026-12-02", status: "no_open", reason: "空仓未买（仓位档位为 0，或风控禁止开新仓）" }],
  plan: {
    for: "下一个交易日", based_on: "2026-12-03", open: true, open_reason: "仓位上限 3 成（第 2 档条件满足）", cap_tenths: 3, cap_amount: 50196.21, tier: 1, position_tenths_now: 1.75,
    free_slots: 4, slots_freed_if_planned_sells_fill: 0, max_holdings: 5, risk_triggered: [],
    candidates: [{
      order: 1, code: "002156", name: "通富微电", strategy: 0, strategy_name: "我的首板", strategy_id: "t1", strategy_version: 2, event_date: "2026-12-03",
      rank_in_strategy: 1, rank_by: "amount", rank_by_label: "成交额", rank_dir: "desc", rank_value: 30.62, rank_text: "按「成交额」从大到小排在该战法当天第 1 名",
      buy_at: "开盘", planned_amount: 33464.14, themes: null, deferred: false, note: null,
    }],
    holdings: [{
      code: "000530", name: "冰山冷热", strategy: 0, strategy_name: "我的首板", strategy_id: "t1", strategy_version: 2, buy_date: "2026-12-02", hold_days: 1, max_hold_days: 5, days_left: 4,
      latest_sell_date: "2026-12-09", latest_sell_date_estimated: true, latest_sell_text: "最晚再持有 4 个交易日，到期按收盘价卖出（约 2026-12-09，按工作日推算，遇节假日顺延）",
      sell_conditions: [
        { type: "stop_loss", price: 5.32, text: "止损：最低价跌到 5.32 元（买入价下方 7%）" },
        { type: "trailing", price: 5.45, text: "移动止损：从买入后最高价回落 8%（按到今天为止的最高价，触发价 5.45 元）" },
        { type: "board_break", price: null, text: "断板卖出：收盘没涨停，当天收盘卖" },
      ],
      note: "任一条件触发即卖；跌停卖不出、停牌的日子顺延",
    }],
    note: "候选按这个顺序在下一个交易日尝试买入；能不能买进、买多少，要到那天逐只判。",
  },
  rules_text: [], notes: [], note: "这是程序按模式里的规则逐日记的虚拟账户，不是真实成交，也和真实持仓分开。",
};
const DAY: ModeBookDay = { book: book(), dates: ["2026-12-01", "2026-12-02", "2026-12-03"], date: "2026-12-03", sim: SIM };
const IND = (over: Partial<Indicator>): Indicator => ({
  id: "zt_count", label: "涨停家数", layer: "market", group: "daily", unit: "家", type: "number", ops: [">=", "<", "between"], offsets: true, rankable: false,
  available: true, effective_start: "2026-04-03", approx: false, note: "", ...over,
} as Indicator);
const INDICATORS = [IND({}), IND({ id: "acct_drawdown_pct", label: "账户自峰值回撤", layer: "account", group: "sim", unit: "%", offsets: false }), IND({ id: "zt", label: "收盘涨停", layer: "stock", type: "bool", ops: ["is"] }),
  IND({ id: "zb_rate", label: "炸板率", unit: "%" }), IND({ id: "sh_index_pct", label: "上证指数涨跌幅", unit: "%" }), IND({ id: "emotion_index", label: "情绪指数", unit: "分", algo: true }),
  IND({ id: "prev_top_dt", label: "昨日最高板今日跌停", type: "bool", ops: ["is"], unit: "" }),
  IND({ id: "acct_day_pnl_pct", label: "账户当日盈亏", layer: "account", group: "sim", unit: "%", offsets: false }),
  IND({ id: "acct_candidates", label: "当天候选只数", layer: "account", group: "sim", unit: "只", offsets: false }),
  IND({ id: "hold_drawdown_pct", label: "持仓自峰值回撤", layer: "holding", group: "sim", unit: "%", offsets: false }),
];
const MINE: MyTactic[] = [{
  id: "t1", enabled: true, from_preset: null, version: 3, name: "我的首板", last_run: null, run_count: 0,
  versions: [2, 3].map((version) => ({ version, created_at: "2026-12-02T01:00:00.000Z", name: "我的首板", tactic: AST, rules_text: [], rules: [] })),
}];
const PRESETS: PresetTactic[] = [{ id: "second_board", note: "", description: "", tactic: { ...AST, name: "二板确认" }, valid: true, rules_text: [], last_run: null, run_count: 0 }];
const noop = () => undefined;

async function router(r: any, el: any) {
  const { MemoryRouter } = await r.load("react-router-dom");
  return r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes"] }, el), {});
}

test("模式切换条：名称、战法和名额、最近一次回测的收益和回撤、是否在记账、新建模式；没回测过写「未回测」", async () => {
  await withRenderer(async (r) => {
    const { ModeSwitcher } = await r.load("/src/verticals/finance/tactics/ModeOverview.tsx");
    const modes = [mode(), mode({ id: "m2", name: "只做龙头", last_run: null, run_count: 0, book: null, problems: [] })];
    const t = textOf(await router(r, createElement(ModeSwitcher, { modes, selected: "m1", onSelect: noop, onNew: noop })));
    assert.match(t, /首板 \+ 二板 记账中 .*条战法 · 最多持有 .*只 .*回测 -42\.40% 回撤 -49\.37%/);
    assert.match(t, /只做龙头 .*条战法 · 最多持有 .*只 未回测 未记账/);
    assert.match(t, /新建模式/);
    assert.doesNotMatch(t, /胜率 0|盈亏比 0\.00/, "没回测过不写成 0");
  });
});

test("三张示例卡和全部模式菜单同步选中，风格实验标明来源，个人副本不沿用示例说明", async () => {
  await withRenderer(async (r) => {
    const { ModeSwitcher, ModeHead } = await r.load("/src/verticals/finance/tactics/ModeOverview.tsx");
    const demo = (key: string, name: string) => mode({
      id: key, name, example: { key, description: "观察新高 → 盘中确认", settings: run().settings },
    });
    const rotated = demo("wujiang_halfway", "乌江望月 · 多战法轮动");
    rotated.version = 2;
    rotated.refs = [{ ...rotated.refs[1]!, id: "wujiang_roll", name: "核心滚动" }];
    const demos = [demo("ice_relay", "冰点首板模式"), demo("rotation", "轮动模式"), rotated];
    const render = (modes: ModeView[], selected: string) => router(r, createElement(ModeSwitcher, { modes, selected, onSelect: noop }));
    const html = await render(demos, "wujiang_halfway");
    assert.match(textOf(html), /全部 3/);
    assert.match(html, /<select[^>]*aria-label="全部模式"/);
    assert.match(html, /<option[^>]*selected=""[^>]*>风格实验 · 乌江望月 · 多战法轮动/);
    assert.equal(html.match(/aria-pressed="false"/g)?.length, 2);
    assert.equal(html.match(/aria-pressed="true"/g)?.length, 1);
    assert.match(html, /<button[^>]*aria-pressed="true"[^>]*title="乌江望月 · 多战法轮动"/);
    assert.match(textOf(html), /冰点首板模式 系统示例 .*轮动模式 系统示例 .*乌江望月 · 多战法轮动 风格实验/);
    const mine = mode({ name: "我的副本" });
    const extended = await render([...demos, mine], mine.id);
    assert.match(textOf(extended), /全部 4/);
    assert.match(extended, /<option[^>]*selected=""[^>]*>我的 · 我的副本/);
    assert.doesNotMatch(await render([mine], mine.id), /全部模式/);
    const header = async (mode: ModeView) => textOf(await router(r, createElement(ModeHead, { mode, panel: PANEL, onEdit: noop, onDelete: noop, onBook: noop })));
    const style = await header(demos[2]!);
    assert.match(style, /风格模拟，非本人实盘.*观察新高 → 盘中确认/);
    assert.match(style, /核心滚动按隔日交易模拟，不含日内做 T/);
    assert.doesNotMatch(await header(demo("wujiang_halfway", "新高半路")), /核心滚动/);
    assert.doesNotMatch(style, /复制后可调整/);
    const original = await header(demos[0]!);
    assert.match(original, /复制后可调整/);
    assert.doesNotMatch(original, /非本人实盘|观察新高/);
    assert.doesNotMatch(await header(mine), /非本人实盘|观察新高|复制后可调整/);
  });
});

test("模式头：名字、版本、记账开关、编辑、删除；战法有新版本写明。没启用记账给「启用记账」", async () => {
  await withRenderer(async (r) => {
    const { ModeHead } = await r.load("/src/verticals/finance/tactics/ModeOverview.tsx");
    const props = { panel: PANEL, onEdit: noop, onDelete: noop, onBook: noop };
    const t = textOf(await router(r, createElement(ModeHead, { ...props, mode: mode() })));
    for (const op of ["记账中", "编辑", "删除模式"]) assert.ok(t.includes(op), op);
    assert.match(t, /「我的首板」已经有 v3，这个模式还用 v2/);
    assert.doesNotMatch(t, /回测设置|九格|胜率/, "回测的东西在下面的「回测」块");
    const fresh = textOf(await router(r, createElement(ModeHead, { ...props, mode: mode({ book: null, problems: [] }) })));
    assert.match(fresh, /开始每日模拟/);
  });
});

test("回测概览：九格、版本区间和回测时间、回测操作；模式改过写明", async () => {
  await withRenderer(async (r) => {
    const { ModeOverview } = await r.load("/src/verticals/finance/tactics/ModeOverview.tsx");
    const props = { panel: PANEL, settings: run().settings, record: null, onSettings: noop, onRun: noop, onHistory: noop };
    const t = textOf(await router(r, createElement(ModeOverview, { ...props, mode: mode() })));
    for (const label of ["胜率", "盈亏比", "笔数", "累计收益", "最大回撤", "初始资金", "期末资金", "最大单笔盈利", "最大单笔亏损"]) assert.match(t, new RegExp(label), label);
    assert.match(t, /胜率 43\.7% 盈亏比 0\.85 笔数 373 累计收益 -42\.40% 最大回撤 -49\.37% 初始资金 200,000 期末资金 115,210 最大单笔盈利 \+38\.52% 最大单笔亏损 -27\.20%/);
    assert.match(t, /回测 · v1 · 2026-06-03 至 2026-12-03 · 125 个交易日/);
    for (const op of ["历史回测（ 2 次）", "查看报告", "回测设置", "回测"]) assert.ok(t.includes(op), op);
    assert.doesNotMatch(t, /记账中|删除模式/, "记账开关和删除在模式头");
    assert.match(t, /初始资金 200,000/);
    assert.match(t, /历史统计不代表未来收益，不构成投资建议/);

    // 没回测过只写一次，不显示空统计格和空曲线
    const fresh = textOf(await router(r, createElement(ModeOverview, { ...props, mode: mode({ last_run: null, run_count: 0, book: null, problems: [] }) })));
    assert.equal(fresh.match(/未回测/g)?.length, 1);
    assert.doesNotMatch(fresh, /胜率|资金曲线|累计收益/);
    assert.doesNotMatch(fresh, /胜率 0|笔数 0/);

    // 模式改到了 v2，回测还是 v1 的
    const stale = textOf(await router(r, createElement(ModeOverview, { ...props, mode: mode({ version: 2 }) })));
    assert.match(stale, /这是 v1 的回测。模式已经改到 v2，要重新回测/);

    // 被拒绝：原因和怎么办原样写出来
    const refused = textOf(await router(r, createElement(ModeOverview, { ...props, mode: mode({ last_run: run({ status: "refused", stats: null, capital: null, refused: { reason: "面板还没有算好派生数据", remedy: "等回补结束" } }) }) })));
    assert.match(refused, /上次没跑成：面板还没有算好派生数据 （等回补结束）/);
    assert.doesNotMatch(refused, /胜率|资金曲线|累计收益/, "拒绝时不显示空统计格");
  });
});

test("已启用战法表：战法、笔数、胜率、盈亏比、版本；数来自这次模式回测，模式改过就不再套用", async () => {
  await withRenderer(async (r) => {
    const { StrategyTable } = await r.load("/src/verticals/finance/tactics/ModeOverview.tsx");
    const row = (index: number, name: string, n: number, win: number | null, ratio: number | null) => ({
      index, name, label: name, id: index ? "preset:second_board" : "t1", version: index ? null : 2, n, win_rate: win, profit_loss_ratio: ratio, avg_return: null, stats: stats({ n, win_rate: win, profit_loss_ratio: ratio, low_sample: n < 20 }),
      selected: 0, top_ranked: 0, bought: 0, holding: 0, duplicates_removed: 0, pnl: null, timing_blocked_days: 0, rejected_conditions: [],
    });
    const record = { ...run(), rules_text: [], previous: null, links: [], samples_omitted: true, report: { strategies: [row(0, "我的首板", 206, 44.66, 0.89), row(1, "二板确认", 7, 42.86, null)] } as unknown as ModeReport } as ModeRunRecord;
    const t = textOf(await router(r, createElement(StrategyTable, { mode: mode(), record })));
    assert.match(t, /战法 笔数 胜率 盈亏比 版本/);
    assert.match(t, /我的首板 战法已有 v3，模式还用 v2 206 44\.7% 0\.89 v2/);
    assert.match(t, /二板确认 7 42\.9% 样本不足 预设/);
    const changed = textOf(await router(r, createElement(StrategyTable, { mode: mode({ version: 2 }), record })));
    assert.match(changed, /模式改过，要重新回测/);
    assert.doesNotMatch(changed, /206/);
  });
});

test("当日账本：常驻「模拟盘」标记和说明；总资产、当日盈亏、累计盈亏、总仓位、开始记账日；持仓、今日买卖带原因；能切日期", async () => {
  await withRenderer(async (r) => {
    const { ModeBook } = await r.load("/src/verticals/finance/tactics/ModeBook.tsx");
    const html = await router(r, createElement(ModeBook, { book: book(), day: DAY, onDate: noop, onRefresh: noop }));
    const t = textOf(html);
    assert.ok((t.match(/模拟盘/g)?.length ?? 0) >= 4, "账本、今日买入、今日卖出、次日计划都带标记");
    assert.match(t, /程序按这套规则记的虚拟账户，不是你的真实持仓/);
    assert.match(t, /总资产 167,321 现金 138,021 · 市值 29,300/);
    assert.match(t, /当日盈亏 -1,832 -1\.08%/);
    assert.match(t, /累计盈亏 -32,679 -16\.34% · 回撤 16\.34%/);
    assert.match(t, /总仓位 17\.5% 持有 1 只/);
    assert.match(t, /开始记账日 2026-11-03 已记 23 个交易日/);
    assert.match(t, /要的开始记账日是 2026-11-01.*实际从 2026-11-03 起记/);
    assert.match(t, /股票 战法 买入日 成本 收盘 浮盈 市值 仓位/);
    assert.match(t, /冰山冷热 000530 我的首板 v2 2026-12-02 持有第 1 天 5\.72 5\.86 \+690 \+2\.41% 29,300 17\.5%/);
    assert.match(t, /今日买入.*这一天没有买入/);
    assert.match(t, /今天按规则该买而没买的 1 只.*九阳股份.*空仓未买/);
    assert.match(t, /文投控股 600715 二板确认 · 2026-11-27 买 断板卖出（跌停或停牌顺延 2 日） 2\.74 盘中或收盘 -3,962 -18\.94%/);
    assert.match(html, /<option value="2026-12-01"/, "能切到以前的日子");
    assert.match(t, /2026-12-03（最近）/);
    // 亏的是绿、赚的是红
    assert.match(html, /text-down[^>]*>-1,832/);
    assert.match(html, /text-up[^>]*>\+690/);
  });
});

test("账本的几种状态：没启用、正在记、没记成、规则变了重算，各写各的，不显示成 0", async () => {
  await withRenderer(async (r) => {
    const { ModeBook } = await r.load("/src/verticals/finance/tactics/ModeBook.tsx");
    const show = async (props: object) => textOf(await router(r, createElement(ModeBook, { onDate: noop, onRefresh: noop, ...props } as any)));
    const none = await show({ book: null, day: null });
    assert.match(none, /还没启用记账/);
    assert.match(none, /模拟盘/);
    const first = await show({ book: book({ as_of: null, days: null, equity: null, updating: true }), day: { book: null, dates: [], date: null, sim: null } });
    assert.match(first, /正在从开始记账日往后记/);
    assert.doesNotMatch(first, /总资产 0|总资产 —/);
    const failed = await show({ book: book({ error: "面板状态没读到", pending: "面板只到 2026-12-02，2026-12-03 的账等面板补到再记" }), day: DAY });
    assert.match(failed, /上次没记成：面板状态没读到/);
    assert.match(failed, /面板只到 2026-12-02/);
    const reset = await show({ book: book({ reset: { at: "2026-12-03T12:41:00.000Z", reason: "规则变了，账本已从开始记账日重算（模式改到了 v2）" } }), day: DAY });
    assert.match(reset, /规则变了，账本已从开始记账日重算（模式改到了 v2）/);
    const off = await show({ book: book({ enabled: false }), day: DAY });
    assert.match(off, /记账已停用，账本停在 2026-12-03/);
  });
});

test("次日计划：开不开仓及原因、仓位上限、空余名额；候选写按哪条战法和排序依据；持仓写卖出条件和最晚卖出日，推算的带「约」「估」；每块写明出自哪条战法哪个版本；底部常驻声明", async () => {
  await withRenderer(async (r) => {
    const { ModePlan } = await r.load("/src/verticals/finance/tactics/ModeBook.tsx");
    const t = textOf(await router(r, createElement(ModePlan, { sim: SIM })));
    assert.match(t, /次日计划 模拟盘 按 2026-12-03 收盘后的数据/);
    assert.match(t, /明日开不开仓 按规则可以开新仓 仓位上限 3 成（第 2 档条件满足）/);
    assert.match(t, /仓位上限 3 成 约 50,196 元 · 现在 1\.75 成/);
    assert.match(t, /空余名额 4 只 最多持有 5 只/);
    assert.match(t, /1 通富微电 002156 我的首板 v2 按「成交额」从大到小排在该战法当天第 1 名 （30\.62） 开盘 估 33,464/);
    // 排序依据的原始值按指标目录的单位格式化；Python 给的名字已经带版本号时不再补一遍
    const amount = IND({ id: "amount", label: "成交额", layer: "stock", unit: "亿元" });
    const named = { ...SIM, plan: { ...SIM.plan, candidates: SIM.plan.candidates.map((c) => ({ ...c, strategy_name: "我的首板（v2）", rank_value: 106.8451 })) } };
    const t2 = textOf(await router(r, createElement(ModePlan, { sim: named, indicators: [...INDICATORS, amount] })));
    assert.match(t2, /1 通富微电 002156 我的首板（v2） 按「成交额」从大到小排在该战法当天第 1 名 （106\.85 亿） 开盘/);
    assert.doesNotMatch(t2, /（v2） v2/);
    assert.match(t, /冰山冷热 000530 2026-12-02 买 · 持有第 1 天 我的首板 v2 止损：最低价跌到 5\.32 元（买入价下方 7%） 估 移动止损：.*断板卖出：收盘没涨停，当天收盘卖/);
    assert.match(t, /约 2026-12-09 还剩 4 个交易日/);
    assert.doesNotMatch(t, /估 止损/, "止损价由买入价定死，不标估");
    assert.match(t, /历史统计不代表未来收益，不构成投资建议。这是按你定的规则列出的清单，不是买卖建议。$/);
    assert.doesNotMatch(t, /目标价|建议买入|建议卖出|推荐/);

    // 不开新仓：写原因，候选是空的
    const closed = textOf(await router(r, createElement(ModePlan, { sim: { ...SIM, plan: { ...SIM.plan, open: false, open_reason: "风控 1 触发：接下来 2 个交易日不开新仓", candidates: [], risk_triggered: [{ rule: 0, action: "no_new", value: 2, text: "账户自峰值回撤 ≥ 10% → 接下来 2 个交易日不开新仓", sell: [] }] } } })));
    assert.match(closed, /按规则不开新仓 风控 1 触发：接下来 2 个交易日不开新仓/);
    assert.match(closed, /风控 1 触发：账户自峰值回撤 ≥ 10%/);
    assert.match(closed, /不开新仓，没有候选/);
  });
});

test("仓位与候选：只读列出档位、名额、候选、战法分配、风控；有按回撤判的风控就提醒空仓后不会自己恢复；同题材上限写明只在有快照的日子生效", async () => {
  await withRenderer(async (r) => {
    const { ModeRules } = await r.load("/src/verticals/finance/tactics/ModeRules.tsx");
    const t = textOf(await router(r, createElement(ModeRules, { mode: mode(), onEdit: noop })));
    assert.match(t, /仓位与候选 v1 · 「成」= 总资产的十分之一 编辑/);
    assert.match(t, /默认仓位 6 成 另有 2 档按条件 最多持有 5 只 单票上限 2 成 同题材上限 2 只 模式候选上限 每天 6 只 取票方式 各战法轮流/);
    assert.match(t, /涨停家数 ≥ 60 家 → 8 成；否则 涨停家数 < 30 家 → 3 成；都不满足 → 6 成/);
    assert.match(t, /顺序 战法 每天最多候选 每只 启用条件 预留/);
    assert.match(t, /1 我的首板 v2 战法已有 v3，模式还用 v2 按战法自己的「每天取前几只」 2 成 一直启用 不预留/);
    assert.match(t, /2 二板确认 预设 3 只 按最多持有只数等分 全部满足才启用：涨停家数 ≥ 30 家 2 成/);
    const preview = mode();
    preview.versions = [{...preview.versions[0]!, rules:[], rules_text:[]}];
    const renderReport = (version:number) => router(r, createElement(ModeRules, {mode:preview,record:{
      ...run({mode_version:version}), rules_text:["【战法 2】二板确认；全部满足才启用：上涨占比 ≥ 35%；上涨占比 < 60%；预留 2 成"],
    }})).then(textOf);
    assert.match(await renderReport(1), /上涨占比 ≥ 35%；上涨占比 < 60%/);
    assert.doesNotMatch(await renderReport(2), /上涨占比|没有按条件的档位|没有风控规则/);
    assert.match(t, /风控 1 每天收盘后判，全部满足时：账户自峰值回撤 ≥ 10% → 接下来 2 个交易日不开新仓/);
    assert.match(t, /开仓判定 .* 没有配。账本和次日计划里的开仓读数按默认公式算，只列出来，不影响开仓/);
    // 盘中风控、按持仓条件卖、开仓判定：用 Python 渲染好的文字
    const rich = mode();
    rich.versions = [{ ...rich.versions[0]!, spec: { ...SPEC, open_gate: { enforce: true, risk: { low_min: 70, high_max: 30 } },
      risk: [{ when: "intraday", at: 1030, conditions: [{ ind: "acct_day_pnl_pct", op: "<=", value: -2 }], action: "clear_all" }, { when: "close", conditions: [{ ind: "hold_drawdown_pct", op: ">=", value: 8 }], action: "sell_matched" }] },
      rules: [...RULES.filter((x) => !x.section.startsWith("风控")),
        { section: "风控 1", text: "每天 10:30 按当时的价格估算账户读数，全部满足时：账户当日盈亏 ≤ -2% → 按下一分钟的开盘价把能卖的持仓全部卖出（当天买的要到次日），当天不再买" },
        { section: "风控 2", text: "每天收盘后判，全部满足时：持仓自峰值回撤 ≥ 8% → 下一个交易日开盘卖出满足条件的那几只" },
        { section: "开仓判定", text: "每天收盘后算开仓打分和绝对规则；打分 ≥ 70 记低风险、≤ 30 或绝对规则触发记高风险；高风险时下一个交易日不开新仓" }] }];
    const rt = textOf(await router(r, createElement(ModeRules, { mode: rich })));
    assert.match(rt, /风控 1 每天 10:30 按当时的价格估算账户读数.*风控 2 每天收盘后判.*下一个交易日开盘卖出满足条件的那几只/);
    assert.match(rt, /开仓判定 .*打分 ≥ 70 记低风险、≤ 30 或绝对规则触发记高风险；高风险时下一个交易日不开新仓/);
    assert.match(t, /空仓以后总资产不再变化，回撤不会自己变小.*不会自己恢复/);
    assert.match(t, /同题材上限只在本机有涨停原因快照的日子生效/);

    const plain = mode();
    plain.versions = [{ ...plain.versions[0]!, spec: { ...SPEC, risk: [], max_per_theme: null }, rules: RULES.filter((x) => !x.section.startsWith("风控")) }];
    const p = textOf(await router(r, createElement(ModeRules, { mode: plain })));
    assert.match(p, /没有风控规则/);
    assert.match(p, /同题材上限 不限/);
    assert.doesNotMatch(p, /不会自己恢复|只在本机有涨停原因快照/);
    assert.doesNotMatch(p, /编辑/, "不给 onEdit 就没有编辑按钮");
  });
});

test("新建模式从可用战法快速创建，保留带入的版本，编辑已有模式可在快捷调整与完整设置之间切换", async () => {
  await withRenderer(async r => {
    const { ModeEditor, QuickModeForm } = await r.load("/src/verticals/finance/tactics/ModeEditor.tsx");
    const m = await r.load("/src/verticals/finance/tactics/modeModel.ts");
    const props = { title: "新建模式", indicators: INDICATORS, tactics: MINE, presets: PRESETS, version: 0,
      initial: m.emptyMode(), onClose: noop, onSave: async () => [] };
    const show = (over = {}) => r.html(ModeEditor, { ...props, ...over });
    const quick = show();
    assert.match(textOf(quick), /快速创建 完整设置.*选一条战法.*设置模拟仓位.*确认模式.*保存模式/);
    assert.match(quick, /value="我的首板 · v3 模拟"/);
    assert.match(textOf(quick), /收益可能与单条战法不同/);
    assert.match(textOf(quick), /按 5 只等分，每只计划投入总资产的 10%，单只上限 20%/);
    assert.match(textOf(quick), /下一交易日开盘尝试买入.*未另设账户风控.*历史统计不代表未来收益，不构成投资建议/);
    assert.doesNotMatch(textOf(quick), /战法分配|仓位档位|没有改动/);
    const imported = m.singleModeDraft(new URLSearchParams("simulate=t1&version=2"), MINE, PRESETS, run().settings);
    assert.match(show({ initial: imported.initial }), /value="tactic:t1@2" selected/);
    const disabled = MINE.map(t => ({ ...t, enabled: false }));
    const presetOnly = show({ tactics: disabled, presets: [{ ...PRESETS[0], experimental: true, note: "历史筛选，仍需验证。" }] });
    assert.match(presetOnly, /value="二板确认 · 预设 模拟"/);
    assert.match(textOf(presetOnly), /二板确认（预设）.*历史筛选，仍需验证/);
    assert.doesNotMatch(textOf(presetOnly), /我的首板/);
    const none = show({ tactics: disabled, presets: [{ ...PRESETS[0], valid: false }] });
    assert.match(textOf(none), /暂无可用战法/);
    assert.match(none, /<button[^>]*disabled[^>]*>[^<]*保存模式/);
    const existing = textOf(show({ version: 1, initial: SPEC }));
    assert.match(existing, /快捷调整 完整设置.*组合战法.*设置模拟仓位.*保存为新版本/);
    assert.doesNotMatch(existing, /快速创建/);
    const form = m.specToForm(SPEC);
    const custom = textOf(r.html(QuickModeForm, { ...props, form, onForm: noop, errors: [{ path: "risk", message: "请核对风控条件" }] }));
    assert.match(custom, /请核对风控条件.*已选 2 条战法.*已保留「完整设置」中的其他规则/);
    assert.doesNotMatch(custom, /未另设账户风控|按 5 只等分/);
    assert.deepEqual(m.formToSpec(form, new Map(INDICATORS.map(i => [i.id, i]))), SPEC);
  });
});

test("模式编辑抽屉的表单：战法分配、仓位档位、名额、候选、风控；校验错误显示在对应位置", async () => {
  await withRenderer(async (r) => {
    const { ModeEditorForm } = await r.load("/src/verticals/finance/tactics/ModeEditor.tsx");
    const { specToForm } = await r.load("/src/verticals/finance/tactics/modeModel.ts");
    const errors = [
      { path: "strategies[1].lot", message: "每只几成必须大于 0、不超过 10" },
      { path: "strategies[0].tactic.rank.top", message: "每天取前几只要在 1 到 50 之间" },
      { path: "tiers[0].conditions[0].value", message: "涨停家数要填数字" },
      { path: "risk[0].value", message: "不开新仓几个交易日：value 必须是 1 到 20 的整数" },
      { path: "default_tier", message: "默认仓位必须是 0 到 10 成" },
      { path: "weird", message: "不认识的字段「weird」" },
    ];
    const html = await router(r, createElement(ModeEditorForm, { form: specToForm(SPEC), indicators: INDICATORS, tactics: MINE, presets: PRESETS, errors, onForm: noop }));
    const t = textOf(html);
    for (const section of ["基本信息", "战法分配 2/10", "仓位档位 2/6", "名额", "候选", "风控规则 1/6", "开仓判定"]) assert.ok(t.includes(section), section);
    assert.match(t, /开仓判定的默认配置这次没读到，这一块先不能改；这个模式没有配/, "默认配置没读到时不在页面上另抄一份");
    assert.match(t, /有 6 处没通过校验/);
    assert.match(t, /weird：不认识的字段「weird」/, "没有对应位置的放在最上面");
    assert.match(t, /我的首板 v3.*我的首板 v2（旧版本）.*二板确认（预设）/, "能选最新版本，也保留模式里钉住的旧版本");
    assert.match(html, /<option value="tactic:t1@2" selected=""/);
    assert.match(t, /每只几成必须大于 0、不超过 10/);
    assert.match(t, /这条战法自己的规则没通过校验（rank\.top）：每天取前几只要在 1 到 50 之间/);
    assert.match(t, /涨停家数要填数字/);
    assert.match(t, /value 必须是 1 到 20 的整数/);
    assert.match(t, /默认仓位必须是 0 到 10 成/);
    assert.match(t, /预留合计 2 成/);
    assert.match(t, /第 1 档 · 全部满足时仓位上限/);
    assert.match(t, /风控 1 收盘后判 盘中判 全部满足时 不开新仓 减仓到 清仓 卖出满足条件的持仓/);
    assert.match(t, /可以用大盘层和账户层条件；持仓层条件只配「卖出满足条件的持仓」/);
    assert.match(t, /空仓以后总资产不再变化.*不会自己恢复/);
    assert.match(t, /同题材上限只在本机有涨停原因快照的日子生效/);
    assert.match(t, /各战法轮流/);
  });
});

test("模式编辑抽屉：开仓判定（权重阈值、是否强制）、盘中风控（判定时点）、按持仓条件卖、账户和持仓层的新指标", async () => {
  await withRenderer(async (r) => {
    const { ModeEditorForm } = await r.load("/src/verticals/finance/tactics/ModeEditor.tsx");
    const { specToForm } = await r.load("/src/verticals/finance/tactics/modeModel.ts");
    const spec: ModeSpec = { ...SPEC,
      risk: [
        { when: "intraday", at: 1030, conditions: [{ ind: "acct_day_pnl_pct", op: "<=", value: -2 }], action: "clear_all" },
        { when: "close", conditions: [{ ind: "hold_drawdown_pct", op: ">=", value: 8 }], action: "sell_matched" },
        { when: "close", conditions: [{ ind: "acct_candidates", op: ">=", value: 8 }], action: "no_new", value: 1 },
      ],
      open_gate: { enforce: true, risk: { low_min: 70, high_max: 30 } },
    };
    const errors = [{ path: "risk[0].at", message: "判定时点要在 09:31 到 14:55 之间" }, { path: "open_gate.risk", message: "low_min 要大于 high_max" }];
    const html = await router(r, createElement(ModeEditorForm, { form: specToForm(spec, GATE_DEFAULT), indicators: INDICATORS, tactics: MINE, presets: PRESETS, errors, onForm: noop }));
    const t = textOf(html);
    assert.match(t, /风控 1 收盘后判 盘中判 判定时点 全部满足时 不开新仓 减仓到 清仓 盘中只能用四个账户读数/);
    assert.doesNotMatch(t.slice(t.indexOf("风控 1"), t.indexOf("风控 2")), /卖出满足条件的持仓/, "盘中判的规则没有按持仓条件卖");
    assert.match(t, /判定时点要在 09:31 到 14:55 之间/);
    assert.match(html, /type="time"[^>]*value="10:30"|value="10:30"[^>]*type="time"/);
    assert.match(t, /风控 2 收盘后判 盘中判 全部满足时 .*逐只持仓判：大盘层、账户层条件对所有持仓相同，持仓层条件各算各的.*持仓自峰值回撤/);
    assert.match(t, /风控 3 .*当天候选只数/, "账户层的新指标能用在风控里");
    assert.match(t, /开仓判定 每天收盘后把当天的大盘读数按固定公式折成情绪指数、多空日、开仓打分和风险档/);
    assert.match(t, /这个模式 自己配公式 .*高风险时 只列读数 下一个交易日不开新仓 只拦新开仓/);
    assert.match(html, /aria-label="低风险：开仓打分不低于"[^>]*value="70"|value="70"[^>]*aria-label="低风险：开仓打分不低于"/);
    assert.match(t, /low_min 要大于 high_max/);
    assert.match(t, /情绪指数（0 到 100） 涨停家数 记 0 分 记 100 分 家 权重 .*炸板率.*权重合计 35/);
    assert.match(t, /五档分界 冰点 低迷 中性 活跃 高潮/);
    assert.match(t, /多空日 上证指数涨跌幅 .*炸板率.*满足 条以上记多头日， 条以下记空头日/);
    assert.match(t, /开仓打分（0 到 100） 情绪指数/);
    assert.match(t, /绝对规则（任一条满足就记高风险） 昨日最高板今日跌停/);
    assert.match(t, /只描述已经发生的盘面，不构成投资建议/);
  });
});

test("开仓判定：没改过的块留给默认公式，改过的才写进模式；不配就是 null", async () => {
  await withRenderer(async (r) => {
    const m = await r.load("/src/verticals/finance/tactics/modeModel.ts");
    const { catalogOf } = await r.load("/src/verticals/finance/tactics/editorModel.ts");
    const catalog = catalogOf(INDICATORS);
    const g = m.gateToForm({ enforce: true, risk: { low_min: 70, high_max: 30 } }, GATE_DEFAULT);
    assert.equal(g.on, true);
    assert.equal(g.emotion.length, 2, "分项取默认配置");
    assert.deepEqual(m.gateToConfig(g, catalog, GATE_DEFAULT), { risk: { low_min: 70, high_max: 30 }, enforce: true });
    const changed = { ...g, emotion: g.emotion.map((x: any, i: number) => (i === 0 ? { ...x, weight: "30" } : x)) };
    assert.deepEqual(m.gateToConfig(changed, catalog, GATE_DEFAULT).emotion.items[0], { ind: "zt_count", lo: 20, hi: 100, weight: 30 });
    assert.equal(m.gateToConfig({ ...g, on: false }, catalog, GATE_DEFAULT), null);
    // 默认配置没读到：原来存的原样带着
    const raw = { enforce: true, risk: { low_min: 70, high_max: 30 } };
    assert.deepEqual(m.gateToConfig(m.gateToForm(raw, null), catalog, null), raw);
    // 读数写成文字和数字，算不出的写原因
    const lines = m.gateLines(GATE_READING);
    assert.deepEqual(lines.map((l: any) => [l.label, l.value]), [["情绪指数", "59.8 分"], ["多空日", "中性日"], ["开仓打分", "52.3 分"], ["风险档", "中风险"]]);
    const none = m.gateLines({ ...GATE_READING, emotion: { ...GATE_READING.emotion, index: null }, risk: null, risk_label: null });
    assert.match(none[0].value, /没算出来/);
    assert.match(none[0].sub, /有数的分项不到一半（1\/2 项有数），不出分/);
    assert.equal(m.planGateText({ risk: "high", score: 22.5, blocked: false, enforced: true }), "开仓风险：高风险（开仓打分 22.5）；模式配了「高风险不开新仓」，下一个交易日不开新仓");
    // enforced 是「这一次拦了」，不是「配了」：配了但这一档不拦、没配、不知道配没配，三句各不相同
    assert.match(m.planGateText({ risk: "mid", score: 50, blocked: false, enforced: false }, true), /模式配了「高风险不开新仓」，这一档不拦/);
    assert.match(m.planGateText({ risk: "mid", score: 50, blocked: false, enforced: false }, false), /模式没有配「高风险不开新仓」，这个读数只是列出来，不影响开仓/);
    assert.match(m.planGateText({ risk: "mid", score: 50, blocked: false, enforced: false }), /；这个读数没有拦开仓$/);
    const versions = (enforce: boolean | null) => [{ version: 1, spec: { ...SPEC, open_gate: null } }, { version: 2, spec: { ...SPEC, open_gate: enforce === null ? null : { ...GATE_DEFAULT, enforce } } }];
    assert.equal(m.bookGateEnforce({ versions: versions(true) }, 2), true);
    assert.equal(m.bookGateEnforce({ versions: versions(true) }, 1), false);
    assert.equal(m.bookGateEnforce({ versions: versions(false) }, null), false);
    assert.equal(m.bookGateEnforce({ versions: [] }, 1), null);
    // 盘中风控只能用四个账户读数，按持仓条件卖只在收盘后
    assert.deepEqual(m.riskLayers("intraday"), ["account"]);
    assert.deepEqual(m.riskLayers("close"), ["market", "account", "holding"]);
    assert.deepEqual(m.riskActions("intraday").map((a: any) => a.key), ["no_new", "reduce_to", "clear_all"]);
    assert.equal(m.riskOnly("intraday")!({ id: "acct_candidates" }), false);
    const spec: ModeSpec = { ...SPEC, risk: [{ when: "intraday", at: 1030, conditions: [{ ind: "acct_day_pnl_pct", op: "<=", value: -2 }], action: "clear_all" }, { when: "close", conditions: [{ ind: "hold_drawdown_pct", op: ">=", value: 8 }], action: "sell_matched" }], open_gate: { enforce: true, risk: { low_min: 70, high_max: 30 } } };
    assert.deepEqual(m.formToSpec(m.specToForm(spec, GATE_DEFAULT), catalog, GATE_DEFAULT), spec, "盘中风控、按持仓条件卖、开仓判定读进表单再写出来不走样");
  });
});

test("开仓判定读数和次日计划里的那一块：四格文字和数字，逐项怎么算的，写明出自哪个模式哪个版本，带声明", async () => {
  await withRenderer(async (r) => {
    const { GateCells, GateFoot } = await r.load("/src/verticals/finance/tactics/ModeGate.tsx");
    const t = textOf(r.html(() => createElement("div", null, createElement(GateCells, { gate: GATE_READING }), createElement(GateFoot, { gate: GATE_READING, source: "出自模式「首板 + 二板」第 1 版的开仓判定配置" })), {}));
    assert.match(t, /情绪指数 59\.8 分 中性（五档：冰点 \/ 低迷 \/ 中性 \/ 活跃 \/ 高潮，分界 20 \/ 40 \/ 60 \/ 80）/);
    assert.match(t, /多空日 中性日 5 条判据满足 3 条/);
    assert.match(t, /开仓打分 52\.3 分/);
    assert.match(t, /风险档 中风险 按开仓打分和绝对规则分的档/);
    assert.match(t, /涨停家数 88 20 → 100 20 85\.0/);
    assert.match(t, /炸板率 缺数据 50 → 15 15 缺数据/, "缺的写缺数据，不写成 0");
    assert.match(t, /上证指数涨跌幅 ≥ 0% -0\.21 · 不满足/);
    assert.match(t, /昨日最高板今日跌停 否 · 没触发/);
    // 给了指标目录：分项读数和 0 分 / 100 分的读数按单位写
    const units = [IND({ id: "zt_count", label: "涨停家数", layer: "market", unit: "家" }), IND({ id: "zb_rate", label: "炸板率", layer: "market", unit: "%" }), IND({ id: "sh_index_pct", label: "上证指数涨跌幅", layer: "market", unit: "%" })];
    const tu = textOf(r.html(() => createElement("div", null, createElement(GateCells, { gate: GATE_READING, indicators: units })), {}));
    assert.match(tu, /涨停家数 88 家 20 家 → 100 家 20 85\.0/);
    assert.match(tu, /炸板率 缺数据 50% → 15% 15 缺数据/);
    assert.match(tu, /上证指数涨跌幅 ≥ 0% -0\.21% · 不满足/);
    // 目录里没有的读数（主线题材家数、上证距 20 日均线、主线题材跌停）用读数自带的单位
    const own = { ...GATE_READING,
      score: { value: 52.3, items: [{ ind: "main_zt_count", label: "主线题材涨停家数", unit: "家", raw: 22, zero_at: 3, full_at: 10, weight: 15, score: 100, missing: false }, { ind: "sh_ma20_dist", label: "上证收盘距 20 日均线", unit: "%", raw: 1.58, zero_at: -3, full_at: 3, weight: 15, score: 76.3, missing: false }] },
      rules: [{ ind: "main_dt_count", text: "主线题材跌停家数 ≥ 2 家", unit: "家", raw: 1, hit: false }] };
    const to = textOf(r.html(() => createElement("div", null, createElement(GateCells, { gate: own, indicators: units })), {}));
    assert.match(to, /主线题材涨停家数 22 家 3 家 → 10 家/);
    assert.match(to, /上证收盘距 20 日均线 1\.58% -3% → 3%/);
    assert.match(to, /主线题材跌停家数 ≥ 2 家 1 家 · 没触发/);
    assert.match(t, /只描述已经发生的盘面，不构成投资建议，也不预测以后。 出自模式「首板 \+ 二板」第 1 版的开仓判定配置 历史统计不代表未来收益，不构成投资建议。/);
    assert.doesNotMatch(t, /目标价|建议买入|推荐/);

    const { ModePlan } = await r.load("/src/verticals/finance/tactics/ModeBook.tsx");
    const plan = textOf(await router(r, createElement(ModePlan, { sim: { ...SIM, open_gate: GATE_READING, plan: { ...SIM.plan, open_gate: { risk: "mid", score: 52.3, blocked: false, enforced: false } } }, source: "出自模式「首板 + 二板」第 1 版", gateEnforce: true })));
    assert.match(plan, /开仓判定 2026-12-03 收盘后的读数 开仓风险：中风险（开仓打分 52\.3）；模式配了「高风险不开新仓」，这一档不拦/);
    assert.match(plan, /情绪指数 59\.8 分.*风险档 中风险/);
    assert.match(plan, /出自模式「首板 \+ 二板」第 1 版/);
    // 账本里存的读数不带日期：按计划的 based_on 写
    const noDate = textOf(await router(r, createElement(ModePlan, { sim: { ...SIM, open_gate: { ...GATE_READING, date: undefined }, plan: { ...SIM.plan, open_gate: { risk: "mid", score: 52.3, blocked: false, enforced: false } } }, source: "" })));
    assert.match(noDate, new RegExp(`开仓判定 ${SIM.plan.based_on} 收盘后的读数 开仓风险：中风险（开仓打分 52\\.3）；这个读数没有拦开仓`));
    assert.match(plan, /历史统计不代表未来收益，不构成投资建议/);
  });
});

test("账本的分红和逐日流水：当日分红、累计分红；逐日一行，点一行看那天；选中那天的买卖、分红、风控", async () => {
  await withRenderer(async (r) => {
    const { ModeBook } = await r.load("/src/verticals/finance/tactics/ModeBook.tsx");
    const div = { date: "2026-12-03", code: "000530", name: "冰山冷热", cash: 300, bonus_shares: 0, per10_cash: 0.6, per10_shares: 0, shares_after: 5000 };
    const sim = { ...SIM, dividends_today: [div], dividends_total: 512.5 };
    const steps = [
      { date: "2026-12-02", equity: 169152.81, cash: 140000, position_pct: 16.9, holdings: 1, day_pnl: -500, day_return_pct: -0.3, cap: 3, no_new: false, buys: 1, sells: 0, dividends: 0, next_cap: 3, next_no_new: false, skipped: 2, dividend_count: 0, risk: 0 },
      { date: "2026-12-03", equity: 167320.7, cash: 138020.7, position_pct: 17.5, holdings: 1, day_pnl: -1832.11, day_return_pct: -1.08, cap: 3, no_new: false, buys: 0, sells: 1, dividends: 300, next_cap: 0, next_no_new: true, skipped: 1, dividend_count: 1, risk: 1 },
    ];
    const step = { ...steps[1], buys_list: [], sells_list: SIM.sells_today, skipped_list: SIM.skipped_today, dividends_list: [div], risk_triggered: [{ rule: 0, action: "no_new", text: "账户自峰值回撤 ≥ 10% → 接下来 2 个交易日不开新仓" }] };
    const day = { ...DAY, sim, steps, step, full_dates: ["2026-12-02", "2026-12-03"] };
    const t = textOf(await router(r, createElement(ModeBook, { book: book(), day, onDate: noop, onRefresh: noop, source: "出自模式「首板 + 二板」第 1 版" })));
    assert.match(t, /当日分红 300\.00 累计 512\.50 · 已记进现金/);
    assert.match(t, /除权 冰山冷热 000530 ?：每 10 股派 0\.6 元；记进现金 300\.00 元/);
    assert.match(t, /逐日流水 模拟盘 2 个交易日 · 点一行看那一天的账本/);
    assert.match(t, /交易日 总资产 当日盈亏 仓位 持有 买入 卖出 没买成 分红 风控 次日上限/);
    assert.match(t, /2026-12-03 167,321 -1,832 -1\.08% 17\.5% 1 0 1 1 300\.00 1 0 成 不开新仓 2026-12-02 169,153/, "新的一天在上");
    assert.match(t, /2026-12-03 这一天 卖出 文投控股 600715 2\.74 × 6200 -3,962 断板卖出.*分红 冰山冷热.*风控 风控 1：账户自峰值回撤 ≥ 10%.*没买成 1 只：九阳股份/);
  });
});

test("模式页的纯函数：表单和规则互转不走样；错误归位；九格；最晚卖出日带「约」；开始记账日的默认值和校验", async () => {
  await withRenderer(async (r) => {
    const m = await r.load("/src/verticals/finance/tactics/modeModel.ts");
    const { catalogOf } = await r.load("/src/verticals/finance/tactics/editorModel.ts");
    const catalog = catalogOf(INDICATORS);
    const form = m.specToForm(SPEC);
    assert.deepEqual(m.formToSpec(form, catalog), SPEC, "读进表单再写出来，一个字段都不变");
    assert.equal(m.modeDirty(form, m.specToForm(SPEC), catalog), false);
    assert.equal(m.modeDirty(form, { ...form, default_tier: "7" }, catalog), true);
    // 填的不是数：原样交给服务端去报，不悄悄变成 0
    assert.equal(m.formToSpec({ ...form, max_holdings: "五" }, catalog).max_holdings, "五");
    assert.equal(m.formToSpec({ ...form, themeLimited: false }, catalog).max_per_theme, null);
    assert.deepEqual(m.formToSpec({ ...form, risk: [{ ...form.risk[0], action: "clear_all", value: "3" }] }, catalog).risk[0], { when: "close", conditions: SPEC.risk[0]!.conditions, action: "clear_all" });
    assert.deepEqual(m.emptyMode().strategies, []);

    const errors = [{ path: "tiers[1].conditions[0].value", message: "a" }, { path: "tiers[1].conditions", message: "b" }, { path: "tiers[1]", message: "c" }, { path: "strategies[0].tactic", message: "d" }, { path: "", message: "e" }];
    assert.deepEqual(m.condErrorsAt(errors, "tiers[1].conditions", 0), ["a"]);
    assert.deepEqual(m.errorsAt(errors, "tiers[1].conditions"), ["b"]);
    assert.deepEqual(m.blockErrors(errors, "tiers[1]", ["weight", "conditions"]), ["c"]);
    assert.deepEqual(m.blockErrors(errors, "strategies[0]", ["lot"]), ["这条战法自己的规则没通过校验（整体）：d"]);
    assert.deepEqual(m.looseModeErrors(errors), [{ path: "", message: "e" }]);
    assert.deepEqual(m.moved(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
    assert.deepEqual(m.moved(["a", "b", "c"], 0, -1), ["a", "b", "c"]);

    const cells = m.modeCells(run());
    assert.deepEqual(cells.map((c: any) => c.label), ["胜率", "盈亏比", "笔数", "累计收益", "最大回撤", "初始资金", "期末资金", "最大单笔盈利", "最大单笔亏损"]);
    assert.equal(cells[3].tone, "text-down");
    assert.ok(m.modeCells(null).every((c: any) => c.value === "未回测" && c.muted));
    assert.ok(m.modeCells(run(), true).every((c: any) => c.value === "回测中"));
    const empty = m.modeCells(run({ stats: stats({ n: 0, win_rate: null, profit_loss_ratio: null, max_gain: null, max_loss: null }), capital: { initial: 200000, final: 200000, total_return_pct: 0, max_drawdown_pct: 0 } }));
    assert.equal(empty[0].value, "没有成交");
    assert.equal(empty[2].value, "0");
    assert.equal(empty[4].value, "0.00%");
    const noLoss = m.modeCells(run({ stats: stats({ profit_loss_ratio: null, profit_loss_ratio_reason: "没有亏损的样本" }) }));
    assert.equal(noLoss[1].value, "没有亏损的样本");

    assert.equal(m.latestSellText({ latest_sell_date: "2026-12-09", latest_sell_date_estimated: true, latest_sell_text: "" }), "约 2026-12-09");
    assert.equal(m.latestSellText({ latest_sell_date: "2026-12-09", latest_sell_date_estimated: false, latest_sell_text: "" }), "2026-12-09");
    assert.equal(m.sourceText({ strategy_name: "首板", strategy_id: "preset:first_board", strategy_version: null }), "首板 预设");
    assert.equal(m.sourceText({ strategy_name: "竞价弱转强试跑（v1）", strategy_id: "t9", strategy_version: 1 }), "竞价弱转强试跑（v1）");
    assert.equal(m.sourceText({ strategy_name: "我的首板", strategy_id: "t1", strategy_version: 2 }), "我的首板 v2");
    assert.equal(m.holdDayText(0), "当天买入");
    assert.equal(m.holdDayText(3), "持有第 3 天");
    assert.equal(m.hasDrawdownRule(SPEC), true);
    assert.equal(m.hasDrawdownRule({ risk: [{ when: "close", conditions: [{ ind: "acct_day_pnl_pct", op: "<=", value: -3 }], action: "no_new" }] }), false);

    assert.equal(m.defaultBookStart({ first: "2026-04-03", last: "2026-12-03" }), "2026-11-03");
    assert.equal(m.defaultBookStart({ first: "2026-11-20", last: "2026-12-03" }), "2026-11-20");
    assert.equal(m.defaultBookStart(null), "");
    assert.equal(m.bookStartProblem("2026-11-03", 200000, { first: "2026-04-03", last: "2026-12-03" }), null);
    assert.match(m.bookStartProblem("2026-01-03", 200000, { first: "2026-04-03", last: "2026-12-03" }), /本机数据从 2026-04-03 起/);
    assert.match(m.bookStartProblem("2026-11-03", 500, { first: "2026-04-03", last: "2026-12-03" }), /初始资金/);
    assert.match(m.bookStartProblem("2026-11-03", 200000, null), /账本记不了/);

    const tab = await r.load("/src/verticals/finance/tactics/ModesTab.tsx");
    assert.equal(tab.parseModeSettings(null).capital, 200000);
    assert.deepEqual(tab.parseModeSettings(null).range, { months: 12 });
    assert.deepEqual(tab.parseModeSettings('{"range":{"months":6}}').range, { months: 6 });
    assert.equal(tab.parseModeSettings(JSON.stringify({ range: { months: 12 }, commission_bps: 3, slippage_pct: 0.2, oos_ratio: 0, capital: 500000 })).capital, 500000);
    assert.equal(tab.selectedMode([mode(), mode({ id: "m2" })], "m2").id, "m2");
    const updated = mode({id:"new", example:{key:"wujiang_halfway", description:"", settings:run().settings, prior_ids:["old"]}});
    assert.equal(tab.selectedMode([mode(), updated], "old").id, "new");
    assert.equal(tab.selectedMode([mode()], "gone").id, "m1");
    assert.equal(tab.selectedMode([], null), null);
    const ov = await r.load("/src/verticals/finance/tactics/ModeOverview.tsx");
    assert.match(ov.modeSettingsProblem({ ...run().settings, capital: 100 }, { first: "2026-04-03", last: "2026-12-03" }), /初始资金/);
    assert.equal(ov.modeSettingsProblem(run().settings, { first: "2026-04-03", last: "2026-12-03" }), null);
  });
});

test("模式页不把账本、候选、持仓计划登记给 AI，也不写台账", () => {
  const dir = new URL("../src/verticals/finance/tactics/", import.meta.url);
  const names = fs.readdirSync(dir).filter((n) => /^(Mode|mode)/.test(n));
  assert.ok(names.includes("ModesTab.tsx") && names.includes("ModeBook.tsx") && names.includes("modeModel.ts"));
  for (const name of [...names.map((n) => new URL(n, dir)), new URL("../src/verticals/finance/lib/tactics.ts", import.meta.url)]) {
    const source = fs.readFileSync(name, "utf8");
    assert.doesNotMatch(source, /core\/ai\/pageContext|\buseAiPage\s*\(|\buseAiDraft\s*\(|AiPageProvider/, `${name.pathname} 不能登记页面上下文`);
    assert.doesNotMatch(source, /ledgerUpsert|backend\.ledger|\/ledger\b/, `${name.pathname} 不能写台账`);
  }
});

test("我的模式：无模式时三步起步；账本与计划跟随所选日期，回看不重复展示最新计划", async () => {
  await withRenderer(async (r) => {
    const { ModesStart } = await r.load("/src/verticals/finance/tactics/ModesTab.tsx");
    const html = await router(r, createElement(ModesStart, { onNew: noop }));
    const t = textOf(html);
    assert.match(t, /创建第一个模拟账户.*01 选一条战法 .* 02 回测历史表现 .* 03 按需启用记账/);
    assert.doesNotMatch(html, /去战法库|完整战法库/);
    assert.match(t, /新建模式/);

    const { ModeBook } = await r.load("/src/verticals/finance/tactics/ModeBook.tsx");
    const latest = textOf(await router(r, createElement(ModeBook, { book: book(), day: DAY, onDate: noop, onRefresh: noop, plan: false })));
    assert.match(latest, /当日账本/);
    assert.doesNotMatch(latest, /次日计划/, "最近一天的计划在「今天」那块");
    const older = textOf(await router(r, createElement(ModeBook, { book: book(), day: { ...DAY, date: "2026-12-02" }, onDate: noop, onRefresh: noop, plan: false })));
    assert.doesNotMatch(older, /次日计划/);
    const { BookTimeline, ModePlan } = await r.load("/src/verticals/finance/tactics/ModeBook.tsx");
    const history = textOf(r.html(BookTimeline, { day: DAY, selected: "2026-12-02", onDate: noop }));
    assert.match(history, /历史回看.*返回最新/);
    const live = textOf(r.html(BookTimeline, { day: DAY, selected: "", onDate: noop }));
    assert.match(live, /最新账本/);
    assert.doesNotMatch(live, /返回最新/);
    const historicalPlan = textOf(await router(r, createElement(ModePlan, { sim: DAY.sim, latest: false })));
    assert.match(historicalPlan, /次日计划.*按该日数据回放/);
  });
});


test("单战法模拟只打开指定的版本，沿用输入成本，不带入探索和不复权口径", async () => {
  await withRenderer(async (r) => {
    const m = await r.load("/src/verticals/finance/tactics/modeModel.ts");
    const make = (q: string) => m.singleModeDraft(new URLSearchParams(q), MINE, PRESETS, run().settings);
    const draft = make("simulate=t1&version=2&start=2026-09-01&end=2026-12-01&commission_bps=3.5&slippage_pct=0&oos_ratio=0&execution=explore&ex_right=drop");
    assert.deepEqual(draft.initial.strategies.map((s: { ref: unknown }) => s.ref), [{ kind: "tactic", id: "t1", version: 2 }]);
    assert.match(draft.title, /严格撮合/);
    assert.deepEqual(draft.settings, { range: { start: "2026-09-01", end: "2026-12-01" }, capital: 200000, commission_bps: 3.5, slippage_pct: 0, oos_ratio: 0 });
    assert.ok(make("simulate=t1&version=1").error);
    assert.ok(make("simulate=t1").error);
    assert.deepEqual(make("simulate=preset:second_board&months=3").initial.strategies[0].ref, { kind: "preset", id: "second_board" });
    const spec = { ...SPEC, max_turnover_pct: 0.15 };
    const form = m.specToForm(spec);
    assert.equal(m.formToSpec(form, new Map()).max_turnover_pct, 0.15);
    assert.match(m.planGateText({ risk: null, unknown: true, enforced: true, blocked: false, score: null }), /未验证.*暂停新仓/);
  });
});

test("原计划复核按交易日、战法和原信号日核对，不用别的模式版本归因", async () => {
  await withRenderer(async (r) => {
    const { ModePlanReview } = await r.load("/src/verticals/finance/tactics/ModeBook.tsx");
    const prior = { plan: SIM.plan, source: "replay", version: 1, matches: true, changed: false };
    const fill = { ...SIM.plan.candidates[0], amount: 32100, at: "开盘", capacity_limited: true };
    const day = { ...DAY, calendar: [SIM.as_of, "2026-12-04"], date: "2026-12-04", prior,
      step: { date: "2026-12-04", buys_list: [fill], skipped_list: [] } };
    const show = async (over: object) => textOf(await router(r, createElement(ModePlanReview, { day: { ...day, ...over }, onDate: noop, indicators: [] })));
    assert.match(await show({}), /回放核对.*1 只候选.*1 笔模拟成交.*通富微电.*32,100\.00 元 · 容量缩量/);
    assert.match(await show({ prior: { ...prior, matches: false } }), /不匹配，无法核对/);
    assert.match(await show({ step: { ...day.step, buys_list: [{ ...fill, event_date: "2026-11-30" }] } }), /0 笔模拟成交.*待核实/);
  });
});

test("系统模式展示独立历史存档、可复制，个人模式不借用示例收益，隐私模式隐藏金额和曲线", async () => {
  await withRenderer(async r => {
    const { ModeOverview, ModeHead } = await r.load("/src/verticals/finance/tactics/ModeOverview.tsx");
    const { ModeDaily, NewModeChooser } = await r.load("/src/verticals/finance/tactics/ModeDesk.tsx");
    const demo = mode({ example: { key:"ice_relay", description:"试验首板", settings:run().settings }, name:"示例甲", last_run:null, book:null, run_count:0 });
    const show = async (c: any, props: object) => textOf(await router(r,createElement(c,props)));
    const head = await show(ModeHead,{ mode:demo, panel:PANEL, onCopy:noop });
    assert.match(head,/复制到我的模式/);
    assert.doesNotMatch(head,/删除模式|启用记账|编辑/);
    assert.match(await show(NewModeChooser,{modes:[demo], selected:demo, onClose:noop, onChoose:noop}),/复制示例甲.*从空白开始/);
    const args = { mode:demo, settings:run().settings, panel:null, record:null, onSettings:noop, onRun:noop, onHistory:noop };
    const offline = await show(ModeOverview,args);
    assert.match(offline,/历史示例 · 离线存档.*资金曲线/);
    assert.match(offline,/分段收益.*前 70% 交易日.*后 30% 交易日.*平仓交易来自 \d+ 个选股日/);
    assert.doesNotMatch(offline,/查看报告|回测设置/);
    assert.doesNotMatch(await show(ModeOverview,{...args, hide:true}),/200,000/);
    assert.doesNotMatch(await show(ModeOverview,{...args, mode:{ ...demo,example:undefined }}),/历史示例|资金曲线/);
    const sim = {...SIM, plan:{ ...SIM.plan, candidates:[], screening:[{index:0,name:"冰点首板",shortlist:0,taken:0,missing:0,reason:"涨停家数 ≤ 35 家（实际 61 家）"}] }};
    const day = await show(ModeDaily,{sim, mode:demo, historical:true, hide:true});
    assert.match(day,/模拟总资产.*••••.*历史计划.*0 只候选.*涨停家数 ≤ 35 家（实际 61 家）/);
    assert.doesNotMatch(day,/167,321|120,000|下一交易日计划|5\.32|5\.45/);
    const plan = await show(ModeDaily,{sim:{...SIM,plan:{...SIM.plan,open:true,free_slots:0}},mode:demo,historical:false});
    assert.match(plan,/下一交易日计划.*持股名额已满.*按「成交额」从大到小.*持仓卖出条件.*5\.32.*约 2026-12-09/);
  });
});
