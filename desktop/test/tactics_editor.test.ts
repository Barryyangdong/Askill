// 战法编辑器：表单状态和 AST 互转、校验错误的落点、指标选择器的分组；再把编辑器真正渲染出来看用户看得到什么。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import {
  LAYER_MAX, astToForm, catalogOf, changeIndicator, conditionErrors, conditionToForm, emptyTactic, fieldErrors, formToAst, formToCondition,
  holdChoices, indicatorGroups, isDirty, looseErrors, newCondition, splitWords, startHint, valueKind, withLayerItems,
} from "../src/verticals/finance/tactics/editorModel.ts";
import { monthsNote, monthsStart, parseSettings, rangeNote, settingsBrief, settingsProblem } from "../src/verticals/finance/tactics/settingsModel.ts";
import type { Indicator, TacticAst } from "../src/verticals/finance/lib/tactics.ts";

const ind = (over: Partial<Indicator> & Pick<Indicator, "id" | "label" | "layer" | "type">): Indicator => ({
  unit: "", ops: over.type === "number" ? [">=", "<=", ">", "<", "between"] : over.type === "bool" ? ["is"] : ["is", "in", "not_in"],
  offsets: false, param: null, group: "daily", data_start: "2022-01-04", approx: false, source: "", note: "", rankable: false,
  effective_start: "2026-04-03", available: true, ...over,
});
const INDICATORS: Indicator[] = [
  ind({ id: "zt_count", label: "涨停家数", layer: "market", type: "number", unit: "家", offsets: true }),
  ind({ id: "zt", label: "收盘涨停", layer: "stock", type: "bool", offsets: true }),
  ind({ id: "lb", label: "连板数", layer: "stock", type: "number", unit: "板", offsets: true, group: "lb", rankable: true }),
  ind({ id: "ret_n", label: "近 N 日涨幅", layer: "stock", type: "number", unit: "%", offsets: true, rankable: true, param: { name: "N", label: "N（交易日）", min: 2, max: 60, default: 5 } }),
  ind({ id: "amount", label: "成交额", layer: "stock", type: "number", unit: "亿元", rankable: true }),
  ind({ id: "board", label: "板块", layer: "stock", type: "enum", values: [{ value: "main", label: "主板" }, { value: "bse", label: "北交所" }] }),
  ind({ id: "st", label: "是否 ST", layer: "stock", type: "bool", approx: true }),
  ind({ id: "first_seal", label: "首封时间", layer: "stock", type: "number", group: "pool", effective_start: "2026-11-23" }),
  ind({ id: "reason_tag", label: "涨停原因题材", layer: "stock", type: "text", group: "pool", effective_start: null, available: false }),
  ind({ id: "theme_rank", label: "题材内连板数排名", layer: "theme", type: "number" }),
];
const CATALOG = catalogOf(INDICATORS);

const TACTIC: TacticAst = {
  name: "二板确认", scope: "stock",
  pool_exclude: [{ ind: "st", op: "is", value: true }, { ind: "board", op: "in", value: ["bse"] }],
  timing: { mode: "any", items: [{ ind: "zt_count", op: ">=", value: 30, offset: -1 }] },
  theme: { mode: "all", items: [] },
  stock: { mode: "all", items: [{ ind: "lb", op: "between", value: [2, 2] }, { ind: "zt", op: "is", value: false }, { ind: "ret_n", op: "<=", value: 40, param: 10 }] },
  rank: { by: "amount", dir: "desc", top: 5, skip_prev_selected: true },
  fill: { at: "open", skip_limit_open: true, defer_days: 0 },
  exits: [{ type: "board_break", when: "observe" }, { type: "stop_loss", pct: 7 }, { type: "limit_broken" }],
  hold_days: [1, 3, 5, 10], default_hold: 5, expire_at: "close", defer_on_limit_down: true,
};

test("表单和 AST 互转：读进来再转回去，一个字段都不变", () => {
  assert.deepEqual(formToAst(astToForm(TACTIC), CATALOG), TACTIC);
});

