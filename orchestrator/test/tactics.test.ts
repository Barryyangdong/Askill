import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { spawn, spawnSync } from "node:child_process";
import {
  py, tacticsAction, tacticsView, tacticsDeps, tacticsIdle, tacticsPanelIdle, tacticsPanelJob, tacticsSideIdle, tacticsNightJob, tacticsHeavyJob, tacticsPreJob, localCatchUp, checkSettings, sweepTacticTrash, tacticsLimits,
  runTimeoutFor, summarizeSide, usesMinute, panelRederives, exampleHistoryProblem,
  MAX_RUNS_PER_TACTIC, MINUTE_RUN_TIMEOUT_MS, RUN_TIMEOUT_MS, TRASH_DAYS, type PyReply, type RunRecord, type RunSummary, type TacticsView,
} from "../src/finance/tactics.ts";
import { csvField, digestOf, modeSampleSpec, pageSamples, parseQuery, samplesCsv, shortStatus, sortRows, tacticSampleSpec } from "../src/finance/tactic_samples.ts";
import { ServiceError, ledgerKinds, listTools, runTool, type ServiceContext } from "../src/service.ts";
import { currentPlugin } from "../src/plugin.ts";
import { FINANCE_SCHEDULE } from "../src/finance/schedule.ts";
import { coordination, setCoordinationBackend } from "../src/coordination.ts";
import { coordFiles, useMemoryCoordination } from "./helpers/memory_coordination.ts";
import { HEAVY_SLOT_HOLD, heavySlotPoll } from "../src/finance/heavy_slot.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const signal = new AbortController().signal;
const SETTINGS = { range: { months: 3 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 };
const AST = { name: "首板试验", scope: "stock", stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }] } };

type Handler = (req: Record<string, unknown>) => PyReply | Promise<PyReply>;
const STATS = { n: 143, win_rate: 48.25, profit_loss_ratio: 1.31, avg_return: 0.42, max_gain: 21.4, max_loss: -12.7, low_sample: false };
const report = (n = 143) => ({
  header: { ran_at: "2026-12-03T19:02:11+08:00", data_as_of: "2026-12-02", range: { requested_start: "2026-09-01", requested_end: "2026-12-02", start: "2026-09-03", end: "2026-12-02" }, trading_days: 60 },
  default_hold: 5, stats: { ...STATS, n }, rules_text: ["【选股范围】独立个股"], samples: [{ code: "600000" }],
});

/** Python 的替身：按 action 回话；没给的 action 走默认（校验通过、目录为空、面板有数） */
function fakePython(over: Record<string, Handler> = {}, last = "2026-12-02"): Record<string, unknown>[] {
  const calls: Record<string, unknown>[] = [];
  const base: Record<string, Handler> = {
    indicators: () => ({ ok: true, result: { indicators: [{ id: "zt" }], not_in_phase1: [{ name: "量比" }], note: "" } }),
    presets: () => ({ ok: true, result: { note: "示例参数，非推荐", presets: [{ id: "first_board", note: "示例", description: "首板", tactic: { ...AST, name: "首板" }, valid: true, rules_text: ["【选股范围】独立个股"] }] } }),
    panel_status: () => ({ ok: true, result: { empty: false, first: "2026-08-20", last, days: 68 } }),
    validate: (req) => ({ ok: true, result: { valid: true, errors: [], rules: [{ section: "选股范围", text: "独立个股" }], rules_text: ["【选股范围】独立个股"], tactic: { ...(req.tactic as object), default_hold: 10 } } }),
    run: () => ({ ok: true, result: report() }),
    panel_update: () => ({ ok: true, result: { fetched: ["2026-12-03"], stopped: null, status: { last: "2026-12-03", failed: {} } } }),
  };
  tacticsDeps.python = async (_ctx, req) => { calls.push(req); return (over[String(req.action)] ?? base[String(req.action)]!)(req); };
  return calls;
}

/** `backfill daily` 一切顺利时的返回（契约第 12 节；prepanel、nightly 只有其中几项） */
const SIDE_OK = {
  calendar: { through: "2026-12-31" }, themes: { skipped: "今天已有快照" }, lhb: { fetched: 0, stopped: null, pending: [], days: 487 },
  minute: { fetched: 0, stopped: null, left: 0, days: 487 }, capital: { fetched: 0, failed: 0, new: 0, ex: 0, full: 0, changed_ex: {} }, panel: { rederived_since: null },
};
/** 旁路回补的替身：记下每次的参数；不给 handler 就一切顺利 */
function fakeBackfill(handler: (args: string[]) => PyReply | Promise<PyReply> = () => ({ ok: true, result: SIDE_OK })): string[][] {
  const calls: string[][] = [];
  tacticsDeps.backfill = async (_ctx, args) => { calls.push(args); return handler(args); };
  return calls;
}

async function withRoot(fn: (ctx: ServiceContext, root: string) => Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-tactics-"));
  const original = tacticsDeps.python;
  const originalBackfill = tacticsDeps.backfill;
  fakeBackfill();   // 默认不真去联网回补
  try { await fn({ dataRoot: root, repoRoot: REPO, python: "python3", node: process.execPath }, root); }
  finally {
    await tacticsIdle(); await tacticsPanelIdle(); await tacticsSideIdle();
    tacticsDeps.python = original;
    tacticsDeps.backfill = originalBackfill;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const act = (ctx: ServiceContext, body: Record<string, unknown>) => tacticsAction(ctx, body, signal);
const create = async (ctx: ServiceContext, tactic: Record<string, unknown> = AST) => (await act(ctx, { action: "save", base_version: 0, tactic })) as { ok: true; id: string; version: number; view: TacticsView };
const runOnce = async (ctx: ServiceContext, target: Record<string, unknown>) => {
  const started = (await act(ctx, { action: "run", ...target, settings: SETTINGS })) as { run_id: string; status: string };
  await tacticsIdle();
  return (await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord;
};
const code = (c: string) => (e: unknown) => e instanceof ServiceError && e.code === c;

test("校验没通过：逐条错误原样透传，什么都不落盘", async () => withRoot(async (ctx, root) => {
  const errors = [
    { path: "stock.items[0].op", message: "「收盘涨停」不支持比较符 '>='，可用：is" },
    { path: "stock.items[1].param", message: "「近 N 日涨幅」要填参数 N（2 到 60）" },
  ];
  fakePython({ validate: () => ({ ok: true, result: { valid: false, errors, rules: [], rules_text: [] } }) });
  assert.deepEqual(await act(ctx, { action: "save", base_version: 0, tactic: AST }), { ok: false, errors });
  assert.equal(fs.existsSync(path.join(root, "tactics", "tactics.json")), false);
  assert.equal((await tacticsView(ctx)).tactics.length, 0);
}));

test("校验进程没跑成：报错并说明没有保存，不当成通过", async () => withRoot(async (ctx, root) => {
  fakePython({ validate: () => ({ ok: false, error: "进程退出码 1：ModuleNotFoundError" }) });
  await assert.rejects(act(ctx, { action: "save", base_version: 0, tactic: AST }), (e: unknown) => code("tactics_unavailable")(e) && /没有保存.*ModuleNotFoundError/.test((e as Error).message));
  assert.equal(fs.existsSync(path.join(root, "tactics", "tactics.json")), false);
}));

test("保存即新版本：版本只追加，过期的 base_version 被拒", async () => withRoot(async (ctx) => {
  fakePython();
  const first = await create(ctx);
  assert.equal(first.version, 1);
  const second = (await act(ctx, { action: "save", id: first.id, base_version: 1, tactic: { ...AST, name: "首板试验 改" } })) as typeof first;
  assert.equal(second.version, 2);
  const mine = second.view.tactics[0]!;
  assert.deepEqual(mine.versions.map((v) => [v.version, v.name]), [[1, "首板试验"], [2, "首板试验 改"]]);
  assert.equal(mine.name, "首板试验 改");
  assert.equal((mine.versions[1]!.tactic as { default_hold?: number }).default_hold, 10, "存的是 Python 补完默认值后的规则");
  assert.deepEqual(mine.versions[1]!.rules_text, ["【选股范围】独立个股"]);
  assert.equal(mine.last_run, null);
  // 另一个页面还拿着第 1 版在改：不能盖掉第 2 版
  await assert.rejects(act(ctx, { action: "save", id: first.id, base_version: 1, tactic: AST }), code("tactic_conflict"));
  await assert.rejects(act(ctx, { action: "save", id: "00000000-0000-4000-8000-000000000000", base_version: 0, tactic: AST }), /不在了/);
  assert.equal((await tacticsView(ctx)).tactics[0]!.versions.length, 2);
}));

test("排序、启停、删除、预设另存", async () => withRoot(async (ctx, root) => {
  fakePython();
  const a = await create(ctx, { ...AST, name: "甲" });
  const b = await create(ctx, { ...AST, name: "乙" });
  const cloned = (await act(ctx, { action: "clone_preset", preset: "first_board" })) as typeof a;
  assert.deepEqual(cloned.view.tactics.map((t) => [t.name, t.from_preset, t.enabled]), [["甲", null, true], ["乙", null, true], ["首板", "first_board", true]]);
  await assert.rejects(act(ctx, { action: "clone_preset", preset: "no_such" }), /预设战法不存在/);

  const reordered = (await act(ctx, { action: "reorder", ids: [cloned.id, a.id, b.id] })) as { view: TacticsView };
  assert.deepEqual(reordered.view.tactics.map((t) => t.name), ["首板", "甲", "乙"]);
  await assert.rejects(act(ctx, { action: "reorder", ids: [a.id, b.id] }), /刷新后再排/);
  await assert.rejects(act(ctx, { action: "reorder", ids: [a.id, a.id, b.id] }), /刷新后再排/);

  const off = (await act(ctx, { action: "toggle", id: a.id, enabled: false })) as { view: TacticsView };
  assert.equal(off.view.tactics.find((t) => t.id === a.id)!.enabled, false);

  const done = await runOnce(ctx, { tactic_id: a.id });
  assert.equal(fs.existsSync(path.join(root, "tactics", "runs", a.id, `${done.run_id}.json`)), true);
  const removed = (await act(ctx, { action: "delete", id: a.id })) as { view: TacticsView };
  assert.deepEqual(removed.view.tactics.map((t) => t.name), ["首板", "乙"]);
  await assert.rejects(act(ctx, { action: "run_get", run_id: done.run_id }), (e: unknown) => code("not_found")(e) && /在回收区/.test((e as Error).message));
  await assert.rejects(act(ctx, { action: "nope" }), /不支持/);
}));

test("删除是进回收区：30 天内原样恢复（版本、启停、回测记录都回来），到期或彻底删除才真的删", async () => withRoot(async (ctx, root) => {
  fakePython();
  const a = await create(ctx, { ...AST, name: "甲" });
  await act(ctx, { action: "save", id: a.id, base_version: 1, tactic: { ...AST, name: "甲二" } });
  await act(ctx, { action: "toggle", id: a.id, enabled: false });
  const b = await create(ctx, { ...AST, name: "乙" });
  const done = await runOnce(ctx, { tactic_id: a.id });
  const dir = path.join(root, "tactics", "runs", a.id);

  const removed = (await act(ctx, { action: "delete", id: a.id })) as { view: TacticsView };
  assert.deepEqual(removed.view.tactics.map((t) => t.name), ["乙"]);
  const item = removed.view.trash.tactics[0]!;
  assert.deepEqual([removed.view.trash.days, item.id, item.name, item.version, item.run_count], [30, a.id, "甲二", 2, 1]);
  assert.equal(Date.parse(item.purge_at) - Date.parse(item.deleted_at), TRASH_DAYS * 86_400_000);
  assert.equal(fs.existsSync(path.join(dir, `${done.run_id}.json`)), true, "回测报告留在原处，跟着战法一起等");
  await assert.rejects(act(ctx, { action: "run", tactic_id: a.id, settings: SETTINGS }), /已经不在了/);
  await assert.rejects(act(ctx, { action: "delete", id: a.id }), /已经不在了/);

  const back = (await act(ctx, { action: "restore", id: a.id })) as { view: TacticsView };
  const restored = back.view.tactics.find((t) => t.id === a.id)!;
  assert.deepEqual([back.view.tactics.map((t) => t.name), restored.version, restored.enabled, restored.run_count, restored.last_run!.run_id], [["乙", "甲二"], 2, false, 1, done.run_id]);
  assert.deepEqual(back.view.trash.tactics, []);
  assert.equal(((await act(ctx, { action: "run_get", run_id: done.run_id })) as RunRecord).status, "done");
  await assert.rejects(act(ctx, { action: "restore", id: a.id }), /回收区里没有/);

  // 到期：差一秒不清，过了才清；清的时候报告文件一起删
  await act(ctx, { action: "delete", id: a.id });
  const deletedAt = Date.parse((await tacticsView(ctx)).trash.tactics[0]!.deleted_at);
  assert.deepEqual(await sweepTacticTrash(ctx, deletedAt + TRASH_DAYS * 86_400_000 - 1000), []);
  assert.equal((await tacticsView(ctx)).trash.tactics.length, 1);
  assert.deepEqual(await sweepTacticTrash(ctx, deletedAt + TRASH_DAYS * 86_400_000), [a.id]);
  assert.equal(fs.existsSync(dir), false, "到期清理：回测记录跟着一起删");
  assert.deepEqual((await tacticsView(ctx)).trash.tactics, []);
  await assert.rejects(act(ctx, { action: "run_get", run_id: done.run_id }), code("not_found"));

  // 彻底删除：不等到期
  const run2 = await runOnce(ctx, { tactic_id: b.id });
  await act(ctx, { action: "delete", id: b.id });
  await assert.rejects(act(ctx, { action: "purge", id: a.id }), /回收区里没有/);
  const purged = (await act(ctx, { action: "purge", id: b.id })) as { view: TacticsView };
  assert.deepEqual([purged.view.tactics, purged.view.trash.tactics], [[], []]);
  assert.equal(fs.existsSync(path.join(root, "tactics", "runs", b.id, `${run2.run_id}.json`)), false);
  // 老数据没有 trash 字段照样能读
  fs.writeFileSync(path.join(root, "tactics", "tactics.json"), JSON.stringify({ schema: 1, tactics: [], runs: {} }));
  assert.deepEqual((await tacticsView(ctx)).trash.tactics, []);
}));

test("取消回测：停掉进程，记成已取消，没有统计和报告；跑完的不受影响；对比上一次不拿它来比", async () => withRoot(async (ctx, root) => {
  let aborted = 0;
  let hang = true;
  fakePython({ run: (req) => hang ? new Promise<PyReply>((resolve) => {
    const sig = (req as { __signal?: AbortSignal }).__signal!;
    sig.addEventListener("abort", () => { aborted++; resolve({ ok: false, error: "已取消" }); });
  }) : { ok: true, result: report(9) } });
  // 替身拿不到取消信号：包一层把它塞进请求里
  const inner = tacticsDeps.python;
  tacticsDeps.python = (c, req, opts) => inner(c, { ...req, __signal: opts.signal }, opts);
  const t = await create(ctx);
  hang = false;
  const first = await runOnce(ctx, { tactic_id: t.id });
  hang = true;
  const started = (await act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS })) as { run_id: string };
  const out = (await act(ctx, { action: "run_cancel", run_id: started.run_id })) as { cancelled: boolean; stopped: boolean; status: string; view: TacticsView };
  assert.deepEqual([out.cancelled, out.stopped, out.status, aborted], [true, true, "cancelled", 1]);
  assert.deepEqual([out.view.running.length, out.view.tactics[0]!.last_run!.status], [0, "cancelled"]);
  const record = (await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord;
  assert.deepEqual([record.status, record.report, record.stats, record.error, record.refused], ["cancelled", null, null, null, null]);
  assert.ok(record.finished_at);
  assert.equal(await coordination(root).getFlag(`tactics/cancel/${t.id}/${started.run_id}`), null, "取消标记用完就删");
  // 再取消一次、取消已经跑完的：照实回现在的状态，不改记录
  assert.deepEqual(await act(ctx, { action: "run_cancel", run_id: started.run_id }).then((r) => [(r as typeof out).cancelled, (r as typeof out).stopped]), [true, false]);
  assert.deepEqual(await act(ctx, { action: "run_cancel", run_id: first.run_id }).then((r) => [(r as typeof out).cancelled, (r as typeof out).status]), [false, "done"]);
  await assert.rejects(act(ctx, { action: "run_cancel", run_id: "20260101-000000-abcdef" }), code("not_found"));
  // 取消之后槽位和这条战法的锁都放了：马上能再跑；上一次指向更早那次跑完的
  hang = false;
  const again = await runOnce(ctx, { tactic_id: t.id });
  assert.deepEqual([again.status, again.previous!.run_id], ["done", first.run_id]);
}));

test("别的进程放的取消记号：跑回测的这个进程自己看到并停下", async () => withRoot(async (ctx, root) => {
  const old = tacticsLimits.cancelCheckMs;
  tacticsLimits.cancelCheckMs = 20;
  try {
    const inner0 = fakePython({ run: (req) => new Promise<PyReply>((resolve) => { (req as { __signal?: AbortSignal }).__signal!.addEventListener("abort", () => resolve({ ok: false, error: "已取消" })); }) });
    void inner0;
    const inner = tacticsDeps.python;
    tacticsDeps.python = (c, req, opts) => inner(c, { ...req, __signal: opts.signal }, opts);
    const t = await create(ctx);
    const started = (await act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS })) as { run_id: string };
    // 不经过本进程的取消开关，只放标记（另一个进程点取消时就是这样）
    await coordination(root).setFlag(`tactics/cancel/${t.id}/${started.run_id}`, "x");
    await tacticsIdle();
    assert.equal(((await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord).status, "cancelled");
  } finally { tacticsLimits.cancelCheckMs = old; }
}));

test("占位换成别的实现：回测占位、全局名额、取消标记、面板与旁路回补照样起作用，数据目录下不落占位文件", async () => withRoot(async (ctx, root) => {
  const mem = useMemoryCoordination();
  const old = tacticsLimits.cancelCheckMs;
  tacticsLimits.cancelCheckMs = 20;
  try {
    fakePython({ run: (req) => new Promise<PyReply>((resolve) => { (req as { __signal?: AbortSignal }).__signal!.addEventListener("abort", () => resolve({ ok: false, error: "已取消" })); }) });
    const inner = tacticsDeps.python;
    tacticsDeps.python = (c, req, opts) => inner(c, { ...req, __signal: opts.signal }, opts);
    const t = await create(ctx);
    const r = path.resolve(root);
    const started = (await act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS })) as { run_id: string };
    assert.deepEqual([...mem.holds.keys()].sort(), [`${r}|tactics/run-slot`, `${r}|tactics/run/${t.id}`]);
    await assert.rejects(act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS }), code("tactic_busy"));
    assert.equal((await tacticsView(ctx)).running.length, 1, "占着就是在跑");
    // 别的进程放的取消标记
    await coordination(root).setFlag(`tactics/cancel/${t.id}/${started.run_id}`);
    await tacticsIdle();
    assert.equal(((await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord).status, "cancelled");
    assert.deepEqual([mem.holds.size, mem.flags.size], [0, 0], "跑完占位都还了、标记清了");
    // 名额被别处占满
    const others = [await coordination(root).tryHold("tactics/run-slot", { limit: 2 }), await coordination(root).tryHold("tactics/run-slot", { limit: 2 })];
    await assert.rejects(act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS }), (e: unknown) => code("tactic_busy")(e) && /已经有 2 个回测在跑/.test((e as Error).message));
    for (const o of others) await o!();
    // 面板更新、旁路回补被别处占着
    const panel = await coordination(root).tryHold("tactics/panel-update");
    assert.match((await tacticsPanelJob({ ctx, signal })).note ?? "", /面板正在更新/);
    await panel!();
    const side = await coordination(root).tryHold("tactics/side-backfill");
    await assert.rejects(tacticsPanelJob({ ctx, signal }), /旁路数据还在补/);
    await side!();
    assert.deepEqual(coordFiles(root), []);
  } finally { tacticsLimits.cancelCheckMs = old; mem.restore(); }
}));

