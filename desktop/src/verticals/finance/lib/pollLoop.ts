/**
 * 递归 setTimeout 的轮询循环,整个「取一次 → 排下一拍」上一把锁:
 * 一拍还在取的时候再叫它(页面切回来、手动催一下)什么都不做,由这一拍回来后照常排下一拍;
 * 空闲时叫它就掐掉等着的定时器、马上取。所以无论切多少次页面,永远只有一条循环、一个定时器。
 * (以前可见性回调直接再起一条 loop:请求在路上时切回来,两条循环都会排定时器,越切越多。)
 *
 * 没取到就让 tick 抛错,隔多久再问由全站那一套规则定(query/pollRules.ts):
 * 401 / 403 停下等能用了再取,429 等本机服务说的那么久,其余翻倍退避。tick 自己不用管。
 */
import { waitForAccess } from "./accessGate.ts";
import { backoffMs, limitedFor } from "./query/pollRules.ts";

export interface PollTimers {
  set(fn: () => void, ms: number): number;
  clear(id: number): void;
}

/** 没取到:`next` = 隔多久再问,false = 被拒了、停着等能用;`failures` = 连着第几次 */
export type PollFail = (error: unknown, next: number | false, failures: number) => void;

export interface PollLoopOptions {
  /** 这一拍该不该取(页面可见、开盘、名单不空);不该取时隔 idleMs 再看 */
  shouldRun(): boolean;
  /** 取一次,返回下一拍等多久(毫秒);null = 不用再问了。抛错 = 没取到 */
  tick(): Promise<number | null>;
  idleMs: number;
  /** 正常间隔,没取到时从它起翻倍;不给就用 idleMs */
  every?: number;
  /** 真在取 / 在等开盘或切回页面 */
  onState?(polling: boolean): void;
  onFail?: PollFail;
  /** 第一拍先等这么久(刚取过、不用马上再取) */
  firstMs?: number;
  /** 没取到时的等待打散成一半到一倍之间:很多页面同时断开时,别一起回来问 */
  spread?: boolean;
  timers?: PollTimers;
}

const windowTimers: PollTimers = {
  set: (fn, ms) => setTimeout(fn, ms) as unknown as number,
  clear: (id) => clearTimeout(id),
};

export interface PollLoop {
  /** 空闲就马上取一次。限流没到时间的不提前,`force`(用户点的刷新)除外 */
  kick(force?: boolean): void;
  stop(): void;
}

export function startPollLoop(o: PollLoopOptions): PollLoop {
  const t = o.timers ?? windowTimers;
  let stopped = false;
  let running = false;
  let timer: number | null = null;
  let failures = 0;
  let limitedUntil = 0;
  let waiting: (() => void) | null = null;
  const clear = () => {
    if (timer !== null) { t.clear(timer); timer = null; }
    waiting?.(); waiting = null;
  };

  const loop = async () => {
    if (stopped || running) return;
    clear();
    if (!o.shouldRun()) {
      o.onState?.(false);
      timer = t.set(loop, o.idleMs);
      return;
    }
    o.onState?.(true);
    running = true;
    let wait: number | null | false;
    try {
      wait = await o.tick();
      failures = 0; limitedUntil = 0;
    } catch (error) {
      if (stopped) return;
      failures += 1;
      wait = backoffMs(error, failures, o.every ?? o.idleMs);
      if (o.spread && wait) wait = Math.max(limitedFor(error) ?? 0, Math.round(wait * (0.5 + Math.random() / 2)));
      limitedUntil = limitedFor(error) !== null && wait !== false ? Date.now() + wait : 0;
      o.onFail?.(error, wait, failures);
    } finally {
      running = false;
    }
    // 取的途中被停掉(卸载 / 关掉开关):到此为止,别再排下一拍
    if (wait === null) { stopped = true; return; }
    if (stopped) return;
    if (wait === false) {
      o.onState?.(false);
      waiting = waitForAccess(() => { waiting = null; void loop(); });
      return;
    }
    timer = t.set(loop, wait);
  };

  if (o.firstMs) timer = t.set(loop, o.firstMs); else void loop();
  return {
    kick: (force = false) => { if (force || Date.now() >= limitedUntil) void loop(); },
    stop: () => { stopped = true; clear(); },
  };
}

export interface VisiblePollOptions {
  onFail?: PollFail;
  firstMs?: number;
  /** 第一拍不管页面露没露出来都取(在新标签页里后台打开的报告),之后照旧 */
  firstHidden?: boolean;
  /** 见 PollLoopOptions.spread */
  spread?: boolean;
  /** 切回页面时要不要马上问一次(默认要);不急的给 false,等下一拍 */
  onShow?: boolean;
}

/** 页面露着才问;切走就停,切回来马上问一次。tick 返回 null = 有终局结果,不再问。返回停下的函数,`.kick()` 是手动催一次 */
export function pollWhileVisible(tick: (signal: AbortSignal) => Promise<number | null>, every: number, opts: VisiblePollOptions = {}): (() => void) & { kick(force?: boolean): void } {
  const page = typeof document === "undefined" ? null : document;
  const control = new AbortController();
  let first = opts.firstHidden === true;
  const loop = startPollLoop({
    shouldRun: () => first || !page?.hidden,
    tick: () => { first = false; return tick(control.signal); },
    idleMs: every,
    onFail: opts.onFail,
    firstMs: opts.firstMs,
    spread: opts.spread,
  });
  const visible = () => { if (!page?.hidden) loop.kick(); };
  if (opts.onShow !== false) page?.addEventListener("visibilitychange", visible);
  return Object.assign(() => {
    loop.stop();
    control.abort();
    page?.removeEventListener("visibilitychange", visible);
  }, { kick: loop.kick });
}
