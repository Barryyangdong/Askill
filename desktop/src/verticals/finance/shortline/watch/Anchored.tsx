/**
 * 贴着某个按钮弹出的浮层：页头的操作区会横向滚动（overflow），浮层放在里面会被裁掉，
 * 所以挂到 body 上，按按钮的位置用 fixed 定位（右边缘对齐按钮右边缘，放不下时贴着窗口边）。
 */
import { useLayoutEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

export function Anchored({ anchor, children }: { anchor: RefObject<HTMLElement | null>; children: ReactNode }) {
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (r) setAt({ top: Math.round(r.bottom + 6), right: Math.max(8, Math.round(window.innerWidth - r.right)) });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [anchor]);
  if (!at || typeof document === "undefined") return null;
  return createPortal(<div className="watch-anchored" style={{ top: at.top, right: at.right }} data-capture-skip>{children}</div>, document.body);
}
