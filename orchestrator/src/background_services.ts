/**
 * 后台服务注册表 + 「后台在哪个进程里跑」的约定。
 *
 * 两种进程形态:
 * - 单进程(默认;Windows 启动脚本、直接运行 api.ts、测试):本机 API 进程自己跑定时任务与后台服务;
 * - 双进程(macOS / Linux 启动器):启动器给两个子进程都设 `VRA_BACKGROUND_PROCESS=separate`,
 *   API 进程只处理 HTTP,定时任务与后台服务全在 worker.ts 进程里。两者各自由启动器守护、崩溃各自重启。
 *
 * 两个进程之间不直接通信:状态都经数据目录里的文件交接(谁写谁读见各服务的说明),
 * 「对方还活着吗」用内核文件锁判断(process_ownership.ts),不新开任何网络端口。
 */
import { withFetchPriority } from "./fetch_priority.ts";
import type { ServiceContext } from "./service.ts";

interface ServiceDef { start:(ctx:ServiceContext)=>()=>void; workerOnly:boolean }
const services = new Map<string, ServiceDef>();
/**
 * 登记一个后台服务。`workerOnly`:只在独立的后台进程(worker.ts)里跑 —— 单进程形态(直接运行 api.ts、测试)不起,
 * 那里照旧由页面请求带动;用于「替所有页面提前把数备好」这类只在双进程下才有意义、单进程里会和请求抢活的服务。
 */
export function registerBackgroundService(id:string, start:(ctx:ServiceContext)=>()=>void, opts:{ workerOnly?: boolean } = {}) { services.set(id,{ start, workerOnly: opts.workerOnly===true }); }
export function registeredBackgroundServices(): string[] { return [...services.keys()]; }
export function startBackgroundServices(ctx:ServiceContext, opts:{ inWorker?: boolean } = {}) {
  // 后台服务里的取数都按「后台」档排队(fetch_priority.ts):起的定时器继承这个标记,页面请求先派
  const stops = [...services.values()].filter(s=>opts.inWorker===true || !s.workerOnly).map(s=>withFetchPriority("background", () => s.start(ctx)));
  return () => {
    const errors: unknown[] = [];
    for (const stop of stops) { try { stop(); } catch (error) { errors.push(error); } }
    if (errors.length) throw new AggregateError(errors, "后台服务停止失败");
  };
}

export const BACKGROUND_PROCESS_ENV = "VRA_BACKGROUND_PROCESS";

/** 后台(定时任务 + 后台服务)是否放在独立的 worker 进程里;是的话 API 进程不跑任何后台循环 */
export function backgroundInSeparateProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[BACKGROUND_PROCESS_ENV] === "separate";
}
