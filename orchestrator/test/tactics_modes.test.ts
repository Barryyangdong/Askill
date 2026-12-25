import test, { mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { tacticsAction, tacticsView, tacticsDeps, tacticsIdle, tacticsPanelIdle, tacticsSideIdle, tacticsNightJob, tacticsLimits, userCoord, type PyReply, type TacticsView } from "../src/finance/tactics.ts";
import {
  BOOK_SCHEMA, BOOK_STEP_DAYS, MAX_RUNS_PER_MODE, bookBusyRetry, advanceBook, checkModeSettings, currentSpec, panelTradingDays, stepFacts, resolveMode, sweepModeTrash, tacticBooksTonight, tacticModeBooksJob, tacticModesIdle, weekdaysBetween,
  type BookSummary, type ModeRunRecord, type ModeRunSummary, type ModeView,
} from "../src/finance/tactic_modes.ts";
import { ServiceError, ledgerKinds, listTools, runTool, type ServiceContext } from "../src/service.ts";
import { currentPlugin } from "../src/plugin.ts";
import { FINANCE_SCHEDULE } from "../src/finance/schedule.ts";
import { coordination } from "../src/coordination.ts";
import { HEAVY_SLOT_HOLD } from "../src/finance/heavy_slot.ts";
import { coordFiles, useMemoryCoordination } from "./helpers/memory_coordination.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const EXAMPLES = (JSON.parse(fs.readFileSync(path.join(REPO, "backtest/tactics/mode_presets.json"), "utf8")) as {
  presets: { id: string; version: number; spec: { name: string } }[];
}).presets;
const signal = new AbortController().signal;
const SETTINGS = { range: { months: 6 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 };
const AST = { name: "首板试验", scope: "stock", stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }] } };
/** 2026-11-25 当成休市日：Python 会落回前一个交易日 */
const HOLIDAYS = new Set(["2026-11-25"]);

