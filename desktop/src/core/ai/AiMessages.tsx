/**
 * 对话气泡区 —— 抽屉与底部控制台共用这一份渲染。
 *
 * 🔴 回答按 markdown 渲染、提问按纯文本：模型答的是带 **加粗**、列表、表格的正文，
 *    当纯文本贴出来就是一屏星号（看着像模型答坏了，其实是没渲染）；
 *    而用户打的字里出现 markdown 记号是巧合，不该被解释成格式。
 */
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { noRemoteImages } from "./noRemoteImages";
import { cleanAutoLinks } from "./cleanAutoLinks";

import { cn } from "../lib/cn";
import type { AiAction, AiMsg } from "./useAiChat";
import { isImeComposing } from "../lib/hotkeys";

export interface AiMessagesProps {
  msgs: AiMsg[];
  loading: boolean;
  progress?: string | null;
  /** 在等的这一问是什么时候发出去的（毫秒时间戳）；不给就从这块出现时数起 */
  waitingSince?: number | null;
  recoverableQuestion?: string | null;
  onRecover?: (question: string) => void;
  err: string | null;
  info?: string | null;
  renderReply?: (reply: string) => ReactNode;
  /** 空对话时那条说明（免责声明一类，行业相关，由垂类给） */
  notice?: string;
  /** 空对话时可点的问题 */
  suggestions?: string[];
  /** 长任务用两列任务卡；短问题继续用紧凑胶囊。 */
  suggestionStyle?: "pills" | "tasks";
  onPick?: (s: string) => void;
  /** 每条回答下面挂什么（例如"存进记录"）。Core 不认识这些，垂类给 */
  renderReplyActions?: (reply: string, question: string) => ReactNode;
  /**
   * 显示前把文字换一下（例如隐私模式下打码）。**只改屏幕上的样子**：
   * 发送、保存、复制用的都是原文。垂类给规则，Core 不认识里面的词。
   */
  displayText?: (text: string) => string;
  className?: string;
  /** 动作卡：执行（run=true）或取消 */
  onAction?: (action: AiAction, run: boolean) => void;
  /** 动作卡执行后原地显示的进度（垂类给，例如轮询任务状态） */
  renderActionProgress?: (action: AiAction) => ReactNode;
}

