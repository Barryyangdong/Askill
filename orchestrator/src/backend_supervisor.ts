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
 * 一键更新:API 以 75 退出 = 代码已更新,结束旧的后台进程后重新拉起 API 与后台进程(新进程读新代码),
 * 端口不变,页面服务器不动,页面等到新版本的 API 起来后自己刷新。本守护进程自己的代码要到下次启动才换。
 * 页面用打包好的(启动脚本设 VRA_UI_PREVIEW=1)时,重启前先把页面重新打包(ui_build.ts):vite preview 每个请求现找文件,打完就是新页面。
 *
 * 这里属于 Core:只管进程生命周期,不认识任何垂类业务。
 */
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BACKGROUND_PROCESS_ENV } from "./background_services.ts";
import { stopChild, stopSupervised, superviseBackend, type BackendSupervisors } from "./startup.ts";
import { RESTART_EXIT_CODE, type SupervisorOptions } from "./supervisor.ts";
import { ensureUiBuild } from "./ui_build.ts";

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
  // VRA_LAUNCHER_RESTART=backend:更新完成后 API 以 75 退出,这里用新代码重新拉起 API 与后台进程;
  // 页面服务器归 PowerShell 启动脚本管、不重启,所以页面依赖变了时 API 会改报「请手动重开」(见 update_apply.ts)
  const childEnv: NodeJS.ProcessEnv = { ...env, [BACKGROUND_PROCESS_ENV]: "separate", VRA_LAUNCHER_RESTART: "backend" };
  const opts = { cwd: repoRoot, env: childEnv, stdio: "inherit" as const, windowsHide: true, detached: process.platform !== "win32" };
  return {
    api: { file: execPath, args: [path.join("orchestrator", "src", "api.ts"), "--port", String(args.port), "--host", args.host], opts },
    worker: { file: execPath, args: [path.join("orchestrator", "src", "worker.ts")], opts },
  };
}

export interface RunningBackend {
  /** 当前这一代的两个守护器(更新后重启会换新的一代) */
  readonly api: BackendSupervisors["api"];
  readonly worker: BackendSupervisors["worker"];
  /** 第几代(首次为 1,每次更新后重启加 1) */
  readonly generation: number;
  /** 本机 API 守护器结束(放弃 / 收工)时给出退出码;更新后重启不算结束 */
  done: Promise<number>;
  stop: () => void;
}

export const BACKEND_RESTART_NOTE = "已更新到新版本,正在用新代码重启本机 API 与后台进程…";

export function runBackend(opts: {
  spawnApi: () => ChildProcess;
  spawnWorker: () => ChildProcess;
  log?: (line: string) => void;
  kill?: (child: ChildProcess) => void;
  supervisor?: Omit<SupervisorOptions, "label" | "spawn" | "log">;
  /** 等旧的后台进程退干净的上限,默认 10 秒 */
  drainMs?: number;
  /** 更新后、拉起新一代之前做的事(页面用打包好的时重新打包);失败只记一行,照样重启 */
  beforeRestart?: () => Promise<void>;
}): RunningBackend {
  const log = opts.log ?? ((l: string) => console.error(l));
  const kill = opts.kill ?? stopChild;
  let current: BackendSupervisors;
  let generation = 0;
  let stopped = false;
  let resolveDone: (code: number) => void = () => {};
  const done = new Promise<number>((resolve) => { resolveDone = resolve; });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    stopSupervised([current.api, current.worker], kill);
  };
  /** 结束旧的后台进程,等它真的退出(锁和取数进程池随之释放)再起新的一代 */
  const drain = (child: ChildProcess | null): Promise<void> => new Promise((resolve) => {
    if (!child || child.exitCode != null || child.signalCode != null) return resolve();
    const timer = setTimeout(resolve, opts.drainMs ?? 10_000);
    (timer as { unref?: () => void }).unref?.();
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    kill(child);
  });
  const launch = () => {
    generation += 1;
    const sups = superviseBackend(opts);
    current = sups;
    sups.api.once("exit", (code: number | null, _signal: NodeJS.Signals | null, detail?: string | null) => {
      if (stopped) return;
      if (code === RESTART_EXIT_CODE) {
        // 更新完成:两个子进程都换成新进程(新进程读到的是新代码);本守护进程自己不换
        log(`[backend] ${BACKEND_RESTART_NOTE}`);
        void drain(sups.worker.stop())
          .then(() => opts.beforeRestart?.())
          .catch((e: unknown) => log(`[backend] 页面没重新打包好(${e instanceof Error ? e.message : String(e)}),请关掉启动窗口再重新运行启动命令。`))
          .then(() => { if (!stopped) launch(); });
        return;
      }
      if (detail) log(`[backend] ${detail}`);
      stop();
      resolveDone(code === 0 ? 0 : code ?? 1);
    });
  };
  launch();
  return {
    get api() { return current.api; },
    get worker() { return current.worker; },
    get generation() { return generation; },
    done, stop,
  };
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
    ...(process.env.VRA_UI_PREVIEW === "1" ? { beforeRestart: async () => { await ensureUiBuild(repoRoot, process.env, { log: (l) => console.error(l) }); } } : {}),
  });
  const quit = (code: number) => { backend.stop(); setTimeout(() => process.exit(code), 500).unref(); };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const) {
    try { process.once(signal, () => quit(130)); } catch { /* 该平台没有这个信号 */ }
  }
  // 留住进程:守护器的定时器在重启等待期间可能是唯一的句柄
  const keepAlive = setInterval(() => undefined, 60 * 60_000);
  void backend.done.then((code) => { clearInterval(keepAlive); process.exit(code); });
}
