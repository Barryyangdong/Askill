/**
 * 双进程形态:本机 API 只处理 HTTP,定时任务与后台服务在 worker 进程;两者由启动器各自守护、互不牵连,
 * 状态经数据目录交接(见 background_services.ts / finance/shortline/monitor_state.ts)。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createApiServer } from "../src/api.ts";
import { backgroundInSeparateProcess, registerBackgroundService } from "../src/background_services.ts";
import { notifyAction, notifyOverview, startScheduler, type ScheduleDef } from "../src/notify.ts";
import { ownershipHeld } from "../src/process_ownership.ts";
import { ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { createShutdownMonitor, startupChildEnvs, stopSupervised, superviseBackend, WORKER_GIVE_UP_NOTE } from "../src/startup.ts";
import { RESTART_EXIT_CODE } from "../src/supervisor.ts";
import { runView, runViewAction } from "../src/views.ts";
import { startWorker } from "../src/worker.ts";
import { alertsFile, resetWatchState, shortlineWatchAct } from "../src/finance/shortline/watch.ts";
import { controlFile, liveWatchFile, loopOwnerFile, resetMonitorState } from "../src/finance/shortline/monitor_state.ts";

const signal = new AbortController().signal;

function tmpCtx(): ServiceContext {
  return { repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-split-")), python: "/nonexistent/python-for-test", node: process.execPath };
}

/** 假子进程 + 假定时器:看守护器怎么重启,不起真进程 */
function fakeBackend(maxFailures = 5) {
  const spawned: Record<"api" | "worker", (EventEmitter & { pid: number })[]> = { api: [], worker: [] };
  const timers: { fn: () => void; ms: number }[] = [];
  const logs: string[] = [];
  let pid = 100;
  const make = (kind: "api" | "worker") => () => {
    const c = Object.assign(new EventEmitter(), { pid: pid++ });
    spawned[kind].push(c);
    return c as unknown as ChildProcess;
  };
  const sups = superviseBackend({
    spawnApi: make("api"), spawnWorker: make("worker"), log: (l) => logs.push(l),
    supervisor: {
      maxFailures, now: () => 0,
      setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
      clearTimer: (h) => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1); },
    },
  });
  return { ...sups, spawned, timers, logs };
}

test("后台进程崩溃只重启它自己:本机 API 不受影响,关停监视器不触发", () => {
  const b = fakeBackend();
  const ui = new EventEmitter();
  const monitor = createShutdownMonitor(b.api, ui, new EventEmitter() as unknown as NodeJS.Process);
  let settled = false;
  void monitor.wait.then(() => { settled = true; });
  assert.equal(b.spawned.api.length, 1);
  assert.equal(b.spawned.worker.length, 1);
  b.spawned.worker[0]!.emit("exit", null, "SIGKILL");
  assert.equal(b.timers.length, 1, "只给后台进程安排了一次重启");
  b.timers.shift()!.fn();
  assert.equal(b.spawned.worker.length, 2, "后台进程被拉起");
  assert.equal(b.spawned.api.length, 1, "API 没被重启");
  assert.equal(b.api.current, b.spawned.api[0] as unknown as ChildProcess, "API 还是原来那个进程");
  assert.match(b.logs.join("\n"), /后台进程异常退出/);
  return Promise.resolve().then(() => { assert.equal(settled, false); monitor.dispose(); stopSupervised([b.api, b.worker], () => undefined); });
});

test("本机 API 崩溃只重启 API:后台进程(定时任务、持续监测)一直在跑", () => {
  const b = fakeBackend();
  b.spawned.api[0]!.emit("exit", 1, null);
  assert.equal(b.timers.length, 1);
  b.timers.shift()!.fn();
  assert.equal(b.spawned.api.length, 2);
  assert.equal(b.spawned.worker.length, 1, "后台进程没被动过");
  assert.equal(b.worker.current, b.spawned.worker[0] as unknown as ChildProcess);
  stopSupervised([b.api, b.worker], () => undefined);
});

