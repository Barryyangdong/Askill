// 战法编辑器：表单状态和 AST 互转、校验错误的落点、指标选择器的分组；再把编辑器真正渲染出来看用户看得到什么。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import {
  LAYER_MAX, astToForm, catalogOf, changeIndicator, conditionErrors, conditionToForm, draftSummary, emptyTactic, fieldErrors, formToAst, formToCondition,
  hhmmText, hhmmValue, holdChoices, indValueText, isTimeIndicator, timeFieldInput, timeFieldValue, unitText, holdToAdd, indicatorGroups, isDirty, looseErrors, newCondition, newExit, splitWords, startHint, templateToGroup, valueKind, withLayerItems,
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
  buy_groups: [],
  fill: { at: "open", skip_limit_open: true, defer_days: 0 },
  exits: [{ type: "board_break", when: "observe" }, { type: "stop_loss", pct: 7 }, { type: "limit_broken" }],
  hold_days: [1, 3, 5, 10], default_hold: 5, expire_at: "close", defer_on_limit_down: true,
};

test("表单和 AST 互转：读进来再转回去，一个字段都不变", () => {
  assert.deepEqual(formToAst(astToForm(TACTIC), CATALOG), TACTIC);
});

test("指标目录缺失时改名仍保留交易日、条件和排序参数、真假及原有文本分组", () => {
  const tactic: TacticAst = {
    ...TACTIC,
    rank: { ...TACTIC.rank, by: "ret_n", param: 20 },
    stock: { mode: "all", items: [
      ...TACTIC.stock.items,
      { ind: "reason_tag", op: "is", value: "AI 芯片" },
      { ind: "reason_tag", op: "in", value: ["AI 芯片", "算力"] },
    ] },
    exits: [{ type: "custom", when: "observe", mode: "all", items: [{ ind: "zt", op: "is", value: false, offset: -2 }] }],
  };
  const form = astToForm(tactic);
  form.name = "只改名";
  for (const catalog of [catalogOf([]), catalogOf([CATALOG.get("lb")!])]) {
    assert.deepEqual(formToAst(form, catalog), { ...tactic, name: form.name });
    assert.match(draftSummary(form, catalog, true).flat().join(" "), /收盘未涨停/);
  }
});

