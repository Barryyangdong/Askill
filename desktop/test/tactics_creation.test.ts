import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import { emptyTactic } from "../src/verticals/finance/tactics/editorModel.ts";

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
const props = { version: 0, panel, settings, indicators, presets, onSave: async () => [], onClose() {} };

test("快速建战法能直接试选一天，解释具体卖出条件，保存与回测可一次完成", async () => {
  await withRenderer(async r => {
    const { TacticEditor } = await r.load(path + "Editor.tsx");
    const html = r.html(TacticEditor, { ...props, title: "新建战法", initial: tactic });
    const text = textOf(html);
    assert.match(text, /什么行情才选.*选哪些股票.*优先选谁.*何时模拟买卖/);
    assert.match(text, /上个交易日的收盘未涨停/);
    assert.match(text, /持有天数至少1日，且收盘未涨停.*下一交易日开盘/);
    assert.match(text, /试选这一天/);
    assert.match(text, /近 12 个月.*保存并回测.*保存战法/);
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
    const show = (hide = false) => r.html(ModeEditor, { ...props, title: "复制模式", initial, tactics: [], settings: { ...settings, capital: 200000 }, hide });
    const html = show();
    const text = textOf(html);
    assert.match(text,/首板.*二板确认/);
    assert.match(text,/每只计划 30%.*单只上限 20%/);
    assert.match(text,/模拟初始资金.*40,000 元/);
    assert.match(text,/保存并回测.*保存模式/);
    const masked = show(true);
    assert.match(masked,/type="password"/);
    assert.doesNotMatch(textOf(masked), /40,000|200,000/);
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
