/**
 * 页头工具栏里留给当前分页的位置：分页自己的主操作（AI 解读的「让 AI 复盘」「写周报」）画到页头右侧，
 * 和刷新排在同一条工具栏里，不在正文顶上另起一行。页面（pages/Shortline.tsx）给位置；
 * 没有位置（组件单独渲染、服务端渲染）时原地画。
 */
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const PageActionSlotContext = createContext<HTMLElement | null>(null);

export function usePageActionSlot(): HTMLElement | null { return useContext(PageActionSlotContext); }

/** 有位置就画到页头，没有就返回 null（调用方原地画） */
export function InPageActions({ slot, children }: { slot: HTMLElement | null; children: ReactNode }) {
  return slot ? createPortal(children, slot) : null;
}
