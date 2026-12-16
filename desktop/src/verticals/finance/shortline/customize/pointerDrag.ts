/** 清单排序和看板预览共用一次手势的生命周期。滚动、提示和放手统一以最近的滚动容器为准。 */
import { isImeComposing } from "../../../../core/lib/hotkeys.ts";
import { wheelPixels } from "../../../../core/lib/wheelRouting.ts";

const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));

/** 从可见边缘开始加速。按时间走，触控板事件密度、屏幕刷新率不改变速度。 */
export function edgeStep(y: number, top: number, bottom: number, elapsed: number): number {
  const rim = Math.min(64, (bottom - top) / 4);
  if (rim <= 0) return 0;
  const ratio = clamp((y - bottom + rim) / rim, 0, 1) - clamp((top + rim - y) / rim, 0, 1);
  return ratio * Math.abs(ratio) * 1.35 * clamp(elapsed, 1, 32);
}

export function visibleBounds(scroller: Element, bar?: Element | null) {
  const box = scroller === document.scrollingElement ? null : scroller.getBoundingClientRect();
  const top = Math.max(0, box?.top ?? 0, bar?.getBoundingClientRect().bottom ?? 0);
  const bottom = Math.min(window.innerHeight, box?.bottom ?? window.innerHeight);
  return { top, bottom, left: box?.left ?? 0, right: box?.right ?? window.innerWidth };
}

interface Drag {
  handle: HTMLElement;
  scroller: Element;
  bar?: Element | null;
  start: () => void;
  // 滚动后的坐标先算出来，避免在一帧里反复写入再读取布局。
  paint: (pointer: PointerEvent, view: { top: number; bottom: number; scrollTop: number; delta: number; over: boolean }, final: boolean) => void;
  finish: (commit: boolean) => void;
}

export function pointerDrag(down: PointerEvent, drag: Drag) {
  const { handle, scroller, bar } = drag;
  const initialScroll = scroller.scrollTop;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let pointer = down, started = false, wheel = false;
  let frame = 0, last = performance.now(), remainder = 0;

  const schedule = () => { if (started && !frame) frame = requestAnimationFrame(tick); };
  function tick(time: number, final = false) {
    frame = 0;
    const { top, bottom, left, right } = visibleBounds(scroller, bar);
    const over = pointer.clientX >= left - 16 && pointer.clientX <= right + 16
      && pointer.clientY >= top - 32 && pointer.clientY <= bottom + 32;
    const step = final || wheel ? 0 : edgeStep(pointer.clientY, top, bottom, time - last);
    last = time;
    const current = scroller.scrollTop;
    // 高刷屏浅入边缘时每帧可能不到一个像素，积到下一帧，不能因此停滚。
    const pixels = step ? clamp(step + remainder, -current, scroller.scrollHeight - scroller.clientHeight - current) : 0;
    const delta = Math.round(pixels);
    remainder = pixels - delta;
    drag.paint(pointer, { top, bottom, delta, scrollTop: current + delta, over }, final);
    if (delta) scroller.scrollTop = current + delta;
    if (pixels) schedule();
    return over;
  }

  function stop(commit: boolean) {
    if (controller.signal.aborted) return;
    controller.abort();
    if (frame) cancelAnimationFrame(frame);
    if (handle.hasPointerCapture(down.pointerId)) handle.releasePointerCapture(down.pointerId);
    delete handle.dataset.grabbing;
    const drop = started && commit && tick(performance.now(), true);
    if (started && !drop) scroller.scrollTop = initialScroll;
    drag.finish(drop);
  }
  function update(e: PointerEvent) {
    if (pointer.clientX !== e.clientX || pointer.clientY !== e.clientY) wheel = false;
    pointer = e;
    if (!started && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) >= 4) {
      started = true;
      drag.start();
    }
  }
  const cancel = () => stop(false);
  const cancelPointer = (e: PointerEvent) => { if (e.pointerId === down.pointerId) cancel(); };
  handle.setPointerCapture(down.pointerId);
  handle.dataset.grabbing = "true";
  window.addEventListener("lostpointercapture", e => {
    if (e.target === handle || !handle.isConnected) cancelPointer(e);
  }, options);
  window.addEventListener("pointercancel", cancelPointer, options);
  window.addEventListener("pointerdown", cancel, options);
  window.addEventListener("pointermove", e => {
    if (e.pointerId !== down.pointerId) return;
    update(e);
    schedule();
  }, options);
  window.addEventListener("pointerup", e => {
    if (e.pointerId !== down.pointerId) return;
    update(e);
    stop(handle.isConnected);
  }, options);
  window.addEventListener("scroll", schedule, options);
  window.addEventListener("wheel", e => {
    if (!started || e.ctrlKey || e.metaKey || !e.deltaY) return;
    // 滚轮优先，指针下一次移动前暂停贴边滚动。
    e.preventDefault();
    wheel = true;
    scroller.scrollTop += wheelPixels(e, scroller.clientHeight);
    schedule();
  }, { ...options, passive: false });
  window.addEventListener("keydown", e => {
    if (isImeComposing(e)) { cancel(); return; }
    // 手势期间按撤销、保存或在原来聚焦的搜索框打字都会改变拖动起点。
    if ((e.metaKey || e.ctrlKey) && !["s", "z", "y"].includes(e.key.toLowerCase())) return;
    e.preventDefault(); e.stopPropagation();
    if (e.key === "Escape") cancel();
  }, options);
  window.addEventListener("blur", cancel, { signal: controller.signal });
  window.addEventListener("resize", cancel, options);
  document.addEventListener("visibilitychange", cancel, options);
  return cancel;
}
