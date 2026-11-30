import { useEffect, useMemo, useState } from "react";

import type { ChartPalette } from "@/lib/backtestView";

/** CSS 里的颜色令牌是 `215 15% 55%` 这种裸 HSL；ECharts 认带逗号的 `hsl()`。 */
function token(style: CSSStyleDeclaration | null, name: string, fallback: string, alpha?: number): string {
  const raw = style?.getPropertyValue(name).trim() ?? "";
  const parts = raw.split(/\s+/);
  if (parts.length !== 3) return fallback;
  return alpha === undefined ? `hsl(${parts.join(", ")})` : `hsla(${parts.join(", ")}, ${alpha})`;
}

export function readPalette(): ChartPalette {
  // 没有页面时（界面测试在 Node 里渲染）一律用下面的兜底色
  const s = typeof document === "undefined" ? null : getComputedStyle(document.documentElement);
  return {
    text: token(s, "--text-3", "#646C78"),
    grid: token(s, "--line", "#1C2027"),
    axis: token(s, "--line-strong", "#2A2F38"),
    strong: token(s, "--text-1", "#E8EAED"),
    // 主序列用主文字色，不再用品牌蓝（规范：系列色 白 / 琥珀 / 蓝 / 灰，红绿只表示涨跌）
    primary: token(s, "--text-1", "#E8EAED"),
    benchmark: token(s, "--warn", "#F5A524"),
    rise: token(s, "--up", "#F23645"),
    fall: token(s, "--down", "#12B76A"),
    neutral: token(s, "--bg-2", "#14171C"),
    tooltipBg: token(s, "--bg-2", "#14171C"),
    tooltipText: token(s, "--text-1", "#E8EAED"),
  };
}

/**
 * 主题切换改的是 <html> 的 data-theme（以及 dark / light 类名）；图表配置要跟着重算。
 * 只监听 class 会漏掉同为深色（或同为浅色）的主题之间的切换 —— class 不变、data-theme 变了。
 */
export function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const mo = new MutationObserver(() => setVersion((v) => v + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    return () => mo.disconnect();
  }, []);
  return version;
}

export function usePalette(): ChartPalette {
  const version = useThemeVersion();
  return useMemo(readPalette, [version]);
}
