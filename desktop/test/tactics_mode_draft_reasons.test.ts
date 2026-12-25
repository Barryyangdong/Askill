// 模式草稿底部的保存按钮：灰着的每一种原因都写在按钮旁，不让人对着灰按钮猜。
import assert from "node:assert/strict";
import test from "node:test";
import templates from "../../backtest/tactics/presets.json" with { type: "json" };
import { textOf, withRenderer } from "./helpers/render.ts";

const path = "/src/verticals/finance/tactics/";
const presets = templates.presets.map(p => ({ ...p, valid: true, rules_text: [], last_run: null, run_count: 0 }));
const view = { presets, tactics: [], running: [], indicators: [], errors: [] };
const good = { kind: "preset", id: presets[0]!.id };
const panel = { first: "2025-09-01", last: "2026-09-01", ready: true };
const settings = { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 };
const item = (ref: object, over: object = {}) => ({ ref, enabled: true, pick_cap: "auto", lot: "equal", gate: { mode: "always", items: [] }, reserve: 0, ...over });

test("保存按钮灰着时写明原因：没名字、没选战法、本金不对、战法不可用、名额不对、预留超额、没有改动；都没问题时不写", async () => {
  await withRenderer(async r => {
    const { ModeEditor } = await r.load(path + "ModeEditor.tsx");
    const { emptyMode } = await r.load(path + "modeModel.ts");
    const desk = { view, overlay: false, inspect() {}, open() {}, render: (node: unknown) => node };
    const base = { ...emptyMode(), name: "练习", strategies: [item(good)] };
    const show = (initial: object, over: object = {}) => {
      const html = r.html(ModeEditor, { desk, title: "新建模式", version: 0, initial, indicators: [], tactics: [], presets, panel, settings,
        onSave: async () => [], onClose() {}, ...over } as any);
      const foot = html.slice(html.lastIndexOf('class="td-confirm"'));
      return { text: textOf(foot), disabled: foot.match(/disabled=""/g)?.length ?? 0 };
    };
    const ok = show(base);
    assert.match(ok.text, /^class="td-confirm"> 取消 保存模式 保存并回测模式/, "能保存时按钮旁不写原因");
    assert.equal(ok.disabled, 0);

    const cases: [string, object, object?][] = [
      ["请填写模式名称", { ...base, name: " " }],
      ["请先选一条可用的战法", { ...base, strategies: [] }],
      ["请先选一条可用的战法", { ...base, strategies: [item({ kind: "tactic", id: "gone", version: 1 })] }],
      ["本金范围为 1 万至 10 亿元", base, { settings: { ...settings, capital: 500 } }],
      ["请移除或停用不可用的战法", { ...base, strategies: [item(good), item({ kind: "tactic", id: "gone", version: 1 })] }],
      ["同时持有请填 1 到 50 只", { ...base, max_holdings: 0 }],
      ["各战法预留合计超过 100%，请调低", { ...base, strategies: [item(good, { reserve: 6 }), item({ kind: "preset", id: presets[1]!.id }, { reserve: 5 })] }],
      ["还没有改动，改了才能保存为新版本", base, { version: 1, title: "编辑 · 练习" }],
    ];
    for (const [reason, initial, over] of cases) {
      const shown = show(initial, over);
      assert.ok(shown.text.includes(reason), `${reason} ← ${shown.text}`);
      assert.equal(shown.disabled, 2, reason + "：两个保存按钮都不能点");
    }
    // 正在记账的模式改了规则：提醒账本会重算，但不拦保存
    assert.match(show(base, { booking: true }).text, /保存新版本将从起始日重算模拟账本/);
  });
});
