import { cn } from "@/lib/utils";

export type MarketBadgeKind = "limitUp" | "limitDown" | "broken" | "board" | "first";

export interface MarketBadgeProps {
  kind: MarketBadgeKind;
  /** kind="board" 时的连板数：1 = 首板，≥2 = N板 */
  n?: number | null;
  /** 覆盖默认文字 */
  children?: React.ReactNode;
  className?: string;
  title?: string;
}

const LABEL: Record<MarketBadgeKind, string> = { limitUp: "涨停", limitDown: "跌停", broken: "炸板", board: "板", first: "首板" };

/**
 * 涨停 / 跌停 / 炸板 / N板 徽章。2px 圆角，高 16px，11px 字：
 * 涨停、≥2 板 = 涨停实底白字；跌停 = 跌停实底白字；炸板 = 警告色描边；首板 = 控件描边。
 */
export function MarketBadge({ kind, n, children, className, title }: MarketBadgeProps) {
  const board = kind === "board" ? (n ?? 1) : null;
  const first = kind === "first" || board === 1;
  const text = children ?? (board != null && board >= 2 ? `${board}板` : first ? "首板" : LABEL[kind]);
  const tone = kind === "limitDown" ? "bg-down-strong text-white"
    : kind === "broken" ? "border border-warn/70 text-warn"
    : first ? "border border-line-strong text-2"
    : "bg-up-strong text-white";
  return (
    <span title={title} className={cn("num inline-flex h-4 shrink-0 items-center rounded-xs px-1 text-micro font-medium leading-none", tone, className)}>
      {text}
    </span>
  );
}
