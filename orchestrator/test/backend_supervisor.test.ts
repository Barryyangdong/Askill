/** Windows 启动脚本用的后端守护进程:API 与后台进程各自守护(真 Windows 未验证,这里测可移植的部分) */
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BACKEND_RESTART_NOTE, backendCommands, parseBackendArgs, runBackend } from "../src/backend_supervisor.ts";
import { RESTART_EXIT_CODE } from "../src/supervisor.ts";
import { backgroundInSeparateProcess } from "../src/background_services.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function fakes(maxFailures = 5, beforeRestart?: () => Promise<void>) {
  const spawned: Record<"api" | "worker", (EventEmitter & { pid: number })[]> = { api: [], worker: [] };
  const timers: { fn: () => void; ms: number }[] = [];
  const killed: number[] = [];
  const logs: string[] = [];
  let pid = 10;
  const make = (k: "api" | "worker") => () => { const c = Object.assign(new EventEmitter(), { pid: pid++ }); spawned[k].push(c); return c as unknown as ChildProcess; };
  const backend = runBackend({
    spawnApi: make("api"), spawnWorker: make("worker"), log: (l) => logs.push(l), kill: (c) => killed.push(c.pid!), drainMs: 1_000,
    ...(beforeRestart ? { beforeRestart } : {}),
    supervisor: { maxFailures, now: () => 0, setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
      clearTimer: (h) => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1); } },
  });
  return { backend, spawned, timers, killed, logs };
}

test("参数:端口必填、只绑回环", () => {
  assert.deepEqual(parseBackendArgs(["--port", "8790", "--host", "127.0.0.1"]), { port: 8790, host: "127.0.0.1" });
  assert.throws(() => parseBackendArgs(["--host", "127.0.0.1"]), /--port/);
  assert.throws(() => parseBackendArgs(["--port", "8790", "--host", "0.0.0.0"]), /回环/);
});

test("两个子进程:双进程形态标记、隐藏窗口、API 只绑回环;声明只能重启后端(页面服务器不在这里)", () => {
  const cmd = backendCommands({ port: 8790, host: "127.0.0.1" }, REPO, { PATH: "x", VRA_LAUNCHER_RESTART: "1", CODEBUDDY_BIN: "C:\\wb\\codebuddy.exe" }, "node");
  assert.deepEqual(cmd.api.args.slice(1), ["--port", "8790", "--host", "127.0.0.1"]);
  assert.match(cmd.api.args[0]!, /api\.ts$/);
  assert.match(cmd.worker.args[0]!, /worker\.ts$/);
  for (const c of [cmd.api, cmd.worker]) {
    assert.equal(backgroundInSeparateProcess(c.opts.env), true);
    assert.equal(c.opts.windowsHide, true);
    assert.equal(c.opts.cwd, REPO);
    assert.equal(c.opts.env.VRA_LAUNCHER_RESTART, "backend");
    assert.equal(c.opts.env.CODEBUDDY_BIN, "C:\\wb\\codebuddy.exe", "WorkBuddy 位置等环境变量照传");
  }
});

test("后台进程崩溃只重启它;API 崩溃只重启 API;API 放弃时守护进程带退出码结束并关掉后台进程", async () => {
  const f = fakes(2);
  f.spawned.worker[0]!.emit("exit", 1, null);
  f.timers.shift()!.fn();
  assert.deepEqual([f.spawned.api.length, f.spawned.worker.length], [1, 2]);
  f.spawned.api[0]!.emit("exit", 1, null);
  f.timers.shift()!.fn();
  assert.deepEqual([f.spawned.api.length, f.spawned.worker.length], [2, 2]);
  f.spawned.api[1]!.emit("exit", 3, null);
  assert.equal(await f.backend.done, 3);
  assert.deepEqual(f.killed, [f.spawned.worker[1]!.pid], "结束仍在跑的后台进程");
  assert.equal(f.timers.length, 0);
});

