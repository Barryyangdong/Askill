/**
 * 看板网格的排版（纯函数，不碰浏览器）：格子按「列、行、宽、高」记，单位是格。
 * - 不重叠：移动或拉大一个格子时，被压到的格子往下让（连锁下推）；
 * - 往上收紧：每次改动后所有格子往上靠到顶或靠到上面的格子（和常见的网格看板一个手感），不留整行空白；
 * - 吸附：像素位置四舍五入到最近的格。
 * 组件（BoardGrid.tsx）只管把指针和键盘事件换成这里的调用。
 */
export interface GridItem { i: string; x: number; y: number; w: number; h: number; minW?: number; minH?: number }
export interface GridMetrics { cols: number; colWidth: number; rowHeight: number; gap: number }

const int = (v: number, fallback = 0) => (Number.isFinite(v) ? Math.round(v) : fallback);

/** 两个格子是否重叠（同一个不算） */
export function collides(a: GridItem, b: GridItem): boolean {
  return a.i !== b.i && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** 收进网格：宽高不小于最小尺寸、不超过列数；位置不出左右边界、不在第 0 行以上 */
export function clampItem<T extends GridItem>(item: T, cols: number): T {
  const minW = Math.min(cols, Math.max(1, int(item.minW ?? 1, 1)));
  const minH = Math.max(1, int(item.minH ?? 1, 1));
  const w = Math.min(cols, Math.max(minW, int(item.w, minW)));
  const h = Math.max(minH, int(item.h, minH));
  const x = Math.min(cols - w, Math.max(0, int(item.x)));
  const y = Math.max(0, int(item.y));
  return { ...item, x, y, w, h };
}

/** 从上到下、从左到右；first 指定的那个在同一行里排最前（刚移动的格子优先占位） */
export function sortItems<T extends GridItem>(items: readonly T[], first?: string): T[] {
  return [...items].sort((a, b) => a.y - b.y || (a.i === first ? -1 : b.i === first ? 1 : 0) || a.x - b.x || a.i.localeCompare(b.i));
}

/** 往上收紧：按顺序把每个格子放到它这几列里已放格子的最下沿 */
export function compact<T extends GridItem>(items: readonly T[], cols: number, first?: string): T[] {
  const placed: T[] = [];
  for (const raw of sortItems(items.map(it => clampItem(it, cols)), first)) {
    let y = 0;
    for (const p of placed) if (p.x < raw.x + raw.w && p.x + p.w > raw.x) y = Math.max(y, p.y + p.h);
    placed.push({ ...raw, y });
  }
  // 保持传入的顺序（渲染时 key 的顺序不变，拖动不会让面板重挂）
  const at = new Map(placed.map(p => [p.i, p]));
  return items.map(it => at.get(it.i)!);
}

/** 让 moved 占住它的位置：压到的格子挪到它下面，连锁下推 */
function pushDown<T extends GridItem>(items: T[], moved: T): T[] {
  let list = items.map(it => (it.i === moved.i ? moved : it));
  const queue: T[] = [moved];
  let guard = list.length * list.length + 8;
  while (queue.length && guard-- > 0) {
    const cur = queue.shift()!;
    for (const other of sortItems(list)) {
      if (other.i === moved.i || !collides(cur, other)) continue;
      const next = { ...other, y: cur.y + cur.h };
      list = list.map(it => (it.i === next.i ? next : it));
      queue.push(next);
    }
  }
  return list;
}

/** 把一个格子移到 (x, y)（单位：格）。越界的收回来，压到的往下让，然后整体往上收紧 */
export function moveItem<T extends GridItem>(items: readonly T[], id: string, x: number, y: number, cols: number): T[] {
  const cur = items.find(it => it.i === id);
  if (!cur) return [...items];
  const moved = clampItem({ ...cur, x, y }, cols);
  return compact(pushDown([...items], moved), cols, id);
}

/** 把一个格子改成 w × h（左上角不动）。不小于最小尺寸、不出右边界 */
export function resizeItem<T extends GridItem>(items: readonly T[], id: string, w: number, h: number, cols: number): T[] {
  const cur = items.find(it => it.i === id);
  if (!cur) return [...items];
  const x = Math.min(Math.max(0, cur.x), cols - 1);
  const sized = clampItem({ ...cur, x, w: Math.min(int(w, cur.w), cols - x), h }, cols);
  // 最小宽度比到右边界的距离还大时，clampItem 会往左挪；那是允许的
  return compact(pushDown([...items], sized), cols, id);
}

/** 加一个格子：从上往下、从左往右找第一个放得下的空位 */
export function addItem<T extends GridItem>(items: readonly T[], item: T, cols: number): T[] {
  const fit = clampItem({ ...item, x: 0, y: 0 }, cols);
  const bottom = layoutRows(items);
  for (let y = 0; y <= bottom; y++) for (let x = 0; x + fit.w <= cols; x++) {
    const at = { ...fit, x, y };
    if (!items.some(it => collides(at, it))) return compact([...items, at], cols);
  }
  return compact([...items, { ...fit, x: 0, y: bottom }], cols);
}

export function removeItem<T extends GridItem>(items: readonly T[], id: string, cols: number): T[] {
  return compact(items.filter(it => it.i !== id), cols);
}

/** 整个版面有几行高 */
export const layoutRows = (items: readonly GridItem[]): number => items.reduce((n, it) => Math.max(n, it.y + it.h), 0);

/** 自检：越界、小于最小尺寸、重叠（默认模版和读回来的模版都过一遍） */
export function layoutIssues(items: readonly GridItem[], cols: number): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    if (seen.has(it.i)) issues.push(`重复的格子 ${it.i}`);
    seen.add(it.i);
    if (it.x < 0 || it.y < 0 || it.w < 1 || it.h < 1 || it.x + it.w > cols) issues.push(`${it.i} 越界`);
    if (it.w < (it.minW ?? 1) || it.h < (it.minH ?? 1)) issues.push(`${it.i} 小于最小尺寸`);
  }
  items.forEach((a, n) => items.slice(n + 1).forEach(b => { if (collides(a, b)) issues.push(`${a.i} 和 ${b.i} 重叠`); }));
  return issues;
}

