/**
 * 资讯类公共读数后台常备:新闻联播、外围快讯(华尔街见闻)、事件概率(预测市场)、海外产业线索(RSS 12 个行业)、GPU 租金。
 *
 * 原来是用户打开页面时由请求带动取:快照过了端点有效期,谁先打开谁去打源站,点「刷新」更是每人一次
 * (海外线索一个行业一次十几个源)。现在后台进程按各自节拍取好放进数据根的快照(snapshots/,和页面读的是同一把快照键),
 * 本机 API 进程收到这几份查询时只回快照(取数层的 registerServedFromSnapshot),「刷新」也只是重读 ——
 * 源站请求数只看节拍,不看多少人在看。
 *
 * - 只在独立的后台进程里跑(workerOnly),且只跑一份(内核锁 feeds-prefetch.owner);单进程形态照旧由页面带动。
 * - 一次只取一份,串行:常驻取数进程池只有 3 个槽,盘中盯盘常备一直在用,这里最多占一个。
 * - 单份失败只记一行、5 分钟后再试这一份,不挡后面的;RSS 一个行业一份,某个行业失败不影响别的行业,
 *   行业内单个源失败由取数层自己兜(rss_news 返回 failures,其余源照常)。
 * - 重启:按快照里的取到时刻接着算节拍,不一起来就把所有源重打一遍。
 * - 快照比 max_age 还旧(后台停了、一直取不到),API 进程退回平常的取数,页面不会一直看旧的。
 *
 * 页面的查询参数要和这里一字不差(快照键按参数算):OutsidePanel(cctv_news / wscn_lives / macro_probability)、
 * ThemeNews 第一页(wscn_lives A 股频道)、OverseasNewsPanel(rss_news,per_source 6)、GpuRentPanel(gpu_rent_thermometer)。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { registerBackgroundService } from "../background_services.ts";
import { ownershipHeld, tryAcquireOwnership } from "../process_ownership.ts";
import { fetchEndpoint, type FetchResult, type ServiceContext } from "../service.ts";
import { readSnapshot, registerServedFromSnapshot, snapshotKey } from "../snapshot.ts";
import { clockOf } from "./shortline/intraday.ts";
import { phaseOf } from "./shortline/watch.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;

export interface FeedSpec {
  /** 日志里认得出的名字 */
  id: string;
  endpoint: string;
  args: Record<string, unknown>;
  /** 此刻距上次取多久该再取;null = 这段时间不取(盘中让出取数进程) */
  every: (now: Date) => number | null;
  /** 快照旧过这个就不再只读(后台停了),退回平常取数。要比最长的空档(含盘中不取那段)还长 */
  maxAgeMs: number;
}

/** A 股盘中(集合竞价到收盘):盯盘常备正用着取数进程和东财、腾讯的限速 */
export function inSession(now: Date): boolean {
  const p = phaseOf(now);
  return p === "auction" || p === "morning" || p === "afternoon" || p === "closing_auction";
}
/** 08:30 到收盘(工作日):A 股的人在看盘,快讯要勤一点 */
export function marketHours(now: Date): boolean {
  const p = phaseOf(now);
  return p !== "weekend" && p !== "closed" && clockOf(now).hm >= "08:30";
}

/**
 * 华尔街见闻 7×24:盘前到收盘 2 分钟一轮(盘中消息要跟得上);其余时间 5 分钟(夜里有美股盘,外围消息照样在出)。
 * 一次一个轻请求,不占源站限速。
 */
export const wscnEvery = (now: Date) => (marketHours(now) ? 2 * MIN : 5 * MIN);
/**
 * 新闻联播:19:00 播完,文字稿 20 点前后上网;不带日期的查询 20 点起换成当天。19:30–22:30 每 10 分钟,其余 3 小时一轮兜底。
 */
export function cctvEvery(now: Date): number {
  const hm = clockOf(now).hm;
  return hm >= "19:30" && hm < "22:30" ? 10 * MIN : 3 * HOUR;
}
/** 预测市场定价:连续在动,但页面看的是档位,和端点有效期(30 分钟)一致 */
export const probabilityEvery = (_now: Date) => 30 * MIN;
/**
 * 海外产业线索:海外媒体 RSS,一天几更。30 分钟一轮(端点有效期);A 股盘中不取 —— 12 个行业串行要占一个取数槽一两分钟,
 * 盘中让给盯盘,午休补一轮(11:30–13:00 不算盘中)。
 */
