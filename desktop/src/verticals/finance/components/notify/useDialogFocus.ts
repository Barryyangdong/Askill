import { useEffect, useRef, type RefObject } from "react";

import { focusBackTarget } from "../../../../core/lib/focus";

/**
 * 对话框的焦点（用在对话框自己的组件里：它装上就是打开、拆掉就是关上）：
 * - 打开时放进对话框，不然空格、回车还按在背后那个按钮上；
 * - `screen` 变了（换到下一屏）、原来有焦点的按钮跟着没了的，再放回对话框；屏里有 autoFocus 的输入框时焦点已经在里面，不去抢；
 * - 关上时还给打开它的那个按钮。
 */
export function useDialogFocus(screen: string): RefObject<HTMLElement | null> {
  const box = useRef<HTMLElement>(null);
  /** 打开它的那个按钮。焦点已经在对话框里时不改（开发模式下组件会装两次，第二次看到的已经是对话框自己） */
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !box.current?.contains(active)) opener.current = active;
    return () => { focusBackTarget(document.activeElement, document.body, opener.current)?.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    if (box.current && !box.current.contains(document.activeElement)) box.current.focus({ preventScroll: true });
  }, [screen]);
  return box;
}
