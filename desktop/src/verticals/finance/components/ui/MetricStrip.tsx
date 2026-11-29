import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface Metric {
  key?: string;
  /** 11px 标签 */
  label: ReactNode;
  /** 22px 数值，建议传 <Num> */
  value: ReactNode;
  /** 12px 变化量 / 补充，建议传 <Delta> 或短文字 */
  delta?: ReactNode;
  /** 标签悬停说明（口径） */
  hint?: string;
}

/** 指标带：一行多格，格间 1px 竖线分隔；每格 = 11px 标签 + 22px 数值 + 12px 变化量。窄屏自动折成 2 列。 */
export function MetricStrip({ items, className, "aria-label": label }: { items: Metric[]; className?: string; "aria-label"?: string }) {
  return (
    <dl aria-label={label} className={cn("panel metric-strip", className)}>
      {items.map((m, i) => (
        <div key={m.key ?? i} className="metric-strip-cell">
          <dt className="truncate text-micro text-2" title={m.hint}>{m.label}</dt>
          <dd className="mt-1 truncate text-metric font-semibold text-1">{m.value}</dd>
          {m.delta != null && <dd className="mt-0.5 truncate text-caption text-2">{m.delta}</dd>}
        </div>
      ))}
    </dl>
  );
}