// ---------------------------------------------------------------- 像素 ⇄ 格

/** 一列的宽度：容器宽度去掉列间距后平分 */
export const colWidthOf = (width: number, cols: number, gap: number): number => Math.max(1, (width - gap * (cols - 1)) / cols);

/** 格子的像素位置和大小 */
export function cellRect(it: GridItem, m: GridMetrics): { left: number; top: number; width: number; height: number } {
  return {
    left: it.x * (m.colWidth + m.gap), top: it.y * (m.rowHeight + m.gap),
    width: it.w * m.colWidth + (it.w - 1) * m.gap, height: it.h * m.rowHeight + (it.h - 1) * m.gap,
  };
}

/** 像素位置吸附到最近的格（左上角） */
export function snapCell(left: number, top: number, m: GridMetrics): { x: number; y: number } {
  return { x: Math.max(0, Math.round(left / (m.colWidth + m.gap))), y: Math.max(0, Math.round(top / (m.rowHeight + m.gap))) };
}

/** 像素大小吸附到最近的格数 */
export function snapSize(width: number, height: number, m: GridMetrics): { w: number; h: number } {
  return { w: Math.max(1, Math.round((width + m.gap) / (m.colWidth + m.gap))), h: Math.max(1, Math.round((height + m.gap) / (m.rowHeight + m.gap))) };
}

export const gridHeight = (items: readonly GridItem[], m: GridMetrics): number => {
  const rows = layoutRows(items);
  return rows ? rows * m.rowHeight + (rows - 1) * m.gap : 0;
};

/** 方向键：移动一格（shift = 改大小一格）。返回新版面；动不了就返回原版面 */
export function nudgeItem<T extends GridItem>(items: readonly T[], id: string, key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", resize: boolean, cols: number): T[] {
  const cur = items.find(it => it.i === id);
  if (!cur) return [...items];
  const dx = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
  const dy = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0;
  if (resize) return resizeItem(items, id, cur.w + dx, cur.h + dy, cols);
  if (dy < 0) {
    // 往上：和正上方挨着的格子换位（收紧以后单纯减 1 行会被弹回来）
    const above = sortItems(items).filter(o => o.i !== id && o.y + o.h <= cur.y && o.x < cur.x + cur.w && o.x + o.w > cur.x).at(-1);
    return above ? moveItem(items, id, cur.x, above.y, cols) : [...items];
  }
  if (dy > 0) {
    // 往下：越过正下方挨着的格子
    const below = sortItems(items).find(o => o.i !== id && o.y >= cur.y + cur.h && o.x < cur.x + cur.w && o.x + o.w > cur.x);
    return below ? moveItem(items, id, cur.x, below.y + below.h, cols) : [...items];
  }
  return moveItem(items, id, cur.x + dx, cur.y, cols);
}
