/**
 * 定时取数出错以后怎么办，全站只有这一套：
 * - 401 / 403：停。能用了、或窗口重新获得焦点时再发一次（accessGate.ts）；
 * - 429：等本机服务说的那么久（回包里的 retryAfterMs），没说就按下一条；
 * - 其余：间隔翻倍，30 秒封顶；取到了就回到原来的间隔。任何时候都不比正常更勤。
 *
 * 两种用法判断相同：TanStack Query 的 refetchInterval 用 `pollEvery` 包一层；手写的循环走 lib/pollLoop.ts。
 * 页面隐藏时不发：查询层本来就停（refetchIntervalInBackground 默认关），手写循环由 pollWhileVisible 管。
 */
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { deniedByServer, waitForAccess } from "../accessGate.ts";

export const BACKOFF_MAX_MS = 30_000;
const HOUR = 3_600_000;

/** 被限流（429）时让等多久；不是 429 或没说就是 null */
export function limitedFor(error: unknown): number | null {
  const e = error as { status?: unknown; retryAfterMs?: unknown } | null;
  return e?.status === 429 && typeof e.retryAfterMs === "number" && e.retryAfterMs > 0 ? Math.min(e.retryAfterMs, HOUR) : null;
}

/** 连着第 `failures` 次没取到以后隔多久再问；`every` 是正常间隔。false = 停，等能用了再发 */
export function backoffMs(error: unknown, failures: number, every: number): number | false {
  if (deniedByServer(error)) return false;
  return Math.max(every, limitedFor(error) ?? Math.min(BACKOFF_MAX_MS, every * 2 ** Math.min(failures, 16)));
}

/** 从回包里取「等多久」：正文的 retryAfterMs，没有就看 Retry-After（秒） */
export function retryAfterOf(res: Pick<Response, "headers">, body: unknown): number | undefined {
  const ms = (body as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  if (typeof ms === "number" && ms > 0) return ms;
  const seconds = Number(res.headers?.get("Retry-After"));
  return seconds > 0 ? seconds * 1000 : undefined;
}

/** 不经 backend.ts 的请求没成时，把状态码和等待时间带在错误上 */
export async function responseError(res: Response, message = `HTTP ${res.status}`): Promise<Error> {
  const body: unknown = await res.json().catch(() => null);
  return Object.assign(new Error(message), { status: res.status, retryAfterMs: retryAfterOf(res, body) });
}

/** 用得到的那几样；TanStack 的查询对象都有 */
export interface PollQuery<T = unknown> {
  queryHash: string;
  state: { data: T | undefined; status: string; error: Error | null; dataUpdatedAt: number; dataUpdateCount: number; errorUpdateCount: number; errorUpdatedAt: number };
  isActive?(): boolean;
  fetch?(): Promise<unknown>;
}

interface Track { data: number; errors: number; waiting: (() => void) | null }
const tracks = new WeakMap<object, Track>();
function trackOf(query: PollQuery): Track {
  const { status, dataUpdateCount: data = 0, errorUpdateCount: errors = 0 } = query.state;
  let t = tracks.get(query);
  if (!t) tracks.set(query, t = { data: -1, errors: 0, waiting: null });
  // 又取到过一次：从那以后重新数
  if (t.data !== data) { t.data = data; t.errors = status === "error" ? errors - 1 : errors; }
  return t;
}
/** 上次取到以后连着几次没取到 */
const failuresOf = (query: PollQuery): number => Math.max(1, (query.state.errorUpdateCount ?? 0) - trackOf(query).errors);

/** 包一层正常间隔（可以按内容定），交给 refetchInterval。间隔是 false（不用再问）的时候出错也不问 */
export function pollEvery(every: number | false): (query: PollQuery) => number | false;
export function pollEvery<T>(every: (query: PollQuery<T>) => number | false): (query: PollQuery<T>) => number | false;
export function pollEvery<T>(every: number | false | ((query: PollQuery<T>) => number | false)): (query: PollQuery<T>) => number | false {
  return query => {
    const normal = typeof every === "function" ? every(query) : every;
    const track = trackOf(query);
    const next = query.state.status !== "error" || normal === false ? normal : backoffMs(query.state.error, failuresOf(query), normal);
    if (next === false && normal !== false) {
      track.waiting ??= waitForAccess(() => {
        track.waiting = null;
        if (query.isActive?.()) void query.fetch?.().catch(() => undefined);
      });
    } else if (track.waiting) { track.waiting(); track.waiting = null; }
    return next;
  };
}

/** 推送催得最勤也就几秒一次：没取到时按这个间隔起翻倍 */
const PUSH_EVERY_MS = 3_000;
/** 变更推送来了，此刻能不能马上取：被拒了、被限流、没取到在退避，都不抢 */
export function mayFetchNow(query: PollQuery | undefined, now = Date.now()): boolean {
  if (query?.state.status !== "error") return true;
  const wait = backoffMs(query.state.error, failuresOf(query), PUSH_EVERY_MS);
  return wait !== false && now - (query.state.errorUpdatedAt ?? 0) >= wait;
}
/** 收到变更推送：屏上正用着的这个查询马上取一次；正在取就并进那一次 */
export function refetchOnPush(client: QueryClient, queryKey: QueryKey): void {
  if (mayFetchNow(client.getQueryCache().find({ queryKey, exact: true }))) {
    void client.refetchQueries({ queryKey, exact: true, type: "active" }, { cancelRefetch: false });
  }
}
