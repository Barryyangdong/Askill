/**
 * 模型端点瞬时错误(429 / 5xx)的退避重试。
 *
 * Chat Completions 是无状态的:同一份 messages 重发是幂等的。以前研究阶段的工具循环
 * 碰到一次 429 就整个阶段失败,编排器再从零补跑这一阶段,前面几十轮的往返全白花。
 *
 * 规则:
 * - 只重试 `DirectTransportError` 且 HTTP 状态是 429 或 5xx 的;其余(4xx、取消、超时、网络错误)原样抛出 ——
 *   超时本身可能等了几分钟,再等三轮不划算;
 * - 最多 maxRetries 次(默认 3);等待 = Retry-After(有就用)否则 base·2^i 加抖动,上限 maxDelayMs;
 * - Retry-After 要求等得比 maxRetryAfterMs 还久 → 不等了,直接按原错误处理;
 * - 等待期间可被取消。
 */
import { DirectTransportError, parseRetryAfter } from "./direct_transport.ts";

export { parseRetryAfter };

export interface RetryOptions {
  signal?: AbortSignal;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxRetryAfterMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  onRetry?: (info: { attempt: number; delayMs: number; status: number | null; retryAfterMs: number | null }) => void;
}

export function isRetryableStatus(status: number | null | undefined): boolean {
  return status === 429 || (typeof status === "number" && status >= 500 && status <= 599);
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason ?? new Error("aborted")); return; }
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new Error("aborted")); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function withTransportRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const maxRetries = opts.maxRetries ?? 3;
  const base = opts.baseDelayMs ?? 1_000;
  const maxDelay = opts.maxDelayMs ?? 30_000;
  const maxRetryAfter = opts.maxRetryAfterMs ?? 120_000;
  const sleep = opts.sleep ?? abortableSleep;
  const random = opts.random ?? Math.random;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof DirectTransportError) || e.code !== "http_error" || !isRetryableStatus(e.status) || attempt >= maxRetries) throw e;
      if (opts.signal?.aborted) throw e;
      const retryAfter = e.retryAfterMs;
      if (retryAfter !== null && retryAfter > maxRetryAfter) throw e;
      const backoff = Math.min(maxDelay, base * 2 ** attempt) * (0.5 + random() / 2);
      const delayMs = Math.round(retryAfter !== null ? retryAfter : backoff);
      opts.onRetry?.({ attempt: attempt + 1, delayMs, status: e.status, retryAfterMs: retryAfter });
      try { await sleep(delayMs, opts.signal); }
      catch { throw new DirectTransportError("cancelled", "请求已被取消", null, false); }
    }
  }
}