type Handler = (req: Record<string, unknown>) => PyReply | Promise<PyReply>;
const STATS = { n: 373, win_rate: 43.7, profit_loss_ratio: 0.85, avg_return: -1.08, max_gain: 38.52, max_loss: -27.2, low_sample: false, holding: 5 };
const report = (n = 373) => ({
  header: { ran_at: "2026-12-03T21:33:23+08:00", data_as_of: "2026-12-03", range: { requested_start: "2026-06-03", requested_end: "2026-12-03", start: "2026-06-03", end: "2026-12-03" }, trading_days: 125 },
  stats: { ...STATS, n }, rules_text: ["【战法 1】首板"],
  capital: { initial: 200000, final: 115209.58, total_return_pct: -42.4, max_drawdown: { pct: 49.37, peak_date: "2026-06-22", trough_date: "2026-11-27", recovered_date: null },
    dividends: 184, tracked: { through: "2026-12-08", days: 3, final: 115900.1, pnl: -84099.9, total_return_pct: -42.05, still_holding: 0, curve: [{ date: "2026-12-04", equity: 115500 }] } },
  curve: [{ date: "2026-06-03", equity: 200000 }], samples: [{ code: "600000" }, { code: "600001" }],
  strategies: [{ index: 0, id: "t", version: 1, label: "首板试验（v1）" }, { index: 1, id: "preset:second_board", version: null, label: "二板确认" }],
  statement: "历史统计不代表未来收益，不构成投资建议",
});
const prevDay = (day: string): string => {
  const d = new Date(`${day}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() - 1); while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || HOLIDAYS.has(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
};
const tradingDay = (day: string): string => {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return dow === 0 || dow === 6 || HOLIDAYS.has(day) ? prevDay(day) : day;
};

/** Python 的替身。模式的校验照样补默认值；账本按「模式名 + 资金」当指纹，带来的 state 对不上就拒绝 */
function fakePython(over: Record<string, Handler> = {}, panelLast = "2026-12-03"): Record<string, unknown>[] {
  const calls: Record<string, unknown>[] = [];
  const sessions = weekdaysBetween(null, "2025-10-03", panelLast);
  const base: Record<string, Handler> = {
    indicators: () => ({ ok: true, result: { indicators: [{ id: "zt" }], not_in_phase1: [], note: "" } }),
    presets: () => ({ ok: true, result: { note: "示例", presets: [{ id: "second_board", note: "示例", description: "二板", tactic: { ...AST, name: "二板确认" }, valid: true, rules_text: ["【选股范围】独立个股"] }] } }),
    panel_status: () => ({ ok: true, result: { empty: false, first: "2025-10-03", last: panelLast, days: sessions.length, ready: true, updating: null, sessions, coverage: { cap: sessions, minute: sessions } } }),
    validate: (req) => ({ ok: true, result: { valid: true, errors: [], rules: [], rules_text: ["【选股范围】独立个股"], tactic: { ...(req.tactic as object), default_hold: 10 } } }),
    run: () => ({ ok: true, result: { header: {}, default_hold: 5, stats: { n: 1 }, rules_text: [] } }),
    mode_validate: (req) => {
      const mode = req.mode as { strategies: Record<string, unknown>[] };
      return {
        ok: true, result: {
          valid: true, errors: [], rules: [{ section: "名额", text: "最多同时持有 5 只" }], rules_text: ["【名额】最多同时持有 5 只"], statement: "历史统计不代表未来收益，不构成投资建议",
          mode: { max_holdings: 5, default_tier: 10, ...mode, strategies: mode.strategies.map((s) => ({ enabled: true, pick_cap: "auto", lot: "equal", gate: { mode: "always", items: [] }, reserve: 0, ...s, ...(s.preset ? { id: `preset:${s.preset as string}`, version: null, tactic: { name: "二板确认" } } : {}) })) },
        },
      };
    },
    mode_run: () => ({ ok: true, result: report() }),
    mode_book: (req) => {
      const fp = `${(req.mode as { name: string }).name}|${req.capital}|${req.start}`;
      const state = req.state as { fp: string; as_of: string; steps: number } | null;
      if (state && state.fp !== fp) return { ok: false, refused: { reason: "账本状态和现在的模式或设置对不上", remedy: "不带 state 重算" } };
      const asOf = tradingDay(req.as_of as string);
      const steps = (state?.steps ?? 0) + 1;
      return {
        ok: true, result: {
          statement: "历史统计不代表未来收益，不构成投资建议", state: { fp, as_of: asOf, steps },
          // 这一步推进的每一天一条流水（替身里一步只推进一天；休市那一步落回前一个交易日，重复给同一天）
          steps: [{ date: asOf, equity: 200000 + steps * 100, cash: 120000, position_pct: 40, holdings: 1, day_pnl: 100, cap: 6, no_new: false, buys: 1, sells: 0, dividends: 51,
            buys_list: [{ code: "600000", at: "盘中 09:32", buy_time: 932 }], sells_list: [], skipped_list: [{ code: "600001", status: "no_trigger", reason: "盘中买点没有触发" }, { code: "600002", status: "no_minute", reason: "缺分钟数据" }],
            dividends_list: [{ code: "603629", cash: 51 }], risk_triggered: [], next_cap: 6, next_no_new: false }],
          sim: { as_of: asOf, start: req.start, days: steps, equity: 200000 + steps * 100, day_pnl: 100, total_pnl: steps * 100, total_pnl_pct: steps * 0.05, position_pct: 40, holdings: [{ code: "600000" }], plan: { open: true, candidates: [{ code: "688000" }], open_gate: { risk: "mid", score: 61.6, blocked: false, enforced: false } },
            calendar: { days: ["2026-11-23", asOf], first: "2026-11-23", last: asOf, source: "面板里真实有行情的交易日" }, dividends_today: [], dividends_total: 51 },
        },
      };
    },
  };
  tacticsDeps.python = async (_ctx, req) => { calls.push(req); return (over[String(req.action)] ?? base[String(req.action)]!)(req); };
  return calls;
}

async function withRoot(fn: (ctx: ServiceContext, root: string) => Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-modes-"));
  const original = tacticsDeps.python;
  const originalBackfill = tacticsDeps.backfill;
  tacticsDeps.backfill = async () => ({ ok: true, result: {} });   // 默认不真去联网回补
  try { await fn({ dataRoot: root, repoRoot: REPO, python: "python3", node: process.execPath }, root); }
  finally {
    await tacticsIdle(); await tacticsPanelIdle(); await tacticModesIdle(); await tacticsSideIdle();
    tacticsDeps.python = original;
    tacticsDeps.backfill = originalBackfill;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

type View = Omit<TacticsView, "modes"> & { modes: ModeView[] };
const act = (ctx: ServiceContext, body: Record<string, unknown>) => tacticsAction(ctx, body, signal);
const view = async (ctx: ServiceContext) => (await tacticsView(ctx)) as unknown as View;
const code = (c: string) => (e: unknown) => e instanceof ServiceError && e.code === c;
const newTactic = async (ctx: ServiceContext, name = "首板试验") => (await act(ctx, { action: "save", base_version: 0, tactic: { ...AST, name } })) as { id: string; version: number };
const spec = (tacticId: string, over: Record<string, unknown> = {}) => ({
  name: "首板 + 二板", max_holdings: 5,
  strategies: [{ ref: { kind: "tactic", id: tacticId, version: 1 }, lot: 2 }, { ref: { kind: "preset", id: "second_board" }, reserve: 2 }],
  ...over,
});
const newMode = async (ctx: ServiceContext, tacticId: string, over: Record<string, unknown> = {}) =>
  (await act(ctx, { action: "mode_save", base_version: 0, mode: spec(tacticId, over) })) as { ok: true; id: string; version: number; view: View };
const runOnce = async (ctx: ServiceContext, id: string) => {
  const started = (await act(ctx, { action: "mode_run", id, settings: SETTINGS })) as { run_id: string; status: string };
  await tacticsIdle();
  return (await act(ctx, { action: "mode_run_get", run_id: started.run_id })) as ModeRunRecord;
};
const bookOf = async (ctx: ServiceContext, id: string) => (await view(ctx)).modes.find((m) => m.id === id)!.book!;

test("保存模式：引用我的战法时换成那个版本的完整规则再交给 Python；存下来的是引用", async () => withRoot(async (ctx, root) => {
  const calls = fakePython();
  const t = await newTactic(ctx);
  const saved = await newMode(ctx, t.id);
  assert.deepEqual([saved.ok, saved.version], [true, 1]);
  const sent = calls.find((c) => c.action === "mode_validate")!.mode as { strategies: Record<string, unknown>[]; name: string };
  assert.deepEqual([sent.strategies[0]!.id, sent.strategies[0]!.version, sent.strategies[0]!.lot], [t.id, 1, 2]);
  assert.deepEqual(sent.strategies[0]!.tactic, { ...AST, default_hold: 10 }, "交过去的是战法库里存的那一版完整规则");
  assert.equal("ref" in sent.strategies[0]!, false);
  assert.deepEqual(sent.strategies[1], { preset: "second_board", reserve: 2 }, "预设只带 id，Python 自己取");

  const mode = saved.view.modes[0]!;
  assert.deepEqual([mode.name, mode.version, mode.run_count, mode.last_run, mode.book, mode.running], ["首板 + 二板", 1, 0, null, null, false]);
  const stored = mode.versions[0]!.spec;
  assert.deepEqual(stored.strategies.map((s) => s.ref), [{ kind: "tactic", id: t.id, version: 1 }, { kind: "preset", id: "second_board" }]);
  assert.equal("tactic" in stored.strategies[0]!, false, "模式里不再存一份完整规则");
  assert.deepEqual([stored.strategies[0]!.lot, stored.strategies[0]!.pick_cap, stored.strategies[1]!.reserve, stored.default_tier], [2, "auto", 2, 10], "存的是 Python 补完默认值后的模式");
  assert.deepEqual(mode.versions[0]!.rules_text, ["【名额】最多同时持有 5 只"]);
  assert.deepEqual(mode.refs.map((r) => [r.kind, r.name, r.version, r.state]), [["tactic", "首板试验", 1, "ok"], ["preset", "二板确认", null, "ok"]]);
  assert.deepEqual(mode.problems, []);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(root, "tactics", "modes.json")).mode & 0o777, 0o600);
}));

test("引用的战法规则要改了才能用：模式写明是哪条、改哪里、下一步做什么；战法库里改好了就提示换成新版本", async () => withRoot(async (ctx, root) => {
  const problem = "「游资名」里有不能再选的：「T王」归到席位类型「拉萨天团」。删掉它，或换成能选的；要看拉萨天团，改用条件「龙虎榜席位类型」";
  fakePython({ render: (req) => ({ ok: true, result: { items: (req.tactics as unknown[]).map((t) => JSON.stringify(t).includes("T王") ? { valid: false, problems: [problem], rules: [], rules_text: [] } : { valid: true, rules: [], rules_text: ["【选股范围】独立个股"] }) } }) });
  const t = (await act(ctx, { action: "save", base_version: 0, tactic: { ...AST, name: "跟着席位走", stock: { mode: "all", items: [{ ind: "lhb_hot_money", op: "is", value: "T王" }] } } })) as { id: string };
  await newMode(ctx, t.id);
  assert.equal((await view(ctx)).modes[0]!.refs[0]!.state, "ok");
  const file = path.join(root, "tactics", "tactics.json");
  const store = JSON.parse(fs.readFileSync(file, "utf8")) as { tactics: { versions: Record<string, unknown>[] }[] };
  store.tactics[0]!.versions[0]!.rules_rev = 3;
  fs.writeFileSync(file, JSON.stringify(store));

  let mode = (await view(ctx)).modes[0]!;
  assert.deepEqual([mode.refs[0]!.state, mode.refs[0]!.problem, mode.refs[0]!.fixed], ["invalid", problem, false]);
  assert.deepEqual(mode.problems, [`「跟着席位走」v1 的规则要改，改好之前这个模式不能回测和记账。先到战法库改好它，再编辑模式换成新版本，或把它移除`]);
  // 停用这条战法也没用（模式校验看所有战法的规则），不能只写「停用了，不参与」
  await act(ctx, { action: "toggle", id: t.id, enabled: false });
  assert.equal((await view(ctx)).modes[0]!.refs[0]!.state, "invalid");

  await act(ctx, { action: "save", id: t.id, base_version: 1, tactic: { ...AST, name: "跟着席位走" } });
  mode = (await view(ctx)).modes[0]!;
  assert.deepEqual([mode.refs[0]!.state, mode.refs[0]!.fixed, mode.refs[0]!.latest_version], ["invalid", true, 2]);
  assert.match(mode.problems[0]!, /已有改好的 v2，编辑模式换成它$/);
}));

test("校验错误逐条透传、校验进程没跑成、引用不存在：都不落盘", async () => withRoot(async (ctx, root) => {
  const errors = [
    { path: "strategies[1].tactic.stock.items[0].value", message: "「连板数」要填数字" },
    { path: "risk[0].value", message: "不开新仓的天数在 1 到 20 之间" },
  ];
  const calls = fakePython({ mode_validate: () => ({ ok: true, result: { valid: false, errors, rules: [], rules_text: [] } }) });
  const t = await newTactic(ctx);
  assert.deepEqual(await act(ctx, { action: "mode_save", base_version: 0, mode: spec(t.id) }), { ok: false, errors });

  fakePython({ mode_validate: () => ({ ok: false, error: "进程退出码 1：ModuleNotFoundError" }) });
  await assert.rejects(act(ctx, { action: "mode_save", base_version: 0, mode: spec(t.id) }), (e: unknown) => code("tactics_unavailable")(e) && /没有保存.*ModuleNotFoundError/.test((e as Error).message));

  // 引用了不存在的战法、不存在的版本、没选战法：不问 Python，直接指到那一条
  calls.length = 0;
  const calls2 = fakePython();
  const gone = "00000000-0000-4000-8000-000000000000";
  const bad = (await act(ctx, { action: "mode_save", base_version: 0, mode: { name: "坏的", strategies: [{ ref: { kind: "tactic", id: gone, version: 1 } }, { ref: { kind: "tactic", id: t.id, version: 9 } }, { lot: 2 }] } })) as { ok: false; errors: { path: string; message: string }[] };
  assert.deepEqual(bad.errors.map((e) => e.path), ["strategies[0]", "strategies[1]", "strategies[2]"]);
  assert.match(bad.errors[0]!.message, /已经删掉了/);
  assert.match(bad.errors[1]!.message, /没有 v9 这个版本/);
  assert.match(bad.errors[2]!.message, /还没选战法/);
  assert.equal(calls2.some((c) => c.action === "mode_validate"), false);
  assert.equal(fs.existsSync(path.join(root, "tactics", "modes.json")), false);
  assert.equal((await view(ctx)).modes.length, 0);
  await assert.rejects(act(ctx, { action: "mode_save", base_version: 0, mode: "不是对象" }), /请提供模式/);
}));

test("保存即新版本：版本只追加，过期的 base_version 被拒", async () => withRoot(async (ctx) => {
  fakePython();
  const t = await newTactic(ctx);
  const first = await newMode(ctx, t.id);
  const second = (await act(ctx, { action: "mode_save", id: first.id, base_version: 1, mode: spec(t.id, { name: "首板 + 二板 改" }) })) as typeof first;
  assert.equal(second.version, 2);
  assert.deepEqual(second.view.modes[0]!.versions.map((v) => [v.version, v.name]), [[1, "首板 + 二板"], [2, "首板 + 二板 改"]]);
  // 另一个页面还拿着第 1 版在改：不能盖掉第 2 版
  await assert.rejects(act(ctx, { action: "mode_save", id: first.id, base_version: 1, mode: spec(t.id) }), code("tactic_conflict"));
  await assert.rejects(act(ctx, { action: "mode_save", id: "00000000-0000-4000-8000-000000000000", base_version: 0, mode: spec(t.id) }), /不在了/);
  assert.equal((await view(ctx)).modes[0]!.versions.length, 2);
  await assert.rejects(act(ctx, { action: "mode_nope" }), /不支持的模式操作/);
}));

test("引用的战法改了版本、在战法库里停用、被删：视图写明；停用的不参与，删了的跑不了", async () => withRoot(async (ctx) => {
  const calls = fakePython();
  const t = await newTactic(ctx);
  const m = await newMode(ctx, t.id);

  await act(ctx, { action: "save", id: t.id, base_version: 1, tactic: { ...AST, name: "首板试验" } });
  let mode = (await view(ctx)).modes[0]!;
  assert.deepEqual([mode.refs[0]!.state, mode.refs[0]!.version, mode.refs[0]!.latest_version], ["stale", 1, 2]);
  assert.match(mode.problems[0]!, /「首板试验」已经改到 v2，模式用的还是 v1/);
  // 模式钉在 v1：回测交过去的还是 v1 的规则
  await runOnce(ctx, m.id);
  assert.equal((calls.find((c) => c.action === "mode_run")!.mode as { strategies: { version: number }[] }).strategies[0]!.version, 1);

  await act(ctx, { action: "toggle", id: t.id, enabled: false });
  mode = (await view(ctx)).modes[0]!;
  assert.equal(mode.refs[0]!.state, "disabled");
  assert.match(mode.problems[0]!, /在战法库里停用了：回测和记账里这一条不参与/);
  calls.length = 0;
  const off = await runOnce(ctx, m.id);
  const sent = calls.find((c) => c.action === "mode_run")!.mode as { strategies: { enabled?: boolean }[] };
  assert.deepEqual([sent.strategies[0]!.enabled, sent.strategies[1]!.enabled], [false, true], "停用的战法按停用交给 Python");
  assert.deepEqual(off.notes, ["「首板试验」在战法库里停用了，这次不参与"]);

  await act(ctx, { action: "delete", id: t.id });
  mode = (await view(ctx)).modes[0]!;
  assert.deepEqual([mode.refs[0]!.state, mode.refs[0]!.name, mode.refs[0]!.in_trash], ["deleted", "首板试验", true]);
  assert.match(mode.problems[0]!, /「首板试验」在回收区：回测和记账都跑不了，到战法库的回收区把它恢复/);
  calls.length = 0;
  await assert.rejects(act(ctx, { action: "mode_run", id: m.id, settings: SETTINGS }), (e: unknown) => code("mode_broken")(e) && /在回收区/.test((e as Error).message));
  assert.equal(calls.some((c) => c.action === "mode_run"), false);
  assert.equal((await view(ctx)).modes[0]!.run_count, 2, "跑不了的不留记录");
  // 恢复战法，模式又能跑；彻底删掉之后才是「已经删掉了」
  await act(ctx, { action: "restore", id: t.id });
  assert.equal((await view(ctx)).modes[0]!.refs[0]!.state, "disabled");
  await act(ctx, { action: "delete", id: t.id });
  await act(ctx, { action: "purge", id: t.id });
  mode = (await view(ctx)).modes[0]!;
  assert.deepEqual([mode.refs[0]!.state, mode.refs[0]!.name, mode.refs[0]!.in_trash], ["deleted", "已删除的战法", undefined]);
  assert.match(mode.problems[0]!, /第 1 条引用的战法已经删掉了：回测和记账都跑不了/);
  await assert.rejects(act(ctx, { action: "mode_run", id: m.id, settings: SETTINGS }), (e: unknown) => code("mode_broken")(e) && /已经删掉了/.test((e as Error).message));

  const store = { schema: 1 as const, tactics: [], runs: {}, trash: [] };
  assert.deepEqual(resolveMode({ name: "x", strategies: "不是数组" }, store, true).errors, [], "形状不对的交给 Python 去报");
}));

test("模式回测：先返回在跑，跑完落盘摘要和完整报告；概览可以不带样本明细", async () => withRoot(async (ctx, root) => {
  let finish!: (r: PyReply) => void;
  const calls = fakePython({ mode_run: () => new Promise<PyReply>((resolve) => { finish = resolve; }) });
  const t = await newTactic(ctx);
  const m = await newMode(ctx, t.id);
  const started = (await act(ctx, { action: "mode_run", id: m.id, settings: SETTINGS })) as { run_id: string; status: string };
  assert.equal(started.status, "running");
  assert.match(started.run_id, /^\d{8}-\d{6}-[0-9a-f]{6}$/);
  let mode = (await view(ctx)).modes[0]!;
  assert.deepEqual([mode.running, mode.last_run!.status], [true, "running"]);
  await assert.rejects(act(ctx, { action: "mode_run", id: m.id, settings: SETTINGS }), (e: unknown) => code("tactic_busy")(e) && /正在回测/.test((e as Error).message));
  await assert.rejects(act(ctx, { action: "mode_delete", id: m.id }), code("tactic_busy"));

  finish({ ok: true, result: report(17) });
  await tacticsIdle();
  const request = calls.find((c) => c.action === "mode_run")!;
  assert.deepEqual([request.range, request.capital, request.commission_bps, request.slippage_pct, request.oos_ratio], [{ months: 6 }, 200000, 2.5, 0.1, 0.3]);

  const record = (await act(ctx, { action: "mode_run_get", run_id: started.run_id })) as ModeRunRecord;
  assert.deepEqual([record.status, record.mode_id, record.mode_version, record.name, (record.stats as { n: number }).n], ["done", m.id, 1, "首板 + 二板", 17]);
  assert.deepEqual(record.capital, { initial: 200000, final: 115209.58, total_return_pct: -42.4, max_drawdown_pct: 49.37, dividends: 184, tracked_through: "2026-12-08", tracked_pnl: -84099.9, tracked_days: 3 });
  assert.deepEqual([record.range, record.trading_days, record.data_as_of], [{ start: "2026-06-03", end: "2026-12-03" }, 125, "2026-12-03"]);
  assert.equal((record.report as { samples: unknown[] }).samples.length, 2);
  assert.deepEqual([record.previous, record.samples_omitted], [null, false]);
  assert.deepEqual(record.links, [{ index: 0, kind: "tactic", id: "t", run_id: null }, { index: 1, kind: "preset", id: "second_board", run_id: null }]);
  const brief = (await act(ctx, { action: "mode_run_get", run_id: started.run_id, samples: false })) as ModeRunRecord;
  assert.deepEqual([(brief.report as { samples: unknown[] }).samples, brief.samples_omitted, (brief.report as { curve: unknown[] }).curve.length], [[], true, 1]);

  mode = (await view(ctx)).modes[0]!;
  assert.deepEqual([mode.running, mode.run_count, mode.last_run!.status], [false, 1, "done"]);
  assert.equal("report" in mode.last_run!, false, "视图里只带摘要");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "tactics", "mode-runs", m.id, `${started.run_id}.json`), "utf8")).status, "done");
  await assert.rejects(act(ctx, { action: "mode_run_get", run_id: "20260101-000000-abcdef" }), code("not_found"));
}));

test("模式回测被拒绝、出错、输出不对：各记各的状态，都不写成完成", async () => withRoot(async (ctx) => {
  let reply: () => PyReply | Promise<PyReply> = () => ({ ok: false, refused: { reason: "本机还没有战法面板数据", remedy: "先在战法页把面板补上" } });
  fakePython({ mode_run: () => reply() });
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  const refused = await runOnce(ctx, m.id);
  assert.deepEqual([refused.status, refused.refused, refused.report, refused.stats], ["refused", { reason: "本机还没有战法面板数据", remedy: "先在战法页把面板补上" }, null, null]);
  reply = () => ({ ok: false, error: "模式回测内部执行失败（KeyError）" });
  assert.deepEqual(await runOnce(ctx, m.id).then((r) => [r.status, r.error]), ["failed", "模式回测内部执行失败（KeyError）"]);
  reply = () => { throw new Error("spawn python3 ENOENT"); };
  assert.match((await runOnce(ctx, m.id)).error!, /ENOENT/);
  reply = () => ({ ok: true, result: { header: {}, stats: { n: 3 } } });
  assert.deepEqual(await runOnce(ctx, m.id).then((r) => [r.status, r.error]), ["failed", "回测输出里没有统计结果"]);
  const listed = ((await act(ctx, { action: "mode_runs", id: m.id })) as { runs: ModeRunSummary[] }).runs;
  assert.deepEqual(listed.map((r) => r.status), ["failed", "failed", "failed", "refused"], "新的在前");
}));

test("每个模式只留最近 20 次；对比上一次指向更早的那次完成；删模式进回收区，恢复后账本接着记，到期或彻底删除才删文件", async () => withRoot(async (ctx, root) => {
  let n = 0;
  fakePython({ mode_run: () => ({ ok: true, result: report(++n) }) });
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  const ids: string[] = [];
  for (let i = 0; i < MAX_RUNS_PER_MODE + 2; i++) ids.push((await runOnce(ctx, m.id)).run_id);
  const dir = path.join(root, "tactics", "mode-runs", m.id);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.equal(files.length, MAX_RUNS_PER_MODE);
  assert.equal(files.includes(`${ids[0]}.json`), false, "最旧的文件删掉");
  assert.equal((await view(ctx)).modes[0]!.run_count, MAX_RUNS_PER_MODE);
  await assert.rejects(act(ctx, { action: "mode_run_get", run_id: ids[0] }), code("not_found"));
  const last = (await act(ctx, { action: "mode_run_get", run_id: ids.at(-1) })) as ModeRunRecord;
  assert.equal(last.previous!.run_id, ids.at(-2));
  assert.equal(((await act(ctx, { action: "mode_run_get", run_id: ids[2] })) as ModeRunRecord).previous, null);

  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  assert.equal(fs.existsSync(path.join(root, "tactics", "books", `${m.id}.json`)), true);
  assert.deepEqual((last.previous_report as { capital: unknown }).capital, { initial: 200000, final: 115209.58, total_return_pct: -42.4, max_drawdown: { pct: 49.37, peak_date: "2026-06-22", trough_date: "2026-11-27", recovered_date: null }, dividends: 184, tracked: { through: "2026-12-08", days: 3, final: 115900.1, pnl: -84099.9, total_return_pct: -42.05, still_holding: 0 } });
  assert.equal("curve" in last.previous_report!, false);
  const bookPath = path.join(root, "tactics", "books", `${m.id}.json`);
  const removed = (await act(ctx, { action: "mode_delete", id: m.id })) as { view: View };
  assert.deepEqual(removed.view.modes, []);
  const item = removed.view.trash.modes[0]!;
  assert.deepEqual([item.id, item.name, item.version, item.run_count, item.booking], [m.id, "首板 + 二板", 1, MAX_RUNS_PER_MODE, true]);
  assert.deepEqual([fs.existsSync(dir), fs.existsSync(bookPath)], [true, true], "报告和账本文件留在原处");
  await assert.rejects(act(ctx, { action: "mode_run_get", run_id: ids.at(-1) }), (e: unknown) => code("not_found")(e) && /在回收区/.test((e as Error).message));
  // 在回收区期间定时任务不记它
  assert.match((await tacticModeBooksJob({ ctx, signal, day: "2026-12-03" })).note!, /没有启用记账的模式/);

  const back = (await act(ctx, { action: "mode_restore", id: m.id })) as { view: View };
  await tacticModesIdle();
  assert.deepEqual([back.view.modes[0]!.id, back.view.modes[0]!.run_count, back.view.trash.modes], [m.id, MAX_RUNS_PER_MODE, []]);
  assert.deepEqual([(await bookOf(ctx, m.id)).enabled, (await bookOf(ctx, m.id)).as_of], [true, "2026-12-03"]);
  assert.equal(((await act(ctx, { action: "mode_run_get", run_id: ids.at(-1) })) as ModeRunRecord).status, "done");

  await act(ctx, { action: "mode_delete", id: m.id });
  const deletedAt = Date.parse((await view(ctx)).trash.modes[0]!.deleted_at);
  assert.deepEqual(await sweepModeTrash(ctx, deletedAt + 30 * 86_400_000 - 1000), []);
  assert.deepEqual(await sweepModeTrash(ctx, deletedAt + 30 * 86_400_000), [m.id]);
  assert.deepEqual([fs.existsSync(dir), fs.existsSync(bookPath), (await view(ctx)).trash.modes], [false, false, []]);

  const other = await newMode(ctx, (await newTactic(ctx)).id);
  const run = await runOnce(ctx, other.id);
  await act(ctx, { action: "mode_delete", id: other.id });
  await act(ctx, { action: "mode_purge", id: other.id });
  assert.equal(fs.existsSync(path.join(root, "tactics", "mode-runs", other.id, `${run.run_id}.json`)), false);
  await assert.rejects(act(ctx, { action: "mode_restore", id: other.id }), /回收区里没有/);
}));

test("取消模式回测：记成已取消，没有报告；样本明细服务端分页和 CSV", async () => withRoot(async (ctx) => {
  let hang = true;
  fakePython({ mode_run: (req) => hang ? new Promise<PyReply>((resolve) => { (req as { __signal?: AbortSignal }).__signal!.addEventListener("abort", () => resolve({ ok: false, error: "已取消" })); }) : { ok: true, result: { ...report(2), funnel: { items: [{ id: "counted" }] }, samples: [{ code: "600001", name: "甲", status: "counted", status_label: "计入统计", pnl: 5, holding: false }, { code: "600002", name: "乙", status: "counted", status_label: "计入统计", pnl: 50, holding: false }] } } });
  const inner = tacticsDeps.python;
  tacticsDeps.python = (c, req, opts) => inner(c, { ...req, __signal: opts.signal }, opts);
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  const started = (await act(ctx, { action: "mode_run", id: m.id, settings: SETTINGS })) as { run_id: string };
  const out = (await act(ctx, { action: "mode_run_cancel", run_id: started.run_id })) as { cancelled: boolean; stopped: boolean; view: View };
  assert.deepEqual([out.cancelled, out.stopped, out.view.modes[0]!.running, out.view.modes[0]!.last_run!.status], [true, true, false, "cancelled"]);
  const record = (await act(ctx, { action: "mode_run_get", run_id: started.run_id })) as ModeRunRecord;
  assert.deepEqual([record.status, record.report, record.stats, record.capital], ["cancelled", null, null, null]);
  await assert.rejects(act(ctx, { action: "mode_run_samples", run_id: started.run_id }), code("not_found"));

  hang = false;
  const done = await runOnce(ctx, m.id);
  assert.deepEqual([done.previous, done.samples_total], [null, 2]);
  const page = (await act(ctx, { action: "mode_run_samples", run_id: done.run_id, sort: { key: "pnl", dir: "desc" }, size: 10 })) as { total: number; rows: { code: string }[]; counts: unknown[] };
  assert.deepEqual([page.total, page.rows.map((r) => r.code), page.counts], [2, ["600002", "600001"], [{ key: "counted", label: "计入统计", count: 2 }]]);
  const csv = (await act(ctx, { action: "mode_run_csv", run_id: done.run_id })) as { filename: string; csv: string; rows: number };
  assert.deepEqual([csv.filename, csv.rows], [`首板_+_二板_v1_${done.run_id}.csv`, 2]);
  assert.match(csv.csv, /^\uFEFF事件日,代码,名称,题材,战法,/);
}));

test("并发：模式回测和战法回测合在一起最多两个", async () => withRoot(async (ctx) => {
  const pending: ((r: PyReply) => void)[] = [];
  const hang = () => new Promise<PyReply>((resolve) => { pending.push(resolve); });
  fakePython({ run: hang, mode_run: hang });
  const t = await newTactic(ctx);
  const [a, b] = [await newMode(ctx, t.id), await newMode(ctx, t.id)];
  await act(ctx, { action: "run", tactic_id: t.id, settings: { range: { months: 3 } } });
  await act(ctx, { action: "mode_run", id: a.id, settings: SETTINGS });
  await assert.rejects(act(ctx, { action: "mode_run", id: b.id, settings: SETTINGS }), (e: unknown) => code("tactic_busy")(e) && /已经有 2 个回测在跑/.test((e as Error).message));
  assert.equal((await view(ctx)).modes.find((x) => x.id === b.id)!.last_run, null, "被拒的不留记录");
  while (pending.length < 2) await new Promise((r) => setTimeout(r, 5));
  pending[0]!({ ok: true, result: { header: {}, default_hold: 5, stats: { n: 1 }, rules_text: [] } });
  pending[1]!({ ok: true, result: report() });
  await tacticsIdle();
}));

test("占位换成别的实现：模式回测、取消标记、账本占位照样起作用，数据目录下不落占位文件", async () => withRoot(async (ctx, root) => {
  const mem = useMemoryCoordination();
  try {
    fakePython({ mode_run: (req) => new Promise<PyReply>((resolve) => { (req as { __signal?: AbortSignal }).__signal!.addEventListener("abort", () => resolve({ ok: false, error: "已取消" })); }) });
    const inner = tacticsDeps.python;
    tacticsDeps.python = (c, req, opts) => inner(c, { ...req, __signal: opts.signal }, opts);
    const m = await newMode(ctx, (await newTactic(ctx)).id);
    const r = path.resolve(root);
    const started = (await act(ctx, { action: "mode_run", id: m.id, settings: SETTINGS })) as { run_id: string };
    assert.deepEqual([...mem.holds.keys()].sort(), [`${r}|tactics/mode-run/${m.id}`, `${r}|tactics/run-slot`]);
    assert.equal((await view(ctx)).modes[0]!.running, true);
    await assert.rejects(act(ctx, { action: "mode_delete", id: m.id }), code("tactic_busy"));
    const out = (await act(ctx, { action: "mode_run_cancel", run_id: started.run_id })) as { cancelled: boolean; stopped: boolean };
    assert.deepEqual([out.cancelled, out.stopped], [true, true]);
    assert.deepEqual([mem.holds.size, mem.flags.size], [0, 0]);
    // 账本被别处占着在记
    const book = await coordination(root).tryHold(`tactics/book/${m.id}`);
    assert.deepEqual(await advanceBook(ctx, m.id), { status: "busy", note: "账本正在更新" });
    await assert.rejects(act(ctx, { action: "mode_delete", id: m.id }), code("tactic_busy"));
    await book!();
    assert.deepEqual(coordFiles(root), []);
  } finally { mem.restore(); }
}));

test("回测设置：区间、费率同战法，多一个初始资金，没有除权选项", () => {
  assert.deepEqual(checkModeSettings({ range: { months: 12 } }), { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 });
  assert.equal(checkModeSettings({ range: { months: 3 }, capital: 1_000_000 }).capital, 1_000_000);
  for (const bad of [{ range: { months: 3 }, capital: 9999 }, { range: { months: 3 }, capital: "20万" }, { range: { months: 3 }, capital: 2e9 }, { range: { months: 3 }, ex_right: "drop" }, { range: { months: 5 } }]) {
    assert.throws(() => checkModeSettings(bad), ServiceError, JSON.stringify(bad));
  }
});

test("启用记账：从开始记账日一天一天记到面板最后一天，state 原样传回；可按日期回看", async () => withRoot(async (ctx, root) => {
  const calls = fakePython();
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  for (const bad of [{ start: "2026-12-1" }, { start: "2999-01-01" }, { start: "2026-11-23", capital: 5000 }, { start: "2026-11-23", commission_bps: 31 }]) {
    await assert.rejects(act(ctx, { action: "mode_toggle", id: m.id, enabled: true, ...bad }), ServiceError, JSON.stringify(bad));
  }
  assert.equal((await view(ctx)).modes[0]!.book, null);

  const on = (await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-23", capital: 300000 })) as { view: View };
  assert.deepEqual([on.view.modes[0]!.book!.enabled, on.view.modes[0]!.book!.start, on.view.modes[0]!.book!.capital, on.view.modes[0]!.book!.as_of], [true, "2026-11-23", 300000, null]);
  await tacticModesIdle();
  const steps = calls.filter((c) => c.action === "mode_book");
  // 11-23 到 12-03 的工作日 9 个，其中 11-25 休市
  assert.deepEqual(steps.map((c) => c.as_of), ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.equal(steps[0]!.state, null, "第一步不带 state，从开始记账日算起");
  assert.deepEqual(steps[1]!.state, { fp: "首板 + 二板|300000|2026-11-23", as_of: "2026-11-23", steps: 1 }, "之后每一步把上一步的 state 原样传回");
  assert.deepEqual(steps[3]!.state, steps[2]!.state, "休市那一步没有新的一天，state 不前进");
  assert.deepEqual([steps[0]!.start, steps[0]!.capital, steps[0]!.commission_bps, steps[0]!.slippage_pct, steps[0]!.include_state], ["2026-11-23", 300000, 2.5, 0.1, true]);
  assert.equal(typeof (steps[0]!.mode as { strategies: { tactic: unknown }[] }).strategies[0]!.tactic, "object", "交过去的是完整规则");

  const book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.days, book.equity, book.total_pnl, book.holdings, book.error, book.pending, book.reset, book.updating, book.mode_version], ["2026-12-03", 8, 200800, 800, 1, null, null, null, false, 1]);
  const got = (await act(ctx, { action: "mode_book_get", id: m.id })) as { dates: string[]; date: string; sim: { as_of: string; plan: { candidates: unknown[] } }; book: BookSummary };
  assert.deepEqual(got.dates, ["2026-11-23", "2026-11-24", "2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual([got.date, got.sim.as_of, got.sim.plan.candidates.length], ["2026-12-03", "2026-12-03", 1]);
  const back = (await act(ctx, { action: "mode_book_get", id: m.id, date: "2026-11-26" })) as { date: string; sim: { as_of: string; days: number } };
  assert.deepEqual([back.date, back.sim.as_of, back.sim.days], ["2026-11-26", "2026-11-26", 3]);
  await assert.rejects(act(ctx, { action: "mode_book_get", id: m.id, date: "2026-11-25" }), code("not_found"));

  // 已经记到最后一天：再更新一次不再问 Python
  calls.length = 0;
  await act(ctx, { action: "mode_book_refresh", id: m.id });
  await tacticModesIdle();
  assert.equal(calls.some((c) => c.action === "mode_book"), false);

  // 账本存在 tactics/books 下，和台账分开
  assert.equal(fs.existsSync(path.join(root, "tactics", "books", `${m.id}.json`)), true);
  assert.equal(fs.existsSync(path.join(root, "ledger")), false);

  // 停用：留着数据，不再记；没启用时不能手动重算
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: false });
  assert.deepEqual([(await bookOf(ctx, m.id)).enabled, (await bookOf(ctx, m.id)).as_of], [false, "2026-12-03"]);
  await assert.rejects(act(ctx, { action: "mode_book_refresh", id: m.id }), /没有启用记账/);
  assert.deepEqual(await advanceBook(ctx, m.id), { status: "off", note: "没有启用记账" });
}));

test("规则、资金、开始记账日变了：账本不带 state 从头重算，并写明", async () => withRoot(async (ctx) => {
  const calls = fakePython({}, "2026-12-02");
  const t = await newTactic(ctx);
  const m = await newMode(ctx, t.id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-30", capital: 200000 });
  await tacticModesIdle();
  assert.deepEqual([(await bookOf(ctx, m.id)).as_of, (await bookOf(ctx, m.id)).days], ["2026-12-02", 3]);

  // 面板多了一天：带着 state 接着记，只多一步
  calls.length = 0;
  const calls2 = fakePython({}, "2026-12-03");
  assert.deepEqual(await advanceBook(ctx, m.id), { status: "ok", note: "「首板 + 二板」账本记到 2026-12-03", as_of: "2026-12-03" });
  const cont = calls2.filter((c) => c.action === "mode_book");
  assert.deepEqual(cont.map((c) => [c.as_of, (c.state as { as_of: string }).as_of]), [["2026-12-03", "2026-12-02"]]);
  assert.equal((await bookOf(ctx, m.id)).reset, null);

  const frozen = async () => (await act(ctx, { action: "mode_book_get", id: m.id })) as {
    original: { plan: unknown; version: number; recorded_at: string; matches: boolean; source: string };
  };
  const first = (await frozen()).original;
  assert.deepEqual([first.version, first.matches, first.source], [1, true, "latest"]);
  assert.ok(first.recorded_at);
  // 改规则（存成 v2）：后台自动从头重算
  calls2.length = 0;
  await act(ctx, { action: "mode_save", id: m.id, base_version: 1, mode: spec(t.id, { name: "首板 + 二板 v2" }) });
  await tacticModesIdle();
  const redo = calls2.filter((c) => c.action === "mode_book");
  assert.deepEqual(redo.map((c) => c.as_of), ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.equal(redo[0]!.state, null, "规则变了：不带旧 state");
  let book = await bookOf(ctx, m.id);
  assert.equal(book.reset!.reason, "规则变了，账本已从开始记账日重算（模式从 v1 改到 v2）");
  assert.deepEqual([book.mode_version, book.as_of, book.days], [2, "2026-12-03", 4]);
  const retained = (await frozen()).original;
  assert.deepEqual([retained.version, retained.matches, retained.plan, retained.recorded_at], [1, false, first.plan, first.recorded_at]);

  // 改初始资金（重新启用时填了别的数）：同样重算
  calls2.length = 0;
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-30", capital: 500000 });
  await tacticModesIdle();
  assert.equal(calls2.filter((c) => c.action === "mode_book")[0]!.state, null);
  book = await bookOf(ctx, m.id);
  assert.equal(book.reset!.reason, "规则变了，账本已从开始记账日重算（初始资金、费率或开始记账日变了）");
  assert.equal(book.capital, 500000);

  // 引用的战法在库里停用：解析出来的模式变了，也重算；并记下这次谁没参与
  calls2.length = 0;
  await act(ctx, { action: "toggle", id: t.id, enabled: false });
  await advanceBook(ctx, m.id);
  book = await bookOf(ctx, m.id);
  assert.equal(book.reset!.reason, "规则变了，账本已从开始记账日重算（引用的战法启停变了）");
  assert.deepEqual(book.notes, ["「首板试验」在战法库里停用了，这次不参与"]);

  // 手动重算
  calls2.length = 0;
  await act(ctx, { action: "mode_book_refresh", id: m.id, full: true });
  await tacticModesIdle();
  assert.equal(calls2.filter((c) => c.action === "mode_book").length, 4);
  assert.equal((await bookOf(ctx, m.id)).reset!.reason, "手动重算，账本已从开始记账日重算");

  // 引用的战法被删：不记，写明原因；原来的账本留着
  calls2.length = 0;
  await act(ctx, { action: "delete", id: t.id });
  const broken = await advanceBook(ctx, m.id);
  assert.equal(broken.status, "error");
  book = await bookOf(ctx, m.id);
  assert.match(book.error!, /账本没记：引用的战法在回收区/);
  assert.equal(book.as_of, "2026-12-03");
  assert.equal(calls2.some((c) => c.action === "mode_book"), false);
}));

type BookGot = { date: string; dates: string[]; sim: { as_of: string; equity: number }; original: { version: number }; outdated?: { mode_version: number; settings: boolean; redo?: true } };
const getBook = async (ctx: ServiceContext, id: string) => (await act(ctx, { action: "mode_book_get", id })) as BookGot;
/** 记账替身：照给的日子记，`fail` 说某一步失败就失败 */
const bookPy = (fail: (req: Record<string, unknown>, nth: number) => PyReply | null, equity = 1): Handler => {
  let nth = 0;
  return (req) => fail(req, ++nth) ?? { ok: true, result: { state: { as_of: req.as_of }, steps: [{ date: req.as_of, equity }], sim: { as_of: req.as_of, days: nth, equity, plan: { based_on: req.as_of } } } };
};
const REDO_FAILED = /按新规则或新数据的重算没完成，下面显示的仍是重算前的账本。原因：/;

test("从头重算没算成：原来的账本文件和摘要原样留着，只写一句原因；下次重算成功才换掉", async () => withRoot(async (ctx, root) => {
  fakePython();
  const t = await newTactic(ctx);
  const m = await newMode(ctx, t.id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-23", capital: 200000 });
  await tacticModesIdle();
  const file = path.join(root, "tactics", "books", `${m.id}.json`);
  const bytes = fs.readFileSync(file, "utf8");
  const before = await bookOf(ctx, m.id);
  assert.deepEqual([before.as_of, before.equity, before.mode_version, before.error], ["2026-12-03", 200800, 1, null]);
  const untouched = async (label: string, reason: RegExp, over: Partial<BookSummary> = {}) => {
    assert.equal(fs.readFileSync(file, "utf8"), bytes, `${label}：账本文件一个字节都没动`);
    const { error, redo_due, ...rest } = await bookOf(ctx, m.id);
    assert.match(error!, REDO_FAILED, label);
    assert.match(error!, reason, label);
    assert.ok(redo_due?.reason, `${label}：摘要上记着这本账还欠一次从头重算`);
    const { error: _error, ...old } = before;
    assert.deepEqual(rest, { ...old, ...over }, `${label}：摘要里的读数和版本不变，也不写成已重算`);
    const got = await getBook(ctx, m.id);
    assert.deepEqual([got.date, got.sim.as_of, got.sim.equity, got.dates.length], ["2026-12-03", "2026-12-03", 200800, 8], label);
  };

  // 改规则，第一步就失败
  fakePython({ mode_book: bookPy(() => ({ ok: false, error: "超时" })) });
  await act(ctx, { action: "mode_save", id: m.id, base_version: 1, mode: spec(t.id, { name: "首板 + 二板 v2" }) });
  await tacticModesIdle();
  await untouched("第一步失败", /超时/);

  // 过了原来每 5 步存一次的地方才失败；手动从头重算也一样受保护
  let calls = fakePython({ mode_book: bookPy((_req, nth) => (nth === 7 ? { ok: false, error: "内存不足" } : null)) });
  await act(ctx, { action: "mode_book_refresh", id: m.id, full: true });
  await tacticModesIdle();
  assert.equal(calls.filter((c) => c.action === "mode_book").length, 7);
  await untouched("中途失败", /内存不足。已经算到 2026-11-27，行情更新前再记会从这里接着算/);

  // 算到一半行情快照变了：落盘前的核对抛错，也不动原来的账本
  const panel = path.join(root, "tactics", "panel");
  fs.mkdirSync(panel, { recursive: true });
  fakePython({ mode_book: bookPy((_req, nth) => { if (nth === 3) fs.writeFileSync(path.join(panel, "meta.json"), JSON.stringify({ snapshot: "moved" })); return null; }) });
  await advanceBook(ctx, m.id);
  await untouched("快照变动", /行情快照已变动/);
  assert.doesNotMatch((await bookOf(ctx, m.id)).error!, /接着算/, "行情变了，存下的进度用不上，不许诺接着算");

  // 重算途中 Python 又说 state 对不上，重来仍失败
  calls = fakePython({ mode_book: bookPy((_req, nth) => (nth === 6 ? { ok: false, refused: { reason: "账本状态对不上", remedy: "重新算一遍" } } : nth === 9 ? { ok: false, error: "又断了" } : null)) });
  await advanceBook(ctx, m.id);
  assert.equal(calls.filter((c) => c.action === "mode_book")[0]!.state, null, "行情变过：之前存下的进度作废，从头算");
  assert.equal(calls.filter((c) => c.action === "mode_book")[6]!.state, null);
  await untouched("对不上又失败", /又断了/);
  assert.equal(fs.existsSync(path.join(root, "tactics", "books-redo", `${m.id}.json`)), false, "状态对不上：同一路的重算进度一起作废");

  // 重新启用时改了资金：设置换成新的，读数仍是原来那本的
  fakePython({ mode_book: bookPy(() => ({ ok: false, error: "超时" })) });
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-23", capital: 500000 });
  await tacticModesIdle();
  await untouched("改资金", /超时/, { capital: 500000, enabled_at: (await bookOf(ctx, m.id)).enabled_at });

  // 这回算成了：换成新版账本，错误清掉，首次留存的计划还是第一版的
  calls = fakePython({ mode_book: bookPy(() => null, 7) });
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  assert.equal(calls.filter((c) => c.action === "mode_book")[0]!.state, null, "资金改过，之前没算成的那几次都不能接着用，从头算");
  const after = await bookOf(ctx, m.id);
  assert.deepEqual([after.as_of, after.equity, after.mode_version, after.error, after.redo_due], ["2026-12-03", 7, 2, null, null], "重算出来了，欠着的记号清掉");
  assert.match(after.reset!.reason, /模式从 v1 改到 v2/);
  const got = await getBook(ctx, m.id);
  assert.deepEqual([got.sim.equity, got.original.version], [7, 1]);
}));

test("从头重算中途断了：算到哪另存到哪、原来的账本不动；下次接着算，追上才换掉；规则又改了就不接着", async () => withRoot(async (ctx, root) => {
  fakePython();
  const t = await newTactic(ctx);
  const m = await newMode(ctx, t.id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-23", capital: 200000 });
  await tacticModesIdle();
  const file = path.join(root, "tactics", "books", `${m.id}.json`);
  const redo = path.join(root, "tactics", "books-redo", `${m.id}.json`);
  const bytes = fs.readFileSync(file, "utf8");
  assert.equal(fs.existsSync(redo), false);
  // 12-03 是当时记下的那一行（按 v1）：下面的重算断了又接上，它都得原样留着
  const keptFirst = (JSON.parse(bytes) as { kept: Record<string, { version: number; step: { equity: number } }> }).kept;
  assert.deepEqual(Object.entries(keptFirst).map(([d, k]) => [d, k.version, k.step.equity]), [["2026-12-03", 1, 200800]]);
  const steps = (calls: Record<string, unknown>[]) => calls.filter((c) => c.action === "mode_book");
  const save = async (base: number, name: string) => { await act(ctx, { action: "mode_save", id: m.id, base_version: base, mode: spec(t.id, { name }) }); await tacticModesIdle(); };

  // 改规则后的重算断在第 7 步（超时、进程重启都是这样）：每 5 天存一次，进度停在第 5 天
  let calls = fakePython({ mode_book: bookPy((_req, nth) => (nth === 7 ? { ok: false, error: "超时" } : null), 7) });
  await save(1, "首板 + 二板 v2");
  assert.equal(fs.readFileSync(file, "utf8"), bytes, "原来的账本一个字节没动");
  const saved = JSON.parse(fs.readFileSync(redo, "utf8")) as { as_of: string; mode_version: number };
  assert.deepEqual([saved.as_of, saved.mode_version], ["2026-11-27", 2]);
  let book = await bookOf(ctx, m.id);
  assert.match(book.error!, /重算没完成，下面显示的仍是重算前的账本。原因：超时。已经算到 2026-11-27，行情更新前再记会从这里接着算/);
  assert.deepEqual([book.as_of, book.equity, book.mode_version], ["2026-12-03", 200800, 1], "摘要还是原来那本的");
  assert.equal((await getBook(ctx, m.id)).outdated, undefined, "提示里已经说了还是原来那本，不再多说一遍");

  // 接着算：从第 6 天起、带着存下的状态，不从头来；追上后才换成新账本，进度文件删掉
  calls = fakePython({ mode_book: bookPy(() => null, 7) });
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  assert.deepEqual(steps(calls).map((c) => [c.as_of, c.state]), [
    ["2026-11-30", { as_of: "2026-11-27" }], ["2026-12-01", { as_of: "2026-11-30" }], ["2026-12-02", { as_of: "2026-12-01" }], ["2026-12-03", { as_of: "2026-12-02" }],
  ]);
  assert.equal(fs.existsSync(redo), false);
  book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.equity, book.mode_version, book.error], ["2026-12-03", 7, 2, null]);
  assert.match(book.reset!.reason, /模式从 v1 改到 v2/);
  const got = await getBook(ctx, m.id);
  assert.deepEqual([got.dates.length, got.sim.equity, got.original.version, got.outdated], [9, 7, 1, undefined], "接着算出来的账本每一天都在，首次留存的计划还是第一版的");
  assert.deepEqual((JSON.parse(fs.readFileSync(file, "utf8")) as { kept: unknown }).kept, keptFirst, "当时记下的流水跟着接上的重算带过来了，没有被重算出来的那一行顶掉");

  // 到时限被掐断（定时任务的时限）也一样：点名从头重算，算完第 6 天被取消
  const stop = new AbortController();
  calls = fakePython({ mode_book: bookPy((_req, nth) => { if (nth === 6) stop.abort(); return null; }, 9) });
  const kept = fs.readFileSync(file, "utf8");
  const cut = await advanceBook(ctx, m.id, { full: true, signal: stop.signal });
  assert.equal(cut.status, "error");
  assert.match(cut.note, /原因：已取消。已经算到 2026-11-27，行情更新前再记会从这里接着算/);
  assert.equal(steps(calls).length, 6);
  assert.equal(fs.readFileSync(file, "utf8"), kept);
  assert.equal((JSON.parse(fs.readFileSync(redo, "utf8")) as { as_of: string }).as_of, "2026-11-27");

  assert.match((await bookOf(ctx, m.id)).redo_due!.reason, /手动重算/, "点名的重算没算成，记在摘要上");

  // 之后照常再记一次（定时任务、点「记到最近交易日」）：欠着的那次不会被忘掉，从存下的那天接着把它算完
  calls = fakePython({ mode_book: bookPy(() => null, 9) });
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  assert.deepEqual(steps(calls).map((c) => [c.as_of, c.state]), [
    ["2026-11-30", { as_of: "2026-11-27" }], ["2026-12-01", { as_of: "2026-11-30" }], ["2026-12-02", { as_of: "2026-12-01" }], ["2026-12-03", { as_of: "2026-12-02" }],
  ]);
  assert.equal(fs.existsSync(redo), false);
  book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.equity, book.mode_version, book.error, book.redo_due], ["2026-12-03", 9, 2, null, null]);
  assert.match(book.reset!.reason, /手动重算/);
  // 再记一次：已经是最新、也不欠重算，没有要算的
  calls = fakePython({ mode_book: bookPy(() => null, 9) });
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  assert.equal(steps(calls).length, 0);

  // 断在半路以后规则又改了：存下的是上一版的进度，不接着用，从头算
  fakePython({ mode_book: bookPy((_req, nth) => (nth === 7 ? { ok: false, error: "超时" } : null), 11) });
  await save(2, "首板 + 二板 v3");
  assert.equal((JSON.parse(fs.readFileSync(redo, "utf8")) as { mode_version: number }).mode_version, 3);
  calls = fakePython({ mode_book: bookPy(() => null, 13) });
  await save(3, "首板 + 二板 v4");
  assert.equal(steps(calls)[0]!.state, null, "上一版的进度不接着用");
  assert.equal(steps(calls).length, 9);
  assert.equal(fs.existsSync(redo), false);
  book = await bookOf(ctx, m.id);
  assert.deepEqual([book.mode_version, book.equity, book.error], [4, 13, null]);
}));

test("接着记时 Python 说 state 对不上，重来又失败：原来的账本还在", async () => withRoot(async (ctx, root) => {
  fakePython({}, "2026-12-02");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-30", capital: 200000 });
  await tacticModesIdle();
  const file = path.join(root, "tactics", "books", `${m.id}.json`);
  const bytes = fs.readFileSync(file, "utf8");
  fakePython({ mode_book: bookPy((req, nth) => (req.state && nth === 1 ? { ok: false, refused: { reason: "账本状态对不上", remedy: "重新算一遍" } } : nth === 3 ? { ok: false, error: "断了" } : null)) }, "2026-12-03");
  const out = await advanceBook(ctx, m.id);
  assert.equal(out.status, "error");
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
  const book = await bookOf(ctx, m.id);
  assert.match(book.error!, REDO_FAILED);
  assert.deepEqual([book.as_of, book.reset], ["2026-12-02", null]);
  assert.match(book.redo_due!.reason, /对不上，已从开始记账日重算/);
}));

test("引擎说状态对不上、重来到一半断了：存下的进度下次接着用，不再拿旧状态去碰一次壁", async () => withRoot(async (ctx, root) => {
  fakePython({ mode_book: bookPy(() => null) }, "2026-12-02");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-23", capital: 200000 });
  await tacticModesIdle();
  const file = path.join(root, "tactics", "books", `${m.id}.json`);
  const redo = path.join(root, "tactics", "books-redo", `${m.id}.json`);
  const bytes = fs.readFileSync(file, "utf8");
  const steps = (calls: Record<string, unknown>[]) => calls.filter((c) => c.action === "mode_book");

  // 第 1 步带着旧状态被拒，从头再来；重来的那趟每 5 天存一次，算过 6 天后断了
  const refuse: PyReply = { ok: false, refused: { reason: "账本状态对不上", remedy: "重新算一遍" } };
  let calls = fakePython({ mode_book: bookPy((req, nth) => (req.state && nth === 1 ? refuse : nth === 8 ? { ok: false, error: "断了" } : null), 5) }, "2026-12-03");
  assert.equal((await advanceBook(ctx, m.id)).status, "error");
  assert.equal(steps(calls).length, 8);
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
  let book = await bookOf(ctx, m.id);
  assert.match(book.error!, /原因：断了。已经算到 2026-11-27，行情更新前再记会从这里接着算/);
  assert.match(book.redo_due!.reason, /对不上，已从开始记账日重算/);
  assert.equal((JSON.parse(fs.readFileSync(redo, "utf8")) as { as_of: string }).as_of, "2026-11-27");

  // 再记一次：直接从存下的那天接着算
  calls = fakePython({ mode_book: bookPy(() => null, 5) }, "2026-12-03");
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  assert.deepEqual(steps(calls).map((c) => [c.as_of, c.state]), [
    ["2026-11-30", { as_of: "2026-11-27" }], ["2026-12-01", { as_of: "2026-11-30" }], ["2026-12-02", { as_of: "2026-12-01" }], ["2026-12-03", { as_of: "2026-12-02" }],
  ]);
  assert.equal(fs.existsSync(redo), false);
  book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.equity, book.error, book.redo_due], ["2026-12-03", 5, null, null]);
  assert.match(book.reset!.reason, /对不上，已从开始记账日重算/);
}));

test("定下要从头重算、这次没算成：过后看不出原因了也照样重算，不带着旧状态接着往后记", async () => withRoot(async (ctx, root) => {
  const panel = path.join(root, "tactics", "panel");
  fs.mkdirSync(panel, { recursive: true });
  const publish = (snapshot: string) => fs.writeFileSync(path.join(panel, "meta.json"), JSON.stringify({ snapshot }));
  const steps = (calls: Record<string, unknown>[]) => calls.filter((c) => c.action === "mode_book");
  publish("day2");
  fakePython({ mode_book: bookPy(() => null) }, "2026-12-02");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-30", capital: 200000 });
  await tacticModesIdle();
  let book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.redo_due], ["2026-12-02", undefined]);

  // 同一天行情更正了（快照变了、最后一天没变）：要从头重算，第 2 步断了
  publish("day2-fixed");
  let calls = fakePython({ mode_book: bookPy((_req, nth) => (nth === 2 ? { ok: false, error: "超时" } : null), 3) }, "2026-12-02");
  assert.equal((await advanceBook(ctx, m.id)).status, "error");
  assert.equal(steps(calls)[0]!.state, null);
  book = await bookOf(ctx, m.id);
  assert.match(book.error!, REDO_FAILED);
  assert.match(book.redo_due!.reason, /行情快照已更新/);

  // 第二天行情往后走了一天：光看账本文件只是差一天没记，凭记号照样从开始记账日重算
  publish("day3");
  calls = fakePython({ mode_book: bookPy(() => null, 3) }, "2026-12-03");
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  assert.deepEqual(steps(calls).map((c) => [c.as_of, c.state === null]), [["2026-11-30", true], ["2026-12-01", false], ["2026-12-02", false], ["2026-12-03", false]]);
  book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.equity, book.error, book.redo_due], ["2026-12-03", 3, null, null]);
  assert.match(book.reset!.reason, /行情快照已更新/);

  // 又更正一次、又没算成，接着连面板状态都没读到：「没完成」那句被新的原因换掉了，取账本时仍标明这本还要重算
  publish("day3-fixed");
  fakePython({ mode_book: bookPy(() => ({ ok: false, error: "超时" })) }, "2026-12-03");
  assert.equal((await advanceBook(ctx, m.id)).status, "error");
  assert.equal((await getBook(ctx, m.id)).outdated, undefined, "提示里已经说了还是原来那本，不再多说一遍");
  fakePython({ panel_status: () => ({ ok: false, error: "Python 没起来" }) });
  assert.equal((await advanceBook(ctx, m.id)).status, "error");
  book = await bookOf(ctx, m.id);
  assert.match(book.error!, /面板状态没读到/);
  assert.match(book.redo_due!.reason, /行情快照已更新/);
  assert.deepEqual((await getBook(ctx, m.id)).outdated, { mode_version: 1, settings: false, redo: true });
  publish("day4");
  calls = fakePython({ mode_book: bookPy(() => null, 5) }, "2026-12-04");
  await tacticModeBooksJob({ ctx, signal, day: "2026-12-04" });
  assert.deepEqual(steps(calls).map((c) => [c.as_of, c.state === null]),
    [["2026-11-30", true], ["2026-12-01", false], ["2026-12-02", false], ["2026-12-03", false], ["2026-12-04", false]]);
  book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.equity, book.pending, book.redo_due], ["2026-12-04", 5, null, null]);
  assert.equal((await getBook(ctx, m.id)).outdated, undefined);
}));

test("重算已经追上原来记到的那天才失败：换成新账本，下次接着记", async () => withRoot(async (ctx) => {
  fakePython({}, "2026-12-01");
  const t = await newTactic(ctx);
  const m = await newMode(ctx, t.id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-30", capital: 200000 });
  await tacticModesIdle();
  fakePython({ mode_book: bookPy((_req, nth) => (nth === 4 ? { ok: false, error: "超时" } : null), 7) }, "2026-12-03");
  await act(ctx, { action: "mode_save", id: m.id, base_version: 1, mode: spec(t.id, { name: "v2" }) });
  await tacticModesIdle();
  let book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.equity, book.mode_version, book.error], ["2026-12-02", 7, 2, "账本没记完：超时"]);
  const calls = fakePython({ mode_book: bookPy(() => null, 7) }, "2026-12-03");
  await advanceBook(ctx, m.id);
  assert.deepEqual(calls.filter((c) => c.action === "mode_book").map((c) => [c.as_of, c.state]), [["2026-12-03", { as_of: "2026-12-02" }]]);
  book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.error], ["2026-12-03", null]);
}));

test("第一次启用中途失败：记到哪存到哪，下次接着记", async () => withRoot(async (ctx) => {
  fakePython({ mode_book: bookPy((_req, nth) => (nth === 3 ? { ok: false, error: "超时" } : null)) });
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-30", capital: 200000 });
  await tacticModesIdle();
  const book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.error], ["2026-12-01", "账本没记完：超时"]);
  const calls = fakePython({ mode_book: bookPy(() => null) });
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  assert.deepEqual(calls.filter((c) => c.action === "mode_book").map((c) => c.as_of), ["2026-12-02", "2026-12-03"]);
}));

test("账本在记的时候又来请求：记完只补跑一次，有一次要从头重算就从头重算；改了规则也会跟上", async () => withRoot(async (ctx) => {
  fakePython();
  const t = await newTactic(ctx);
  const m = await newMode(ctx, t.id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  /** 让第一步停在那里，做完 `during` 再放行 */
  const whileRunning = async (during: () => Promise<unknown>) => {
    let started = () => {}, go = () => {};
    const running = new Promise<void>((r) => { started = r; });
    const gate = new Promise<void>((r) => { go = r; });
    const reply = bookPy(() => null);
    const calls = fakePython({ mode_book: async (req) => { started(); await gate; return reply(req); } });
    await act(ctx, { action: "mode_book_refresh", id: m.id, full: true });
    await running;
    try { await during(); } finally { go(); }
    await tacticModesIdle();
    return calls.filter((c) => c.action === "mode_book");
  };
  const refresh = (full: boolean) => act(ctx, { action: "mode_book_refresh", id: m.id, full });

  const redo = await whileRunning(async () => { await refresh(false); await refresh(true); await refresh(false); });
  const days = ["2026-12-01", "2026-12-02", "2026-12-03"];
  assert.deepEqual(redo.map((c) => c.as_of), [...days, ...days], "三次请求只补跑一次");
  assert.deepEqual([redo[0]!.state, redo[3]!.state], [null, null], "补跑的那次也是从头重算");

  const plain = await whileRunning(() => refresh(false));
  assert.equal(plain.length, 3, "没有新的一天、也没要从头重算：补跑那次不用再算");

  const saved = await whileRunning(() => act(ctx, { action: "mode_save", id: m.id, base_version: 1, mode: spec(t.id, { name: "途中改的" }) }));
  assert.deepEqual(saved.map((c) => (c.mode as { name: string }).name), [...days.map(() => "首板 + 二板"), ...days.map(() => "途中改的")]);
  assert.equal((await bookOf(ctx, m.id)).mode_version, 2);
}));

test("改了规则或记账设置、还没按新的重算出来：取账本时标明这还是原来那本；重算出来就不标", async () => withRoot(async (ctx) => {
  const { everyMs, times } = bookBusyRetry;
  Object.assign(bookBusyRetry, { everyMs: 1, times: 0 });
  try {
    fakePython({}, "2026-12-02");
    const t = await newTactic(ctx);
    const m = await newMode(ctx, t.id);
    await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
    await tacticModesIdle();
    assert.equal((await getBook(ctx, m.id)).outdated, undefined);

    // 这本账一直被别处记着，改了规则的重算没做成：账本还是第 1 版的
    const elsewhere = await userCoord(ctx).tryHold(`tactics/book/${m.id}`);
    assert.ok(elsewhere);
    await act(ctx, { action: "mode_save", id: m.id, base_version: 1, mode: spec(t.id, { name: "改过规则" }) });
    await tacticModesIdle();
    let book = await bookOf(ctx, m.id);
    assert.deepEqual([book.mode_version, book.as_of], [1, "2026-12-02"]);
    assert.deepEqual((await getBook(ctx, m.id)).outdated, { mode_version: 1, settings: false });

    // 又改了资金：摘要里已经是新资金，读数还是原来那本的
    await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 500000 });
    await tacticModesIdle();
    book = await bookOf(ctx, m.id);
    assert.deepEqual([book.capital, book.equity, book.mode_version], [500000, 200200, 1]);
    assert.deepEqual((await getBook(ctx, m.id)).outdated, { mode_version: 1, settings: true });

    // 开始记账日改到行情还没到的那天：只说得出「还没到开始记账日」，页面上那本仍是原来的
    await elsewhere();
    await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-03", capital: 500000 });
    await tacticModesIdle();
    book = await bookOf(ctx, m.id);
    assert.match(book.error!, /账本没记：面板只到 2026-12-02，还没到开始记账日 2026-12-03/);
    assert.deepEqual([book.start, book.as_of, book.equity], ["2026-12-03", "2026-12-02", 200200]);
    assert.deepEqual((await getBook(ctx, m.id)).outdated, { mode_version: 1, settings: true });

    // 行情到了、重算出来：不再标
    fakePython({}, "2026-12-03");
    assert.equal((await advanceBook(ctx, m.id)).status, "ok");
    book = await bookOf(ctx, m.id);
    assert.deepEqual([book.mode_version, book.as_of, book.error, book.pending], [2, "2026-12-03", null, null]);
    assert.equal((await getBook(ctx, m.id)).outdated, undefined);

    // 引用的战法在战法库里停用了：规则版本和设置都没变，但这本账下一次记账要从头重算，先标出来
    await act(ctx, { action: "toggle", id: t.id, enabled: false });
    assert.deepEqual((await getBook(ctx, m.id)).outdated, { mode_version: 2, settings: false, redo: true });
    assert.equal((await advanceBook(ctx, m.id)).status, "ok");
    assert.match((await bookOf(ctx, m.id)).reset!.reason, /引用的战法启停变了/);
    assert.equal((await getBook(ctx, m.id)).outdated, undefined);
  } finally { Object.assign(bookBusyRetry, { everyMs, times }); }
}));

test("同一本账正被别处记着：页面触发的更新等它放手再记，途中改的规则不丢；等的时候页面看到的是正在记；等不到时点名的重算记下来", async () => withRoot(async (ctx) => {
  const every = bookBusyRetry.everyMs;
  bookBusyRetry.everyMs = 5;
  try {
    fakePython({}, "2026-12-02");
    const t = await newTactic(ctx);
    const m = await newMode(ctx, t.id);
    await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
    await tacticModesIdle();
    assert.equal((await bookOf(ctx, m.id)).mode_version, 1);

    // 定时任务或另一个接口进程正拿着这本账
    const elsewhere = await userCoord(ctx).tryHold(`tactics/book/${m.id}`);
    assert.ok(elsewhere);
    const calls = fakePython({}, "2026-12-02");
    await act(ctx, { action: "mode_save", id: m.id, base_version: 1, mode: spec(t.id, { name: "别处在记时改的" }) });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(calls.filter((c) => c.action === "mode_book").length, 0, "别处占着时不抢着记");
    await elsewhere();
    // 别处放手后、这边接上之前：占位空着，页面看到的仍然是正在记
    assert.equal((await bookOf(ctx, m.id)).updating, true);
    await tacticModesIdle();
    const book = await bookOf(ctx, m.id);
    assert.deepEqual([book.mode_version, book.updating, book.error], [2, false, null]);
    assert.ok(calls.some((c) => c.action === "mode_book" && (c.mode as { name: string }).name === "别处在记时改的"));

    // 一直等不到（别处占了很久）：点名的从头重算记在摘要上，别处放手后下一次记账照样重算
    const times = bookBusyRetry.times;
    bookBusyRetry.times = 2;
    try {
      const held = await userCoord(ctx).tryHold(`tactics/book/${m.id}`);
      assert.ok(held);
      await act(ctx, { action: "mode_book_refresh", id: m.id, full: true });
      await tacticModesIdle();
      assert.match((await bookOf(ctx, m.id)).redo_due!.reason, /手动重算/);
      await held();
      const again = fakePython({}, "2026-12-02");
      assert.equal((await advanceBook(ctx, m.id)).status, "ok");
      assert.deepEqual(again.filter((c) => c.action === "mode_book").map((c) => [c.as_of, c.state === null]), [["2026-12-01", true], ["2026-12-02", false]]);
      const redone = await bookOf(ctx, m.id);
      assert.equal(redone.redo_due, null);
      assert.match(redone.reset!.reason, /手动重算/);
    } finally { bookBusyRetry.times = times; }
  } finally { bookBusyRetry.everyMs = every; }
}));

test("Python 说带来的 state 对不上：不带 state 从头再来一次；别的拒绝照实记下", async () => withRoot(async (ctx) => {
  fakePython({}, "2026-12-02");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  let first = true;
  const calls = fakePython({
    mode_book: (req) => {
      if (req.state && first) { first = false; return { ok: false, refused: { reason: "账本状态和现在的模式或设置对不上", remedy: "不带 state 重算" } }; }
      return { ok: true, result: { state: { as_of: req.as_of }, sim: { as_of: req.as_of, days: 1, equity: 1 } } };
    },
  }, "2026-12-03");
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  assert.deepEqual(calls.filter((c) => c.action === "mode_book").map((c) => [c.as_of, c.state === null]), [["2026-12-03", false], ["2026-12-01", true], ["2026-12-02", false], ["2026-12-03", false]]);
  assert.match((await bookOf(ctx, m.id)).reset!.reason, /对不上，已从开始记账日重算/);

  fakePython({ mode_book: () => ({ ok: false, refused: { reason: "面板正在重算派生数据，这一刻读到的内容不完整", remedy: "过一会儿再试" } }) }, "2026-12-04");
  const out = await advanceBook(ctx, m.id);
  assert.equal(out.status, "error");
  assert.match((await bookOf(ctx, m.id)).error!, /账本没记完：面板正在重算派生数据.*过一会儿再试/);
  assert.equal((await bookOf(ctx, m.id)).as_of, "2026-12-03", "没记成的那天不动已有的账本");

  fakePython({ panel_status: () => ({ ok: true, result: { empty: true, first: null, last: null, ready: false } }) });
  assert.match((await advanceBook(ctx, m.id)).note, /还没有算好的面板数据/);
}));

test("隔了很久没记：最近 20 个交易日一天一步，更早的一步算到位", async () => withRoot(async (ctx) => {
  const calls = fakePython();
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-06-01", capital: 200000 });
  await tacticModesIdle();
  const steps = calls.filter((c) => c.action === "mode_book");
  assert.equal(BOOK_STEP_DAYS, 20);
  assert.equal(steps.length, BOOK_STEP_DAYS + 1, "更早的那一段合成一步");
  assert.deepEqual([steps[0]!.state, steps[0]!.start, steps.at(-1)!.as_of], [null, "2026-06-01", "2026-12-03"]);
  assert.equal(steps[0]!.as_of, weekdaysBetween(null, "2026-06-01", "2026-12-03").at(-BOOK_STEP_DAYS - 1));
  assert.equal(steps[1]!.as_of, weekdaysBetween(null, "2026-06-01", "2026-12-03").at(-BOOK_STEP_DAYS));
  assert.deepEqual(weekdaysBetween("2026-12-03", "2026-06-01", "2026-12-03"), []);
  assert.deepEqual(weekdaysBetween("2026-12-03", "2026-06-01", "2026-12-08"), ["2026-12-04", "2026-12-07", "2026-12-08"]);
  assert.deepEqual(weekdaysBetween(null, "2026-12-05", "2026-12-07"), ["2026-12-07"]);
}));

test("收盘后的定时任务：排在面板更新之后；面板没到当天不记并写原因，到了才记；没有启用记账的不做事", async () => withRoot(async (ctx) => {
  const job = FINANCE_SCHEDULE.jobs.find((j) => j.id === "tactics_mode_books")!;
  assert.deepEqual([job.at, job.defaultEnabled], ["17:45", true]);
  assert.ok(job.at > FINANCE_SCHEDULE.jobs.find((j) => j.id === "tactics_panel_update")!.at, "排在战法面板更新之后");
  assert.match(job.description, /虚拟账户.*不构成投资建议/);
  const j = { ctx, signal };

  let calls = fakePython({}, "2026-12-02");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  calls.length = 0;
  assert.deepEqual(await tacticModeBooksJob({ ...j, day: "2026-12-03" }), { messages: [], note: "没有启用记账的模式" });
  assert.equal(calls.some((c) => c.action === "panel_status"), false, "没有启用记账的模式时不起 Python");

  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  calls = fakePython({}, "2026-12-02");
  await assert.rejects(tacticModeBooksJob({ ...j, day: "2026-12-03" }), /面板还没到今天（2026-12-03），只到 2026-12-02，今天的账本和次日计划还没记/);
  assert.equal(calls.some((c) => c.action === "mode_book"), false, "面板没到当天就不记");
  let book = await bookOf(ctx, m.id);
  assert.match(book.pending!, /面板还没到今天（2026-12-03）/);
  assert.equal(book.as_of, "2026-12-02");

  // 别的进程正在补面板：原因里带上那句进度
  fakePython({ panel_status: () => ({ ok: true, result: { last: "2026-12-02", ready: true, updating: { active: true, text: "另一个任务正在补到最近交易日" } } }) });
  await assert.rejects(tacticModeBooksJob({ ...j, day: "2026-12-03" }), /只到 2026-12-02：另一个任务正在补到最近交易日/);

  calls = fakePython({}, "2026-12-03");
  const done = await tacticModeBooksJob({ ...j, day: "2026-12-03" });
  assert.deepEqual(done, { messages: [], note: "「首板 + 二板」账本记到 2026-12-03" });
  assert.deepEqual(calls.filter((c) => c.action === "mode_book").map((c) => c.as_of), ["2026-12-03"]);
  book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.pending, book.error], ["2026-12-03", null, null]);

  // 手动「立即运行」不卡当天：周末点也能把账本补到面板最后一天
  assert.match((await tacticModeBooksJob({ ...j, day: "2026-12-05", manual: true })).note!, /账本记到 2026-12-03/);

  fakePython({ mode_book: () => ({ ok: false, error: "超过 120 秒没跑完，已停止" }) }, "2026-12-04");
  await assert.rejects(tacticModeBooksJob({ ...j, day: "2026-12-04" }), /账本没记完：超过 120 秒/);
  fakePython({ panel_status: () => ({ ok: false, error: "Python 没起来" }) });
  await assert.rejects(tacticModeBooksJob(j), /面板状态没读到/);
}));

test("模式、账本、次日计划不进 Agent 的工具目录，也不进台账", async () => {
  const tools = currentPlugin().tools ?? {};
  assert.equal(Object.values(tools).some((t) => t.module.startsWith("backtest.tactics")), false);
  assert.equal(listTools().some((t) => /tactic|mode_book|mode_run|战法|账本|次日计划/.test(`${t.name}${t.label}`)), false);
  for (const action of ["mode_book", "mode_run", "mode_validate"]) {
    await assert.rejects(runTool({ dataRoot: os.tmpdir(), repoRoot: REPO, python: "python3", node: process.execPath }, "tactics", { action }), code("not_found"));
  }
  // 模拟账本不是真实成交：没有对应的台账种类，模块也不碰台账、不进助手
  assert.equal(Object.keys(ledgerKinds({} as ServiceContext)).some((k) => /tactic|sim|book|mode_plan/.test(k)), false);
  const source = fs.readFileSync(path.join(REPO, "orchestrator", "src", "finance", "tactic_modes.ts"), "utf8");
  assert.doesNotMatch(source, /\bledger[A-Z]\w*\(|from "\.\.\/ledger\.ts"|runTool\(|assistantTools|llm|notifyInbox|messages: \[[^\]]/i);
  // 定时任务不推送：账本和候选不经通知渠道外发
  assert.doesNotMatch(source.slice(source.indexOf("export async function tacticModeBooksJob")), /title:|lines:/);
});

test("旧模式里的「今天买成的成数」条件读出来换成「今天买进的仓位」，门槛乘 10；交给计算程序和页面的都是新写法", async () => withRoot(async (ctx, root) => {
  const calls = fakePython();
  const t = await newTactic(ctx);
  const saved = await newMode(ctx, t.id, { risk: [
    { when: "close", conditions: [{ ind: "acct_day_pnl_pct", op: "<=", value: -3 }], action: "no_new", value: 2 },
    { when: "close", conditions: [{ ind: "acct_bought_pct", op: ">=", value: 30 }], action: "reduce_to", value: 3 },
  ] });
  // 把库里这一条改回 2026-12-25 之前的写法（十分之一为单位），再加一条「介于」的；回收区里也放一个
  const storePath = path.join(root, "tactics", "modes.json");
  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  const risk = store.modes[0].versions[0].spec.risk;
  risk[1].conditions = [{ ind: "acct_bought_tenths", op: ">=", value: 3 }, { ind: "acct_bought_tenths", op: "between", value: [0.5, 2.5], offset: 0 }];
  store.trash = [{ mode: JSON.parse(JSON.stringify(store.modes[0])), runs: [], book: null, deleted_at: new Date().toISOString() }];
  store.trash[0].mode.id = "00000000-0000-4000-8000-000000000001";
  fs.writeFileSync(storePath, JSON.stringify(store));
  const now = (await view(ctx)).modes.find((m) => m.id === saved.id)!.versions[0]!.spec as unknown as { risk: { conditions: unknown[]; value?: number }[] };
  assert.deepEqual(now.risk[1]!.conditions, [{ ind: "acct_bought_pct", op: ">=", value: 30 }, { ind: "acct_bought_pct", op: "between", value: [5, 25], offset: 0 }]);
  // 别的条件、减仓到的仓位（仍是十分之一）原样不动
  assert.deepEqual([now.risk[0]!.conditions, now.risk[1]!.value], [[{ ind: "acct_day_pnl_pct", op: "<=", value: -3 }], 3]);
  // 回测时交给计算程序的也是新写法
  calls.length = 0;
  await runOnce(ctx, saved.id);
  const sent = calls.find((c) => c.action === "mode_run")!.mode as { risk: { conditions: { ind: string; value: unknown }[] }[] };
  assert.deepEqual(sent.risk[1]!.conditions.map((c) => [c.ind, c.value]), [["acct_bought_pct", 30], ["acct_bought_pct", [5, 25]]]);
  assert.doesNotMatch(JSON.stringify(calls), /acct_bought_tenths/);
  // 从回收区恢复出来的也一样；下一次写库就存成新写法
  await act(ctx, { action: "mode_restore", id: "00000000-0000-4000-8000-000000000001" });
  assert.doesNotMatch(fs.readFileSync(storePath, "utf8"), /acct_bought_tenths/);
  // 没有旧条件的规则原样返回同一个对象（不白白复制）；小数门槛不带浮点尾巴
  const clean = { name: "x", strategies: [], risk: [{ when: "close", conditions: [{ ind: "acct_holdings", op: ">=", value: 1 }], action: "no_new" }] };
  assert.equal(currentSpec(clean), clean);
  const odd = currentSpec({ name: "x", strategies: [], risk: [{ conditions: [{ ind: "acct_bought_tenths", op: "<", value: 0.3 }] }] }) as unknown as { risk: { conditions: { value: number }[] }[] };
  assert.equal(odd.risk[0]!.conditions[0]!.value, 3);
}));

const PY = path.join(REPO, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
test("真 Python 冒烟：两条预设组成的模式能校验保存；空面板上回测被拒绝、账本写明没记", { skip: fs.existsSync(PY) ? false : "没有 .venv" }, async () => withRoot(async (base) => {
  const ctx = { ...base, python: PY };
  const saved = (await act(ctx, {
    action: "mode_save", base_version: 0,
    mode: { name: "首板 + 二板", strategies: [{ ref: { kind: "preset", id: "first_board" }, lot: 2 }, { ref: { kind: "preset", id: "second_board" } }], default_tier: 6, max_holdings: 5,
      risk: [{ when: "close", conditions: [{ ind: "acct_day_pnl_pct", op: "<=", value: -3 }], action: "no_new", value: 2 }] },
  })) as { ok: true; id: string; view: View };
  assert.equal(saved.ok, true);
  const mode = saved.view.modes[0]!;
  assert.ok(mode.versions[0]!.rules_text.some((l) => l.startsWith("【风控 1】")));
  assert.deepEqual(mode.refs.map((r) => r.name), ["首板", "二板确认"]);
  assert.deepEqual([mode.versions[0]!.spec.max_per_stock, mode.versions[0]!.spec.take_order], [2, "by_order"], "Python 补的默认值存下来了");
  const bad = (await act(ctx, { action: "mode_save", id: saved.id, base_version: 1, mode: { ...mode.versions[0]!.spec, max_holdings: 0 } })) as { ok: boolean; errors: { path: string }[] };
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0]!.path, "max_holdings");
  const run = await runOnce(ctx, saved.id);
  assert.equal(run.status, "refused");
  assert.ok(run.refused!.reason);
  await act(ctx, { action: "mode_toggle", id: saved.id, enabled: true, start: "2026-11-02" });
  await tacticModesIdle();
  const book = await bookOf(ctx, saved.id);
  assert.match(book.error!, /还没有算好的面板数据/);
  assert.equal(book.as_of, null);
}));

/** 在数据根里摆出面板的日文件（内容不读，只看有哪几天） */
function panelFiles(root: string, days: string[]): void {
  for (const d of days) {
    const dir = path.join(root, "tactics", "panel", d.slice(0, 4));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${d}.json.gz`), "");
  }
  fs.writeFileSync(path.join(root, "tactics", "panel", "meta.json"), "{}");
}

