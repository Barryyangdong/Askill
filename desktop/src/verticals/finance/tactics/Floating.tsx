/**
 * 浮层：指标选择器、回测设置、启用记账这些小弹层都用它。
 *
 * 画在 <body> 下面（portal），不在抽屉或面板的滚动区里，所以不会被 overflow 裁掉；位置跟着触发它的按钮走
 * （滚动、改窗口大小时重算），下面放不下就向上展开，左右贴边时往里收。
 * 键盘：打开时焦点进到浮层里；Esc 只关这一层并把焦点还给按钮（外面的抽屉不跟着关）；列表类（role="listbox"）用 ↑ ↓ Home End 在选项间移动，回车选中；Tab 走出去就关上。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { isImeComposing } from "../../../core/lib/hotkeys";
import "./tactics.css";

const GAP = 4;
const EDGE = 8;

export interface FloatRect { top: number; bottom: number; left: number; right: number }
export interface FloatPlacement { side: "bottom" | "top"; top: number | null; bottom: number | null; left: number; maxHeight: number }

/**
 * 浮层放哪（纯函数）：默认在按钮下面；下面的空间不够放、而上面更宽裕时向上展开。
 * 高度压在能用的空间里（里面自己滚），左右不出视口。
 */
export function placeFloating(anchor: FloatRect, size: { width: number; height: number }, viewport: { width: number; height: number }, opts: { align?: "left" | "right"; maxHeight?: number } = {}): FloatPlacement {
  const want = Math.min(size.height, opts.maxHeight ?? Infinity);
  const below = viewport.height - anchor.bottom - GAP - EDGE;
  const above = anchor.top - GAP - EDGE;
  const side = below >= want || below >= above ? "bottom" : "top";
  const room = Math.max(80, side === "bottom" ? below : above);
  const rawLeft = opts.align === "right" ? anchor.right - size.width : anchor.left;
  const left = Math.max(EDGE, Math.min(rawLeft, viewport.width - size.width - EDGE));
  return {
    side, left, maxHeight: Math.min(opts.maxHeight ?? Infinity, room),
    top: side === "bottom" ? anchor.bottom + GAP : null,
    bottom: side === "top" ? viewport.height - anchor.top + GAP : null,
  };
}

/** 列表里按一个键之后焦点到第几项（纯函数）；null = 这个键不管 */
export function nextOption(current: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown") return current < 0 ? 0 : Math.min(count - 1, current + 1);
  if (key === "ArrowUp") return current <= 0 ? -1 : current - 1;   // -1 = 回到搜索框
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export interface FloatingProps {
  open: boolean;
  /** 触发它的按钮（或包着按钮的元素）：定位和「点在外面」都以它为准 */
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  label: string;
  role?: "listbox" | "dialog";
  /** CSS 宽度，如 "22rem"；实际不超过视口 */
  width?: string;
  /** 最高多少像素；不给 = 只受视口限制 */
  maxHeight?: number;
  align?: "left" | "right";
  children: ReactNode;
}

export function Floating({ open, anchor, onClose, label, role = "dialog", width = "22rem", maxHeight, align, children }: FloatingProps) {
  const pop = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<FloatPlacement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  const measure = useCallback(() => {
    const a = anchor.current, el = pop.current;
    if (!a || !el) return;
    const r = a.getBoundingClientRect();
    // scrollHeight：内容想要的高度，不受上一次压过的 maxHeight 影响
    setPlace(placeFloating(r, { width: el.offsetWidth, height: el.scrollHeight + 2 }, { width: window.innerWidth, height: window.innerHeight }, { align, maxHeight }));
  }, [anchor, align, maxHeight]);

  useLayoutEffect(() => { if (open) measure(); else setPlace(null); }, [open, measure]);
  // 第一帧是藏着量尺寸的，里面的 autoFocus 落不上；摆好以后把焦点送进来（搜索框或第一个能点的），键盘才接得上
  const focused = useRef(false);
  useLayoutEffect(() => {
    if (!open) { focused.current = false; return; }
    if (!place || focused.current) return;
    focused.current = true;
    const el = pop.current;
    if (!el || el.contains(document.activeElement)) return;
    el.querySelector<HTMLElement>("input:not(:disabled),select:not(:disabled),textarea:not(:disabled),button:not(:disabled),[tabindex]")?.focus({ preventScroll: true });
  }, [open, place]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!anchor.current?.contains(t) && !pop.current?.contains(t)) close.current();
    };
    // 抽屉里滚、页面滚、窗口变了：跟着按钮走。浮层自己里面的滚动不算
    const follow = (e: Event) => { if (!(e.target instanceof Node) || !pop.current?.contains(e.target)) measure(); };
    // Esc 只关这一层：在捕获阶段接住，不让外面的抽屉或对话框跟着关；焦点还给按钮
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || isImeComposing(e)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      close.current();
      (anchor.current?.querySelector<HTMLElement>("button,[tabindex]") ?? anchor.current)?.focus?.();
    };
    document.addEventListener("keydown", esc, true);
    document.addEventListener("mousedown", away);
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    // 内容变了（搜索把列表筛短了）也重算，不然向上展开时会悬空
    const ro = typeof ResizeObserver === "undefined" || !pop.current ? null : new ResizeObserver(() => measure());
    if (ro && pop.current?.firstElementChild) ro.observe(pop.current.firstElementChild);
    return () => { document.removeEventListener("keydown", esc, true); document.removeEventListener("mousedown", away); window.removeEventListener("scroll", follow, true); window.removeEventListener("resize", follow); ro?.disconnect(); };
  }, [open, anchor, measure]);

  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === "Tab") { close.current(); return; }
    if (role !== "listbox") return;
    const options = [...(pop.current?.querySelectorAll<HTMLElement>('[role="option"]:not(:disabled)') ?? [])];
    const next = nextOption(options.indexOf(document.activeElement as HTMLElement), options.length, e.key);
    if (next === null) return;
    // 在搜索框里 Home / End 是移动光标，不抢
    if ((e.key === "Home" || e.key === "End") && (e.target as HTMLElement).tagName === "INPUT") return;
    e.preventDefault();
    if (next < 0) pop.current?.querySelector<HTMLElement>("input")?.focus();
    else { options[next]!.focus(); options[next]!.scrollIntoView?.({ block: "nearest" }); }
  };

  const style: CSSProperties = place
    ? { width: `min(${width}, calc(100vw - ${EDGE * 2}px))`, left: place.left, top: place.top ?? undefined, bottom: place.bottom ?? undefined, maxHeight: place.maxHeight }
    // 第一帧还没量过：先放到看不见的地方量尺寸，量完再摆
    : { width: `min(${width}, calc(100vw - ${EDGE * 2}px))`, left: 0, top: 0, visibility: "hidden" };
  const body = (
    <div ref={pop} className="tc-float" data-side={place?.side} role={role} aria-label={label} style={style} onKeyDown={onKeyDown}>
      <div>{children}</div>
    </div>
  );
  // 没有页面时（界面测试在 Node 里渲染首屏）原地画出来，内容照样能断言
  return typeof document === "undefined" ? <div className="tc-pop" role={role} aria-label={label}>{children}</div> : createPortal(body, document.body);
}
