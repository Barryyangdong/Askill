import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary = 主操作（强调色实底，每屏 ≤1）；secondary = 描边；ghost = 无底；danger = 删除等破坏性操作（错误橙） */
  variant?: "primary" | "secondary" | "ghost" | "danger";
  /** sm = 28px 紧凑；md = 32px 默认 */
  size?: "sm" | "md";
  /** 左侧图标（lucide，14px） */
  icon?: ReactNode;
}

const VARIANT = {
  primary: "bg-accent text-white hover:bg-accent/90",
  secondary: "border border-line-strong bg-transparent text-1 hover:bg-layer",
  ghost: "text-2 hover:bg-layer hover:text-1",
  danger: "border border-error/50 text-error hover:bg-error/10",
} as const;

/** 按钮：4px 圆角，高 28 / 32，无阴影无渐变 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", icon, className, children, type = "button", ...rest }, ref,
) {
  return (
    <button ref={ref} type={type} {...rest}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:shrink-0",
        size === "sm" ? "h-7 px-2 text-caption" : "h-8 px-3 text-body",
        VARIANT[variant],
        className,
      )}>
      {icon}{children}
    </button>
  );
});