test("照面板里真实的交易日记账：休市日不去试；每天留一条流水，买入、卖出、没买成、分红都在；回看哪天给哪天的", async () => withRoot(async (ctx, root) => {
  const days = ["2026-11-20", "2026-11-23", "2026-11-24", "2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"];
  panelFiles(root, days);
  assert.deepEqual(panelTradingDays(ctx, null, "2026-11-23", "2026-12-03"), days.slice(1));
  assert.deepEqual(panelTradingDays(ctx, "2026-12-01", "2026-11-23", "2026-12-03"), ["2026-12-02", "2026-12-03"]);
  assert.equal(panelTradingDays(ctx, null, "2025-01-01", "2025-12-31"), null, "那一年面板里一天都没有：当成读不到，走工作日的退路");
  const calls = fakePython();
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-23", capital: 200000 });
  await tacticModesIdle();
  assert.deepEqual(calls.filter((c) => c.action === "mode_book").map((c) => c.as_of), days.slice(1), "11-25 休市：面板里没有这一天，不起进程去试");

  type Got = { dates: string[]; full_dates: string[]; date: string; calendar: string[]; sim: Record<string, unknown> | null; step: Record<string, unknown> | null; steps: Record<string, unknown>[] };
  const got = (await act(ctx, { action: "mode_book_get", id: m.id })) as Got;
  assert.deepEqual([got.dates, got.full_dates, got.date], [days.slice(1), days.slice(1), "2026-12-03"]);
  assert.deepEqual(got.calendar, ["2026-11-23", "2026-12-03"], "交易日历只留最新的一份");
  assert.equal("calendar" in got.sim!, false, "不在每天的账本里各存一遍");
  assert.deepEqual((got.sim!.plan as { open_gate: unknown }).open_gate, { risk: "mid", score: 61.6, blocked: false, enforced: false });
  // 逐日流水：每天一行，列表折成笔数
  assert.equal(got.steps.length, 8);
  // 最后一行是行情最新的那一天：当时记下的，和现在的账本一样（kept）；前面几天是这一趟回放出来的，没有这个记号
  assert.deepEqual(got.steps.at(-1), { date: "2026-12-03", equity: 200800, cash: 120000, position_pct: 40, holdings: 1, day_pnl: 100, cap: 6, no_new: false, buys: 1, sells: 0, dividends: 51, next_cap: 6, next_no_new: false, skipped: 2, dividend_count: 1, risk: 0, kept: "same" });
  assert.deepEqual(got.steps.slice(0, -1).map((s) => "kept" in s), [false, false, false, false, false, false, false]);
  // 选中那天的完整流水：盘中买入的时刻、没买成的原因、当日分红
  assert.deepEqual((got.step!.buys_list as { at: string }[])[0]!.at, "盘中 09:32");
  assert.deepEqual((got.step!.skipped_list as { status: string }[]).map((x) => x.status), ["no_trigger", "no_minute"]);
  assert.deepEqual(got.step!.dividends_list, [{ code: "603629", cash: 51 }]);
  const back = (await act(ctx, { action: "mode_book_get", id: m.id, date: "2026-11-26" })) as Got;
  assert.deepEqual([back.date, back.sim!.as_of, back.step!.date], ["2026-11-26", "2026-11-26", "2026-11-26"]);
  await assert.rejects(act(ctx, { action: "mode_book_get", id: m.id, date: "2026-11-25" }), code("not_found"));
}));