test("API 以 75 退出(更新完成)照旧请求整套重启;关停时两个守护器都不再重启并结束各自的子进程", async () => {
  const b = fakeBackend();
  const ui = new EventEmitter();
  const monitor = createShutdownMonitor(b.api, ui, new EventEmitter() as unknown as NodeJS.Process);
  b.spawned.api[0]!.emit("exit", RESTART_EXIT_CODE, null);
  assert.deepEqual(await monitor.wait, { kind: "restart" });
  monitor.dispose();
  const killed: number[] = [];
  stopSupervised([b.api, b.worker], (c) => killed.push(c.pid!));
  assert.deepEqual(killed, [b.spawned.worker[0]!.pid], "API 已经自己退出,只剩后台进程要结束");
  b.spawned.worker[0]!.emit("exit", 143, null);
  assert.equal(b.timers.length, 0, "关停后后台进程退出不触发重启");
});

test("后台进程连续失败放弃重启:只打一行说明,页面和 API 继续用", async () => {
  const b = fakeBackend(2);
  const ui = new EventEmitter();
  const monitor = createShutdownMonitor(b.api, ui, new EventEmitter() as unknown as NodeJS.Process);
  let settled = false;
  void monitor.wait.then(() => { settled = true; });
  b.spawned.worker[0]!.emit("exit", 1, null);
  b.timers.shift()!.fn();
  b.spawned.worker[1]!.emit("exit", 1, null);
  assert.equal(b.worker.done, true);
  assert.ok(b.logs.some((l) => l.includes(WORKER_GIVE_UP_NOTE)), "说明定时任务和监测暂停、页面仍可用");
  await Promise.resolve();
  assert.equal(settled, false, "不连累页面和 API");
  assert.equal(b.api.done, false);
  monitor.dispose();
  stopSupervised([b.api, b.worker], () => undefined);
});