test("条件转 AST：介于给两个数、是否给布尔、枚举给数组、题材词按顿号拆、偏移和参数只在指标支持时带上", () => {
  const f = (c: Parameters<typeof conditionToForm>[0]) => conditionToForm(c);
  assert.deepEqual(formToCondition({ ...f({ ind: "lb", op: "between", value: [1, 3] }), a: " 2 ", b: "4" }, CATALOG), { ind: "lb", op: "between", value: [2, 4] });
  assert.deepEqual(formToCondition({ ...f({ ind: "zt", op: "is", value: true }), offset: -2 }, CATALOG), { ind: "zt", op: "is", value: true, offset: -2 });
  assert.deepEqual(formToCondition({ ...f({ ind: "board", op: "in", value: ["main"] }), picks: ["main", "bse"], offset: -1 }, CATALOG), { ind: "board", op: "in", value: ["main", "bse"] }, "板块不支持日偏移，不带 offset");
  assert.deepEqual(formToCondition({ ...f({ ind: "reason_tag", op: "in", value: [] }), a: "机器人、算力, 芯片" }, CATALOG), { ind: "reason_tag", op: "in", value: ["机器人", "算力", "芯片"] });
  assert.deepEqual(formToCondition({ ...f({ ind: "ret_n", op: "<=", value: 40, param: 10 }), param: "20" }, CATALOG), { ind: "ret_n", op: "<=", value: 40, param: 20 });
  // 填错的照样交上去，让校验报「值必须是数字」，不在界面上悄悄改成 0
  assert.deepEqual(formToCondition({ ...f({ ind: "lb", op: ">=", value: 2 }), a: "两板" }, CATALOG), { ind: "lb", op: ">=", value: "两板" });
  assert.deepEqual(formToCondition({ ...f({ ind: "lb", op: ">=", value: 2 }), a: "" }, CATALOG), { ind: "lb", op: ">=", value: "" });
  assert.deepEqual(splitWords("a，b；c  d"), ["a", "b", "c", "d"]);
});

test("换指标：比较符不适用就换掉，值清空，参数取默认值；新条件用指标的第一个比较符", () => {
  const c = conditionToForm({ ind: "lb", op: "between", value: [2, 3], offset: -1 });
  const next = changeIndicator(c, CATALOG.get("zt")!);
  assert.equal(next.key, c.key);
  assert.equal(next.op, "is");
  assert.equal(next.a, "");
  assert.equal(next.offset, 0);
  assert.equal(changeIndicator(c, CATALOG.get("ret_n")!).op, "between", "还适用的比较符保留");
  assert.equal(newCondition(CATALOG.get("ret_n")!).param, "5");
  assert.equal(valueKind(CATALOG.get("board"), "is"), "enum_one");
  assert.equal(valueKind(CATALOG.get("board"), "not_in"), "enum_many");
  assert.equal(valueKind(CATALOG.get("lb"), "between"), "range");
  assert.equal(valueKind(CATALOG.get("reason_tag"), "in"), "text");
});

test("有没有改动只看转出来的规则，不看表单里的临时 key", () => {
  const a = astToForm(TACTIC), b = astToForm(TACTIC);
  assert.notEqual(a.stock.items[0]!.key, b.stock.items[0]!.key);
  assert.equal(isDirty(a, b, CATALOG), false);
  assert.equal(isDirty(a, { ...b, name: "二板确认 改" }, CATALOG), true);
  assert.equal(isDirty(a, withLayerItems(b, "stock", b.stock.items.slice(1)), CATALOG), true);
});

test("校验错误落到对应位置：单条条件、整层、其余字段；路径不认识的不吞掉", () => {
  const errors = [
    { path: "stock.items[1].value", message: "值必须是数字" },
    { path: "stock.items[1].param", message: "要填参数 N" },
    { path: "stock.items[10].op", message: "第十一条的错" },
    { path: "pool_exclude[0].ind", message: "只能放在择时里" },
    { path: "theme", message: "独立个股不能填择题材" },
    { path: "timing.mode", message: "只能是 all 或 any" },
    { path: "rank.top", message: "1 到 50" },
    { path: "exits[1]", message: "止损重复了" },
    { path: "exits[1].pct", message: "百分比不对" },
    { path: "mystery.field", message: "不认识的路径" },
  ];
  assert.deepEqual(conditionErrors(errors, "stock", 1), ["值必须是数字", "要填参数 N"]);
  assert.deepEqual(conditionErrors(errors, "stock", 0), []);
  assert.deepEqual(conditionErrors(errors, "stock", 10), ["第十一条的错"], "第 1 条不能把第 10 条的错也算进来");
  assert.deepEqual(conditionErrors(errors, "pool_exclude", 0), ["只能放在择时里"]);
  assert.deepEqual(fieldErrors(errors, "theme"), ["独立个股不能填择题材"]);
  assert.deepEqual(fieldErrors(errors, "stock"), [], "已经挂到单条条件上的不在整层重复");
  assert.deepEqual(fieldErrors(errors, "timing"), ["只能是 all 或 any"]);
  assert.deepEqual(fieldErrors(errors, "rank.top"), ["1 到 50"]);
  assert.deepEqual(fieldErrors(errors, "exits[1]"), ["止损重复了", "百分比不对"]);
  assert.deepEqual(looseErrors(errors).map((e) => e.path), ["mystery.field"]);
});

