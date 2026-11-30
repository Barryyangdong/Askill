/**
 * 表格 / 列表的键盘行导航：J / ↓ 下一行，K / ↑ 上一行，Home / End，Enter 打开当前行。
 *
 * 用法：
 *   const nav = useRowNav({ count: rows.length, onOpen: i => open(rows[i]) });
 *   <tbody {...nav.containerProps}>{rows.map((r, i) => <tr key={r.id} {...nav.rowProps(i)}>…)}</tbody>
 *
 * - 只在焦点落在这张表里时生效（J/K 在别处要留给键盘精灵：敲 jdxf 是在搜索）。
 * - 当前行带 `data-row-active`，样式在 index.css；变了会滚进视野。
 * - 处理过的键会 preventDefault，全局快捷键表看到 defaultPrevented 就不再处理。
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { isImeComposing, isTypingTarget } from "./hotkeys.ts";

/** 按一个键之后当前行到哪：纯函数。返回 null = 这个键不归行导航管 */
export function nextRow(current: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  const k = key.length === 1 ? key.toLowerCase() : key;
  if (k === "j" || k === "ArrowDown") return current < 0 ? 0 : Math.min(count - 1, current + 1);
  if (k === "k" || k === "ArrowUp") return current < 0 ? 0 : Math.max(0, current - 1);
  if (k === "Home") return 0;
  if (k === "End") return count - 1;
  return null;
}

export interface RowNavOptions {
  count: number;
  /** Enter：打开当前行（如个股抽屉） */
  onOpen?: (index: number, e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) => void;
  /** 当前行变了（抽屉跟着换对象） */
  onActiveChange?: (index: number) => void;
}

export function useRowNav({ count, onOpen, onActiveChange }: RowNavOptions) {
  const [active, setActiveState] = useState(-1);
  const ref = useRef<HTMLElement | null>(null);
  const changed = useRef(onActiveChange);
  changed.current = onActiveChange;
  const opener = useRef(onOpen);
  opener.current = onOpen;
  const setActive = useCallback((i: number) => {
    setActiveState(i);
    if (i >= 0) changed.current?.(i);
  }, []);

  // 行数变少时别指到不存在的行
  useEffect(() => { if (active >= count) setActiveState(count - 1); }, [active, count]);
  useEffect(() => {
    if (active < 0) return;
    const row = ref.current?.querySelector<HTMLElement>("[data-row-active]");
    row?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (isImeComposing(e)) return;
    if (e.metaKey && e.key !== "Enter") return;
    if (e.ctrlKey && e.key !== "Enter") return;
    if (e.altKey || isTypingTarget(e.target)) return;
    if (e.key === "Enter") {
      // 焦点在行里的按钮 / 链接上时，Enter 归它自己
      const tag = (e.target as HTMLElement).tagName;
      if ((tag === "A" || tag === "BUTTON") && !(e.target as HTMLElement).hasAttribute("data-row-nav")) return;
      if (active < 0 || !opener.current) return;
      e.preventDefault();
      opener.current(active, { metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey });
      return;
    }
    const next = nextRow(active, count, e.key);
    if (next === null) return;
    e.preventDefault();
    setActive(next);
  };

  return {
    active,
    setActive,
    containerProps: {
      ref: (el: HTMLElement | null) => { ref.current = el; },
      onKeyDown,
      tabIndex: 0,
      "data-row-nav": "",
      "aria-keyshortcuts": "J K Enter",
    },
    rowProps: (i: number) => ({
      "data-row-active": i === active ? "" : undefined,
      "aria-selected": i === active,
      onMouseDown: () => setActive(i),
    }),
  };
}