test("当时记下的流水不再改写：只收记的时候是行情最新一天的那一行；手动重算、行情更正、改规则之后原样留着，和现在的账本不一样就标出来", async () => withRoot(async (ctx, root) => {
  // bump：模拟「后来重算出来的数字和当时不一样」（行情更正、晚到的数据补齐）
  let bump = 0;
  const install = (last: string) => {
    fakePython({}, last);
    const inner = tacticsDeps.python;
    tacticsDeps.python = async (c, req, opts) => {
      const r = await inner(c, req, opts);
      if (req.action === "mode_book" && r.ok) (r.result.sim as Record<string, unknown>).calendar = { days: ["2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].filter((d) => d <= last) };
      if (req.action === "mode_book" && r.ok && bump) for (const s of r.result.steps as Record<string, unknown>[]) {
        s.equity = (s.equity as number) + bump;
        s.buys_list = [{ code: "600009", shares: 300, price: 10.5, at: "开盘" }];
      }
      return r;
    };
  };
  type Kept = { version: number; recorded_at: string; same: boolean; same_rules: boolean; same_engine: boolean; step?: Record<string, unknown> };
  type Got = { date: string; steps: { date: string; equity: number; kept?: string }[]; step: Record<string, unknown>; kept: Kept | null };
  const get = async (date?: string) => (await act(ctx, { action: "mode_book_get", id: m.id, ...(date ? { date } : {}) })) as Got;
  const file = () => JSON.parse(fs.readFileSync(path.join(root, "tactics", "books", `${m.id}.json`), "utf8")) as { kept: Record<string, { step: Record<string, unknown>; version: number; recorded_at: string }> };

  // 行情到 12-01 时启用，开始记账日 11-27：11-27、11-30 是回放出来的，只有 12-01 是当时记下的
  install("2026-12-01");
  const t = await newTactic(ctx);
  const m = await newMode(ctx, t.id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-27", capital: 200000 });
  await tacticModesIdle();
  assert.deepEqual(Object.keys(file().kept), ["2026-12-01"]);
  // 之后每个交易日记一趟，各留一行
  install("2026-12-02");
  await advanceBook(ctx, m.id);
  install("2026-12-03");
  await advanceBook(ctx, m.id);
  const first = file().kept;
  assert.deepEqual(Object.keys(first), ["2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual(Object.values(first).map((k) => [k.version, k.step.equity]), [[1, 200300], [1, 200400], [1, 200500]]);
  let got = await get();
  assert.deepEqual(got.steps.map((s) => [s.date, s.kept]), [["2026-11-27", undefined], ["2026-11-30", undefined], ["2026-12-01", "same"], ["2026-12-02", "same"], ["2026-12-03", "same"]]);
  assert.deepEqual([got.kept!.version, got.kept!.same, got.kept!.same_rules, got.kept!.same_engine, "step" in got.kept!], [1, true, true, true, false], "一样的时候不带原件");
  assert.equal((await get("2026-11-30")).kept, null, "回放出来的日子没有当时的记录");

  // 手动从头重算、数字没变：留着的那份一个字不动（记下的时间也不变），还是「一样」
  await act(ctx, { action: "mode_book_refresh", id: m.id, full: true });
  await tacticModesIdle();
  assert.deepEqual(file().kept, first);
  assert.deepEqual((await get()).steps.map((s) => s.kept), [undefined, undefined, "same", "same", "same"]);

  // 行情更正后重算，数字变了：账本换成新的，当时记下的还是原来那份，三天都标「不一样」，选中那天带上原件
  bump = 500;
  await act(ctx, { action: "mode_book_refresh", id: m.id, full: true });
  await tacticModesIdle();
  assert.deepEqual(file().kept, first, "重算不改写当时记下的");
  got = await get("2026-12-02");
  assert.deepEqual(got.steps.map((s) => [s.equity, s.kept]), [[200600, undefined], [200700, undefined], [200800, "changed"], [200900, "changed"], [201000, "changed"]]);
  assert.deepEqual([got.kept!.same, got.kept!.same_rules, got.kept!.version, got.kept!.recorded_at], [false, true, 1, first["2026-12-02"]!.recorded_at], "规则没变、数字变了");
  assert.deepEqual([got.kept!.step!.equity, got.step.equity], [200400, 200900], "原件是当时的数字，账本是重算后的");
  assert.deepEqual((got.kept!.step!.buys_list as { code: string }[]).map((b) => b.code), ["600000"]);

  // 改规则存成 v2：留着的还是按 v1 记的那份，写明规则已经不是同一套
  bump = 0;
  await act(ctx, { action: "mode_save", id: m.id, base_version: 1, mode: spec(t.id, { name: "首板 + 二板 v2" }) });
  await tacticModesIdle();
  assert.deepEqual(file().kept, first);
  got = await get();
  assert.deepEqual([got.kept!.version, got.kept!.same_rules, got.kept!.same], [1, false, true]);
  // 前一天的计划、这一天的流水都是当时按 v1 留下的：账本换成 v2 重算过，仍然成对，能核对；回放出来的日子不成对
  const pair = async (date: string) => { const p = (await get(date) as unknown as { prior: { version: number; matches: boolean; paired?: true } | null }).prior; return p && [p.version, p.matches, p.paired]; };
  assert.deepEqual(await pair("2026-12-03"), [1, false, true]);
  assert.equal((await pair("2026-12-01"))?.[2], undefined);
  // v2 之后新的一天：记的是 v2 的
  install("2026-12-04");
  await advanceBook(ctx, m.id);
  assert.deepEqual(Object.entries(file().kept).map(([d, k]) => [d, k.version]), [["2026-12-01", 1], ["2026-12-02", 1], ["2026-12-03", 1], ["2026-12-04", 2]]);

  // 比的是事实：没买成的原因换个说法不算不一样；资金、成交的代码、股数、价格变了才算
  const base = { date: "2026-12-03", equity: 200500, cash: 120000.004, holdings: 1,
    buys_list: [{ code: "600000", strategy: 0, shares: 100, price: 10.01, at: "开盘" }], sells_list: [{ code: "600001", shares: 200, price: 9.9, reason: "到期卖出" }],
    skipped_list: [{ code: "600002", strategy: 1, status: "no_quota", reason: "额度不足（仓位上限 6 成）" }], dividends_list: [{ code: "603629", cash: 51 }] };
  assert.equal(stepFacts(base), stepFacts({ ...base, cash: 120000, skipped_list: [{ code: "600002", strategy: 1, status: "no_quota", reason: "额度不足（仓位上限 60%）" }], risk_triggered: [{ text: "x" }], next_cap: 3 }));
  assert.equal(stepFacts(base), stepFacts({ ...base, buys_list: [...base.buys_list].reverse(), sells_list: [{ ...base.sells_list[0]!, reason: "风控清仓" }] }), "顺序、原因的说法不算");
  for (const changed of [{ equity: 200500.01 }, { holdings: 2 }, { buys_list: [{ ...base.buys_list[0]!, shares: 200 }] }, { buys_list: [{ ...base.buys_list[0]!, price: 10.02 }] },
    { sells_list: [] }, { skipped_list: [{ ...base.skipped_list[0]!, status: "no_open" }] }, { dividends_list: [{ code: "603629", cash: 52 }] }]) {
    assert.notEqual(stepFacts(base), stepFacts({ ...base, ...changed }), JSON.stringify(changed));
  }
}));

test("旧口径的账本（schema 1）：不拿出来当现在的账本，下一次更新从开始记账日按新口径重算并写明原因", async () => withRoot(async (ctx, root) => {
  fakePython({}, "2026-12-02");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  const file = path.join(root, "tactics", "books", `${m.id}.json`);
  const stored = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  assert.deepEqual([stored.schema, BOOK_SCHEMA], [2, 2]);
  // 升级前留下的文件：schema 1，没有流水
  const { steps: _steps, calendar: _calendar, ...old } = stored;
  fs.writeFileSync(file, JSON.stringify({ ...old, schema: 1 }));
  const before = (await act(ctx, { action: "mode_book_get", id: m.id })) as { sim: unknown; dates: string[]; steps: unknown[] };
  assert.deepEqual([before.sim, before.dates, before.steps], [null, [], []], "按旧口径记的数不当成现在的账本给出去");

  const calls = fakePython({}, "2026-12-03");
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  const redo = calls.filter((c) => c.action === "mode_book");
  assert.deepEqual([redo.map((c) => c.as_of), redo[0]!.state], [["2026-12-01", "2026-12-02", "2026-12-03"], null], "不带旧 state，从开始记账日重算");
  const book = await bookOf(ctx, m.id);
  assert.match(book.reset!.reason, /记账口径升级了（每笔佣金最低 5 元、现金分红单独记进现金、科创板 200 股起和北交所 100 股起按 1 股递增），旧账本接不上，已从开始记账日按新口径重算/);
  assert.equal((JSON.parse(fs.readFileSync(file, "utf8")) as { schema: number }).schema, 2);

  // Python 自己拒绝旧状态（提示里说的是「重新算一遍」）也同样从头再来
  let first = true;
  const again = fakePython({
    mode_book: (req) => {
      if (req.state && first) { first = false; return { ok: false, refused: { reason: "账本状态记到 2026-12-03，但给的面板里没有这一天", remedy: "不带 state，从开始记账日重新算一遍" } }; }
      return { ok: true, result: { state: { as_of: req.as_of }, steps: [{ date: req.as_of }], sim: { as_of: req.as_of, days: 1, equity: 1 } } };
    },
  }, "2026-12-04");
  assert.equal((await advanceBook(ctx, m.id)).status, "ok");
  assert.equal(again.filter((c) => c.action === "mode_book")[1]!.state, null);
}));

test("龙虎榜、分钟线晚到，21:00 面板把记过的日子重算了：当晚就从开始记账日按补齐后的数据重算；只动了后面日子的接着记，不重算", async () => withRoot(async (ctx) => {
  fakePython({}, "2026-12-03");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  assert.equal((await bookOf(ctx, m.id)).as_of, "2026-12-03");
  const side = (since: string) => { tacticsDeps.backfill = async () => ({ ok: true, result: { panel: { rederived_since: since } } }); };

  // 面板补到 12-04 之后重算了 12-04：账本只记到 12-03，不受影响，接着记一天
  side("2026-12-04");
  let calls = fakePython({}, "2026-12-04");
  await new Promise((r) => setTimeout(r, 5));
  await tacticsNightJob({ ctx, signal, day: "2026-12-04" });
  await tacticsSideIdle();
  assert.deepEqual(calls.filter((c) => c.action === "mode_book").map((c) => c.as_of), ["2026-12-04"]);
  assert.equal((await bookOf(ctx, m.id)).reset, null);

  // 当天夜里 21:00 补到了 12-04 的龙虎榜，面板从 12-04 起重算：账本已经记过 12-04，那一趟结束后当晚就重算，不等第二天 17:45
  side("2026-12-04");
  calls = fakePython({}, "2026-12-04");
  await new Promise((r) => setTimeout(r, 5));
  await tacticsNightJob({ ctx, signal, day: "2026-12-04", manual: true });
  await tacticsSideIdle();
  const redo = calls.filter((c) => c.action === "mode_book");
  assert.deepEqual([redo.map((c) => c.as_of), redo[0]!.state], [["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"], null]);
  assert.equal((await bookOf(ctx, m.id)).reset!.reason, "2026-12-04 起的龙虎榜、分钟线或分红明细是后来才补到的（面板从那天起重算过），账本已从开始记账日按补齐后的数据重算");
  // 重算过一次就不再因为同一条记录重算
  calls = fakePython({}, "2026-12-04");
  await advanceBook(ctx, m.id);
  assert.equal(calls.some((c) => c.action === "mode_book"), false);
}));

test("口径升级那天：17:45 账本记不上；21:00 整条重算、面板补到当天后当晚接着记一次账本（走账本自己的规则）；盘后包发布晚了、21:00 才补到当天的也一样；没动过面板的夜里不额外记", async () => withRoot(async (ctx) => {
  fakePython({}, "2026-12-02");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  assert.equal((await bookOf(ctx, m.id)).as_of, "2026-12-02");
  const due = { since: "2026-12-01", version: 7, reason: "派生口径改到了第 7 版" };
  let upgraded = false;
  const status = () => ({ ok: true as const, result: upgraded
    ? { empty: false, first: "2026-04-03", last: "2026-12-03", days: 165, ready: true, updating: null, rederive_due: null }
    : { empty: false, first: "2026-04-03", last: "2026-12-02", days: 164, ready: true, updating: null, rederive_due: due } });
  // 17:45：面板停在前一天，账本不记、写明原因
  let calls = fakePython({ panel_status: status });
  await assert.rejects(tacticModeBooksJob({ ctx, signal, day: "2026-12-03" }), /面板还没到今天（2026-12-03），只到 2026-12-02/);
  // 21:00：整条重算把今天算上 → 夜间补齐结束后接着记账本
  tacticsDeps.backfill = async (_ctx, args) => {
    if (args[0] === "rederive") { upgraded = true; return { ok: true, result: { panel: { rederived_since: "2026-12-01" } } }; }
    return { ok: true, result: {} };
  };
  await tacticsNightJob({ ctx, signal, day: "2026-12-03" });
  await tacticsSideIdle();
  const book = await bookOf(ctx, m.id);
  assert.deepEqual([book.as_of, book.pending], ["2026-12-03", null]);
  assert.equal(calls.filter((c) => c.action === "mode_book").at(-1)!.as_of, "2026-12-03");
  assert.equal(book.reset!.reason.includes("2026-12-01 起"), true, "整条重算记进了重算记录：账本从开始记账日重算");

  // 没动过面板的夜里（该有的 17:30 都取全了）：夜间补齐不额外记账本
  calls = fakePython({}, "2026-12-03");
  tacticsDeps.backfill = async () => ({ ok: true, result: {} });
  await tacticsNightJob({ ctx, signal, day: "2026-12-03", manual: true });
  await tacticsSideIdle();
  assert.equal(calls.some((c) => c.action === "mode_book"), false);

  // 盘后包 17:30 还没发布，21:00 才补到 12-04：当晚把这一天记上，次日计划在开盘前就有
  let last = "2026-12-03";
  const statusNow = () => ({ ok: true as const, result: { empty: false, first: "2026-04-03", last, days: 166, ready: true, updating: null } });
  calls = fakePython({
    panel_status: statusNow,
    panel_update: () => { last = "2026-12-04"; return { ok: true, result: { fetched: [last], stopped: null, status: { last, failed: {} } } }; },
  });
  await assert.rejects(tacticModeBooksJob({ ctx, signal, day: "2026-12-04" }), /面板还没到今天（2026-12-04），只到 2026-12-03/);
  await tacticsNightJob({ ctx, signal, day: "2026-12-04" });
  await tacticsSideIdle();
  assert.deepEqual([(await bookOf(ctx, m.id)).as_of, (await bookOf(ctx, m.id)).pending], ["2026-12-04", null]);
  assert.deepEqual(calls.filter((c) => c.action === "mode_book").map((c) => c.as_of), ["2026-12-04"], "只多记一天，不重算");

  // 到 21:00 盘后包还没发布：不去记，17:45 写的原因留着
  calls = fakePython({ panel_status: statusNow, panel_update: () => ({ ok: true, result: { fetched: [], stopped: null, status: { last, failed: {} } } }) });
  await assert.rejects(tacticModeBooksJob({ ctx, signal, day: "2026-12-07" }), /只到 2026-12-04/);
  await tacticsNightJob({ ctx, signal, day: "2026-12-07" });
  await tacticsSideIdle();
  assert.equal(calls.some((c) => c.action === "mode_book"), false);
  assert.match((await bookOf(ctx, m.id)).pending!, /面板还没到今天（2026-12-07）/);
}));

test("夜里补记模拟账本排在后台大活的队里；同一晚又起了一趟回补就等它做完再记，一直等不到照账本自己的规则写明原因", async () => withRoot(async (ctx, root) => {
  fakePython({}, "2026-12-02");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  let queued = true;
  const install = (last: string) => {
    const calls = fakePython({}, last);
    const inner = tacticsDeps.python;
    tacticsDeps.python = async (cx, req, opts) => {
      if (req.action === "mode_book") queued &&= await coordination(root).held(HEAVY_SLOT_HOLD);
      return inner(cx, req, opts);
    };
    return calls;
  };
  const { nightBooksWaitMs, nightBooksMs } = tacticsLimits;
  tacticsLimits.nightBooksWaitMs = 5;
  try {
    let calls = install("2026-12-03");
    let side = await coordination(root).tryHold("tactics/side-backfill");
    const books = tacticBooksTonight({ ctx, signal, day: "2026-12-03" });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(calls.some((c) => c.action === "mode_book"), false, "另一趟回补还在跑：先等着");
    await side!();
    await books;
    assert.deepEqual([(await bookOf(ctx, m.id)).as_of, queued], ["2026-12-03", true]);

    tacticsLimits.nightBooksMs = 0;
    calls = install("2026-12-04");
    side = await coordination(root).tryHold("tactics/side-backfill");
    await assert.rejects(tacticBooksTonight({ ctx, signal, day: "2026-12-04" }), /今天的分钟线、龙虎榜还在取/);
    await side!();
    assert.equal(calls.some((c) => c.action === "mode_book"), false);
    assert.match((await bookOf(ctx, m.id)).pending!, /今天的分钟线、龙虎榜还在取/);
  } finally { Object.assign(tacticsLimits, { nightBooksWaitMs, nightBooksMs }); }
}));

test("当晚数据补齐后重记的那一份才是当时记下的：计划和流水当晚换一次，没变就不动；过了当天、改了规则都不再改写", async () => withRoot(async (ctx, root) => {
  const clock = (iso: string) => mock.timers.setTime(Date.parse(iso));
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-03T17:46:00+08:00") });
  try {
    // bump / code：模拟数据补齐后重算出来的资金和次日候选
    let bump = 0, candidate = "688000";
    const install = (last: string) => {
      fakePython({}, last);
      const inner = tacticsDeps.python;
      tacticsDeps.python = async (c, req, opts) => {
        const r = await inner(c, req, opts);
        if (req.action === "mode_book" && r.ok) {
          for (const s of r.result.steps as Record<string, unknown>[]) s.equity = (s.equity as number) + bump;
          (r.result.sim as { plan: Record<string, unknown> }).plan = { open: true, based_on: (r.result.sim as { as_of: string }).as_of, candidates: [{ code: candidate }] };
        }
        return r;
      };
    };
    install("2026-12-03");
    const t = await newTactic(ctx);
    const m = await newMode(ctx, t.id);
    await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-02", capital: 200000 });
    await tacticModesIdle();
    type Stored = { kept: Record<string, { step: { equity: number }; version: number; recorded_at: string }>; originals: Record<string, { plan: { candidates: { code: string }[] }; version: number; recorded_at: string }> };
    const file = () => JSON.parse(fs.readFileSync(path.join(root, "tactics", "books", `${m.id}.json`), "utf8")) as Stored;
    const seen = (d: string) => { const f = file(); return [f.kept[d]!.step.equity, f.kept[d]!.recorded_at, f.originals[d]!.plan.candidates[0]!.code, f.originals[d]!.recorded_at]; };
    const evening = "2026-12-03T09:46:00.000Z", night = "2026-12-03T13:06:00.000Z";
    assert.deepEqual(seen("2026-12-03"), [200200, evening, "688000", evening]);
    const full = async () => { await act(ctx, { action: "mode_book_refresh", id: m.id, full: true }); await tacticModesIdle(); };

    // 当晚重算、什么都没变：还是傍晚那份，时间不动
    clock("2026-12-03T19:00:00+08:00");
    await full();
    assert.deepEqual(seen("2026-12-03"), [200200, evening, "688000", evening]);

    // 21:06 龙虎榜补齐，流水和候选都变了：换成补齐后的，页面上和现在的账本一致
    clock("2026-12-03T21:06:00+08:00");
    bump = 50; candidate = "688111";
    tacticsDeps.backfill = async () => ({ ok: true, result: { panel: { rederived_since: "2026-12-03" } } });
    await tacticsNightJob({ ctx, signal, day: "2026-12-03" });
    await tacticsSideIdle();
    assert.deepEqual(seen("2026-12-03"), [200250, night, "688111", night]);
    type Got = { steps: { date: string; kept?: string }[]; original: { changed: boolean; matches: boolean } };
    let got = (await act(ctx, { action: "mode_book_get", id: m.id })) as Got;
    assert.deepEqual([got.steps.at(-1)!.kept, got.original.changed, got.original.matches], ["same", false, true]);

    // 过了当天，行情再更正：不改写，页面标出来不一样
    clock("2026-12-04T00:30:00+08:00");
    bump = 90; candidate = "688222";
    await full();
    assert.deepEqual(seen("2026-12-03"), [200250, night, "688111", night]);
    got = (await act(ctx, { action: "mode_book_get", id: m.id })) as Got;
    assert.deepEqual([got.steps.at(-1)!.kept, got.original.changed], ["changed", true]);

    // 第二天收盘后记完，当晚改了规则：留着的还是傍晚按老规则记的那份
    clock("2026-12-04T17:46:00+08:00");
    install("2026-12-04");
    await advanceBook(ctx, m.id);
    const before = seen("2026-12-04");
    clock("2026-12-04T20:00:00+08:00");
    bump = 130; candidate = "688333";
    await act(ctx, { action: "mode_save", id: m.id, base_version: 1, mode: spec(t.id, { name: "首板 + 二板 v2" }) });
    await tacticModesIdle();
    assert.deepEqual([seen("2026-12-04"), file().kept["2026-12-04"]!.version, file().originals["2026-12-04"]!.version], [before, 1, 1]);
  } finally { mock.timers.reset(); }
}));

test("当天的分钟线、龙虎榜还在取：定时记账先不记并写明原因，取完再记", async () => withRoot(async (ctx) => {
  fakePython({}, "2026-12-02");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  const wait = tacticsLimits.jobWaitMs;
  tacticsLimits.jobWaitMs = 20;
  try {
    let finish!: (r: PyReply) => void;
    tacticsDeps.backfill = () => new Promise<PyReply>((resolve) => { finish = resolve; });
    fakePython({}, "2026-12-03");
    assert.match((await tacticsNightJob({ ctx, signal, day: "2026-12-03" })).note!, /夜间补齐(还在补|在排队).*后台接着做完/);
    const calls = fakePython({}, "2026-12-03");
    await assert.rejects(tacticModeBooksJob({ ctx, signal, day: "2026-12-03" }), /今天的分钟线、龙虎榜还在取，取完面板要把今天重算一遍；账本和次日计划等它结束再记/);
    assert.equal(calls.some((c) => c.action === "mode_book"), false);
    assert.match((await bookOf(ctx, m.id)).pending!, /还在取/);
    finish({ ok: true, result: {} });
    await tacticsSideIdle();
    assert.deepEqual(await tacticModeBooksJob({ ctx, signal, day: "2026-12-03" }), { messages: [], note: "「首板 + 二板」账本记到 2026-12-03" });
    assert.equal((await bookOf(ctx, m.id)).pending, null);
  } finally { tacticsLimits.jobWaitMs = wait; }
}));

test("模式里的开仓判定、盘中风控、按持仓条件卖出原样交给 Python 校验并存下；回测按读分钟线的时限给", async () => withRoot(async (ctx) => {
  const calls = fakePython();
  const t = await newTactic(ctx);
  const extra = {
    open_gate: { risk: { low_min: 65, high_max: 35 }, enforce: true },
    risk: [
      { when: "close", conditions: [{ ind: "hold_drawdown_pct", op: ">=", value: 8 }], action: "sell_matched" },
      { when: "intraday", at: 1030, conditions: [{ ind: "acct_day_pnl_pct", op: "<=", value: -2 }], action: "clear_all" },
    ],
  };
  const m = await newMode(ctx, t.id, extra);
  const sent = calls.find((c) => c.action === "mode_validate")!.mode as Record<string, unknown>;
  assert.deepEqual([sent.open_gate, sent.risk], [extra.open_gate, extra.risk]);
  const spec0 = m.view.modes[0]!.versions[0]!.spec as Record<string, unknown>;
  assert.deepEqual([spec0.open_gate, spec0.risk], [extra.open_gate, extra.risk], "存下来的模式里这些字段都在");
  let timeout = 0;
  const inner = tacticsDeps.python;
  tacticsDeps.python = (c, req, opts) => { if (req.action === "mode_run") timeout = opts.timeoutMs; return inner(c, req, opts); };
  await runOnce(ctx, m.id);
  assert.equal(timeout, tacticsLimits.minuteRunTimeoutMs);
  assert.deepEqual((calls.find((c) => c.action === "mode_run")!.mode as Record<string, unknown>).open_gate, extra.open_gate);
}));

test("换一个存储：战法库、回测报告、模式库、账本都进新存储，行为不变，原数据目录下不落数据文件", async () => withRoot(async (ctx, root) => {
  const { setUserStoreBackend, userStore } = await import("../src/user_store.ts");
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "askill-modes-store-"));
  setUserStoreBackend((d) => (path.resolve(d) === path.resolve(root) ? userStore(other) : null));
  try {
    fakePython();
    const t = await newTactic(ctx);
    const tRun = (await act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS })) as { run_id: string };
    await tacticsIdle();
    assert.equal(((await act(ctx, { action: "run_get", run_id: tRun.run_id })) as { status: string }).status, "done");
    const m = await newMode(ctx, t.id);
    const run = await runOnce(ctx, m.id);
    assert.equal(run.status, "done");
    assert.equal(((await act(ctx, { action: "mode_run_samples", run_id: run.run_id })) as { total: number }).total, 2);
    await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-11-23", capital: 300000 });
    await tacticModesIdle();
    assert.equal((await bookOf(ctx, m.id)).as_of, "2026-12-03");
    const v = await view(ctx);
    assert.deepEqual([v.tactics.length, v.tactics[0]!.run_count, v.modes.length, v.modes[0]!.run_count], [1, 1, 1, 1]);
    // 数据都在新存储里（默认实现的路径）
    for (const rel of ["tactics/tactics.json", "tactics/modes.json", `tactics/books/${m.id}.json`, `tactics/runs/${t.id}/${tRun.run_id}.json`, `tactics/mode-runs/${m.id}/${run.run_id}.json`]) {
      assert.ok(fs.existsSync(path.join(other, rel)), rel);
    }
    // 原数据目录下只剩「谁在跑」的锁文件，没有数据
    const left: string[] = [];
    const walk = (dir: string) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else left.push(path.relative(root, p)); } };
    walk(root);
    assert.deepEqual(left.filter((f) => !/\.owner$/.test(f)), []);
    // 删除、彻底删除也作用在新存储上
    await act(ctx, { action: "mode_delete", id: m.id });
    await act(ctx, { action: "mode_purge", id: m.id });
    assert.equal(fs.existsSync(path.join(other, "tactics", "books", `${m.id}.json`)), false);
    assert.equal(fs.existsSync(path.join(other, "tactics", "mode-runs", m.id, `${run.run_id}.json`)), false);
  } finally {
    setUserStoreBackend(null);
    fs.rmSync(other, { recursive: true, force: true });
  }
}));


