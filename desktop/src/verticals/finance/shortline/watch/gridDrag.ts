/** 一次网格手势。拖动只碰提示层，面板和滚动范围直到松手都保持原样。 */
import { pointerDrag, visibleBounds } from "../customize/pointerDrag.ts";
import { cellRect, layoutRows, moveItem, resizeItem, snapCell, snapSize, sortItems, type GridItem, type GridMetrics } from "./grid.ts";

type Point = { x: number; y: number };
type Gesture = "move" | "resize";
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));

/** 坐标都相对画布。改大小用按下时算起的增量，把手按在内侧也不会一碰就缩一格。 */
export function dragLayout<T extends GridItem>(items: T[], item: T, kind: Gesture, m: GridMetrics, from: Point, to: Point): T[] {
  const rect = cellRect(item, m);
  const dx = to.x - from.x, dy = to.y - from.y;
  if (kind === "resize") {
    const { w, h } = snapSize(rect.width + dx, rect.height + dy, m);
    return resizeItem(items, item.i, w, h, m.cols);
  }
  const cell = snapCell(rect.left + dx, rect.top + dy, m);
  // 挪到另一行时按指针所指卡片的上下半区决定插在前面还是后面。
  // 特别是大卡片的抓取点靠下时，仍能把它拖到末尾。
  const col = to.x / (m.colWidth + m.gap), row = to.y / (m.rowHeight + m.gap);
  const target = items.find(it => col >= it.x && col < it.x + it.w && row >= it.y && row < it.y + it.h);
  if (row >= layoutRows(items)) cell.y = Math.ceil(row);
  else if (target) {
    cell.y = target.y === item.y || row < target.y + target.h / 2 ? target.y : target.y + target.h;
  }
  return moveItem(items, item.i, cell.x, cell.y, m.cols);
}

function scrollArea(grid: HTMLElement) {
  const el = grid.closest<HTMLElement>("[data-grid-scroll]") ?? grid.closest<HTMLElement>("#workspace-main")
    ?? document.scrollingElement ?? document.documentElement;
  const bar = el.querySelector<HTMLElement>("[data-grid-toolbar], .watch-template-bar");
  return { el, bar };
}

/** 只滚编辑区，不让外层页面跟着跳。卡片比视口还高时，先看得到标题。 */
export function revealGridItem(grid: HTMLElement, item: HTMLElement) {
  const { el, bar } = scrollArea(grid);
  const { top, bottom } = visibleBounds(el, bar);
  const box = item.getBoundingClientRect();
  const start = box.top - top - 8, end = box.bottom - bottom + 8;
  if (start < 0) el.scrollTop += start;
  else if (end > 0) el.scrollTop += Math.min(start, end);
}

interface Session<T extends GridItem> {
  grid: HTMLElement; tile: HTMLElement;
  items: T[]; item: T; metrics: GridMetrics; kind: Gesture; title: string;
  onFinish: (next: T[] | null) => void;
}

export function startGridDrag<T extends GridItem>(down: PointerEvent, session: Session<T>) {
  const { grid, tile, items, item, metrics, kind, title, onFinish } = session;
  const layer = grid.querySelector<HTMLElement>(".watch-grid-preview")!;
  const outline = layer.querySelector<HTMLElement>(".watch-grid-placeholder")!;
  const badge = layer.querySelector<HTMLElement>(".watch-grid-float")!;
  const { el, bar } = scrollArea(grid);
  const box = grid.getBoundingClientRect();
  const from = { x: down.clientX - box.left, y: down.clientY - box.top };
  let preview = items;
  return pointerDrag(down, {
    handle: tile, scroller: el, bar,
    start() {
      grid.dataset.dragging = tile.dataset.dragging = "true";
      badge.firstElementChild!.textContent = title;
      layer.hidden = false;
    },
    paint(pointer, { top, bottom, delta, over }, final) {
      const area = grid.getBoundingClientRect();
      const gridTop = area.top - delta;
      const point = { x: pointer.clientX - area.left, y: pointer.clientY - gridTop };
      preview = dragLayout(items, item, kind, metrics, from, point);
      if (final) return;
      const dest = preview.find(it => it.i === item.i)!;
      const rect = cellRect(dest, metrics);
      const first = Math.max(0, top - gridTop), last = Math.min(area.height, bottom - gridTop);
      const offscreen = rect.top >= last ? "↓" : rect.top + rect.height <= first ? "↑" : "";
      outline.hidden = !over;
      outline.style.transform = `translate3d(${rect.left}px, ${clamp(rect.top, first - rect.height + 4, last - 4)}px, 0)`;
      outline.style.width = `${rect.width}px`;
      outline.style.height = `${rect.height}px`;
      const label = badge.lastElementChild!;
      const detail = !over ? "松开取消" : kind === "resize" ? `${dest.w} × ${dest.h} 格` : `${offscreen}第 ${sortItems(preview).indexOf(dest) + 1} 位`;
      if (label.textContent !== detail) label.textContent = detail;
      const x = clamp(point.x, 0, area.width);
      const y = clamp(point.y + (pointer.pointerType === "touch" || point.y + 52 > last ? -48 : 18), first, last - 32);
      badge.style.transform = `translate3d(clamp(0px, ${x}px - 50%, ${area.width}px - 100%), ${y}px, 0)`;
    },
    finish(commit) {
      layer.hidden = true;
      delete grid.dataset.dragging;
      delete tile.dataset.dragging;
      const changed = preview.some((it, i) => {
        const prev = items[i]!;
        return it.x !== prev.x || it.y !== prev.y || it.w !== prev.w || it.h !== prev.h;
      });
      onFinish(commit && changed ? preview : null);
    },
  });
}
