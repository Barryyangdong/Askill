// 龙虎榜席位条件换了可选项（2026-12-25）：选得到的就是对照表里的那几种；存着旧叫法的战法、引用它的模式，页面上写明要改哪里、
// 不能悄悄地选不出股票，旧值在编辑器里看得见、去得掉。
import assert from "node:assert/strict";
import test from "node:test";
import directory from "../../backtest/tactics/indicators.json" with { type: "json" };
import templates from "../../backtest/tactics/presets.json" with { type: "json" };
import { textOf, withRenderer } from "./helpers/render.ts";
import { catalogOf, conditionToForm, formToCondition } from "../src/verticals/finance/tactics/editorModel.ts";
import type { Indicator } from "../src/verticals/finance/lib/tactics.ts";

const path = "/src/verticals/finance/tactics/";
const PROBLEM = "「游资名」里有不能再选的：「T王」归到席位类型「拉萨天团」。删掉它，或换成能选的；要看拉萨天团，改用条件「龙虎榜席位类型」";
const INDICATORS = directory.indicators.map((i) => ({ rankable: false, effective_start: "2025-09-01", available: true, ...i })) as unknown as Indicator[];
const CATALOG = catalogOf(INDICATORS);

const presets = templates.presets.map((p) => ({ ...p, valid: true, rules_text: ["【择股】筛选条件"], last_run: null, run_count: 0 }));
const tactic = { ...presets[0]!.tactic, name: "跟着席位走" };
const saved = (versions: object[]) => ({ id: "seat", enabled: true, name: "跟着席位走", version: versions.length, run_count: 0, last_run: null,
  versions: versions.map((over, i) => ({ version: i + 1, created_at: "2026-12-01T00:00:00Z", name: "跟着席位走", tactic, rules: [], rules_text: ["【择股】游资名 是 T王"], ...over })) });
const broken = saved([{ problems: [PROBLEM] }]);
const fixed = saved([{ problems: [PROBLEM] }, {}]);
const v1 = { kind: "tactic" as const, id: "seat", version: 1 }, v2 = { ...v1, version: 2 };
const good = { kind: "preset" as const, id: presets[0]!.id };
const viewOf = (mine: object) => ({ presets, tactics: [mine], modes: [], examples: [], running: [], errors: [], indicators: INDICATORS, panel: { first: "2025-09-01", last: "2026-12-18", ready: true } });

test("席位条件的可选项按对照表来：类型六种，游资名里没有拉萨天团、量化和没有依据的叫法", async () => {
  await withRenderer(async (r) => {
    const { ConditionRow } = await r.load(path + "Editor.tsx");
    const row = (ind: string, op: string, value: unknown) => r.html(ConditionRow, { c: conditionToForm({ ind, op, value } as never), indicators: INDICATORS, catalog: CATALOG, layer: "stock", errors: [], onChange() {}, onRemove() {} });
    assert.match(textOf(row("lhb_seat_type", "in", ["hot"])), /游资 量化 拉萨天团 机构 北向 其他营业部/);
    const names = textOf(row("lhb_hot_money", "in", ["章盟主"]));
    assert.match(names, /章盟主 陈小群 作手新一 赵老哥/);
    assert.doesNotMatch(names, /T王|量化打板|佛山系|不能选了/);
  });
});

test("条件里存着的旧叫法：编辑器里照样看得见、标着不能选了，点掉以后存回去的规则里就没有它", async () => {
  await withRenderer(async (r) => {
    const { ConditionRow } = await r.load(path + "Editor.tsx");
    const row = (c: object, errors: string[] = []) => r.html(ConditionRow, { c, indicators: INDICATORS, catalog: CATALOG, layer: "stock", errors, onChange() {}, onRemove() {} });
    const many = conditionToForm({ ind: "lhb_hot_money", op: "in", value: ["赵老哥", "T王"] });
    const html = row(many, [PROBLEM]);
    assert.match(textOf(html), /T王（不能选了）/);
    assert.ok(textOf(html).includes(PROBLEM), "要改什么就写在这条条件下面");
    assert.equal((html.match(/<input type="checkbox" checked=""/g) ?? []).length, 2, "旧值是勾着的，看得见才点得掉");
    assert.deepEqual(formToCondition({ ...many, picks: many.picks.filter((x) => x !== "T王") }, CATALOG), { ind: "lhb_hot_money", op: "in", value: ["赵老哥"] });
    // 只选一个的写法是下拉框：选中的仍是旧值，不会悄悄显示成第一项
    assert.match(row(conditionToForm({ ind: "lhb_hot_money", op: "is", value: "T王" })), /<option value="T王" selected="">T王（不能选了）<\/option>/);
  });
});

