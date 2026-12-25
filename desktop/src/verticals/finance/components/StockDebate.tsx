import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { useAiPage } from "../../../core/ai/pageContext";
import { Button } from "@/components/ui/Button";
import { DebateIntro, depthLabel } from "./debate/DebateIntro";
import { DebateLive, type LiveStage } from "./debate/DebateLive";
import { DebateResult } from "./debate/DebateResult";
import { DebateFollowup } from "./debate/DebateFollowup";
import { DebateHistory } from "./debate/DebateHistory";
import { previousDebate } from "../lib/debateHistory";
import { buildDebateView, debateMaterial, type DebateSnapshot } from "../lib/debateModel";
import { useStockDossier } from "../stock/Dossier";
import { debateStream, type DebateStage } from "@/lib/agents";
import { backend, type DebateNumberAudit, type DebateState, type DebateStage as BackendStage } from "@/lib/backend";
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

const DOSSIER_HINT = "多空双方拿到的是同一份接口实时拉取的数据，谁也不能靠编数字赢。";

export function restoredDebateRounds(value: unknown, fallback: number): number {
  return value === 1 || value === 2 ? value : fallback;
}

/** 报错给人看：去掉 provider_timeout: 这类内部前缀 */
const humanError = (message: string) => message.replace(/(^|：)[a-z_]+:/gi, "$1").trim();

/**
 * 辩论本体：股票由外面选好传进来。
 * `active`：正在显示（藏起来时不登记 AI 上下文）；`onBusy`：告诉外面辩论在不在跑；`name`：股票名（结论区标题用）。
 * 三种样子：开始之前（说明 + 这只票的短线材料）→ 进行中（阶段线 + 两栏实时论点）→ 结果页（结论、关键数字、交锋、观察点）。
 * 最上面是「上一场的观察点」：程序拿下一个交易日的公开读数逐条核对，回来的人先看到上次要盯的结果怎样。
 */
