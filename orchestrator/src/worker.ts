#!/usr/bin/env node
/**
 * 后台进程(双进程形态,见 background_services.ts):定时任务调度 + 已注册的后台服务(持续监测、原始响应清理等)。
 * 不监听任何端口、不处理 HTTP;页面要看的状态由各服务写进数据目录,本机 API 进程从那里读。
 *
 * 由启动器(startup.ts)在 macOS / Linux 上以 ChildSupervisor 守护:崩溃按退避自动重启,与本机 API 互不牵连。
 * 用法:node orchestrator/src/worker.ts
 *
 * 这里属于 Core:只管进程生命周期;具体有哪些定时任务和后台服务由入口处的垂类注册(与 api.ts 同一个 composition root)。
 */
import { registerBackgroundService, startBackgroundServices } from "./background_services.ts";
import { withFetchPriority } from "./fetch_priority.ts";
import { outboundSettled, startScheduler } from "./notify.ts";
import { installProcessGuards } from "./process_guards.ts";
import { startRawRetention } from "./raw_retention.ts";
import { closeFetchPools, redact, serviceContext, type ServiceContext } from "./service.ts";
import { loadSavedAgentPaths } from "./local_agent_runtime.ts";

// **composition root**:与 api.ts 相同,垂类在入口注册(定时任务、后台服务都在这里挂上)
import "./finance/register_tasks.ts";

/** 被 SIGTERM / SIGINT 正常停下时的退出码:非 0,单独被杀时守护器会把它拉起;启动器整套关停时守护器已先停了,不会重启 */
export const WORKER_SIGNAL_EXIT_CODE = 143;

export interface WorkerDeps {
  startScheduler?: (ctx: ServiceContext) => () => void | Promise<void>;
  startServices?: (ctx: ServiceContext) => () => void;
  closePools?: () => Promise<void>;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
}

export interface RunningWorker {
  /** 停掉调度、后台服务并关掉常驻取数进程池;可重复调用 */
  stop: () => Promise<void>;
}

const OUTBOUND_DRAIN_MS = 2_000;

/** 启动后台进程的全部内容(可测:依赖都能换成假的) */
export function startWorker(ctx: ServiceContext, deps: WorkerDeps = {}): RunningWorker {
  const env = deps.env ?? process.env;
  const log = deps.log ?? ((line: string) => console.error(line));
  const stopServices = (deps.startServices ?? ((c: ServiceContext) => startBackgroundServices(c, { inWorker: true })))(ctx);
  const stopScheduler: () => void | Promise<void> = env.VRA_SCHEDULER === "off" ? () => undefined
    : deps.startScheduler ? deps.startScheduler(ctx)
    // 定时任务的取数按「后台」档排队(fetch_priority.ts),不挡页面直接读的常备读数
    : withFetchPriority("background", () => startScheduler(ctx));
  let stopped: Promise<void> | null = null;
  return {
    stop: () => {
      stopped ??= (async () => {
        try { await stopScheduler(); } catch (e) { log(`[worker] 停止调度出错:${redact(String(e), 200)}`); }
        try { stopServices(); } catch (e) {
          const details = e instanceof AggregateError ? e.errors.map(String).join("; ") : String(e);
          log(`[worker] 后台服务停止失败:${redact(details, 200)}`);
        }
        // 刚触发、正往外发的提醒:等它发完再走,最多 2 秒(收到停止信号 3 秒后进程一定退出;等不到的那几条收件箱里已经有了)
        await outboundSettled(OUTBOUND_DRAIN_MS);
        await (deps.closePools ?? closeFetchPools)().catch(() => undefined);
      })();
      return stopped;
    },
  };
}

function isEntryPath(argv1: string | undefined): boolean {
  return /[\\/]worker\.(ts|js|mjs|cjs)$/.test(argv1 ?? "");
}

function main(): void {
  const ctx = serviceContext();
  loadSavedAgentPaths(ctx.dataRoot);
  // 原始响应保留(默认 7 天 + 总量 2 GB):启动后与每天清理一次
  registerBackgroundService("raw-retention", (c) => startRawRetention(c.dataRoot));
  const worker = startWorker(ctx);
  // 常驻:定时器都 unref 了,用一个不 unref 的心跳把进程留住
  const keepAlive = setInterval(() => undefined, 60 * 60_000);
  const quit = (code: number) => {
    clearInterval(keepAlive);
    const force = setTimeout(() => process.exit(code), 3_000);
    force.unref();
    void worker.stop().finally(() => process.exit(code));
  };
  // 进程级兜底:漏网的 Promise 拒绝只记日志;未捕获异常 → 停后台 → 非 0 退出,由启动器的守护器重启
  installProcessGuards({ shutdown: (done) => { void worker.stop().finally(done); } });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.once(signal, () => quit(WORKER_SIGNAL_EXIT_CODE));
  console.error(`[worker] 后台进程已启动(pid ${process.pid}):定时任务与后台服务在这里运行,本机 API 只处理页面请求`);
}

if (isEntryPath(process.argv[1])) {
  try { main(); }
  catch (e) { console.error(`[worker] ${e instanceof Error ? e.message : String(e)}`); process.exit(1); }
}
