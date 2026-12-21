import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { tacticsAction, tacticsView, tacticsDeps, tacticsIdle, tacticsPanelIdle, tacticsSideIdle, tacticsNightJob, tacticsLimits, type PyReply, type TacticsView } from "../src/finance/tactics.ts";
import {
  BOOK_SCHEMA, BOOK_STEP_DAYS, exampleId, MAX_RUNS_PER_MODE, advanceBook, examples as EXAMPLE_MODES, mutateModes, readModes, checkModeSettings, panelTradingDays, resolveMode, sweepModeTrash, tacticModeBooksJob, tacticModesIdle, weekdaysBetween,
  type BookSummary, type ModeRunRecord, type ModeRunSummary, type ModeView,
} from "../src/finance/tactic_modes.ts";
import { ServiceError, ledgerKinds, listTools, runTool, type ServiceContext } from "../src/service.ts";
import { currentPlugin } from "../src/plugin.ts";
import { FINANCE_SCHEDULE } from "../src/finance/schedule.ts";
import { coordination } from "../src/coordination.ts";
import { appendRecords, readRecords } from "../src/finance/mode_records.ts";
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
  assert.equal(book.reset!.reason, "规则变了，账本已从开始记账日重算（引用的战法改过规则或启停变了）");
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
  assert.deepEqual(got.steps.at(-1), { date: "2026-12-03", equity: 200800, cash: 120000, position_pct: 40, holdings: 1, day_pnl: 100, cap: 6, no_new: false, buys: 1, sells: 0, dividends: 51, next_cap: 6, next_no_new: false, skipped: 2, dividend_count: 1, risk: 0 });
  // 选中那天的完整流水：盘中买入的时刻、没买成的原因、当日分红
  assert.deepEqual((got.step!.buys_list as { at: string }[])[0]!.at, "盘中 09:32");
  assert.deepEqual((got.step!.skipped_list as { status: string }[]).map((x) => x.status), ["no_trigger", "no_minute"]);
  assert.deepEqual(got.step!.dividends_list, [{ code: "603629", cash: 51 }]);
  const back = (await act(ctx, { action: "mode_book_get", id: m.id, date: "2026-11-26" })) as Got;
  assert.deepEqual([back.date, back.sim!.as_of, back.step!.date], ["2026-11-26", "2026-11-26", "2026-11-26"]);
  await assert.rejects(act(ctx, { action: "mode_book_get", id: m.id, date: "2026-11-25" }), code("not_found"));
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

test("龙虎榜、分钟线晚到，面板把记过的日子重算了：账本从开始记账日按补齐后的数据重算；只动了后面日子的不重算", async () => withRoot(async (ctx) => {
  fakePython({}, "2026-12-03");
  const m = await newMode(ctx, (await newTactic(ctx)).id);
  await act(ctx, { action: "mode_toggle", id: m.id, enabled: true, start: "2026-12-01", capital: 200000 });
  await tacticModesIdle();
  assert.equal((await bookOf(ctx, m.id)).as_of, "2026-12-03");
  const side = (since: string) => { tacticsDeps.backfill = async () => ({ ok: true, result: { panel: { rederived_since: since } } }); };

  // 面板补到 12-04 之后重算了 12-04：账本只记到 12-03，不受影响，接着记一天
  side("2026-12-04");
  fakePython({}, "2026-12-04");
  await new Promise((r) => setTimeout(r, 5));
  await tacticsNightJob({ ctx, signal, day: "2026-12-04" });
  let calls = fakePython({}, "2026-12-04");
  await advanceBook(ctx, m.id);
  assert.deepEqual(calls.filter((c) => c.action === "mode_book").map((c) => c.as_of), ["2026-12-04"]);
  assert.equal((await bookOf(ctx, m.id)).reset, null);

  // 当天夜里 21:00 补到了 12-04 的龙虎榜，面板从 12-04 起重算：账本已经记过 12-04，要重算
  side("2026-12-04");
  fakePython({}, "2026-12-04");
  await new Promise((r) => setTimeout(r, 5));
  await tacticsNightJob({ ctx, signal, day: "2026-12-04", manual: true });
  calls = fakePython({}, "2026-12-04");
  await advanceBook(ctx, m.id);
  const redo = calls.filter((c) => c.action === "mode_book");
  assert.deepEqual([redo.map((c) => c.as_of), redo[0]!.state], [["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"], null]);
  assert.equal((await bookOf(ctx, m.id)).reset!.reason, "2026-12-04 起的龙虎榜、分钟线或分红明细是后来才补到的（面板从那天起重算过），账本已从开始记账日按补齐后的数据重算");
  // 重算过一次就不再因为同一条记录重算
  calls = fakePython({}, "2026-12-04");
  await advanceBook(ctx, m.id);
  assert.equal(calls.some((c) => c.action === "mode_book"), false);
}));

