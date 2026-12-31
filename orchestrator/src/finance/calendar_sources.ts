/**
 * 事件日历读公告类来源(预约披露、限售解禁、分红送转、美股财报日、补名字的报价)的办法:页面请求里只读已经取到的快照,
 * 不等上游。够新直接用;旧了先用、后台补;一份都没有 = 正在取,后台补到以后页面再要一次就有。
 * 后台同时最多补两份,不把取数进程占满。刚失败过的 FAIL_KEEP_MS 内不再追着问,把原因如实给出去。
 */
import { fetchEndpoint, type ServiceContext } from "../service.ts";
import { failedNote } from "./schedule.ts";
import { backgroundLane, refreshInBackground, refreshing } from "./shortline/stale_refresh.ts";

const FAIL_KEEP_MS = 5 * 60_000;
/** 后台补一份最多等这么久,排队也算在里面:刚装好、刚重启那几分钟取数进程都占着,原来的 60 秒排不到 */
export const FILL_TIMEOUT_MS = 180_000;
const lane = backgroundLane(2);
/** 正在补、排着队的有几份 */
let backlog = 0;
export const fillBacklog = (): number => backlog;
const failures = new Map<string, { at: number; reason: string }>();

export interface SourceRequest { endpoint: string; symbol?: string; args?: Record<string, unknown> }
export interface Held {
  /** 手上的信封(可能是旧的);没有 = 一份都没取到过 */
  envelope?: unknown;
  fetched_at?: string;
  /** 够新 */
  fresh: boolean;
  /** 后台正在补 */
  pending: boolean;
  /** 最近一次没取到的原因(手上没有、也没在补时才看它) */
  reason: string;
}

/**
 * 后台补一份(同一把键同时只补一次)。返回是不是正在补。
 * `run` 没取到时返回原因、取到返回 null。`sinceMs` 之后失败过就不再试(用户点了「重新取数」,之前的失败不算数)。
 */
export function fillLater(key: string, run: () => Promise<string | null>, sinceMs = 0): boolean {
  if (refreshing(key)) return true;
  const failed = failures.get(key);
  if (failed && failed.at >= sinceMs && Date.now() - failed.at < FAIL_KEEP_MS) return false;
  return refreshInBackground(key, () => { backlog++; return lane(async () => {
    let reason: string | null;
    // 后台补的没有人会去取消:报「取消」就是到时限了
    try { reason = await run(); } catch (e) { reason = (e as { code?: unknown } | null)?.code === "cancelled" ? `等了 ${FILL_TIMEOUT_MS / 60_000} 分钟没取完` : e instanceof Error ? e.message : String(e); }
    if (reason === null) { failures.delete(key); return; }
    failures.delete(key);
    failures.set(key, { at: Date.now(), reason });
    if (failures.size > 3000) failures.delete(failures.keys().next().value!);
  }).finally(() => { backlog--; }); });
}
export const lastFailure = (key: string): string => failures.get(key)?.reason ?? "";

/** 读一份来源:手上有什么给什么,不够新(早于 `sinceMs`)就在后台补 */
export async function heldSource(ctx: ServiceContext, req: SourceRequest, sinceMs: number, forcedMs = 0): Promise<Held> {
  let envelope: unknown, fetched_at: string | undefined;
  try {
    const r = await fetchEndpoint(ctx, { ...req, consistency: { mode: "cache_only" } });
    envelope = r.envelope; fetched_at = r.fetched_at;
  } catch { /* 还没取过 */ }
  const at = Date.parse(fetched_at ?? "");
  const need = Math.max(sinceMs, forcedMs);
  if (envelope !== undefined && at >= need) return { envelope, fetched_at: fetched_at!, fresh: true, pending: false, reason: "" };
  const key = `source|${ctx.dataRoot}|${JSON.stringify([req.endpoint, req.symbol ?? "", req.args ?? {}])}`;
  const pending = fillLater(key, async () => {
    const r = await fetchEndpoint(ctx, { ...req, consistency: { mode: "prefer_cache", max_age_ms: Math.max(1, Date.now() - need) }, signal: AbortSignal.timeout(FILL_TIMEOUT_MS) });
    return (r.envelope as { status?: unknown } | null)?.status === "failed" ? failedNote(r.envelope) : null;
  }, forcedMs);
  return { ...(envelope !== undefined ? { envelope, fetched_at: fetched_at! } : {}), fresh: false, pending, reason: lastFailure(key) };
}

/** 测试用 */
export function resetCalendarSources(): void { failures.clear(); }
