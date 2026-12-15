/**
 * 工具栏：一排同高（28px）的控件。组内间距 2px，组与组之间一条 16px 高的细竖线。
 * 页头右侧、顶栏右侧、面板头都用这一套，不再各写各的 flex + gap。
 */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function Toolbar({ label, className, children }: {
  /** 读屏用的名字（「盯盘工具」）；不给就只是一组排版，不声明成 toolbar */
  label?: string; className?: string; children: ReactNode;
}) {
  return <div role={label ? "toolbar" : undefined} aria-label={label} className={cn("toolbar", className)}>{children}</div>;
}

/** 一组相关的控件；相邻两组之间自动画分隔线 */
export function ToolbarGroup({ label, className, children }: { label?: string; className?: string; children: ReactNode }) {
  return <div role={label ? "group" : undefined} aria-label={label} className={cn("toolbar-group", className)}>{children}</div>;
}

/** 手动放一条分隔线（不分组时用） */
export function ToolbarSeparator() {
  return <span className="toolbar-sep" role="separator" aria-orientation="vertical" />;
}