test("战法库和战法详情：规则要改的战法写明改哪里，不能加进模式、不能回测，仍能编辑", async () => {
  await withRenderer(async (r) => {
    const { TacticWorkspace } = await r.load(path + "TacticWorkspace.tsx");
    const { DeckActions } = await r.load(path + "DeckActions.tsx");
    const props = { refs: [], search: { filter: "mine", text: "" }, selected: v1, hide: false, full: false, busy: false };
    const page = r.html(TacticWorkspace, { ...props, view: viewOf(broken) });
    const text = textOf(page);
    assert.ok(text.includes(`要先改规则才能用。${PROBLEM}。`), text);
    assert.match(text, /跟着席位走.*规则要改/);
    assert.match(text, /编辑战法/);
    assert.doesNotMatch(page, /<button[^>]*>[^<]*加入模式/);
    // 改好存成新版本：不再提示
    const after = textOf(r.html(TacticWorkspace, { ...props, selected: v2, view: viewOf(fixed) }));
    assert.doesNotMatch(after, /要先改规则|规则要改/);

    const inspect = textOf(r.html(DeckActions, { action: { kind: "inspect", ref: v1 }, view: viewOf(broken) }));
    assert.ok(inspect.includes(PROBLEM) && /编辑/.test(inspect), inspect);
    const run = r.html(DeckActions, { action: { kind: "run", ref: v1 }, view: viewOf(broken) });
    assert.ok(textOf(run).includes("要先改规则才能回测。" + PROBLEM), textOf(run));
    assert.ok(textOf(run).split(PROBLEM).length === 2 && textOf(run).includes("要先改规则，原因见上面"), "整段原因只写一次，按钮旁边一句话带过");
    assert.match(run, /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*开始回测/s);
  });
});

test("模式：引用了规则要改的战法，组合里标出来；编辑时写明先改哪条，保存按钮不能点", async () => {
  await withRenderer(async (r) => {
    const { ModeEditor } = await r.load(path + "ModeEditor.tsx");
    const { emptyMode } = await r.load(path + "modeModel.ts");
    const { ModeCombination } = await r.load(path + "ModeCombination.tsx");
    const item = (ref: object, over: object = {}) => ({ ref, enabled: true, pick_cap: "auto", lot: "equal", gate: { mode: "always", items: [] }, reserve: 0, ...over });
    const view = viewOf(broken);
    const foot = (strategies: object[]) => {
      const desk = { view, overlay: false, inspect() {}, open() {}, render: (node: unknown) => node };
      const html = r.html(ModeEditor, { desk, title: "编辑 · 练习", version: 1, initial: { ...emptyMode(), name: "练习", strategies }, indicators: [], tactics: view.tactics, presets, panel: view.panel,
        settings: { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 }, onSave: async () => [], onClose() {} } as never);
      return { all: textOf(html), end: textOf(html.slice(html.lastIndexOf('class="td-confirm"'))) };
    };
    const why = "「跟着席位走」的规则要先改：到战法库改好再换成新版本，或从模式里移除";
    assert.ok(foot([item(good), item(v1)]).end.includes(why));
    assert.ok(foot([item(good), item(v1, { enabled: false })]).end.includes(why), "停用了也要改：校验看所有战法的规则");
    assert.match(foot([item(good), item(v1)]).all, /跟着席位走（规则要改）/);
    assert.ok(!foot([item(good)]).end.includes("规则要先改"));

    const mode = { id: "m", name: "练习", version: 1, versions: [{ spec: { ...emptyMode(), name: "练习", strategies: [item(good), item(v1)] } }],
      refs: [{ ...good, index: 0, state: "ok", enabled: true, name: presets[0]!.tactic.name, version: null, latest_version: null },
        { ...v1, index: 1, state: "invalid", enabled: true, name: "跟着席位走", latest_version: 1, problem: PROBLEM, fixed: false }] };
    assert.match(textOf(r.html(ModeCombination, { view, mode, hide: false, detail: null })), /跟着席位走.{0,40}规则要改/);
    // 点开这条战法：写明具体改哪里（模式页顶上只说哪条要改、去哪改）
    assert.ok(textOf(r.html(ModeCombination, { view, mode, hide: false, detail: v1 })).includes(`规则要改了才能用。${PROBLEM}。`));
  });
});

test("新建模式不会默认挑中规则要改的战法；引用状态写成一句看得懂的话", async () => {
  await withRenderer(async (r) => {
    const { brokenRef, firstModeRef, modeSource, refChoices, refStateText, singleModeDraft } = await r.load(path + "modeModel.ts");
    assert.equal(brokenRef(v1, [broken]), "跟着席位走");
    assert.equal(brokenRef(v2, [fixed]), null);
    assert.equal(modeSource(v1, [broken], presets), null);
    assert.equal(modeSource(v2, [fixed], presets).tactic.name, "跟着席位走");
    assert.equal(firstModeRef([broken], presets).kind, "preset");
    assert.deepEqual(firstModeRef([fixed], presets), v2);
    assert.deepEqual(refChoices([broken], presets, null).mine.map((c: { label: string }) => c.label), ["跟着席位走 v1（规则要改）"]);
    const settings = { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 };
    assert.match(singleModeDraft(new URLSearchParams("simulate=seat&version=1"), [broken], presets, settings).error, /规则要改了才能用/);
    const ref = (over: object) => refStateText({ index: 0, ...v1, name: "跟着席位走", latest_version: 1, state: "invalid", enabled: true, problem: PROBLEM, ...over }).text;
    assert.deepEqual([ref({}), ref({ fixed: true, latest_version: 2 })], ["规则要改了才能用", "v1 的规则要改，战法库里已有改好的 v2"]);
  });
});

test("数据覆盖里席位单列一行：历史还没取完时，看得到席位条件从哪天起能用", async () => {
  await withRenderer(async (r) => {
    const { SideCoverage } = await r.load(path + "Detail.tsx");
    const text = textOf(r.html(SideCoverage, { side: { lhb: { start: "2025-08-18", days: 330 }, seat: { start: "2026-04-01", days: 180 } }, runs: null }));
    assert.match(text, /龙虎榜 从 2025-08-18 起， 330 天 用在：是否上龙虎榜 龙虎榜席位 从 2026-04-01 起， 180 天 用在：席位类型、游资名/);
  });
});
