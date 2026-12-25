/**
 * AI 侧栏 —— **每一页都有**，打开就聊这一页。非模态：不遮罩、不抢走页面，边看数据边问。
 *
 * - 宽屏（≥1280）：右侧并排，默认 400，左边缘可拖拽（320–560），主内容跟着变窄；
 * - 窄屏：底部半屏抽屉，同样不加遮罩；底边让给外壳的底部导航：外壳在祖先上设 `--ai-dock-bottom`（底部导航的高度），
 *   抽屉就停在它上面、不盖住它（不设 = 贴屏幕底）；
 * - 开关和宽度记在本机（dockState.ts）；⌘J / Ctrl+J、顶栏按钮在 AiDockEntry.tsx，这个文件第一次打开时才取。
 *
 * 页面只负责**登记自己的上下文**（见 pageContext.tsx）。
 *
 * 🔴 这是 Core：它不认识任何行业。文案、免责声明、回答下面挂什么按钮、怎么连后端、动作卡怎么执行，
 *    全部由垂类通过 props 注入。换个行业只换注入的那一份。
 *
 * 对话本身的正确性（半截回答 / 换页竞态 / 后端 session 归属）在 `useAiChat` 里，
 * **与底部控制台共用同一份**。
 *
 * 对话按页面分，但一问要等几十秒到几分钟，用户会先去看别的页面：问出去以后侧栏**留在提问的那份对话上**
 * （`dockState.hold`），请求不打断（flights.ts）；回答到了、看过了，下一次换页才回到新页面自己的对话。
 */
