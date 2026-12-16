import { sortItems, type GridItem } from "../watch/grid.ts";

export function moveTo<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from >= 0 && from < next.length) next.splice(Math.max(0, to), 0, next.splice(from, 1)[0]!);
  return next;
}

/**
 * 按阅读顺序指定名次，保留每块的尺寸和编号。只有向上紧凑还能保证顺序的列才可选，
 * 优先补同行空位，其次保留原列。紧贴上一块的下沿总是可行，因此重新读档收紧时不会乱序。
 */
export function arrange<T extends GridItem>(order: readonly T[], cols: number): T[] {
  const heights = Array<number>(cols).fill(0);
  let last: GridItem | undefined;
  return order.map(item => {
    let best = Infinity;
    let x = 0;
    for (let start = 0; start <= cols - item.w; start++) {
      const y = Math.max(...heights.slice(start, start + item.w));
      if (last && (y < last.y || (y === last.y && start <= last.x))) continue;
      const score = y * cols + Math.abs(start - item.x);
      if (score < best) { best = score; x = start; }
    }
    const y = Math.max(...heights.slice(x, x + item.w));
    heights.fill(y + item.h, x, x + item.w);
    last = { ...item, x, y };
    return { ...item, x, y };
  });
}

export function placeAt<T extends GridItem>(items: readonly T[], id: string, to: number, cols: number): T[] {
  const order = sortItems(items);
  const from = order.findIndex(it => it.i === id);
  if (from < 0 || from === to) return [...items];
  const moved = moveTo(order, from, to);
  // 置顶从左上角开始。其他格子的横向位置尽量不变。
  if (to === 0) moved[0] = { ...moved[0]!, x: 0 };
  return arrange(moved, cols);
}
