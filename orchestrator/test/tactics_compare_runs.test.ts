import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import "../src/finance/register.ts";
import { mutate, tacticsAction, type RunSummary } from "../src/finance/tactics.ts";
import { provenance } from "../src/finance/tactic_lab.ts";
import type { ServiceContext } from "../src/service.ts";

const settings = { range: { months: 3 as const }, commission_bps: 3, slippage_pct: 0.1, oos_ratio: 0.2 };
function run(id: string, patch: Partial<RunSummary> = {}): RunSummary {
  return {
    run_id: "r-" + id, owner: { kind: "preset", id, version: null }, status: "done", name: id,
    started_at: "2026-10-02", finished_at: "2026-10-02", stats: { n: 25, nav_return_pct: 5 },
    default_hold: 5, range: { start: "2026-07-01", end: "2026-09-30" }, settings,
    provenance: provenance("snapshot", "engine", { name: id }, settings), trading_days: 66,
    data_as_of: "2026-09-30", refused: null, error: null, ...patch,
  };
}

test("多战法对比只读每条战法最近完成的回测，区间、快照、参数、持有期不混算", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-compare-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ctx = { dataRoot: root, repoRoot: root } as ServiceContext;
  const compare = async (dataRoot = root) => tacticsAction({ ...ctx, dataRoot }, { action: "compare_tactics" }, new AbortController().signal) as Promise<{
    groups: RunSummary[][]; unmatched: { run: RunSummary; reason: string }[];
  }>;
  await mutate(ctx, s => {
    s.runs = {
      "preset-a": [run("a", { run_id: "old" }), run("a"), run("a", { run_id: "new", status: "failed", stats: null })],
      "preset-b": [run("b")],
      "preset-c": [run("c", { default_hold: 10 })],
      "preset-d": [run("d", { range: { start: "2026-07-02", end: "2026-09-30" } })],
      "preset-e": [run("e", { provenance: provenance("other", "engine", {}, settings) })],
      "preset-f": [run("f", { provenance: provenance("snapshot", "engine", {}, { ...settings, commission_bps: 6 }) })],
      "preset-g": [run("g", { provenance: undefined })],
      "preset-h": [run("h", { status: "running", stats: null })],
    };
  });
  const result = await compare();
  assert.deepEqual(result.groups.map(rows => rows.map(r => r.run_id)), [["r-a", "r-b"], ["r-c"], ["r-d"], ["r-e"], ["r-f"]]);
  assert.deepEqual(result.unmatched.map(({ run }) => run.name), ["g"]);
  assert.deepEqual(await compare(path.join(root, "other")), { groups: [], unmatched: [] });
});
