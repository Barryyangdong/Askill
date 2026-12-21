import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

test("多战法回测对比只展示基准组的差值，区间、样本量、缺数据及重测提示可见", async () => {
  await withRenderer(async r => {
    const { ComparisonView } = await r.load("/src/verticals/finance/tactics/TacticComparison.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const render = (groups: unknown[], unmatched: unknown[] = []) => textOf(r.html(() =>
      createElement(MemoryRouter, null, createElement(ComparisonView, { data: { groups, unmatched } })), {}));
    const a = {
      name: "战法甲", owner: { kind: "tactic", version: 2 }, run_id: "a", range: { start: "2026-06-01", end: "2026-08-31" },
      settings: { range: { months: 3 }, commission_bps: 3, slippage_pct: 0.1, oos_ratio: 0.2 },
      default_hold: 5, stats: { n: 26, nav_closed: 24, nav_return_pct: 5, nav_drawdown_pct: 2, nav_win_rate: 50, nav_avg_return_pct: 1 },
    };
    const b = { ...a, name: "战法乙", run_id: "b", stats: { ...a.stats, nav_closed: 3, nav_return_pct: 3.5 } };
    const c = { ...a, name: "战法丙", run_id: "c", stats: { ...a.stats, nav_return_pct: 42 } };
    const d = { ...a, name: "战法丁", run_id: "d", stats: { n: 1, nav_reason: "没有净值数据" } };
    assert.match(render([]), /两条不同战法/);
    const text = render([[a, b, d], [c]], [{ run: { ...a, run_id: "old" }, reason: "无法核对区间" }]);
    for (const s of ["战法甲 · v2", "2026-06-01 至 2026-08-31", "↓1.50", "-2.00%", "样本少", "没有净值数据", "不能直接对比", "无法核对区间", "不构成投资建议"]) {
      assert.ok(text.includes(s), s + " 缺失 " + text);
    }
    assert.doesNotMatch(text, /42\.00%/);
  });
});