test("切换指标后即使目录暂缺也不恢复旧值、偏移或参数", () => {
  const prior = conditionToForm({ ind: "ret_n", op: "<=", value: 40, offset: -2, param: 10 });
  const next = changeIndicator(prior, CATALOG.get("zt")!);
  const missing = catalogOf([]);
  assert.deepEqual(formToCondition(next, missing), { ind: "zt", op: "is", value: true });
  const text = changeIndicator(next, CATALOG.get("reason_tag")!);
  assert.deepEqual(formToCondition({ ...text, a: "机器人" }, missing), { ind: "reason_tag", op: "is", value: "机器人" });
  assert.deepEqual(formToCondition({ ...changeIndicator(next, CATALOG.get("ret_n")!), a: "3" }, missing), { ind: "ret_n", op: ">=", value: 3, param: 5 });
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

test("指标选择器：六层分组，这个位置能用的层在前、可选；其余各层照样列出来但锁住并写明能放在哪；能搜", () => {
  const stock = indicatorGroups(INDICATORS, "stock");
  assert.deepEqual(stock.map((g) => g.title), ["个股 · 盘后"]);
  assert.ok(!stock.flatMap((g) => g.items).some((i) => i.layer !== "stock"));
  assert.deepEqual(indicatorGroups(INDICATORS, "market").map((g) => [g.title, g.items.map((i) => i.id)]), [["大盘", ["zt_count"]]]);
  assert.deepEqual(indicatorGroups(INDICATORS, "stock", "涨幅").flatMap((g) => g.items.map((i) => i.id)), ["ret_n"]);
  assert.deepEqual(indicatorGroups(INDICATORS, "stock", "", (i) => i.rankable).flatMap((g) => g.items.map((i) => i.id)), ["lb", "ret_n", "amount"]);
  const all = [...INDICATORS,
    ind({ id: "acct_drawdown_pct", label: "账户自峰值回撤", layer: "account", group: "sim", unit: "%" }),
    ind({ id: "hold_days", label: "持有天数", layer: "holding", group: "sim" }),
    ind({ id: "auction_pct", label: "竞价涨幅", layer: "intraday", type: "number", group: "minute", unit: "%", effective_start: "2024-12-02" }),
  ];
  // 带上其余各层：六层都在，这个位置能用的在前，其余锁住、写明那一层能放在哪
  const groups = indicatorGroups(all, "stock", "", undefined, true);
  assert.deepEqual(groups.map((g) => [g.title, g.locked]), [["个股 · 盘后", false], ["大盘", true], ["题材", true], ["个股 · 盘中", true], ["持仓", true], ["账户", true]]);
  assert.equal(groups.find((g) => g.layer === "intraday")!.where, "只能放进盘中买点组");
  assert.equal(groups.find((g) => g.layer === "intraday")!.session, "盘中");
  // 盘中买点组只认盘中层；自定义卖出条件是持仓、个股盘后、大盘三层；模式风控收盘后判可用大盘、账户、持仓三层
  assert.deepEqual(indicatorGroups(all, "intraday", "", undefined, true).filter((g) => !g.locked).map((g) => g.layer), ["intraday"]);
  assert.deepEqual(indicatorGroups(all, ["holding", "stock", "market"]).map((g) => g.layer), ["holding", "stock", "market"]);
  for (const layer of ["market", "theme", "stock"] as const) {
    assert.equal(indicatorGroups(all, layer).flatMap((g) => g.items).some((i) => i.layer === "account" || i.layer === "holding" || i.layer === "intraday"), false, layer);
  }
  assert.equal(startHint(all.find((i) => i.id === "hold_days")!), "记账起就有");
  assert.equal(startHint(CATALOG.get("first_seal")!), "本机从 2026-11-23 起");
  assert.equal(startHint(CATALOG.get("lb")!), "2026-04-03 起");
  assert.equal(startHint(CATALOG.get("reason_tag")!), "本机没有");
  assert.equal(startHint(ind({ id: "i_seal_fund", label: "盘中封单金额", layer: "intraday", type: "number", group: "live", data_start: null, effective_start: null, available: false })), "没有历史数据");
  assert.deepEqual(holdChoices([1, 7]), [1, 2, 3, 5, 7, 10, 20]);
  assert.equal(holdToAdd("30", [1, 3]), 30);
  assert.equal(holdToAdd("61", [1, 3]), "填 1 到 60 的整数");
  assert.equal(holdToAdd("3", [1, 3]), "已经有 3 日这一档");
  assert.equal(holdToAdd("4", [1, 2, 3, 5, 10, 20]), "最多 6 档");
});

test("盘中买点组、新卖点和时刻：表单和 AST 互转不走样；填了买点组就按盘中成交", () => {
  const cat = catalogOf([...INDICATORS,
    ind({ id: "auction_pct", label: "竞价涨幅", layer: "intraday", type: "number", group: "minute", unit: "%" }),
    ind({ id: "hold_float_pct", label: "持仓浮盈亏", layer: "holding", type: "number", group: "sim", unit: "%" }),
  ]);
  const t: TacticAst = {
    ...TACTIC,
    buy_groups: [{ name: "竞价弱转强", items: [{ ind: "auction_pct", op: "between", value: [1, 7] }] }, { items: [{ ind: "auction_pct", op: ">=", value: 2 }] }],
    fill: { at: "intraday", skip_limit_open: true, defer_days: 1 },
    exits: [
      { type: "board_break", when: "watch", days: 3 }, { type: "below_vwap", pct: 1, after: 1000 },
      { type: "theme_fade", drop: 2, when: "observe" }, { type: "custom", mode: "any", items: [{ ind: "hold_float_pct", op: "<=", value: -5 }], when: "same_day" },
    ],
    hold_days: [1, 30], default_hold: 30,
  };
  assert.deepEqual(formToAst(astToForm(t), cat), t);
  assert.equal(hhmmText(932), "09:32");
  assert.equal(hhmmValue("10:05"), 1005);
  assert.equal(hhmmValue("abc"), "abc", "填的不是时刻原样交给校验");
  // 有买点组时成交一律是盘中；删光买点组后表单里还留着「盘中」，照样交上去让校验写明
  const f = astToForm(t);
  assert.equal(formToAst({ ...f, fill: { ...f.fill, at: "open" } }, cat).fill.at, "intraday");
  assert.equal(formToAst({ ...f, buy_groups: [] }, cat).fill.at, "intraday");
  assert.equal(newExit("below_vwap").after, "09:35");
  assert.equal(newExit("theme_fade").when, "observe");
  // 模板一键带入成一组：名字和条件照模板
  const g = templateToGroup({ id: "auction_weak_to_strong", name: "竞价弱转强", note: "示例参数，非推荐", description: "", valid: true, text: "", group: { name: "竞价弱转强", items: [{ ind: "auction_pct", op: "between", value: [1, 7] }] } });
  assert.equal(g.name, "竞价弱转强");
  assert.deepEqual(g.items.map((c) => formToCondition(c, cat)), [{ ind: "auction_pct", op: "between", value: [1, 7] }]);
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
    assert.match(text, /每天取前几只.*排序依据.*成交额.*从大到小.*排除上个交易日达标的股票/);
    assert.match(text, /回测成交.*下个交易日开盘.*下个交易日收盘.*开盘涨停视为买不进.*买不进顺延/);
    assert.match(text, /周一选股.*上周五.*上周四.*选股当天 上个交易日 上上个交易日/);
    assert.doesNotMatch(text, /T[−+\-][12]/);
    assert.match(html, /<option value="-1" selected="">上个交易日/);
    assert.match(text, /卖点 3\/8.*断板卖出.*当天收盘卖.*次日开盘卖.*断板后观察.*止损.*「止损」的百分比必须大于 0、不超过 50.*炸板卖出/);
    assert.match(text, /加卖点 止盈 移动止损 跌破分时均价 题材退潮 自定义条件/, "已有的卖点类型不再出现在可加的里面，新类型都能加");
    assert.doesNotMatch(text, /这一期不支持/);
    assert.match(text, /盘中买点组 0\/5.*没有买点组：按下面「回测成交」里选的开盘或收盘买/);
    assert.match(text, /回测成交.*下个交易日开盘.*下个交易日收盘.*盘中触发后下一分钟成交/);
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
    assert.match(list, /个股 · 盘后.*连板数 板.*盘后 2026-04-03 起.*是否 ST 近似.*首封时间 盘后 本机从 2026-11-23 起.*涨停原因题材 盘后 本机没有/);
    // 别的层也列出来，但写明这里不能选、那一层能放在哪
    assert.match(list, /大盘 1 项 盘后读数 这里不能选：择时、自定义卖出条件；模式的仓位档位、启用条件、风控规则 涨停家数/);
    assert.match(list, /题材 1 项 盘后读数 这里不能选：择题材/);
    // 盘中买点组：模板一键带入、组内条件、上限；新卖点各自的设置；自定义卖出条件
    const intra = [...INDICATORS,
      ind({ id: "auction_pct", label: "竞价涨幅", layer: "intraday", type: "number", group: "minute", unit: "%", effective_start: "2024-12-02" }),
      ind({ id: "rt_vwap_dist", label: "距分时均价", layer: "intraday", type: "number", group: "minute", unit: "%", approx: true, algo: true, note: "按逐笔合成的分钟线算" }),
      ind({ id: "hold_float_pct", label: "持仓浮盈亏", layer: "holding", type: "number", group: "sim", unit: "%" }),
    ];
    const templates = [
      { id: "auction_weak_to_strong", name: "竞价弱转强", note: "示例参数，非推荐", description: "集合竞价高开", valid: true, text: "竞价涨幅 介于 1% 到 7%", group: { name: "竞价弱转强", items: [{ ind: "auction_pct", op: "between" as const, value: [1, 7] as [number, number] }] } },
      { id: "above_vwap_breakout", name: "均价线上放量走强", note: "示例参数，非推荐", description: "", valid: true, text: "距分时均价 ≥ 1%", group: { items: [{ ind: "rt_vwap_dist", op: ">=" as const, value: 1 }] } },
    ];
    const withGroups = astToForm({
      ...TACTIC, buy_groups: [{ name: "竞价弱转强", items: [{ ind: "auction_pct", op: "between", value: [1, 7] }] }], fill: { at: "intraday", skip_limit_open: true, defer_days: 0 },
      exits: [{ type: "board_break", when: "watch", days: 2 }, { type: "below_vwap", pct: 0, after: 935 }, { type: "theme_fade", drop: 2, when: "observe" }, { type: "custom", mode: "all", items: [{ ind: "hold_float_pct", op: "<=", value: -5 }], when: "same_day" }],
    });
    const gtext = textOf(r.html(TacticEditorForm, { form: withGroups, indicators: intra, templates, errors: [{ path: "buy_groups[0].items[0].value", message: "下限不能大于上限" }], onForm: () => undefined }));
    assert.match(gtext, /盘中买点组 1\/5 .*组内条件要在同一分钟全部满足。任一组触发后，下一分钟尝试买入/);
    assert.match(gtext, /第 1 组 · 同一分钟全部满足 1\/10 竞价涨幅.*下限不能大于上限/);
    assert.match(gtext, /加一组 套用模板 竞价弱转强 均价线上放量走强/, "第一个模板是竞价弱转强");
    assert.match(gtext, /模板是什么（\s?2 个，示例参数，非推荐）/);
    assert.match(gtext, /填了盘中买点组，就按盘中买点成交/);
    assert.match(gtext, /下一分钟开在涨停价视为买不进/);
    assert.match(gtext, /断板卖出 当天收盘卖 次日开盘卖 断板后观察 个交易日 当日收盘没涨停。观察期内重新涨停就取消这次卖出.*下个交易日开盘尝试卖出/);
    assert.match(gtext, /跌破分时均价 低于均价 %（0 = 一跌破就算） 从 起判/);
    assert.match(gtext, /题材退潮 天梯等级一天降 级以上，或退出龙头池 当天收盘卖 次日开盘卖/);
    assert.match(gtext, /自定义条件 全部满足 任一满足 当天收盘卖 次日开盘卖 1\/10.*持仓浮盈亏/);
    const glist = textOf(r.html(() => createElement("div", null, createElement(IndicatorList, { indicators: intra, layer: "intraday", q: "", onPick: () => undefined })), {}));
    assert.match(glist, /个股 · 盘中 2 项 盘中读数 竞价涨幅 % 盘中 2024-12-02 起 距分时均价 % 近似 自定算法 按逐笔合成的分钟线算 盘中/);
    assert.match(glist, /个股 · 盘后 .* 这里不能选：股票池、择股、自定义卖出条件/);
    assert.match(glist, /持仓 1 项 盘后读数 这里不能选：战法的自定义卖出条件/);

    const none = textOf(r.html(() => createElement("div", null, createElement(IndicatorList, { indicators: INDICATORS, layer: "stock", q: "不存在的", onPick: () => undefined })), {}));
    assert.match(none, /没有叫这个的指标/);
  });
});

