/**
 * 把 Core 的 AI 入口接到这个垂类上 —— **只提供"行业知道、Core 不知道"的那部分**：
 * 怎么连后端、免责声明怎么说、回答下面挂什么按钮、没配模型时往哪儿引导。
 *
 * 🔴 Core 那边一个行业词都不许有（前端边界棘轮会红），所以文案在这儿而不是那儿。
 */
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Settings } from "lucide-react";

import { AiConsole } from "../../../../core/ai/AiConsole";
import { AiDock, AiDockTrigger } from "../../../../core/ai/AiDock";
import type { AiAction, AiReply } from "../../../../core/ai/useAiChat";
import type { AiPage } from "../../../../core/ai/pageContext";
import { backend } from "@/lib/backend";
import { useAiRuntime } from "@/hooks/useAiRuntime";
import { ObservationDraftButton } from "@/components/ui/ObservationDraftButton";
import { SaveNoteButton } from "@/components/ui/SaveNoteButton";
import { ChatAnswer } from "./ChatAnswer";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { maskPrivateText } from "@/lib/privacy";
import { sourcesMarkdown } from "@/lib/chatSources";
import { aiSourceName } from "@/lib/aiConnection";
import { JourneyLink } from "@/components/JourneyLink";
import { readAiRuntime, type AiRuntimeRead } from "@/lib/llmStore";

const renderReply = (reply: string) => <ChatAnswer content={reply} />;

/** AI 面板上的连接状态：以真实保存并测通的接入为准，和侧栏的状态一致 */
function runtimeLabel(runtime: AiRuntimeRead): string {
  if (runtime.status !== "ok" || !runtime.config) return "未接入";
  return `已接入 ${aiSourceName(runtime.config.source.provider)}`;
}

/** 隐私模式开着时，对话里自己的金额和股数显示成 ••••（发给 AI 的仍是原文） */
function usePrivateDisplay() {
  const { on } = usePrivacyMode();
  return on ? maskPrivateText : undefined;
}

/**
 * 研究提案 → 动作卡：写明要启动什么、大概多久、会不会用额度。用户点「执行」才真的启动（见 runAction）。
 * 🔴 以前是 window.confirm：挡住整页、写不下细节、取消了也不留记录。
 */
export function researchAction(task: { id: string; symbol: string; company_name?: string; endpoints: string }, source: string | null): AiAction {
  const full = task.endpoints === "full";
  const name = task.company_name ? `${task.company_name}（${task.symbol}）` : task.symbol;
  return {
    id: `research:${task.id}`,
    kind: "start_research",
    title: `启动${full ? "完整" : "核心"}研究：${name}`,
    details: [
      { label: "任务", value: full ? "六阶段研究：公司画像 → 财务 → 一致预期 → 估值 → 风险 → 成稿" : "核心研究：公司画像、财务和估值的关键数据" },
      { label: "预计耗时", value: full ? "数十分钟或更久，取决于取数和模型响应" : "几分钟到十几分钟，取决于取数和模型响应" },
      { label: "额度", value: `会消耗${source ? ` ${source} ` : "你接入的 AI "}的额度，在后台运行` },
      { label: "写入", value: "研究归档（研究页可查看、取消）" },
    ],
    state: "pending",
    args: { proposal: task.id, symbol: task.symbol },
  };
}

/** 发一轮对话 —— 两个入口共用同一条通道 */
async function sendTurn({ message, session, signal, onProgress }: { message: string; session: string; signal: AbortSignal; onProgress?: (text: string) => void }): Promise<AiReply> {
  const r = await backend.chat(message, session, signal, undefined, onProgress);
  const runtime = readSource();
  const actions = (r.pending_research ?? []).map((task) => researchAction(task, runtime));
  // 回答下面列「本轮来源」:查了哪些数据(哪个来源、什么时候取的)、读了哪些网页和资料,一条没查也要说
  const activity = sourcesMarkdown(r);
  // 触发产出红线被删掉的行要**说出来**：不说的话，用户看到的是一段被悄悄剪过的回答
  const content = r.redacted
    ? `${r.reply}\n\n> 有 ${r.redacted} 行触发产出红线被移除（不给操作建议）。${activity}`
    : r.reply + activity;
  return actions.length ? { content, actions } : content;
}

/** 动作卡「执行」：确认研究启动；返回任务编号 */
async function runAction(action: AiAction, signal: AbortSignal): Promise<Partial<AiAction>> {
  if (action.kind !== "start_research") throw new Error("不认识的动作");
  try {
    const started = await backend.confirmChatResearch(String(action.args?.proposal ?? ""), signal);
    return { state: "done", progress: "已启动，在后台运行", args: { ...action.args, run: started.run_id } };
  } catch (e) {
    throw new Error(`没能确认研究是否启动（${e instanceof Error ? e.message : String(e)}）。先到研究页核对任务列表，避免重复启动。`);
  }
}

/** 当前接入的 AI 叫什么（动作卡上写「会消耗 xx 的额度」） */
const readSource = () => {
  const r = readAiRuntime();
  return r.status === "ok" && r.config ? aiSourceName(r.config.source.provider) : null;
};

