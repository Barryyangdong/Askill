import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { INTERRUPTED, acquireRunSlot, tacticsAction, tacticsDeps, tacticsIdle, type PyReply } from "../src/finance/tactics.ts";
import type { ServiceContext } from "../src/service.ts";
import { docKind, setUserStoreBackend, userStore } from "../src/user_store.ts";
import { runViewAction } from "../src/views.ts";
import { useMemoryCoordination } from "./helpers/memory_coordination.ts";

const settings = {
  start: "2025-10-21", end: "2025-10-22", capital: 200000, scales: [1.1, 0.9, 0, 1],
  cap: 55, target: 45, addCap: 65, add: true, review: 950, slots: 3,
};
type Job = { run_id: string; kind: string; version: number; solo?: number; progress?: unknown };
type Done = Job & { settings: typeof settings; result: typeof result };
type View = {
  running: Job | null; last_run: Done | null; last_live: Done | null; last_solo: Done | null;
  settings: typeof settings | null; version: number; error: string | null; errorKind?: string;
};
const status = { version: "1.0", days: [settings.start, settings.end], warnings: [] };
const result = {
  ...status, summary: { ret: -0.5, dd: 1, final: 199000, entries: 1, avg: 18, fees: 20, missing: 0 },
  curve: [
    { date: settings.start, equity: 200000, holdings: { "600001": 100 } },
    { date: settings.end, equity: 199000, holdings: {} },
  ],
  coverage: [], skips: [], trades: [], signals: [],
};
const reply: PyReply = { ok: true, result };

function setup(t: TestContext) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tactics-intraday-"));
  const ctx: ServiceContext = { dataRoot, repoRoot: dataRoot, python: "python3", node: process.execPath };
  const original = tacticsDeps.intraday;
  t.after(async () => {
    await tacticsIdle();
    setUserStoreBackend(null);
    tacticsDeps.intraday = original;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  const calls: Record<string, unknown>[] = [];
  tacticsDeps.intraday = async (_ctx, req) => {
    calls.push(req);
    if (req.action === "live") {
      const now = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      return { ok: true, result: { ...result, asOf: now + "T11:00:00+08:00",
        curve: [result.curve[0], { ...result.curve[1], date: now }] } };
    }
    return req.action === "status" ? { ok: true, result: status } : reply;
  };
  const act = (action: string, body = {}) => tacticsAction(ctx, { action: "intraday_" + action, ...body }, new AbortController().signal) as Promise<View>;
  const run = async (action: string, base_version: number, rest = {}) => {
    await act(action, { base_version, settings, ...rest });
    await tacticsIdle();
    return act("get");
  };
  return { ctx, calls, act, run };
}

test("分时账户首次进入不计算，日期读取不带参数，保存用版本锁，过程不写台账", async t => {
  const { act, calls, ctx } = setup(t);
  assert.deepEqual(await act("get"), { ok: true, version: 0, settings: null, running: null, last_run: null, last_solo: null, last_live: null, error: null });
  assert.equal(calls.length, 0);
  assert.deepEqual(await act("status", { settings, action_override: "live" }), { ok: true, result: status });
  assert.deepEqual(calls, [{ action: "status" }]);
  const v1 = await act("save", { settings, base_version: 0 });
  assert.deepEqual([v1.version, v1.settings], [1, settings]);
  await assert.rejects(act("save", { settings: { ...settings, add: false }, base_version: 0 }), /已在别处更新/);
  assert.equal((await act("save", { settings, base_version: 1 })).version, 1);
  assert.equal((await act("save", { settings: { ...settings, add: false }, base_version: 1 })).version, 2);
  assert.equal(docKind("tactic-intraday").sealed, true);
  assert.equal(fs.existsSync(path.join(ctx.dataRoot, "ledger")), false);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(ctx.dataRoot, "tactics/intraday/account.json")).mode & 0o777, 0o600);
});

test("非法日期、倍率、仓位、复核时点、未启用单组都拒绝，未占用回测名额或改变存档", async t => {
  const { act, calls } = setup(t);
  for (const invalid of [
    { scales: [0, 0, 0, 0] }, { scales: [1, 1, 1] }, { scales: [0.4, 1, 1, 1] }, { scales: ["1", 1, 1, 1] },
    { start: "2025-09-31" }, { end: "2999-01-01" }, { end: "2025-10-20" }, { add: "on" }, { cap: 70 },
    { target: 51, addCap: 50 }, { slots: 2.5 }, { review: 956 }, { capital: 9999 }, { capital: 1e9 },
    { addTypes: [0, true, true] }, { addTypes: [true] }, { addTypes: [false,false,false] }, { slippageBps: 7 },
  ]) await assert.rejects(act("run", { settings: { ...settings, ...invalid }, base_version: 0 }));
  await assert.rejects(act("solo", { settings, base_version: 0, solo: 2 }), /已启用/);
  await assert.rejects(act("prepare", { settings, base_version: 0, solo: 2 }), /已启用/);
  assert.equal((await act("get")).version, 0);
  assert.equal(calls.length, 0);
});