test("关停:不再重启,两个子进程都结束", () => {
  const f = fakes();
  f.backend.stop();
  assert.deepEqual(f.killed.sort(), [f.spawned.api[0]!.pid, f.spawned.worker[0]!.pid].sort());
  f.spawned.api[0]!.emit("exit", null, "SIGTERM");
  assert.equal(f.timers.length, 0);
});

test("Windows 启动脚本由后端守护进程拉起 API 与后台进程,子孙都在 $apiTree 里一起清理", () => {
  const ps = fs.readFileSync(path.join(REPO, "scripts", "start.ps1"), "utf8");
  assert.match(ps, /\$api = Start-Process -FilePath \$nodeExe -ArgumentList @\("orchestrator\\src\\backend_supervisor\.ts", "--port", "\$apiPortChosen", "--host", "127\.0\.0\.1"\) -WorkingDirectory \$root -PassThru -NoNewWindow/);
  assert.doesNotMatch(ps, /"orchestrator\\src\\api\.ts"/, "不再直接起单进程的 API");
  assert.match(ps, /Stop-ProcessTree \$api \$apiTree/);
});

test("一键更新后(API 以 75 退出):先结束旧的后台进程,等它退出,再用新进程拉起 API 与后台进程;守护进程不结束", async () => {
  const f = fakes();
  let finished = false;
  void f.backend.done.then(() => { finished = true; });
  const oldWorker = f.spawned.worker[0]!;
  f.spawned.api[0]!.emit("exit", RESTART_EXIT_CODE, null);
  assert.deepEqual(f.killed, [oldWorker.pid], "先结束旧的后台进程");
  assert.equal(f.spawned.api.length, 1, "旧后台进程还没退出前不起新的");
  oldWorker.emit("exit", 143, null);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([f.spawned.api.length, f.spawned.worker.length, f.backend.generation], [2, 2, 2]);
  assert.ok(f.logs.some((l) => l.includes(BACKEND_RESTART_NOTE)));
  assert.equal(f.timers.length, 0, "不是退避重启,是立即换新");
  // 新一代照常守护:之后再崩溃只重启自己
  f.spawned.worker[1]!.emit("exit", 1, null);
  f.timers.shift()!.fn();
  assert.deepEqual([f.spawned.api.length, f.spawned.worker.length], [2, 3]);
  // 再更新一次也行
  f.spawned.api[1]!.emit("exit", RESTART_EXIT_CODE, null);
  f.spawned.worker[2]!.emit("exit", 143, null);
  await new Promise((r) => setImmediate(r));
  assert.equal(f.backend.generation, 3);
  assert.equal(finished, false);
  f.backend.stop();
  assert.ok(f.killed.includes(f.spawned.api[2]!.pid) && f.killed.includes(f.spawned.worker[3]!.pid), "关停结束的是最新一代");
});

test("更新后重启途中收到关停:不再拉起新一代", async () => {
  const f = fakes();
  f.spawned.api[0]!.emit("exit", RESTART_EXIT_CODE, null);
  f.backend.stop();
  f.spawned.worker[0]!.emit("exit", 143, null);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([f.spawned.api.length, f.spawned.worker.length], [1, 1]);
});

test("页面用打包好的(Windows):一键更新后先重新打包页面再拉起新一代;打包失败只记一行,照样重启", async () => {
  const order: string[] = [];
  let release: () => void = () => {};
  const f = fakes(5, () => new Promise<void>((r) => { order.push("build"); release = r; }));
  f.spawned.api[0]!.emit("exit", RESTART_EXIT_CODE, null);
  f.spawned.worker[0]!.emit("exit", 143, null);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ["build"]);
  assert.equal(f.spawned.api.length, 1, "打包完才起新的 API");
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(f.spawned.api.length, 2);

  const g = fakes(5, async () => { throw new Error("打包失败"); });
  g.spawned.api[0]!.emit("exit", RESTART_EXIT_CODE, null);
  g.spawned.worker[0]!.emit("exit", 143, null);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(g.spawned.api.length, 2, "打包失败照样换新后端");
  assert.ok(g.logs.some((l) => l.includes("页面没重新打包好")));
  g.backend.stop();
  f.backend.stop();
});
