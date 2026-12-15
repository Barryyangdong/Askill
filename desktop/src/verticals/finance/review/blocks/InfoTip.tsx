import type { ReactNode } from "react";

import type { FloatAlign } from "@/components/ui/Floating";
import { InfoButton } from "@/components/ui/InfoButton";
import { cn } from "@/lib/utils";

/**
 * 标题旁的 ⓘ：口径、来源、规则这类「想看才看」的说明。就是 components/ui/InfoButton，
 * 只是说明文字默认另外常驻在隐藏的描述节点里（aria-describedby），老调用处的写法不用改。
 * detail = 只在打开的浮层里才有的长文。新代码直接用 InfoButton。
 */
export function InfoTip({ children, detail, label = "口径", align = "start", className }: { children?: ReactNode; detail?: ReactNode; label?: string; align?: FloatAlign; className?: string }) {
  return <span className={cn("info-tip inline-flex align-middle", className)}><InfoButton label={label} align={align} described detail={detail}>{children}</InfoButton></span>;
}
