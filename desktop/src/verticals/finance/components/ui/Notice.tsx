import type { ReactNode } from "react";
import { CircleAlert, TriangleAlert } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * 行内提示：图标 + 一句话。替代文案里的 ⚠️ / 🔴 emoji。
 * warn = 警告色三角；error = 错误橙圆圈（错误必须配图标）。文字本身用次文字色，图标带状态色。
 */
export function Notice({ tone = "warn", children, className, as: Tag = "p", role }: {
  tone?: "warn" | "error"; children: ReactNode; className?: string; as?: "p" | "span" | "div"; role?: string;
}) {
  const Icon = tone === "error" ? CircleAlert : TriangleAlert;
  return (
    <Tag role={role} className={cn("flex items-start gap-1.5", className)}>
      <Icon className={cn("mt-[3px] h-3 w-3 shrink-0", tone === "error" ? "text-error" : "text-warn")} strokeWidth={1.75} aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </Tag>
  );
}
