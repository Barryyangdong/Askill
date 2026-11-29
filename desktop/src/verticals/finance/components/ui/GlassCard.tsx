import { type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface Props {
  children: ReactNode;
  className?: string;
  glow?: boolean;
  onClick?: () => void;
}

// 保留公共组件名；视觉是无描边面板：面板底色 + 6px 圆角，不加边框和阴影（index.css .glass）。新代码请用 <Panel>。
export function GlassCard({ children, className, glow, onClick }: Props) {
  return (
    <div
      onClick={onClick}
      className={cn(
        "glass p-3",
        glow && "glass-glow",
        onClick && "cursor-pointer transition-colors hover:bg-layer",
        className,
      )}
    >
      {children}
    </div>
  );
}
