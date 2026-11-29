import { Info } from "lucide-react";
import { useId, type ReactNode } from "react";

/** 标题旁的 ⓘ：悬停 / 键盘聚焦时出口径说明卡（浮层，唯一可以有阴影的地方） */
export function InfoTip({ children, label = "口径" }: { children: ReactNode; label?: string }) {
  const id = useId();
  return (
    <span className="info-tip relative inline-flex align-middle">
      <button type="button" aria-label={label} aria-describedby={id} className="inline-flex h-5 w-5 items-center justify-center rounded text-3 hover:text-1 focus-visible:text-1">
        <Info className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
      </button>
      <span id={id} role="tooltip" className="info-tip-card floating">{children}</span>
    </span>
  );
}