test("新增战法的起点能通过自己的表单往返，择股留空等用户填", () => {
  const t = emptyTactic();
  assert.equal(t.stock.items.length, 0);
  assert.deepEqual(formToAst(astToForm(t), CATALOG), t);
});

test("新建可快速套入整条战法，也能自行设置。已有版本可快捷调整或切换完整设置", async () => {
  await withRenderer(async r => {
    const { TacticEditor, ConditionRow } = await r.load("/src/verticals/finance/tactics/Editor.tsx");
    const shared = { title: "新增战法", indicators: INDICATORS, onClose() {}, onSave: async () => [] };
    const preset = { id: "second", tactic: TACTIC, valid: true, experimental: true };
    const quick = textOf(r.html(TacticEditor, { ...shared, initial: emptyTactic(), version: 0, presets: [preset, { ...preset, id: "no", valid: false, tactic: { ...TACTIC, name: "无效模板" } }] }));
    assert.match(quick, /快速创建 完整设置.*从模板开始 1 条.*二板确认.*战法名称.*自己填写条件.*每天最多选几只.*最长持有多久.*保存战法.*请选模板/);
    assert.doesNotMatch(quick, /无效模板|盘中买点组/);
    const draft = textOf(r.html(TacticEditor, { ...shared, initial: TACTIC, version: 0, presets: [preset] }));
    assert.match(draft, /核对模拟规则.*上个交易日的涨停家数至少30家.*近 10 日涨幅.*成交额从大到小取前 5 只.*模拟买入.*下一个交易日开盘.*下一交易日开盘尝试卖出.*止损 7%.*买入后的第 5 个交易日收盘到期/);
    const existing = textOf(r.html(TacticEditor, { ...shared, initial: TACTIC, version: 1 }));
    assert.match(existing, /快捷调整 完整设置.*战法名称.*最长持有.*保存为新版本/);
    assert.doesNotMatch(existing, /快速创建/);
    const other = textOf(r.html(ConditionRow, { c: conditionToForm(TACTIC.timing.items[0]!), catalog: CATALOG, indicators: INDICATORS, layer: "market", errors: [], onChange() {}, onRemove() {} }));
    assert.match(other, /判断当天 上个交易日 上上个交易日/);
    assert.doesNotMatch(other, /选股当天/);
  });
});

