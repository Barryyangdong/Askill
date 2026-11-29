// 兼容层：老代码里的 useDarkMode 仍可用，实际走 useTheme（墨 = 深色，纸 = 浅色）。
import { useTheme } from "./useTheme";

export function useDarkMode() {
  const { theme, setTheme } = useTheme();
  const dark = theme === "ink";
  const toggle = () => setTheme(dark ? "paper" : "ink");
  return { dark, toggle };
}
