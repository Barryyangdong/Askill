/**
 * 一屏读数用了候补来源时的说明:取数层在信封的 extra.fallback_notes 里写一句一句的说明(哪份数据、主来源怎么了、改用了谁),
 * 跑一个视图(或一页界面查询)期间取到的信封(现取的和读缓存的都算)里的说明收在一起,挂在结果的 fallback_notes 上交给页面。
 * 页面在「更新时间」那一处写明;没用候补就什么都不挂、什么都不写。
 */
import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage<Set<string>>();

/** 编排器自己按先后候补取到时(不经取数层信封)直接记一句;不在视图里跑的什么都不做 */
export function noteFallbackText(text: string): void {
  const box = scope.getStore();
  if (box && text.trim()) box.add(text.trim().slice(0, 300));
}

/** 取到一份信封时调:有候补说明就记进当前视图的那一份;不在视图里跑的取数什么都不做 */
export function noteFallbacks(envelope: unknown): void {
  const notes = (envelope as { extra?: { fallback_notes?: unknown } } | null)?.extra?.fallback_notes;
  if (!Array.isArray(notes)) return;
  for (const n of notes) if (typeof n === "string") noteFallbackText(n);
}

const MAX_NOTES = 12;

/** 跑 fn,返回结果和期间取到的候补说明(最多 12 条)。套在另一份里跑时,说明也记进外层那一份 */
export async function collectFallbackNotes<T>(fn: () => Promise<T>): Promise<{ value: T; notes: string[] }> {
  const outer = scope.getStore();
  const box = new Set<string>();
  const value = await scope.run(box, fn);
  if (outer) for (const n of box) outer.add(n);
  return { value, notes: [...box].slice(0, MAX_NOTES) };
}

/** 跑 fn,期间取到的候补说明挂到结果上(结果是普通对象时;数组、空值原样返回)。最多 12 条 */
export async function withFallbackNotes<T>(fn: () => Promise<T>): Promise<T> {
  const { value: result, notes } = await collectFallbackNotes(fn);
  if (!notes.length || !result || typeof result !== "object" || Array.isArray(result)) return result;
  const own = (result as { fallback_notes?: unknown }).fallback_notes;
  const merged = [...new Set([...(Array.isArray(own) ? own.filter((x): x is string => typeof x === "string") : []), ...notes])].slice(0, MAX_NOTES);
  return { ...(result as object), fallback_notes: merged } as T;
}
