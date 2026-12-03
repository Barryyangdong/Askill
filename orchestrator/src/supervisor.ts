/**
 * 子进程守护:异常退出(非 0 退出码 / 被信号杀掉 / 起不来)时按指数退避自动重启。
 *
 * 用在启动器里守本机 API:API 进程里跑着 HTTP、定时任务与后台循环,
 * 以前它一崩整个产品就停了(页面与 API 一起退出),而且没人重启。
 *
 * 规则:
 * - 退出码 0 = 自己正常收工 → 不重启,对外发一次 `exit`(与以前一样同步关闭另一进程);
 * - 其余退出 → 第 n 次连续失败等 min(base·2^(n-1), max) 再重启(默认 1s、2s、4s… 上限 30s);
 * - 连续失败到 maxFailures 次就放弃,发 `exit` 并在 `giveUpMessage` 里说明原因;
 * - 一次运行持续超过 stableMs 就认为恢复正常,连续失败计数清零。
 *
 * 对外的形状刻意与 ChildProcess 的 `exit` 事件一致(once/removeListener),
 * 启动器的关停监视器不用区分是直接的子进程还是守护器。
 */
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

export interface SupervisorOptions {
  /** 给人看的名字,如「本机 API」 */
  label: string;
  spawn: () => ChildProcess;
  maxFailures?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  stableMs?: number;
  log?: (line: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export const DEFAULT_MAX_FAILURES = 5;
export const DEFAULT_BASE_DELAY_MS = 1_000;
export const DEFAULT_MAX_DELAY_MS = 30_000;
export const DEFAULT_STABLE_MS = 60_000;

/** 第 n 次连续失败(从 1 起)之后等多久再重启 */
export function restartDelayMs(failures: number, base = DEFAULT_BASE_DELAY_MS, max = DEFAULT_MAX_DELAY_MS): number {
  const n = Math.max(1, Math.floor(failures));
  return Math.min(max, base * 2 ** Math.min(n - 1, 30));
}

/** 本机 API 更新完代码后用这个退出码请启动器整套重启(和 update_apply.ts 同值) */
export const RESTART_EXIT_CODE = 75;

export class ChildSupervisor extends EventEmitter {
  readonly label: string;
  private readonly opts: Required<Omit<SupervisorOptions, "label" | "spawn">> & Pick<SupervisorOptions, "spawn">;
  private child: ChildProcess | null = null;
  private startedAt = 0;
  private failures = 0;
  private timer: unknown = null;
  private stopped = false;
  private finished = false;
  /** 第几次启动(含首次);测试与日志用 */
  starts = 0;
  /** 放弃重启时的说明;未放弃为 null */
  giveUpMessage: string | null = null;
  /** 最近一次启动失败(spawn error)的原因 */
  launchError: Error | null = null;

  constructor(options: SupervisorOptions) {
    super();
    this.label = options.label;
    this.opts = {
      spawn: options.spawn,
      maxFailures: options.maxFailures ?? DEFAULT_MAX_FAILURES,
      baseDelayMs: options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS,
      maxDelayMs: options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
      stableMs: options.stableMs ?? DEFAULT_STABLE_MS,
      log: options.log ?? ((line: string) => console.error(line)),
      now: options.now ?? Date.now,
      setTimer: options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms)),
      clearTimer: options.clearTimer ?? ((h: unknown) => clearTimeout(h as NodeJS.Timeout)),
    };
  }

  /** 当前在跑的子进程(重启等待期间为 null) */
  get current(): ChildProcess | null { return this.child; }
  get consecutiveFailures(): number { return this.failures; }
  /** 已经放弃或正常收工,不会再有子进程 */
  get done(): boolean { return this.finished; }

  start(): this {
    if (this.stopped || this.finished || this.child) return this;
    this.launch();
    return this;
  }

  private launch(): void {
    this.timer = null;
    if (this.stopped || this.finished) return;
    this.starts += 1;
    let child: ChildProcess;
    try {
      child = this.opts.spawn();
    } catch (error) {
      this.launchError = error instanceof Error ? error : new Error(String(error));
      this.onFailure(`无法启动:${this.launchError.message}`);
      return;
    }
    this.child = child;
    this.startedAt = this.opts.now();
    let settled = false;
    const settle = (code: number | null, signal: NodeJS.Signals | null, launchError?: Error) => {
      if (settled) return;
      settled = true;
      if (this.child === child) this.child = null;
      if (this.stopped || this.finished) return;
      if (launchError) {
        this.launchError = launchError;
        this.onFailure(`无法启动:${launchError.message}`);
        return;
      }
      // 0 = 正常收工;RESTART_EXIT_CODE = 更新完成、请整套用新代码重启:都不在这里原地拉起
      if (code === 0 || code === RESTART_EXIT_CODE) {
        this.finish(code, null, null);
        return;
      }
      // 跑够久了才挂:当作一次新的偶发故障,从头计数
      if (this.opts.now() - this.startedAt >= this.opts.stableMs) this.failures = 0;
      this.onFailure(code === null ? `被信号 ${signal ?? "未知"} 终止` : `退出码 ${code}`, code, signal);
    };
    child.once("error", (error) => settle(null, null, error));
    child.once("exit", (code, signal) => settle(code, signal));
  }

  private onFailure(reason: string, code: number | null = null, signal: NodeJS.Signals | null = null): void {
    this.failures += 1;
    if (this.failures >= this.opts.maxFailures) {
      const message = `${this.label}连续 ${this.failures} 次异常退出(最近一次:${reason}),已停止自动重启。请查看上方日志排查后重新运行启动命令。`;
      this.opts.log(`[supervisor] ${message}`);
      this.finish(code, signal, message);
      return;
    }
    const delay = restartDelayMs(this.failures, this.opts.baseDelayMs, this.opts.maxDelayMs);
    this.opts.log(`[supervisor] ${this.label}异常退出(${reason}),${Math.round(delay / 100) / 10} 秒后自动重启(第 ${this.failures} 次,连续 ${this.opts.maxFailures} 次失败会停止)。`);
    this.emit("restart_scheduled", { failures: this.failures, delayMs: delay, reason });
    this.timer = this.opts.setTimer(() => this.launch(), delay);
  }

  private finish(code: number | null, signal: NodeJS.Signals | null, message: string | null): void {
    if (this.finished) return;
    this.finished = true;
    this.giveUpMessage = message;
    this.emit("exit", code, signal, message);
  }

  /** 关停:取消待定的重启,不再发 exit;返回当前子进程(交给调用方去杀) */
  stop(): ChildProcess | null {
    this.stopped = true;
    if (this.timer !== null) { this.opts.clearTimer(this.timer); this.timer = null; }
    return this.child;
  }
}