export const rssEvery = (now: Date) => (inSession(now) ? null : 30 * MIN);
/** GPU 租金:曲线是逐日中位,远期合约逐档拉约 1 分钟。3 小时一轮,盘中不取 */
export const gpuEvery = (now: Date) => (inSession(now) ? null : 3 * HOUR);

const MODULE_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** RSS 的行业名单只有取数层的配置知道(和页面一样从配置读,不另抄一份) */
export function rssIndustries(repoRoot: string): string[] {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, "datasources", "rss_sources.json"), "utf8")) as { industries?: { key?: unknown }[] };
    return (cfg.industries ?? []).map((i) => i.key).filter((k): k is string => typeof k === "string" && /^[\w-]{1,40}$/.test(k));
  } catch { return []; }
}

export function feedSpecs(repoRoot: string): FeedSpec[] {
  return [
    { id: "外围快讯", endpoint: "wscn_lives", args: { channel: "global-channel", limit: 40 }, every: wscnEvery, maxAgeMs: 30 * MIN },
    { id: "A股快讯", endpoint: "wscn_lives", args: { channel: "a-stock-channel", limit: 30 }, every: wscnEvery, maxAgeMs: 30 * MIN },
    { id: "新闻联播", endpoint: "cctv_news", args: { with_content: true }, every: cctvEvery, maxAgeMs: 4 * HOUR },
    { id: "事件概率", endpoint: "macro_probability", args: {}, every: probabilityEvery, maxAgeMs: 2 * HOUR },
    // 盘中不取的两类:早上 09:15 前那轮要撑到午休、午休那轮撑到收盘后,最长约 4 小时
    ...rssIndustries(repoRoot).map((key): FeedSpec => ({ id: `海外线索·${key}`, endpoint: "rss_news", args: { industry: key, per_source: 6 }, every: rssEvery, maxAgeMs: 6 * HOUR })),
    { id: "GPU 租金", endpoint: "gpu_rent_thermometer", args: {}, every: gpuEvery, maxAgeMs: 12 * HOUR },
  ];
}

/**
 * 这台机器连不上的源:`VRA_FEEDS_OFF` 里列的端点(逗号分隔)后台不去取,页面照旧只读快照、没有就写没取到。
 * 例:网络连不上境外的预测市场,每半小时失败一次只会让健康检查一直报警。
 */
export function feedsOff(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set((env.VRA_FEEDS_OFF ?? "").split(",").map((s) => s.trim()).filter((s) => /^[\w-]{1,60}$/.test(s)));
}

export const keyOf = (s: Pick<FeedSpec, "endpoint" | "args">) => snapshotKey(s.endpoint, "", s.args);
/** 失败后多久再试这一份(不超过它自己的节拍) */
export const RETRY_MS = 5 * MIN;
/** 调度器多久看一眼有没有到点的(只是比时间,不取数) */
export const TICK_MS = 30_000;

export interface FeedState { lastAt: number; failedAt: number | null }

/** 这一份此刻该不该取 */
export function due(spec: FeedSpec, st: FeedState | undefined, now: Date): boolean {
  const every = spec.every(now);
  if (every === null) return false;
  if (!st) return true;
  const t = now.getTime();
  if (st.failedAt !== null && t - st.failedAt < Math.min(every, RETRY_MS)) return false;
  return t - st.lastAt >= every;
}

type Fetch = (ctx: ServiceContext, spec: FeedSpec, signal: AbortSignal) => Promise<FetchResult>;
const defaultFetch: Fetch = (ctx, spec, signal) =>
  fetchEndpoint(ctx, { endpoint: spec.endpoint, args: spec.args, consistency: { mode: "fresh" }, signal });

/** 这次真取到并写了快照(失败、空信封不写快照,当没取到) */
const landed = (r: FetchResult) => !r.cached && (r.envelope as { status?: unknown }).status !== "failed"
  && Array.isArray((r.envelope as { evidence?: unknown }).evidence) && ((r.envelope as { evidence: unknown[] }).evidence.length > 0);

/** 起来时按快照里的取到时刻接上节拍 */
export function initialState(root: string, specs: FeedSpec[]): Map<string, FeedState> {
  const out = new Map<string, FeedState>();
  for (const s of specs) {
    const snap = readSnapshot(root, keyOf(s));
    const at = snap ? Date.parse(snap.fetched_at) : NaN;
    if (Number.isFinite(at)) out.set(s.id, { lastAt: at, failedAt: null });
  }
  return out;
}

