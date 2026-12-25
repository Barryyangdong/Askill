/**
 * AI 侧栏的入口：顶栏按钮、⌘J / Ctrl+J、别的页面放进来的文字。这几样随外壳就在；
 * 侧栏本身（AiDock.tsx，带着对话和 Markdown 渲染）第一次要用时才取代码，之后一直挂着，对话不丢。
 *
 * 🔴 这是 Core：侧栏内容由外壳传进来（`children`），这里不认识它是什么。
 */
import { type ReactNode, useEffect, useState } from "react";
import { X } from "lucide-react";

import { cn } from "../lib/cn";
import { formatCombo, useHotkey } from "../lib/hotkeys";
import { useMedia } from "../lib/useMedia";
import { DOCK_SIDE_QUERY, useAiDockState } from "./dockState";
import { useAiDraftInbox, useAiWired, useCurrentAiPage } from "./pageContext";

/**
 * 顶栏上的入口：「AI ⌘J」，普通幽灵按钮，不发光、不用魔法棒图标。
 * 数据没取到时照样能点（面板里说清楚「本页数据未就绪」），不再变灰。
 * `onIntent`：指针移上来、键盘停上来时叫一声，外壳用它先取侧栏的代码。
 */
export function AiDockTrigger({ label, onIntent }: { label: string; onIntent?: () => void }) {
  const open = useAiDockState((s) => s.open);
  const toggle = useAiDockState((s) => s.toggle);
  const page = useCurrentAiPage();
  const wired = useAiWired();
  return (
    <button type="button" onClick={toggle} onPointerEnter={onIntent} onFocus={onIntent} aria-expanded={open} aria-controls="ai-dock"
      aria-keyshortcuts="Meta+J Control+J"
      title={`${!wired ? "AI 入口没接上（AiPageProvider 未挂载）" : page ? `${label} · ${page.title}${page.context ? "" : "（本页数据还没取到）"}` : `${label} · 这一页没有登记数据`}  ${formatCombo("mod+j")}`}
      data-on={open || undefined} className="ai-chat-trigger">
      <span>{label}</span>
    </button>
  );
}

/** 侧栏挂不挂：打开过、或者有页面放了文字进来，就挂上并一直留着 */
export function AiDockGate({ children }: { children: ReactNode }) {
  const open = useAiDockState((s) => s.open);
  const [draft] = useAiDraftInbox();
  const wanted = open || draft !== null;
  const [used, setUsed] = useState(wanted);
  useEffect(() => { if (wanted) setUsed(true); }, [wanted]);
  // 打开时焦点进输入框、关上时还给页面，由侧栏自己按 open 的变化处理
  useHotkey("mod+j", () => useAiDockState.getState().toggle(), { description: "打开 / 关闭 AI", group: "通用", allowInInput: true });
  return wanted || used ? children : null;
}

/** 侧栏的代码还没到（或没取到）时先占住位置：宽度、停靠方式和真侧栏一致，能关 */
export function AiDockWaiting({ failed }: { failed?: boolean }) {
  const open = useAiDockState((s) => s.open);
  const setOpen = useAiDockState((s) => s.setOpen);
  const width = useAiDockState((s) => s.width);
  const side = useMedia(DOCK_SIDE_QUERY);
  if (!open) return null;
  return (
    <aside id="ai-dock" aria-label="AI 侧栏" style={side ? { width } : undefined}
      className={cn("ai-surface ai-dock-panel flex shrink-0 flex-col overflow-hidden", side ? "relative h-full border-l border-line" : "ai-dock-sheet fixed inset-x-0 z-40 border-t border-line shadow-float")}>
      <div className="ai-surface-header flex h-11 shrink-0 items-center justify-between border-b border-line px-3">
        <span className="rounded-xs bg-layer px-1 font-mono text-xs font-semibold text-1">AI</span>
        <button type="button" onClick={() => setOpen(false)} aria-label="关闭 AI 侧栏" className="grid h-7 w-7 place-items-center rounded text-3 hover:bg-layer hover:text-1"><X className="h-4 w-4" strokeWidth={1.75} /></button>
      </div>
      <p role={failed ? "alert" : "status"} className="p-4 text-sm text-2">{failed ? "没打开成，可能是本机服务停了，或者网络断了。刷新页面再试一次。" : "正在打开"}</p>
    </aside>
  );
}
