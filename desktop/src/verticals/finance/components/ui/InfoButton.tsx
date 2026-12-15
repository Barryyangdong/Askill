/**
 * ⓘ 说明：口径、来源、规则这类「想看才看」的长说明，从页面上的常驻文字收进这个按钮。
 * 鼠标停一下或点开看浮层；键盘 Tab 到它按 Enter 打开，Esc 关。
 * described：说明文字另外常驻在一个隐藏的描述节点里（aria-describedby）—— 读屏不用打开浮层就能读到，页面里也一直查得到这段口径。
 * detail：只在打开的浮层里才有的长文（整段计算口径），排在 children 后面，不进描述节点。
 * 浮层挂在 body 上，不会被面板的裁剪 / 滚动容器切掉。review/blocks/InfoTip 是它的薄封装（described 默认开）。
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Info } from "lucide-react";

import { cn } from "@/lib/utils";
import { Floating, type FloatAlign } from "./Floating";

export function InfoButton({ label = "说明", align = "start", dot, defaultOpen = false, className, described = false, detail, children }: {
  /** 读屏的名字和浮层的名字（「数据来源与口径」） */
  label?: string;
  align?: FloatAlign;
  /** 右上角的提示点（有数据提示时） */
  dot?: "warn" | "accent";
  defaultOpen?: boolean;
  className?: string;
  /** 把 children 另外常驻成隐藏的无障碍描述 */
  described?: boolean;
  /** 只在浮层里出现的长文，排在 children 后面 */
  detail?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  const describe = described && children != null && children !== false && children !== "";
  const [open, setOpen] = useState<false | "hover" | "pinned">(defaultOpen ? "pinned" : false);
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const hover = (on: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(now => (now === "pinned" ? now : on ? "hover" : false)), on ? 300 : 160);
  };
  return <>
    <button ref={anchor} type="button" aria-label={label} aria-describedby={describe ? id : undefined} aria-haspopup="dialog" aria-expanded={Boolean(open)} data-on={open ? "true" : undefined} data-no-drag
      className={cn("info-btn", className)}
      onClick={event => { event.preventDefault(); event.stopPropagation(); window.clearTimeout(timer.current); setOpen(now => (now === "pinned" ? false : "pinned")); }}
      onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}>
      <Info aria-hidden="true" />
      {dot && <span className="icon-btn-dot" data-tone={dot} aria-hidden="true" />}
    </button>
    {describe && <span id={id} hidden>{children}</span>}
    {open && <Floating anchor={anchor} align={align} role="dialog" aria-label={label} className="floating info-detail"
      onDismiss={() => setOpen(false)} onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}>
      {children}{detail}
    </Floating>}
  </>;
}
