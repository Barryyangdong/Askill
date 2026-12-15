/**
 * 状态芯片：一个 6px 状态点 + 一句不超过十来个字的状态（「已收盘 · 12-10 定格」「后台暂停中」「更新中」）。
 * 完整说明放 children：鼠标停一下或点开就在浮层里看到；点开的会留着，点外面或 Esc 才关。
 * 页面顶部原来常驻的整行状态文字都收成它 —— 信息不丢，只是从常驻变成点开可见。
 * 没有 children 时就是一个不可点的状态标记。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Floating, type FloatAlign } from "./Floating";

export type StatusTone = "live" | "idle" | "warn" | "accent";

export interface StatusChipProps {
  tone?: StatusTone;
  /** 状态点的颜色另给（顶栏数据灯用自己的状态色变量，如 "--live"） */
  dotVar?: string;
  /** 那一句状态 */
  text: ReactNode;
  /** 跟在后面的次要读数（时间），三级文字 + 等宽数字 */
  meta?: ReactNode;
  /** 读屏用的名字；不给就读 text */
  label?: string;
  /** 浮层的名字 */
  detailLabel?: string;
  align?: FloatAlign;
  /** 鼠标停一下就打开（默认）；详情要现取数据、内容很大时关掉，只认点击，这时可以给 title 当悬停的一句话 */
  hoverOpen?: boolean;
  title?: string;
  /** 一进来就打开（测试直接渲染详情用） */
  defaultOpen?: boolean;
  /** 浮层的宽度等样式 */
  detailClassName?: string;
  className?: string;
  /** 详情；函数形式只在打开时才调用（里面有要现取数据的内容时用） */
  children?: ReactNode | (() => ReactNode);
}

const HOVER_OPEN_MS = 300, HOVER_CLOSE_MS = 160;

export function StatusChip({ tone = "idle", dotVar, text, meta, label, detailLabel = "状态详情", align = "start", hoverOpen = true, title, defaultOpen = false, detailClassName, className, children }: StatusChipProps) {
  /** pinned = 点开的（留着）；hover = 鼠标停出来的（移开就收） */
  const [open, setOpen] = useState<false | "hover" | "pinned">(defaultOpen ? "pinned" : false);
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const hover = (on: boolean) => {
    if (!hoverOpen) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(now => (now === "pinned" ? now : on ? "hover" : false)), on ? HOVER_OPEN_MS : HOVER_CLOSE_MS);
  };
  const inner = <>
    <span className="status-dot" data-tone={tone} style={dotVar ? { background: `hsl(var(${dotVar}))` } : undefined} aria-hidden="true" />
    <span className="status-chip-text">{text}</span>
    {meta != null && <span className="status-chip-meta num">{meta}</span>}
  </>;
  if (children == null) return <span role="status" aria-label={label} data-tone={tone} className={cn("status-chip", className)}>{inner}</span>;
  return <>
    <button ref={anchor} type="button" data-tone={tone} className={cn("status-chip", className)} data-on={open ? "true" : undefined}
      aria-label={label} title={open ? undefined : title} aria-haspopup="dialog" aria-expanded={Boolean(open)}
      onClick={() => { window.clearTimeout(timer.current); setOpen(now => (now === "pinned" ? false : "pinned")); }}
      onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}>
      {inner}
    </button>
    {open && <Floating anchor={anchor} align={align} role="dialog" aria-label={detailLabel} className={cn("floating status-detail", detailClassName)}
      onDismiss={() => { setOpen(false); if (open === "pinned" && document.activeElement === document.body) anchor.current?.focus(); }}
      onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}>
      {typeof children === "function" ? children() : children}
    </Floating>}
  </>;
}