test("报告只关联同一版本、同一区间与执行成本，重跑不借用旧配置", async () => withRoot(async (ctx) => {
  let tid = "";
  fakePython({
    run: () => ({ ok: true, result: { ...report(), default_hold: 5 } }),
    mode_run: () => ({ ok: true, result: { ...report(), strategies: [{ id: tid, index: 0, version: 1 }] } }),
  });
  tid = (await newTactic(ctx)).id;
  const m = await newMode(ctx, tid);
  await act(ctx, { action: "save", id: tid, base_version: 1, tactic: { ...AST, name: "新版首板" } });
  const individual = async (version: number, slippage_pct: number) => {
    const { run_id } = await act(ctx, { action: "run", tactic_id: tid, version, settings: { ...SETTINGS, slippage_pct } }) as { run_id: string };
    await tacticsIdle();
    return run_id;
  };
  await individual(2, 0.1);
  await individual(1, 0.2);
  const old = await runOnce(ctx, m.id);
  assert.equal(old.links[0]!.run_id, null);
  const right = await individual(1, 0.1);
  const exact = await runOnce(ctx, m.id);
  assert.equal(exact.links[0]!.run_id, right);
  assert.equal(exact.previous?.run_id, old.run_id);
  const diff = await act(ctx, { action: "mode_run", id: m.id, settings: { ...SETTINGS, capital: 500000 } }) as { run_id: string };
  await tacticsIdle();
  const record = await act(ctx, { action: "mode_run_get", run_id: diff.run_id }) as ModeRunRecord;
  assert.equal(record.previous, null);
  await assert.rejects(act(ctx, { action: "mode_run", id: m.id, settings: { ...SETTINGS, execution: "explore" } }), /严格/);
}));

