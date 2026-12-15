/**
 * 悬停提示：深色小浮层，一句名字 + 可选的快捷键（「沉浸式 ⇧F」），可再带一行说明。
 * 鼠标停约 300ms 出现，移开就收；键盘聚焦（Tab 过来）立刻出现；按下、Esc 收起。
 * 快捷键只在这里出现，不常驻在工具栏上。提示本身不接鼠标、不抢焦点。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { Floating, type FloatAlign } from "./Floating";

export const TOOLTIP_DELAY_MS = 300;

export interface TooltipProps {
  /** 名字（一句话） */
  label: ReactNode;
  /** 快捷键，用 formatCombo 的写法（⇧F、⌘K） */
  shortcut?: string;
  /** 第二行的说明（可以稍长） */
  hint?: ReactNode;
  align?: FloatAlign;
  /** 不出提示（菜单开着的时候） */
  disabled?: boolean;
  /** 一进来就显示（测试直接渲染用） */
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}

export function TooltipCard({ label, shortcut, hint }: Pick<TooltipProps, "label" | "shortcut" | "hint">) {
  return <>
    <span className="tooltip-line"><span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}</span>
    {hint && <span className="tooltip-hint">{hint}</span>}
  </>;
}

export function Tooltip({ label, shortcut, hint, align = "center", disabled = false, defaultOpen = false, className, children }: TooltipProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(defaultOpen);
  const timer = useRef(0);
  const hide = () => { window.clearTimeout(timer.current); setOpen(false); };
  const later = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(true), TOOLTIP_DELAY_MS); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (!isImeComposing(e) && e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [open]);
  return (
    <span ref={anchor} className={cn("tooltip-anchor", className)}
      onMouseEnter={later} onMouseLeave={hide} onPointerDown={hide}
      onFocus={e => { if (e.target instanceof HTMLElement && e.target.matches(":focus-visible")) setOpen(true); }} onBlur={hide}>
      {children}
      {open && !disabled && <Floating anchor={anchor} align={align} role="tooltip" className="tooltip"><TooltipCard label={label} shortcut={shortcut} hint={hint} /></Floating>}
    </span>
  );
}
