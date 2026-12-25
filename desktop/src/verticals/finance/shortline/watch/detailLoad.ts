/**
 * 题材详情（成分股、分时、日 K）怎么问后端：
 * - 屏上几个面板、几格题材同一拍要的合成一次请求（detailLoader，视图 shortline_watch_themes 的 details 动作），不是一格一次；
 * - 各面板对齐到同一拍（nextBeat）：不管各自什么时候挂上的，下一次都落在同一刻，才合得到一起；几个标签页的拍子错开，不一起涌到后端；
 * - 没取到、被拒以后怎么办走全站那一套（lib/query/pollRules.ts）；
 * - 后端回「正在取」（updating）时隔一两秒再问，问几次还没好就回到平常的节奏。
 */
import type { ThemeDetail } from "../watchTypes";

/** 正常多久重取一次 */
export const DETAIL_EVERY_MS = 30_000;
/** 变更推送来的时候，手上的不到这么久就不取（推送几秒一条，成分股报价半分钟才换一轮） */
export const PUSH_MIN_AGE_MS = 20_000;
export const PENDING_RETRY_MS = [1_500, 3_000, 6_000, 12_000] as const;
/** 一次最多几个题材（后端 DETAILS_MAX） */
export const BATCH_MAX = 12;
/** 攒这么一小会儿，把同一拍的凑齐 */
const GATHER_MS = 15;

const offset = Math.floor(Math.random() * DETAIL_EVERY_MS);
/** 离下一拍还有多久：每 every 毫秒一拍，手上的至少过了半拍才算到点 */
export function nextBeat(updatedAt: number, every: number, now = Date.now(), shift = offset): number {
  const beat = Math.ceil((updatedAt + every / 2 - shift) / every) * every + shift;
  return Math.max(1_000, beat - now);
}

export interface PollState { data?: unknown; status: string; dataUpdatedAt: number }
/** 正常隔多久再问（没取到时从 every 起退避，不去凑拍子）。pendings：连着回「正在取」的次数 */
export function detailDelay(s: PollState, pendings: number, every: number, now = Date.now()): number {
  if (s.status === "error") return every;
  if ((s.data as { updating?: boolean } | undefined)?.updating && pendings > 0 && pendings <= PENDING_RETRY_MS.length) return PENDING_RETRY_MS[pendings - 1]!;
  return nextBeat(s.dataUpdatedAt, every, now);
}

export interface DetailsReply { details: ThemeDetail[]; errors: Record<string, string> }
type Send = (body: { action: "details"; codes: string[]; charts?: string[] }, signal: AbortSignal) => Promise<DetailsReply>;
interface Ask { code: string; charts: boolean; signal?: AbortSignal; resolve: (d: ThemeDetail) => void; reject: (e: unknown) => void }

/** 只要成分股那份：同一次请求里别的面板要的走势不带进来 */
const membersOnly = (d: ThemeDetail): ThemeDetail => ({ ...d, updating: false, minute: null, minute_reason: null, kline: null, kline_reason: null });

/** 把几乎同时要的合成一次请求。都不要了（切走、关掉）才真的取消 */
export function detailLoader(send: Send, gatherMs = GATHER_MS) {
  let queue: Ask[] = [];
  const flush = () => {
    const asks = queue.filter((a) => !a.signal?.aborted);
    queue = [];
    const codes = [...new Set(asks.map((a) => a.code))];
    for (let i = 0; i < codes.length; i += BATCH_MAX) {
      const part = new Set(codes.slice(i, i + BATCH_MAX));
      void run(asks.filter((a) => part.has(a.code)), [...part]);
    }
  };
  const run = async (asks: Ask[], codes: string[]) => {
    const controller = new AbortController();
    const check = () => { if (asks.every((a) => a.signal?.aborted)) controller.abort(); };
    for (const a of asks) a.signal?.addEventListener("abort", check, { once: true });
    const charts = codes.filter((c) => asks.some((a) => a.code === c && a.charts));
    try {
      const got = await send({ action: "details", codes, ...(charts.length ? { charts } : {}) }, controller.signal);
      const by = new Map(got.details.map((d) => [d.code, d]));
      for (const a of asks) {
        const d = by.get(a.code);
        if (d) a.resolve(a.charts ? d : membersOnly(d));
        else a.reject(new Error(got.errors[a.code] ?? "没取到"));
      }
    } catch (e) { for (const a of asks) a.reject(e); }
    finally { for (const a of asks) a.signal?.removeEventListener("abort", check); }
  };
  return (code: string, charts: boolean, signal?: AbortSignal): Promise<ThemeDetail> => new Promise((resolve, reject) => {
    if (!queue.length) setTimeout(flush, gatherMs);
    queue.push({ code, charts, signal, resolve, reject });
    // 攒的时候就不要了：马上了结，不挂着
    signal?.addEventListener("abort", () => reject(new DOMException("已取消", "AbortError")), { once: true });
  });
}