test("示例独立记账，加载只读、锁定规则、重复进入复用结果，复制后不继承记录", async () => withRoot(async ctx => {
  const calls = fakePython();
  const before = await view(ctx);
  assert.equal(before.modes.length, 0);
  assert.deepEqual(EXAMPLES.slice(0, 3).map(m => m.id), ["ice_relay", "rotation", "wujiang_halfway"]);
  const examples = before.examples as (ModeView & { example: { key: string } })[];
  assert.deepEqual(examples.map(m => [m.example.key, m.version, m.name]), EXAMPLES.map(m => [m.id, m.version, m.spec.name]));
  assert.equal(new Set(examples.map(m => m.id)).size, EXAMPLES.length);
  const sample = before.examples![0] as ModeView;
  assert.equal(sample.last_run, null);
  assert.equal(sample.book, null);
  assert.equal(calls.filter(c => c.action === "mode_run").length, 0);
  await act(ctx, { action: "mode_examples_sync", settings: { ...SETTINGS, capital: 800000 } });
  await tacticModesIdle();
  const after = await view(ctx);
  assert.equal(after.examples_error, null);
  assert.equal(after.modes.length, 0);
  for (const item of after.examples as ModeView[]) {
    assert.equal(item.last_run?.status, "done");
    assert.equal(item.last_run?.settings.capital, 200000);
    assert.deepEqual(item.last_run?.settings.range, { months: 12 });
    assert.equal(item.book?.as_of, "2026-12-03");
    const record = await act(ctx, { action: "mode_run_get", run_id: item.last_run!.run_id }) as ModeRunRecord;
    assert.equal(record.report?.statement, report().statement);
    await assert.rejects(act(ctx, { action:"mode_delete", id:item.id }));
    await assert.rejects(act(ctx, { action:"mode_toggle", id:item.id, enabled:false }));
    await assert.rejects(act(ctx, { action:"mode_run", id:item.id, settings:SETTINGS }));
    await assert.rejects(act(ctx, { action:"mode_save", id:item.id, base_version:1, mode:item.versions[0]!.spec }));
  }
  await act(ctx, { action: "mode_examples_sync" });
  await tacticModesIdle();
  assert.equal(calls.filter(c => c.action === "mode_run").length, EXAMPLES.length);
  const copy = await act(ctx, {action:"mode_save", base_version:0, mode:sample.versions[0]!.spec}) as {view:View};
  assert.equal(copy.view.modes.length, 1);
  const own = copy.view.modes[0]!;
  assert.notEqual(own.id, sample.id);
  assert.equal(own.book, null);
  assert.equal(own.run_count, 0);
}));