export function Debate({ symbol, active = true, onBusy, name }: { symbol: string; active?: boolean; onBusy?: (busy: boolean) => void; name?: string }) {
  const code = normalizeMarketSymbol(symbol) ?? "";
  const market = marketOfSymbol(code);
  /** 下面显示的这场辩论是哪只的（开始那一刻定下，跑的中途换股票也不变） */
  const [runCode, setRunCode] = useState("");
  const [rounds, setRounds] = useState(2);
  const [runRounds, setRunRounds] = useState(2);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  runningRef.current = running;
  useEffect(() => { onBusy?.(running); }, [running, onBusy]);
  const [progress, setProgress] = useState<{ title: string; ok: boolean }[]>([]);
  const [stages, setStages] = useState<StageBox[]>([]);
  /** 最近一次完整状态（带结构化结论、引用出处、来源情况） */
  const [snapshot, setSnapshot] = useState<DebateState | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [startedAt, setStartedAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const lastActivity = useRef(Date.now());
  const [dossierReady, setDossierReady] = useState(false);
  /** 有结果时点了「再辩一场」：先回到选深度的地方 */
  const [setup, setSetup] = useState(false);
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
    setProgress([]); setStages([]); setError(""); setNotice(""); setSnapshot(null); setSetup(false);
  };
  // 运行中保留原任务。结束后若已切股，恢复当前股票；同股结束不重读旧缓存。
  const restoreCode = running && runCode ? runCode : code;
  useEffect(() => {
    if (!runningRef.current && runCode && runCode !== code) { reset(); setRunCode(""); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoreCode]);
  useEffect(() => {
    let cancelled = false;
    void backend.backgroundJobs().then(jobs => {
      const job = jobs.find(j => j.key === `debate:${code}` && ["running", "cancelling"].includes(j.status));
      if (!cancelled && job && !runningRef.current) void start(job.id);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [restoreCode]);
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
      const r = restoredDebateRounds(cached.rounds, 2);
      setRounds(r); setRunRounds(r);
      setRunCode(code); setStartedAt(cached.startedAt); setNow(cached.savedAt); setDossierReady(true); setSnapshot(cached.state);
      if (cached.state.outcome !== "completed") setNotice("这是上次没跑完的内容；没完成的环节要重新开一场");
    } catch { /* Malformed or unavailable local cache does not block a fresh run. */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoreCode]);


  async function start(resumeId?: string) {
    const c = code;
    if (!/^\d{6}$/.test(c)) { setError("多空辩论目前只支持 A 股，请在页头选一只 A 股"); return; }
    reset();
    setRunCode(c);
    setRunRounds(rounds);
    setRunning(true);
    const begun = Date.now(); setStartedAt(begun); setNow(begun); lastActivity.current = begun;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const final = await debateStream(c, rounds, {
        onActivity: () => { if (abortRef.current === ctrl) lastActivity.current = Date.now(); },
        onState: state => {
          if (abortRef.current !== ctrl) return;
          setSnapshot(state);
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
        onDossierProgress: (title, ok) => {
          if (abortRef.current !== ctrl) return;
          setProgress((p) => [...p, { title, ok }]);
        },
        onDossierReady: () => { if (abortRef.current === ctrl) setDossierReady(true); },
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
          if (abortRef.current === ctrl) setError(stage ? `${stagesRef.current.find(s => s.stage === stage)?.label ?? stage}没完成：${humanError(message)}` : humanError(message));
        },
      }, ctrl.signal, previousDebate(notes, c, begun), resumeId);
      if (abortRef.current === ctrl && !ctrl.signal.aborted && final?.done
          && final.outcome !== "failed" && final.outcome !== "cancelled" && stagesRef.current.some((s) => s.done)) {
        setSnapshot(final);
        try {
          await hydrateNotes(); setNotes(loadNotes());
          if (final.outcome !== "completed") setNotice("有环节没完成，已完成的部分照常存进了记录");
        } catch (e) {
          setError(`结果已在后台存好，但这页的记录没刷新：${e instanceof Error ? e.message : String(e)}`);
        }
      } else if (abortRef.current === ctrl && !ctrl.signal.aborted) {
        setNotice(final?.outcome === "cancelled" ? "已中止，已完成的内容留着" : "这一场没跑完，已生成的内容留着");
      }
    } catch (e) {
      if (abortRef.current === ctrl) {
        if (e instanceof DOMException && e.name === "AbortError") setNotice("页面断开了，后台还在跑；跑完会存进下面的辩论记录，任务中心也能看进度");
        else setError(`${humanError(e instanceof Error ? e.message : String(e))} 可以到任务中心看后台结果。`);
      }
    } finally {
      if (abortRef.current === ctrl) {
        if (ctrl.signal.aborted) setNotice("页面断开了，后台还在跑；跑完会存进下面的辩论记录，任务中心也能看进度");
        setNow(Date.now());
        setRunning(false);
        abortRef.current = null;
      }
    }
  }

  async function stop() {
    setNotice("正在让后台停下…");
    try {
      const jobs = await backend.backgroundJobs();
      const job = jobs.find(j => j.key === `debate:${runCode}` && ["running", "cancelling"].includes(j.status));
      if (job) await backend.cancelBackgroundJob(job.id);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  const shown = runCode || code;
  const liveStages: LiveStage[] = stages.map(s => ({ id: s.stage, label: s.label, status: s.status ?? (s.done ? "done" : "pending"), text: s.content, ...(s.error ? { error: s.error } : {}) }));
  const hasResult = !running && stages.some(s => s.done);
  const view = useMemo(() => {
    if (!hasResult) return null;
    const base: DebateSnapshot = { id: snapshot?.id, symbol: runCode || code, gaps: snapshot?.gaps ?? [], outcome: snapshot?.outcome ?? "completed",
      stages: stages.map(s => ({ id: s.stage, label: s.label, text: s.content, status: s.status ?? (s.done ? "done" : "pending"), ...(s.audit ? { audit: s.audit } : {}), ...(s.error ? { error: s.error } : {}), ...(s.started_at ? { started_at: s.started_at } : {}), ...(s.finished_at ? { finished_at: s.finished_at } : {}) })),
      ...(snapshot?.as_of ? { as_of: snapshot.as_of } : {}), ...(snapshot?.as_of_value !== undefined ? { as_of_value: snapshot.as_of_value } : {}),
      ...(snapshot?.as_of_also ? { as_of_also: snapshot.as_of_also } : {}), ...(snapshot?.sources ? { sources: snapshot.sources } : {}),
      ...(snapshot && snapshot.verdict !== undefined ? { verdict: snapshot.verdict, verdict_notes: snapshot.verdict_notes ?? [] } : {}),
      ...(snapshot?.evidence ? { evidence: snapshot.evidence } : {}) };
    return buildDebateView(base);
  }, [hasResult, stages, snapshot, runCode, code]);

  useAiPage({
    key: `debate:${shown || "none"}`,
    title: shown ? `多空辩论 · ${shown}` : "多空辩论",
    context: stages.length
      ? `多空辩论 · 标的 ${runCode}\n` + stages.map((s) => `【${s.label}】${s.done ? s.content : "（还在跑）"}`).join("\n\n")
      : "多空辩论：还没跑过。这一页会用同一份客观资料让多方与空方各自立论、互相质疑，最后由中立主持归纳分歧点与验证清单。",
    suggestions: hasResult ? ["双方最大的分歧在哪", "哪一方的论据更硬", "验证清单该怎么排优先级"]
      : running ? ["目前完成了哪些环节", "如何识别尚未验证的论据"]
      : ["辩论会用哪些资料", "多方和空方怎样互相质疑", "如何使用验证清单"],
  }, active && (!runCode || runCode === code));

  const canStart = market === "CN";
  const otherStock = Boolean(runCode && runCode !== code);
  // 开始之前的一句「短线材料」：和个股页同一份个股短线档案（公开读数），不另取
  const dossier = useStockDossier(market === "CN" ? code : "");
  const material = useMemo(() => debateMaterial(dossier.data), [dossier.data]);
  const blockedNotice = <>
    {!code && <p className="dbt-note">先在页头选一只 A 股。</p>}
    {code && market !== "CN" && <p className="dbt-note">多空辩论目前只支持 A 股。{code} 是{market === "HK" ? "港股" : "美股"}，走势、财报和深度研究在同一页的其他栏目里。</p>}
  </>;

  return (
    <div className="dbt-page">
      {(error || notice) && <div className="dbt-alerts">
        {error && <p role="alert" className="dbt-alert"><AlertTriangle aria-hidden strokeWidth={1.75} />{error}</p>}
        {notice && !error && <p role="status" className="dbt-note">{notice}</p>}
      </div>}
      {!running&&code&&!otherStock&&<DebateFollowup symbol={code} notes={notes} current={!setup&&view?.session?view:undefined}/>}
      {running ? <>
        {otherStock && <p className="dbt-note">{`还在跑的是 ${runCode} 的辩论，它结束后才能为当前这只开始。`}</p>}
        <DebateLive name={otherStock ? undefined : name} symbol={runCode} stages={liveStages} dossierReady={dossierReady} dossier={progress} depthLabel={depthLabel(runRounds)}
          startedAt={startedAt} now={now} quiet={now - lastActivity.current > 20000} onStop={() => void stop()} />
        <p className="dbt-live-foot">正文还在生成，数字跑完才复核 · 可以先去看别的，跑完自动存进辩论记录，任务中心能看进度</p>
      </> : view && !setup ? <>
        {otherStock && <p className="dbt-note">{`下面是 ${runCode} 的辩论结果，不是 ${code || "当前选的股票"}。`}</p>}
        <DebateResult className="dbt-enter" view={view} name={otherStock ? undefined : name} depthLabel={depthLabel(runRounds)}
          action={<Button size="sm" variant="secondary" icon={<RotateCcw strokeWidth={1.75} />} onClick={() => setSetup(true)}>再辩一场</Button>} />
      </> : <>
        <DebateIntro name={otherStock ? undefined : name} symbol={code} rounds={rounds} onRounds={setRounds} onStart={() => void start()} canStart={canStart}
          notice={blockedNotice} material={market === "CN" && !otherStock ? material : null}
          {...(view ? { onBack: () => setSetup(false) } : {})} />
        <p className="dbt-dossier-hint">{DOSSIER_HINT}</p>
      </>}
      <DebateHistory notes={notes} onChange={setNotes} names={name && code ? { [code]: name } : undefined} />
    </div>
  );
}
