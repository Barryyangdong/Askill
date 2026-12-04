/**
 * 看板的网格画布：格子绝对定位，按容器宽度平分 24 列；自己实现拖动、缩放、吸附和碰撞下推（规则在 grid.ts），没有新依赖。
 * - 只在编辑态能改：按住面板头（data-drag-handle）拖动，右下角把手缩放；松手落到虚线框标的位置。
 * - 键盘：编辑态里面板可聚焦，方向键移动一格，Shift+方向键改大小一格，Delete 删除。每次改动由读屏区念出新位置。
 * - 容器不到 NARROW_PX 宽（手机、很窄的窗口）时不按网格排，面板从上到下叠成一列，编辑入口照常但不能拖。
 */
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cellRect, colWidthOf, gridHeight, moveItem, resizeItem, snapCell, snapSize, sortItems, type GridItem, type GridMetrics } from "./grid";

export const NARROW_PX = 720;
const INTERACTIVE = "a,button,input,select,textarea,label,[role=button],[data-no-drag]";

interface DragState { id: string; kind: "move" | "resize"; grabX: number; grabY: number; left: number; top: number; width: number; height: number; preview: GridItem[] }

export function BoardGrid<T extends GridItem>({ items, cols, rowHeight, gap, editing, onChange, onNudge, onRemove, label, describe, renderItem }: {
  items: T[];
  cols: number; rowHeight: number; gap: number;
  editing: boolean;
  /** 拖动或缩放松手后的新版面 */
  onChange: (items: T[]) => void;
  onNudge: (id: string, key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", resize: boolean) => void;
  onRemove: (id: string) => void;
  label: string;
  /** 面板叫什么（读屏和把手的名字） */
  describe: (item: T) => string;
  renderItem: (item: T, state: { dragging: boolean }) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [said, setSaid] = useState("");
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 没量到宽度时（首屏、服务端渲染）按 1280 排，量到后马上重排
  const narrow = width > 0 && width < NARROW_PX;
  const m: GridMetrics = useMemo(() => ({ cols, rowHeight, gap, colWidth: colWidthOf(width || 1280, cols, gap) }), [cols, rowHeight, gap, width]);
  const shown = (drag?.preview as T[] | undefined) ?? items;

  const start = (e: PointerEvent<HTMLElement>, item: T, kind: "move" | "resize") => {
    if (!editing || narrow || e.button !== 0 || !root.current) return;
    if (kind === "move" && (e.target as HTMLElement).closest(INTERACTIVE)) return;
    const box = root.current.getBoundingClientRect();
    const rect = cellRect(item, m);
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setDrag({ id: item.i, kind, grabX: e.clientX - box.left - rect.left, grabY: e.clientY - box.top - rect.top, ...rect, preview: items });
  };
  const onMove = (e: PointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d || !root.current) return;
    const box = root.current.getBoundingClientRect();
    const px = e.clientX - box.left, py = e.clientY - box.top;
    if (d.kind === "move") {
      const left = Math.min(Math.max(0, px - d.grabX), Math.max(0, box.width - d.width)), top = Math.max(0, py - d.grabY);
      const cell = snapCell(left, top, m);
      setDrag({ ...d, left, top, preview: moveItem(items, d.id, cell.x, cell.y, cols) });
    } else {
      const item = items.find(it => it.i === d.id)!;
      const origin = cellRect(item, m);
      const w = Math.max(m.colWidth, px - origin.left), h = Math.max(rowHeight, py - origin.top);
      const size = snapSize(w, h, m);
      setDrag({ ...d, width: w, height: h, preview: resizeItem(items, d.id, size.w, size.h, cols) });
    }
    // 拖到视口上下边缘时带着滚
    const scroller = root.current.closest<HTMLElement>("#workspace-main") ?? document.scrollingElement as HTMLElement | null;
    if (scroller) {
      if (e.clientY > window.innerHeight - 48) scroller.scrollTop += 18;
      else if (e.clientY < 96) scroller.scrollTop -= 18;
    }
  };
  const finish = useCallback((commit: boolean) => {
    const d = dragRef.current;
    if (!d) return;
    setDrag(null);
    if (commit && d.preview !== items) {
      onChange(d.preview as T[]);
      const it = d.preview.find(x => x.i === d.id);
      const src = items.find(x => x.i === d.id);
      if (it && src) setSaid(`${describe(src)}：第 ${it.x + 1} 列、第 ${it.y + 1} 行，宽 ${it.w} 高 ${it.h}`);
    }
  }, [items, onChange, describe]);
  // 拖动中按 Esc 放弃
  useEffect(() => {
    if (!drag) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (!isImeComposing(e) && e.key === "Escape") { e.stopPropagation(); finish(false); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [drag, finish]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, item: T) => {
    if (isImeComposing(e)) return;
    if (!editing || e.target !== e.currentTarget) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault(); e.stopPropagation();
      onNudge(item.i, e.key, e.shiftKey);
      setSaid(`${describe(item)}${e.shiftKey ? "改了大小" : "移动了"}`);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault(); e.stopPropagation();
      onRemove(item.i);
      setSaid(`${describe(item)}已从模版里删掉`);
    }
  };

  const placeholder = drag ? shown.find(it => it.i === drag.id) : null;
  const order = narrow ? sortItems(items) : items;
  return (
    <div ref={root} className="watch-grid" role="group" aria-label={label} data-editing={editing ? "true" : undefined} data-narrow={narrow ? "true" : undefined}
      data-dragging={drag ? "true" : undefined} style={narrow ? undefined : { height: gridHeight(shown, m) }}>
      {placeholder && <div className="watch-grid-placeholder" style={cellRect(placeholder, m)} aria-hidden="true" />}
      {order.map(item => {
        const live = shown.find(it => it.i === item.i) ?? item;
        const dragging = drag?.id === item.i;
        const rect = cellRect(live, m);
        const style = narrow ? { minHeight: Math.min(rect.height, 520) }
          : dragging && drag!.kind === "move" ? { left: drag!.left, top: drag!.top, width: rect.width, height: rect.height }
          : dragging ? { left: rect.left, top: rect.top, width: drag!.width, height: drag!.height }
          : rect;
        return (
          <div key={item.i} className="watch-grid-item" data-item={item.i} data-dragging={dragging ? "true" : undefined} style={style}
            tabIndex={editing ? 0 : undefined} aria-label={editing ? `${describe(item)}：方向键移动，Shift 加方向键改大小，Delete 删除` : undefined}
            onKeyDown={e => onKeyDown(e, item)}
            onPointerDown={e => { if ((e.target as HTMLElement).closest("[data-drag-handle]")) start(e, item, "move"); }}
            onPointerMove={onMove} onPointerUp={() => finish(true)} onPointerCancel={() => finish(false)}>
            {renderItem(item, { dragging })}
            {editing && !narrow && <span className="watch-grid-resize" data-capture-skip role="presentation" title="拖动改大小"
              onPointerDown={e => { e.stopPropagation(); start(e, item, "resize"); }} />}
          </div>
        );
      })}
      <p className="sr-only" role="status" aria-live="polite">{said}</p>
    </div>
  );
}
