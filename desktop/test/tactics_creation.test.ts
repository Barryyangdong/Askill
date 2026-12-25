import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import { emptyTactic } from "../src/verticals/finance/tactics/editorModel.ts";
import templates from "../../backtest/tactics/presets.json" with { type: "json" };

const path = "/src/verticals/finance/tactics/";
const panel = { first: "2025-09-01", last: "2026-09-01", ready: true };
const settings = { range: { months: 12 }, commission_bps: 1, slippage_pct: 0.1, oos_ratio: 0.3 };
const tactic = {
  ...emptyTactic(), name: "换手研究",
  stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }, { ind: "zt", op: "is", value: false, offset: -1 }] },
  exits: [{ type: "custom", when: "observe", mode: "all", items: [
    { ind: "hold_days", op: ">=", value: 1 }, { ind: "zt", op: "is", value: false },
  ] }],
};
const indicators = [
  { id: "zt", type: "bool", layer: "stock", label: "收盘涨停", ops: ["is"], available: true },
  { id: "hold_days", type: "number", layer: "holding", label: "持有天数", unit: "日", ops: [">="], available: true },
  { id: "amount", type: "number", layer: "stock", label: "成交额", unit: "亿元", ops: [">="], rankable: true, available: true },
];
const presets = ["first_board","second_board"].map((id,i) => ({ id, valid: true, tactic: { ...tactic, name: i ? "二板确认" : "首板" } }));
/** 页面里由工作区外壳给出；这里原样画出草稿本身 */
const desk = { view: { presets, tactics: [] }, overlay: false, inspect() {}, open() {}, render: (node: unknown) => node };
const props = { version: 0, panel, settings, indicators, presets, onSave: async () => [], onClose() {} };

test("新建战法只用一组卡片，默认三张，展开含亏损模板，收起保留已选项", async () => {
  await withRenderer(async r => {
    const { StarterCards } = await r.load(path + "Editor.tsx");
    const choices = ["换手首板", "换手二板", "低位首板", "首板", "二板确认"].map((name, index) => ({
      preset: { id: String(index), tactic: { ...tactic, name } },
    }));
    const show = (expanded: boolean, selectedId?: string) => r.html(StarterCards, { choices, expanded, selectedId });
    const compact = show(false);
    assert.match(textOf(compact), /从模板开始 5 条 展开全部.*换手首板.*换手二板.*低位首板/);
    assert.equal(compact.match(/aria-pressed=/g)?.length, 3);
    assert.match(compact, /aria-expanded="false"/);
    assert.doesNotMatch(compact, /二板确认/);
    const full = show(true);
    assert.match(textOf(full), /收起.*换手首板.*换手二板.*低位首板.*首板.*二板确认/);
    assert.match(full, /aria-expanded="true"/);
    assert.doesNotMatch(full, /实验|示例/);
    const picked = show(false, "4");
    assert.match(picked, /aria-pressed="true"><b>二板确认<\/b>/);
    assert.equal(picked.match(/aria-pressed=/g)?.length, 3);
    const fallback = r.html(StarterCards, { choices: choices.slice(-1), expanded: false });
    assert.match(textOf(fallback), /从模板开始 1 条.*二板确认/);
    assert.doesNotMatch(fallback, /展开全部/);
  });
});

test("模板带着系统回测读数时，写明几条照历史挑过条件、没挑过的同期多少；没挑过的标「原始规则」，读数不标红绿", async () => {
  await withRenderer(async r => {
    const { TacticEditor, StarterCards } = await r.load(path + "Editor.tsx");
    const { comparisonRows } = await r.load(path + "TacticHistory.tsx");
    const real = templates.presets.map(p => ({ ...p, valid: true, rules_text: [], last_run: null, run_count: 0 }));
    const text = textOf(r.html(TacticEditor, { ...props, presets: real, title: "新建战法", initial: real[0]!.tactic }));
    assert.match(text, /从模板开始 20 条.*系统回测 \d{4}-\d\d-\d\d 至 \d{4}-\d\d-\d\d 18 条照这段行情挑过条件，收益偏高；没挑过的首板同期 -\d+\.\d\d%。.*历史统计不代表未来收益，不构成投资建议。/);
    const cards = r.html(StarterCards, { choices: comparisonRows(real), expanded: true });
    assert.match(textOf(cards), /首板 -\d+\.\d\d% 前 5 只 · 最长 \d+ 日 原始规则/);
    assert.doesNotMatch(cards, /text-up|text-down/);
  });
});

