import { type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Toolbar } from "./Toolbar";

interface Props {
  /** 标题：一般是一句话；也可以给节点（标题里带代码、徽标） */
  title: ReactNode;
  /** 整个标题位自己画（个股页的「名称 + 代码 + 现价」、选手页的比赛选择器）：给了就不画 h1，title 只当读屏标题（sr-only） */
  heading?: ReactNode;
  subtitle?: string;
  description?: string;
  /** 标题旁的 ⓘ（<InfoButton>）：口径、来源这类长说明放这里，不写成常驻文字 */
  info?: ReactNode;
  /** 标题旁的状态（<StatusChip>）：一句短状态，详情点开看 */
  status?: ReactNode;
  /** 右侧操作：放 <ToolbarGroup> / <IconButton> / <OverflowMenu>，由这里包成一条工具栏 */
  actions?: ReactNode;
  /** 工具栏的读屏名字（「盯盘工具」） */
  actionsLabel?: string;
  /** 工具栏另加的类名（页面自己的窄屏规则） */
  actionsClassName?: string;
  className?: string;
  /** 标题那一行另加的类名 */
  titleClassName?: string;
}

/**
 * 页头：左边标题（旁边可带状态芯片和 ⓘ），右边一条工具栏。
 * 窄屏策略（index.css 的 @container page-header）：页头放不下时，工具栏里带字的图标按钮自动收成方形图标（名字仍在悬停提示里），
 * 主按钮最后才收；某个按钮一定要留字就给它 data-keep-label。再多的低频操作请放 OverflowMenu。
 * 说明文字最多一行（超出截断，悬停看全文）；更长的口径说明由调用方放进 info。
 */
export function PageHeader({ title, heading, subtitle, description, info, status, actions, actionsLabel, actionsClassName, className, titleClassName }: Props) {
  const note = [description, subtitle].filter(Boolean).join(" ");
  return (
    <header className={cn("page-header", className)}>
      <div className="page-header-main">
        <div className={cn("page-header-title", titleClassName)}>
          {heading != null ? <><h1 className="sr-only">{title}</h1>{heading}</> : <h1 className="workspace-title">{title}</h1>}
          {status}
          {info}
        </div>
        {note && <p className="page-description" title={note}>{note}</p>}
      </div>
      {actions && <Toolbar label={actionsLabel} className={cn("page-header-actions", actionsClassName)}>{actions}</Toolbar>}
    </header>
  );
}
