// 三步向导生成的战法和模式定义交给真的 Python 校验（不用替身）：五档情绪指数、轻仓、「再挑一挑」三组筛选、止损和最多持有天数。
// 没有 .venv 时跳过。只校验和存，不读行情面板（面板为空，记账和回测会如实停在「没有面板数据」）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import "../src/finance/mode_views.ts";
import { readStore as readTactics, resetTacticsPyCache, tacticsIdle, tacticsPanelIdle, tacticsSideIdle } from "../src/finance/tactics.ts";
import { readModes, tacticModesIdle } from "../src/finance/tactic_modes.ts";
import { loadCatalog } from "../src/finance/mode_catalog.ts";
import type { ServiceContext } from "../src/service.ts";
import { runViewAction } from "../src/views.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const PYTHON = process.env.VRA_TEST_PYTHON || path.join(REPO, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const skip = fs.existsSync(PYTHON) ? false : "没有 .venv，跳过真 Python 校验";
const signal = new AbortController().signal;

test("向导的全部选项过真的 Python 校验：五档、轻仓、三组筛选、止损、最多持有天数", { skip, timeout: 180_000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-mode-py-"));
  const user = path.join(root, ".local");
  fs.mkdirSync(user, { recursive: true });
  const ctx: ServiceContext = { repoRoot: REPO, python: PYTHON, node: process.execPath, dataRoot: user };
  resetTacticsPyCache();
  try {
    const catalog = loadCatalog();
    const keys = catalog.archetypes.map((a) => a.key);
    const filters = catalog.filters ?? [];
    assert.deepEqual(filters.map((f) => f.key), ["cap", "pos", "turnover"]);
    // 每组筛选都试最后一项（两个条件的区间项也覆盖到：盘子 50–200 亿、换手 5%–15%）
    const cases = [
      { name: "全选项", archetypes: keys.slice(0, 3), regimes: ["normal", "light", "off", "normal", "light"], max_holdings: 5, per_stock: 2, stop_loss: 6, max_hold: 4,
        filters: { cap: 2, pos: 2, turnover: 2 } },
      { name: "区间筛选", archetypes: [keys[3]!], regimes: ["light", "light", "light", "light", "light"], max_holdings: 1, per_stock: 10, stop_loss: null, max_hold: 1,
        filters: Object.fromEntries(filters.map((f) => [f.key, f.options.length - 1])) },
      { name: "全部休息", archetypes: keys.slice(4), regimes: ["off", "off", "off", "off", "off"], max_holdings: 3, per_stock: 3, stop_loss: 10, max_hold: 20 },
    ];
    for (const c of cases) {
      const saved = await runViewAction(ctx, "my_modes", { action: "wizard_save", ...c }, signal) as { ok: boolean; id?: string; errors?: unknown };
      assert.equal(saved.ok, true, `${c.name}：${JSON.stringify(saved.errors)}`);
      const mode = (await readModes(ctx)).modes.find((m) => m.id === saved.id)!;
      const spec = mode.versions.at(-1)!.spec as unknown as { tiers: { conditions: { ind: string }[] }[]; strategies: unknown[] };
      assert.equal(spec.tiers.length, 5);
      assert.ok(spec.tiers.every((t) => t.conditions[0]!.ind === "emotion_index"));
      assert.equal(spec.strategies.length, c.archetypes.length);
    }
    // 存进战法库的副本带上了筛选条件，止损、持有天数照向导改过
    const tactics = (await readTactics(ctx)).tactics;
    const first = tactics.find((t) => t.versions.at(-1)!.name.startsWith("全选项·"))!.versions.at(-1)!;
    const items = (first.tactic as { stock: { items: { ind: string }[] } }).stock.items.map((x) => x.ind);
    assert.ok(["float_cap", "ret_n", "turnover"].every((ind) => items.includes(ind)), items.join(","));
    assert.deepEqual((first.tactic as { hold_days: number[] }).hold_days, [4]);
  } finally {
    await tacticsIdle(); await tacticsPanelIdle(); await tacticModesIdle(); await tacticsSideIdle();
    resetTacticsPyCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