test("选择部分加仓并提高滑点，独立传给分时引擎", async t => {
  const { run, calls } = setup(t);
  const custom = { ...settings, addTypes: [true,false,true], slippageBps: 30 };
  const v = await run("run", 0, { settings: custom });
  assert.deepEqual(calls[0], { action: "backtest", ...custom });
  assert.deepEqual(v.last_run?.settings, custom);
});

test("只传白名单参数，组合、单组、盘中相互独立，同一配置的重跑不产生新版本", async t => {
  const { ctx, act, calls, run } = setup(t);
  const stored = userStore(path.join(ctx.dataRoot, "alternate"));
  setUserStoreBackend(dir => dir === ctx.dataRoot ? stored : null);
  const full = await run("run", 0, { settings: { ...settings, action: "prepare", state: {}, entries: [] } });
  assert.equal(full.error, null);
  assert.deepEqual(calls[0], { action: "backtest", ...settings });
  assert.deepEqual(full.last_run?.result, result);
  const single = await run("solo", 1, { settings: { ...settings, add: false }, solo: 1 });
  assert.deepEqual(calls[1], { action: "backtest", ...settings, add: false, scales: [0, 0.9, 0, 0] });
  assert.deepEqual(single.settings, settings);
  assert.deepEqual(single.last_run, full.last_run);
  assert.deepEqual([single.last_solo?.solo, single.last_solo?.settings.add], [1, false]);
  const live = await run("live", 1);
  assert.deepEqual(calls[2], { action: "live", ...settings });
  assert.equal(live.version, 1);
  assert.equal(live.last_live?.kind, "live");
  const repeat = await run("run", 1);
  assert.notEqual(repeat.last_run?.run_id, full.last_run?.run_id);
  assert.deepEqual(repeat.last_solo, single.last_solo);
  assert.deepEqual(repeat.last_live, live.last_live);
  const filled = await run("prepare", 1, { solo: 0, settings: { ...settings, target: 35 } });
  assert.deepEqual(calls.at(-1), { action: "prepare", ...settings, target: 35, scales: [1.1, 0, 0, 0] });
  assert.deepEqual([filled.last_solo?.kind, filled.last_solo?.solo, filled.version], ["solo", 0, 1]);
  assert.deepEqual([filled.last_run, filled.settings], [repeat.last_run, settings]);
  tacticsDeps.intraday = async () => ({ ok: false, error: "回补失败" });
  const failed = await run("prepare", 1, { solo: 0 });
  assert.deepEqual([failed.errorKind, failed.last_solo], ["solo", filled.last_solo]);
  assert.equal((await stored.docs.list("tactic-intraday")).length, 4);
  assert.equal(fs.existsSync(path.join(ctx.dataRoot, "tactics/intraday")), false);
  setUserStoreBackend(null);
  assert.equal((await act("get")).version, 0);
});

test("分时回补独占、轻量轮询、取消跨任务隔离，完成后同配置补齐更新组合报告", async t => {
  const { ctx, act, run } = setup(t);
  const prev = await run("run", 0);
  const locks = useMemoryCoordination();
  t.after(locks.restore);
  const tick = { done: 1, total: 2, day: settings.start };
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  const original = tacticsDeps.intraday;
  tacticsDeps.intraday = async (_, req, opts) => {
    assert.equal(req.action, "prepare");
    assert.equal(opts.timeoutMs, 3600000);
    opts.onLine?.("warning");
    opts.onLine?.(JSON.stringify({ ...tick, skip: "other stderr" }));
    resolve();
    return new Promise(done => opts.signal!.addEventListener("abort", () => done(reply), { once: true }));
  };
  const pending = await act("prepare", { base_version: 1, settings });
  await promise;
  const id = pending.running!.run_id;
  const poll = await act("get", { poll: true });
  assert.deepEqual(Object.keys(poll).sort(), ["ok", "running"]);
  assert.deepEqual(poll.running?.progress, tick);
  const other = await acquireRunSlot(ctx);
  assert.ok(other);
  assert.equal(await acquireRunSlot(ctx), null);
  await other();
  await assert.rejects(act("live", { base_version: 1, settings }), /正在计算/);
  await assert.rejects(act("save", { base_version: 1, settings }), /正在计算/);
  assert.equal((await act("cancel", { run_id: "other" })).running?.run_id, id);
  const cancelled = await act("cancel", { run_id: id });
  assert.match(cancelled.error!, /取消/);
  assert.deepEqual(cancelled.last_run, prev.last_run);
  assert.equal(cancelled.running, null);
  assert.deepEqual([locks.holds.size, locks.flags.size], [0, 0]);
  tacticsDeps.intraday = original;
  assert.equal((await run("prepare", 1)).last_run?.kind, "prepare");
});

