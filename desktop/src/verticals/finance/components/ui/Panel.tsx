import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { InPanelHead } from "./headSlot";
import { usePanelVariant, type PanelVariant } from "../../review/panelVariant";

export interface PanelProps {
  /** 面板标题，13px / 600 */
  title?: ReactNode;
  /** 标题旁的 ⓘ（<InfoButton>）：来源、口径、规则这类长说明放这里，不写成 meta 常驻。看板形态下外框留了「口径」位（headSlot）时画到外框标题旁 */
  info?: ReactNode;
  /** 标题旁的常驻标识（「模拟盘」这类必须一直看得见的短标）：字符串按统一的小标样式画，也可以给节点 */
  badge?: ReactNode;
  /** 标题右侧的次要元信息（日期、一句短状态），12px 三级文字；不要放长说明 */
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
export function Panel({ title, badge, info, meta, actions, dense, as: Tag = "section", id, className, bodyClassName, children, variant, ...rest }: PanelProps) {
  const board = usePanelVariant(variant) === "board";
  const mark = badge == null ? null : typeof badge === "string" ? <span className="panel-badge">{badge}</span> : badge;
  if (board) {
    return (
      <Tag id={id} aria-label={rest["aria-label"]} className="panel-board min-w-0">
        {(meta != null || actions != null || info != null || badge != null) && (
          <header className="panel-board-head flex min-h-7 items-center gap-2 pb-1">
            {mark}
            {info != null && <InPanelHead>{info}</InPanelHead>}
            {meta != null && <span className="min-w-0 truncate text-caption text-3">{meta}</span>}
            {actions != null && <div className="panel-actions ml-auto flex min-w-0 items-center gap-1">{actions}</div>}
          </header>
        )}
        <div className={bodyClassName}>{children}</div>
      </Tag>
    );
  }
  const head = title != null || meta != null || actions != null || info != null || badge != null;
  return (
    <Tag id={id} aria-label={rest["aria-label"]} className={cn("panel min-w-0", className)}>
      {head && (
        <header className="flex h-8 items-center gap-2 border-b border-line px-3">
          {title != null && <h3 className="min-w-0 truncate text-body font-semibold text-1">{title}</h3>}
          {mark}
          {info}
          {meta != null && <span className="min-w-0 truncate text-caption text-3">{meta}</span>}
          {actions != null && <div className="panel-actions ml-auto flex min-w-0 items-center gap-1">{actions}</div>}
        </header>
      )}
      <div className={cn(dense ? "" : "p-3", bodyClassName)}>{children}</div>
    </Tag>
  );
}