/**
 * 跑一轮:到点的逐份串行取,单份失败记下、接着取下一份。返回这轮取了哪些、哪些失败(测试和日志用)。
 */
export async function runDue(ctx: ServiceContext, specs: FeedSpec[], state: Map<string, FeedState>, signal: AbortSignal,
  deps: { fetch?: Fetch; clock?: () => Date; log?: (id: string, reason: string) => void } = {}): Promise<{ ok: string[]; failed: string[] }> {
  const clock = deps.clock ?? (() => new Date());
  const fetch = deps.fetch ?? defaultFetch;
  const ok: string[] = [], failed: string[] = [];
  for (const spec of specs) {
    if (signal.aborted) break;
    if (!due(spec, state.get(spec.id), clock())) continue;
    let reason = "";
    try {
      const r = await fetch(ctx, spec, signal);
      if (landed(r)) { state.set(spec.id, { lastAt: clock().getTime(), failedAt: null }); ok.push(spec.id); continue; }
      reason = String((r.envelope as { reason?: unknown }).reason ?? "没取到内容").slice(0, 100);
    } catch (e) {
      if (signal.aborted) break;
      reason = (e instanceof Error ? e.message : String(e)).slice(0, 100);
    }
    const prev = state.get(spec.id);
    state.set(spec.id, { lastAt: prev?.lastAt ?? 0, failedAt: clock().getTime() });
    failed.push(spec.id);
    deps.log?.(spec.id, reason);
  }
  return { ok, failed };
}

// ---------------------------------------------------------------- 谁在取

export const feedsOwnerFile = (root: string) => path.join(root, "feeds-prefetch.owner");
const local = new Set<string>();
const elsewhereCache = new Map<string, { at: number; value: boolean }>();
/** 常备在**另一个**进程里跑(本进程是 API):这几份查询只读快照。探测结果缓存 2 秒 */
export function feedsElsewhere(root: string, now = Date.now()): boolean {
  const key = path.resolve(root);
  if (local.has(key)) return false;
  const hit = elsewhereCache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < 2_000) return hit.value;
  let value = false;
  try { value = ownershipHeld(feedsOwnerFile(root)); } catch { value = false; }
  elsewhereCache.set(key, { at: now, value });
  return value;
}
/** 测试用 */
export function resetFeedsState(): void { local.clear(); elsewhereCache.clear(); }

let servedKeys: Map<string, number> | null = null;
function servedMap(): Map<string, number> {
  servedKeys ??= new Map(feedSpecs(MODULE_REPO).map((s) => [keyOf(s), s.maxAgeMs]));
  return servedKeys;
}
registerServedFromSnapshot((snapRoot, key) => {
  const maxAge = servedMap().get(key);
  if (maxAge === undefined || !feedsElsewhere(snapRoot)) return null;
  return { max_age_ms: maxAge };
});

registerBackgroundService("finance-feeds-prefetch", (ctx) => {
  const root = ctx.dataRoot;
  const specs = feedSpecs(ctx.repoRoot).filter((s) => !feedsOff().has(s.endpoint));
  let closed = false, release: (() => void) | null = null, timer: ReturnType<typeof setTimeout> | undefined;
  let state: Map<string, FeedState> | null = null;
  const told = new Set<string>();
  const controller = new AbortController();
  // 同一份连着失败只说一次,取到过再失败才再说
  const log = (id: string, reason: string) => { if (!told.has(id)) { told.add(id); console.error(`[feeds] ${id} 这一轮没取到:${reason}`); } };
  const loop = async () => {
    if (closed) return;
    try {
      state ??= initialState(root, specs);
      const r = await runDue(ctx, specs, state, controller.signal, { log });
      for (const id of r.ok) told.delete(id);
    } catch { /* runDue 自己兜住单份失败;到这里只会是取消 */ }
    if (!closed) { timer = setTimeout(loop, TICK_MS); timer.unref(); }
  };
  const attempt = () => {
    if (closed) return;
    try { release = tryAcquireOwnership(feedsOwnerFile(root)); } catch { release = null; }
    if (release) { local.add(path.resolve(root)); timer = setTimeout(loop, 10_000); timer.unref(); return; }
    // 上一个后台进程正在退出、还拿着锁:5 秒后再试
    timer = setTimeout(attempt, 5_000); timer.unref();
  };
  attempt();
  return () => { closed = true; controller.abort(); clearTimeout(timer); local.delete(path.resolve(root)); release?.(); };
}, { workerOnly: true });