test("回测名额已满时不假装已保存，丢失单份结果仍可读取账户和重跑", async t => {
  const { ctx, run, act, calls } = setup(t);
  const a = await acquireRunSlot(ctx), b = await acquireRunSlot(ctx);
  assert.ok(a && b);
  try {
    await assert.rejects(act("run", { base_version: 0, settings }), /已有|已经有/);
    assert.deepEqual([(await act("get")).version, calls.length], [0, 0]);
  } finally { await Promise.all([a(), b()]); }
  const full = await run("run", 0);
  const solo = await run("solo", 1, { solo: 0 });
  await userStore(ctx.dataRoot).docs.remove("tactic-intraday", full.last_run!.run_id);
  const view = await act("get");
  assert.match(view.error!, /分时结果缺失/);
  assert.deepEqual([view.last_run, view.last_solo, view.version], [null, solo.last_solo, 1]);
  assert.equal((await run("run", 1)).error, null);
});

test("行情变化、缺行情、输出损坏和进程中断都会显式报错，不覆盖已核验结果", async t => {
  const { ctx, run, act } = setup(t);
  const prev = await run("run", 0);
  tacticsDeps.intraday = async () => ({ ok: false, error: "今日休市" });
  let v = await run("live", 1);
  assert.equal(v.error, "今日休市");
  assert.equal(v.errorKind, "live");
  assert.equal(v.last_live, null);
  tacticsDeps.intraday = async () => reply;
  assert.match((await run("live", 1)).error!, /未取得当日行情/);
  assert.match((await run("run", 1, { settings: { ...settings, start: "2025-10-17" } })).error!, /所选区间/);
  await act("save", { base_version: 2, settings });
  tacticsDeps.intraday = async () => ({ ok: true, result: { ...result, summary: { ...result.summary, final: 220000 } } });
  assert.match((await run("run", 3)).error!, /不一致/);
  tacticsDeps.intraday = async () => ({ ok: true, result: { ...result, curve: [] } });
  assert.match((await run("run", 3)).error!, /不完整/);
  tacticsDeps.intraday = async () => {
    const dir = path.join(ctx.dataRoot, "tactics/panel");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "meta.json"), "{}");
    return reply;
  };
  assert.match((await run("run", 3)).error!, /变化/);
  await userStore(ctx.dataRoot).docs.update("tactic-intraday", "account", body => ({
    body: JSON.stringify({ ...JSON.parse(body!), running: { run_id: "dead", kind: "run" } }), result: null,
  }));
  v = await act("get", { poll: true });
  assert.deepEqual([v.running, v.error, v.errorKind, v.last_run], [null, INTERRUPTED, "run", prev.last_run]);
});

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const python = path.join(repoRoot, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
test("真实分时子进程只读取指定市场目录，没有日线时给出补齐提示，不写零收益", {
  skip: fs.existsSync(python) ? false : "没有 .venv",
}, async t => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "intraday-empty-"));
  t.after(async () => { await tacticsIdle(); fs.rmSync(dataRoot, { recursive: true, force: true }); });
  const ctx = { dataRoot, repoRoot, python, node: process.execPath };
  const post = (action: string, body = {}) => runViewAction(ctx, "tactics", { action, ...body }, new AbortController().signal);
  const status = await post("intraday_status") as { result: { days: string[]; warnings: string[] } };
  assert.deepEqual(status.result.days, []);
  assert.ok(status.result.warnings.length > 0);
  await post("intraday_run", { settings, base_version: 0 });
  await tacticsIdle();
  const state = await post("intraday_get") as View;
  assert.deepEqual([state.errorKind, state.last_run], ["run", null]);
  assert.match(state.error!, /交易日|行情/);
});
