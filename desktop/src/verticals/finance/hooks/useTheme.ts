import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";

import { storageGet, storageSet } from "@/lib/storage";

/**
 * 两套主题：墨（深色，默认）和纸（浅色）。顺序即切换面板里的显示顺序。
 * A 股约定：涨用红、跌用绿，两套主题都一样；错误用橙色，不和涨色撞。
 */
export const THEMES = [
  { id: "ink", label: "墨", hint: "深色，夜间看盘", swatch: ["#07080A", "#0D0F12", "#4C8DFF", "#F23645"] },
  { id: "paper", label: "纸", hint: "浅色，白天看盘", swatch: ["#F5F6F8", "#FFFFFF", "#2563EB", "#D92D3A"] },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

const KEY = "askill-theme";

/** 旧版四套主题的 id → 新主题。已保存的旧值读出来后自动改写成新值。 */
const LEGACY: Record<string, ThemeId> = { dark: "ink", original: "ink", light: "paper", tonghuashun: "paper" };

export function normalizeTheme(saved: string | null | undefined): ThemeId | null {
  if (!saved) return null;
  if (THEMES.some((t) => t.id === saved)) return saved as ThemeId;
  return LEGACY[saved] ?? null;
}

function readTheme(): ThemeId {
  // 老版本只存了 vr-theme（dark / light），沿用它
  return normalizeTheme(storageGet(KEY)) ?? normalizeTheme(storageGet("vr-theme")) ?? "ink";
}

// 全站一份：顶栏的主题菜单、命令面板的「切换主题」、外壳都读写同一个值
let current: ThemeId = typeof window === "undefined" ? "ink" : readTheme();
const listeners = new Set<() => void>();

function apply(theme: ThemeId) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const dark = theme === "ink";
  root.dataset.theme = theme;
  // 带 dark: 前缀的 Tailwind 样式（如 prose-invert）只在墨主题下生效
  root.classList.toggle("dark", dark);
  root.classList.toggle("light", !dark);
  storageSet(KEY, theme);
}

export function setThemeGlobal(next: ThemeId) {
  current = next;
  apply(next);
  listeners.forEach((l) => l());
}

/** 墨 ⇄ 纸 */
export const toggleTheme = () => setThemeGlobal(current === "ink" ? "paper" : "ink");

export function useTheme() {
  const theme = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => current, () => current);
  useLayoutEffect(() => { apply(theme); }, [theme]);
  const setTheme = useCallback((next: ThemeId) => setThemeGlobal(next), []);
  return { theme, setTheme };
}
