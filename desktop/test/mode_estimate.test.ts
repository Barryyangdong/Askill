// 三步向导估算的 TypeScript 实现和 backtest/tactics/catalog.py 的 estimate() 对拍：夹具由 Python 生成，逐字段一致
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { estimate, roundHalf, type EstimateChoice, type Pick } from "../src/verticals/finance/modes/estimate.ts";

const golden = JSON.parse(fs.readFileSync(new URL("./fixtures/modeEstimateGolden.json", import.meta.url), "utf8")) as {
  filters: { key: string; options: unknown[] }[]; regime_of_day: number[]; tops: Record<string, number>; picks: Record<string, Pick[]>;
  cases: { name: string; archetypes: string[]; choice: EstimateChoice; expect: Record<string, unknown> }[];
};

for (const c of golden.cases) {
  test(`估算对拍：${c.name}`, () => {
    const got = estimate(c.archetypes.map((a) => golden.picks[a]!), c.archetypes.map((a) => golden.tops[a]!), golden.regime_of_day, c.choice, golden.filters);
    for (const [k, v] of Object.entries(c.expect)) assert.deepEqual((got as unknown as Record<string, unknown>)[k], v, `${c.name} · ${k}`);
  });
}

test("取整：正中间往远离 0 取，不出现 −0", () => {
  assert.equal(roundHalf(0.125, 2), 0.13);
  assert.equal(roundHalf(-0.125, 2), -0.13);
  assert.ok(Object.is(roundHalf(-0.001, 2), 0));
});

test("选项不合规矩直接报错，不出半截数字", () => {
  const base = { regimes: ["normal", "normal", "normal", "normal", "normal"], max_hold: 5, weight: 0.2, stop: null, max_days: 10 } as EstimateChoice;
  assert.throws(() => estimate([], [], golden.regime_of_day, { ...base, regimes: ["normal"] as EstimateChoice["regimes"] }, golden.filters));
  assert.throws(() => estimate([], [], golden.regime_of_day, { ...base, filters: { cap: 9 } }, golden.filters));
});

test("真实打法数据：按体检的默认选择估算，和目录里 Python 算的「每天都做」一致", () => {
  const dir = new URL("../src/verticals/finance/tactics/catalog/", import.meta.url);
  const catalog = JSON.parse(fs.readFileSync(new URL("modeCatalog.json", dir), "utf8"));
  for (const a of catalog.archetypes) {
    const file = JSON.parse(fs.readFileSync(new URL(a.picks_file, dir), "utf8"));
    assert.equal(file.snapshot_id, catalog.panel.snapshot_id, a.key);
    const r = estimate([file.picks], [a.top], catalog.regime_of_day, a.baseline.choice, catalog.filters);
    assert.deepEqual([r.total_pct, r.max_dd_pct, r.trades, r.days_traded, r.win_rate],
      [a.baseline.all.total_pct, a.baseline.all.max_dd_pct, a.baseline.all.trades, a.baseline.all.days, a.baseline.all.win_rate], a.key);
  }
});
