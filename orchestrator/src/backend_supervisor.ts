#!/usr/bin/env node
/**
 * 后端守护进程:同时拉起并守护本机 API(api.ts)与后台进程(worker.ts),两者崩溃各自按退避重启、互不牵连。
 *
 * 给 Windows 启动脚本(scripts\start.ps1)用:那边的页面进程、端口选择、进程树清理都由 PowerShell 管,
 * 本进程只替换原来「直接起 api.ts」的那一步,把双进程形态与守护逻辑放在可测的 Node 里(和 macOS / Linux 的
 * startup.ts 共用 superviseBackend)。
 *
 * 用法:node orchestrator/src/backend_supervisor.ts --port <API 端口> --host 127.0.0.1
 * 退出:本机 API 放弃重启 / 正常收工时本进程以同样的退出码退出(启动脚本据此关闭页面);收到 Ctrl+C / 关闭信号时
 * 先停止重启再结束两个子进程。后台进程放弃重启只打一行说明,不退出(页面仍可用)。
 *
 * 这里属于 Core:只管进程生命周期,不认识任何垂类业务。
 */
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BACKGROUND_PROCESS_ENV } from "./background_services.ts";
import { stopChild, stopSupervised, superviseBackend, type BackendSupervisors } from "./startup.ts";
import type { SupervisorOptions } from "./supervisor.ts";

export interface BackendArgs { port: number; host: string }

export function parseBackendArgs(args: readonly string[]): BackendArgs {
  const value = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const rawPort = value("--port");
  if (!rawPort || !/^\d+$/.test(rawPort) || Number(rawPort) > 65535) throw new Error("--port 要填 0–65535 的端口");
  const host = value("--host") ?? "127.0.0.1";
  // 和 api.ts 一样:非回环绑定要显式 token;这里只给本机启动脚本用,干脆只收回环
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("后端守护进程只绑定回环地址");
  return { port: Number(rawPort), host };
}

/** 两个子进程的启动参数(可测:不真的起进程) */
export function backendCommands(args: BackendArgs, repoRoot: string, env: NodeJS.ProcessEnv, execPath = process.execPath) {
  const childEnv: NodeJS.ProcessEnv = { ...env, [BACKGROUND_PROCESS_ENV]: "separate" };
  // 更新完成后的「整套重启」(退出码 75)需要外层启动器接住;这里接不住,不告诉 API 可以这样做
  delete childEnv.VRA_LAUNCHER_RESTART;
  const opts = { cwd: repoRoot, env: childEnv, stdio: "inherit" as const, windowsHide: true, detached: process.platform !== "win32" };
  return {
    api: { file: execPath, args: [path.join("orchestrator", "src", "api.ts"), "--port", String(args.port), "--host", args.host], opts },
    worker: { file: execPath, args: [path.join("orchestrator", "src", "worker.ts")], opts },
  };
}

export interface RunningBackend extends BackendSupervisors {
  /** 本机 API 守护器结束(放弃 / 收工)时给出退出码 */
  done: Promise<number>;
  stop: () => void;
}

export function runBackend(opts: {
  spawnApi: () => ChildProcess;
  spawnWorker: () => ChildProcess;
  log?: (line: string) => void;
  kill?: (child: ChildProcess) => void;
  supervisor?: Omit<SupervisorOptions, "label" | "spawn" | "log">;
}): RunningBackend {
  const sups = superviseBackend(opts);
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopSupervised([sups.api, sups.worker], opts.kill ?? stopChild);
  };
  const done = new Promise<number>((resolve) => {
    sups.api.once("exit", (code: number | null, _signal: NodeJS.Signals | null, detail?: string | null) => {
      if (detail) (opts.log ?? ((l: string) => console.error(l)))(`[backend] ${detail}`);
      stop();
      resolve(code === 0 ? 0 : code ?? 1);
    });
  });
  return { ...sups, done, stop };
}

function isEntryPath(argv1: string | undefined): boolean {
  return /[\\/]backend_supervisor\.(ts|js|mjs|cjs)$/.test(argv1 ?? "");
}

if (isEntryPath(process.argv[1])) {
  let args: BackendArgs;
  try { args = parseBackendArgs(process.argv.slice(2)); }
  catch (e) { console.error(`[backend] ${e instanceof Error ? e.message : String(e)}`); process.exit(2); }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const cmd = backendCommands(args, repoRoot, process.env);
  const backend = runBackend({
    spawnApi: () => spawn(cmd.api.file, cmd.api.args, cmd.api.opts),
    spawnWorker: () => spawn(cmd.worker.file, cmd.worker.args, cmd.worker.opts),
  });
  const quit = (code: number) => { backend.stop(); setTimeout(() => process.exit(code), 500).unref(); };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
    try { process.once(signal, () => quit(130)); } catch { /* 该平台没有这个信号 */ }
  }
  // 留住进程:守护器的定时器在重启等待期间可能是唯一的句柄
  const keepAlive = setInterval(() => undefined, 60 * 60_000);
  void backend.done.then((code) => { clearInterval(keepAlive); process.exit(code); });
}
