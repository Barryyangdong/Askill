import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { ChildSupervisor, restartDelayMs } from "../src/supervisor.ts";

function harness(opts: { maxFailures?: number; stableMs?: number } = {}) {
  const children: EventEmitter[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const logs: string[] = [];
  let now = 0;
  const sup = new ChildSupervisor({
    label: "本机 API",
    spawn: () => { const c = new EventEmitter(); children.push(c); return c as unknown as ChildProcess; },
    log: (l) => logs.push(l),
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimer: (h) => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1); },
    ...opts,
  });
  return { sup, children, timers, logs, advance: (ms: number) => { now += ms; } };
}

test("退避时长:1s、2s、4s…上限 30s", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 50].map((n) => restartDelayMs(n)), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test("API 非 0 退出按指数退避重启,连续 5 次失败才放弃并给出明确提示", () => {
  const h = harness();
  const exits: unknown[][] = [];
  h.sup.on("exit", (...a) => exits.push(a));
  h.sup.start();
  const delays: number[] = [];
  for (let i = 0; i < 4; i++) {
    h.children.at(-1)!.emit("exit", 1, null);
    assert.equal(h.timers.length, 1, "安排了一次重启");
    const t = h.timers.shift()!;
    delays.push(t.ms);
    t.fn();
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000]);
  assert.equal(h.children.length, 5);
  assert.equal(exits.length, 0, "放弃前不对外报退出");
  h.children.at(-1)!.emit("exit", null, "SIGKILL");
  assert.equal(h.timers.length, 0);
  assert.equal(exits.length, 1);
  assert.match(String(exits[0]![2]), /连续 5 次异常退出.*已停止自动重启/);
  assert.match(h.sup.giveUpMessage ?? "", /SIGKILL/);
  assert.ok(h.sup.done);
});

test("运行稳定一段时间后再崩,连续失败计数清零", () => {
  const h = harness({ stableMs: 60_000 });
  h.sup.start();
  h.children[0]!.emit("exit", 1, null);
  h.timers.shift()!.fn();
  h.children[1]!.emit("exit", 1, null);
  assert.equal(h.timers[0]!.ms, 2000);
  h.timers.shift()!.fn();
  h.advance(120_000);
  h.children[2]!.emit("exit", 1, null);
  assert.equal(h.sup.consecutiveFailures, 1);
  assert.equal(h.timers[0]!.ms, 1000);
});

test("退出码 0 视为正常收工:不重启,原样对外报退出", () => {
  const h = harness();
  const exits: unknown[][] = [];
  h.sup.on("exit", (...a) => exits.push(a));
  h.sup.start();
  h.children[0]!.emit("exit", 0, null);
  assert.equal(h.timers.length, 0);
  assert.deepEqual(exits, [[0, null, null]]);
});

test("启动失败(spawn error)也计入失败并重试;stop 后不再重启也不报退出", () => {
  const h = harness();
  const exits: unknown[] = [];
  h.sup.on("exit", () => exits.push(1));
  h.sup.start();
  h.children[0]!.emit("error", new Error("ENOENT"));
  assert.equal(h.timers.length, 1);
  assert.equal(h.sup.launchError?.message, "ENOENT");
  const pending = h.timers[0]!;
  h.sup.stop();
  assert.equal(h.timers.length, 0, "关停时取消待定的重启");
  pending.fn();
  assert.equal(h.children.length, 1);
  h.sup.start();
  assert.equal(h.children.length, 1, "关停后不再启动");
  assert.equal(exits.length, 0);
});

test("关停期间子进程退出不触发重启", () => {
  const h = harness();
  h.sup.start();
  const child = h.sup.stop();
  assert.equal(child, h.children[0]);
  h.children[0]!.emit("exit", null, "SIGTERM");
  assert.equal(h.timers.length, 0);
});

test("启动器关停监视器:守护器放弃重启时带上明确提示,另一进程同步关闭", async () => {
  const { createShutdownMonitor } = await import("../src/startup.ts");
  const h = harness({ maxFailures: 1 });
  const ui = new EventEmitter();
  const signals = new EventEmitter();
  h.sup.start();
  const monitor = createShutdownMonitor(h.sup, ui, signals as unknown as NodeJS.Process);
  h.children[0]!.emit("exit", 1, null);
  const outcome = await monitor.wait;
  assert.equal(outcome.kind, "child_exit");
  assert.match(outcome.message ?? "", /本机 API连续 1 次异常退出.*已停止自动重启.*另一进程将同步关闭/);
  monitor.dispose();
  assert.equal(h.sup.listenerCount("exit"), 0);
});

test("API 进程的崩溃重启只在守护器内部发生,关停监视器在重启期间不触发", async () => {
  const { createShutdownMonitor } = await import("../src/startup.ts");
  const h = harness();
  const ui = new EventEmitter();
  h.sup.start();
  const monitor = createShutdownMonitor(h.sup, ui, new EventEmitter() as unknown as NodeJS.Process);
  let settled = false;
  void monitor.wait.then(() => { settled = true; });
  h.children[0]!.emit("exit", 1, null);
  h.timers.shift()!.fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, false);
  assert.equal(h.children.length, 2, "已重启");
  monitor.dispose();
});