test("口径升级那天：17:45 账本记不上；21:00 整条重算、面板补到当天后当晚接着记一次账本（走账本自己的规则）；没做整条重算的夜里不额外记", async () => withRoot(async (ctx) => {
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

  // 没有口径升级的夜里：夜间补齐不额外记账本（17:45 那次照常记）
  calls = fakePython({}, "2026-12-03");
  tacticsDeps.backfill = async () => ({ ok: true, result: {} });
  await tacticsNightJob({ ctx, signal, day: "2026-12-03", manual: true });
  await tacticsSideIdle();
  assert.equal(calls.some((c) => c.action === "mode_book"), false);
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
  assert.deepEqual(EXAMPLES.map(m => m.id), ["rotation", "wujiang_halfway"]);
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

test("内置模式换阵容：下线的冰点首板、情绪轮动第 2 版留下的旧账本和实跑记录不报错、不列出；第 3 版从信号日空仓另起账本", async () => withRoot(async ctx => {
  const calls = fakePython();
  const ice = exampleId("ice_relay", 2), rotV2 = exampleId("rotation", 2);
  const rot = EXAMPLE_MODES.find(m => m.example.key === "rotation")!;
  assert.equal(rot.versions[0]!.version, 3);
  assert.deepEqual(rot.example.prior_ids, [exampleId("rotation", 1), rotV2]);
  assert.ok(!EXAMPLE_MODES.some(m => m.example.key === "ice_relay"));
  // 线上数据目录里留着的旧东西：两个启用中的旧账本（记到上周），第 2 版还有实跑记录
  await mutateModes(ctx, s => {
    for (const id of [ice, rotV2]) s.books[id] = {
      enabled: true, start: "2026-11-02", capital: 200000, commission_bps: 1, slippage_pct: 0.1, enabled_at: "2026-11-02T00:00:00.000Z",
      mode_version: 2, as_of: "2026-11-27", days: 20, equity: 210000, day_pnl: 0, total_pnl: 10000, total_pnl_pct: 5, position_pct: 40,
      holdings: 2, updated_at: null, error: null, pending: null, notes: [], reset: null,
    } as never;
  });
  await appendRecords(ctx, rotV2, [{ kind: "plan", day: "2026-11-27", version: 2, body: { action: "rest" } }]);
  await act(ctx, { action: "mode_examples_sync" });
  await tacticModesIdle();
  const v = await view(ctx);
  assert.equal(v.examples_error, null);
  const listed = (v.examples as (ModeView & { example: { key: string } })[]);
  assert.deepEqual(listed.map(m => m.example.key), ["rotation", "wujiang_halfway"]);
  assert.ok(!listed.some(m => m.id === ice || m.id === rotV2));
  // 第 3 版是新编号、新账本：从面板最近收盘日（信号日）起、20 万空仓开始，不接第 2 版的钱和持仓
  const v3 = listed.find(m => m.example.key === "rotation")!;
  assert.equal(v3.id, rot.id);
  assert.equal(v3.book?.start, "2026-12-03");
  assert.equal(v3.book?.as_of, "2026-12-03");
  const books = calls.filter(c => c.action === "mode_book");
  assert.ok(books.length >= 1 && books.every(c => c.state === null), "新账本不带旧状态");
  assert.equal((await readRecords(ctx, v3.id)).filter(r => r.version !== 3).length, 0);
  // 旧的原样留着、不动
  const store = await readModes(ctx);
  assert.deepEqual([store.books[ice]!.as_of, store.books[rotV2]!.as_of, store.books[rotV2]!.start], ["2026-11-27", "2026-11-27", "2026-11-02"]);
  assert.equal((await readRecords(ctx, rotV2)).length, 1);
  // 例行记账任务跳过旧编号，不报错
  calls.length = 0;
  await tacticModeBooksJob({ ctx, signal, day: "2026-12-03" });
  const after = (await readModes(ctx)).books;
  assert.deepEqual([after[ice]!.as_of, after[ice]!.pending, after[ice]!.error], ["2026-11-27", null, null], "旧编号不记账、不挂等待原因");
  // 点名下线的模式：回 mode_retired
  for (const action of ["mode_book_get", "mode_runs", "mode_toggle"]) {
    await assert.rejects(act(ctx, { action, id: ice }), (e: unknown) => e instanceof ServiceError && e.code === "mode_retired");
  }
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

test("乌江多战法示例独立记账，复制保留全部门槛，老副本仍按原战法运行", async () => withRoot(async ctx => {
  const calls = fakePython();
  const oldId = "d12feb96-26d9-8b16-aebe-758d6e1780b6";
  const demos = (await view(ctx)).examples as (ModeView & { example: { key:string; prior_ids?:string[] } })[];
  const demo = demos.find(m => m.example.key === "wujiang_halfway")!;
  assert.equal(demo.version, 3);
  assert.notEqual(demo.id, oldId);
  // 每升一版换一个编号，以前各版的编号按顺序留着（v1、v2）
  assert.equal(demo.example.prior_ids?.length, 2);
  assert.equal(demo.example.prior_ids?.[0], oldId);
  assert.ok(!demo.example.prior_ids?.includes(demo.id));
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
  assert.equal(((await view(ctx)).examples as ModeView[]).find(m=>m.id === demo.id)?.book?.mode_version,3);
  const run = await runOnce(ctx, prior.id);
  assert.equal(run.status,"done");
  const legacy = calls.filter(c=>c.action === "mode_run").at(-1)!.mode as { strategies: {preset:string}[] };
  assert.deepEqual(legacy.strategies.map(s=>s.preset), ["wujiang_breakout"]);
  assert.equal(await bookOf(ctx,copy.id), null);
}));

test("分钟线中间缺日：半路示例不跑一年回测，但从开始记账日起分钟线齐就照常记实跑；从开始记账日起缺了就停，补齐后恢复，不把缺行情写成零收益", async () => withRoot(async ctx => {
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
  assert.equal(calls.filter(c => c.action === "mode_run").length, EXAMPLES.length - 1, "半路示例不跑一年回测");
  for (const m of examples(partial).filter(m => m.example.key !== "wujiang_halfway")) assert.equal(m.book?.as_of, last);
  // 缺的是 10-15，实跑账本从最近收盘日起记：那天有分钟线，照常建账、记到最近收盘日（旧工作台照旧退回随包存档）
  const live = (await readModes(ctx)).books[halfway(partial).id];
  assert.equal(live?.enabled, true);
  assert.equal(live?.start, last);
  assert.equal(live?.as_of, last);
  assert.equal(live?.pending, null);
  assert.ok((await act(ctx, { action: "mode_book_get", id: halfway(partial).id }) as { book: unknown }).book, "新页面读得到实跑账本");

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
  const daily = examples(missing).find(m => m.example.key === "rotation")!;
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

test("半路示例实跑账本记着记着缺了一天分钟线：停在前一天、写明等哪天，补齐后接着记到最新", async () => withRoot(async ctx => {
  const first = "2025-10-03";
  let last = "2026-12-03";
  let sessions = weekdaysBetween(null, first, last);
  let minute = sessions.filter(d => d !== "2026-10-15");
  fakePython({ panel_status: () => ({ ok: true, result: { first, last, ready: true, sessions, coverage: { cap: sessions, minute } } }) });
  await act(ctx, { action: "mode_examples_sync" });
  await tacticModesIdle();
  const id = EXAMPLE_MODES.find(m => m.example.key === "wujiang_halfway")!.id;
  assert.equal((await readModes(ctx)).books[id]?.as_of, last);
  // 下一个交易日面板到了，但那天的分钟线没取到
  last = "2026-12-04";
  sessions = weekdaysBetween(null, first, last);
  const out = await advanceBook(ctx, id);
  assert.equal(out.status, "off");
  assert.equal(out.note, "2026-12-04 的分钟行情还没取到，实跑账本等补齐后接着记");
  const waiting = (await readModes(ctx)).books[id]!;
  assert.equal(waiting.as_of, "2026-12-03", "停在前一天，不把缺分钟线的那天记成没触发");
  assert.equal(waiting.pending, out.note);
  assert.ok((await act(ctx, { action: "mode_book_get", id }) as { book: unknown }).book, "已经记下的照样能看");
  // 补齐了接着记
  minute = [...minute, "2026-12-04"];
  assert.equal((await advanceBook(ctx, id)).status, "ok");
  const done = (await readModes(ctx)).books[id]!;
  assert.equal(done.as_of, "2026-12-04");
  assert.equal(done.pending, null);
}));

test("只启用内置模式时定时任务也标明等待原因，失败传给调度器，成功重试清除提示", async () => withRoot(async ctx => {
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

test("内置模式一版开始记实跑时是空仓的新账户：账本从面板最近收盘日起记；还没记过的老账本改到那天重来，已经在记的不动", async () => withRoot(async (ctx) => {
  const calls = fakePython();
  const site = ctx;
  const [a, b] = EXAMPLE_MODES;
  // b：上线前就有一本从 20 个交易日前倒推的老账本，这一版还没有实跑记录
  await mutateModes(site, (s) => {
    s.books[b!.id] = { enabled: true, start: "2026-11-05", capital: 200000, commission_bps: 2.5, slippage_pct: 0.1, enabled_at: "2026-11-05T09:00:00.000Z",
      mode_version: null, as_of: "2026-12-03", days: 20, equity: 236000, day_pnl: null, total_pnl: null, total_pnl_pct: null, position_pct: null, holdings: null,
      updated_at: null, error: null, pending: null, notes: [], reset: null };
  });
  await act(ctx, { action: "mode_examples_sync" });
  await tacticModesIdle();
  const books = (await readModes(site)).books;
  for (const m of [a!, b!]) {
    assert.equal(books[m.id]?.start, "2026-12-03", `${m.versions[0]!.name}：开始记账日 = 面板最近收盘日`);
    const steps = calls.filter((c) => c.action === "mode_book" && (c.mode as { name?: string }).name === m.versions[0]!.spec.name);
    assert.ok(steps.length > 0);
    assert.deepEqual([...new Set(steps.map((c) => c.start))], ["2026-12-03"], "不从更早倒推");
    assert.equal(steps.at(-1)!.state, null, "空仓的新账户，不接老账本的状态");
    const plans = (await readRecords(site, m.id)).filter((r) => r.kind === "plan");
    assert.deepEqual(plans.map((r) => r.day), ["2026-12-03"], "第一条就是开始记账那天的计划");
  }
  // 已经在记的：面板往后走、再同步，开始日不动
  fakePython({}, "2026-12-04");
  await act(ctx, { action: "mode_examples_sync" });
  await tacticModesIdle();
  assert.equal((await readModes(site)).books[a!.id]?.start, "2026-12-03", "在记的账本不拨回去");
  assert.deepEqual((await readRecords(site, a!.id)).filter((r) => r.kind === "plan").map((r) => r.day), ["2026-12-03", "2026-12-04"]);
}));
