/**
 * 浮层的公共件：贴着某个元素弹出来（菜单、状态详情、说明卡、悬停提示都用它）。
 * 挂到 body 上用 fixed 定位 —— 页头操作区会横向滚动（overflow），浮层放在里面会被裁掉。
 * 下面放不下就翻到上面；左右贴着窗口边不出界。窗口缩放、页面滚动时跟着锚点走。
 * 服务端渲染（界面测试）没有 body：原地画出来，断言照样看得到内容。
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";
import { isImeComposing } from "../../../../core/lib/hotkeys";

export type FloatAlign = "start" | "center" | "end";

const MARGIN = 8;

/** 浮层左上角放哪（纯函数，测试直接算）：默认在锚点下面 gap 像素；下面放不下、上面放得下就翻上去。`prefer: "above"` 先试上面，放不下再放下面 */
export function placeFloating(anchor: { top: number; bottom: number; left: number; right: number }, size: { width: number; height: number },
  viewport: { width: number; height: number }, align: FloatAlign = "end", gap = 6, prefer: "below" | "above" = "below"): { top: number; left: number; above: boolean } {
  const wanted = align === "start" ? anchor.left : align === "end" ? anchor.right - size.width : (anchor.left + anchor.right) / 2 - size.width / 2;
  const left = Math.round(Math.max(MARGIN, Math.min(wanted, viewport.width - size.width - MARGIN)));
  const below = anchor.bottom + gap;
  const fitsAbove = anchor.top - gap - size.height >= MARGIN;
  const above = prefer === "above" ? fitsAbove : below + size.height > viewport.height - MARGIN && fitsAbove;
  return { top: Math.round(above ? anchor.top - gap - size.height : below), left, above };
}

export interface FloatingProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  anchor: RefObject<HTMLElement | null>;
  align?: FloatAlign;
  gap?: number;
  /** 先往哪边放（默认下面）；盖住锚点下方内容时用 above */
  prefer?: "below" | "above";
  /** 点浮层和锚点以外的地方、按 Esc 时叫它（悬停提示不给：提示不抢键盘） */
  onDismiss?: () => void;
  children: ReactNode;
}

export function Floating({ anchor, align = "end", gap = 6, prefer = "below", onDismiss, className, style, children, ...rest }: FloatingProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect(), el = ref.current;
      if (!a || !el) return;
      const next = placeFloating(a, { width: el.offsetWidth, height: el.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, align, gap, prefer);
      setAt(prev => (prev && prev.top === next.top && prev.left === next.left ? prev : { top: next.top, left: next.left }));
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (ref.current) observer?.observe(ref.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { observer?.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [anchor, align, gap, prefer]);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const dismissable = Boolean(onDismiss);
  useEffect(() => {
    if (!dismissable) return;
    const outside = (e: MouseEvent | TouchEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.current?.contains(t)) dismiss.current?.();
    };
    // 捕获阶段先接 Esc：浮层开着时这一下只关浮层，不再传给页面（折叠导航、抽屉也听 Esc）
    const key = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.key !== "Escape") return;
      e.preventDefault(); e.stopPropagation(); dismiss.current?.();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("touchstart", outside);
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("touchstart", outside); document.removeEventListener("keydown", key, true); };
  }, [anchor, dismissable]);

  if (typeof document === "undefined") return <div {...rest} className={className} style={style}>{children}</div>;
  const fixed: CSSProperties = { position: "fixed", top: at?.top ?? 0, left: at?.left ?? 0, visibility: at ? undefined : "hidden", ...style };
  return createPortal(
    <div ref={ref} {...rest} className={cn("floating-layer", className)} style={fixed} data-overlay-open={dismissable ? "" : undefined} data-capture-skip>{children}</div>,
    document.body,
  );
}
