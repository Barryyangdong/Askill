/**
 * 空闲时再做（预取用）：浏览器有 requestIdleCallback 就等它（最多 3 秒），没有就 1 秒后做。
 * 返回取消函数（页面换走了就不做了）。
 */
export function whenIdle(fn: () => void, timeout = 3000): () => void {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(fn, { timeout });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = setTimeout(fn, 1000);
  return () => clearTimeout(id);
}
