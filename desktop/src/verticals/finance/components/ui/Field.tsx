import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

import { cn } from "@/lib/utils";

/**
 * 表单控件的外观只有这一份：4px 圆角、1px 描边、三级底色，聚焦时描边换强调色，没有阴影和光晕。
 * md = 32px（表单里的默认）；sm = 28px（工具条、表格行里的紧凑控件）；area = 多行文本框。
 * 页面里要直接拼 className 时用 fieldClass()，不要再各自抄一串类名。
 */
export type FieldSize = "sm" | "md" | "area";

const BASE = "rounded border border-line-strong bg-3 text-1 outline-none placeholder:text-3 focus:border-accent disabled:cursor-not-allowed disabled:opacity-50";
const SIZE: Record<FieldSize, string> = {
  md: "h-8 px-2.5 text-body",
  sm: "h-7 px-2 text-caption",
  area: "min-h-16 px-2.5 py-1.5 text-body",
};

/** 控件的类名；block = 占满一行（w-full） */
export function fieldClass(size: FieldSize = "md", opts: { block?: boolean; className?: string } = {}): string {
  return cn(BASE, SIZE[size], opts.block && "w-full", opts.className);
}

type Sized = { size?: Exclude<FieldSize, "area">; block?: boolean };

export const Input = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & Sized>(function Input(
  { size = "md", block, className, ...rest }, ref,
) {
  return <input ref={ref} {...rest} className={fieldClass(size, { block, className })} />;
});

export const Select = forwardRef<HTMLSelectElement, Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> & Sized>(function Select(
  { size = "md", block, className, ...rest }, ref,
) {
  return <select ref={ref} {...rest} className={fieldClass(size, { block, className })} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { block?: boolean }>(function Textarea(
  { block = true, className, ...rest }, ref,
) {
  return <textarea ref={ref} {...rest} className={fieldClass("area", { block, className })} />;
});

/**
 * 带标签的一项：标签在上（12px 二级文字），控件在中，说明 / 出错在下。
 * children 是函数时拿到控件该用的 id 和 aria-describedby，标签和说明就能对上控件。
 */
export function Field({ label, hint, error, className, children }: {
  label: ReactNode;
  hint?: ReactNode;
  /** 出错说明：写在控件下面，替换 hint */
  error?: ReactNode;
  className?: string;
  children: ReactNode | ((a11y: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => ReactNode);
}) {
  const id = useId();
  const noteId = `${id}-note`;
  const note = error ?? hint;
  const a11y = { id, "aria-describedby": note != null ? noteId : undefined, "aria-invalid": error != null ? true : undefined };
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label htmlFor={id} className="text-caption text-2">{label}</label>
      {typeof children === "function" ? children(a11y) : children}
      {note != null && <p id={noteId} className={cn("text-caption", error != null ? "text-error" : "text-3")}>{note}</p>}
    </div>
  );
}
