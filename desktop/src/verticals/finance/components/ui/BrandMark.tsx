import { cn } from "@/lib/utils";

/**
 * 短线王标志：字母 K，既是 K 线的 K，也是 King 的 K。
 * 竖画是一根 K 线（实体 + 上下影线），用当前文字色（随墨 / 纸主题变）；两臂是一个折角，用涨色，端头和实体上下切齐。
 * 网页图标是同一几何加深色底：public/brand-mark.svg、lib/askill-logo.png；512 像素原图在 assets/askill/。
 */
export function BrandMark({ className, size = 24 }: { className?: string; size?: number }) {
  return (
    <svg viewBox="67 56 400 400" width={size} height={size} aria-hidden="true" focusable="false" className={cn("shrink-0 text-1", className)}>
      <rect x={132} y={72} width={12} height={368} fill="currentColor" />
      <rect x={108} y={124} width={60} height={264} fill="currentColor" />
      <polygon points="323,124 405,124 273,256 405,388 323,388 191,256" fill="hsl(var(--up))" />
    </svg>
  );
}
