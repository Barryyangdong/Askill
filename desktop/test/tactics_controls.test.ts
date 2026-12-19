import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import { catalogOf, conditionToForm, emptyTactic } from "../src/verticals/finance/tactics/editorModel.ts";
import type { Indicator, TacticAst } from "../src/verticals/finance/lib/tactics.ts";

const path = "/src/verticals/finance/tactics/";
const tactic: TacticAst = {
  ...emptyTactic(), name: "非一字首板",
  stock: { mode: "all", items: [
    { ind: "zt", op: "is", value: true }, { ind: "zt", op: "is", value: false, offset: -1 },
    { ind: "yz", op: "is", value: false }, { ind: "turnover", op: ">=", value: 5 },
  ] },
  rank: { by: "amount", dir: "desc", top: 3, skip_prev_selected: true },
  exits: [{ type: "stop_loss", pct: 5.5 }, { type: "trailing", pct: 8 }],
};

test("快速编辑保留实际方向、选股只数、止损与持有档，按收盘确认的交易逻辑核对", async () => {
  await withRenderer(async r => {
    const { TacticEditor } = await r.load(path + "Editor.tsx");
    const html = r.html(TacticEditor, {
      title: "编辑战法", drawer: true, initial: tactic, version: 2, indicators: [], onClose() {}, onSave: async () => [],
    });
    assert.match(html, /aria-label="每天最多选几只滑动调整"[^>]*value="3"/);
    assert.match(html, /aria-pressed="true"[^>]*>从大到小/);
    assert.match(html, /aria-pressed="true"[^>]*>5 日/);
    assert.match(html, /aria-label="止损滑动调整"[^>]*value="5.5"/);
    assert.match(html, /aria-label="从最高价回落滑动调整"[^>]*value="8"/);
    assert.doesNotMatch(html, /aria-label="止盈滑动调整"/);
    assert.match(textOf(html), /提前卖出 止损 止盈 移动止损.*核对模拟规则 收盘选股 前 3 只 下个交易日 开盘买入 最长期限 5 日收盘/);
  });
});

test("选股条件支持点选交易日，阈值超出滑杆常用刻度时保留原值", async () => {
  await withRenderer(async r => {
    const { ConditionRow } = await r.load(path + "Editor.tsx");
    const indicators = [{ id: "turnover", type: "number", label: "换手率", layer: "stock", offsets: true,
      ops: [">="], unit: "%", available: true }] as Indicator[];
    const render = (value: number) => r.html(ConditionRow, {
      c: conditionToForm({ ind: "turnover", op: ">=", offset: -1, value }), layer: "stock", quick: true, screening: true,
      indicators, catalog: catalogOf(indicators), errors: [], onChange() {}, onRemove() {},
    });
    assert.match(render(5), /aria-label="换手率快捷调整"[^>]*value="5"/);
    assert.match(render(5), /aria-pressed="true"[^>]*>上个交易日/);
    const high = render(65);
    assert.match(high, /aria-label="换手率 的值"[^>]*value="65"/);
    assert.doesNotMatch(high, /aria-label="换手率快捷调整"/);
  });
});

test("战法流程根据选股条件显示首板，并省去重复的日期缩写", async () => {
  await withRenderer(async r => {
    const { RuleFlow } = await r.load(path + "RuleFlow.tsx");
    const html = r.html(RuleFlow, {
      ast: tactic, current: { key: "mine", title: "测试", rules: [{ section: "择股", text: "上个交易日（T−1）收盘未涨停" }] },
      view: { presets: [], tactics: [], indicators: [] }, meta: null,
    });
    assert.match(textOf(html), /首板 · 非一字 \+1 项.*上个交易日的收盘未涨停.*收盘选股 → 下个交易日试买/);
    assert.doesNotMatch(textOf(html), /T−1/);
  });
});