import { type ReactNode, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from "react";
import { Trash2, X } from "lucide-react";

import { cn } from "../lib/cn";
import { formatCombo, isImeComposing } from "../lib/hotkeys";
import { focusBackTarget } from "../lib/focus";
import { useMedia } from "../lib/useMedia";
import { AiComposer, AiMessages } from "./AiMessages";
import { DOCK_MAX, DOCK_MIN, DOCK_SIDE_QUERY, useAiDockState } from "./dockState";
import { draftFor, useAiDraftInbox, useCurrentAiPage, type AiPage } from "./pageContext";
import { type AiAction, type AiSend, useAiChat } from "./useAiChat";
import { flightOf, landedOf, markSeen, useFlights } from "./flights";
import { readDraft, writeDraft } from "../lib/draftStore";

/** 侧栏的对话按页面分（每页一条），草稿也按页面各存一份 */
export const dockDraftKey = (pageKey: string): string => `ai-dock:${pageKey}`;

export interface AiDockCopy {
  /** 按钮上的字 */
  trigger: string;
  /** 面板标题 */
  panel: string;
  /** 输入框占位 */
  placeholder: string;
  /** 空对话时那条说明（免责声明一类，行业相关） */
  notice: string;
  /** 运行时身份，例如「已接入 Claude 订阅」。必须来自真实连接状态，不要写死 */
  runtime?: string;
}

export interface AiDockProps {
  /** 发一轮（session 按对话分开，见 useAiChat.sessionId） */
  send: AiSend;
  /** 模型配好了没；没配就只显示引导 */
  configured: boolean;
  copy: AiDockCopy;
  /** 每条回答下面挂什么（例如"存进记录"）。Core 不认识这些，垂类给 */
  renderReplyActions?: (reply: string, question: string) => ReactNode;
  renderReply?: (reply: string) => ReactNode;
  /**
   * 没配模型时那条引导。**由垂类渲染**，因为它要用垂类的路由组件跳设置页 ——
   * Core 这边写个 `<a href>` 会让单页应用整页重载。
   */
  renderSetup?: () => ReactNode;
  /**
   * 显示前把文字换一下（例如隐私模式下打码）。**只改屏幕上的样子**：
   * 发送、保存、复制用的都是原文。垂类给规则，Core 不认识里面的词。
   */
  displayText?: (text: string) => string;
  /** 页面没登记快捷问题时，按页面给 3 个（垂类给）；页面登记了就用页面的 */
  suggestionsFor?: (page: AiPage) => string[];
  /** 动作卡执行：返回执行后的状态（进度文字等）。Core 只管显示 */
  runAction?: (action: AiAction, signal: AbortSignal) => Promise<Partial<AiAction>>;
  /** 动作卡执行后原地的进度（例如轮询任务状态） */
  renderActionProgress?: (action: AiAction) => ReactNode;
}

/** 没有页面登记时用的一份（这一页没数据可给，照样能问一般问题，但要说清楚） */
const NO_PAGE: AiPage = { key: "general", title: "通用", context: "", suggestions: [] };

/**
 * 侧栏停在别的页面问的那份对话上时，标题下面的一行：在等就说换页面不影响；答完了写明是在哪问的，给一个回到本页对话的按钮。
 */
export function DockHeldNotice({ title, waiting, onBack }: { title: string; waiting: boolean; onBack: () => void }) {
  return (
    <p role="status" data-ai-elsewhere className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-1.5 text-xs text-2">
      <span className="min-w-0">{waiting ? "这一问还在回答，换页面不影响，好了会留在这里。" : `这段对话是在「${title}」问的。`}</span>
      {!waiting && <button type="button" onClick={onBack} className="shrink-0 rounded px-1.5 py-0.5 text-1 underline-offset-2 hover:bg-layer hover:underline">回到本页对话</button>}
    </p>
  );
}

export function AiDock({ send, configured, copy, renderReplyActions, renderReply, renderSetup, displayText, suggestionsFor, runAction, renderActionProgress }: AiDockProps) {
  const registered = useCurrentAiPage();
  const page = registered ?? NO_PAGE;
  const open = useAiDockState((s) => s.open);
  const setOpen = useAiDockState((s) => s.setOpen);
  const width = useAiDockState((s) => s.width);
  const setWidth = useAiDockState((s) => s.setWidth);
  const side = useMedia(DOCK_SIDE_QUERY);
  // 侧栏现在显示哪份对话：平时是当前页面的；问完去了别的页面，留在提问的那份上（见下面的 hold）
  const hold = useAiDockState((s) => s.hold);
  const setHold = useAiDockState((s) => s.setHold);
  const pageKey = hold?.key ?? page.key;
  const title = hold?.title ?? page.title;
  /** 侧栏停在别的页面问的那份对话上 */
  const elsewhere = !!hold && hold.key !== page.key;
  const chat = useAiChat(pageKey, send, title);
  const flights = useFlights();
  const panelRef = useRef<HTMLElement>(null);
  // 换了页：留着的那份对话已经答完、也看过了，就回到新页面自己的对话；还在等、或答完还没看过，接着留
  useEffect(() => {
    const held = useAiDockState.getState().hold;
    if (held && !flightOf(held.key) && !landedOf(held.key)) setHold(null);
  }, [page.key, setHold]);
  const submit = (q: string) => {
    if (!q.trim() || chat.loading) return;
    // 这一问发出去以后，换页不再把侧栏带走：回答回到提问的这份对话里
    setHold({ key: pageKey, title });
    void chat.submit(q, decorate);
  };
  // 输入框里的字记在哪一页名下：换了页就不再显示上一页没发出去的字
  // 没发出去的字另存一份草稿（core/lib/draftStore.ts）：刷新后回到这一页还在；发出去或清空就删
  const [input, setInput] = useState(() => ({ key: pageKey, text: readDraft(dockDraftKey(pageKey)) }));
  const text = input.key === pageKey ? input.text : readDraft(dockDraftKey(pageKey));
  const setText = useCallback((t: string) => { setInput({ key: pageKey, text: t }); writeDraft(dockDraftKey(pageKey), t); }, [pageKey]);

  // 页面放进来的文字（useAiDraft）：打开面板、填进输入框，**不替用户发送**
  const [draft, takeDraft] = useAiDraftInbox();
  useEffect(() => {
    if (!draft) return;
    takeDraft(draft.seq);
    const t = draftFor(draft, page.key);
    if (t === null) return;
    // 用户点的是「拿这个来问」：侧栏回到本页的对话。别处问的那一问还在等也不耽误 —— 它照样答完，好了由外壳提醒
    setHold(null);
    setInput({ key: page.key, text: t });
    setOpen(true);
  }, [draft, page.key, takeDraft, setHold]);

  // 侧栏开着、这份对话真的画出来过一帧：到了的回答才算看过。
  // 🔴 本页刚放进来文字的那一次不算：侧栏马上要换到本页的对话，留着的那份并没有给用户看到。
  //    等一帧再记，是为了打开侧栏和放文字不在同一次渲染里到的时候也不会记错（换了对话，这一帧就取消了）
  const incoming = draftFor(draft, page.key) !== null;
  useEffect(() => {
    if (!open || incoming || !landedOf(pageKey)) return;
    const frame = requestAnimationFrame(() => markSeen(pageKey));
    return () => cancelAnimationFrame(frame);
  }, [open, incoming, pageKey, flights]);

  // 打开时焦点进侧栏（输入框，没配模型时是第一个按钮），记下是谁打开的；Esc 关掉并把焦点还回去
  const opener = useRef<HTMLElement | null>(null);
  // 刷新页面时侧栏本来就开着：不抢页面的焦点，只有「这次打开」才把焦点移进来（代码是打开后才到的，挂上时已经是开着的）
  const wasOpen = useRef(open && useAiDockState.getState().restored);
  useEffect(() => {
    if (!open) {
      // 关上的统一出口（⌘J、Esc、关闭按钮、命令面板）：面板已经卸掉，焦点掉在 body 上 → 还给打开之前的元素
      if (wasOpen.current) focusBackTarget(document.activeElement, document.body, opener.current)?.focus();
      wasOpen.current = false;
      return;
    }
    if (wasOpen.current) return;
    wasOpen.current = true;
    const active = document.activeElement as HTMLElement | null;
    if (active && !panelRef.current?.contains(active)) opener.current = active;
    requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel || panel.contains(document.activeElement)) return;
      // 先进输入框；没配模型时进正文里的第一个操作（接入 AI），都没有才落到标题栏按钮
      const body = [...panel.querySelectorAll<HTMLElement>("textarea, a[href], button:not(:disabled)")];
      (body.find((el) => el.tagName === "TEXTAREA") ?? body.find((el) => !el.closest(".ai-surface-header")) ?? body[0])?.focus();
    });
  }, [open]);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || isImeComposing(e)) return;
    e.preventDefault();
    setOpen(false);
    if (opener.current?.isConnected) opener.current.focus();
  };

  // 每轮都把本页内容带上：后端那条线程是进程内的，服务重启后它什么都不记得，
  // 而用户不会知道服务重启过 —— 带着上下文问，重启前后都答得上来。
  // 🔴 登记了页面但上下文是空串时,**要说出来**,不能发一个裸问题:
  //    那样模型会凭自己的知识答一段看着正常的话,而用户以为它读的是这一页的数据。
  const decorate = (q: string) => {
    if (!registered) return `【当前页面：没有登记数据】\n（这一页没有可给的数据。请如实说明看不到页面数据，只回答一般性问题。）\n\n【问题】\n${q}`;
    const body = page.context
      ? page.context
      : "（这一页的数据还没取到 / 是空的。请如实说明看不到本页数据，不要凭一般知识作答。）";
    return `【当前页面：${page.title}】\n${body}\n\n【问题】\n${q}`;
  };

  // 动作卡：执行 / 取消。执行中的请求跟着侧栏走，关页面不影响后台任务本身
  const actionCtl = useRef(new Map<string, AbortController>());
  const onAction = (a: AiAction, run: boolean) => {
    if (!run) { chat.updateAction(a.id, { state: "cancelled", progress: "已取消，没有执行。" }); return; }
    if (!runAction) return;
    const ctl = new AbortController();
    actionCtl.current.set(a.id, ctl);
    chat.updateAction(a.id, { state: "running", progress: "正在提交" });
    runAction(a, ctl.signal)
      .then((patch) => chat.updateAction(a.id, { state: "done", ...patch }))
      .catch((e: unknown) => chat.updateAction(a.id, { state: "failed", progress: e instanceof Error ? e.message : String(e) }))
      .finally(() => actionCtl.current.delete(a.id));
  };
  useEffect(() => () => { for (const c of actionCtl.current.values()) c.abort(); }, []);

  // 左边缘拖拽调宽
  const drag = useRef<{ x: number; w: number } | null>(null);
  const startDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: width };
  };
  const moveDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setWidth(drag.current.w + (drag.current.x - e.clientX));
  };

  if (!open) return null;
  const suggestions = (page.suggestions?.length ? page.suggestions : suggestionsFor?.(page) ?? []).slice(0, 3);

  return (
    <aside ref={panelRef} id="ai-dock" aria-label={`${copy.panel} · ${title}`} onKeyDown={onKeyDown}
      style={side ? { width } : undefined}
      className={cn(
        "ai-surface ai-dock-panel flex shrink-0 flex-col overflow-hidden",
        side ? "relative h-full border-l border-line" : "ai-dock-sheet fixed inset-x-0 z-40 border-t border-line shadow-float",
      )}>
      {side && (
        <div role="separator" aria-orientation="vertical" aria-label="拖动调整 AI 侧栏宽度" tabIndex={0}
          aria-valuemin={DOCK_MIN} aria-valuemax={DOCK_MAX} aria-valuenow={width}
          onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
          onKeyDown={(e) => { if (e.key === "ArrowLeft") { e.preventDefault(); setWidth(width + 20); } if (e.key === "ArrowRight") { e.preventDefault(); setWidth(width - 20); } }}
          className="ai-dock-resize absolute inset-y-0 left-0 z-10 w-1 cursor-col-resize" />
      )}
      <div className="ai-surface-header flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 rounded-xs bg-layer px-1 font-mono text-xs font-semibold text-1">AI</span>
          <span className="truncate text-sm font-semibold">{title}</span>
          {copy.runtime && (
            <span data-agent-runtime className="flex min-w-0 items-center gap-1.5 text-xs text-3">
              <span className="status-dot" style={{ background: `hsl(var(${configured ? "--live" : "--offline"}))` }} aria-hidden="true" />
              <span className="truncate">{copy.runtime}</span>
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {chat.msgs.length > 0 && (
            <button onClick={chat.clear} title="清空本页对话" aria-label="清空本页对话"
              className="grid h-7 w-7 place-items-center rounded text-3 hover:bg-layer hover:text-1">
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          )}
          <button onClick={() => setOpen(false)} aria-label="关闭 AI 侧栏" title={`关闭  ${formatCombo("mod+j")}`} className="grid h-7 w-7 place-items-center rounded text-3 hover:bg-layer hover:text-1">
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      </div>
      {configured && elsewhere && <DockHeldNotice title={title} waiting={chat.loading} onBack={() => setHold(null)} />}
      {configured && registered && page.context && (
        <details key={page.key} className="ai-dock-context shrink-0 border-b border-line text-xs">
          <summary className="cursor-pointer px-4 py-2 text-2 hover:text-1">查看随提问发送的页面内容</summary>
          <pre className="max-h-[22dvh] overflow-auto whitespace-pre-wrap break-words bg-layer px-4 py-3 font-sans leading-relaxed text-2">
            {displayText ? displayText(page.context) : page.context}
          </pre>
        </details>
      )}
      {registered && !page.context && configured && (
        <p role="status" className="shrink-0 border-b border-line px-3 py-1.5 text-xs text-3">本页数据还没取到，只能回答一般问题。</p>
      )}
      {!registered && configured && (
        <p role="status" className="shrink-0 border-b border-line px-3 py-1.5 text-xs text-3">本页不附带数据，仅发送你的提问。</p>
      )}

      {!configured ? (
        <div className="flex-1 space-y-4 overflow-auto p-4 text-sm">
          <div className="rounded bg-layer p-3 text-xs text-2">
            {copy.notice}
          </div>
          {registered && <div>
            <p className="mb-1.5 text-xs font-medium text-2">将随提问发给 AI 的本页内容：</p>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-layer p-3 font-mono text-micro leading-relaxed text-2">
{displayText ? displayText(page.context) : page.context}
            </pre>
          </div>}
          {renderSetup?.()}
        </div>
      ) : (
        <>
          <AiMessages
            msgs={chat.msgs}
            loading={chat.loading}
            progress={chat.progress}
            waitingSince={chat.waitingSince}
            recoverableQuestion={chat.recoverableQuestion}
            onRecover={question => { if (!text) setText(question); }}
            err={chat.err}
            info={chat.info}
            renderReply={renderReply}
            notice={copy.notice}
            suggestions={suggestions}
            onPick={submit}
            renderReplyActions={renderReplyActions}
            displayText={displayText}
            onAction={runAction ? onAction : undefined}
            renderActionProgress={renderActionProgress}
          />
          <AiComposer
            placeholder={elsewhere ? "接着问这段对话" : copy.placeholder}
            value={text}
            onValueChange={setText}
            disabled={chat.loading}
            onStop={chat.loading ? chat.abort : undefined}
            onSend={submit}
          />
        </>
      )}
    </aside>
  );
}
