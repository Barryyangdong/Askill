import { useEffect, useRef, useState } from "react";
import { Play, Square, CheckCircle2, Circle, AlertTriangle } from "lucide-react";
import { useAiPage } from "../../../core/ai/pageContext";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { FormActions, FormField, FormToolbar } from "@/components/ui/FormToolbar";
import { ReportHistory } from "@/components/ui/ReportHistory";
import { ObservationDraftButton } from "./ui/ObservationDraftButton";
import { DebateConclusion } from "./DebateConclusion";
import { DebateReport } from "./DebateReport";
import { DebateProgress } from "./DebateProgress";
import { previousDebate } from "../lib/debateHistory";
import { debateStream, type DebateStage } from "@/lib/agents";
import { backend, type DebateNumberAudit, type DebateStage as BackendStage } from "@/lib/backend";
import { hydrateNotes, loadNotes, type Note } from "@/lib/notes";
import { marketOfSymbol, normalizeMarketSymbol } from "@/lib/marketSymbol";
import { storageGet, storageSet } from "@/lib/storage";

interface StageBox {
  stage: DebateStage;
  label: string;
  content: string;
  done: boolean;
  status?: BackendStage["status"];
  started_at?: string;
  finished_at?: string;
  /** 这一段里数字的着落（后端就地自查的结果） */
  audit?: DebateNumberAudit;
  /** 没完成时后端给的原因（模型那边的报错、超时、被中止） */
  error?: string;
}

// 多方、空方只用左侧细线的明暗区分——刻意不用红绿，
// 免得和 A 股「红涨绿跌」撞车被读成涨跌信号；也不用彩色底。
const STAGE_TONE: Record<DebateStage, string> = {
  bull: "border-[hsl(var(--text-2))]",
  bull_rebut: "border-[hsl(var(--text-2))]",
  bull_reply: "border-[hsl(var(--text-2))]",
  bear: "border-[hsl(var(--text-4))]",
  bear_rebut: "border-[hsl(var(--text-4))]",
  bear_reply: "border-[hsl(var(--text-4))]",
  referee: "border-line-strong",
};

const DOSSIER_HINT = "多空双方拿到的是同一份接口实时拉取的数据，谁也不能靠编数字赢。";

export function DebateDossier({ progress, missing }: { progress: { title: string; ok: boolean }[]; missing: string[] }) {
  if (!progress.length && !missing.length) return null;
  return <div className="mt-4 border-t border-line pt-3">
    <p className="mb-2 text-caption text-3">{DOSSIER_HINT}</p>
    <div className="flex flex-wrap gap-x-4 gap-y-1.5">{progress.map(p => <span key={p.title} className="inline-flex items-center gap-1 text-caption text-2">{p.ok ? <CheckCircle2 className="h-3 w-3 text-2" strokeWidth={1.75} /> : <Circle className="h-3 w-3 text-4" strokeWidth={1.75} />}{p.title}</span>)}</div>
    {missing.length > 0 && <p className="mt-2 text-caption text-warn">资料限制：{missing.join("、")}（双方立论时不得臆测这部分）</p>}
  </div>;
}
export function restoredDebateRounds(value: unknown, fallback: number): number {
  return value === 1 || value === 2 ? value : fallback;
}


/**
 * 这一段里数字的着落。
 *
 * 🔴 **三档分开显示**：「对得上资料包」「写了算式且重算通过」「两样都不是」
 *    是三种不同的可信度，合成一个「有 N 个数字」等于什么都没说。
 * 🔴 `badMath` 是唯一能断言「这里错了」的一类 —— 算式是它自己写的，结果对不上。
 *    实测抓到过同比算反方向（写 +0.2%，实为 −2.04%）。这一条必须显眼。
 * ⚠️ 「没着落」**不等于错**（可能只是没写算式），所以措辞是「没有交代出处」而不是「错」。
 */
