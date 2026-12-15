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
  /** 这一格偏向哪边（涨 / 跌色），画成格子左边一道细色线；不给就是中性 */
  tone?: "up" | "down";
}

/**
 * 指标卡一排（全站的读数排都用它）：一格一张卡 —— 小号淡标签 + 大数字 + 可选的细线和次级读数；数字等宽。
 * 放不下自动折行。size="sm" 小一号（一排超过六格时）；放在面板 / 浮层里自动小一号、卡片垫高一层。样式在 index.css 的 .metric-cards。
 */
export function MetricStrip({ items, className, size, "aria-label": label }: { items: Metric[]; className?: string; size?: "sm" | "md"; "aria-label"?: string }) {
  return (
    <dl aria-label={label} data-size={size === "sm" ? "sm" : undefined} className={cn("metric-strip metric-cards", className)}>
      {items.map((m, i) => (
        <div key={m.key ?? i} className="metric-strip-cell" data-tone={m.tone}>
          <dt className="truncate" title={m.hint}>{m.label}</dt>
          <dd className="num truncate text-1">{m.value}</dd>
          {m.delta != null && <dd className="truncate text-caption">{m.delta}</dd>}
        </div>
      ))}
    </dl>
  );
}
