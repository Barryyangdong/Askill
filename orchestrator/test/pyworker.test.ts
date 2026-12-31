import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { PyWorkerError, PyWorkerPool, envDelta, type PyWorkerPoolOptions, type PyWorkerPriority } from "../src/pyworker.ts";

/**
 * 假的常驻进程(用 Node 写,不依赖 Python):按请求里的 op 决定行为。
 * 启动行为由环境变量 FAKE_START 控制:ready(默认)/ exit(不握手就退出)/ hang(永远不握手)/ garbage(握手行不是 JSON)。
 */
const FAKE = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const start = process.env.FAKE_START || "ready";
if (start === "exit") process.exit(3);
if (start === "garbage") process.stdout.write("hello\\n");
if (start === "ready") process.stdout.write(JSON.stringify({ ready: true, protocol: 1, pid: process.pid }) + "\\n");
const reply = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  const r = JSON.parse(line);
  // 与真实取数器一样:本次请求的环境只作用于这一次
  const e = { ...process.env };
  if (r.env) for (const [k, v] of Object.entries(r.env)) { if (v === null) delete e[k]; else e[k] = v; }
  process.stderr.write("log line token=abc123 for " + r.op + "\\n");
  const done = (extra) => reply({ id: r.id, exit_code: 0, envelope: { op: r.op, pid: process.pid, ...extra }, stderr: "" });
  switch (r.op) {
    case "sleep": setTimeout(() => done({}), r.ms); break;
    case "crash": process.exit(7); break;
    case "badid": reply({ id: -1, exit_code: 0, envelope: {} }); break;
    case "env": done({ value: e[r.key] ?? null }); break;
    case "big": process.stdout.write("x".repeat(r.bytes)); break;
    case "fail": reply({ id: r.id, exit_code: 1, envelope: null, error: "RuntimeError: boom" }); break;
    default: done({ echo: r.value, ...(r.urgent !== undefined ? { urgent: r.urgent } : {}) });
  }
});
rl.on("close", () => process.exit(0));
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vra-pyworker-"));
const script = path.join(dir, "fake_worker.cjs");
fs.writeFileSync(script, FAKE);

function pool(extra: Partial<PyWorkerPoolOptions> & { startMode?: string; baseEnv?: Record<string, string> } = {}): { p: PyWorkerPool; logs: string[] } {
  const logs: string[] = [];
  const { startMode, baseEnv, ...rest } = extra;
  const p = new PyWorkerPool({
    command: process.execPath, args: [script], cwd: dir,
    env: () => ({ PATH: process.env.PATH ?? "", FAKE_START: startMode ?? "ready", ...(baseEnv ?? {}) }),
    size: 2, backoffBaseMs: 50, backoffMaxMs: 200, killGraceMs: 200, startTimeoutMs: 2_000,
    log: (l) => logs.push(l), redact: (s) => s.replace(/token=\S+/g, "token=***"),
    ...rest,
  });
  return { p, logs };
}

const env = (r: { envelope: unknown }) => r.envelope as Record<string, unknown>;

test("pyworker:同一个常驻进程依次处理多个请求", async () => {
  const { p } = pool();
  try {
    const pids = new Set<number>();
    for (let i = 0; i < 5; i++) {
      const r = await p.call({ op: "echo", value: i }, { timeoutMs: 5_000 });
      assert.equal(r.exit_code, 0);
      assert.equal(env(r).echo, i);
      pids.add(r.pid);
    }
    assert.equal(pids.size, 1);
    assert.equal(p.stats.spawned, 1);
    assert.equal(p.stats.served, 5);
  } finally { await p.close(); }
});

test("pyworker:并发不超过池大小,排队的请求依次分给空闲进程", async () => {
  const { p } = pool({ size: 2 });
  try {
    const rs = await Promise.all([0, 1, 2, 3].map(() => p.call({ op: "sleep", ms: 80 }, { timeoutMs: 5_000 })));
    assert.equal(new Set(rs.map(r => r.pid)).size, 2);
    assert.equal(p.stats.spawned, 2);
  } finally { await p.close(); }
});

test("pyworker:执行中超时 → timeout,杀掉那个进程,下一次自动换新进程", async () => {
  const { p } = pool();
  try {
    const first = await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    await assert.rejects(p.call({ op: "sleep", ms: 5_000 }, { timeoutMs: 100 }), (e: unknown) => e instanceof PyWorkerError && e.code === "timeout");
    const next = await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    assert.notEqual(next.pid, first.pid);
    assert.equal(p.stats.crashes, 0, "主动杀掉不算崩溃");
  } finally { await p.close(); }
});