test("启动器给 API 与后台进程的环境都标明双进程形态;没有这个标记(Windows 启动脚本、直接运行 api.ts)仍是单进程", () => {
  const local = startupChildEnvs({ PATH: "/usr/bin" }, null, null);
  assert.equal(backgroundInSeparateProcess(local.apiEnv), true);
  const remote = startupChildEnvs({}, { token: "t".repeat(43) }, "https://x.example");
  assert.equal(backgroundInSeparateProcess(remote.apiEnv), true);
  assert.equal(remote.apiEnv.VRA_ACCESS_TOKEN, undefined, "后台进程用 apiEnv:同样拿不到访问口令");
  assert.equal(backgroundInSeparateProcess({}), false);
  const source = fs.readFileSync(path.join(process.cwd(), "src", "startup.ts"), "utf8");
  assert.match(source, /const spawnWorker = \(\) => spawn\(process\.execPath, \["orchestrator\/src\/worker\.ts"\], \{\s*cwd: repoRoot, env: apiEnv, detached/);
});

test("后台进程按拍跑定时任务;停下后调度标记释放、不再有拍", async () => {
  const ctx = tmpCtx();
  try {
    let beats = 0;
    const def: ScheduleDef = { timeZone: "Asia/Shanghai", gateNote: "", gate: async () => ({ status: "open" }), jobs: [], beat: async () => { beats++; } };
    let servicesStarted = 0, servicesStopped = 0, poolsClosed = 0;
    const worker = startWorker(ctx, {
      env: {},
      startScheduler: (c) => startScheduler(c, { def, intervalMs: 20, firstDelayMs: 0, log: () => undefined }),
      startServices: () => { servicesStarted++; return () => { servicesStopped++; }; },
      closePools: async () => { poolsClosed++; },
    });
    for (let i = 0; i < 100 && beats < 3; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(beats >= 3, `跑了 ${beats} 拍`);
    assert.equal(servicesStarted, 1);
    assert.equal((await notifyOverview(ctx, { def })).scheduler.running, true);
    assert.equal(ownershipHeld(path.join(fs.realpathSync(ctx.dataRoot), "notify", "scheduler.owner")), true);
    await worker.stop();
    await worker.stop();
    assert.deepEqual([servicesStopped, poolsClosed], [1, 1], "停一次就够,重复停不出错");
    const after = beats;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(beats, after, "停下后不再有拍");
    assert.equal((await notifyOverview(ctx, { def })).scheduler.running, false);
  } finally { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("VRA_SCHEDULER=off 时后台进程不起调度", async () => {
  const ctx = tmpCtx();
  try {
    let started = 0;
    const worker = startWorker(ctx, { env: { VRA_SCHEDULER: "off" }, startScheduler: () => { started++; return () => undefined; }, startServices: () => () => undefined, closePools: async () => undefined });
    assert.equal(started, 0);
    await worker.stop();
  } finally { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

async function listening(server: ReturnType<typeof createApiServer>) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await new Promise((r) => setImmediate(r));
}
async function closed(server: ReturnType<typeof createApiServer>) {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

test("双进程形态下 API 不启动任何后台服务(没有循环和定时器);单进程形态照旧启动", async () => {
  const ctx = tmpCtx();
  let starts = 0, stops = 0;
  registerBackgroundService("split-probe", () => { starts++; return () => { stops++; }; });
  try {
    const api = createApiServer(ctx, { token: "t-test-token-0123456789", backgroundServices: false });
    await listening(api);
    assert.equal(starts, 0, "API 只处理 HTTP");
    await closed(api);
    const single = createApiServer(ctx, { token: "t-test-token-0123456789" });
    await listening(single);
    assert.equal(starts, 1);
    await closed(single);
    assert.equal(stops, 1);
  } finally {
    registerBackgroundService("split-probe", () => () => undefined);
    fs.rmSync(ctx.dataRoot, { recursive: true, force: true });
  }
});

/** 另起一个真进程持有某个所有权文件(模拟另一个进程里的后台循环 / 任务) */
async function holdInOtherProcess(file: string): Promise<ChildProcess> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const child = spawn(process.execPath, ["-e", `const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(${JSON.stringify(file)});db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");console.log("held");setInterval(()=>{},1e6);`], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once("data", () => resolve());
    child.once("exit", (code) => reject(new Error(`holder exited ${code}`)));
  });
  return child;
}
async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => { child.once("exit", () => resolve()); child.kill("SIGKILL"); });
}

test("跨进程所有权:另一个进程持有时探测为真;它被强杀后内核立即释放", async () => {
  const ctx = tmpCtx();
  const file = path.join(ctx.dataRoot, "probe.owner");
  const holder = await holdInOtherProcess(file);
  try {
    assert.equal(ownershipHeld(file), true);
    await kill(holder);
    assert.equal(ownershipHeld(file), false);
    assert.equal(ownershipHeld(path.join(ctx.dataRoot, "never.owner")), false, "没人拿过的不算");
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "never.owner")), false, "探测不建文件");
  } finally { await kill(holder); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("定时任务在另一个进程里跑时:页面显示运行中,手动运行同一任务被拒绝,不会并行跑两份", async () => {
  const ctx = tmpCtx();
  const job = { id: "digest", label: "摘要", description: "", at: "15:40", defaultEnabled: true, run: async () => ({ messages: [] }) };
  const def: ScheduleDef = { timeZone: "Asia/Shanghai", gateNote: "", gate: async () => ({ status: "open" }), jobs: [job] };
  fs.mkdirSync(path.join(ctx.dataRoot, "notify"), { recursive: true });
  const real = fs.realpathSync(ctx.dataRoot);
  const holder = await holdInOtherProcess(path.join(real, "notify", "job", "digest.owner"));
  const sched = await holdInOtherProcess(path.join(real, "notify", "scheduler.owner"));
  try {
    fs.writeFileSync(path.join(real, "notify", "state.json"), JSON.stringify({ version: 1, jobs: { digest: { status: "running", note: "正在运行" } }, sent: {}, pushed: {} }));
    const o = await notifyOverview(ctx, { def });
    assert.equal(o.scheduler.running, true, "调度在后台进程里跑");
    assert.deepEqual([o.jobs[0]!.status, o.jobs[0]!.running], ["running", true], "不把另一个进程正在跑的任务误标成中断");
    await assert.rejects(notifyAction(ctx, "jobs/run", { id: "digest" }, { def }), /正在运行/);
    await kill(holder);
    await kill(sched);
    const after = await notifyOverview(ctx, { def });
    assert.equal(after.scheduler.running, false);
    assert.deepEqual([after.jobs[0]!.status, after.jobs[0]!.running], ["failed", false], "那个进程被杀了:如实标中断");
  } finally { await kill(holder); await kill(sched); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("持续监测在后台进程:页面开关只写开关文件,状态从循环写下的文件读;循环不在时如实说明", async () => {
  const ctx = tmpCtx();
  resetMonitorState();
  const holder = await holdInOtherProcess(loopOwnerFile(path.resolve(ctx.dataRoot)));
  try {
    fs.writeFileSync(path.join(ctx.dataRoot, "monitor.json"), JSON.stringify({ enabled: false, running: false, last_at: "2026-10-12T02:00:00.000Z", started_at: "2026-10-12T01:00:00.000Z", error: null, interval_ms: 3000, interruptions: 1, gaps: [] }));
    const on = await runViewAction(ctx, "monitor", { enabled: true }, signal) as { enabled: boolean; error: string | null; last_at: string | null };
    assert.equal(on.enabled, true);
    assert.equal(on.last_at, null, "刚开启:还没有本次的运行记录");
    assert.equal(on.error, null);
    assert.equal(JSON.parse(fs.readFileSync(controlFile(ctx.dataRoot), "utf8")).enabled, true, "意图写进开关文件,由循环所在进程接手");
    assert.equal(JSON.parse(fs.readFileSync(path.join(ctx.dataRoot, "monitor.json"), "utf8")).enabled, false, "运行状态文件只由循环所在进程写");
    // 循环写下新一轮状态,页面读到的跟着变
    fs.writeFileSync(path.join(ctx.dataRoot, "monitor.json"), JSON.stringify({ enabled: true, running: false, last_at: "2026-10-12T02:05:00.000Z", started_at: "2026-10-12T01:00:00.000Z", error: null, interval_ms: 3000, interruptions: 1, gaps: [] }));
    const seen = await runView(ctx, "monitor", {}, signal) as { enabled: boolean; last_at: string };
    assert.deepEqual([seen.enabled, seen.last_at], [true, "2026-10-12T02:05:00.000Z"]);
    await kill(holder);
    const down = await runView(ctx, "monitor", {}, signal) as { error: string };
    assert.match(down.error, /后台进程未在运行/);
  } finally { await kill(holder); resetMonitorState(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

const DAY = "2026-10-12";
const sh = (hms: string) => new Date(`${DAY}T${hms}+08:00`);
const key = (c: string) => `${/^6/.test(c) ? "sh" : "sz"}${c}`;
function world() {
  const prices: Record<string, { price: number; pct: number; time: string }> = {};
  const calls: string[] = [];
  const fetch = async (_ctx: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
    calls.push(req.endpoint);
    if (req.endpoint === "fetch_trade_calendar") return { envelope: { status: "ok", evidence: Object.entries({ last_trading_day: DAY, previous_trading_day: "2026-10-09", is_today_trading_day: true, session_phase: "continuous" }).map(([field, value]) => ({ field, value, period: DAY })) } };
    if (req.endpoint === "cn_shortline_ladder") return { envelope: { status: "ok", evidence: [], extra: { result: { quote_date: DAY, sample_date: "2026-10-09", stocks: [], highest: 0 } } } };
    if (req.endpoint === "cn_shortline_turnover_top") return { envelope: { status: "ok", evidence: [], extra: { result: { date: DAY, stocks: [] } } } };
    if (req.endpoint === "cn_shortline_bigcaps") return { envelope: { status: "ok", evidence: [], extra: { result: { date: DAY, count: 0, stocks: [] } } } };
    if (req.endpoint === "tx_quotes_batch") {
      const codes = (req.args!.codes as string[]).map((c) => c.replace(/^(?:sh|sz|bj)(?=\d{6}$)/, "")).filter((c) => prices[c]);   // 取报价带市场前缀问
      return { envelope: { status: "ok", evidence: codes.flatMap((c) => Object.entries({ price: prices[c]!.price, change_pct: prices[c]!.pct, limit_up_price: 99, quote_time: prices[c]!.time, security_name: `股${c}`, turnover_amount: 1000 })
        .map(([field, value]) => ({ record_key: key(c), field, value, period: DAY }))) } };
    }
    throw new Error(`没料到的端点 ${req.endpoint}`);
  };
  return { fetch, calls, prices };
}

test("盯盘:监测循环在后台进程时,页面请求直接用它写下的那一轮结果,不重复取数;没有新结果时自己取数但不判异动、异动从归档读", async () => {
  const ctx = tmpCtx();
  resetWatchState(); resetMonitorState();
  let holder: ChildProcess | null = null;
  try {
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "000001", name: "甲" } });
    // 后台进程这一轮:取数并发布
    const worker = world();
    worker.prices["000001"] = { price: 10, pct: 1, time: "20261012100000" };
    const published = await shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: worker.fetch, clock: () => sh("10:00:00"), publish: true });
    assert.ok(fs.existsSync(liveWatchFile(ctx.dataRoot)));
    assert.equal((fs.statSync(liveWatchFile(ctx.dataRoot)).mode & 0o777).toString(8), "600", "含自选名单:只给当前用户读");
    resetWatchState();
    fs.writeFileSync(controlFile(ctx.dataRoot), JSON.stringify({ enabled: true, changed_at: "" }));
    holder = await holdInOtherProcess(loopOwnerFile(path.resolve(ctx.dataRoot)));
    // API 进程:同一轮结果,一次也不取数
    const page = world();
    const v = await shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: page.fetch, clock: () => sh("10:00:02") });
    assert.equal(page.calls.length, 0, "一次也不取数");
    assert.deepEqual(v.watchlist, published.watchlist);
    // 结果过期(后台这一轮卡住):页面自己取数,但不判异动、不往归档追加 —— 异动只由后台进程判一次
    resetMonitorState();
    page.prices["000001"] = { price: 10, pct: 1, time: "20261012100100" };
    await shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: page.fetch, clock: () => sh("10:01:00") });
    page.prices["000001"] = { price: 10.5, pct: 6, time: "20261012100230" };
    resetMonitorState();
    const self = await shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: page.fetch, clock: () => sh("10:02:30") });
    assert.ok(page.calls.includes("tx_quotes_batch"), "自己取了数");
    assert.equal(fs.existsSync(alertsFile(ctx.dataRoot, DAY)), false, "没有追加异动");
    assert.deepEqual(self.alerts, []);
    // 后台进程判出的异动写进归档,页面下一轮从归档读到
    fs.mkdirSync(path.dirname(alertsFile(ctx.dataRoot, DAY)), { recursive: true });
    fs.writeFileSync(alertsFile(ctx.dataRoot, DAY), JSON.stringify({ ts: "10:02:30", code: "000001", name: "甲", kind: "急拉", msg: "3 分钟内涨 5%", sources: ["自选"], change_pct: 5 }) + "\n");
    resetMonitorState();
    const later = await shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: page.fetch, clock: () => sh("10:02:40") });
    assert.deepEqual(later.alerts.map((a) => `${a.code}${a.kind}`), ["000001急拉"]);
    // 对照:没有别的进程在监测时,同样的行情变化由页面这一侧判出异动(和以前单进程一样)
    const solo = tmpCtx();
    try {
      resetWatchState(); resetMonitorState();
      await ledgerUpsert(solo, { kind: "watch", record: { symbol: "000001", name: "甲" } });
      const w = world();
      w.prices["000001"] = { price: 10, pct: 1, time: "20261012100100" };
      await shortlineWatchAct(solo, { action: "poll" }, signal, { fetch: w.fetch, clock: () => sh("10:01:00") });
      w.prices["000001"] = { price: 10.5, pct: 6, time: "20261012100230" };
      const v2 = await shortlineWatchAct(solo, { action: "poll" }, signal, { fetch: w.fetch, clock: () => sh("10:02:30") });
      assert.deepEqual(v2.alerts.map((a) => `${a.code}${a.kind}`), ["000001急拉"]);
      assert.equal(fs.existsSync(alertsFile(solo.dataRoot, DAY)), true);
    } finally { fs.rmSync(solo.dataRoot, { recursive: true, force: true }); }
  } finally {
    if (holder) await kill(holder);
    resetWatchState(); resetMonitorState();
    fs.rmSync(ctx.dataRoot, { recursive: true, force: true });
  }
});
