/**
 * 盯盘公共那一屏（盘中面板、题材面板）的取法：
 * - 先 `GET /view/<名字>` 并带上一次的指纹（If-None-Match）。后台常备着读数时回包带指纹；没变回 304，沿用上一份（同一个对象，界面不重画）。
 * - 回包不带指纹 = 此刻不是常备的现成结果（单进程形态、自己改过盯盘规则、指定了资金流数据源等），马上改用
 *   `POST {action:"poll"}` 带动取数，之后一分钟内直接 POST，再回头试 GET。
 * 这两屏不含个人数据（持仓、自选、成本都不在里面）；带指纹的回包只许浏览器自己留。
 */
import { callBackend, callTagged } from "@/lib/backend";

/** 回包不带指纹后，多久内直接 POST */
export const UNTAGGED_RETRY_MS = 60_000;

interface Slot<T> { etag: string | null; data: T | null; postUntil: number }

export interface TaggedPoll<T> {
  /** 取一次：`key` 区分同一视图的不同取法（各记各的指纹） */
  (key: string, query: Record<string, string>, body: Record<string, unknown>, signal?: AbortSignal): Promise<T>;
  /** 测试用 */
  reset(): void;
}

export function taggedPoll<T>(view: string, now: () => number = Date.now): TaggedPoll<T> {
  const slots = new Map<string, Slot<T>>();
  const path = `/view/${view}`;
  const fn = (async (key, query, body, signal) => {
    const slot = slots.get(key) ?? { etag: null, data: null, postUntil: 0 };
    slots.set(key, slot);
    if (now() >= slot.postUntil) {
      const qs = new URLSearchParams(query).toString();
      const got = await callTagged<T>(qs ? `${path}?${qs}` : path, slot.data ? slot.etag : null, signal);
      if (got.notModified && slot.data) return slot.data;
      if (!got.notModified && got.etag) {
        slot.etag = got.etag;
        slot.data = got.body;
        return got.body;
      }
      // 没带指纹（或手上没有上一份却回了 304）：改用 POST 带动取数
      slot.postUntil = now() + UNTAGGED_RETRY_MS;
    }
    const v = await callBackend<T>(path, { method: "POST", signal, body: JSON.stringify(body) });
    slot.etag = null;
    slot.data = v;
    return v;
  }) as TaggedPoll<T>;
  fn.reset = () => slots.clear();
  return fn;
}
