/** 章节导航的纯函数：滚动联动（当前章节 + 章内阅读进度）、J/K 跳转、数字直达。 */

export interface ChapterBox<T extends string = string> { id: T; top: number; height: number }

/**
 * 当前章节 = 顶边已经过了吸顶线（threshold）的最后一章；都没过就是第一章；滚到底时是最后一章。
 * progress = 当前章节已经读过的比例（0~1），overall = 整页读过的比例。
 */
export function activeChapter<T extends string>(boxes: ChapterBox<T>[], threshold: number, atBottom = false): { id: T | null; index: number; progress: number } {
  if (!boxes.length) return { id: null, index: -1, progress: 0 };
  let index = 0;
  boxes.forEach((box, i) => { if (box.top <= threshold) index = i; });
  if (atBottom) index = boxes.length - 1;
  const box = boxes[index]!;
  const progress = atBottom ? 1 : box.height > 0 ? Math.min(1, Math.max(0, (threshold - box.top) / box.height)) : 0;
  return { id: box.id, index, progress };
}

/** J / K：下一章 / 上一章，到头不循环 */
export function stepChapter<T extends string>(order: readonly T[], current: T | null, dir: 1 | -1): T | null {
  if (!order.length) return null;
  const at = current == null ? -1 : order.indexOf(current);
  if (at < 0) return dir > 0 ? order[0]! : null;
  const next = at + dir;
  return next < 0 || next >= order.length ? null : order[next]!;
}

/** 数字键 1–N 直达第 N 章 */
export function digitChapter<T extends string>(order: readonly T[], key: string): T | null {
  if (!/^[1-9]$/.test(key)) return null;
  return order[Number(key) - 1] ?? null;
}

export function scrollProgress(scrollTop: number, scrollHeight: number, clientHeight: number): number {
  const span = scrollHeight - clientHeight;
  return span <= 0 ? 0 : Math.min(1, Math.max(0, scrollTop / span));
}