const PYTHON = [path.join(REPO, ".venv", "bin", "python"), "python3"].find((p) => spawnSync(p, ["-c", "pass"]).status === 0);
function pythonRepo(root: string, script: string[]): string {
  const repo = path.join(root, "fake-repo");
  fs.mkdirSync(path.join(repo, "backtest", "tactics"), { recursive: true });
  fs.writeFileSync(path.join(repo, "backtest", "__init__.py"), "");
  fs.writeFileSync(path.join(repo, "backtest", "tactics", "__init__.py"), "");
  fs.writeFileSync(path.join(repo, "backtest", "tactics", "cli.py"), script.join("\n"));
  return repo;
}

test("单战法回测允许较大报告，超出上限整份拒绝，其他命令不扩容", { skip: !PYTHON }, async () => withRoot(async (base, root) => {
  const repoRoot = pythonRepo(root, [
    "import json, sys",
    "req = json.load(sys.stdin)",
    "print(json.dumps({'ok': True, 'result': {'text': 'x' * req['size']}}))",
  ]);
  const invoke = (action: string, size: number) =>
    py({ ...base, repoRoot, python: PYTHON! }, { action, size }, { timeoutMs: 60_000 });
  const old = { ...tacticsLimits };
  assert.deepEqual([old.pythonOutputMiB, old.singleTacticOutputMiB], [64, 96]);
  try {
    tacticsLimits.pythonOutputMiB = 1;
    tacticsLimits.singleTacticOutputMiB = 2;
    const bytes = 1_200_000;
    const ok = await invoke("run", bytes);
    assert.ok(ok.ok);
    assert.equal(String(ok.result.text).length, bytes);
    assert.deepEqual(await invoke("mode_run", bytes), { ok: false, error: "输出太大，已停止" });
    const over = await invoke("run", bytes * 2);
    assert.ok(!over.ok && "error" in over);
    assert.match(over.error, /超过 2 MiB.*缩短区间/);
  } finally { Object.assign(tacticsLimits, old); }
}));

/** 一个真的、会一直睡下去的 Python 进程当回测：校验和读状态照常回话，`run` / `mode_run` 记下自己的 pid 然后睡 */
function sleepyRepo(root: string): string {
  return pythonRepo(root, [
    "import json, os, sys, time",
    "req = json.load(sys.stdin)",
    "a = req.get('action')",
    "if a in ('run', 'mode_run'):",
    "    open(os.path.join(os.environ['VRA_DATA_ROOT'], 'fake.pid'), 'w').write(str(os.getpid()))",
    "    time.sleep(120)",
    "    print(json.dumps({'ok': True, 'result': {}}))",
    "elif a == 'validate':",
    "    print(json.dumps({'ok': True, 'result': {'valid': True, 'errors': [], 'rules': [], 'rules_text': [], 'tactic': req['tactic']}}))",
    "else:",
    "    print(json.dumps({'ok': True, 'result': {'empty': False, 'first': '2026-08-20', 'last': '2026-12-02', 'days': 68, 'indicators': [], 'presets': [], 'note': ''}}))",
  ]);
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitFor<T>(read: () => T | null | undefined | false, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = read();
    if (v) return v;
    if (Date.now() > deadline) throw new Error("等太久了");
    await new Promise((r) => setTimeout(r, 25));
  }
}

test("真进程：取消把 Python 杀掉、记成已取消；超时把它杀掉、记成失败并写明超了多久", { skip: !PYTHON || process.platform === "win32" ? "没有可用的 python" : false }, async () => withRoot(async (base, root) => {
  const ctx = { ...base, repoRoot: sleepyRepo(root), python: PYTHON! };
  const pidFile = path.join(root, "fake.pid");
  const t = await create(ctx);

  const started = (await act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS })) as { run_id: string };
  const pid = Number(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8")));
  assert.equal(alive(pid), true);
  const out = (await act(ctx, { action: "run_cancel", run_id: started.run_id })) as { cancelled: boolean; stopped: boolean };
  assert.deepEqual([out.cancelled, out.stopped], [true, true]);
  assert.equal(alive(pid), false, "Python 进程已经没了");
  const record = (await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord;
  assert.deepEqual([record.status, record.report, record.stats], ["cancelled", null, null]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "tactics", "runs", t.id, `${started.run_id}.json`), "utf8")).status, "cancelled");

  fs.rmSync(pidFile);
  const old = tacticsLimits.runTimeoutMs;
  tacticsLimits.runTimeoutMs = 1500;
  try {
    const slow = (await act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS })) as { run_id: string };
    const pid2 = Number(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8")));
    await tacticsIdle();
    assert.equal(alive(pid2), false, "超时的进程也被杀掉");
    const timed = (await act(ctx, { action: "run_get", run_id: slow.run_id })) as RunRecord;
    assert.deepEqual([timed.status, timed.report], ["failed", null]);
    assert.match(timed.error!, /超过 2 秒没跑完，已停止/);
  } finally { tacticsLimits.runTimeoutMs = old; }
}));