export function AiMessages({
  msgs, loading, progress, waitingSince, recoverableQuestion, onRecover, err, info, renderReply, notice, suggestions = [], suggestionStyle = "pills", onPick, renderReplyActions, displayText, className,
  onAction, renderActionProgress,
}: AiMessagesProps) {
  const show = displayText ?? ((t: string) => t);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: "smooth" });
  }, [msgs, loading]);
  // 列表自己变矮（上面多出一行说明、输入框变高）时，原来贴着底的继续贴着底，不把最后几行挤到看不见
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let stuck = true;
    const onScroll = () => { stuck = el.scrollHeight - el.scrollTop - el.clientHeight < 24; };
    const watch = new ResizeObserver(() => { if (stuck) el.scrollTop = el.scrollHeight; });
    el.addEventListener("scroll", onScroll, { passive: true });
    watch.observe(el);
    return () => { el.removeEventListener("scroll", onScroll); watch.disconnect(); };
  }, []);

  return (
    <div ref={ref} className={cn("flex-1 space-y-3 overflow-auto p-4 text-sm", className)}>
      {msgs.length === 0 && notice && (
        <div data-ai-notice className="text-xs text-muted-foreground alert-warn">
          {notice}
        </div>
      )}
      {msgs.map((m, i) => (
        // 还在等的那条回答是空的：不画它（下面的等待提示说明进度），免得出现一格只有落款、没有正文的回答
        m.role === "assistant" && !m.content && !m.actions?.length ? null :
        <div key={i} className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}>
          <div className={cn(
            "leading-relaxed",
            // AI 写的内容只用 1px 强调色左边线标出来，不加气泡底色、不加光晕
            m.role === "user" ? "ai-message-user max-w-[85%] rounded-lg bg-selected px-3 py-2 text-1" : "ai-message-assistant w-full border-l border-accent pl-3 text-1",
          )}>
            {m.role === "assistant" ? (
              <div className="prose prose-sm dark:prose-invert max-w-none break-words text-foreground">
                {renderReply ? renderReply(show(m.content)) : <ReactMarkdown remarkPlugins={[remarkGfm, cleanAutoLinks]} components={noRemoteImages}>{show(m.content)}</ReactMarkdown>}
              </div>
            ) : (
              <p className="whitespace-pre-wrap break-words">{show(m.content)}</p>
            )}
            {m.role === "assistant" && m.actions?.map((a) => (
              <AiActionCard key={a.id} action={a} onAction={onAction} progress={renderActionProgress?.(a)} />
            ))}
            {m.role === "assistant" && m.content && !(loading && i === msgs.length - 1) &&
              renderReplyActions?.(m.content, msgs[i - 1]?.content ?? "")}
          </div>
        </div>
      ))}
      {loading && <AiWaiting progress={progress} since={waitingSince} />}
      {info && <p role="status" className="rounded bg-layer p-2 text-xs text-muted-foreground">{info}</p>}
      {err && (
        <div role="alert" className="flex items-center gap-2 text-xs alert-error">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" /> {err}
        </div>
      )}
      {!loading && recoverableQuestion && onRecover && <button type="button" className="rounded border border-border px-3 py-2 text-xs text-1" onClick={() => onRecover(recoverableQuestion)}>恢复上一问到输入框</button>}
      {msgs.length === 0 && suggestions.length > 0 && (
        <div className={cn(
          "pt-1",
          suggestionStyle === "tasks" ? "grid gap-2 sm:grid-cols-2" : "flex flex-col gap-1",
        )}>
          {suggestions.map((s) => (
            <button key={s} type="button" onClick={() => onPick?.(s)}
              className={cn(
                "text-xs transition-colors",
                suggestionStyle === "tasks"
                  ? "rounded bg-layer px-3 py-2.5 text-left leading-5 hover:bg-selected hover:text-1"
                  : "flex h-8 w-full items-center rounded bg-layer px-2.5 text-left text-2 hover:bg-selected hover:text-1",
              )}>
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 动作卡：要做什么、预计多久、会不会用额度，写清楚再让人点。执行后原地变成进度，取消后留一行记录。
 */
export function AiActionCard({ action, onAction, progress }: { action: AiAction; onAction?: (a: AiAction, run: boolean) => void; progress?: ReactNode }) {
  const pending = action.state === "pending";
  return (
    <div data-ai-action={action.kind} className="ai-action-card mt-2 rounded-lg bg-layer p-3 text-xs">
      <p className="text-sm font-medium text-1">{action.title}</p>
      {pending && <dl className="mt-2 space-y-1">
        {action.details.map((d) => (
          <div key={d.label} className="flex gap-3">
            <dt className="w-14 shrink-0 text-3">{d.label}</dt>
            <dd className="min-w-0 text-2">{d.value}</dd>
          </div>
        ))}
      </dl>}
      {pending ? (
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={() => onAction?.(action, true)} disabled={!onAction}
            className="h-7 rounded bg-accent px-3 font-medium text-white hover:bg-accent/90 disabled:opacity-50">执行</button>
          <button type="button" onClick={() => onAction?.(action, false)} disabled={!onAction}
            className="h-7 rounded border border-line-strong px-3 text-1 hover:bg-selected">取消</button>
        </div>
      ) : (
        <div role="status" className="mt-1.5 text-2">
          {action.state === "running" && <p className="flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" />{action.progress ?? "执行中"}</p>}
          {action.state !== "running" && action.progress && <p className={action.state === "failed" ? "flex items-center gap-1.5 text-1" : undefined}>
            {action.state === "failed" && <AlertCircle className="h-3.5 w-3.5 shrink-0 text-error" />}{action.progress}</p>}
          {action.state === "cancelled" && !action.progress && <p className="text-3">已取消，没有执行。</p>}
          {progress}
        </div>
      )}
    </div>
  );
}

/**
 * Wall-clock waiting only: do not infer model activity or invent completion percentages.
 * `since` = 这一问是什么时候发出去的（毫秒时间戳）：离开又回来时接着原来的秒数走，不从 0 重数。
 */
export function AiWaiting({ progress, since }: { progress?: string | null; since?: number | null } = {}) {
  const elapsedOf = (started: number) => Math.max(0, Math.floor((Date.now() - started) / 1000));
  const [seconds, setSeconds] = useState(() => (since ? elapsedOf(since) : 0));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const started = since ?? Date.now();
    setSeconds(elapsedOf(started));
    const timer = window.setInterval(() => setSeconds(elapsedOf(started)), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  // 等久了多出一行说明：别让它掉到看不见的地方
  const long = seconds >= 20;
  useEffect(() => { if (long) box.current?.scrollIntoView?.({ block: "nearest" }); }, [long]);
  return <WaitingStatus seconds={seconds} progress={progress} boxRef={box} />;
}

export function WaitingStatus({ seconds, progress, boxRef }: { seconds: number; progress?: string | null; boxRef?: Ref<HTMLDivElement> }) {
  const elapsed = seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  return <div ref={boxRef} className="rounded border border-border px-3 py-2 text-xs text-muted-foreground">
    <p className="flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" />{progress || "请求已发送 · 等待结果"}<span aria-live="off"> · {elapsed}</span></p>
    {/* 等多久、能不能走开，一开始就说：带查数的一问常要一两分钟，用户不知道就会以为卡住、或者点去别的页面以为白问了 */}
    <p className="mt-1">要查数据的问题一般等一两分钟。可以先去看别的页面，回答好了会留在这里。</p>
    {seconds >= 20 && <p role="status" className="mt-1">{progress ? "执行状态来自本机服务。" : "结果尚未返回，暂时无法确认执行阶段。"}可用下方“停止”中止本轮等待。</p>}
  </div>;
}

/** 输入条：两个外壳共用（Enter 发送、Shift+Enter 换行） */
export function AiComposer({
  placeholder, disabled, onSend, onStop, highlighted = false, value, onValueChange,
}: {
  placeholder: string;
  disabled: boolean;
  onSend: (text: string) => void;
  onStop?: () => void;
  highlighted?: boolean;
  /** 传 value 时变成受控输入；首页用它把任务模板先填进来，而不是点击即发送。 */
  value?: string;
  onValueChange?: (text: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fire = () => {
    const v = value ?? ref.current?.value ?? "";
    if (!v.trim() || disabled) return;
    onSend(v);
    if (value !== undefined) onValueChange?.("");
    else if (ref.current) ref.current.value = "";
  };
  return (
    <div className={cn(
      "ai-composer border-t p-3",
      highlighted ? "border-warning/30 bg-warning/[0.035]" : "border-border/60",
    )}>
      <div className="flex items-end gap-2">
        <textarea
          ref={ref}
          aria-label="输入问题"
          onKeyDown={(e) => {
            // 🔴 中文输入法**选字期间**的 Enter 是"确认候选词"，不是"发送"。
            //    不挡的话，打到一半按回车会把没成词的拼音直接发出去并清空输入框 ——
            //    对中文用户是每天都会撞到的。`isComposing` 只在原生事件上有。
            if (isImeComposing(e)) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              fire();
            }
          }}
          // 填进来的长文字（任务模板、分步提示词）要看得见再发：按行数撑高，最多 8 行，再多就滚动
          rows={value ? Math.min(8, value.split("\n").length) : 1}
          value={value}
          onChange={(e) => onValueChange?.(e.currentTarget.value)}
          placeholder={placeholder}
          className={cn(
            "ai-input min-w-0 flex-1 resize-none rounded-lg border px-3 py-2 text-sm outline-none transition-colors",
            highlighted
              ? "border-warning/45 bg-warning/[0.075] placeholder:text-muted-foreground focus:border-warning/70 focus:bg-warning/[0.11]"
              : "border-border bg-background/55 focus:border-primary/50 focus:bg-background/75",
          )}
        />
        {onStop ? <button type="button" onClick={onStop}
          className="ai-send shrink-0 rounded border border-line-strong px-3 py-2 text-1 hover:bg-layer">
          停止
        </button> : <button type="button" onClick={fire} disabled={disabled}
          className="ai-send shrink-0 rounded-lg bg-selected px-3 py-2 text-1 hover:bg-layer disabled:opacity-40">
          发送
        </button>}
      </div>
      {onStop && <p className="mt-2 text-micro text-muted-foreground">可先写下一问，当前回答结束后手动发送；草稿不会自动提交。</p>}
    </div>
  );
}