test("同日更正行情后示例账本重算，首次留存不变，回测已完成但账本落后时单独修复", async () => withRoot(async (ctx, root) => {
  const dir = path.join(root, "tactics", "panel");
  fs.mkdirSync(dir, { recursive: true });
  const publish = (snapshot: string) => fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ snapshot }));
  const sync = async () => { await act(ctx, { action: "mode_examples_sync" }); await tacticModesIdle(); };
  const calls = fakePython();
  publish("first");
  await sync();
  const before = (await view(ctx)).examples![0] as ModeView;
  const bookPath = path.join(root, "tactics", "books", `${before.id}.json`);
  const storePath = path.join(root, "tactics", "modes.json");
  const old = fs.readFileSync(bookPath, "utf8");
  assert.equal(before.book?.snapshot, "first");
  publish("corrected");
  calls.length = 0;
  await sync();
  assert.equal(calls.filter(c => c.action === "mode_run").length, EXAMPLES.length);
  assert.deepEqual(calls.filter(c => c.action === "mode_book").map(c => c.state), EXAMPLES.map(() => null));
  const file = JSON.parse(fs.readFileSync(bookPath, "utf8"));
  assert.equal(file.snapshot, "corrected");
  assert.equal(file.originals["2026-12-03"].snapshot, "first");
  // 模拟报告写完、账本还没刷新时进程退出。
  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  store.books[before.id].snapshot = "first";
  fs.writeFileSync(storePath, JSON.stringify(store));
  fs.writeFileSync(bookPath, old);
  calls.length = 0;
  await sync();
  await sync();
  assert.equal(calls.filter(c => c.action === "mode_run").length, 0);
  assert.deepEqual(calls.filter(c => c.action === "mode_book").map(c => c.state), [null]);
  assert.equal(((await view(ctx)).examples![0] as ModeView).book?.snapshot, "corrected");
}));

