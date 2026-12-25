/**
 * 个股抽屉放在哪：桌面上贴右边、宽 480（AI 侧栏并排开着时让到它左边）；手机上是底部弹出的卡片。
 * 别的要给抽屉让位的东西（专属盯盘的提醒卡片）只取这里的宽度，不用带上抽屉本身。
 */
import type { CSSProperties } from "react";
import { DOCK_SIDE_QUERY, useAiDockState } from "../../../core/ai/dockState";
import { useMedia } from "../../../core/lib/useMedia";

export const DRAWER_WIDTH = 480;

export function useDrawerFrame(): { mobile: boolean; style: CSSProperties | undefined; className: string } {
  const mobile = useMedia("(max-width: 767px)");
  const wide = useMedia(DOCK_SIDE_QUERY);
  const dockOpen = useAiDockState((s) => s.open);
  const dockWidth = useAiDockState((s) => s.width);
  return {
    mobile,
    style: mobile ? undefined : { right: wide && dockOpen ? dockWidth : 0, width: DRAWER_WIDTH },
    className: mobile ? "inset-x-0 bottom-0 h-[85dvh] rounded-b-none" : "bottom-2 top-12 mr-2 rounded-lg",
  };
}
