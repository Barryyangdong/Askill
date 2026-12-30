/**
 * 批量视图(题材日线、成分股公告、我的股票公告 / 新闻)共用的「后台去取」:页面的请求只读现成的,缺的交给这里。
 *
 * - 同一把键同时只取一次(stale_refresh.ts);全进程最多 PARALLEL 份同时在取,排在页面自己的取数后面,
 *   一次几十上百只也不会把取数进程占满。
 * - 取失败的记 FAILED_MS:这段时间里再问就直接说「没取到」和原因,不反复去打源站,页面也不会一直等。
 * - 在页面读范围之外跑:这里要的是真去取一次,不能又拿一份旧的回来。
 */
import { withFetchPriority } from "../../fetch_priority.ts";
import { outsideReadScope } from "../../snapshot.ts";
import { refreshInBackground, refreshing } from "./stale_refresh.ts";

export const PARALLEL = 4;
export const FAILED_MS = 60_000;
const FAILED_MAX = 2000;

let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try { return await work(); }
  finally { const next = waiting.shift(); if (next) next(); else running--; }
}

const failures = new Map<string, { at: number; reason: string }>();

export type Behind = { pending: true } | { pending: false; reason: string };

/** 后台取这一份。pending = 正在取,过几秒再来;否则是刚取过、没取到 */
export function fetchBehind(key: string, run: () => Promise<unknown>, now = Date.now()): Behind {
  if (refreshing(key)) return { pending: true };
  const failed = failures.get(key);
  if (failed && now - failed.at < FAILED_MS) return { pending: false, reason: failed.reason };
  const started = refreshInBackground(key, () => outsideReadScope(() => withFetchPriority("background", () => slot(run))).then(
    () => { failures.delete(key); },
    (e: unknown) => {
      failures.delete(key);
      failures.set(key, { at: Date.now(), reason: e instanceof Error && e.message ? e.message : "没取到" });
      if (failures.size > FAILED_MAX) failures.delete(failures.keys().next().value!);
    }), now);
  return started ? { pending: true } : { pending: false, reason: "刚取过一次,没取到" };
}

/** 用户点了「重试」:忘掉刚才那次失败,下一次就再取(还在取的、十秒内刚取过的照旧不重复去取) */
export const forgetFailure = (key: string): void => { failures.delete(key); };

/** 这一份此刻正在取 */
export const fetchingBehind = (key: string): boolean => refreshing(key) !== undefined;

/** 测试用 */
export function resetBehind(): void { failures.clear(); }
