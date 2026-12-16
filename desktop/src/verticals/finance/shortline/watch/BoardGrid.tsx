/**
 * 编辑时原版面固定不动，拖动与缩放只更新提示层（gridDrag.ts），松手才把新版面交给调用方。
 * 预览可以用更小的格子和独立的窄屏阈值。窄屏按阅读顺序叠成一列，保留键盘操作。
 */
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { cellRect, colWidthOf, gridHeight, sortItems, type GridItem, type GridMetrics } from "./grid";
import { placeAt } from "../customize/arrange";
import { revealGridItem, startGridDrag } from "./gridDrag";

export const NARROW_PX = 720;
const INTERACTIVE = "a,button,input,select,textarea,label,[role=button],[contenteditable],[data-no-drag]";

export function BoardGrid<T extends GridItem>({ items, cols, rowHeight, gap, editing, onChange, onNudge, onRemove, label, describe, renderItem, narrowPx = NARROW_PX, onSelectItem }: {
  items: T[];
  cols: number; rowHeight: number; gap: number;
  editing: boolean;
  narrowPx?: number;
  onSelectItem?: (id: string) => void;
  onChange: (items: T[]) => void;
  onNudge: (id: string, key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", resize: boolean) => void;
  onRemove: (id: string) => void;
  label: string;
  describe: (item: T) => string;
  renderItem: (item: T, state: { dragging: boolean }) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const [width, setWidth] = useState(0);
  const [dragId, setDragId] = useState<string | null>(null);
  const cancelDrag = useRef<(() => void) | null>(null);
  const [reveal, setReveal] = useState<{ id?: string; removed?: string }>({});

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

  const narrow = width > 0 && width < narrowPx;
  const m: GridMetrics = useMemo(() => ({ cols, rowHeight, gap, colWidth: colWidthOf(width || 1280, cols, gap) }), [cols, rowHeight, gap, width]);
  // 编辑态的 Tab 顺序始终与版面一致。普通看板不因位置变更重排组件。
  const order = useMemo(() => editing || narrow ? sortItems(items) : items, [editing, narrow, items]);

  // 尺寸变化、外部撤销、退出编辑、卸载时丢弃这次手势，避免旧版面盖掉新操作。
  useLayoutEffect(() => () => cancelDrag.current?.(), [editing, items, m, narrow]);
  // 每次操作只定位一次。到达边界的方向键不会改变 items，也不能让下一次点击把焦点拉回旧卡片。
  useLayoutEffect(() => {
    const grid = root.current;
    if (!grid || !editing || !status.current) return;
    const message = reveal.removed ? `已移除${reveal.removed}。` : "";
    if (!reveal.id) { status.current.textContent = message; return; }
    const index = order.findIndex(it => it.i === reveal.id);
    const tile = grid.querySelectorAll<HTMLElement>(":scope > [data-item]")[index];
    const it = order[index];
    if (!tile || !it) return;
    tile.focus({ preventScroll: true });
    revealGridItem(grid, tile);
    status.current.textContent = `${message}${describe(it)}，第 ${index + 1} 位，第 ${it.x + 1} 列、第 ${it.y + 1} 行，宽 ${it.w} 高 ${it.h}`;
  }, [reveal]);

  const start = (e: PointerEvent<HTMLDivElement>, item: T) => {
    const grid = root.current, tile = e.currentTarget;
    const target = e.target as Element;
    if (!editing || !grid || !e.isPrimary || e.button !== 0 || cancelDrag.current || target.closest(INTERACTIVE)) return;
    const resize = target.closest(".watch-grid-resize");
    const handle = target.closest("[data-drag-handle]");
    const canDrag = !narrow && (resize || (handle && (e.pointerType !== "touch" || !handle.hasAttribute("data-touch-grip") || target.closest("small"))));
    if (canDrag) e.preventDefault();
    if (document.activeElement === tile) onSelectItem?.(item.i);
    else tile.focus({ preventScroll: true });
    if (!canDrag) return;
    cancelDrag.current = startGridDrag(e.nativeEvent, {
      grid, tile, items, item, metrics: m, kind: resize ? "resize" : "move", title: describe(item),
      onFinish: next => {
        cancelDrag.current = null;
        setDragId(null);
        if (next) { onChange(next); setReveal({ id: item.i }); }
      },
    });
    setDragId(item.i);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, item: T, index: number) => {
    if (!editing || e.target !== e.currentTarget || isImeComposing(e) || e.altKey || e.ctrlKey || e.metaKey || cancelDrag.current) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault(); e.stopPropagation();
      onNudge(item.i, e.key, e.shiftKey);
      setReveal({ id: item.i });
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault(); e.stopPropagation();
      if (index === (e.key === "Home" ? 0 : order.length - 1)) return;
      onChange(placeAt(items, item.i, e.key === "Home" ? 0 : order.length - 1, cols));
      setReveal({ id: item.i });
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault(); e.stopPropagation();
      if (e.repeat) return;
      onRemove(item.i);
      setReveal({ id: order[index + 1]?.i ?? order[index - 1]?.i, removed: describe(item) });
    }
  };

  return (
    <div ref={root} className="watch-grid" role="group" aria-label={label} data-editing={editing || undefined}
      data-narrow={narrow || undefined} style={narrow ? undefined : { height: gridHeight(items, m) }}>
      {order.map((item, index) => {
        const rect = cellRect(item, m);
        return (
          <div key={item.i} className="watch-grid-item" data-item={item.i} role={editing ? "group" : undefined} style={narrow ? { maxHeight: Math.min(rect.height, 520) } : rect}
            tabIndex={editing ? 0 : undefined} aria-label={editing ? `${describe(item)}，第 ${index + 1} 位。方向键移动，Shift 加方向键改大小，Home 置顶，End 置底，Delete 移除` : undefined}
            onFocus={e => { if (editing && e.target === e.currentTarget) onSelectItem?.(item.i); }}
            onKeyDown={e => onKeyDown(e, item, index)} onPointerDown={e => start(e, item)}>
            {renderItem(item, { dragging: item.i === dragId })}
            {editing && !narrow && <span className="watch-grid-resize" data-capture-skip role="presentation" title="拖动改大小，也可按 Shift 加方向键" />}
          </div>
        );
      })}
      {editing && !narrow && <div className="watch-grid-preview" hidden aria-hidden="true" data-capture-skip>
        <div className="watch-grid-placeholder" />
        <div className="watch-grid-float"><span /><strong /></div>
      </div>}
      <p ref={status} className="sr-only" role="status" aria-live="polite" />
    </div>
  );
}
