import { backtestSourceKey, backtestJobParams, pendingBacktestTurn, readPendingTurn, savePendingTurn } from "../lib/backtestLocation";
import {BacktestProgress} from '../components/BacktestProgress';
import { SimulationTrace } from "../components/SimulationTrace";
import {BacktestOutcome} from '../components/BacktestOutcome';
import { useEffect, useRef, useState } from "react";
import { backtestSymbol } from "@/lib/researchTools";
import { Link, useSearchParams } from "react-router-dom";
import { BacktestStarters } from "../components/BacktestStarters";
import { Bot, Loader2, Plus, Send, UserRound } from "lucide-react";
import {ReportAnswer} from "../components/ReportAnswer";

import { PageHeader } from "@/components/ui/PageHeader";
import { IconButton } from "@/components/ui/IconButton";
import { InfoButton } from "@/components/ui/InfoButton";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { ReportHistory } from "@/components/ui/ReportHistory";
import { JourneyLink } from "../components/JourneyLink";
import { BacktestCharts } from "@/components/BacktestCharts";
import { backend, ApiError, friendlyAgentError } from "@/lib/backend";
import { useDraft } from "@/lib/useDraft";
import { hydrateNotes, loadNotes, type Note } from "@/lib/notes";
import { appendixMarkdown, parseBacktestView, type BacktestView } from "@/lib/backtestView";
import { useAiPage } from "../../../core/ai/pageContext";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { maskPrivateText } from "@/lib/privacy";
import { isImeComposing } from '../../../core/lib/hotkeys';