export function AuditBar({ a }: { a: DebateNumberAudit }) {
  if (!a.total && !a.badMath.length) return null;
  return (
    <div className="mt-3 border-t border-line pt-2 text-caption">
      {a.badMath.length > 0 && (
        <div className="mb-1.5 rounded bg-error/[0.08] p-2">
          <Notice tone="error" className="font-semibold text-1">
            这一段有 {a.badMath.length} 处算式重算对不上（算式是它自己写的）：
          </Notice>
          <ul className="mt-1 space-y-0.5 num text-2">
            {a.badMath.slice(0, 4).map((b, i) => (
              <li key={i}>
                「{b.raw}」→ 重算应为 <b className="text-error">
                  {b.recomputed.toFixed(2)}{b.percent ? "%" : ""}
                </b>
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* 待核对的数字逐个列出来：不让人自己在正文里找哪些数资料里没有 */}
      {!!a.unsourced?.length && <p className="mb-1 leading-relaxed text-2" role="note">
        资料里找不到、也没写算式的数字：<span className="num text-1">{a.unsourced.join("、")}</span>{a.loose > a.unsourced.length ? ` 等 ${a.loose} 处` : ""}
      </p>}
      <details className="text-3">
        <summary className="cursor-pointer py-1 hover:text-1">数字复核 · 来源吻合 {a.bound} · 自算通过 {a.derived} · <span className={a.loose ? "text-warn" : ""}>待核对 {a.loose}</span></summary>
        <p className="mt-1 leading-relaxed">共识别 {a.total} 个数字。来源吻合只表示数值与共同资料一致；自算通过只表示已写明的算式重算一致；待核对不等于错误。资料期、口径及结论仍需单独判断。</p>
      </details>
    </div>
  );
}


/**
 * 辩论本体：股票由外面选好传进来。
 * `active`：正在显示（藏起来时不登记 AI 上下文）；`onBusy`：告诉外面辩论在不在跑。
 */
export function Debate({ symbol, active = true, onBusy }: { symbol: string; active?: boolean; onBusy?: (busy: boolean) => void }) {
  const code = normalizeMarketSymbol(symbol) ?? "";
  const market = marketOfSymbol(code);
  /** 下面显示的这场辩论是哪只的（开始那一刻定下，跑的中途换股票也不变） */
  const [runCode, setRunCode] = useState("");
  const [rounds, setRounds] = useState(2);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  runningRef.current = running;
  useEffect(() => { onBusy?.(running); }, [running, onBusy]);
  const [status, setStatus] = useState("");
  const [progress, setProgress] = useState<{ title: string; ok: boolean }[]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  const [stages, setStages] = useState<StageBox[]>([]);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const lastActivity = useRef(Date.now());
  const [dossierReady, setDossierReady] = useState(false);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const [notes, setNotes] = useState<Note[]>(loadNotes);
  const abortRef = useRef<AbortController | null>(null);
  const stagesRef = useRef<StageBox[]>([]);
  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const updateStages = (fn: (rows: StageBox[]) => StageBox[]) => {
    const next = fn(stagesRef.current);
    stagesRef.current = next;
    setStages(next);
  };

  const reset = () => {
    stagesRef.current = [];
    setStartedAt(0);
    setDossierReady(false);
    setStatus(""); setProgress([]); setMissing([]); setStages([]); setError(""); setSaved(false);
  };
  // 换了股票、又没在跑：上一只的辩论收起来（结果已自动归档在下面的历史里）
  useEffect(() => {
    if (!runningRef.current && runCode && runCode !== code) { reset(); setRunCode(""); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);
  useEffect(() => {
    let cancelled = false;
    void backend.backgroundJobs().then(jobs => {
      const job = jobs.find(j => j.key === `debate:${code}` && ["running", "cancelling"].includes(j.status));
      if (!cancelled && job && !runningRef.current) void start(job.id);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [code]);
  // Refresh restores confirmed output; it never silently starts more model calls.
  useEffect(() => {
    if (!code || runningRef.current) return;
    try {
      const cached = JSON.parse(storageGet(`askill-debate:${code}`) ?? "null");
      if (cached?.version !== 1 || cached.state?.symbol !== code || !Array.isArray(cached.state.stages) || !Number.isFinite(cached.startedAt) || !Number.isFinite(cached.savedAt)) return;
      const rows = cached.state.stages.filter((s: BackendStage) => s && typeof s.id === "string" && typeof s.label === "string" && typeof s.text === "string").map((s: BackendStage) => ({
        stage: s.id as DebateStage, label: s.label, content: s.text, done: s.status === "done", status: s.status, audit: s.audit, error: s.error, started_at: s.started_at, finished_at: s.finished_at,
      }));
      updateStages(() => rows);
      setRounds(current => restoredDebateRounds(cached.rounds, current));
      setRunCode(code); setStartedAt(cached.startedAt); setNow(cached.savedAt); setDossierReady(true); setMissing(cached.state.gaps ?? []);
      setStatus(cached.state.outcome === "completed" ? "已恢复上次辩论结果" : "已恢复上次未完成的内容；未完成环节需重新开始");
    } catch { /* Malformed or unavailable local cache does not block a fresh run. */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);


  async function start(resumeId?: string) {
    const c = code;
    if (!/^\d{6}$/.test(c)) { setError("多空辩论目前只支持 A 股，请在页头选一只 A 股"); return; }
    reset();
    setRunCode(c);
    setRunning(true);
    const begun = Date.now(); setStartedAt(begun); setNow(begun); lastActivity.current = begun;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const final = await debateStream(c, rounds, {
        onActivity: () => { if (abortRef.current === ctrl) lastActivity.current = Date.now(); },
        onState: state => {
          if (abortRef.current !== ctrl) return;
          storageSet(`askill-debate:${c}`, JSON.stringify({ version: 1, state, rounds, startedAt: begun, savedAt: Date.now() }));
          updateStages(rows => state.stages.map(stage => ({
            stage: stage.id as DebateStage, label: stage.label, status: stage.status,
            done: stage.status === "done", audit: stage.audit, error: stage.error,
            started_at: stage.started_at, finished_at: stage.finished_at,
            content: stage.text || (stage.status === "running" ? rows.find(row => row.stage === stage.id)?.content ?? "" : ""),
          })));
        },
        onPreview: (stage, text) => {
          if (abortRef.current === ctrl) updateStages(rows => rows.map(row => row.stage === stage && !row.done ? { ...row, content: text } : row));
        },
        onStatus: (message) => { if (abortRef.current === ctrl) setStatus(message); },
        onDossierProgress: (title, ok, loaded, total) => {
          if (abortRef.current !== ctrl) return;
          setStatus(`正在拉取客观事实底稿… ${loaded}/${total}`);
          setProgress((p) => [...p, { title, ok }]);
        },
        onDossierReady: (_sections, miss) => {
          if (abortRef.current === ctrl) { setDossierReady(true); setMissing(miss); setStatus("底稿就绪，辩论开始"); }
        },
        onStageStart: (stage, label) => {
          if (abortRef.current === ctrl) updateStages((s) => s.some(b => b.stage === stage) ? s : [...s, { stage, label, content: "", done: false, status: "running" }]);
        },
        onDelta: (stage, text, audit) => {
          if (abortRef.current === ctrl) updateStages((s) => s.map((b) => (b.stage === stage && !b.done ? { ...b, content: b.content + text, ...(audit ? { audit } : {}) } : b)));
        },
        onStageDone: (stage, _label, content) => {
          if (abortRef.current === ctrl) updateStages((s) => s.map((b) => (b.stage === stage && !b.done ? { ...b, content, done: true } : b)));
        },
        onError: (message, stage) => {
          if (abortRef.current === ctrl) setError(stage ? `${stagesRef.current.find(s => s.stage === stage)?.label ?? stage}：${message}` : message);
        },
      }, ctrl.signal, previousDebate(notes, c, begun), resumeId);
      if (abortRef.current === ctrl && !ctrl.signal.aborted && final?.done
          && final.outcome !== "failed" && final.outcome !== "cancelled" && stagesRef.current.some((s) => s.done)) {
        try {
          await hydrateNotes(); setNotes(loadNotes());
          setSaved(true);
          setStatus(final.outcome === "completed" ? "辩论完成，报告已自动归档" : "辩论结束（有环节未完成），现有报告已自动归档");
        } catch (e) {
          setError(`报告已在后台归档，但页面记录未刷新：${e instanceof Error ? e.message : String(e)}`);
        }
      } else if (abortRef.current === ctrl && !ctrl.signal.aborted) {
        setStatus(final?.outcome === "cancelled" ? "本次已中止，已完成内容保留" : "本次未完成，已生成内容保留");
      }
    } catch (e) {
      if (abortRef.current === ctrl) {
        if (e instanceof DOMException && e.name === "AbortError") setStatus("页面已断开，后台任务可在任务中心继续查看");
        else setError((e instanceof Error ? e.message : String(e)) + " 可在任务中心查看后台结果。");
      }
    } finally {
      if (abortRef.current === ctrl) {
        if (ctrl.signal.aborted) setStatus("页面已断开，后台任务可在任务中心继续查看");
        setNow(Date.now());
        setRunning(false);
        abortRef.current = null;
      }
    }
  }

  async function stop() {
    setStatus("正在请求后台中止…");
    try {
      const jobs = await backend.backgroundJobs();
      const job = jobs.find(j => j.key === `debate:${runCode}` && ["running", "cancelling"].includes(j.status));
      if (job) await backend.cancelBackgroundJob(job.id);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  const finished = stages.length > 0 && stages.every((s) => s.done);
  const conclusion = stages.find(s=>s.stage==="referee"&&s.done)?.content;

  const shown = runCode || code;
  useAiPage({
    key: `debate:${shown || "none"}`,
    title: shown ? `多空辩论 · ${shown}` : "多空辩论",
    context: stages.length
      ? `多空辩论 · 标的 ${runCode}\n` + stages.map((s) => `【${s.label}】${s.done ? s.content : "（还在跑）"}`).join("\n\n")
      : "多空辩论：还没跑过。这一页会用同一份客观资料让多方与空方各自立论、互相质疑，最后由中立主持归纳分歧点与验证清单。",
    suggestions: ["双方最大的分歧在哪", "哪一方的论据更硬", "验证清单该怎么排优先级"],
  }, active);

  const canStart = market === "CN";
  return (
    <div>
      <Panel title="开一场辩论" meta={code ? <span className="font-mono">{code}</span> : undefined}>
        {/* 只做 A 股：底稿的几个来源只有 A 股数据。港美股给出去处，而不是一个点了才报错的按钮 */}
        {!code && <p className="mb-3 text-body text-2">先在页头选一只 A 股。</p>}
        {code && !canStart && (
          <p className="mb-3 rounded bg-layer p-2.5 text-caption text-2">
            多空辩论目前只支持 A 股。{code} 是{market === "HK" ? "港股" : "美股"}，走势、财报和深度研究在同一页的其他栏目里。
          </p>
        )}
        {runCode && runCode !== code && (
          <p className="mb-3 text-caption text-warn">
            {running
              ? `下面还在跑的是 ${runCode} 的辩论；它结束后才能为当前这只开始。`
              : `下面是 ${runCode} 的辩论结果，不是 ${code || "当前选的股票"}；点「开始辩论」会换成当前这只。`}
          </p>
        )}
        <FormToolbar>
          <FormField label="辩论深度">
            <select aria-label="辩论深度"
              value={rounds}
              onChange={(e) => setRounds(Number(e.target.value))}
              disabled={running}
              className="h-8 rounded border border-line-strong bg-selected px-2 text-body outline-none focus:border-accent"
            >
              <option value={1}>快速对照 · 不含交叉质询</option>
              <option value={2}>完整辩论 · 质询、回应与修正</option>
            </select>
          </FormField>
          <FormActions>
            {running ? (
              <Button variant="danger" onClick={stop} icon={<Square strokeWidth={1.75} />}>
                中止
              </Button>
            ) : (
              <Button variant="primary" onClick={() => void start()} disabled={!canStart} icon={<Play strokeWidth={1.75} />}>
                开始辩论
              </Button>
            )}
            {finished && !running && saved && <span className="form-toolbar-summary inline-flex items-center gap-1 text-caption text-2"><CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.75} />报告已自动归档</span>}
        </FormActions>
        </FormToolbar>

        {!running && !status && <p className="mt-3 text-caption text-3">
          多空独立陈述并行生成{rounds === 2 ? " → 交叉质询 → 回应与修正" : ""} → 综合判断 → 自动归档
        </p>}
        {startedAt > 0 && <DebateProgress
          stages={stages.map(s => ({ id: s.stage, label: s.label, text: s.content, status: s.status ?? (s.done ? "done" : "pending"), started_at: s.started_at, finished_at: s.finished_at }))}
          rounds={rounds} startedAt={startedAt} now={now} running={running} dossierReady={dossierReady} lastActivity={lastActivity.current}
        />}
        {status && <p className="mt-3 text-caption text-2">{status}</p>}
        {error && (
          <p className="mt-3 flex items-start gap-1.5 text-caption text-1">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-error" strokeWidth={1.75} /> {error}
          </p>
        )}

        <DebateDossier progress={progress} missing={missing} />
      </Panel>

      {stages.find(s => s.stage === "referee" && s.content) && <div className="mt-4">
        <DebateConclusion content={stages.find(s => s.stage === "referee")!.content} provisional={!stages.find(s => s.stage === "referee")!.done} />
        {stages.find(s => s.stage === "referee")?.audit && <AuditBar a={stages.find(s => s.stage === "referee")!.audit!} />}
      </div>}
      {(() => {
        // 综合判断没出来要照实说为什么：它不在下面的交锋卡片里
        const referee = stages.find(s => s.stage === "referee");
        return referee && !referee.done && (referee.status === "failed" || referee.status === "cancelled") && !running
          ? <p role="alert" className="mt-4 text-caption text-1 err-icon">综合判断{referee.status === "cancelled" ? "已中止" : "没完成"}{referee.error ? `：${referee.error}` : ""}。已完成的立论和质询保留在下面。</p>
          : null;
      })()}
      {conclusion && <ObservationDraftButton initialSymbol={shown} question={`${shown} · 辩论后的观察`} reply={conclusion} />}
      <details className="mt-4" open={running || !stages.some(s => s.stage === "referee" && s.done)}>
      <summary className="cursor-pointer py-2 text-body font-semibold text-1">完整交锋过程{finished ? " · 已完成" : ""}</summary>
      <div className="mt-2 space-y-3">
        {stages.filter(s => s.status !== "pending" && s.stage !== "referee").map((s) => (
          <div key={s.stage} className={`panel border-l-2 p-3 ${STAGE_TONE[s.stage]}`}>
            <div className="mb-2 flex items-center gap-2">
              <span className="text-body font-semibold text-1">{s.label}</span>
              <span className="ml-auto text-caption text-3">{s.done ? "已完成" : s.status === "failed" ? "未完成" : s.status === "cancelled" ? "已中止" : running ? "生成预览 · 数字待复核" : "未确认完成"}</span>
            </div>
            {s.error && !s.done && <p role="alert" className="mb-2 text-caption text-1 err-icon">没完成的原因：{s.error}</p>}
            {s.content ? <DebateReport content={s.content} /> : <p className="py-4 text-body text-3">{running && s.status === "running" ? "正在组织观点，正文返回后将在这里逐段显示…" : "这个环节没有返回可用正文。"}</p>}
            {s.audit && <AuditBar a={s.audit} />}
          </div>
        ))}
      </div>

      </details>

      {stages.length === 0 && !running && (
        <Panel className="mt-4" title="一场辩论怎么走">
          <ol className="sp-steps">
            <li><b className="num">01</b><strong>拉一份共同资料</strong><p>行情、财务、公告取一次，多空双方用同一份，谁也不能编数字。</p></li>
            <li><b className="num">02</b><strong>立论、质询、修正</strong><p>多方空方各自陈述，再互相挑错、回应。快速对照只做第一步。</p></li>
            <li><b className="num">03</b><strong>综合判断，自动归档</strong><p>写出分歧点和后续要看的事；每段数字都核对，找不到出处的逐个标出。</p></li>
          </ol>
        </Panel>
      )}

      <ReportHistory kind="多空辩论" notes={notes} onChange={setNotes} renderContent={content => <DebateReport content={content} />} />
    </div>
  );
}
