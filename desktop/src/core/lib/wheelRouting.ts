/**
 * 滚轮分派：页面里嵌着很多能自己滚的模块时，决定这一下滚轮该滚模块还是滚页面。
 *
 * 不处理时浏览器的做法是「光标下面谁能滚就滚谁」，模块又设了不外溢，结果光标落在模块上页面就滚不动。规则：
 * 1. 一次滚动手势（两下滚轮间隔不到 GESTURE_GAP_MS，含触控板惯性）只滚一个对象，开头定下来就不换：
 *    正在滚页面时，页面移动把模块带到光标下面，照样接着滚页面。
 * 2. 手势开头，光标下面有模块还能往这个方向滚，就滚模块；模块已经到头（或根本不用滚），直接滚页面。
 * 3. 滚模块的手势里模块滚到了头，剩下的惯性吞掉，不甩动页面；停一下再滚就滚页面。
 * 只管竖向滚动；横向、按住 Ctrl / ⌘（缩放）照浏览器原样。
 *
 * 🔴 Core：不认识任何页面。
 */
import { useEffect, type RefObject } from "react";

export const GESTURE_GAP_MS = 300;

export type WheelMode = "page" | "inner" | null;
export type WheelAction = "native" | "page" | "swallow";

/** 纯逻辑：这一下滚轮怎么处理、手势记成什么 */
export function routeWheel(state: { mode: WheelMode; last: number }, now: number, innerCanScroll: boolean): { action: WheelAction; mode: WheelMode } {
  const mode = now - state.last > GESTURE_GAP_MS ? null : state.mode;
  if (mode === "page") return { action: "page", mode };
  if (innerCanScroll) return { action: "native", mode: "inner" };
  if (mode === "inner") return { action: "swallow", mode };
  return { action: "page", mode: "page" };
}

function scrollsY(el: Element): boolean {
  const y = getComputedStyle(el).overflowY;
  return (y === "auto" || y === "scroll" || y === "overlay") && el.scrollHeight > el.clientHeight + 1;
}

/** 元素还能不能往 dy 方向滚 */
export function canScrollBy(el: { scrollTop: number; scrollHeight: number; clientHeight: number }, dy: number): boolean {
  if (dy > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  if (dy < 0) return el.scrollTop > 1;
  return false;
}

/** 滚轮的像素量（按行、按页的换成像素） */
export function wheelPixels(e: { deltaY: number; deltaMode: number }, pageHeight: number): number {
  if (e.deltaMode === 1) return e.deltaY * 16;
  if (e.deltaMode === 2) return e.deltaY * pageHeight;
  return e.deltaY;
}

/** 从 root 往外找页面的滚动容器 */
function pageScroller(root: HTMLElement): HTMLElement | null {
  for (let el = root.parentElement; el; el = el.parentElement) if (scrollsY(el)) return el;
  const doc = document.scrollingElement as HTMLElement | null;
  return doc && doc.scrollHeight > doc.clientHeight + 1 ? doc : null;
}

/** root 里面、从 target 往外，第一个还能往 dy 方向滚的模块 */
function innerScroller(root: HTMLElement, target: EventTarget | null, dy: number): HTMLElement | null {
  for (let el = target instanceof Element ? target : null; el && el !== root; el = el.parentElement) {
    if (el instanceof HTMLElement && scrollsY(el) && canScrollBy(el, dy)) return el;
  }
  return null;
}

/** 给 root 里的全部模块装上滚轮分派；enabled 为 false 时不装 */
export function useWheelRouting(root: RefObject<HTMLElement | null>, enabled = true): void {
  useEffect(() => {
    const el = root.current;
    if (!el || !enabled) return;
    const state: { mode: WheelMode; last: number } = { mode: null, last: 0 };
    const onWheel = (e: WheelEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const page = pageScroller(el);
      const dy = wheelPixels(e, page?.clientHeight ?? window.innerHeight);
      const now = e.timeStamp || performance.now();
      const next = routeWheel(state, now, Boolean(innerScroller(el, e.target, dy)));
      state.mode = next.mode;
      state.last = now;
      if (next.action === "native") return;
      // 页面已经到头时也拦下：不让这一下落回光标下的模块
      e.preventDefault();
      if (next.action === "page" && page && canScrollBy(page, dy)) page.scrollTop += dy;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [root, enabled]);
}