interface Message { id: string; role: "user" | "agent"; content: string }
// #34：明文局域网页面不提供 crypto.randomUUID；这里只生成 UI 标识，不作为鉴权凭据。
const id = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const session = () => `bt-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.slice(0, 24);

export function BacktestFigures({view,hide}:{view:BacktestView|null;hide:boolean}) {
  if(hide)return view?<p role="status" className="text-caption text-3">隐私模式已隐藏权益曲线和费用明细。</p>:null;
  return <>{view && <BacktestCharts view={view} />}</>;
}

export function BacktestInput({draft,hide,running,onChange,onSend}:{draft:string;hide:boolean;running:boolean;onChange:(v:string)=>void;onSend:()=>void}) {
  return <textarea aria-label="回测问题" value={hide?(draft?"••••":""):draft}
    onChange={e=>{ if(!hide)onChange(e.target.value); }}
    onKeyDown={e=>{ if(!hide && e.key==="Enter" && !e.shiftKey && !isImeComposing(e)){e.preventDefault();onSend();} }}
    disabled={running||hide} rows={2}
    placeholder={hide?"退出隐私模式后可编辑和发送":"例如：验证过去五年，某个均线策略在贵州茅台上是否跑赢买入持有…"} title="Enter 发送，Shift+Enter 换行"
    className="max-h-36 min-h-[52px] flex-1 resize-none bg-transparent px-2 py-1.5 text-body outline-none placeholder:text-3 disabled:opacity-50" />;
}

export function Backtest() {
  const [params]=useSearchParams();
  return <BacktestWorkspace key={backtestSourceKey(params)} />;
}
function BacktestWorkspace() {
  const [params,setParams]=useSearchParams();
  const stock = backtestSymbol(params);
  const jobId=params.get("job")??"";
  const pendingKey = 'askill:backtest:pending:' + backtestSourceKey(params);
  const [restored] = useState(() => jobId ? null : readPendingTurn(pendingKey));
  const pending = useRef(restored);
  const [jobPhase,setJobPhase]=useState("正在提交");
  const [jobStarted,setJobStarted]=useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  // 没发出去的话留草稿（刷新后回来还在）；发出去或开新会话就删
  const [draft, setDraft] = useDraft(`backtest-chat:${backtestSourceKey(params)}`, restored?.text ?? "");
  const [running, setRunning] = useState(Boolean(jobId));
  const [notes, setNotes] = useState<Note[]>(loadNotes);
  const [archiveError, setArchiveError] = useState("");
  const [lastReport, setLastReport] = useState("");
  // 隐私模式：对话里自己写的股数、金额只在屏幕上遮（审计第三轮 C2）
  const { on: hide } = usePrivacyMode();
  const shown = (t: string) => (hide ? maskPrivateText(t) : t);
  // 最近一次回测的图表数据（工具原样返回，只在当次会话显示；归档里保留附表）
  const [view, setView] = useState<BacktestView | null>(null);
  const [result,setResult]=useState<unknown>(null);
  const sessionRef = useRef(restored?.session ?? session());
  const sendVersion=useRef(0);
  const previousJob=useRef(jobId);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [messages, running]);
  useEffect(() => () => { sendVersion.current++; }, []);
  useAiPage({
    key: "backtest-agent", title: "AI 回测",
    context: (!hide && lastReport) || "回测 Agent：先通过对话厘清假设与规则，再调用真实回测工具，完成后自动生成并归档报告。",
    suggestions: ["这份回测最关键的限制是什么", "结果相对基准说明什么", "这个假设还缺哪种验证"],
  });

  const reset = () => {
    if(running)return;
    setParams({}, {replace:true});
    sessionRef.current = session();
    pending.current = null;
    savePendingTurn(pendingKey, null);
    setMessages([]); setDraft(""); setRunning(false); setArchiveError(""); setLastReport(""); setView(null);setResult(null);
  };

  useEffect(()=>{
    const switched = Boolean(previousJob.current && jobId && previousJob.current !== jobId);
    previousJob.current = jobId;
    if (switched) { setMessages([]); setDraft(""); setArchiveError(""); }
    if(!jobId)return;
    let gone=false;let timer:ReturnType<typeof setTimeout>;
    setRunning(true);setView(null);setResult(null);setLastReport("");
    const poll=async()=>{
      try{
        const job=await backend.guidedJob(jobId);
        if(gone)return;
        if(!job.key.startsWith('guided:backtest:')){setRunning(false);setArchiveError('任务类型不匹配，请从任务中心打开正确任务。');return;}
        setArchiveError('');
        sessionRef.current=job.key.split(':')[2]!;
        setJobStarted(Date.parse(job.created_at));
        const events=job.events??[];
        const computed=events.find(r=>r.event.type==="guided_data")?.event.value;
        if(computed){setResult(computed);setView(parseBacktestView(computed));}
        setJobPhase([...events].reverse().find(r=>r.event.type==='guided_phase')?.event.phase??'catalog');
        if(['running','cancelling'].includes(job.status)){timer=setTimeout(poll,1500);return;}
        setRunning(false);
        const out=[...events].reverse().find(r=>r.event.type==='guided_result')?.event.reply;
        if(out?.status==='needs_input')setMessages(m=>[...m,{id:id(),role:'agent',content:out.message}]);
        else if(out?.status==='complete'){
        const parsed = parseBacktestView(out.tool_result);
        const appendix = parsed ? appendixMarkdown(parsed) : "";
        const archive = [
          `# ${out.title}`, "", "## 回测问题", "", out.question,
          "", "## 回测假设", "", out.hypothesis,
          "", "## 回测逻辑", "", ...out.logic.map((x) => `- ${x}`),
          "", "## 回测结果", "", out.report,
          ...(appendix ? ["", appendix] : []),
        ].join("\n");
        setLastReport(archive);
        setView(parsed);
        setResult(out.tool_result);
        setMessages((m) => [...m, { id: id(), role: "agent", content: `${out.message}\n\n${archive}` }]);
        try { await hydrateNotes(); if(!gone)setNotes(loadNotes()); }
        catch (e) { if(!gone)setArchiveError(`报告已经生成，但记录列表未刷新：${e instanceof Error ? e.message : String(e)}`); }
        }
        else setMessages(m=>[...m,{id:id(),role:'agent',content:job.status==='cancelled'?'本轮已中止，未生成完整报告。':job.error??'任务未完成，请重新发起。'}]);
        if(job.status==='failed'&&out)setArchiveError('结果已保留在任务中心，但归档未完成。');
      }catch(e){
        if(e instanceof ApiError&&e.status===404){if(!gone){setRunning(false);setArchiveError("任务不存在，请从任务中心重新选择。");}return;}
        if(!gone){setArchiveError('任务状态暂未更新，后台继续运行。可到任务中心查看。');timer=setTimeout(poll,3000);}
      }
    };
    void poll();return()=>{gone=true;clearTimeout(timer);};
  },[jobId]);

  const send = async () => {
    const text=draft.trim();if(hide||!text||running)return;
    const version=++sendVersion.current;
    setParams(previous=>backtestJobParams(previous), {replace:true});
    setRunning(true);setArchiveError('');setDraft('');setResult(null);setView(null);setLastReport('');setJobStarted(Date.now());setJobPhase('catalog');
    const submission = pendingBacktestTurn(pending.current, sessionRef.current, text, id);
    pending.current = submission;
    savePendingTurn(pendingKey, submission);
    setMessages(m=>m.some(row=>row.id===submission.turn) ? m : [...m,{id:submission.turn,role:'user',content:text}]);
    try{
      const job=await backend.startGuidedJob('backtest',submission.session,submission.turn,text);
      if(version===sendVersion.current){
        setParams(previous=>backtestJobParams(previous,job.id),{replace:true});
        pending.current=null;
        savePendingTurn(pendingKey,null);
      }
    }catch(e){if(version===sendVersion.current){setRunning(false);setDraft(text);setArchiveError(friendlyAgentError(e));}}
  };

  return (
    <div className="space-y-5">
      <PageHeader title="AI 回测" actionsLabel="AI 回测工具"
        info={<InfoButton label="AI 回测说明">
          <p>战法库的规则编辑器写不出来的问题，比如均线、指标、单只股票、自定义区间，用对话让 AI 调回测工具：它先补问缺的条件，再调用正式回测工具，报告写明问题、假设、逻辑和结果，自动存进研究记录。</p>
          <p>可以离开或刷新页面，任务在后台继续；完整结果保留在任务中心，报告由服务端归档。</p>
        </InfoButton>}
        actions={messages.length > 0 && <ToolbarGroup><IconButton primary label="新建会话" icon={<Plus />} noTooltip disabled={running} onClick={reset}>新建会话</IconButton></ToolbarGroup>} />


      {messages.length||jobId||running?<details className="mb-3 text-caption"><summary className="cursor-pointer text-2 hover:text-1">实验预设与规则说明</summary><div className="mt-3"><BacktestStarters symbol={stock} draft={hide?"":draft} disabled={running||hide} onChoose={text=>setDraft(text)}/></div></details>:<BacktestStarters symbol={stock} draft={hide?"":draft} disabled={running||hide} onChoose={text=>setDraft(text)} />}
      <BacktestOutcome result={result} hide={hide}/>
      {jobId&&<SimulationTrace key={jobId} job={jobId} result={result} hide={hide} view={view}/>}
      <section className="ai-surface overflow-hidden">
        <div className="ai-surface-header flex h-10 items-center gap-2 px-4">
          <Bot className="h-4 w-4 text-2" strokeWidth={1.75} />
          <p className="text-body font-semibold">回测 Agent</p>
        </div>

        <div className="max-h-[620px] space-y-4 overflow-y-auto px-4 py-4">
          {messages.length === 0 && !running && <div className="mx-auto flex max-w-xl flex-col items-center py-5 text-center">
            <p className="text-title font-medium text-1">想验证什么，直接说。</p>
            <p className="mt-2 text-body leading-6 text-2">AI 会先确认标的、区间和规则，再调用回测工具。</p>
            <Link className="mt-2 text-sm text-accent" to="/modes/tactics?lib=preset">验证首板、连板等规则？去战法回测 →</Link>
          </div>}
          {hide && (messages.length>0 || !!draft) && <p role="status" className="text-caption text-3">隐私模式已隐藏对话、草稿与报告正文。退出后可继续编辑。</p>}
          {!hide && messages.map((m) => <div key={m.id} className={`flex gap-3 ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            {m.role === "agent" && <div className="mt-1 grid h-6 w-6 shrink-0 place-items-center rounded bg-layer text-2"><Bot className="h-3.5 w-3.5" strokeWidth={1.75} /></div>}
            <div className={`max-w-[86%] px-3 py-2 text-body leading-6 ${m.role === "user" ? "ai-message-user" : "ai-message-assistant"}`}>
              {m.role === "agent" ? <details open><summary className="cursor-pointer text-caption text-2 hover:text-1">{m.content.length<2400?'AI 回复':'完整报告、假设与数据口径'}</summary><div className="prose prose-sm dark:prose-invert mt-2 max-w-none prose-table:text-sm"><ReportAnswer content={shown(m.content)} displayName={hide ? maskPrivateText : undefined} /></div></details> : <div className="whitespace-pre-wrap">{shown(m.content)}</div>}
            </div>
            {m.role === "user" && <div className="mt-1 grid h-6 w-6 shrink-0 place-items-center rounded bg-layer text-3"><UserRound className="h-3.5 w-3.5" strokeWidth={1.75} /></div>}
          </div>)}
          {running && <div className="flex items-center gap-3 text-body text-2">
            <div className="grid h-6 w-6 place-items-center rounded bg-layer text-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /></div>
            <BacktestProgress canCancel={Boolean(jobId)} phase={jobPhase} startedAt={jobStarted} onCancel={async()=>{if(jobId){try{await backend.cancelBackgroundJob(jobId);}catch{setArchiveError('中止请求未送达，请重试。');throw Error('cancel_failed');}}}}/>
          </div>}
          <div ref={bottomRef} />
        </div>

        <div className="ai-composer border-t border-line p-3">
          {stock && !hide && !running && !messages.length && <div className="mb-2 text-caption text-2">
            {draft ? "来自 " + stock + "，发送前请核对草稿中的标的和规则。" :
              <button type="button" className="text-accent" onClick={e => {
                setDraft("请用日线验证 " + stock + " 过去三年 MA20 高于 MA60 时持有、低于时空仓的表现。请先确认资金和费用假设，再与买入持有对比。");
                e.currentTarget.closest(".ai-composer")?.querySelector("textarea")?.focus();
              }}>用 {stock} 填写均线回测示例，可修改后发送</button>}
          </div>}
          <div className="ai-input flex items-end gap-2 border p-1.5">
            <BacktestInput draft={draft} hide={hide} running={running} onChange={setDraft} onSend={()=>void send()}/>
            <button onClick={() => void send()} disabled={hide || !draft.trim() || running}
              className="ai-send grid h-8 w-8 shrink-0 place-items-center rounded transition-opacity disabled:opacity-35" aria-label="发送">
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </div>
          {running && <p className="mt-2 text-center text-caption text-3">可离开页面，进度与结果保留在任务中心。</p>}
          {archiveError && <p className="mt-2 text-center text-caption text-1 err-icon">{archiveError}</p>}
        </div>
      </section>

      <BacktestFigures view={view} hide={hide}/>

      {jobId && <p className="mb-3 text-caption"><JourneyLink className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/tasks?job=${encodeURIComponent(jobId)}`}>返回本轮任务</JourneyLink></p>}
      {!hide && <ReportHistory kind="回测" notes={notes} onChange={setNotes} />}
      <Disclaimer />
    </div>
  );
}
