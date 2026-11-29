import type { ClassValue } from "clsx";

import { cn as coreCn } from "../../../core/lib/cn";

/** 和 Core 共用同一份 tailwind-merge 配置（认识 8 级字号和 text-1~4 等 token 类） */
export function cn(...inputs: ClassValue[]) {
  return coreCn(...inputs);
}
