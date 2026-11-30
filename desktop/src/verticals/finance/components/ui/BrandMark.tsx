import { cn } from "@/lib/utils";

/**
 * 短线王标志：「王」字三横，竖画是一根阳线 K 线（上下影线 + 实体）。
 * 横画用当前文字色（随墨 / 纸主题变），K 线用涨色。横画在影线和实体两侧各留一道缝，不压线。
 * 网页图标是同一几何加深色底：public/brand-mark.svg、lib/askill-logo.png。
 */
const INK: [number, number, number][] = [
  [8.5, 6.9, 5.85], [17.65, 6.9, 5.85],
  [10, 14.65, 2.95], [19.05, 14.65, 2.95],
  [5.5, 22.4, 8.85], [17.65, 22.4, 8.85],
];

export function BrandMark({ className, size = 24 }: { className?: string; size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" focusable="false" className={cn("shrink-0 text-1", className)}>
      {INK.map(([x, y, w]) => <rect key={`${x}-${y}`} x={x} y={y} width={w} height={2.7} rx={0.4} fill="currentColor" />)}
      <rect x={15.2} y={4} width={1.6} height={24} rx={0.5} fill="hsl(var(--up))" />
      <rect x={13.8} y={9.6} width={4.4} height={12.8} rx={0.6} fill="hsl(var(--up))" />
    </svg>
  );
}