test("快速建战法能直接试选一天，解释具体卖出条件，保存与回测可一次完成", async () => {
  await withRenderer(async r => {
    const { TacticEditor } = await r.load(path + "Editor.tsx");
    const html = r.html(TacticEditor, { ...props, title: "新建战法", initial: tactic });
    const text = textOf(html);
    assert.match(text, /从模板开始 2 条.*首板.*二板确认/);
    assert.doesNotMatch(text, /全部战法模板|实验模板|规则示例/);
    assert.match(text, /什么行情才选.*选哪些股票.*优先选谁.*何时模拟买卖/);
    assert.match(text, /上个交易日的收盘未涨停/);
    assert.match(text, /持有天数至少1日，且收盘未涨停.*下一交易日开盘/);
    assert.match(text, /试选这一天/);
    assert.match(text, /验证战法 每天最多用前一日总资产的 20% 买入.*加入模式后.*收益可能不同/);
    assert.match(html, /aria-label="战法创建步骤"/);
    assert.match(html, /aria-current="step".*选股/);
    assert.doesNotMatch(text, /T-[12]/);
    assert.match(text, /近 12 个月.*保存并验证战法.*保存战法/);
    const missing = textOf(r.html(TacticEditor, { ...props, title: "新建战法", initial: tactic, panel: null }));
    assert.match(missing, /保存战法.*先更新/);
    assert.doesNotMatch(missing, /试选这一天/);
  });
});

test("多战法副本保留顺序和分配，按单票上限测算空仓时的预算，隐私模式遮住金额", async () => {
  await withRenderer(async r => {
    const { ModeEditor } = await r.load(path + "ModeEditor.tsx");
    const { emptyMode } = await r.load(path + "modeModel.ts");
    const initial = { ...emptyMode(), name: "组合练习", max_holdings: 3, default_tier: 10, max_per_stock: 2, pick_cap: 6,
      strategies: presets.map(p => ({ ref: { kind: "preset", id: p.id }, enabled: true, pick_cap: 3, lot: 3, reserve: 0, gate: { mode: "always", items: [] } })),
    };
    const show = (hide = false) => r.html(ModeEditor, { ...props, desk, title: "复制模式", initial, tactics: [], settings: { ...settings, capital: 200000 }, hide });
    const html = show();
    const text = textOf(html);
    assert.match(text,/首板.*二板确认/);
    assert.match(text,/单只上限 20%.*最多 120,000 元 留现金 40%/);
    assert.match(text,/每只 30%.*按上限 约 40,000 元/);
    assert.match(text,/保存模式.*保存并回测模式/);
    assert.match(html,/aria-label="增加持股名额"/);
    assert.match(html,/type="range"[^>]*aria-label="总仓位上限"/);
    const masked = show(true);
    assert.match(masked,/type="password"/);
    assert.doesNotMatch(textOf(masked), /40,000|120,000|200,000/);
  });
});

test("试选一天解释市场未通过和条件缺数据，避免把缺数当成未达标", async () => {
  await withRenderer(async r => {
    const { DayPreview } = await r.load(path + "ConditionStudy.tsx");
    const data = { date: panel.last, tactic_name: "换手研究", counts: { passed: 0, picked: 0, missing: 0 }, picks: [], stages: [], timing: {
      result: false, items: [{ ok: false, condition: "涨停家数 ≤ 35 家", value: "48 家" }],
    } };
    assert.match(textOf(r.html(DayPreview, { data })), /大盘条件未通过.*涨停家数 ≤ 35 家.*48 家/);
    const unknown = { ...data, timing: { result: null, items: [{ condition: "涨停家数", ok: null, value: "—", reason: "行情缺失" }] } };
    assert.match(textOf(r.html(DayPreview, { data: unknown })), /大盘条件缺数据.*行情缺失/);
  });
});

test("已有模式可仅回测，也能确认带入战法", async () => {
  await withRenderer(async r => {
    const { ModeEditor } = await r.load(path + "ModeEditor.tsx");
    const { emptyMode } = await r.load(path + "modeModel.ts");
    const initial = { ...emptyMode(), name: "单条战法", strategies: [
      { ref: { kind: "preset", id: presets[0]!.id }, enabled: true, pick_cap: "auto", lot: "equal", gate: { mode: "always", items: [] }, reserve: 0 },
    ] };
    const render = (extra = {}) => textOf(r.html(ModeEditor, { ...props, desk, title: "模式", initial, tactics: [],
      settings: { ...settings, capital: 200000 }, onRunOnly: async () => {}, ...extra }));
    assert.match(render({ version: 1 }), /按当前设置回测/);
    assert.match(render({ version: 1, addedTactic: "首板" }), /已加入「首板」，保存后生效。.*保存并回测模式/);
  });
});

test("仓位预览按实际受限后的比例分格，保留不同战法的独立计划", async () => {
  const { allocation } = await import("../src/verticals/finance/tactics/allocation.ts");
  const form = { default_tier: "10", max_holdings: "3", max_per_stock: "3" };
  const fixed = { lotEqual: false, lot: "3" };
  const equal = { lotEqual: true, lot: "1" };
  assert.deepEqual(allocation(form, [fixed])?.parts, [3, 3, 3]);
  assert.equal(allocation(form, [fixed, equal])?.mixed, true);
  assert.equal(allocation(form, [equal])?.total, 9);
  assert.deepEqual(allocation({ ...form, default_tier: "5" }, [fixed])?.parts, [3, 2]);
  assert.equal(allocation({ ...form, max_holdings: "" }, [fixed]), null);
  assert.equal(allocation({ ...form, max_holdings: "1.5" }, [fixed]), null);
  assert.equal(allocation({ ...form, default_tier: "" }, [fixed]), null);
  assert.equal(allocation(form, []), null);
});