/** 动作卡执行后原地显示进度：轮询研究状态，每 5 秒一次，结束就停 */
function ResearchProgress({ action }: { action: AiAction }) {
  const run = typeof action.args?.run === "string" ? action.args.run : null;
  const [status, setStatus] = useState<{ text: string; done: boolean } | null>(null);
  useEffect(() => {
    if (!run) return;
    let alive = true;
    let timer = 0;
    const tick = async () => {
      try {
        const st = await backend.researchStatus(run);
        if (!alive) return;
        const doneStages = st.stages.filter((x) => x.status === "done" || x.status === "completed").length;
        const done = ["completed", "failed", "cancelled"].includes(st.status ?? "");
        setStatus({ text: done ? (st.status === "completed" ? "已完成" : st.failure?.message ?? "没有完成") : `进行中 · ${doneStages}/${st.stages.length || 6} 阶段`, done });
        if (!done) timer = window.setTimeout(tick, 5000);
      } catch { if (alive) { setStatus({ text: "进度暂时读不到，可到研究页查看", done: false }); timer = window.setTimeout(tick, 15000); } }
    };
    void tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [run]);
  if (!run) return null;
  return <p className="mt-1 flex flex-wrap items-center gap-x-2">
    <span className="font-mono text-micro text-3">{run}</span>
    {status && <span className="text-2">{status.text}</span>}
    <JourneyLink to={`/research?symbol=${encodeURIComponent(String(action.args?.symbol ?? ""))}`} className="text-1 underline-offset-2 hover:underline">在研究页查看</JourneyLink>
  </p>;
}

/** 页面没登记快捷问题时的 3 个：按栏目给，不放「这个产品能干什么」这类泛泛的问题 */
export function pageSuggestions(pathname: string): string[] {
  if (pathname.startsWith("/shortline/themes")) return ["这个题材里谁是核心、谁是跟风？依据是什么", "和上一个交易日比，题材强度变了多少", "题材里今天首次涨停的有哪些"];
  if (pathname.startsWith("/shortline")) return ["今天情绪处在哪个阶段？列出依据", "连板梯队哪一档断层最明显", "明天最该验证的三个条件"];
  if (pathname.startsWith("/watch")) return ["昨日涨停股今天的晋级和炸板情况", "自选里异动最大的三只，原因是什么", "盘中有哪些需要注意的风险信号"];
  if (pathname.startsWith("/workbench") || pathname.startsWith("/research") || pathname.startsWith("/debate") || pathname.startsWith("/s/")) return ["这只股近 20 日的量价结构", "最近的公告和资讯要点", "和所属题材的龙头比强弱"];
  if (pathname.startsWith("/distillation") || pathname.startsWith("/player-analysis")) return ["他的打法核心是什么，哪几条常用打法用得最多", "他说过的和交割单里做的，哪里不一样", "他的方法在什么行情下失效"];
  // 成交、持仓、金额不交给 AI（PERSONAL_TRADES_TO_AI = false）：这两页的快捷问题不能暗示 AI 看得到它们。
  // 「我的股票」只给自选和观察条件；交易日志什么都不给，只问通用的复盘方法。
  if (pathname.startsWith("/my-stocks")) return ["自选里最近有公告或公司事件的是哪几只", "我的观察条件里哪几条快到复核日了", "自选里哪几只属于同一个题材"];
  if (pathname.startsWith("/journal")) return ["短线怎么给自己定止损和仓位规矩", "计划外的交易一般怎么复盘", "情绪弱的日子怎么控制出手"];
  return ["这一页最重要的三个数字", "和上一个交易日比有什么变化", "这一页数据的口径和来源"];
}

const setupLink = () => (
  <Link
    to="/settings"
    className="flex h-8 items-center justify-center gap-2 rounded border border-line-strong px-3 text-sm font-medium text-1 hover:bg-layer"
  >
    <Settings className="h-3.5 w-3.5" strokeWidth={1.75} /> 接入 AI
  </Link>
);

const replyActions = (reply: string, question: string) => (
  <div className="mt-1.5">
    <SaveNoteButton kind="问 Agent" title={`问 Agent · ${question.slice(0, 24) || "对话"}`} content={reply} />
    <ObservationDraftButton reply={reply} question={question} />
  </div>
);

/** 底部控制台：一条长期对话，跟着你翻页一起走 */
export function FinanceAiConsole({ open, onClose }: { open: boolean; onClose: () => void }) {
  const runtime = useAiRuntime();
  const displayText = usePrivateDisplay();
  return (
    <AiConsole
      open={open}
      onClose={onClose}
      configured={runtime.status === "ok"}
      copy={{
        title: "研究助手",
        runtime: runtimeLabel(runtime),
        placeholder: "问点什么（Shift+Enter 换行）",
        notice: "直接交代任务：AI 可联网搜索、读取网页、取数、计算并查询研究记录。回答附实际工具记录，不构成投资建议。",
        suggestions: ["帮我理一下最近在关注什么", "我该补哪些功课", "最近的复盘里反复出现的问题"],
      }}
      send={sendTurn}
      renderReplyActions={replyActions}
      renderReply={renderReply}
      renderSetup={setupLink}
      displayText={displayText}
    />
  );
}

export function FinanceAiDock() {
  const runtime = useAiRuntime();
  const displayText = usePrivateDisplay();
  const { pathname } = useLocation();
  return (
    <AiDock
      suggestionsFor={(_page: AiPage) => pageSuggestions(pathname)}
      runAction={runAction}
      renderActionProgress={(a) => a.kind === "start_research" ? <ResearchProgress action={a} /> : null}
      configured={runtime.status === "ok"}
      copy={{
        trigger: "AI",
        panel: "研究助手",
        runtime: runtimeLabel(runtime),
        placeholder: "问这一页",
        notice: "AI 可结合当前页面联网搜索、读取网页、获取数据和运行分析工具；会显示实际调用记录。不构成投资建议。",
      }}
      send={sendTurn}
      renderReplyActions={replyActions}
      renderReply={renderReply}
      renderSetup={setupLink}
      displayText={displayText}
    />
  );
}

/** 顶栏上的 AI 入口 */
export function FinanceAiTrigger() {
  return <AiDockTrigger label="AI" />;
}