const cancelled = (e: unknown) => e instanceof PyWorkerError && e.code === "cancelled";
const waitFor = async (cond: () => boolean) => { const end = Date.now() + 5_000; while (!cond()) { if (Date.now() > end) throw new Error("等不到"); await new Promise(r => setTimeout(r, 10)); } };

test("pyworker:取消 —— 排队中的直接移出;执行中的马上回给调用方、进程不杀,跑完接着处理下一个", async () => {
  const { p } = pool({ size: 1 });
  try {
    const running = new AbortController(), queued = new AbortController();
    const { pid } = await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    let started = 0;
    const a = p.call({ op: "sleep", ms: 300 }, { timeoutMs: 10_000, signal: running.signal, onStart: () => { started++; } });
    const b = p.call({ op: "echo" }, { timeoutMs: 10_000, signal: queued.signal, onStart: () => { started++; } });
    assert.equal(started, 1, "排着队的不算开始");
    assert.equal(p.stats.queued, 1);
    queued.abort();
    await assert.rejects(b, cancelled);
    assert.equal(p.stats.queued, 0);
    const t0 = Date.now();
    running.abort();
    await assert.rejects(a, cancelled);
    assert.ok(Date.now() - t0 < 150, "调用方不用等它跑完");
    const next = await p.call({ op: "echo", value: "ok" }, { timeoutMs: 5_000 });
    assert.deepEqual([env(next).echo, next.pid], ["ok", pid], "同一个进程,上一个的应答没有串过来");
    assert.deepEqual([p.stats.spawned, p.stats.crashes], [1, 0]);
    const pre = new AbortController(); pre.abort();
    await assert.rejects(p.call({ op: "echo" }, { timeoutMs: 1_000, signal: pre.signal }), cancelled);
  } finally { await p.close(); }
});

test("pyworker:取消后迟迟跑不完(卡死)的照样回收:满时限杀掉、换新进程;请求自己的超时更早就按超时", async () => {
  for (const [cancelledRunMs, timeoutMs] of [[200, 60_000], [60_000, 250]] as const) {
    const { p } = pool({ size: 1, cancelledRunMs });
    try {
      const { pid } = await p.call({ op: "echo" }, { timeoutMs: 5_000 });
      const ac = new AbortController();
      const stuck = p.call({ op: "sleep", ms: 60_000 }, { timeoutMs, signal: ac.signal });
      ac.abort();
      await assert.rejects(stuck, cancelled);
      const t0 = Date.now();
      const next = await p.call({ op: "echo" }, { timeoutMs: 5_000 });
      assert.notEqual(next.pid, pid);
      assert.ok(Date.now() - t0 >= 100, "没到时限不杀");
      assert.equal(p.stats.crashes, 0);
    } finally { await p.close(); }
  }
});

test("pyworker:取消时已经跑过了时限的马上杀;取消后进程自己崩了照常退避重启", async () => {
  const { p } = pool({ size: 1, cancelledRunMs: 50 });
  try {
    await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    const ac = new AbortController();
    const long = p.call({ op: "sleep", ms: 60_000 }, { timeoutMs: 60_000, signal: ac.signal });
    await new Promise(r => setTimeout(r, 100));
    ac.abort();
    await assert.rejects(long, cancelled);
    await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    assert.equal(p.stats.spawned, 2);
    const ac2 = new AbortController();
    const crash = p.call({ op: "crash" }, { timeoutMs: 5_000, signal: ac2.signal });
    ac2.abort();
    await assert.rejects(crash, cancelled);
    await waitFor(() => p.stats.crashes === 1);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(env(await p.call({ op: "echo", value: 1 }, { timeoutMs: 5_000 })).echo, 1);
  } finally { await p.close(); }
});

