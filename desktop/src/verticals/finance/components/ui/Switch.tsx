import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 开关：role="switch" + aria-checked。22×12 的方角轨道，开着时轨道描边换强调色、滑块走到右边；没有阴影和光晕。
 * 有 children 时它就是看得见的标签（「只看变化」）；没有时必须给 label（读屏用的名字）。
 * 样式在 index.css 的 .switch（全站一份）。
 */
export function Switch({ on, onChange, label, disabled, title, className, children }: {
  on: boolean;
  onChange: (next: boolean) => void;
  /** 读屏用的名字；有 children 时可以不写 */
  label?: string;
  disabled?: boolean;
  title?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={children == null ? label : undefined} title={title}
      disabled={disabled} onClick={() => onChange(!on)} className={cn("switch", children == null && "switch-bare", className)}>
      <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
      {children}
    </button>
  );
}