test("全局并发跨进程也成立：别的进程占满两个槽位时这里起不了回测，它一退出就能起", { skip: process.platform === "win32" ? "只在 POSIX 上测" : false }, async () => withRoot(async (ctx, root) => {
  fakePython();
  const t = await create(ctx);
  const coordModule = path.join(REPO, "orchestrator", "src", "coordination.ts");
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { coordination } from ${JSON.stringify(coordModule)};
    const c = coordination(${JSON.stringify(root)});
    const held = [await c.tryHold("tactics/run-slot", { limit: 2 }), await c.tryHold("tactics/run-slot", { limit: 2 })];
    console.log(held.every(Boolean) ? "held" : "failed");
    setInterval(() => {}, 1000);
  `], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    const said = await new Promise<string>((resolve) => child.stdout.once("data", (d: Buffer) => resolve(d.toString().trim())));
    assert.equal(said, "held");
    await assert.rejects(act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS }), (e: unknown) => code("tactic_busy")(e) && /已经有 2 个回测在跑/.test((e as Error).message));
    assert.equal((await tacticsView(ctx)).tactics[0]!.last_run, null, "被拒的不留记录，这条战法的锁也放了");
  } finally {
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
  }
  // 那个进程被强杀：内核立即放锁，不用等超时
  assert.equal((await runOnce(ctx, { tactic_id: t.id })).status, "done");
}));

const SAMPLES = [
  { event_date: "2026-11-03", code: "600001", name: "甲", status: "counted", status_label: "计入统计", buy_date: "2026-11-04", buy_price: 10, sell_date: "2026-11-06", sell_price: 11, exit_reason: "到期", return_pct: 9.5, excess_pct: 8, holding: false, float_return_pct: null, tiers: { "3": { status: "done", return_pct: 9.5 }, "5": { status: "holding", return_pct: null } } },
  { event_date: "2026-11-04", code: "600002", name: "=乙,\"丙\"", status: "holding", status_label: "还在持有", buy_date: "2026-11-05", buy_price: 20, sell_date: null, sell_price: null, exit_reason: null, return_pct: null, excess_pct: null, holding: true, float_return_pct: -3.2, tiers: { "3": { status: "ex_right", return_pct: null } } },
  { event_date: "2026-11-05", code: "600003", name: "丁", status: "limit_open", status_label: "开盘涨停买不进", buy_date: null, buy_price: null, sell_date: null, sell_price: null, exit_reason: null, return_pct: null, excess_pct: null, holding: false, float_return_pct: null },
  { event_date: "2026-11-06", code: "600004", name: "戊", status: "counted", status_label: "计入统计", buy_date: "2026-11-07", buy_price: 5, sell_date: "2026-11-10", sell_price: 4.5, exit_reason: "止损", return_pct: -10.4, excess_pct: -9, holding: false, float_return_pct: null, tiers: {} },
];

test("样本明细在服务端筛选、排序、分页；CSV 一次生成；首屏可以不带明细", async () => withRoot(async (ctx) => {
  const many = Array.from({ length: 120 }, (_, i) => ({ ...SAMPLES[i % 4]!, code: String(600000 + i) }));
  let samples: unknown[] = SAMPLES;
  fakePython({ run: () => ({ ok: true, result: { ...report(4), tiers: [{ hold_days: 3 }, { hold_days: 5 }], samples } }) });
  const t = await create(ctx);
  const done = await runOnce(ctx, { tactic_id: t.id });
  const brief = (await act(ctx, { action: "run_get", run_id: done.run_id, samples: false })) as RunRecord;
  assert.deepEqual([(brief.report as { samples: unknown[] }).samples, brief.samples_omitted, brief.samples_total], [[], true, 4]);
  assert.deepEqual([done.samples_omitted, done.samples_total], [false, 4]);

  type Page = ReturnType<typeof pageSamples>;
  const page = (body: Record<string, unknown>) => act(ctx, { action: "run_samples", run_id: done.run_id, ...body }) as Promise<Page>;
  const all = await page({});
  assert.deepEqual([all.total_all, all.total, all.page, all.pages, all.from, all.to, all.rows.length], [4, 4, 1, 1, 1, 4, 4]);
  assert.deepEqual(all.counts, [{ key: "counted", label: "计入统计", count: 2 }, { key: "holding", label: "还在持有", count: 1 }, { key: "limit_open", label: "开盘涨停买不进", count: 1 }]);
  // 收益：还在持有的按浮动收益排；没有数的不论升降都在最后
  assert.deepEqual((await page({ sort: { key: "return", dir: "desc" } })).rows.map((r) => r.code), ["600001", "600002", "600004", "600003"]);
  assert.deepEqual((await page({ sort: { key: "return", dir: "asc" } })).rows.map((r) => r.code), ["600004", "600002", "600001", "600003"]);
  const counted = await page({ filter: "counted", sort: { key: "event_date", dir: "desc" } });
  assert.deepEqual([counted.total, counted.total_all, counted.rows.map((r) => r.code)], [2, 4, ["600004", "600001"]]);
  assert.deepEqual((await page({ filter: "halted" })).rows, []);
  for (const bad of [{ sort: { key: "name", dir: "asc" } }, { sort: { key: "return", dir: "up" } }, { page: 0 }, { size: 5 }, { size: 500 }, { filter: "a b" }]) {
    await assert.rejects(page(bad), code("bad_request"), JSON.stringify(bad));
  }

  const csv = (await act(ctx, { action: "run_csv", run_id: done.run_id, filter: "all", sort: { key: "code", dir: "asc" } })) as { filename: string; csv: string; rows: number };
  assert.equal(csv.filename, `首板试验_v1_${done.run_id}.csv`);
  assert.equal(csv.rows, 4);
  const lines = csv.csv.split("\r\n");
  assert.equal(lines[0], "\uFEFF事件日,代码,名称,题材,去向,买入日,买入时间,触发的买点组,买入价,卖出日,卖出价,卖出原因,收益%,超额%,浮动收益%,3 日档收益%,5 日档收益%");
  assert.equal(lines[1], "2026-11-03,600001,甲,,计入统计,2026-11-04,,,10,2026-11-06,11,到期,9.5,8,,9.5,还在持有");
  assert.equal(lines[2], `2026-11-04,600002,"'=乙,""丙""",,还在持有,2026-11-05,,,20,,,,,,-3.2,除权剔除,`, "公式开头加单引号，逗号和引号转义；还在持有的收益写在浮动那一列");
  assert.equal(((await act(ctx, { action: "run_csv", run_id: done.run_id, filter: "counted" })) as { rows: number }).rows, 2);

  // 分页：页码超出范围落到最后一页
  samples = many;
  const big = await runOnce(ctx, { tactic_id: t.id });
  const p3 = (await act(ctx, { action: "run_samples", run_id: big.run_id, page: 3 })) as Page;
  assert.deepEqual([p3.total, p3.pages, p3.page, p3.from, p3.to, p3.rows.length, p3.rows[0]!.code], [120, 3, 3, 101, 120, 20, "600100"]);
  const over = (await act(ctx, { action: "run_samples", run_id: big.run_id, page: 9, size: 100 })) as Page;
  assert.deepEqual([over.page, over.pages, over.from, over.to], [2, 2, 101, 120]);

  // 没有报告的回测没有明细
  fakePython({ run: () => ({ ok: false, error: "炸了" }) });
  const failed = await runOnce(ctx, { tactic_id: t.id });
  await assert.rejects(act(ctx, { action: "run_samples", run_id: failed.run_id }), code("not_found"));
  await assert.rejects(act(ctx, { action: "run_csv", run_id: failed.run_id }), code("not_found"));
}));

test("对比上一次：带上上一次报告里的档位、按月、样本内外和去向，不带样本", async () => withRoot(async (ctx, root) => {
  let n = 0;
  const full = () => ({ ...report(30 + n++), tiers: [{ hold_days: 3, stats: { n: 10 + n } }], monthly: [{ month: "2026-11", n: 7 }], split: { ratio: 0.3, split_date: "2026-11-10" }, funnel: { selected: 50, items: [{ id: "counted", label: "计入统计", count: 30 }], note: "很长的说明" } });
  fakePython({ run: () => ({ ok: true, result: full() }) });
  const t = await create(ctx);
  const first = await runOnce(ctx, { tactic_id: t.id });
  assert.equal(first.previous_report, null);
  const second = await runOnce(ctx, { tactic_id: t.id });
  const prev = second.previous_report as Record<string, unknown>;
  assert.deepEqual(prev.tiers, [{ hold_days: 3, stats: { n: 11 } }]);
  assert.deepEqual([prev.default_hold, prev.monthly, prev.split, prev.funnel], [5, [{ month: "2026-11", n: 7 }], { ratio: 0.3, split_date: "2026-11-10" }, { selected: 50, items: [{ id: "counted", label: "计入统计", count: 30 }] }]);
  assert.equal("samples" in prev, false);
  // 上一次的报告文件没了：摘要还能比，逐表的那几块是 null
  fs.rmSync(path.join(root, "tactics", "runs", t.id, `${first.run_id}.json`));
  const again = (await act(ctx, { action: "run_get", run_id: second.run_id })) as RunRecord;
  assert.deepEqual([again.previous!.run_id, again.previous_report], [first.run_id, null]);
}));

test("样本的排序、CSV 字段和模式报告那一套：纯函数", () => {
  assert.deepEqual(sortRows([{ v: 2 }, { v: null }, { v: 2 }, { v: 9 }].map((r, i) => ({ ...r, i })), { key: "v", dir: "desc" }, (r) => r.v).map((r) => r.i), [3, 0, 2, 1], "值一样的按原来的先后，没有数的在最后");
  assert.deepEqual([csvField("+1"), csvField("a\nb"), csvField(NaN), csvField(null), csvField(1.5)], ["'+1", '"a\nb"', "", "", "1.5"]);
  assert.equal(shortStatus("额度不足未买（仓位上限、预留、单票上限或现金不够）"), "额度不足未买");
  const rows = [
    { event_date: "2026-11-03", code: "600001", name: "甲", strategy: 1, strategy_name: "二板", strategy_id: "preset:second_board", strategy_version: null, status: "no_quota", status_label: "额度不足未买（仓位上限）", holding: false, pnl: null, return_pct: null },
    { event_date: "2026-11-04", code: "600002", name: "乙", strategy: 0, strategy_name: "首板", strategy_id: "t", strategy_version: 3, status: "counted", status_label: "计入统计", buy_date: "2026-11-05", buy_price: 10, shares: 100, amount: 1000, position_pct: 12.5, sell_date: "2026-11-07", sell_price: 11, exit_reason: "到期", hold_days: 2, return_pct: 9.6, excess_pct: 7, pnl: 96, holding: false },
    { event_date: "2026-11-05", code: "600003", name: "丙", strategy: 0, strategy_name: "首板", strategy_id: "t", strategy_version: 3, status: "holding", status_label: "还在持有", buy_date: "2026-11-06", holding: true, pnl: null, return_pct: null, float_pnl: -40, float_return_pct: -4 },
  ];
  const rep = { samples: rows, funnel: { items: [{ id: "gate_off" }, { id: "no_quota" }, { id: "holding" }, { id: "counted" }] } };
  const q = parseQuery({ sort: { key: "pnl", dir: "desc" } }, modeSampleSpec);
  const page = pageSamples(rep, modeSampleSpec, q);
  assert.deepEqual(page.rows.map((r) => r.code), ["600002", "600003", "600001"], "还在持有的按浮动盈亏排");
  assert.deepEqual(page.counts, [{ key: "counted", label: "计入统计", count: 1 }, { key: "holding", label: "还在持有", count: 1 }, { key: "no_quota", label: "额度不足未买", count: 1 }]);
  const lines = samplesCsv(rep, modeSampleSpec, { filter: "all", sort: null }).csv.split("\r\n");
  assert.equal(lines[0], "\uFEFF事件日,代码,名称,题材,战法,战法版本,去向,战法内排名,买入日,买入时间,触发的买点组,买入价,股数,买入金额,买入佣金,仓位%,卖出日,卖出价,卖出股数,卖出佣金,卖出原因,持有天数,持有期现金分红,收益%,超额%,盈亏,浮动收益%,浮动盈亏");
  const blank = (n: number) => Array.from({ length: n }, () => "");
  assert.equal(lines[1], ["2026-11-03", "600001", "甲", "", "二板", "预设", "额度不足未买（仓位上限）", ...blank(21)].join(","));
  assert.equal(lines[2], ["2026-11-04", "600002", "乙", "", "首板", "v3", "计入统计", "", "2026-11-05", "", "", 10, 100, 1000, "", 12.5, "2026-11-07", 11, "", "", "到期", 2, "", 9.6, 7, 96, "", ""].join(","));
  assert.equal(lines[3], ["2026-11-05", "600003", "丙", "", "首板", "v3", "还在持有", "", "2026-11-06", ...blank(17), -4, -40].join(","));
  assert.throws(() => parseQuery({ sort: { key: "excess", dir: "asc" } }, modeSampleSpec), ServiceError, "模式报告没有超额这一列的排序");
  assert.doesNotThrow(() => parseQuery({ sort: { key: "excess", dir: "asc" } }, tacticSampleSpec));
  const digest = digestOf({ stats: { n: 1 }, capital: { initial: 1, final: 2, note: "长说明" }, curve: [1, 2, 3], samples: rows, strategies: [{ index: 0, name: "首板", n: 3, rejected_conditions: [1] }], monthly_equity: [{ month: "2026-11" }] }, "mode")!;
  assert.deepEqual([digest.capital, digest.strategies, digest.monthly_equity, "curve" in digest, "samples" in digest], [{ initial: 1, final: 2, tracked: null }, [{ index: 0, name: "首板", n: 3 }], [{ month: "2026-11" }], false, false]);
  assert.equal(digestOf(null, "tactic"), null);
});

test("回测：先返回「在跑」，跑完落盘摘要和完整报告", async () => withRoot(async (ctx, root) => {
  let finish!: (r: PyReply) => void;
  const calls = fakePython({ run: () => new Promise<PyReply>((resolve) => { finish = resolve; }) });
  const t = await create(ctx);
  const started = (await act(ctx, { action: "run", tactic_id: t.id, settings: { ...SETTINGS, ex_right: "drop" } })) as { run_id: string; status: string };
  assert.equal(started.status, "running");
  assert.match(started.run_id, /^\d{8}-\d{6}-[0-9a-f]{6}$/);
  const during = await tacticsView(ctx);
  assert.equal(during.tactics[0]!.last_run!.status, "running");
  assert.deepEqual(during.running.map((r) => [r.run_id, r.owner]), [[started.run_id, { kind: "tactic", id: t.id, version: 1 }]]);
  assert.equal(((await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord).report, null);
  // 同一条战法同时只跑一个
  await assert.rejects(act(ctx, { action: "run", tactic_id: t.id, settings: SETTINGS }), (e: unknown) => code("tactic_busy")(e) && /正在回测/.test((e as Error).message));
  await assert.rejects(act(ctx, { action: "delete", id: t.id }), code("tactic_busy"));

  finish({ ok: true, result: report(17) });
  await tacticsIdle();
  const request = calls.find((c) => c.action === "run")!;
  assert.deepEqual(request.range, { months: 3 });
  assert.deepEqual([request.commission_bps, request.slippage_pct, request.oos_ratio, request.ex_right], [2.5, 0.1, 0.3, "drop"]);
  assert.equal((request.tactic as { default_hold?: number }).default_hold, 10, "回测用的是存下来的那一版规则");

  const record = (await act(ctx, { action: "run_get", run_id: started.run_id })) as RunRecord;
  assert.equal(record.status, "done");
  assert.equal((record.stats as { n: number }).n, 17);
  assert.deepEqual([record.default_hold, record.trading_days, record.data_as_of, record.range], [5, 60, "2026-12-02", { start: "2026-09-03", end: "2026-12-02" }]);
  assert.deepEqual((record.report as { samples: unknown[] }).samples, [{ code: "600000" }]);
  assert.equal(record.previous, null);
  assert.ok(record.finished_at);
  const view = await tacticsView(ctx);
  assert.equal(view.running.length, 0);
  assert.deepEqual([view.tactics[0]!.run_count, view.tactics[0]!.last_run!.status], [1, "done"]);
  assert.equal("report" in view.tactics[0]!.last_run!, false, "视图里只带摘要，不带样本明细");
  // 落盘位置与权限
  const file = path.join(root, "tactics", "runs", t.id, `${started.run_id}.json`);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).status, "done");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(root, "tactics", "tactics.json")).mode & 0o777, 0o600);
}));

test("回测被拒绝、出错、进程失败、输出不对：各记各的状态，都不写成完成", async () => withRoot(async (ctx) => {
  let reply: () => PyReply | Promise<PyReply> = () => ({ ok: false, refused: { reason: "面板是空的", remedy: "先回补面板" } });
  fakePython({ run: () => reply() });
  const t = await create(ctx);

  const refused = await runOnce(ctx, { tactic_id: t.id });
  assert.deepEqual([refused.status, refused.refused, refused.error, refused.stats, refused.report], ["refused", { reason: "面板是空的", remedy: "先回补面板" }, null, null, null]);

  reply = () => ({ ok: false, error: "战法回测内部执行失败（KeyError）" });
  const errored = await runOnce(ctx, { tactic_id: t.id });
  assert.deepEqual([errored.status, errored.error, errored.refused, errored.stats], ["failed", "战法回测内部执行失败（KeyError）", null, null]);

  reply = () => { throw new Error("spawn python3 ENOENT"); };
  const crashed = await runOnce(ctx, { tactic_id: t.id });
  assert.equal(crashed.status, "failed");
  assert.match(crashed.error!, /ENOENT/);

  reply = () => ({ ok: true, result: "不是对象" } as unknown as PyReply);
  const garbled = await runOnce(ctx, { tactic_id: t.id });
  assert.deepEqual([garbled.status, garbled.error], ["failed", "输出的形状不对"]);

  reply = () => ({ ok: true, result: { header: {} } });
  const empty = await runOnce(ctx, { tactic_id: t.id });
  assert.deepEqual([empty.status, empty.error, empty.report], ["failed", "回测输出里没有统计结果", null]);

  const listed = ((await act(ctx, { action: "runs", tactic_id: t.id })) as { runs: RunSummary[] }).runs;
  assert.deepEqual(listed.map((r) => r.status), ["failed", "failed", "failed", "failed", "refused"], "新的在前");
  assert.equal(listed.some((r) => r.status === "done"), false);
  // 没有一次跑成：对比上一次没有可比的
  assert.equal(empty.previous, null);
}));

test("真起进程：起不来、退出码非 0、输出不是 JSON 都带原因失败", async () => withRoot(async (ctx, root) => {
  const script = path.join(root, "fake.sh");
  const viaShell = (body: string) => {
    fs.writeFileSync(script, `#!/bin/sh\ncat > /dev/null\n${body}\n`, { mode: 0o755 });
    return tacticsView({ ...ctx, python: script });
  };
  if (process.platform === "win32") return;
  const missing = await tacticsView({ ...ctx, python: path.join(root, "no-such-python") });
  assert.equal(missing.panel, null);
  assert.equal(missing.errors.length, 3);
  assert.match(missing.errors.join("\n"), /指标目录没读到：Python 没起来/);

  const exited = await viaShell("echo boom >&2; exit 3");
  assert.match(exited.errors[0]!, /进程退出码 3：boom/);
  const garbage = await viaShell("echo not-json");
  assert.match(garbage.errors[0]!, /输出不是 JSON：not-json/);
  const good = await viaShell(`echo '{"ok": true, "result": {"empty": true, "indicators": [], "presets": [], "note": ""}}'`);
  assert.deepEqual(good.errors, []);
  assert.equal(good.panel!.empty, true);
}));

test("每条战法只留最近 20 次；对比上一次指向更早的那次完成", async () => withRoot(async (ctx, root) => {
  let n = 0;
  fakePython({ run: () => ({ ok: true, result: report(++n) }) });
  const t = await create(ctx);
  const ids: string[] = [];
  for (let i = 0; i < MAX_RUNS_PER_TACTIC + 2; i++) ids.push((await runOnce(ctx, { tactic_id: t.id })).run_id);
  const dir = path.join(root, "tactics", "runs", t.id);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  assert.equal(files.length, MAX_RUNS_PER_TACTIC);
  assert.equal(files.includes(`${ids[0]}.json`), false, "最旧的文件删掉");
  assert.equal(files.includes(`${ids[1]}.json`), false);
  const listed = ((await act(ctx, { action: "runs", tactic_id: t.id })) as { runs: RunSummary[] }).runs;
  assert.deepEqual(listed.map((r) => r.run_id), ids.slice(2).reverse());
  assert.equal((await tacticsView(ctx)).tactics[0]!.run_count, MAX_RUNS_PER_TACTIC);
  await assert.rejects(act(ctx, { action: "run_get", run_id: ids[0] }), code("not_found"));

  const last = (await act(ctx, { action: "run_get", run_id: ids.at(-1) })) as RunRecord;
  assert.equal(last.previous!.run_id, ids.at(-2));
  assert.deepEqual([(last.stats as { n: number }).n, (last.previous!.stats as { n: number }).n], [22, 21]);
  assert.equal(((await act(ctx, { action: "run_get", run_id: ids[2] })) as RunRecord).previous, null, "留下来的最早一次没有上一次");
}));

