/** 滚动到位的数字：数值变了（换日、数据到达）从旧值滚到新值；遵守 prefers-reduced-motion。格式和 Num 同一套。 */
import { useEffect, useRef, useState } from "react";
import { formatNum, TONE_TEXT, toneOf } from "@/components/ui/numFormat";
import { cn } from "@/lib/utils";

const DURATION = 420;
const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function RollNum({ value, digits = 0, signed, unit, colorBy = "none", className }: {
  value: number | null | undefined; digits?: number; signed?: boolean; unit?: string;
  colorBy?: "sign" | "up" | "down" | "none"; className?: string;
}) {
  const target = typeof value === "number" && Number.isFinite(value) ? value : null;
  const [shown, setShown] = useState<number | null>(target);
  const from = useRef<number | null>(target);
  useEffect(() => {
    if (target == null || from.current == null || from.current === target || reduced()) { from.current = target; setShown(target); return; }
    const start = from.current, t0 = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / DURATION);
      const eased = 1 - Math.pow(1 - k, 3);
      const v = start + (target - start) * eased;
      from.current = v;
      setShown(k >= 1 ? target : v);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  const tone = colorBy === "sign" ? toneOf(target, 0, digits) : colorBy === "up" ? "up" : colorBy === "down" ? "down" : "none";
  return <span className={cn("num", target == null ? "text-flat" : TONE_TEXT[tone], className)}>{formatNum(shown, { digits, signed, unit })}</span>;
}