test("指标选择器：只列这一层的，快照类单独一组并写本机从哪天起，本机没有的写明，能搜", () => {
  const stock = indicatorGroups(INDICATORS, "stock");
  assert.deepEqual(stock.map((g) => g.title), ["个股 · 日线", "个股 · 涨停池快照"]);
  assert.ok(!stock.flatMap((g) => g.items).some((i) => i.layer !== "stock"));
  assert.deepEqual(indicatorGroups(INDICATORS, "market").map((g) => [g.title, g.items.map((i) => i.id)]), [["大盘", ["zt_count"]]]);
  assert.deepEqual(indicatorGroups(INDICATORS, "stock", "涨幅").flatMap((g) => g.items.map((i) => i.id)), ["ret_n"]);
  assert.deepEqual(indicatorGroups(INDICATORS, "stock", "", (i) => i.rankable).flatMap((g) => g.items.map((i) => i.id)), ["lb", "ret_n", "amount"]);
  // 目录里给模式用的账户层、持仓层：战法的三层里都不出现；模式的风控规则指名要才列
  const withSim = [...INDICATORS,
    ind({ id: "acct_drawdown_pct", label: "账户自峰值回撤", layer: "account", group: "sim", offsets: false, unit: "%" }),
    ind({ id: "hold_days", label: "持有天数", layer: "holding", group: "sim", offsets: false }),
  ];
  for (const layer of ["market", "theme", "stock"] as const) {
    assert.equal(indicatorGroups(withSim, layer).flatMap((g) => g.items).some((i) => i.layer === "account" || i.layer === "holding"), false, layer);
  }
  assert.deepEqual(indicatorGroups(withSim, ["market", "account"]).map((g) => [g.title, g.items.map((i) => i.id)]), [["大盘", ["zt_count"]], ["账户（模式的模拟账户）", ["acct_drawdown_pct"]]]);
  assert.equal(startHint(withSim.at(-2)!), "记账起就有");
  assert.equal(startHint(CATALOG.get("first_seal")!), "本机从 2026-11-23 起");
  assert.equal(startHint(CATALOG.get("lb")!), "2026-04-03 起");
  assert.equal(startHint(CATALOG.get("reason_tag")!), "本机没有");
  assert.deepEqual(holdChoices([1, 7]), [1, 2, 3, 5, 7, 10, 20]);
});

test("回测设置：区间够不够照实说，早于数据起点的写明实际从哪天起，没有数据的区间不让跑", () => {
  const cov = { first: "2026-04-03", last: "2026-12-03" };
  assert.equal(monthsStart("2026-12-03", 3), "2026-09-03");
  assert.equal(monthsStart("2026-03-31", 1), "2026-02-28");
  assert.equal(monthsStart("2026-01-15", 24), "2024-01-15");
  assert.equal(monthsNote(cov, 6), null);
  assert.match(monthsNote(cov, 12)!, /本机数据从 2026-04-03 起，不够 12 个月，实际从 2026-04-03 起算/);
  const base = { commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 };
  assert.equal(settingsProblem({ ...base, range: { months: 24 } }, cov), null, "近 N 个月不够时照样能跑，另有提示");
  assert.match(rangeNote({ start: "2025-01-01", end: "2026-06-30" }, cov)!, /实际从 2026-04-03 起算/);
  assert.match(settingsProblem({ ...base, range: { start: "2025-01-01", end: "2025-06-30" } }, cov)!, /本机数据从 2026-04-03 起，这段区间里没有数据/);
  assert.match(settingsProblem({ ...base, range: { start: "2026-06-01", end: "2026-12-31" } }, cov)!, /晚于本机数据的最后一天 2026-12-03/);
  assert.match(settingsProblem({ ...base, range: { start: "2026-08-01", end: "2026-07-01" } }, cov)!, /开始日期晚于结束日期/);
  assert.match(settingsProblem({ ...base, range: { months: 3 } }, { first: null, last: null })!, /还没有面板数据/);
  assert.match(settingsProblem({ ...base, oos_ratio: 0.6, range: { months: 3 } }, cov)!, /样本外比例/);
  assert.equal(settingsBrief({ ...base, range: { months: 6 } }), "近 6 个月 · 佣金万 2.5 · 滑点 0.1% · 样本外 30%");
  assert.equal(settingsBrief({ ...base, oos_ratio: 0, range: { start: "2026-05-01", end: "2026-09-30" } }), "2026-05-01 至 2026-09-30 · 佣金万 2.5 · 滑点 0.1% · 不切样本外");
  const fallback = { ...base, range: { months: 3 as const } };
  assert.deepEqual(parseSettings("不是 JSON", fallback), fallback);
  assert.deepEqual(parseSettings(JSON.stringify({ range: { months: 7 }, commission_bps: 3 }), fallback), { ...fallback, commission_bps: 3 });
});

