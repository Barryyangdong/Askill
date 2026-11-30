import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { installProcessGuards, UNCAUGHT_EXIT_CODE } from "../src/process_guards.ts";

test("unhandledRejection 只记日志(脱敏)不退出", () => {
  const proc = new EventEmitter();
  const logs: string[] = [];
  const exits: number[] = [];
  let shutdowns = 0;
  const uninstall = installProcessGuards({ proc, log: (l) => logs.push(l), exit: (c) => exits.push(c), shutdown: () => { shutdowns++; } });
  proc.emit("unhandledRejection", new Error("boom token=abcdef"));
  assert.equal(exits.length, 0);
  assert.equal(shutdowns, 0);
  assert.match(logs[0]!, /unhandled_rejection/);
  assert.doesNotMatch(logs[0]!, /abcdef/);
  uninstall();
  assert.equal(proc.listenerCount("unhandledRejection"), 0);
  assert.equal(proc.listenerCount("uncaughtException"), 0);
});

test("uncaughtException 记日志 → 优雅关闭 → 非 0 退出;关闭卡住时到时强退", () => {
  const proc = new EventEmitter();
  const logs: string[] = [];
  const exits: number[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const box: { done?: () => void } = {};
  installProcessGuards({ proc, log: (l) => logs.push(l), exit: (c) => exits.push(c), graceMs: 3000,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return null; }, shutdown: (d) => { box.done = d; } });
  proc.emit("uncaughtException", new TypeError("x is undefined"));
  assert.match(logs[0]!, /uncaught_exception/);
  assert.ok(box.done, "调用了关闭");
  assert.equal(exits.length, 0, "关闭完成前不退出");
  box.done!();
  assert.deepEqual(exits, [UNCAUGHT_EXIT_CODE]);
  timers[0]!.fn();
  assert.deepEqual(exits, [UNCAUGHT_EXIT_CODE], "只退出一次");
  assert.notEqual(UNCAUGHT_EXIT_CODE as number, 0);

  // 关闭卡住:超时强退
  const p2 = new EventEmitter();
  const ex2: number[] = [];
  const t2: (() => void)[] = [];
  installProcessGuards({ proc: p2, log: () => {}, exit: (c) => ex2.push(c), setTimer: (fn) => { t2.push(fn); return null; }, shutdown: () => {} });
  p2.emit("uncaughtException", new Error("a"));
  p2.emit("uncaughtException", new Error("b"));
  assert.equal(t2.length, 1, "重复异常不重复关闭");
  t2[0]!();
  assert.deepEqual(ex2, [UNCAUGHT_EXIT_CODE]);
});
