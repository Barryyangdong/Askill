import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import { astToForm, catalogOf, draftSummary, emptyTactic, formToAst } from "../src/verticals/finance/tactics/editorModel.ts";
import type { Indicator, TacticAst } from "../src/verticals/finance/lib/tactics.ts";

const path = "/src/verticals/finance/tactics/";
const tiered: TacticAst = {
  ...emptyTactic(), name: "分档候选",
  stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }] },
  rank: { by: "amount", dir: "desc", limit_tiers: true, top: 3, skip_prev_selected: true, dedupe: "ranked" },
};

test("切换分档保留每天只数和去重范围，切回后保留原指标、方向和参数", () => {
  const indicators = [{ id: "ret_n", label: "近 N 日涨幅", param: { default: 5 } }] as Indicator[];
  const catalog = catalogOf(indicators);
  const original = { ...tiered, rank: {
    by: "ret_n", dir: "asc" as const, param: 12, top: 3, skip_prev_selected: true, dedupe: "ranked" as const,
  } };
  const form = astToForm(original);
  assert.deepEqual(formToAst(form, catalog).rank, original.rank);
  const changed = { ...form, rank: { ...form.rank, limit_tiers: true } };
  assert.deepEqual(formToAst(changed, catalog).rank, tiered.rank);
  assert.deepEqual(formToAst(astToForm(tiered), catalog).rank, tiered.rank);
  assert.match(draftSummary(changed, catalog, true).find(([k]) => k === "如何排序")![1],
    /先排除上一交易日原始前 3 名.*涨停分档.*20% 涨停.*10% 涨停.*成交额降序.*涨幅降序.*取前 3 只/);
  assert.deepEqual(formToAst({ ...changed, rank: { ...changed.rank, limit_tiers: false } }, catalog).rank, original.rank);
});

test("快速和完整设置都展示分档次序，详情显示本版的排序及上限", async () => {
  await withRenderer(async r => {
    const { TacticEditor, TacticEditorForm } = await r.load(path + "Editor.tsx");
    const props = { title: "编辑战法", drawer: true, version: 2, initial: tiered, indicators: [], errors: [] };
    const quick = r.html(TacticEditor, props);
    const full = r.html(TacticEditorForm, { ...props, form: astToForm(tiered) });
    for (const html of [quick, full]) {
      assert.match(html, /aria-pressed="true"[^>]*>涨停分档/);
      assert.match(textOf(html), /单项指标 涨停分档 20% 涨停 成交额 ↓ 10% 涨停 成交额 ↓ 其他 涨幅 ↓/);
      assert.doesNotMatch(html, /aria-label="排序方向"|aria-label="排序依据"/);
    }
    const { RuleFlow } = await r.load(path + "RuleFlow.tsx");
    const detail = r.html(RuleFlow, {
      ast: tiered, current: { key: "mine", title: tiered.name,
        rules: [{ section: "每天取前几只", text: "按涨停分档取前 3 只" }] },
      view: { presets: [], tactics: [], indicators: [] }, meta: null,
    });
    assert.match(textOf(detail), /涨停分档 · 前 3 只/);
  });
});