test("摘要随草稿更新，严格执行说明和探索口径分开，预设原件不变", () => {
  const original = { ...TACTIC, exits: [{ type: "board_break", when: "same_day" }] } as TacticAst;
  const f = astToForm(original);
  f.rank.top = "2";
  f.default_hold = 3;
  f.fill.at = "close";
  f.stock.items[0]!.offset = -2;
  const strict = draftSummary(f, CATALOG, true).map(([, line]) => line).join(" ");
  assert.match(strict, /上上个交易日的连板数为2板.*取前 2 只.*下一个交易日收盘模拟买入.*下一交易日开盘尝试卖出.*第 3 个交易日收盘到期/);
  assert.match(draftSummary(f, CATALOG, false).flat().join(" "), /当天收盘尝试卖出/);
  assert.equal(formToAst(f, CATALOG).stock.items[0]?.offset, -2);
  assert.equal(original.stock.items[0]?.offset, undefined);
  assert.equal(original.rank.top, 5);
});


test("时刻类指标：显示和输入都是 09:25，限在交易时段；存的仍是契约的 HHMM；指标读数统一格式化", async () => {
  // 纯函数
  assert.equal(isTimeIndicator({ unit: "HHMM" }), true);
  assert.equal(isTimeIndicator({ unit: "%" }), false);
  assert.equal(timeFieldValue("925"), "09:25");
  assert.equal(timeFieldValue("1430"), "14:30");
  assert.equal(timeFieldValue(""), "");
  assert.equal(timeFieldInput("09:25"), "925");
  assert.equal(timeFieldInput(""), "");
  assert.equal(unitText({ unit: "HHMM" }), "时刻");
  assert.equal(unitText({ unit: "亿元" }), "亿");
  assert.equal(indValueText(106.8451, { unit: "亿元", type: "number" }), "106.85 亿");
  assert.equal(indValueText(10.68, { unit: "亿元", type: "number" }), "10.68 亿");
  assert.equal(indValueText(-0.2149, { unit: "%", type: "number" }), "-0.21%");
  assert.equal(indValueText(35, { unit: "%", type: "number" }), "35%");
  assert.equal(indValueText(88, { unit: "家", type: "number" }), "88 家");
  assert.equal(indValueText(3, { unit: "次", type: "number" }), "3 次");
  assert.equal(indValueText(931, { unit: "HHMM", type: "number" }), "09:31");
  assert.equal(indValueText(1.2345, { unit: "", type: "number" }), "1.23");
  assert.equal(indValueText(true), "是");
  assert.equal(indValueText(null, { unit: "%", type: "number" }), "缺数据");
  assert.equal(indValueText("hot", { unit: "", type: "enum", values: [{ value: "hot", label: "高潮" }] }), "高潮");

  await withRenderer(async (r) => {
    const { TacticEditorForm, IndicatorList } = await r.load("/src/verticals/finance/tactics/Editor.tsx");
    const intra = [...INDICATORS,
      ind({ id: "i_time", label: "当前时间", layer: "intraday", type: "number", group: "minute", unit: "HHMM", ops: [">=", "<=", ">", "<", "between"] }),
      ind({ id: "first_seal_x", label: "首封时刻", layer: "stock", type: "number", group: "seal", unit: "HHMM", ops: [">=", "<=", ">", "<", "between"] }),
    ];
    const ast = { ...TACTIC, buy_groups: [{ name: "竞价弱转强", items: [{ ind: "i_time", op: "<=" as const, value: 925 }] }], fill: { at: "intraday" as const, skip_limit_open: true, defer_days: 0 },
      stock: { mode: "all" as const, items: [...TACTIC.stock!.items, { ind: "first_seal_x", op: "between" as const, value: [930, 1000] as [number, number] }] } };
    const form = astToForm(ast);
    const html = r.html(TacticEditorForm, { form, indicators: intra, errors: [], onForm: () => undefined });
    // 时间输入框：值是 09:25，限 09:15 到 15:00；介于的上下限各一个
    assert.match(html, /<input[^>]*type="time"[^>]*aria-label="当前时间 的值（09:15 到 15:00）"[^>]*>/);
    for (const [label, value] of [["当前时间 的值", "09:25"], ["首封时刻 的下限", "09:30"], ["首封时刻 的上限", "10:00"]]) {
      const tag = new RegExp(`<input[^>]*aria-label="${label}（09:15 到 15:00）"[^>]*>`).exec(html)?.[0] ?? "";
      assert.match(tag, /type="time"/, label);
      assert.match(tag, new RegExp(`value="${value}"`), label);
      assert.match(tag, /min="09:15"/, label);
      assert.match(tag, /max="15:00"/, label);
    }
    assert.doesNotMatch(textOf(html), /HHMM/, "页面上不出现 HHMM");
    // 存回去仍是契约的 HHMM 整数
    const back = formToAst(form, catalogOf(intra));
    assert.deepEqual(back.buy_groups?.[0]?.items[0], { ind: "i_time", op: "<=", value: 925 });
    assert.deepEqual(back.stock?.items.at(-1), { ind: "first_seal_x", op: "between", value: [930, 1000] });
    // 目录里时刻类指标的单位写成「时刻」
    const list = textOf(r.html(() => createElement("div", null, createElement(IndicatorList, { indicators: intra, layer: "intraday", q: "当前", onPick: () => undefined })), {}));
    assert.match(list, /当前时间 时刻/);
    assert.doesNotMatch(list, /HHMM/);
  });
});

test("战法回测的默认区间是近 12 个月，和清单上系统回测的区间一样长；没记过设置时读到的就是它", async () => {
  const { withRenderer } = await import("./helpers/render.ts");
  await withRenderer(async (r) => {
    const { DEFAULT_RUN_SETTINGS } = await r.load("/src/verticals/finance/lib/tactics.ts");
    assert.deepEqual(DEFAULT_RUN_SETTINGS.range, { months: 12 });
    const { readTacticSettings } = await r.load("/src/verticals/finance/tactics/tacticSubmission.ts");
    assert.deepEqual(readTacticSettings().range, { months: 12 });
  });
});