test("编辑器渲染：各层带 n/10、全部满足 / 任一满足、取前几只、回测成交、卖点和持有档；错误写在对应条件旁", async () => {
  await withRenderer(async (r) => {
    const { TacticEditorForm, IndicatorList } = await r.load("/src/verticals/finance/tactics/Editor.tsx");
    const form = astToForm(TACTIC);
    const html = r.html(TacticEditorForm, {
      form, indicators: INDICATORS, onForm: () => undefined,
      errors: [{ path: "stock.items[2].param", message: "「近 N 日涨幅」要填参数 N（2 到 60）" }, { path: "exits[1].pct", message: "「止损」的百分比必须大于 0、不超过 50" }],
    });
    const text = textOf(html);
    assert.match(text, /有 2 处没通过校验/);
    assert.match(text, /基本信息.*名称.*选股范围.*独立个股.*看题材/);
    assert.match(text, /股票池剔除 2\/10.*满足任一条就剔除/);
    assert.match(text, /择时 1\/10 全部满足 任一满足/);
    assert.match(text, /择题材 0\/10.*选股范围是「独立个股」，这一层不用填/);
    assert.match(text, /择股 3\/10/);
    assert.match(text, /近 N 日涨幅.*「近 N 日涨幅」要填参数 N（2 到 60）/);
    assert.match(text, /每天取前几只.*排序依据.*成交额.*从大到小.*先去掉前一交易日已入选的/);
    assert.match(text, /回测成交.*T\+1 开盘.*T\+1 收盘.*开盘涨停视为买不进.*买不进顺延/);
    assert.match(text, /卖点 3\/6.*断板卖出.*当天收盘卖.*次日开盘卖.*止损.*「止损」的百分比必须大于 0、不超过 50.*炸板卖出/);
    assert.match(text, /加卖点 止盈 移动止损/, "已有的卖点类型不再出现在可加的里面");
    assert.match(text, /「跌破分时均价」「题材退潮」这一期不支持/);
    assert.match(text, /最长持有 4\/6.*1 日.*20 日.*默认看.*到期.*开盘卖.*收盘卖.*跌停卖不出顺延/);
    // 介于的两个框、T−1 的偏移、参数 N 都在
    assert.match(html, /aria-label="连板数 的下限"[^>]*value="2"|value="2"[^>]*aria-label="连板数 的下限"/);
    assert.match(html, /aria-label="近 N 日涨幅 的参数 N（2 到 60）"/);
    assert.match(html, /aria-label="涨停家数 取哪一天"/);
    assert.doesNotMatch(html, /aria-label="板块 取哪一天"/, "不支持日偏移的指标不显示偏移");

    // 一层满 10 条：不再给「加条件」
    const full = withLayerItems(form, "stock", Array.from({ length: LAYER_MAX }, () => newCondition(CATALOG.get("lb")!)));
    const fullText = textOf(r.html(TacticEditorForm, { form: full, indicators: INDICATORS, errors: [], onForm: () => undefined }));
    assert.match(fullText, /择股 10\/10/);
    assert.match(fullText, /已到 10 条上限/);

    // 看题材时择题材层可填
    const themed = textOf(r.html(TacticEditorForm, { form: { ...form, scope: "theme" }, indicators: INDICATORS, errors: [], onForm: () => undefined }));
    assert.doesNotMatch(themed, /这一层不用填/);

    // 指标列表：每项的数据起点；快照类写本机从某日起
    const list = textOf(r.html(() => createElement("div", null, createElement(IndicatorList, { indicators: INDICATORS, layer: "stock", q: "", onPick: () => undefined })), {}));
    assert.match(list, /个股 · 日线.*连板数 板 2026-04-03 起.*是否 ST 近似/);
    assert.match(list, /个股 · 涨停池快照.*首封时间 本机从 2026-11-23 起.*涨停原因题材 本机没有/);
    assert.doesNotMatch(list, /涨停家数/, "个股层的列表里没有大盘指标");
    const none = textOf(r.html(() => createElement("div", null, createElement(IndicatorList, { indicators: INDICATORS, layer: "stock", q: "不存在的", onPick: () => undefined })), {}));
    assert.match(none, /没有叫这个的指标/);
  });
});

test("新增战法的起点能通过自己的表单往返，择股留空等用户填", () => {
  const t = emptyTactic();
  assert.equal(t.stock.items.length, 0);
  assert.deepEqual(formToAst(astToForm(t), CATALOG), t);
});
