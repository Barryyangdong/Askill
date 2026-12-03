import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { usePanelVariant, type PanelVariant } from "../../review/panelVariant";

export interface PanelProps {
  /** 面板标题，13px / 600 */
  title?: ReactNode;
  /** 标题右侧的次要元信息（日期、口径），12px 三级文字 */
  meta?: ReactNode;
  /** 头部右侧操作，只放图标按钮或小号文字按钮 */
  actions?: ReactNode;
  /** 紧凑：正文不加内边距（表格、图表贴边） */
  dense?: boolean;
  as?: "section" | "div" | "article";
  id?: string;
  className?: string;
  bodyClassName?: string;
  children?: ReactNode;
  "aria-label"?: string;
  /** feed = 信息流里的卡片（默认）；board = 看板格里的内容：外框和标题由格子画，这里只留元信息和正文 */
  variant?: PanelVariant;
}

/** 无描边面板：面板底色 + 6px 圆角，头部 32px。分隔靠底色明度和 1px 线，不用边框和阴影。 */
export function Panel({ title, meta, actions, dense, as: Tag = "section", id, className, bodyClassName, children, variant, ...rest }: PanelProps) {
  const board = usePanelVariant(variant) === "board";
  if (board) {
    return (
      <Tag id={id} aria-label={rest["aria-label"]} className="panel-board min-w-0">
        {(meta != null || actions != null) && (
          <header className="panel-board-head flex min-h-7 items-center gap-2 pb-1">
            {meta != null && <span className="min-w-0 truncate text-caption text-3">{meta}</span>}
            {actions != null && <div className="panel-actions ml-auto flex min-w-0 items-center gap-1">{actions}</div>}
          </header>
        )}
        <div className={bodyClassName}>{children}</div>
      </Tag>
    );
  }
  const head = title != null || meta != null || actions != null;
  return (
    <Tag id={id} aria-label={rest["aria-label"]} className={cn("panel min-w-0", className)}>
      {head && (
        <header className="flex h-8 items-center gap-2 border-b border-line px-3">
          {title != null && <h3 className="min-w-0 truncate text-body font-semibold text-1">{title}</h3>}
          {meta != null && <span className="min-w-0 truncate text-caption text-3">{meta}</span>}
          {actions != null && <div className="panel-actions ml-auto flex min-w-0 items-center gap-1">{actions}</div>}
        </header>
      )}
      <div className={cn(dense ? "" : "p-3", bodyClassName)}>{children}</div>
    </Tag>
  );
}
