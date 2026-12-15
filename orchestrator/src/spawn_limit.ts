/**
 * 一次一进程的 Python 子进程:本进程里同一时刻最多起几个。
 *
 * 常驻取数进程池(pyworker.ts)自己有进程数上限;这里管池外另起的那些 ——
 * 取数池不接的老式脚本、池起不来时的退路、对话式工具、计算模块的短调用。
 * 每个 Python 进程常驻内存约 55–70MB:小内存容器里一个长任务同时起七八个,就会撞上容器的内存上限被内核杀掉
 * (2026-12-11 线上任务容器就是这样没的)。所以这里排队,而不是让它们一起起来。
 *
 * 上限:环境变量 VRA_PY_SPAWN_MAX(1–16);没设时按角色给默认值 —— 网站版的接口进程、任务进程是 2,其余(本机版、
 * 后台进程)是 4。排队只等名额,不另设时限:调用方自己的取消信号一到就不再等。
 *
 * 本文件是 Core:不含任何垂类概念。
 */

export interface SpawnSlotStats { limit: number; active: number; queued: number; peak: number }

/** 默认上限:网站版接口进程、任务进程的容器内存小,给 2;其余 4 */
export function spawnLimit(env: NodeJS.ProcessEnv = process.env): number {
  const set = Math.trunc(Number(env.VRA_PY_SPAWN_MAX));
  if (Number.isFinite(set) && set >= 1) return Math.min(set, 16);
  const role = String(env.VRA_ROLE ?? "").trim();
  return role === "tasks" || role === "api" ? 2 : 4;
}

let active = 0;
let peak = 0;
const waiting: { go: () => void; signal?: AbortSignal; drop: () => void }[] = [];

function next(): void {
  while (waiting.length && active < spawnLimit()) {
    const w = waiting.shift()!;
    if (w.signal?.aborted) { w.drop(); continue; }
    active++;
    peak = Math.max(peak, active);
    w.go();
  }
}

/**
 * 占一个名额再跑 fn,fn 结束(成功、失败都算)归还。signal 在排队时断开 = 不再等,抛 AbortError。
 * fn 里起的子进程应在 fn 返回前退出(用 close 事件收尾),名额才真的对应「活着的进程」。
 */
export async function withSpawnSlot<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw abortError();
  await new Promise<void>((resolve, reject) => {
    const w = {
      go: () => { signal?.removeEventListener("abort", onAbort); resolve(); },
      signal,
      drop: () => { signal?.removeEventListener("abort", onAbort); reject(abortError()); },
    };
    const onAbort = () => {
      const i = waiting.indexOf(w);
      if (i >= 0) { waiting.splice(i, 1); w.drop(); }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    waiting.push(w);
    next();
  });
  try { return await fn(); }
  finally { active--; next(); }
}

function abortError(): Error {
  const e = new Error("排队等子进程名额时已取消");
  e.name = "AbortError";
  return e;
}

/** 诊断与测试用:当前上限、在跑、在排队、起过的最高并发 */
export function spawnSlotStats(): SpawnSlotStats {
  return { limit: spawnLimit(), active, queued: waiting.length, peak };
}

/** 测试用:把「起过的最高并发」清零 */
export function resetSpawnPeak(): void { peak = active; }
