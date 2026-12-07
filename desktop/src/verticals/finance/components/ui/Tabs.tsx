import { useRef, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { useSwitch } from "@/lib/useSwitch";

export interface TabOption<T extends string> {
  key: T;
  label: ReactNode;
  /** 右侧小号计数等 */
  badge?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps<T extends string> {
  /** nav = 页面视图（下划线指示）；segment = 2–4 个互斥视图（浅底块）；chip = 筛选 */
  variant?: "nav" | "segment" | "chip";
  value: T;
  options: TabOption<T>[];
  onChange: (key: T) => void;
  /** 无障碍名称 */
  label: string;
  /** 紧凑尺寸（segment / chip 24px，否则 28px） */
  size?: "sm" | "md";
  className?: string;
}

/**
 * 全站只有三种 Tab 形态。不换行，放不下横向滚动；左右方向键切换，Home / End 到头尾。
 * 禁止 nav 嵌套 nav。
 */
export function Tabs<T extends string>({ variant = "segment", value: current, options, onChange: commit, label, size = "md", className }: TabsProps<T>) {
  const ref = useRef<HTMLDivElement>(null);
  // 点了页签马上换，新内容在后台渲染、界面不冻住（lib/useSwitch.ts）
  const { shown: value, change: onChange } = useSwitch(current, commit);
  const enabled = options.filter((o) => !o.disabled);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(e)) return;
    const i = enabled.findIndex((o) => o.key === value);
    const next = e.key === "ArrowRight" ? enabled[(i + 1) % enabled.length]
      : e.key === "ArrowLeft" ? enabled[(i - 1 + enabled.length) % enabled.length]
      : e.key === "Home" ? enabled[0] : e.key === "End" ? enabled.at(-1) : undefined;
    if (!next) return;
    e.preventDefault();
    onChange(next.key);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(next.key)}"]`)?.focus());
  };
  const h = size === "sm" ? "h-6" : "h-7";
  return (
    <div ref={ref} role="tablist" aria-label={label} onKeyDown={onKey}
      className={cn(
        "flex max-w-full items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        variant === "nav" && "gap-1 border-b border-line",
        variant === "segment" && "inline-flex gap-0.5 rounded bg-layer p-0.5",
        variant === "chip" && "gap-1",
        className,
      )}>
      {options.map((o) => {
        const active = o.key === value;
        return (
          <button key={o.key} type="button" role="tab" data-key={o.key} aria-selected={active} tabIndex={active ? 0 : -1}
            disabled={o.disabled} onClick={() => onChange(o.key)}
            className={cn(
              "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap transition-colors disabled:text-4",
              variant === "nav" && cn("px-2.5 py-2 text-body", active
                ? "font-medium text-1 after:absolute after:inset-x-2.5 after:-bottom-px after:h-0.5 after:bg-accent"
                : "text-2 hover:text-1"),
              variant === "segment" && cn(h, "rounded-[3px] px-2.5 text-caption", active ? "bg-selected font-medium text-1" : "text-2 hover:text-1"),
              variant === "chip" && cn(h, "rounded border px-2 text-caption", active
                ? "border-accent/60 bg-accent/10 text-1"
                : "border-line-strong text-2 hover:bg-layer hover:text-1"),
            )}>
            {o.label}{o.badge != null && <span className="num text-micro text-3">{o.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}
