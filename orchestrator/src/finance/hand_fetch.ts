/**
 * 页面请求取数的办法:只读手上有的,不等上游。
 *
 * - 够新(或那天的定稿、后台常备的)直接给;旧了先给旧的,后台补一份,这次的结果标 `stale`,页面过几秒再取就是新的;
 *   一份都没有 = 抛 `still_fetching`(正在取),调用方照常把这一项写成「正在取」,后台取到以后页面再取就有;
 * - 后台取了没取到:有旧的继续给旧的、带上原因(`late`),没有就把原因抛出来;一分钟内不反复去打源站。
 * - 只管「页面在等」的读(snapshot.ts 的读范围)。后台任务、定时任务、给 AI 备的资料、用户点了「重新取」都不走这条,
 *   照旧等到真取完。
 *
 * 和取数层自己的「先回旧、后台补」(service.ts)的差别:那条只管端点登记了有效期、调用方没另外要时效的;
 * 这里管调用方自己要「多新」的,和一份都没有的。
 */
import { endpointDef, fetchEndpoint, ServiceError, snapshotFileOf, type FetchResult, type ServiceContext } from "../service.ts";
import { noteStaleServed, preSettleSnapshot, readSnapshot, servedFromSnapshot, settledSnapshot, snapshotUsable, staleAllowed, type Consistency } from "../snapshot.ts";
import { failedNote } from "./schedule.ts";
import { fetchBehind } from "./shortline/behind.ts";

export const STILL_FETCHING = "正在取,取到就补上";

export interface HandRequest { endpoint: string; symbol?: string; args?: Record<string, unknown>; consistency?: Consistency; signal?: AbortSignal }
export interface HandOptions {
  /** 不走「先给手上的」时怎么取(默认 fetchEndpoint) */
  direct?: () => Promise<FetchResult>;
  /** 后台怎么取(默认现取一份);要在里面记账的调用方自己给 */
  run?: () => Promise<FetchResult>;
  /** 这份能不能用(例:卖出那天收盘前取的日 K、盘中的涨停池都不能当定稿)。不能用的当作手上没有,不拿它顶 */
  accept?: (r: FetchResult) => boolean;
  /** 后台进程自己会取这一份:这边只读手上的,没有就说正在取,不另起一份(两边各取一遍,东财那条全机的队就长一倍) */
  elsewhere?: boolean;
}
/** `late` = 手上这份旧了、刚才后台去取又没取到的原因 */
export type HandResult = FetchResult & { late?: string };

/**
 * 取到了、但取数层不留快照的(缺几项的那种):留一小会儿给紧接着那次请求用。只是公开读数,按查询存,不分谁。
 */
const KEEP_MS = 2 * 60_000, KEEP_MAX = 40;
const kept = new Map<string, { at: number; result: FetchResult }>();
function keep(key: string, result: FetchResult): void {
  kept.delete(key);
  kept.set(key, { at: Date.now(), result });
  while (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value!);
}
function keptOf(key: string): FetchResult | null {
  const hit = kept.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at <= KEEP_MS) return hit.result;
  kept.delete(key);
  return null;
}

/** 这次取数该不该只读手上的:页面在等、没点「重新取」、不是只读缓存 */
export const fromHand = (ctx: ServiceContext, consistency?: Consistency): boolean =>
  staleAllowed() && !ctx.fetchTimeoutFloorMs && (consistency?.mode ?? "prefer_cache") === "prefer_cache";

export const isFetching = (e: unknown): boolean => e instanceof ServiceError && e.code === "still_fetching";

/** 后台去做这一份:正在做就记下「页面过几秒再来」并返回 null,刚做过没成返回原因 */
export function behind(key: string, run: () => Promise<unknown>): string | null {
  const b = fetchBehind(key, run);
  if (!b.pending) return b.reason;
  noteStaleServed();
  return null;
}

export async function handFetch(ctx: ServiceContext, req: HandRequest, opts: HandOptions = {}): Promise<HandResult> {
  const consistency = req.consistency ?? { mode: "prefer_cache" as const };
  const ep = endpointDef(ctx, req.endpoint);
  // 要用户自己凭据的端点取到的是这个人的东西,不走共用的后台补
  if (!fromHand(ctx, consistency) || ep.auth_env) return opts.direct ? opts.direct() : fetchEndpoint(ctx, req);
  const accept = opts.accept ?? (() => true);
  const { root, key } = snapshotFileOf(ctx, req);
  const id = `hand|${root}|${key}`;
  const dated = req.args?.date ?? req.args?.day ?? req.args?.trade_date;
  const epMaxAge = typeof ep.cache_max_age_sec === "number" ? ep.cache_max_age_sec * 1000 : null;

  const inHand = (): { result: FetchResult; fresh: boolean } | null => {
    const snap = readSnapshot<FetchResult>(root, key);
    if (!snap || preSettleSnapshot(snap, dated, ep.cache_settles_at)) return null;
    const result: FetchResult = { ...snap.payload, cached: true, fetched_at: snap.fetched_at };
    if (!accept(result)) return null;
    return { result, fresh: settledSnapshot(snap, dated, ep.cache_settles_at) || servedFromSnapshot(snap, root, key) || snapshotUsable(snap, consistency, epMaxAge) };
  };

  const hit = inHand();
  if (hit?.fresh) return hit.result;
  const recent = keptOf(id);
  if (recent && accept(recent)) return { ...recent, cached: true };
  if (opts.elsewhere) {
    noteStaleServed();
    if (hit) return { ...hit.result, stale: true };
    throw new ServiceError("still_fetching", STILL_FETCHING);
  }
  const { signal: _signal, ...query } = req;
  const reason = behind(id, async () => {
    const r = await (opts.run ? opts.run() : fetchEndpoint(ctx, { ...query, consistency: { mode: "fresh" } }));
    const env = r.envelope as { status?: unknown; evidence?: unknown };
    if (env.status === "failed") throw new Error(failedNote(env) || "没取到");
    if (!Array.isArray(env.evidence) || !env.evidence.length) throw new Error("源站回的是空的");
    if (!accept(r)) throw new Error("取回来的还不是定稿的数");
    if (!inHand()?.fresh) keep(id, r);
  });
  if (hit) return { ...hit.result, stale: true, ...(reason !== null ? { late: reason } : {}) };
  throw reason === null ? new ServiceError("still_fetching", STILL_FETCHING) : new ServiceError("fetch_failed", reason);
}

/** 测试用 */
export function resetHand(): void { kept.clear(); }

/** 说明用:手上那份是什么时候取到的(北京时间,月-日 时:分) */
export function takenAt(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t + 8 * 3_600_000).toISOString().slice(5, 16).replace("T", " ") : "早些时候";
}
/** 旧的先顶着时给人看的一句;够新的是空串 */
export const agedNote = (r: HandResult): string =>
  !r.stale ? "" : r.late !== undefined ? `没更新上(${r.late}),先看 ${takenAt(r.fetched_at)} 取到的` : `正在更新,先看 ${takenAt(r.fetched_at)} 取到的`;