test("对比上一次跳过没跑成的；预设也能回测，和我的战法分开记", async () => withRoot(async (ctx, root) => {
  let reply: PyReply = { ok: true, result: report(30) };
  fakePython({ run: () => reply });
  const first = await runOnce(ctx, { preset: "first_board" });
  assert.deepEqual(first.owner, { kind: "preset", id: "first_board", version: null });
  assert.equal(first.name, "首板");
  reply = { ok: false, refused: { reason: "区间在未来", remedy: "改结束日" } };
  await runOnce(ctx, { preset: "first_board" });
  reply = { ok: true, result: report(31) };
  const third = await runOnce(ctx, { preset: "first_board" });
  assert.equal(third.previous!.run_id, first.run_id, "被拒绝的那次不拿来比");
  assert.equal(fs.readdirSync(path.join(root, "tactics", "runs", "preset-first_board")).filter((f) => f.endsWith(".json")).length, 3);
  const view = await tacticsView(ctx);
  assert.deepEqual([view.presets[0]!.run_count, view.presets[0]!.last_run!.run_id, view.tactics.length], [3, third.run_id, 0]);
  await assert.rejects(act(ctx, { action: "run", preset: "nope", settings: SETTINGS }), /预设战法不存在/);
}));

test("记录写着在跑、跑它的进程已经没了：读出来是没跑完，不是完成", async () => withRoot(async (ctx, root) => {
  fakePython();
  const t = await create(ctx);
  const done = await runOnce(ctx, { tactic_id: t.id });
  // 模拟服务在回测中途被关掉：盘上留着 running，锁没人拿
  const storeFile = path.join(root, "tactics", "tactics.json");
  const store = JSON.parse(fs.readFileSync(storeFile, "utf8"));
  store.runs[t.id][0] = { ...store.runs[t.id][0], status: "running", finished_at: null, stats: null };
  fs.writeFileSync(storeFile, JSON.stringify(store));
  const file = path.join(root, "tactics", "runs", t.id, `${done.run_id}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), status: "running", report: null, stats: null }));
  const view = await tacticsView(ctx);
  assert.deepEqual([view.tactics[0]!.last_run!.status, view.tactics[0]!.last_run!.error, view.running.length], ["failed", "回测进程已中断，可能是服务重启或资源不足。未生成完整报告，请重新运行。", 0]);
  const record = (await act(ctx, { action: "run_get", run_id: done.run_id })) as RunRecord;
  assert.deepEqual([record.status, record.error], ["failed", "回测进程已中断，可能是服务重启或资源不足。未生成完整报告，请重新运行。"]);
  // 不挡后面再跑
  assert.equal((await runOnce(ctx, { tactic_id: t.id })).status, "done");
}));

test("同时最多两个回测，第三个被拒并说明", async () => withRoot(async (ctx) => {
  const pending: ((r: PyReply) => void)[] = [];
  fakePython({ run: () => new Promise<PyReply>((resolve) => { pending.push(resolve); }) });
  const [a, b, c] = [await create(ctx), await create(ctx), await create(ctx)];
  await act(ctx, { action: "run", tactic_id: a.id, settings: SETTINGS });
  await act(ctx, { action: "run", tactic_id: b.id, settings: SETTINGS });
  await assert.rejects(act(ctx, { action: "run", tactic_id: c.id, settings: SETTINGS }), (e: unknown) => code("tactic_busy")(e) && /已经有 2 个回测在跑/.test((e as Error).message));
  assert.equal((await tacticsView(ctx)).tactics.find((t) => t.id === c.id)!.last_run, null, "被拒的不留记录");
  while (pending.length < 2) await new Promise((r) => setTimeout(r, 5));
  for (const done of pending) done({ ok: true, result: report() });
  await tacticsIdle();
  assert.equal(((await act(ctx, { action: "run", tactic_id: c.id, settings: SETTINGS })) as { status: string }).status, "running");
  while (pending.length < 3) await new Promise((r) => setTimeout(r, 5));
  pending[2]!({ ok: true, result: report() });
}));

test("回测设置校验", () => {
  assert.deepEqual(checkSettings({ range: { months: 12 } }), { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 });
  assert.deepEqual(checkSettings({ range: { start: "2026-09-01", end: "2026-12-02" }, commission_bps: 0, slippage_pct: 2, oos_ratio: 0, ex_right: "adjust" }),
    { range: { start: "2026-09-01", end: "2026-12-02" }, commission_bps: 0, slippage_pct: 2, oos_ratio: 0, ex_right: "adjust" });
  for (const bad of [
    undefined, {}, { range: { months: 5 } }, { range: { start: "2026-9-1", end: "2026-12-02" } }, { range: { start: "2026-12-02", end: "2026-09-01" } },
    { range: { months: 3 }, commission_bps: 31 }, { range: { months: 3 }, slippage_pct: -0.1 }, { range: { months: 3 }, oos_ratio: 0.6 },
    { range: { months: 3 }, oos_ratio: "0.3" }, { range: { months: 3 }, ex_right: "keep" },
  ]) assert.throws(() => checkSettings(bad), ServiceError, JSON.stringify(bad));
});

test("Python 不可用时视图照常给出我的战法，并写明哪几块没读到", async () => withRoot(async (ctx) => {
  fakePython();
  const t = await create(ctx);
  const down: Handler = () => ({ ok: false, error: "Python 没起来：ENOENT" });
  fakePython({ indicators: down, presets: down, panel_status: () => ({ ok: false, refused: { reason: "面板读不了", remedy: "重建" } }) });
  const view = await tacticsView(ctx);
  assert.deepEqual(view.tactics.map((x) => x.id), [t.id]);
  assert.deepEqual([view.indicators, view.presets, view.panel], [[], [], null]);
  assert.deepEqual(view.errors, ["指标目录没读到：Python 没起来：ENOENT", "预设战法没读到：Python 没起来：ENOENT", "面板状态没读到：面板读不了；重建"]);
}));

test("页面主动初始化空面板只下载本机近三个月的日线，月底截到月末，沿用更新占位", async t => withRoot(async ctx => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2028, 4, 31, 0, 30) });
  const side = fakeBackfill();
  let finish!: (reply: PyReply) => void;
  const pending = new Promise<PyReply>(resolve => { finish = resolve; });
  const calls = fakePython({ panel_status: () => ({ ok: true, result: { empty: true } }), panel_build: () => pending });
  const fake = tacticsDeps.python;
  let timeout = 0;
  tacticsDeps.python = (context, req, opts) => {
    if (req.action === "panel_build") timeout = opts.timeoutMs;
    return fake(context, req, opts);
  };
  try {
    await tacticsView(ctx);
    assert.ok(!calls.some(c => c.action === "panel_build"), "只打开页面不下载");
    await assert.rejects(act(ctx, { action: "panel_build", start: "2022-01-01", end: "2028-01-01" }), /不支持/);
    const clicked = await act(ctx, { action: "panel_update", start: "2022-01-01", end: "2100-01-01", timeoutMs: 1 }) as { view: TacticsView };
    assert.equal(clicked.view.panel?.updating?.action, "build");
    const again = await act(ctx, { action: "panel_update" }) as { refused: { reason: string } };
    assert.match(again.refused.reason, /近 3 个月.*等它结束/);
    assert.deepEqual(calls.filter(c => ["panel_build", "panel_update"].includes(String(c.action))),
      [{ action: "panel_build", start: "2028-02-29", end: "2028-05-31" }]);
    assert.equal(timeout, 30 * 60_000);
  } finally {
    finish({ ok: true, result: { fetched: ["2028-05-31"], stopped: null, status: { last: "2028-05-31" } } });
    await tacticsPanelIdle();
  }
  assert.deepEqual(side, [], "首次下载不追加旁路任务");
  const panel = (await tacticsView(ctx)).panel!;
  assert.deepEqual([panel.updating, panel.update_error, panel.update_refused], [null, null, null]);
}));

test("补齐示例行情固定取 16 个月再补股本，缺股本、缺日均不采用本机示例", async t => withRoot(async ctx => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2028, 5, 30, 16) });
  const side = fakeBackfill();
  const calls = fakePython({ panel_build: () => ({ ok:true, result:{status:{last:"2028-06-30"}} }) });
  await act(ctx, {action:"panel_prepare_examples", start:"2019-01-01", end:"2099-01-01"});
  await tacticsPanelIdle();
  assert.deepEqual(calls.filter(c => c.action === "panel_build"), [{ action:"panel_build", start:"2027-02-28", end:"2028-06-30" }]);
  assert.deepEqual(side, [["nightly"]]);
  const sessions = Array.from({length:230}, (_,i)=>new Date(Date.UTC(2027,7,1+i)).toISOString().slice(0,10));
  const ready = {first:"2027-02-28", last:"2028-06-30", sessions, coverage:{cap:sessions}};
  assert.equal(exampleHistoryProblem(ready),null);
  assert.match(exampleHistoryProblem({...ready,coverage:{cap:sessions.slice(1)}})!,/股本/);
  assert.match(exampleHistoryProblem({...ready,missing_sessions:["2027-07-03"]})!,/缺日/);
  assert.match(exampleHistoryProblem({...ready,first:"2028-02-28"})!,/不足一年/);
}));

test("空面板没有可用行情或首建失败会说明原因，状态读取失败不发出下载请求", async () => withRoot(async ctx => {
  const calls = fakePython({ panel_status: () => ({ ok: false, error: "读取失败" }) });
  await assert.rejects(act(ctx, { action: "panel_update" }), /面板状态没读到.*读取失败/);
  assert.deepEqual(calls, [{ action: "panel_status" }]);
  const empty: Handler = () => ({ ok: true, result: { empty: true } });
  fakePython({ panel_status: empty, panel_build: () => ({ ok: true, result: { fetched: [], stopped: null, status: { last: null } } }) });
  await act(ctx, { action: "panel_update" });
  await tacticsPanelIdle();
  assert.match((await tacticsView(ctx)).panel!.update_error!, /没有可用的日线行情/);
  fakePython({ panel_status: empty, panel_build: () => ({ ok: false, error: "下载超时" }) });
  await act(ctx, { action: "panel_update" });
  await tacticsPanelIdle();
  assert.equal((await tacticsView(ctx)).panel!.update_error, "下载超时");
}));

test("页面点更新面板：后台跑，成功清掉上次的原因，失败记下原因", async () => withRoot(async (ctx) => {
  let finish!: (r: PyReply) => void;
  const calls = fakePython({ panel_update: () => new Promise<PyReply>((resolve) => { finish = resolve; }) });
  const started = (await act(ctx, { action: "panel_update" })) as { ok: true; view: TacticsView };
  assert.deepEqual([started.view.panel!.updating?.active, started.view.panel!.updating?.action, started.view.panel!.updating?.text], [true, "update", "正在把面板补到最近交易日"]);
  // 已经在更新：再点不报错、不起第二个
  const again = (await act(ctx, { action: "panel_update" })) as { refused: { reason: string; remedy: string } | null };
  assert.match(again.refused!.reason, /正在把面板补到最近交易日，等它结束再更新/);
  assert.equal(calls.filter((c) => c.action === "panel_update").length, 1);
  // stopped 是 {date, reason}：某一天重试后仍下载失败
  finish({ ok: true, result: { fetched: ["2026-12-03"], stopped: { date: "2026-12-04", reason: "ReadTimeout: 下载超时" }, status: { last: "2026-12-03", failed: { "2026-12-04": "ReadTimeout: 下载超时" } } } });
  await tacticsPanelIdle();
  let panel = (await tacticsView(ctx)).panel!;
  assert.equal(panel.updating, null);
  assert.match(panel.update_error!, /停在 2026-12-04：ReadTimeout: 下载超时（面板到 2026-12-03，这次补了 1 天）/);
  assert.equal(panel.update_refused, null);
  assert.ok(panel.update_last_at);

  fakePython();
  await act(ctx, { action: "panel_update" });
  await tacticsPanelIdle();
  panel = (await tacticsView(ctx)).panel!;
  assert.deepEqual([panel.updating, panel.update_error, panel.last], [null, null, "2026-12-02"]);
}));

test("面板状态原样给页面：已下载、已算好、正在补哪一段；别的进程在写面板时点更新，回那句进度说明、不起新的", async () => withRoot(async (ctx) => {
  const updating = {
    active: true, inferred: false, pid: 77010, since: "2026-12-03T20:37:02+08:00", action: "build", range: { start: "2024-12-02", end: "2026-04-02" },
    phase: "fetch", current: "2025-04-07", text: "另一个任务正在回补历史 2024-12-02 至 2026-04-02（2026-12-03 20:37 开始，正在下载行情，到 2025-04-07）",
  };
  const status = {
    empty: false, first: "2026-04-03", last: "2026-12-03", days: 164, ready: true, files: { first: "2025-04-07", last: "2026-12-03", days: 405 },
    pending: { count: 241, first: "2025-04-07", last: "2026-04-02", reason: "这些日子的行情已经下载，派生数据要等这一轮回补结束后一起算" }, updating,
  };
  const calls = fakePython({ panel_status: () => ({ ok: true, result: status }) });
  const panel = (await tacticsView(ctx)).panel!;
  assert.deepEqual([panel.first, panel.last, panel.days, panel.ready], ["2026-04-03", "2026-12-03", 164, true]);
  assert.deepEqual(panel.files, status.files);
  assert.deepEqual(panel.pending, status.pending);
  assert.deepEqual(panel.updating, updating, "Python 登记的进度原样给页面，不盖成布尔值");
  const clicked = (await act(ctx, { action: "panel_update" })) as { refused: { reason: string; remedy: string } | null; view: TacticsView };
  assert.match(clicked.refused!.reason, /另一个任务正在回补历史 2024-12-02 至 2026-04-02.*等它结束再更新/);
  assert.match(clicked.refused!.remedy, /一次只能有一个任务在写/);
  await tacticsPanelIdle();
  assert.equal(calls.some((c) => c.action === "panel_update"), false);

  // 刚好撞上：状态里还没有、Python 的 panel_update 自己拒绝了 —— 记成被拒绝，不是出错
  fakePython({ panel_update: () => ({ ok: false, refused: { reason: "另一个任务正在补到最近交易日，等它结束再更新", remedy: "面板一次只能有一个任务在写；等它结束后再点一次" } }) });
  await act(ctx, { action: "panel_update" });
  await tacticsPanelIdle();
  const after = (await tacticsView(ctx)).panel!;
  assert.deepEqual([after.update_error, after.update_refused], [null, { reason: "另一个任务正在补到最近交易日，等它结束再更新", remedy: "面板一次只能有一个任务在写；等它结束后再点一次" }]);
  await assert.rejects(tacticsPanelJob({ ctx, signal }), /面板没补成：另一个任务正在补到最近交易日，等它结束再更新；面板一次只能有一个任务在写/);
}));

test("收盘后的定时任务：补成写一句结果，没补成抛出原因等重试，空面板只说明", async () => withRoot(async (ctx) => {
  const job = FINANCE_SCHEDULE.jobs.find((j) => j.id === "tactics_panel_update")!;
  assert.deepEqual([job.at, job.defaultEnabled], ["17:30", true]);
  assert.ok(job.at > FINANCE_SCHEDULE.jobs.find((j) => j.id === "shortline_close_fetch")!.at, "排在短线收盘取数之后（要用当天的涨停池快照）");
  const j = { ctx, signal };

  fakePython();
  assert.deepEqual(await tacticsPanelJob(j), { messages: [], note: "面板已补到 2026-12-03，这次补了 1 天" });

  // 交易日当天的包还没发布：面板没到今天，抛出去等重试；到了今天才算补成
  await assert.rejects(tacticsPanelJob({ ...j, day: "2026-12-04" }), /今天（2026-12-04）的盘后包还没发布，面板只到 2026-12-03/);
  assert.match((await tacticsPanelJob({ ...j, day: "2026-12-03" })).note!, /面板已补到 2026-12-03/);

  // 老写法（日期字符串，原因在 status.failed 里）也还认
  fakePython({ panel_update: () => ({ ok: true, result: { fetched: [], stopped: "2026-12-03", status: { last: "2026-12-02", failed: { "2026-12-03": "下载失败：连不上" } } } }) });
  await assert.rejects(tacticsPanelJob(j), /面板没补成：停在 2026-12-03：下载失败：连不上/);
  assert.match((await tacticsView(ctx)).panel!.update_error!, /连不上/);

  fakePython({ panel_update: () => ({ ok: false, error: "超过 280 秒没跑完，已停止" }) });
  await assert.rejects(tacticsPanelJob(j), /面板没补成：超过 280 秒/);

  const calls = fakePython({ panel_status: () => ({ ok: true, result: { empty: true } }) });
  const empty = await tacticsPanelJob(j);
  assert.match(empty.note!, /面板还是空的/);
  assert.equal(calls.some((c) => c.action === "panel_update" || c.action === "panel_build"), false, "空面板不去联网");

  fakePython({ panel_status: () => ({ ok: false, error: "Python 没起来" }) });
  await assert.rejects(tacticsPanelJob(j), /面板状态没读到/);
}));

test("战法不进 Agent 的工具目录，也不进台账", async () => {
  const tools = currentPlugin().tools ?? {};
  assert.equal(Object.values(tools).some((t) => t.module.startsWith("backtest.tactics")), false, "登记成工具就会被助手的 list_tools / run_tool 拿到");
  assert.equal(listTools().some((t) => /tactic|战法/.test(`${t.name}${t.label}`)), false);
  await assert.rejects(runTool({ dataRoot: os.tmpdir(), repoRoot: REPO, python: "python3", node: process.execPath }, "tactics", { action: "presets" }), code("not_found"));
  // 规则和模拟统计不是真实成交：没有对应的台账种类，模块也不碰台账
  assert.equal(Object.keys(ledgerKinds({} as ServiceContext)).some((k) => /tactic/.test(k)), false);
  const source = fs.readFileSync(path.join(REPO, "orchestrator", "src", "finance", "tactics.ts"), "utf8");
  assert.doesNotMatch(source, /\bledger[A-Z]\w*\(|from "\.\.\/ledger\.ts"|runTool\(|assistantTools|llm/i);
});

const PY = path.join(REPO, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
test("真 Python 冒烟：首板预设能校验、能另存为我的战法", { skip: fs.existsSync(PY) ? false : "没有 .venv" }, async () => withRoot(async (base) => {
  const ctx = { ...base, python: PY };
  const view = await tacticsView(ctx);
  assert.deepEqual(view.errors, []);
  assert.ok(view.indicators.length >= 40);
  const preset = view.presets.find((p) => p.id === "first_board")!;
  assert.equal(preset.valid, true);
  assert.ok(preset.strict_rules_text?.some(line => line.includes("断板") && line.includes("次日开盘")));
  const experiments = view.presets.filter(p => p.experimental);
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "backtest/tactics/presets.json"), "utf-8"));
  assert.deepEqual(experiments.map(p => p.id), manifest.presets.filter((p: {experimental?: boolean}) => p.experimental).map((p: {id:string}) => p.id));
  assert.ok(experiments.every(p => p.valid && p.strict_rules_text?.length));
  assert.equal(view.panel!.empty, true, "临时数据根下面板是空的：Python 读的是交过去的数据根，不是仓库的 .local");
  const cloned = (await act(ctx, { action: "clone_preset", preset: "first_board" })) as { id: string; version: number; view: TacticsView };
  const mine = cloned.view.tactics[0]!;
  assert.deepEqual([mine.name, mine.from_preset, mine.version], ["首板", "first_board", 1]);
  assert.deepEqual(mine.versions[0]!.strict_rules_text, preset.strict_rules_text);
  assert.ok(mine.versions[0]!.rules_text.some((line) => line.startsWith("【择股】")));
  const bad = (await act(ctx, { action: "save", id: cloned.id, base_version: 1, tactic: { ...preset.tactic, stock: { mode: "all", items: [{ ind: "zt", op: ">=", value: 1 }] } } })) as { ok: boolean; errors: { path: string; message: string }[] };
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0]!.path, /^stock\.items\[0\]/);
  // 空面板上回测：Python 拒绝，记录是 refused 而不是 done
  const run = await runOnce(ctx, { tactic_id: cloned.id });
  assert.equal(run.status, "refused");
  assert.ok(run.refused!.reason);
}));

test("盘中买点的样本：筛选项里有「买点没触发」「缺分钟数据」，CSV 带买入时间、触发的买点组和题材", () => {
  const tactic = { buy_groups: [{ name: "竞价弱转强", items: [] }, { items: [] }] };
  const rows = [
    { event_date: "2026-06-05", code: "600516", name: "方大炭素", status: "counted", status_label: "计入统计", theme: "碳基半导体", buy_date: "2026-06-08", buy_price: 6.066, buy_time: 932, buy_group: 0, sell_date: "2026-06-09", sell_price: 5.774, exit_reason: "跌破分时均价", return_pct: -4.91, excess_pct: -6.19, holding: false, tiers: {} },
    { event_date: "2026-06-08", code: "600001", name: "甲", status: "no_trigger", status_label: "盘中买点没有触发", theme: null, holding: false, tiers: {} },
    { event_date: "2026-06-09", code: "600002", name: "乙", status: "no_minute", status_label: "缺分钟数据（买入日这只股票不在分钟池，或分钟线还没回补到那天）", theme: "机器人", holding: false, tiers: {} },
    { event_date: "2026-06-10", code: "600003", name: "丙", status: "counted", status_label: "计入统计", theme: "芯片", buy_date: "2026-06-11", buy_price: 10, buy_time: 1015, buy_group: 1, holding: false, return_pct: 1, tiers: {} },
  ];
  const rep = { tactic, tiers: [], samples: rows };
  assert.deepEqual(pageSamples(rep, tacticSampleSpec, parseQuery({}, tacticSampleSpec)).counts.map((c) => [c.key, c.count]), [["counted", 2], ["no_trigger", 1], ["no_minute", 1]]);
  assert.deepEqual(pageSamples(rep, tacticSampleSpec, parseQuery({ filter: "no_minute" }, tacticSampleSpec)).rows.map((r) => r.code), ["600002"]);
  // 给页面的那一页补上显示文字：买入时刻、触发的买点组（带组名）、题材；没有的是 null
  const shown = pageSamples(rep, tacticSampleSpec, parseQuery({}, tacticSampleSpec)).rows;
  assert.deepEqual(shown.filter((r) => r.code === "600516").map((r) => [r.buy_time_text, r.buy_group_text, r.theme_text, r.buy_time]), [["09:32", "第 1 组「竞价弱转强」", "碳基半导体", 932]]);
  assert.deepEqual(shown.filter((r) => r.code === "600002").map((r) => [r.buy_time_text, r.buy_group_text]), [[null, null]]);
  assert.deepEqual(pageSamples(rep, tacticSampleSpec, parseQuery({ sort: { key: "buy_time", dir: "desc" } }, tacticSampleSpec)).rows.map((r) => r.code), ["600003", "600516", "600001", "600002"], "没有买入时间的排最后");
  const lines = samplesCsv(rep, tacticSampleSpec, { filter: "all", sort: null }).csv.split("\r\n");
  assert.equal(lines[1], "2026-06-05,600516,方大炭素,碳基半导体,计入统计,2026-06-08,09:32,第 1 组「竞价弱转强」,6.066,2026-06-09,5.774,跌破分时均价,-4.91,-6.19,");
  assert.match(lines[4]!, /,芯片,计入统计,2026-06-11,10:15,第 2 组,10,/);
  // 模式报告：买点组的名字取自那一笔所属战法；分红、佣金各一列
  const mode = { mode: { strategies: [{ tactic }, { tactic: {} }] }, samples: [{ event_date: "2026-06-15", code: "002428", name: "云南锗业", strategy: 0, strategy_name: "弱转强（v1）", strategy_id: "t", strategy_version: 1, status: "counted", status_label: "计入统计", themes: ["有色金属概念", "锗"], buy_date: "2026-06-16", buy_time: 933, buy_group: 1, buy_price: 104.835, shares: 400, amount: 41944.79, buy_commission: 10.48, position_pct: 19.48, sell_date: "2026-06-17", sell_price: 97.452, shares_sold: 400, sell_commission: 9.75, exit_reason: "跌破分时均价", hold_days: 1, dividends: 133, return_pct: -7.14, excess_pct: -7.53, pnl: -2993.44, holding: false }] };
  assert.equal(samplesCsv(mode, modeSampleSpec, { filter: "all", sort: null }).csv.split("\r\n")[1],
    "2026-06-15,002428,云南锗业,有色金属概念、锗,弱转强（v1）,v1,计入统计,,2026-06-16,09:33,第 2 组,104.835,400,41944.79,10.48,19.48,2026-06-17,97.452,400,9.75,跌破分时均价,1,133,-7.14,-7.53,-2993.44,,");
  assert.deepEqual(pageSamples(mode, modeSampleSpec, parseQuery({}, modeSampleSpec)).rows.map((r) => [r.buy_time_text, r.buy_group_text, r.theme_text]), [["09:33", "第 2 组", "有色金属概念、锗"]]);
  const digest = digestOf({ capital: { initial: 1, final: 2, dividends: 184, tracked: { through: "2026-12-03", days: 3, pnl: 735.07, curve: [1, 2] } } }, "mode")!;
  assert.deepEqual(digest.capital, { initial: 1, final: 2, dividends: 184, tracked: { through: "2026-12-03", days: 3, pnl: 735.07 } }, "区间后跟踪只带对账用的数，不带曲线");
});

test("读分钟线的回测时限放宽；纯日线的不变", () => {
  assert.equal(usesMinute(AST), false);
  assert.equal(usesMinute({ ...AST, buy_groups: [{ items: [{ ind: "rt_pct", op: ">=", value: 3 }] }] }), true);
  assert.equal(usesMinute({ ...AST, buy_groups: [], exits: [{ type: "stop_loss", pct: 7 }] }), false);
  assert.equal(usesMinute({ ...AST, exits: [{ type: "below_vwap", pct: 0, after: 935 }] }), true);
  assert.equal(usesMinute({ ...AST, fill: { at: "intraday" } }), true);
  for (const types of [["stop_loss", "take_profit"], ["stop_loss", "trailing"], ["trailing", "take_profit"], ["stop_loss", "trailing", "take_profit"]]) {
    const exits = types.map(type => ({ type, pct: 7 }));
    assert.equal(runTimeoutFor({ ...AST, fill: { at: "open" }, exits }), MINUTE_RUN_TIMEOUT_MS);
  }
  for (const types of [["stop_loss", "stop_loss"], ["take_profit", "board_break"], ["trailing", "theme_fade"]]) {
    assert.equal(runTimeoutFor({ ...AST, exits: types.map(type => ({ type })) }), RUN_TIMEOUT_MS);
  }
  assert.deepEqual([runTimeoutFor(AST), runTimeoutFor({ ...AST, exits: [{ type: "below_vwap" }] })], [RUN_TIMEOUT_MS, MINUTE_RUN_TIMEOUT_MS]);
  assert.ok(MINUTE_RUN_TIMEOUT_MS >= 4 * RUN_TIMEOUT_MS);
});

test("视图带上盘中买点组模板、12 条预设的探索标记、各组旁路数据的起点；新字段原样交给 Python 校验", async () => withRoot(async (ctx) => {
  const template = { id: "auction_weak_to_strong", name: "竞价弱转强", note: "示例参数，非推荐", description: "集合竞价高开", group: { name: "竞价弱转强", items: [{ ind: "auction_pct", op: "between", value: [1, 7] }] }, valid: true, text: "竞价涨幅 介于 1% 到 7%" };
  const calls = fakePython({
    indicators: () => ({ ok: true, result: { indicators: [{ id: "rt_pct", layer: "intraday", algo: false, effective_start: "2024-12-02" }], not_in_phase1: [{ label: "盘中封单金额", indicator: "i_seal_fund", reason: "没有历史挂单", tried: ["逐笔"] }], side: { minute: "2024-12-02", lhb: "2024-12-02" }, note: "" } }),
    presets: () => ({ ok: true, result: { note: "示例参数，非推荐", presets: [{ id: "floor_to_ceiling", note: "示例", description: "地天板", tactic: { ...AST, name: "地天板" }, valid: true, rules_text: [], explore: true }], buy_group_templates: [template, { id: "Bad Id", group: {} }, { id: "no_group" }], open_gate_default: { risk: { low_min: 65, high_max: 35 }, enforce: false } } }),
  });
  const view = await tacticsView(ctx);
  assert.deepEqual(view.buy_group_templates, [template], "认不出的模板不给页面");
  assert.equal(view.presets[0]!.explore, true);
  assert.deepEqual(view.open_gate_default, { risk: { low_min: 65, high_max: 35 }, enforce: false }, "开仓判定的默认配置由 Python 给，页面不另抄");
  assert.deepEqual(view.indicators_side, { minute: "2024-12-02", lhb: "2024-12-02" });
  assert.deepEqual(view.not_in_phase1, [{ label: "盘中封单金额", indicator: "i_seal_fund", reason: "没有历史挂单", tried: ["逐笔"] }]);
  assert.deepEqual(view.side, { running: false, pre: null, post: null, night: null, heavy: null });
  const tactic = { ...AST, buy_groups: [template.group], fill: { at: "intraday" }, exits: [{ type: "board_break", when: "watch", days: 2 }, { type: "below_vwap", pct: 1, after: 1000 }, { type: "theme_fade", drop: 2 }, { type: "custom", mode: "any", items: [{ ind: "hold_drawdown_pct", op: ">=", value: 8 }] }] };
  const saved = await create(ctx, tactic);
  assert.deepEqual(calls.find((c) => c.action === "validate")!.tactic, tactic, "盘中买点组和新卖点一个字段都不丢");
  assert.deepEqual(saved.view.tactics[0]!.versions[0]!.tactic.buy_groups, [template.group]);
}));

test("开仓读数与旁路数据状态：只把日期和配置交给 Python，结果原样回；盘中读数这个口子不开", async () => withRoot(async (ctx) => {
  const gate = { date: "2026-12-03", emotion: { index: 59.8, tier_label: "中性" }, long_short: { label: "中性日" }, score: { value: 61.6 }, risk: "mid", risk_label: "中", blocked: false, statement: "这是按固定公式把当日读数折算成的分数和档位，只描述已经发生的盘面，不构成投资建议，也不预测以后" };
  const status = { capital: { codes: 5583 }, lhb: { days: 487, last: "2026-12-03", panel_days_missing: 0 }, minute: { days: 487, last: "2026-12-03", panel_days_missing: 0 }, themes: { snapshots: ["2026-12-04"] }, calendar: { through: "2026-12-31" } };
  const calls = fakePython({ open_gate: () => ({ ok: true, result: gate }), side_status: () => ({ ok: true, result: status }) });
  const config = { risk: { low_min: 70, high_max: 30 }, enforce: true };
  assert.deepEqual(await act(ctx, { action: "open_gate", date: "2026-12-03", config, readings: { zt_count: 999 }, session: "early" }), { ok: true, gate });
  assert.deepEqual(calls.at(-1), { action: "open_gate", date: "2026-12-03", config }, "页面带来的 readings / session 不往下传");
  assert.deepEqual(await act(ctx, { action: "open_gate" }), { ok: true, gate });
  assert.deepEqual(calls.at(-1), { action: "open_gate" });
  await assert.rejects(act(ctx, { action: "open_gate", date: "12-03" }), code("bad_request"));
  await assert.rejects(act(ctx, { action: "open_gate", config: [1] }), code("bad_request"));
  fakePython({ open_gate: () => ({ ok: false, refused: { reason: "2026-12-05 不是面板里的交易日", remedy: "换一个交易日" } }) });
  assert.deepEqual(await act(ctx, { action: "open_gate", date: "2026-12-05" }), { ok: false, refused: { reason: "2026-12-05 不是面板里的交易日", remedy: "换一个交易日" } });
  fakePython({ open_gate: () => ({ ok: false, error: "炸了" }) });
  await assert.rejects(act(ctx, { action: "open_gate" }), code("tactics_unavailable"));
  fakePython({ side_status: () => ({ ok: true, result: status }) });
  assert.deepEqual(await act(ctx, { action: "side_status" }), { ok: true, status, side: { running: false, pre: null, post: null, night: null, heavy: null } });
}));

test("旁路回补的结果怎么读：哪类没补成、补了什么、面板从哪天起重算", () => {
  assert.deepEqual(summarizeSide(SIDE_OK), { problems: [], notes: [], rederived_since: null });
  const out = summarizeSide({
    calendar: { error: "ConnectionError: 连不上深交所" }, themes: { themes: 500 },
    lhb: { fetched: 1, stopped: null, pending: ["2026-12-04"], days: 488 },
    minute: { fetched: 1, stopped: { date: "2026-12-02", reason: "RuntimeError: 两成股票取不到" }, left: 2, days: 487 },
    capital: { fetched: 55, failed: 2, new: 1, ex: 54, full: 0 }, panel: { rederived_since: "2026-12-03", last: "2026-12-04" },
  });
  assert.deepEqual(out.problems, ["交易日历：ConnectionError: 连不上深交所", "分钟线停在 2026-12-02：RuntimeError: 两成股票取不到", "股本有 2 只没取到"]);
  assert.deepEqual(out.notes, ["龙虎榜补了 1 天", "2026-12-04 的龙虎榜还没发布，下一趟再取；用到龙虎榜的条件这一天先按缺数据算", "分钟线补了 1 天", "分钟线还差 2 天，下一趟接着补", "股本重取 55 只（新股 1、除权除息 54、每周全量 0）", "面板从 2026-12-03 起重算过"]);
  assert.equal(out.rederived_since, "2026-12-03");
  // 只有深市的半张榜、18:30 前取的那份：分别写明
  const half = summarizeSide({ ...SIDE_OK, lhb: { fetched: 1, stopped: null, pending: ["2026-12-15"], pending_reasons: { "2026-12-15": "上交所龙虎榜还没公布" },
    provisional: ["2026-12-14"], days: 488 } });
  assert.deepEqual(half.notes, ["龙虎榜补了 1 天", "2026-12-15 的龙虎榜只有半张（上交所龙虎榜还没公布），先不用，下一趟再取；用到龙虎榜的条件这一天先按缺数据算",
    "2026-12-14 的龙虎榜是 18:30 前取的（上交所和席位明细可能还有晚到的），下一趟再核对一遍，变了面板会重算那天"]);
  // 夜里那趟按时间补历史：没补完的写明还差多少天、这期间用到席位的条件怎么算
  const long = summarizeSide({ ...SIDE_OK, lhb: { fetched: 180, stopped: null, left: 150, pending: [], days: 330 } });
  assert.deepEqual([long.problems, long.notes], [[], ["龙虎榜补了 180 天", "龙虎榜还差 150 天，下一趟接着取；取到之前，用到龙虎榜席位的条件在这些日子按缺数据算"]]);
});

test("定时任务「战法数据夜间补齐」（21:00）：补晚到的龙虎榜、缺的分钟线；补成写结果，当天不重复跑；没补全抛出原因、重试接着来；空面板不联网", async () => withRoot(async (ctx) => {
  const job = FINANCE_SCHEDULE.jobs.find((j) => j.id === "tactics_night_fill")!;
  assert.deepEqual([job.at, job.defaultEnabled, job.everyDay === true], ["21:00", true, false]);
  assert.equal(FINANCE_SCHEDULE.jobs.some((j) => j.id === "tactics_side_backfill"), false, "16:05 那一趟撤掉了");
  fakePython({}, "2026-12-03");   // 面板已经到当天
  const j = { ctx, signal, day: "2026-12-03" };

  // 有一类没补成：抛出是哪一类、为什么；状态里记着
  let calls = fakeBackfill(() => ({ ok: true, result: { ...SIDE_OK, lhb: { fetched: 0, stopped: { date: "2026-12-03", reason: "RuntimeError: 东财龙虎榜 total 报表不可用" }, pending: [], days: 486 } } }));
  await assert.rejects(tacticsNightJob(j), /夜间补齐没做完：龙虎榜停在 2026-12-03：RuntimeError: 东财龙虎榜 total 报表不可用/);
  assert.deepEqual(calls, [["daily"]], "面板已经到当天：只跑一趟增量回补，不做股本全量");
  let side = (await tacticsView(ctx)).side;
  assert.deepEqual([side.running, side.night!.day, side.night!.ok, side.night!.problems.length, side.night!.queued], [false, "2026-12-03", false, 1, false]);

  // 重试：再跑一趟（各类都是断点续传），这次补成
  calls = fakeBackfill(() => ({ ok: true, result: { ...SIDE_OK, lhb: { fetched: 1, stopped: null, pending: [], days: 487 }, panel: { rederived_since: "2026-12-02" } } }));
  assert.deepEqual(await tacticsNightJob(j), { messages: [], note: "龙虎榜补了 1 天；面板从 2026-12-02 起重算过" });
  side = (await tacticsView(ctx)).side;
  assert.deepEqual([side.night!.ok, side.night!.rederived_since], [true, "2026-12-02"]);
  assert.deepEqual(panelRederives(ctx).map((e) => e.since), ["2026-12-02"], "面板因为晚到的数据重算过：记下来，账本据此判断要不要重算");

  // 今天已经补成：定时重试不再跑；手动点才再跑一趟；第二天要重新跑
  assert.match((await tacticsNightJob(j)).note!, /龙虎榜补了 1 天/);
  assert.equal(calls.length, 1);
  await tacticsNightJob({ ...j, manual: true });
  assert.equal(calls.length, 2);

  // 进程没跑成、被别的进程占着
  fakeBackfill(() => ({ ok: false, refused: { reason: "另一个进程正在回补「minute」，等它结束再跑", remedy: "等它结束" } }));
  await assert.rejects(tacticsNightJob({ ...j, day: "2026-12-02" }), /夜间补齐没做完：另一个进程正在回补「minute」，等它结束再跑；等它结束/);
  fakeBackfill(() => { throw new Error("spawn ENOENT"); });
  await assert.rejects(tacticsNightJob({ ...j, day: "2026-12-02" }), /夜间补齐没做完：spawn ENOENT/);

  const none = fakeBackfill();
  fakePython({ panel_status: () => ({ ok: true, result: { empty: true } }) });
  assert.match((await tacticsNightJob({ ...j, day: "2026-12-09" })).note!, /面板还是空的/);
  assert.equal(none.length, 0, "空面板不去联网");
}));

test("夜间补齐：17:30 那次面板没补到当天（盘后包发布晚了）先补面板，再补旁路数据；面板被别处占着就只补旁路数据", async () => withRoot(async (ctx, root) => {
  const calls = fakePython({ panel_update: () => ({ ok: true, result: { fetched: ["2026-12-04"], stopped: null, status: { last: "2026-12-04", failed: {} } } }) });
  const side = fakeBackfill();
  const done = await tacticsNightJob({ ctx, signal, day: "2026-12-04" });
  assert.deepEqual(side, [["prepanel"], ["daily"]], "题材成分快照 17:30 没落上的一起补上，再补旁路数据");
  assert.equal(calls.filter((c) => c.action === "panel_update").length, 1);
  assert.equal(done.note, "面板已补到 2026-12-04，这次补了 1 天");

  // 盘后包到 21:00 还没发布：照实写明，旁路数据照补
  fakePython();
  let again = fakeBackfill();
  assert.match((await tacticsNightJob({ ctx, signal, day: "2026-12-07" })).note!, /2026-12-07 的盘后包还没发布，面板只到 2026-12-03/);
  assert.deepEqual(again, [["prepanel"], ["daily"]]);

  // 面板正在别处更新（页面上点的）：不抢，只补旁路数据
  const panel = await coordination(root).tryHold("tactics/panel-update");
  again = fakeBackfill();
  const busy = fakePython();
  assert.match((await tacticsNightJob({ ctx, signal, day: "2026-12-08" })).note!, /面板正在别处更新，这一趟只补旁路数据/);
  assert.deepEqual(again, [["daily"]]);
  assert.equal(busy.some((c) => c.action === "panel_update"), false);
  await panel!();
}));

test("定时任务「战法数据夜间重算」（02:00，每天都看一眼）：股本全量、整条重算、列式文件同步走 backfill nightly；白天错过了不补跑；清回收区", async () => withRoot(async (ctx) => {
  const job = FINANCE_SCHEDULE.jobs.find((j) => j.id === "tactics_nightly_heavy")!;
  assert.deepEqual([job.at, job.everyDay], ["02:00", true]);
  fakePython();
  const night = (hm: string, day = "2026-12-05") => ({ ctx, signal, day, now: new Date(`${day}T${hm}:00+08:00`) });

  let calls = fakeBackfill(() => ({ ok: true, result: { capital: { fetched: 5100, failed: 0, new: 2, ex: 3, full: 5095, changed_ex: {} }, panel: { rederived_since: "2024-12-02", last: "2026-12-04" }, columnar: { ok: true } } }));
  // 周六凌晨照样跑（周五攒下的活）
  assert.deepEqual(await tacticsHeavyJob(night("02:00")), { messages: [], note: "股本重取 5100 只（新股 2、除权除息 3、每周全量 5095）；面板从 2024-12-02 起重算过" });
  assert.deepEqual(calls, [["nightly"]]);
  const side = (await tacticsView(ctx)).side;
  assert.deepEqual([side.heavy!.phase, side.heavy!.day, side.heavy!.ok, side.heavy!.queued], ["heavy", "2026-12-05", true, false]);
  assert.deepEqual(panelRederives(ctx).map((e) => e.since), ["2024-12-02"], "整条重算也记下来：账本据此从开始记账日重算");
  // 同一天重试不重复跑；没活的夜里很快结束
  await tacticsHeavyJob(night("02:10"));
  assert.equal(calls.length, 1);
  calls = fakeBackfill(() => ({ ok: true, result: { capital: { fetched: 0, failed: 0 }, panel: { rederived_since: null } } }));
  assert.deepEqual(await tacticsHeavyJob(night("02:00", "2026-12-06")), { messages: [], note: "没有要重算的" });

  // 回收区过期的战法在这里清掉（原来在面板更新里）
  const gone = await create(ctx);
  await act(ctx, { action: "delete", id: gone.id });
  const file = path.join(ctx.dataRoot, "tactics", "tactics.json");
  const store = JSON.parse(fs.readFileSync(file, "utf8")) as { trash: { deleted_at: string }[] };
  store.trash[0]!.deleted_at = "2026-10-01T00:00:00.000Z";
  fs.writeFileSync(file, JSON.stringify(store));
  await tacticsHeavyJob(night("02:00", "2026-12-06"));
  assert.deepEqual((await tacticsView(ctx)).trash.tactics, []);

  // 服务停了一夜、白天才起来：09:00–20:30 不补跑，留给下一个夜里；手动点照跑
  calls = fakeBackfill();
  assert.match((await tacticsHeavyJob(night("10:30", "2026-12-07"))).note!, /白天（09:00–20:30）不做整条重算这类重活，留给下一个夜里/);
  assert.match((await tacticsHeavyJob(night("20:29", "2026-12-07"))).note!, /留给下一个夜里/);
  assert.equal(calls.length, 0);
  await tacticsHeavyJob(night("20:30", "2026-12-07"));
  assert.equal(calls.length, 1, "晚上 20:30 以后补跑");
  await tacticsHeavyJob({ ...night("11:00", "2026-12-08"), manual: true });
  assert.equal(calls.length, 2);

  // 没补全：抛出原因，定时机制 10 分钟后再试
  fakeBackfill(() => ({ ok: true, result: { capital: { fetched: 10, failed: 3 }, panel: { error: "PanelBusy: 另一个任务正在写面板" } } }));
  await assert.rejects(tacticsHeavyJob(night("02:00", "2026-12-09")), /夜间重算没做完：面板重算：PanelBusy: 另一个任务正在写面板；股本有 3 只没取到/);
}));

test("夜里两趟和复盘补数这些大活共用重活名额：别的进程占着时排队（状态写「在排队」），轮到了才起 Python；一趟比任务上限长时后台接着做", async () => withRoot(async (ctx, root) => {
  const wait = tacticsLimits.jobWaitMs;
  const poll = heavySlotPoll.ms;
  tacticsLimits.jobWaitMs = 30;
  heavySlotPoll.ms = 10;
  try {
    fakePython({}, "2026-12-03");   // 面板已经到当天：夜间补齐只补旁路数据
    // 另一个进程（双进程形态下后台进程里的复盘补数）占着重活名额
    const other = await coordination(root).tryHold(HEAVY_SLOT_HOLD);
    assert.ok(other);
    const calls = fakeBackfill();
    const queued = await tacticsHeavyJob({ ctx, signal, day: "2026-12-05", now: new Date("2026-12-05T02:00:00+08:00") });
    assert.match(queued.note!, /夜间重算在排队，等复盘补数这些大活做完再开始，后台接着做完/);
    assert.deepEqual(calls, [], "名额没轮到：不起 Python");
    let side = (await tacticsView(ctx)).side;
    assert.deepEqual([side.running, side.heavy!.ok, side.heavy!.queued], [true, null, true]);
    // 这期间 21:00 那一趟、面板更新都等它
    await assert.rejects(tacticsNightJob({ ctx, signal, day: "2026-12-03" }), /另一趟旁路数据在排队.*等它结束再夜间补齐/);
    await other!();
    await tacticsSideIdle();
    assert.deepEqual(calls, [["nightly"]]);
    side = (await tacticsView(ctx)).side;
    assert.deepEqual([side.running, side.heavy!.ok, side.heavy!.queued], [false, true, false]);
    assert.equal(await coordination(root).held(HEAVY_SLOT_HOLD), false, "做完放出名额");

    // 轮到了、但一趟比任务上限长：不算失败，后台接着做；做完结果照常记下
    let finish!: (r: PyReply) => void;
    fakeBackfill(() => new Promise<PyReply>((resolve) => { finish = resolve; }));
    const long = await tacticsNightJob({ ctx, signal, day: "2026-12-03" });
    assert.match(long.note!, /夜间补齐还在补（已经 0 分钟），后台接着做完/);
    assert.equal(await coordination(root).held(HEAVY_SLOT_HOLD), true, "跑着的时候占着名额");
    finish({ ok: true, result: { ...SIDE_OK, minute: { fetched: 2, stopped: null, left: 0, days: 489 } } });
    await tacticsSideIdle();
    assert.deepEqual(await tacticsNightJob({ ctx, signal, day: "2026-12-03" }), { messages: [], note: "分钟线补了 2 天" });
  } finally { tacticsLimits.jobWaitMs = wait; heavySlotPoll.ms = poll; }
}));

test("定时任务「战法题材成分快照」（16:45）：只跑 backfill prepanel（不派生、不占重活名额）；取好了当天不重复取；比任务上限长时后台接着取；没取成抛出等重试", async () => withRoot(async (ctx, root) => {
  const job = FINANCE_SCHEDULE.jobs.find((j) => j.id === "tactics_prepanel")!;
  assert.deepEqual([job.at, job.everyDay === true], ["16:45", false]);
  const wait = tacticsLimits.jobWaitMs;
  tacticsLimits.jobWaitMs = 30;
  try {
    const py = fakePython();
    const j = { ctx, signal, day: "2026-12-03" };
    // 重活名额被复盘补数占着也不等：快照只联网取数
    const heavy = await coordination(root).tryHold(HEAVY_SLOT_HOLD);
    let calls = fakeBackfill(() => ({ ok: true, result: { calendar: { through: "2026-12-31" }, themes: { themes: 500 } } }));
    assert.deepEqual(await tacticsPreJob(j), { messages: [], note: "交易日历、题材成分快照都取好了" });
    assert.deepEqual(calls, [["prepanel"]]);
    assert.equal(py.some((c) => c.action === "panel_update"), false, "不碰面板");
    await heavy!();
    await tacticsPreJob(j);
    assert.equal(calls.length, 1, "当天取好了不重复取");

    // 没取成：抛出原因，定时机制 10 分钟后再试
    calls = fakeBackfill(() => ({ ok: true, result: { calendar: { through: "2026-12-31" }, themes: { error: "ConnectionError: 腾讯板块连不上" } } }));
    await assert.rejects(tacticsPreJob({ ...j, day: "2026-12-04" }), /交易日历、题材成分快照没做完：题材成分：ConnectionError: 腾讯板块连不上/);

    // 一趟比任务上限长：不算失败，后台接着取
    let finish!: (r: PyReply) => void;
    fakeBackfill(() => new Promise<PyReply>((resolve) => { finish = resolve; }));
    assert.match((await tacticsPreJob({ ...j, day: "2026-12-07" })).note!, /交易日历、题材成分快照还在补（已经 0 分钟），后台接着做完/);
    finish({ ok: true, result: { themes: { themes: 500 } } });
    await tacticsSideIdle();
    assert.deepEqual([(await tacticsView(ctx)).side.pre!.day, (await tacticsView(ctx)).side.pre!.ok], ["2026-12-07", true]);
  } finally { tacticsLimits.jobWaitMs = wait; }
}));

test("面板更新（17:30）用 16:45 取好的快照；那趟还在取就等它取完、没取成就自己再取一次并等到取完（不 20 秒就抛出重试）；再取还没取成也照常补面板", async () => withRoot(async (ctx) => {
  fakePython();
  const j = { ctx, signal, day: "2026-12-03" };
  // 16:45 那趟取好了：面板任务直接补面板，不再取快照
  let calls = fakeBackfill((args) => (args[0] === "prepanel" ? { ok: true, result: { themes: { themes: 500 } } } : { ok: true, result: SIDE_OK }));
  await tacticsPreJob(j);
  assert.equal((await tacticsPanelJob(j)).note, "面板已补到 2026-12-03，这次补了 1 天");
  assert.deepEqual(calls, [["prepanel"], ["daily"]]);

  // 16:45 那趟还在取（取得慢）：面板任务等它取完再补面板，一次就成，不抛出等 10 分钟
  fakePython({ panel_update: () => ({ ok: true, result: { fetched: ["2026-12-04"], stopped: null, status: { last: "2026-12-04", failed: {} } } }) });
  let finish!: (r: PyReply) => void;
  calls = fakeBackfill((args) => (args[0] === "prepanel" ? new Promise<PyReply>((resolve) => { finish = resolve; }) : { ok: true, result: SIDE_OK }));
  const wait = tacticsLimits.jobWaitMs;
  tacticsLimits.jobWaitMs = 30;
  try { assert.match((await tacticsPreJob({ ...j, day: "2026-12-04" })).note!, /还在补/); } finally { tacticsLimits.jobWaitMs = wait; }
  const panel = tacticsPanelJob({ ...j, day: "2026-12-04" });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls, [["prepanel"]], "还在跑的那一趟不重复起，面板等它");
  const refused = (await act(ctx, { action: "panel_update" })) as { refused: { reason: string } | null };
  assert.match(refused.refused!.reason, /旁路数据（题材成分、龙虎榜、分钟线、股本）正在回补/);
  finish({ ok: true, result: { calendar: { through: "2026-12-31" }, themes: { themes: 500 } } });
  assert.equal((await panel).note, "面板已补到 2026-12-04，这次补了 1 天");
  assert.deepEqual(calls, [["prepanel"], ["daily"]]);

  // 16:45 那趟（含重试）都没取成：面板任务自己再取一次；还是没取成也照常补面板，写明 21:00 再补
  fakePython({ panel_update: () => ({ ok: true, result: { fetched: ["2026-12-07"], stopped: null, status: { last: "2026-12-07", failed: {} } } }) });
  calls = fakeBackfill((args) => (args[0] === "prepanel" ? { ok: true, result: { calendar: { through: "2026-12-31" }, themes: { error: "ConnectionError: 腾讯板块连不上" } } } : { ok: true, result: SIDE_OK }));
  await assert.rejects(tacticsPreJob({ ...j, day: "2026-12-07" }), /题材成分：ConnectionError/);
  assert.equal((await tacticsPanelJob({ ...j, day: "2026-12-07" })).note, "交易日历、题材成分这次没取全（题材成分：ConnectionError: 腾讯板块连不上），面板照常更新，21:00 夜间补齐再补；面板已补到 2026-12-07，这次补了 1 天");
  assert.deepEqual(calls, [["prepanel"], ["prepanel"], ["daily"]], "16:45 一次、面板任务再取一次");
  // 面板这次补成了：重试不会再来；手动再点面板任务时（快照没取成）会再取一次
  assert.equal(tacticsLimits.preWaitMs >= 5 * 60_000, true, "等快照取完的时长够题材成分取一趟（约 5 分钟）");
}));

test("面板补到当天后接着取当天的龙虎榜、分钟线（不做股本全量）；同一天补成过就不再取；没补全抛出等重试", async () => withRoot(async (ctx) => {
  fakePython();
  const j = { ctx, signal, day: "2026-12-03" };
  let calls = fakeBackfill((args) => (args[0] === "prepanel" ? { ok: true, result: SIDE_OK } : { ok: true, result: { ...SIDE_OK, lhb: { fetched: 0, stopped: null, pending: ["2026-12-03"], days: 486 }, minute: { fetched: 1, stopped: null, left: 0, days: 487 }, panel: { rederived_since: "2026-12-03" } } }));
  const done = await tacticsPanelJob(j);
  assert.deepEqual(calls, [["prepanel"], ["daily"]]);
  assert.equal(done.note, "面板已补到 2026-12-03，这次补了 1 天；2026-12-03 的龙虎榜还没发布，下一趟再取；用到龙虎榜的条件这一天先按缺数据算；分钟线补了 1 天；面板从 2026-12-03 起重算过");
  const side = (await tacticsView(ctx)).side;
  assert.deepEqual([side.post!.phase, side.post!.day, side.post!.ok, side.pre!.day], ["post", "2026-12-03", true, "2026-12-03"]);
  // 同一天重试（或手动再点）：这一天的旁路数据已经补成，不再取
  await tacticsPanelJob(j);
  assert.equal(calls.length, 2);

  // 没补全：面板是补到了，但这次任务算没成，隔 10 分钟再来
  calls = fakeBackfill((args) => (args[0] === "prepanel" ? { ok: true, result: SIDE_OK } : { ok: true, result: { ...SIDE_OK, minute: { fetched: 0, stopped: { date: "2026-12-04", reason: "RuntimeError: 通达信服务器都连不上" }, left: 1, days: 487 } } }));
  fakePython({ panel_update: () => ({ ok: true, result: { fetched: ["2026-12-04"], stopped: null, status: { last: "2026-12-04", failed: {} } } }) });
  await assert.rejects(tacticsPanelJob({ ...j, day: "2026-12-04" }), /面板已补到 2026-12-04，这次补了 1 天；2026-12-04 的旁路数据没补全：分钟线停在 2026-12-04：RuntimeError: 通达信服务器都连不上/);

  // 页面点的更新面板同样接着取（不落快照：那是 16:45 的事）
  calls = fakeBackfill();
  fakePython({ panel_update: () => ({ ok: true, result: { fetched: ["2026-12-07"], stopped: null, status: { last: "2026-12-07", failed: {} } } }) });
  await act(ctx, { action: "panel_update" });
  await tacticsPanelIdle(); await tacticsSideIdle();
  assert.deepEqual(calls, [["daily"]]);
  assert.equal((await tacticsView(ctx)).side.post!.day, "2026-12-07");
  // 服务器上这一趟要 5 到 6 分钟：等的时长要够它做完，不然每天第一次都记成失败
  assert.ok(tacticsLimits.postWaitMs >= 8 * 60_000);
}));

test("口径升级（DERIVE_VERSION 变了）不新旧混算：17:30 面板只下载不派生、不算失败、不取当天旁路数据，写明今晚 21:00 补上；21:00 在重活名额里先整条重算，再补当天", async () => withRoot(async (ctx, root) => {
  const due = { since: "2024-12-02", version: 7, reason: "派生口径改到了第 7 版" };
  let upgraded = false;
  const statusOf = () => ({ ok: true as const, result: upgraded
    ? { empty: false, first: "2024-12-02", last: "2026-12-04", days: 486, rederive_due: null }
    : { empty: false, first: "2024-12-02", last: "2026-12-03", days: 485, rederive_due: due } });
  const py = fakePython({
    panel_status: statusOf,
    panel_update: () => ({ ok: true, result: { fetched: ["2026-12-04"], stopped: null, status: statusOf().result } }),
  });
  let calls = fakeBackfill((args) => (args[0] === "prepanel" ? { ok: true, result: { themes: { themes: 500 } } } : { ok: true, result: { ...SIDE_OK, panel: { rederived_since: null, deferred: due } } }));
  const j = { ctx, signal, day: "2026-12-04" };
  const panel = await tacticsPanelJob(j);
  assert.equal(panel.note, "口径升级，今晚 21:00 整条重算后补上今天（2024-12-02 起按旧口径算的日子要整条重算；新旧口径不混着算，重算之前面板先不往后算）；这次下载了 1 天，面板先停在 2026-12-03");
  assert.deepEqual(calls, [["prepanel"]], "今天没派生：当天的龙虎榜、分钟线留给 21:00");
  // 页面上点更新也一样：不接着取旁路数据
  await act(ctx, { action: "panel_update" });
  await tacticsPanelIdle(); await tacticsSideIdle();
  assert.deepEqual(calls, [["prepanel"]]);

  // 21:00：复盘补数占着重活名额时排队；轮到了先整条重算（今天一起算上），面板到了当天就不再补面板，再补旁路数据
  const wait = tacticsLimits.jobWaitMs, poll = heavySlotPoll.ms;
  tacticsLimits.jobWaitMs = 30; heavySlotPoll.ms = 10;
  try {
    const other = await coordination(root).tryHold(HEAVY_SLOT_HOLD);
    calls = fakeBackfill((args) => {
      if (args[0] === "rederive") { upgraded = true; return { ok: true, result: { panel: { rederived_since: "2024-12-02", last: "2026-12-04" }, columnar: { ok: true } } }; }
      return { ok: true, result: { ...SIDE_OK, lhb: { fetched: 1, stopped: null, pending: [], days: 487 } } };
    });
    assert.match((await tacticsNightJob(j)).note!, /夜间补齐在排队/);
    assert.deepEqual(calls, [], "名额没轮到不起整条重算");
    await other!();
    await tacticsSideIdle();
    assert.deepEqual(calls, [["rederive"], ["daily"]]);
    assert.equal(py.filter((c) => c.action === "panel_update").length, 2, "17:30 和页面上点的那两次；整条重算已经把今天算上，21:00 不再补面板");
    const night = (await tacticsView(ctx)).side.night!;
    assert.deepEqual([night.ok, night.notes, night.rederived_since], [true, ["口径升级，面板从 2024-12-02 起整条重算过", "龙虎榜补了 1 天"], "2024-12-02"]);
    assert.deepEqual(panelRederives(ctx).map((e) => e.since), ["2024-12-02"], "账本据此从头重算");
  } finally { tacticsLimits.jobWaitMs = wait; heavySlotPoll.ms = poll; }

  // 整条重算没做成：写明原因，抛出等重试；面板没到当天也不往后补（补了就是新旧混算）
  upgraded = false;
  calls = fakeBackfill((args) => (args[0] === "rederive" ? { ok: true, result: { panel: { error: "PanelBusy: 另一个任务正在写面板" } } } : { ok: true, result: { ...SIDE_OK, panel: { rederived_since: null, deferred: due } } }));
  await assert.rejects(tacticsNightJob({ ...j, day: "2026-12-07" }), /夜间补齐没做完：整条重算：面板重算：PanelBusy: 另一个任务正在写面板/);
  assert.deepEqual(calls, [["rederive"], ["daily"]]);
}));

test("本机补跑：口径升级时 17:30 不等 21:00 在后台整条重算；17:45 记完账本，今天凌晨 02:00 那趟没做成就在后台补做；手动不连带", async () => withRoot(async (ctx) => {
  const due = { since: "2024-12-02", version: 7, reason: "派生口径改到了第 7 版" };
  let upgraded = false;
  const statusOf = () => ({ ok: true as const, result: upgraded
    ? { empty: false, first: "2024-12-02", last: "2026-12-04", days: 486, rederive_due: null }
    : { empty: false, first: "2024-12-02", last: "2026-12-03", days: 485, rederive_due: due } });
  fakePython({ panel_status: statusOf });
  let calls = fakeBackfill((args) => {
    if (args[0] === "rederive") { upgraded = true; return { ok: true, result: { panel: { rederived_since: "2024-12-02", last: "2026-12-04" }, columnar: { ok: true } } }; }
    return { ok: true, result: SIDE_OK };
  });
  const j = { ctx, day: "2026-12-04", manual: false };
  const base = { messages: [], note: "口径升级，今晚 21:00 整条重算后补上今天" };

  // 手动「立即运行」不连带补跑
  assert.deepEqual(await localCatchUp({ ...j, manual: true }, "night", base), base);
  assert.deepEqual(calls, []);

  // 17:30：口径升级还没整条重算 → 马上在后台做 21:00 那一趟
  const out = await localCatchUp(j, "night", base);
  assert.match(out.note!, /本机不等 21:00：已在后台开始整条重算/);
  await tacticsSideIdle();
  assert.deepEqual(calls, [["rederive"], ["daily"]]);
  assert.deepEqual([(await tacticsView(ctx)).side.night!.day, (await tacticsView(ctx)).side.night!.ok], ["2026-12-04", true]);
  // 重算过了：再来不重复起；没有口径升级也不起
  assert.deepEqual(await localCatchUp(j, "night", base), base);
  assert.equal(calls.length, 2);

  // 17:45：今天凌晨那趟没做成 → 后台补做 backfill nightly；做过就不再起
  calls = fakeBackfill();
  const books = await localCatchUp(j, "heavy", { messages: [], note: "记了 1 个模式" });
  assert.equal(books.note, "记了 1 个模式；今天凌晨 02:00 的战法数据夜间重算没做成（电脑关着或白天开机跳过了），已在后台补做");
  await tacticsSideIdle();
  assert.deepEqual(calls, [["nightly"]]);
  assert.deepEqual(await localCatchUp(j, "heavy", { messages: [] }), { messages: [] });
  assert.equal(calls.length, 1);
  // 第二天凌晨 02:00 照常跑过：17:45 不再补
  await tacticsHeavyJob({ ctx, signal, day: "2026-12-07", now: new Date("2026-12-07T02:00:00+08:00") });
  assert.equal(calls.length, 2);
  assert.deepEqual(await localCatchUp({ ...j, day: "2026-12-07" }, "heavy", { messages: [] }), { messages: [] });
  assert.equal(calls.length, 2);

  // 定时清单里 17:30、17:45 两条接上了补跑
  const runOf = (id: string) => String(FINANCE_SCHEDULE.jobs.find((x) => x.id === id)!.run);
  assert.match(runOf("tactics_panel_update"), /localCatchUp\(j, "night"/);
  assert.match(runOf("tactics_mode_books"), /localCatchUp\(j, "heavy"/);
}));

test("旁路数据状态文件是旧版本写的（只有 pre、post 两趟）：照样读，新的两趟是空的", async () => withRoot(async (ctx, root) => {
  const run = { phase: "pre", day: "2026-12-12", started_at: "2026-12-12T08:05:00.000Z", finished_at: "2026-12-12T08:12:00.000Z", ok: true, problems: [], notes: ["龙虎榜补了 1 天"], rederived_since: null };
  fs.mkdirSync(path.join(root, "tactics"), { recursive: true });
  fs.writeFileSync(path.join(root, "tactics", "side-backfill.json"), JSON.stringify({ pre: run, post: null, rederived: [{ at: "2026-12-12T08:12:00.000Z", since: "2026-12-11" }, { at: 1 }] }));
  fakePython();
  const side = (await tacticsView(ctx)).side;
  assert.deepEqual([side.running, side.pre!.notes, side.post, side.night, side.heavy], [false, ["龙虎榜补了 1 天"], null, null, null]);
  assert.deepEqual(panelRederives(ctx), [{ at: "2026-12-12T08:12:00.000Z", since: "2026-12-11" }]);
}));

test("规则文字的写法改了：已存版本在打开战法页时、旧报告在打开时按新写法重渲染一次，规则本身不动", async () => withRoot(async (ctx, root) => {
  const rendered = (t: Record<string, unknown>) => ({ valid: t.scope !== "bad", rules: [{ section: "择股", text: "首封时间 ≤ 10:00" }], rules_text: ["【择股】首封时间 ≤ 10:00"] });
  const calls = fakePython({ render: (req) => ({ ok: true, result: { items: (req.tactics as Record<string, unknown>[]).map(rendered) } }) });
  const t = await create(ctx);
  const record = await runOnce(ctx, { tactic_id: t.id });
  assert.equal(calls.filter((c) => c.action === "render").length, 0, "新存的版本、新跑的报告已经是新写法");
  // 模拟升级前存下的数据：版本和报告都没有 rules_rev，文字是旧写法
  const storeFile = path.join(root, "tactics", "tactics.json");
  const store = JSON.parse(fs.readFileSync(storeFile, "utf8"));
  const v = store.tactics[0].versions[0];
  delete v.rules_rev; v.rules = [{ section: "择股", text: "首封时间 ≤ 1000" }]; v.rules_text = ["【择股】首封时间 ≤ 1000"];
  fs.writeFileSync(storeFile, JSON.stringify(store));
  const runFile = path.join(root, "tactics", "runs", t.id, `${record.run_id}.json`);
  const run = JSON.parse(fs.readFileSync(runFile, "utf8"));
  delete run.rules_rev; run.report.rules = [{ section: "择股", text: "首封时间 ≤ 1000" }];
  fs.writeFileSync(runFile, JSON.stringify(run));

  const view = await tacticsView(ctx);
  assert.deepEqual(view.tactics[0]!.versions[0]!.rules, [{ section: "择股", text: "首封时间 ≤ 10:00" }]);
  assert.deepEqual(view.tactics[0]!.versions[0]!.rules_text, ["【择股】首封时间 ≤ 10:00"]);
  assert.deepEqual(view.tactics[0]!.versions[0]!.tactic, v.tactic, "规则本身不动");
  await tacticsView(ctx);
  assert.equal(calls.filter((c) => c.action === "render").length, 1, "存回去了，下次不再重渲染");

  const again = (await act(ctx, { action: "run_get", run_id: record.run_id })) as RunRecord;
  assert.deepEqual((again.report as { rules: unknown }).rules, [{ section: "择股", text: "首封时间 ≤ 10:00" }]);
  assert.equal(JSON.parse(fs.readFileSync(runFile, "utf8")).rules_rev, 2);
  await act(ctx, { action: "run_get", run_id: record.run_id });
  assert.equal(calls.filter((c) => c.action === "render").length, 2, "报告也只重渲染一次");
}));

test("条件的可选项改了：过不了现在校验的已存版本记下要改哪里，原来的规则和文字不动，也不反复去问；改好存成新版本就没有这一条", async () => withRoot(async (ctx, root) => {
  const problem = "「游资名」里有不能再选的：「T王」归到席位类型「拉萨天团」。删掉它，或换成能选的；要看拉萨天团，改用条件「龙虎榜席位类型」";
  const usesOld = (t: Record<string, unknown>) => JSON.stringify(t).includes("T王");
  const calls = fakePython({ render: (req) => ({ ok: true, result: { items: (req.tactics as Record<string, unknown>[]).map((t) => usesOld(t)
    ? { valid: false, problems: [problem], rules: [], rules_text: [] } : { valid: true, rules: [{ section: "择股", text: "收盘涨停" }], rules_text: ["【择股】收盘涨停"] }) } }) });
  const old = await create(ctx, { ...AST, name: "跟着席位走", stock: { mode: "all", items: [{ ind: "lhb_hot_money", op: "is", value: "T王" }] } });
  const fine = await create(ctx);
  // 换可选项之前存下的：版本号停在上一版写法
  const file = path.join(root, "tactics", "tactics.json");
  const store = JSON.parse(fs.readFileSync(file, "utf8")) as { tactics: { versions: Record<string, unknown>[] }[] };
  for (const t of store.tactics) t.versions[0]!.rules_rev = 3;
  fs.writeFileSync(file, JSON.stringify(store));

  const versionOf = (view: TacticsView, id: string) => view.tactics.find((t) => t.id === id)!.versions.at(-1)!;
  let view = await tacticsView(ctx);
  assert.deepEqual(versionOf(view, old.id).problems, [problem]);
  assert.deepEqual([versionOf(view, old.id).tactic, versionOf(view, old.id).rules_text], [store.tactics.find((t) => usesOld(t))!.versions[0]!.tactic, ["【选股范围】独立个股"]], "规则和原来的文字都留着，用户看得到自己填过什么");
  assert.equal("problems" in versionOf(view, fine.id), false);
  await tacticsView(ctx);
  assert.equal(calls.filter((c) => c.action === "render").length, 1);

  await act(ctx, { action: "save", id: old.id, base_version: 1, tactic: { ...AST, name: "跟着席位走", stock: { mode: "all", items: [{ ind: "lhb_seat_type", op: "is", value: "retail" }] } } });
  view = await tacticsView(ctx);
  assert.deepEqual([versionOf(view, old.id).version, "problems" in versionOf(view, old.id)], [2, false]);
}));

test("冻结实验保留原报告，禁止跨账号读取、重复冻结和倒填历史验证", async () => withRoot(async (ctx,root) => {
  const sessions = ["2026-11-30","2026-12-01","2026-12-02"];
  fakePython({ panel_status: () => ({ok:true,result:{sessions,last:sessions.at(-1)}}) });
  const panel = path.join(root,"tactics","panel");
  fs.mkdirSync(panel,{recursive:true});
  fs.writeFileSync(path.join(panel,"meta.json"),JSON.stringify({snapshot:"a".repeat(64)}));
  const target={preset:"first_board"};
  const first=await runOnce(ctx,target);
  const request={action:"freeze",run_id:first.run_id,question:"后续名单重叠多少？"};
  const a=await act(ctx,request) as {frozen:{id:string;forward_days:number}};
  assert.equal(a.frozen.forward_days,0);
  assert.deepEqual(await act(ctx,request),a);
  await assert.rejects(act(ctx,{action:"forward",id:a.frozen.id}),/没有发布/);
  const other = {...ctx,dataRoot:path.join(root,"another")};
  await assert.rejects(act(other,request));
  await assert.rejects(act(other,{action:"forward",id:a.frozen.id}));
  for (let i=0; i<20; i++) await runOnce(ctx,target);
  assert.equal((await act(ctx,{action:"run_get",run_id:first.run_id}) as RunRecord).status,"done");
  fs.writeFileSync(path.join(panel,"meta.json"),JSON.stringify({snapshot:"b".repeat(64)}));
  const last=await runOnce(ctx,target);
  const result=await act(ctx,{action:"compare_runs",run_id:last.run_id,previous_id:first.run_id}) as {comparable:boolean;reasons:string[]};
  assert.equal(result.comparable,false);
  assert.ok(result.reasons.includes("数据快照变化"));
  await assert.rejects(act(other,{action:"forget_freeze",id:a.frozen.id}));
  await act(ctx,{action:"forget_freeze",id:a.frozen.id});
  assert.deepEqual(await act(ctx,{action:"frozen",...target}),{items:[]});
  await assert.rejects(act(other,{action:"compare_runs",run_id:last.run_id,previous_id:first.run_id}));
}));

test("预检按开市日缺口、指标依赖及实际覆盖阻断，不能把缺失项当成零",async()=>withRoot(async ctx=>{
  fakePython({panel_status:()=>({ok:true,result:{sessions:["2026-12-01","2026-12-03"],last:"2026-12-03",
    missing_sessions:["2026-12-02"],coverage:{minute:[]}}}),
    indicators:()=>({ok:true,result:{indicators:[{id:"zt",group:"minute"}]}})});
  const result = await act(ctx,{action:"preflight",preset:"first_board",settings:SETTINGS}) as {ready:boolean;blockers:string[]};
  assert.equal(result.ready,false);
  assert.match(result.blockers.join("|"),/日历.*分钟/);
  // 用到席位的战法：席位历史还没取到的日子写成「龙虎榜席位仅覆盖几天」，一天都没有就不让跑
  const days = ["2026-12-01", "2026-12-02", "2026-12-03"];
  const side = async (group: "lhb" | "seat", covered: string[]) => {
    fakePython({ panel_status: () => ({ ok: true, result: { sessions: days, last: days[2], coverage: { lhb: days, [group]: covered } } }),
      indicators: () => ({ ok: true, result: { indicators: [{ id: "zt", group, data_start: "2022-01-04" }] } }) });
    return await act(ctx, { action: "preflight", preset: "first_board", settings: SETTINGS }) as { ready: boolean; blockers: string[]; warnings: string[]; needs: { key: string; first: string | null; days: number }[] };
  };
  assert.ok((await side("seat", ["2026-12-03"])).warnings.includes("龙虎榜席位仅覆盖 1/3 日，缺失读数不计有效样本"));
  assert.ok((await side("seat", [])).blockers.includes("龙虎榜席位在所选区间无覆盖"));
  // 当天的龙虎榜还没取到：只少最后一天，前面的照样能跑
  const late = await side("lhb", days.slice(0, 2));
  assert.equal(late.ready, true);
  assert.ok(late.warnings.includes("龙虎榜仅覆盖 2/3 日，缺失读数不计有效样本"));
  assert.deepEqual(late.needs.filter(n => n.key === "lhb").map(n => [n.first, n.days]), [["2026-12-01", 2]]);
  await assert.rejects(act(ctx,{action:"preview",preset:"first_board",omit:"stock.-1"}),/有效条件/);
  await assert.rejects(act(ctx,{action:"replay_until",preset:"first_board",code:"01"}),/6 位/);
}));

test("轮询新任务不展开上一次报告；上一条中断不会被同一战法的新占位唤醒", async () => withRoot(async (ctx, root) => {
  fakePython();
  const { id } = await create(ctx);
  const first = await runOnce(ctx, { tactic_id:id });
  const previous = await runOnce(ctx, { tactic_id:id });
  const file = path.join(root, "tactics", "runs", id, first.run_id + ".json");
  fs.writeFileSync(file, JSON.stringify({ ...first, status:"running", report:null, stats:null }));
  let finish!: (reply:PyReply) => void;
  const gate = new Promise<PyReply>(resolve => { finish = resolve; });
  fakePython({ run: () => gate });
  const started = await act(ctx, { action:"run", tactic_id:id, settings:SETTINGS }) as RunSummary;
  try {
    const old = await act(ctx, { action:"run_get", run_id:first.run_id }) as RunRecord;
    assert.equal(old.status,"failed");
    const now = await act(ctx, { action:"run_get", run_id:started.run_id, samples:false }) as RunRecord;
    assert.equal(now.status,"running");
    assert.equal(now.previous?.run_id,previous.run_id);
    assert.equal(now.previous_report,null);
  } finally { finish({ok:true,result:report()}); }
  await tacticsIdle();
  const done = await act(ctx, { action:"run_get", run_id:started.run_id, samples:false }) as RunRecord;
  assert.equal(done.status,"done");
  assert.ok(done.previous_report);
}));

test("轮询恰逢另一份服务落盘并归还名额时，以真实完成报告为准", async () => withRoot(async (ctx, root) => {
  fakePython();
  const {id} = await create(ctx);
  const prior = await runOnce(ctx, {tactic_id:id});
  const file = path.join(root,"tactics","runs",id,prior.run_id + ".json");
  const final = fs.readFileSync(file);
  fs.writeFileSync(file,JSON.stringify({ ...prior, status:"running", stats:null, report:null }));
  const fallback = coordination(root);
  let returned = false;
  setCoordinationBackend(() => ({
    ...fallback, async held(name) {
      if (name === `tactics/run/${id}`) {
        returned = true;
        fs.writeFileSync(file,final);
      }
      return false;
    },
  }));
  try {
    const record = await act(ctx, {action:"run_get", run_id:prior.run_id}) as RunRecord;
    assert.ok(returned);
    assert.equal(record.status,"done");
    assert.equal(record.stats?.n, prior.stats?.n);
  } finally { setCoordinationBackend(null); }
}));
