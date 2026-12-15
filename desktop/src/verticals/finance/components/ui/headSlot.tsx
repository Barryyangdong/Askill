/**
 * 面板头上的「口径」位：外层面板的外框（看板格子、信息流的折叠面板）在标题后面留一个位置（PanelHeadSlotContext），
 * 面板内容里的 ⓘ 画到那里 —— ⓘ 贴着标题，不单独占正文上面一行的右角。
 * 没有这个位置（单独渲染、服务端渲染）时原地画。Panel 的看板形态和 ContextHelp 自动走这里。
 */
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const PanelHeadSlotContext = createContext<HTMLElement | null>(null);

export function InPanelHead({ children }: { children: ReactNode }) {
  const slot = useContext(PanelHeadSlotContext);
  return slot ? createPortal(children, slot) : <>{children}</>;
}
