/**
 * Core 自己的 classnames 合并。
 *
 * 🔴 不能 import 垂类里的 `@/lib/utils` —— Core 不许依赖垂类（前端边界棘轮会红）。
 *    垂类那份反过来用这里导出的 merge，两边行为一致。
 *
 * tailwind-merge 默认不认识设计 token 的自定义类：`text-micro` 会被当成文字色，
 * 和 `text-2` 合并时把字号吞掉。这里把 8 级字号和 text-1~4 / bg-0~3 登记进对应分组。
 */
import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

export const merge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["micro", "caption", "body", "title", "page", "metric", "hero", "2xs"] }],
      "text-color": [{ text: ["1", "2", "3", "4", "up", "down", "flat", "warn", "error", "live"] }],
      "bg-color": [{ bg: ["0", "1", "2", "3", "canvas", "panel", "layer", "selected"] }],
      shadow: [{ shadow: ["float"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
