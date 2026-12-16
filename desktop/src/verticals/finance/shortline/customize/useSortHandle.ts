import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { pointerDrag } from "./pointerDrag.ts";

type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

/** 勿把卡片挪出原位。指针指向原始槽位，拿掉来源卡片后再换算成最终名次。 */
export function insertionAt(boxes: Box[], from: number, x: number, y: number) {
  let near = 0, distance = Infinity;
  boxes.forEach((b, i) => {
    const d = Math.max(0, b.top - y, y - b.bottom) + Math.max(0, b.left - x, x - b.right);
    if (d < distance) { near = i; distance = d; }
  });
  const last = boxes.length - 1;
  const firstRow = y < boxes[0]!.top, lastRow = y > boxes[last]!.bottom;
  if (firstRow) near = 0;
  if (lastRow) near = last;
  const b = boxes[near]!;
  const sameRow = (other?: Box) => !!other && Math.abs(other.top - b.top) < 1;
  const horizontal = sameRow(boxes[near - 1]) || sameRow(boxes[near + 1]);
  const after = lastRow || (!firstRow && (horizontal ? x > (b.left + b.right) / 2 : y > (b.top + b.bottom) / 2));
  const slot = near + Number(after);
  const to = slot - Number(slot > from);
  return { near, to, side: horizontal ? after ? "right" : "left" : after ? "after" : "before" };
}

/** 清单和复盘卡片共用。位置按下时量一次，手势期间只改提示和插入线，放手提交一次。 */
export function useSortHandle(move: (id: string, index: number) => void) {
  const cancel = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => cancel.current?.(), []);
  return (e: PointerEvent<HTMLElement>, id: string) => {
    const handle = e.currentTarget;
    const scroller = handle.closest<HTMLElement>("[data-sort-scroll]");
    if (!scroller || e.button !== 0 || !e.isPrimary || cancel.current) return;
    const nodes = [...scroller.querySelectorAll<HTMLElement>("[data-sort-id]")];
    const source = nodes.find(n => n.dataset.sortId === id);
    if (!source) return;
    e.preventDefault();
    const from = nodes.indexOf(source);
    const boundary = scroller.getBoundingClientRect();
    const boxes = nodes.map(n => {
      const r = n.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top + scroller.scrollTop, bottom: r.bottom + scroller.scrollTop };
    });
    const title = source.querySelector(".ps-name span, strong")?.textContent?.trim() ?? "";
    const label = document.createElement("div");
    label.className = "ps-drag-label";
    label.setAttribute("aria-hidden", "true");
    let target: HTMLElement | undefined;
    let to = from;
    cancel.current = pointerDrag(e.nativeEvent, {
      handle, scroller,
      start() {
        source.dataset.moving = "true";
        scroller.closest("dialog")?.append(label);
      },
      paint(pointer, { top, bottom, scrollTop, over }, final) {
        const { clientX: x, clientY: y } = pointer;
        const hit = insertionAt(boxes, from, x, y + scrollTop);
        to = over ? hit.to : from;
        if (final) return;
        const next = to === from ? undefined : nodes[hit.near];
        if (target && target !== next) delete target.dataset.insert;
        target = next;
        if (target && target.dataset.insert !== hit.side) target.dataset.insert = hit.side;
        const text = over ? `第 ${to + 1} 位 · ${title}` : "松开取消";
        if (label.textContent !== text) label.textContent = text;
        const offset = pointer.pointerType === "touch" || y + 52 > bottom ? -48 : 18;
        const badgeY = Math.max(top, Math.min(bottom - 32, y + offset));
        label.style.transform = `translate3d(clamp(${boundary.left}px, ${x}px - 50%, ${boundary.right}px - 100%), ${badgeY}px, 0)`;
      },
      finish(commit) {
        cancel.current = null;
        label.remove();
        delete source.dataset.moving;
        if (target) delete target.dataset.insert;
        if (commit && to !== from) move(id, to);
      },
    });
  };
}
