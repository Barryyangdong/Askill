/**
 * 下拉菜单：一个工具栏按钮 + 贴着它弹出的菜单。低频操作收在「更多」（OverflowMenu）里，别的入口（显示设置）用 MenuButton 换图标。
 * 菜单项右侧可以显示快捷键；check / radio 项左边留一格打勾。
 *
 * 键盘（和账号菜单一套）：Enter / 空格 / ↓ 打开并落到第一项，↑ 打开落到最后一项；↑↓ 在各项间走，Home / End 到头尾；
 * Esc 关上、焦点回到按钮；Tab 离开就关。点菜单外面关上。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, MoreHorizontal } from "lucide-react";

import { isImeComposing } from "../../../../core/lib/hotkeys";
import { Floating, type FloatAlign } from "./Floating";
import { IconButton } from "./IconButton";

export type MenuEntry =
  | { type: "separator"; key: string }
  | { type: "label"; key: string; label: string }
  | {
    type?: "item" | "check" | "radio";
    key: string;
    label: string;
    icon?: ReactNode;
    /** 右侧的快捷键（formatCombo 的写法） */
    shortcut?: string;
    /** 名字下面一行小字说明 */
    hint?: string;
    /** check / radio 项的状态 */
    checked?: boolean;
    disabled?: boolean;
    /** 选了以后菜单不关（连着切几个开关时） */
    keepOpen?: boolean;
    onSelect: () => void;
  };

const ITEM_SELECTOR = '[role^="menuitem"]:not(:disabled)';

/** 菜单本体（不带按钮）：账号菜单里的「显示」分组也用它画同样的项 */
export function MenuItems({ items, onClose }: { items: MenuEntry[]; onClose?: () => void }) {
  const marks = items.some(it => it.type === "check" || it.type === "radio");
  return <>
    {items.map(it => {
      if (it.type === "separator") return <div key={it.key} role="separator" className="menu-sep" />;
      if (it.type === "label") return <div key={it.key} className="menu-label">{it.label}</div>;
      const role = it.type === "check" ? "menuitemcheckbox" : it.type === "radio" ? "menuitemradio" : "menuitem";
      return (
        <button key={it.key} type="button" role={role} tabIndex={-1} disabled={it.disabled} className="menu-item"
          aria-checked={role === "menuitem" ? undefined : Boolean(it.checked)}
          onClick={() => { it.onSelect(); if (!it.keepOpen) onClose?.(); }}>
          {marks && <span className="menu-item-mark" aria-hidden="true">{it.checked && <Check strokeWidth={2} />}</span>}
          {it.icon && <span className="menu-item-icon" aria-hidden="true">{it.icon}</span>}
          <span className="menu-item-text"><span>{it.label}</span>{it.hint && <span className="menu-item-hint">{it.hint}</span>}</span>
          {it.shortcut && <kbd>{it.shortcut}</kbd>}
        </button>
      );
    })}
  </>;
}

/** 菜单里的方向键：↑↓ Home End 在各项间走。返回 true = 这一下已经处理了 */
export function menuArrowKeys(e: KeyboardEvent, menu: HTMLElement | null): boolean {
  if (isImeComposing(e) || !menu) return false;
  const list = [...menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR)];
  if (!list.length) return false;
  const at = list.indexOf(document.activeElement as HTMLElement);
  const go = (i: number) => { e.preventDefault(); list.at(((i % list.length) + list.length) % list.length)?.focus(); return true; };
  if (e.key === "ArrowDown") return go(at + 1);
  if (e.key === "ArrowUp") return go(at <= 0 ? -1 : at - 1);
  if (e.key === "Home") return go(0);
  if (e.key === "End") return go(-1);
  return false;
}

export interface MenuButtonProps {
  /** 按钮的名字（aria-label + 悬停提示）和菜单的名字 */
  label: string;
  icon: ReactNode;
  items: MenuEntry[];
  /** 按钮上的状态点（菜单里有开着的开关时提示一下） */
  dot?: "accent" | "warn" | "live";
  align?: FloatAlign;
  /** 一进来就打开（测试直接渲染菜单用） */
  defaultOpen?: boolean;
  className?: string;
  /** 菜单项下面附带的内容（一句提示、一个状态） */
  footer?: ReactNode;
}

export function MenuButton({ label, icon, items, dot, align = "end", defaultOpen = false, className, footer }: MenuButtonProps) {
  const [open, setOpen] = useState(defaultOpen);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  /** 打开后焦点落到第几项（-1 = 最后一项；null = 鼠标点开的，不抢焦点到某一项） */
  const focusOnOpen = useRef<number | null>(null);
  const close = (returnFocus = true) => { setOpen(false); if (returnFocus) button.current?.focus(); };

  useEffect(() => {
    if (!open || focusOnOpen.current == null) return;
    // 浮层要等定位后才可见，下一帧再落焦点
    const frame = requestAnimationFrame(() => [...(menu.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])].at(focusOnOpen.current ?? 0)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const onButtonKey = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || ((e.key === "Enter" || e.key === " ") && !open)) {
      e.preventDefault();
      focusOnOpen.current = e.key === "ArrowUp" ? -1 : 0;
      if (open) [...(menu.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])].at(focusOnOpen.current)?.focus();
      else setOpen(true);
    }
  };
  return <>
    <IconButton ref={button} label={label} icon={icon} dot={dot} active={open} noTooltip={open} aria-haspopup="menu" aria-expanded={open} className={className}
      onClick={() => { focusOnOpen.current = null; setOpen(v => !v); }} onKeyDown={onButtonKey} />
    {open && <Floating anchor={button} align={align} onDismiss={() => close(document.activeElement === document.body || Boolean(menu.current?.contains(document.activeElement)))}
      className="floating menu">
      <div ref={menu} role="menu" aria-label={label}
        onKeyDown={e => { if (menuArrowKeys(e, menu.current)) return; if (e.key === "Tab") setOpen(false); }}>
        <MenuItems items={items} onClose={() => close()} />
      </div>
      {footer && <div className="menu-footer">{footer}</div>}
    </Floating>}
  </>;
}

/** 「更多」：⋯ 按钮 + 菜单，放页头工具栏里的低频操作 */
export function OverflowMenu({ label = "更多", ...rest }: Omit<MenuButtonProps, "icon" | "label"> & { label?: string }) {
  return <MenuButton label={label} icon={<MoreHorizontal />} {...rest} />;
}
