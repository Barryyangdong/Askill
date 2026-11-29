/**
 * 进程级兜底(本机 API 进程用)。
 *
 * - unhandledRejection:某处 `void promise` 漏了 .catch。Node 22 默认直接退出整个进程 ——
 *   盘中一次漏网的拒绝就会让页面、定时任务和后台循环一起停。这里只记日志、不退出。
 * - uncaughtException:同步异常逃出了事件循环,进程状态已不可信。记日志 → 优雅关闭
 *   (停止接新请求、停后台服务)→ 以非 0 退出,交给启动器的守护器按退避重启。
 *   关闭超过 graceMs 还没完成就强制退出。
 *
 * 日志只记脱敏后的错误摘要。
 */
import { redact } from "./service_redact.ts";

export const UNCAUGHT_EXIT_CODE = 70;

export interface ProcessGuardOptions {
  /** 优雅关闭:停止接新请求、停后台服务。完成后调 done */
  shutdown: (done: () => void) => void;
  log?: (line: string) => void;
  exit?: (code: number) => void;
  graceMs?: number;
  proc?: Pick<NodeJS.EventEmitter, "on" | "removeListener">;
  setTimer?: (fn: () => void, ms: number) => unknown;
}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}${error.stack ? `\n${error.stack.split("\n").slice(1, 6).join("\n")}` : ""}`;
  return String(error);
}

/** 装上两个处理器,返回卸载函数 */
export function installProcessGuards(opts: ProcessGuardOptions): () => void {
  const log = opts.log ?? ((line: string) => console.error(line));
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const proc = opts.proc ?? process;
  const graceMs = opts.graceMs ?? 3_000;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms).unref());
  let exiting = false;

  const onRejection = (reason: unknown) => {
    log(JSON.stringify({ level: "error", evt: "unhandled_rejection", err: redact(describe(reason), 1200) }));
  };
  const onException = (error: unknown) => {
    log(JSON.stringify({ level: "fatal", evt: "uncaught_exception", err: redact(describe(error), 1200) }));
    if (exiting) return;
    exiting = true;
    let exited = false;
    const finish = () => { if (!exited) { exited = true; exit(UNCAUGHT_EXIT_CODE); } };
    setTimer(finish, graceMs);
    try { opts.shutdown(finish); }
    catch (e) {
      log(JSON.stringify({ level: "error", evt: "shutdown_failed", err: redact(describe(e), 600) }));
      finish();
    }
  };
  proc.on("unhandledRejection", onRejection);
  proc.on("uncaughtException", onException);
  return () => {
    proc.removeListener("unhandledRejection", onRejection);
    proc.removeListener("uncaughtException", onException);
  };
}