test("示例的费率和新建模式的默认值一致；示例设置变了，已有的示例账本按新设置从开始记账日重算", async () => withRoot(async (ctx, root) => {
  const dir = path.join(root, "tactics", "panel");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ snapshot: "s1" }));
  const sync = async () => { await act(ctx, { action: "mode_examples_sync" }); await tacticModesIdle(); };
  const calls = fakePython();
  await sync();
  const example = (await view(ctx)).examples![0] as ModeView & { example: { settings: typeof SETTINGS } };
  // 示例用的佣金、滑点、本金就是新建模式不填时的默认值：复制示例再回测，数字不会因为费率不同对不上
  const defaults = checkModeSettings({ range: { months: 12 } });
  assert.deepEqual([example.example.settings.commission_bps, example.example.settings.slippage_pct, example.example.settings.capital],
    [defaults.commission_bps, defaults.slippage_pct, defaults.capital]);
  assert.deepEqual([example.book?.commission_bps, example.last_run?.settings.commission_bps], [2.5, 2.5]);
  // 上一版按万 1 记的示例账本：摘要和账本文件都还是旧费率
  const storePath = path.join(root, "tactics", "modes.json");
  const bookPath = path.join(root, "tactics", "books", `${example.id}.json`);
  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  store.books[example.id].commission_bps = 1;
  fs.writeFileSync(storePath, JSON.stringify(store));
  const file = JSON.parse(fs.readFileSync(bookPath, "utf8"));
  const first = file.originals["2026-12-03"];
  fs.writeFileSync(bookPath, JSON.stringify({ ...file, commission_bps: 1 }));
  calls.length = 0;
  await sync();
  // 回测没变（同快照、同规则、同设置）不重跑；只有这一本账按新费率从头重算，首次留存的计划不动
  assert.equal(calls.filter(c => c.action === "mode_run").length, 0);
  const redone = calls.filter(c => c.action === "mode_book");
  assert.deepEqual(redone.map(c => [c.commission_bps, c.state]), [[2.5, null]]);
  const after = (await view(ctx)).examples![0] as ModeView;
  assert.deepEqual([after.book?.commission_bps, after.book?.redo_due ?? null, after.book?.error], [2.5, null, null]);
  assert.match(after.book!.reset!.reason, /初始资金、费率或开始记账日变了/);
  const next = JSON.parse(fs.readFileSync(bookPath, "utf8"));
  assert.equal(next.commission_bps, 2.5);
  assert.deepEqual(next.originals["2026-12-03"], first);
  // 再同步一次：已经对上了，不再重算
  calls.length = 0;
  await sync();
  assert.equal(calls.filter(c => c.action === "mode_book").length, 0);
}));

test("乌江多战法示例独立记账，复制保留全部门槛，老副本仍按原战法运行", async () => withRoot(async ctx => {
  const calls = fakePython();
  const oldId = "d12feb96-26d9-8b16-aebe-758d6e1780b6";
  const demos = (await view(ctx)).examples as (ModeView & { example: { key:string; prior_ids?:string[] } })[];
  const demo = demos.find(m => m.example.key === "wujiang_halfway")!;
  assert.equal(demo.version, 2);
  assert.notEqual(demo.id, oldId);
  assert.deepEqual(demo.example.prior_ids, [oldId]);
  assert.deepEqual(demo.refs.map(s=>s.id), ["wujiang_ipo","wujiang_halfway_v2","wujiang_reversal","wujiang_dip","wujiang_leader","wujiang_roll"]);
  const prior = await newMode(ctx, "", {
    name: "新高半路副本", strategies: [{ref:{kind:"preset", id:"wujiang_breakout"}, lot:4}],
  });
  const draft = demo.versions[0]!.spec;
  const copy = await newMode(ctx, "", draft);
  const copied = copy.view.modes.find(m => m.id === copy.id)!;
  assert.equal(copied.version, 1);
  assert.equal(copied.last_run, null);
  assert.equal(copied.book, null);
  const saved = copied.versions[0]!.spec;
  assert.deepEqual(saved.strategies, draft.strategies);
  assert.deepEqual(saved.tiers, draft.tiers);
  await act(ctx, {action:"mode_examples_sync"});
  await tacticModesIdle();
  assert.equal(((await view(ctx)).examples as ModeView[]).find(m=>m.id === demo.id)?.book?.mode_version,2);
  const run = await runOnce(ctx, prior.id);
  assert.equal(run.status,"done");
  const legacy = calls.filter(c=>c.action === "mode_run").at(-1)!.mode as { strategies: {preset:string}[] };
  assert.deepEqual(legacy.strategies.map(s=>s.preset), ["wujiang_breakout"]);
  assert.equal(await bookOf(ctx,copy.id), null);
}));

test("分钟线中间缺日只暂停半路示例，补齐后恢复，例行记账不把缺行情写成零收益", async () => withRoot(async ctx => {
  const first = "2025-10-03", last = "2026-12-03";
  const sessions = weekdaysBetween(null, first, last);
  let minute = sessions.filter(d => d !== "2026-10-15");
  const calls = fakePython({ panel_status: () => ({ ok: true, result: {
    first, last, ready: true, sessions, coverage: { cap: sessions, minute },
  } }) });
  const examples = (v: View) => v.examples as (ModeView & { example: { key: string } })[];
  const halfway = (v: View) => examples(v).find(m => m.example.key === "wujiang_halfway")!;
  const job = () => tacticModeBooksJob({ ctx, signal, day: last });
  await act(ctx, { action: "mode_examples_sync" });
  await tacticModesIdle();
  const partial = await view(ctx);
  assert.equal(partial.panel?.example_history_problem, null);
  assert.match(partial.panel?.example_history_problems?.wujiang_halfway ?? "", /分钟/);
  assert.equal(partial.examples_error, null);
  assert.equal(halfway(partial).last_run, null);
  assert.equal(halfway(partial).book, null);
  assert.equal(calls.filter(c => c.action === "mode_run").length, EXAMPLES.length - 1);
  for (const m of examples(partial).filter(m => m.example.key !== "wujiang_halfway")) assert.equal(m.book?.as_of, last);

  minute = sessions;
  await job();
  const full = await view(ctx);
  assert.deepEqual(full.panel?.example_history_problems, {});
  assert.equal(halfway(full).last_run?.status, "done");
  assert.equal(halfway(full).book?.as_of, last);
  const id = halfway(full).id;
  calls.length = 0;
  minute = [];
  await job();
  const missing = await view(ctx);
  assert.equal(halfway(missing).last_run, null);
  assert.equal(halfway(missing).book, null);
  const daily = examples(missing).find(m => m.example.key === "ice_relay")!;
  const before = calls.length;
  assert.ok((await act(ctx, { action: "mode_book_get", id: daily.id }) as { book: unknown }).book);
  assert.equal(calls.slice(before).some(c => c.action === "panel_status"), false);
  assert.equal((await act(ctx, { action: "mode_book_get", id }) as { book: unknown }).book, null);
  assert.equal((await advanceBook(ctx, id)).status, "off");
  assert.equal(calls.some(c => c.action === "mode_run" || c.action === "mode_book"), false);
  minute = sessions;
  await job();
  const restored = halfway(await view(ctx));
  assert.equal(restored.book?.pending, null);
  assert.equal(restored.last_run?.run_id, halfway(full).last_run?.run_id);
}));

test("只启用系统示例时定时任务也标明等待原因，失败传给调度器，成功重试清除提示", async () => withRoot(async ctx => {
  fakePython();
  await act(ctx, { action: "mode_examples_sync" });
  await tacticModesIdle();
  const j = { ctx, signal, day: "2026-12-03" };
  await assert.rejects(tacticModeBooksJob({ ...j, day: "2026-12-04" }), /面板还没到今天/);
  for (const m of (await view(ctx)).examples as ModeView[]) assert.match(m.book!.pending!, /面板还没到今天/);
  const dir = path.join(ctx.dataRoot, "tactics", "panel");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ snapshot: "new" }));
  fakePython({ mode_book: () => ({ ok: false, error: "记账超时" }) });
  await assert.rejects(tacticModeBooksJob(j), /记账超时/);
  const failed = await view(ctx);
  assert.match(failed.examples_error!, /记账超时/);
  for (const m of failed.examples as ModeView[]) {
    assert.equal(m.book?.as_of, "2026-12-03");
    assert.notEqual(m.book?.snapshot, "new");
  }
  const calls = fakePython();
  assert.match((await tacticModeBooksJob(j)).note!, /账本记到 2026-12-03/);
  assert.equal(calls.some(c => c.action === "mode_run"), false);
  const done = await view(ctx);
  assert.equal(done.examples_error, null);
  for (const m of done.examples as ModeView[]) assert.deepEqual([m.book?.pending, m.book?.error], [null, null]);
}));