test("pyworker:请求中途崩溃 → crashed;之后退避重启", async () => {
  const { p, logs } = pool();
  try {
    await assert.rejects(p.call({ op: "crash" }, { timeoutMs: 5_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "crashed");
    assert.equal(p.stats.crashes, 1);
    assert.ok(logs.some(l => l.includes("意外退出")), logs.join("\n"));
    await new Promise(r => setTimeout(r, 80));   // 退避 50ms
    assert.equal(env(await p.call({ op: "echo", value: 1 }, { timeoutMs: 5_000 })).echo, 1);
  } finally { await p.close(); }
});

test("pyworker:起不来 → unavailable(调用方据此走备用路径),退避期内立即拒绝,过后再试", async () => {
  for (const startMode of ["exit", "garbage"]) {
    const { p } = pool({ startMode });
    try {
      await assert.rejects(p.call({ op: "echo" }, { timeoutMs: 5_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "unavailable", startMode);
      const t0 = Date.now();
      await assert.rejects(p.call({ op: "echo" }, { timeoutMs: 5_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "unavailable");
      assert.ok(Date.now() - t0 < 40, "退避期内不再拉起进程,直接拒绝");
      assert.equal(p.stats.startFailures, 1);
      await new Promise(r => setTimeout(r, 70));
      await assert.rejects(p.call({ op: "echo" }, { timeoutMs: 5_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "unavailable");
      assert.equal(p.stats.startFailures, 2, "退避过后会再试一次");
    } finally { await p.close(); }
  }
  const missing = new PyWorkerPool({ command: path.join(dir, "no-such-binary"), args: [], cwd: dir, env: () => ({}), backoffBaseMs: 50 });
  try {
    await assert.rejects(missing.call({ op: "echo" }, { timeoutMs: 5_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "unavailable");
  } finally { await missing.close(); }
});

test("pyworker:握手超时也算起不来", async () => {
  const { p } = pool({ startMode: "hang", startTimeoutMs: 100 });
  try {
    await assert.rejects(p.call({ op: "echo" }, { timeoutMs: 5_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "unavailable");
  } finally { await p.close(); }
});

test("pyworker:排队有上限", async () => {
  const { p } = pool({ size: 1, maxQueue: 2 });
  try {
    const busy = [p.call({ op: "sleep", ms: 200 }, { timeoutMs: 5_000 })];
    await waitFor(() => p.stats.busy === 1 && p.stats.queued === 0);   // 等第一个真的在执行(不占排队名额);电脑忙时进程起得慢,死等 60 毫秒会误报
    busy.push(p.call({ op: "echo" }, { timeoutMs: 5_000 }), p.call({ op: "echo" }, { timeoutMs: 5_000 }));
    await assert.rejects(p.call({ op: "echo" }, { timeoutMs: 5_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "queue_full");
    await Promise.all(busy);
  } finally { await p.close(); }
});

test("pyworker:每次请求的环境按差异下发,改了 / 删了都生效,且不串到下一次", async () => {
  const { p } = pool({ size: 1, baseEnv: { KEEP: "base", GONE: "base" } });
  const base = { PATH: process.env.PATH ?? "", FAKE_START: "ready", KEEP: "base", GONE: "base" };
  try {
    const get = async (key: string, want?: Record<string, string>) => env(await p.call({ op: "env", key }, { timeoutMs: 5_000, env: want })).value;
    assert.equal(await get("KEEP"), "base");
    assert.equal(await get("ADDED", { ...base, ADDED: "x" }), "x");
    const { GONE: _gone, ...without } = base;
    assert.equal(await get("GONE", without), null);
    assert.equal(await get("GONE", base), "base", "上一次的删除不串到这一次");
    assert.equal(await get("ADDED", base), null);
  } finally { await p.close(); }
  assert.deepEqual(envDelta({ A: "1", B: "2" }, { A: "1", B: "3", C: "4" }), { B: "3", C: "4" });
  assert.deepEqual(envDelta({ A: "1", B: "2" }, { A: "1" }), { B: null });
  assert.equal(envDelta({ A: "1" }, { A: "1" }), undefined);
  assert.equal(envDelta({ A: "1" }), undefined);
});

test("pyworker:处理满 N 个请求后退役换新进程;空闲超时也退役", async () => {
  const { p } = pool({ size: 1, maxRequestsPerWorker: 2, idleMs: 100 });
  try {
    const a = await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    const b = await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    const c = await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    assert.equal(a.pid, b.pid);
    assert.notEqual(b.pid, c.pid);
    await new Promise(r => setTimeout(r, 250));
    assert.equal(p.stats.workers, 0, "空闲超时后退役");
    assert.equal(p.stats.crashes, 0);
  } finally { await p.close(); }
});

test("pyworker:keepWarm —— 先起好、空闲不退到这个数以下、退役后补上;多出来的照常空闲退役", async () => {
  const { p } = pool({ size: 2, keepWarm: 1, idleMs: 100, maxRequestsPerWorker: 1 });
  try {
    p.warm();
    const until = async (cond: () => boolean) => { const end = Date.now() + 5_000; while (!cond()) { if (Date.now() > end) throw new Error("等不到"); await new Promise(r => setTimeout(r, 20)); } };
    await until(() => p.stats.workers === 1 && p.stats.busy === 0 && p.stats.spawned === 1);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(p.stats.workers, 1, "空闲超时也留着一个");
    assert.equal(p.stats.spawned, 1);
    // 处理满就退役,退役后补上一个
    await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    await until(() => p.stats.spawned === 2 && p.stats.workers === 1);
    // 同时来两个:起到 2 个,之后多出来的那个空闲退役,剩一个
    const big = pool({ size: 2, keepWarm: 1, idleMs: 100 });
    try {
      await Promise.all([big.p.call({ op: "echo" }, { timeoutMs: 5_000 }), big.p.call({ op: "echo" }, { timeoutMs: 5_000 })]);
      assert.equal(big.p.stats.workers, 2);
      await until(() => big.p.stats.workers === 1);
      await new Promise(r => setTimeout(r, 300));
      assert.equal(big.p.stats.workers, 1);
    } finally { await big.p.close(); }
  } finally { await p.close(); }
});

test("pyworker:应答编号对不上 / 应答过大 → 杀掉该进程并报错", async () => {
  const { p } = pool({ maxLineBytes: 1024 });
  try {
    await assert.rejects(p.call({ op: "badid" }, { timeoutMs: 5_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "protocol");
    await waitFor(() => p.stats.workers === 0 && !p.stats.unavailableUntil);   // 等它真的退掉、退避也过了：定死 80 毫秒的话，电脑一忙就误报
    await assert.rejects(p.call({ op: "big", bytes: 4096 }, { timeoutMs: 5_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "overflow");
  } finally { await p.close(); }
});

test("pyworker:取数器内部异常照样回到调用方(exit_code 1 + error),进程不退", async () => {
  const { p } = pool({ size: 1 });
  try {
    const r = await p.call({ op: "fail" }, { timeoutMs: 5_000 });
    assert.equal(r.exit_code, 1);
    assert.equal(r.envelope, null);
    assert.equal(r.error, "RuntimeError: boom");
    assert.equal((await p.call({ op: "echo" }, { timeoutMs: 5_000 })).pid, r.pid);
  } finally { await p.close(); }
});

test("pyworker:stderr 进日志前脱敏", async () => {
  const { p, logs } = pool();
  try {
    await p.call({ op: "echo" }, { timeoutMs: 5_000 });
    await new Promise(r => setTimeout(r, 50));
    assert.ok(logs.some(l => l.includes("token=***")), logs.join("\n"));
    assert.ok(!logs.some(l => l.includes("abc123")));
  } finally { await p.close(); }
});

test("pyworker:关闭后排队的请求被拒绝,子进程退出,不再接新请求", async () => {
  const { p } = pool({ size: 1 });
  const running = p.call({ op: "sleep", ms: 5_000 }, { timeoutMs: 10_000 });
  const queued = p.call({ op: "echo" }, { timeoutMs: 10_000 });
  await new Promise(r => setTimeout(r, 50));
  const pid = p.stats.workers;
  assert.equal(pid, 1);
  const checks = [running, queued].map(x => assert.rejects(x, (e: unknown) => e instanceof PyWorkerError && e.code === "closed"));
  await p.close();
  await Promise.all(checks);
  assert.equal(p.stats.workers, 0);
  await assert.rejects(p.call({ op: "echo" }, { timeoutMs: 1_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "closed");
});

test("pyworker:还没起好就关闭:「起好了」那一句晚到,没人要就扔掉,不记成协议错误", async () => {
  const { p, logs } = pool({ size: 1, killGraceMs: 5_000 });
  const running = assert.rejects(p.call({ op: "echo" }, { timeoutMs: 10_000 }), (e: unknown) => e instanceof PyWorkerError && e.code === "closed");
  await p.close();
  await running;
  assert.equal(p.stats.workers, 0);
  assert.ok(!logs.some(l => l.includes("协议错误")), logs.join("|"));
});

test("pyworker:空闲的池不阻止本进程退出", async () => {
  const code = `
    import { PyWorkerPool } from ${JSON.stringify(path.resolve(import.meta.dirname, "../src/pyworker.ts"))};
    const p = new PyWorkerPool({ command: process.execPath, args: [${JSON.stringify(script)}], cwd: ${JSON.stringify(dir)}, env: () => ({ PATH: process.env.PATH ?? "" }) });
    const r = await p.call({ op: "echo", value: 1 }, { timeoutMs: 5000 });
    console.log("pid", r.pid);
  `;
  const { spawnSync } = await import("node:child_process");
  const t0 = Date.now();
  const out = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 10_000 });
  assert.equal(out.status, 0, out.stderr);
  assert.ok(Date.now() - t0 < 8_000);
  const pid = Number(/pid (\d+)/.exec(out.stdout)?.[1]);
  assert.ok(pid > 0);
  await new Promise(r => setTimeout(r, 100));
  assert.throws(() => process.kill(pid, 0), "父进程退出时子进程也已退出");
});

// ---------------------------------------------------------------- 两档排队

test("pyworker 两档:空出来的进程先给 high,排在后面的页面请求不等前面的后台任务", async () => {
  const { p } = pool({ size: 1 });
  try {
    const order: string[] = [];
    const busy = p.call({ op: "sleep", ms: 100 }, { timeoutMs: 5_000 });
    const lows = [1, 2].map((i) => p.call({ op: "echo", value: `low${i}` }, { timeoutMs: 5_000, priority: "low" }).then((r) => { order.push(String(env(r).echo)); }));
    const high = p.call({ op: "echo", value: "high" }, { timeoutMs: 5_000 }).then((r) => { order.push(String(env(r).echo)); });
    assert.equal(p.stats.queuedLow, 2);
    await Promise.all([busy, high, ...lows]);
    assert.deepEqual(order, ["high", "low1", "low2"]);
  } finally { await p.close(); }
});

test("pyworker 两档:low 最多占 size−1 个进程,池里总留一个给 high", async () => {
  const { p } = pool({ size: 2 });
  let lowDone = 0;
  const lows = [1, 2, 3].map(() => p.call({ op: "sleep", ms: 5_000 }, { timeoutMs: 20_000, priority: "low" }).then(() => { lowDone++; }, () => { /* 关池子时还没做完 */ }));
  try {
    await waitFor(() => p.stats.busy === 1);   // 电脑忙时进程起得慢:等它真的在忙,不死等,也不比毫秒
    await p.call({ op: "echo", value: "page" }, { timeoutMs: 5_000 });
    assert.equal(lowDone, 0, "页面请求不用等后台任务做完");
    assert.equal(p.stats.busy, 1, "三个后台任务只占一个进程,页面用完空出来的那个也不拿去跑");
    assert.equal(p.stats.queuedLow, 2);
  } finally { await p.close(); await Promise.all(lows); }
});

test("pyworker 两档:low 排太久就插到 high 前面,不会被一直来的页面请求饿死", async () => {
  const { p } = pool({ size: 1, lowMaxWaitMs: 150 });
  try {
    const order: string[] = [];
    const first = p.call({ op: "sleep", ms: 200 }, { timeoutMs: 5_000 });
    const low = p.call({ op: "echo", value: "low" }, { timeoutMs: 5_000, priority: "low" }).then(() => order.push("low"));
    const highs = [1, 2, 3].map((i) => p.call({ op: "sleep", ms: 30 }, { timeoutMs: 5_000 }).then(() => order.push(`high${i}`)));
    await Promise.all([first, low, ...highs]);
    assert.equal(order[0], "low", "排了 200 毫秒的 low(上限 150)先派");
  } finally { await p.close(); }
});

test("pyworker 两档:只有一个进程时,排太久的 low 每段时间只插一个,不会一个接一个全跑在 high 前面", async () => {
  const { p } = pool({ size: 1, lowMaxWaitMs: 400 });
  try {
    const order: string[] = [];
    const first = p.call({ op: "sleep", ms: 500 }, { timeoutMs: 5_000 });
    const lows = [1, 2, 3].map((i) => p.call({ op: "echo" }, { timeoutMs: 5_000, priority: "low" }).then(() => order.push(`low${i}`)));
    const highs = [1, 2, 3].map((i) => p.call({ op: "echo" }, { timeoutMs: 5_000 }).then(() => order.push(`high${i}`)));
    await Promise.all([first, ...lows, ...highs]);
    assert.deepEqual(order, ["low1", "high1", "high2", "high3", "low2", "low3"]);
  } finally { await p.close(); }
});

test("pyworker 两档:档位给函数,派活那一刻才看 —— 排着队的后台请求改成 high 后马上按 high 派", async () => {
  const { p } = pool({ size: 2 });
  let holding = true;
  const hold = p.call({ op: "sleep", ms: 5_000 }, { timeoutMs: 20_000, priority: "low" }).then(() => { holding = false; }, () => { /* 关池子时还没做完 */ });
  try {
    await waitFor(() => p.stats.busy === 1);
    let lane: "high" | "low" = "low";
    const raised = p.call({ op: "echo", value: "x" }, { timeoutMs: 5_000, priority: () => lane });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(p.stats.queuedLow, 1, "还是 low 时没有名额,排着");
    lane = "high";
    p.reprioritized();
    await raised;
    assert.ok(holding, "改成 high 后不再等后台那个做完");
  } finally { await p.close(); await hold; }
});

test("pyworker now 档:进程都被页面批量请求占着时多起一个接点开的图,high / low 不占这个名额", async () => {
  const { p } = pool({ size: 2 });
  try {
    let batchDone = 0;
    const batch = [0, 1, 2, 3].map(() => p.call({ op: "sleep", ms: 1_000 }, { timeoutMs: 10_000 }).then(() => { batchDone++; }));
    await waitFor(() => p.stats.busy === 2);
    const chart = await p.call({ op: "echo", value: "chart" }, { timeoutMs: 5_000, priority: "now" });
    assert.equal(env(chart).echo, "chart");
    assert.equal(batchDone, 0, "点开的图不该等页面批量请求让出进程");
    assert.equal(p.stats.spawned, 3, "多起的只有一个(size + 1)");
    await Promise.all(batch);
    assert.equal(p.stats.spawned, 3, "批量请求不拿多出来的名额再起进程");
  } finally { await p.close(); }
});

test("pyworker now 档:带上急件记号给取数脚本(各进程共用的限速队里也排前面),high / low 不带", async () => {
  const { p } = pool({ size: 1 });
  try {
    const flag = async (priority?: PyWorkerPriority) => env(await p.call({ op: "echo", value: 1 }, { timeoutMs: 5_000, ...(priority ? { priority } : {}) })).urgent;
    assert.deepEqual([await flag("now"), await flag("high"), await flag("low"), await flag(), await flag("now")], [true, undefined, undefined, undefined, true]);
  } finally { await p.close(); }
});

test("pyworker now 档:排队时排在 high 和排太久的 low 前面", async () => {
  const { p } = pool({ size: 1, lowMaxWaitMs: 50 });
  try {
    const order: string[] = [];
    const tag = (name: string, pr: Promise<unknown>) => pr.then(() => { order.push(name); });
    const busy = tag("busy", p.call({ op: "sleep", ms: 300 }, { timeoutMs: 10_000 }));
    await waitFor(() => p.stats.busy === 1);
    const low = tag("low", p.call({ op: "sleep", ms: 30 }, { timeoutMs: 10_000, priority: "low" }));
    const high = tag("high", p.call({ op: "sleep", ms: 30 }, { timeoutMs: 10_000 }));
    // now1 占住多出来的那个进程(跑得久);now2 只能排队,但要排在 high 和已经排太久的 low 前面
    const now1 = tag("now1", p.call({ op: "sleep", ms: 900 }, { timeoutMs: 10_000, priority: "now" }));
    const now2 = tag("now2", p.call({ op: "sleep", ms: 30 }, { timeoutMs: 10_000, priority: "now" }));
    await Promise.all([busy, low, high, now1, now2]);
    assert.equal(order[0], "busy");
    assert.equal(order[1], "now2", order.join(","));
    assert.equal(order.at(-1), "now1");
    assert.equal(p.stats.spawned, 2, "size 1 + 多出来的 1 个");
  } finally { await p.close(); }
});

test("pyworker 两档:各自一个排队上限,后台塞满了页面请求照样排得进来", async () => {
  const { p } = pool({ size: 1, maxQueue: 2 });
  try {
    const running = p.call({ op: "sleep", ms: 100 }, { timeoutMs: 5_000 });
    const lows = [1, 2].map(() => p.call({ op: "echo" }, { timeoutMs: 5_000, priority: "low" }));
    await assert.rejects(p.call({ op: "echo" }, { timeoutMs: 5_000, priority: "low" }), (e: unknown) => e instanceof PyWorkerError && e.code === "queue_full");
    const high = p.call({ op: "echo", value: "page" }, { timeoutMs: 5_000 });
    await Promise.all([running, high, ...lows]);
  } finally { await p.close(); }
});
