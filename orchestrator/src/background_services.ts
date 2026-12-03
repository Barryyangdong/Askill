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
import type { ServiceContext } from "./service.ts";

const services = new Map<string, (ctx:ServiceContext)=>()=>void>();
export function registerBackgroundService(id:string, start:(ctx:ServiceContext)=>()=>void) { services.set(id,start); }
export function registeredBackgroundServices(): string[] { return [...services.keys()]; }
export function startBackgroundServices(ctx:ServiceContext) {
  const stops = [...services.values()].map(start=>start(ctx));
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
