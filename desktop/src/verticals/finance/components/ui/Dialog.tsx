/**
 * 对话框：全站一套外壳 —— 遮罩、10px 圆角的浮层、标题栏（标题 + 关闭）、正文、底部按钮靠右排（主按钮最右）。
 * 只管长相和点遮罩关闭；Esc、焦点、要不要挂到 body 由调用方按自己的情况做（有的弹层处理中不许关）。
 * 不想用组件的老弹层，直接套 .dialog-backdrop / .dialog / .dialog-head / .dialog-title / .dialog-close / .dialog-body / .dialog-foot 这几个类也是同一个样子。
 */
import { forwardRef, type FormEventHandler, type ReactNode, type Ref } from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

export interface DialogProps {
  /** 标题栏里的标题；不给就没有标题栏（这时必须给 label） */
  title?: ReactNode;
  /** 读屏的名字；有 title 时默认用标题 */
  label?: string;
  /** 给了就在标题栏右边画关闭按钮，点遮罩也叫它（处理中不许关时传 undefined 或 dismissOnBackdrop={false}） */
  onClose?: () => void;
  dismissOnBackdrop?: boolean;
  /** 底部按钮：次要在左、主按钮在最右 */
  footer?: ReactNode;
  /** 最大宽度（像素），默认 440 */
  width?: number;
  /** center = 居中（默认）；top = 靠上（搜索、速查这类） */
  place?: "center" | "top";
  /** 整个对话框是一个表单时给 onSubmit：外壳画成 form，底部的提交按钮能直接提交 */
  onSubmit?: FormEventHandler<HTMLFormElement>;
  /** 遮罩的类名（要盖过别的浮层时给 z-[200]） */
  backdropClassName?: string;
  className?: string;
  bodyClassName?: string;
  id?: string;
  children?: ReactNode;
}

export const Dialog = forwardRef<HTMLElement, DialogProps>(function Dialog(
  { title, label, onClose, dismissOnBackdrop = true, footer, width, place = "center", onSubmit, backdropClassName, className, bodyClassName, id, children }, ref,
) {
  const titleId = id ? `${id}-title` : undefined;
  const shared = {
    role: "dialog", "aria-modal": true,
    "aria-label": title != null && titleId ? undefined : label ?? (typeof title === "string" ? title : undefined),
    "aria-labelledby": title != null && titleId ? titleId : undefined,
    tabIndex: -1, id,
    className: cn("dialog", className), style: width ? { maxWidth: width } : undefined,
  } as const;
  const inner = <>
    {title != null && <div className="dialog-head">
      <h2 id={titleId} className="dialog-title">{title}</h2>
      {onClose && <button type="button" onClick={onClose} aria-label="关闭" className="dialog-close"><X aria-hidden="true" /></button>}
    </div>}
    <div className={cn("dialog-body", bodyClassName)}>{children}</div>
    {footer != null && <div className="dialog-foot">{footer}</div>}
  </>;
  return (
    <div className={cn("dialog-backdrop", backdropClassName)} data-place={place === "top" ? "top" : undefined} data-overlay-open
      onMouseDown={(e) => { if (dismissOnBackdrop && onClose && e.target === e.currentTarget) onClose(); }}>
      {onSubmit
        ? <form ref={ref as Ref<HTMLFormElement>} {...shared} onSubmit={onSubmit} noValidate>{inner}</form>
        : <div ref={ref as Ref<HTMLDivElement>} {...shared}>{inner}</div>}
    </div>
  );
});
