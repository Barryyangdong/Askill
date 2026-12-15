/**
 * 工具栏按钮：全站同一个尺寸和状态 —— 高 28px、图标 16px（线宽 1.6）、4px 圆角、没有描边；
 * 悬停 / 按下铺一层淡底，选中（pressed / active / 菜单开着）底色更实、文字提到主色。
 * 必须给 label：它是读屏的名字，也是悬停提示的第一行。快捷键（shortcut）只出现在悬停提示里，不常驻在栏上。
 * 只有图标时是 28×28 的方块；带 children 时图标后面跟文字（「回放」「封盘」这类要一眼认出的主操作）。
 * 给 to 就画成站内链接（顶栏的任务、提醒）。
 */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode, type Ref } from "react";
import { Link } from "react-router-dom";

import { cn } from "@/lib/utils";
import type { FloatAlign } from "./Floating";
import { Tooltip } from "./Tooltip";

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "title"> {
  /** 名字：aria-label + 悬停提示 */
  label: string;
  /** 图标（lucide），尺寸和线宽由样式统一定 */
  icon: ReactNode;
  /** 快捷键（formatCombo 的写法），只在悬停提示里出现 */
  shortcut?: string;
  /** 悬停提示第二行的说明 */
  hint?: ReactNode;
  /** 开关型按钮的状态（写成 aria-pressed） */
  pressed?: boolean;
  /** 高亮但不是开关（弹层开着、当前页） */
  active?: boolean;
  /** 正在处理：图标转动、aria-busy；不自动禁用，要禁用自己传 disabled */
  busy?: boolean;
  /** 主按钮：实心主色 + 图标 + 文字。每个页头最多一个，放最右 */
  primary?: boolean;
  /** 右上角的状态点 */
  dot?: "accent" | "warn" | "live";
  /** 站内链接地址；给了就不是 button */
  to?: string;
  tooltipAlign?: FloatAlign;
  /** 不出悬停提示（自己的浮层开着时） */
  noTooltip?: boolean;
  /** 一进来就显示提示（测试用） */
  tooltipOpen?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement | HTMLAnchorElement, IconButtonProps>(function IconButton(
  { label, icon, shortcut, hint, pressed, active, busy, primary, dot, to, tooltipAlign, noTooltip, tooltipOpen, className, children, type = "button", ...rest }, ref,
) {
  const labelled = children != null && children !== false;
  const cls = cn("icon-btn", className);
  const inner = <>
    <span className="icon-btn-glyph" data-busy={busy || undefined} aria-hidden="true">{icon}</span>
    {labelled && <span className="icon-btn-text">{children}</span>}
    {dot && <span className="icon-btn-dot" data-tone={dot} aria-hidden="true" />}
  </>;
  const shared = { "aria-label": label, "data-labelled": labelled || undefined, "data-on": active || pressed || undefined, "data-primary": primary || undefined, className: cls };
  return (
    <Tooltip label={label} shortcut={shortcut} hint={hint} align={tooltipAlign} disabled={noTooltip} defaultOpen={tooltipOpen}>
      {to != null
        ? <Link ref={ref as Ref<HTMLAnchorElement>} to={to} {...shared} aria-current={active ? "page" : undefined}>{inner}</Link>
        : <button ref={ref as Ref<HTMLButtonElement>} type={type} {...rest} {...shared} aria-pressed={pressed} aria-busy={busy || undefined}>{inner}</button>}
    </Tooltip>
  );
});
