import { pollDeepRun } from "../lib/reportTaskPoll";
import { researchResultHref } from "../lib/taskResults";
import { JourneyLink } from "../components/JourneyLink";
import { Link } from "react-router-dom";
import { ResearchPath } from "../components/ResearchPath";
import { ReportText } from "../components/ReportText";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Upload, FileText, Trash2, Download, Bot, Play, RefreshCw, Route, Search } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { ReportAnswer } from "../components/ReportAnswer";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { InfoButton } from "@/components/ui/InfoButton";
import { StatusChip } from "@/components/ui/StatusChip";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { api, ApiError, downloadReport, type MyReport } from "@/lib/api";
import { queryClient } from "@/lib/query/client";
import { myReportsQuery } from "@/lib/query/shared";
import {
  backend, friendlyAgentError, type ResearchTaskRequest, type TaskRouteDecision,
} from "@/lib/backend";
import { cn } from "@/lib/utils";
import { newAnalysisSession } from "@/lib/analysisSession";
import { clearDraft, useDraft } from "@/lib/useDraft";
import { beijingText } from "../../../core/lib/beijingTime.ts";

const fmtSize = (b: number) =>
  b < 1024 ? `${b}B` : b < 1048576 ? `${(b / 1024).toFixed(0)}KB` : `${(b / 1048576).toFixed(1)}MB`;
const fmtDate = (ts: number) =>
  beijingText(ts, "date");
const TARGET_LABELS: Record<TaskRouteDecision["target"], string> = {
  deterministic: "程序处理", quick: "轻量处理", deep: "六阶段深研",
};
const DEEP_REPORT_LIMIT = 16;
type UploadRow = { id: number; name: string; file?: File; state: "待上传" | "上传中" | "已入库" | "失败"; error?: string };
const waitFor = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted();
  const clear = () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", visible);
    signal.removeEventListener("abort", onAbort);
  };
  const visible = () => { if (!document.hidden) { clear(); resolve(); } };
  const onAbort = () => { clear(); reject(signal.reason); };
  const timer = window.setTimeout(() => {
    document.addEventListener("visibilitychange", visible);
    visible();
  }, ms);
  signal.addEventListener("abort", onAbort, { once: true });
});

// 读文件为 dataURL（含 base64）；后端会剥掉 data: 前缀。
const fileToB64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

export function ReportWorkflow({ count, hasGoal, busy, target }: {
  count: number; hasGoal: boolean; busy: boolean; target?: TaskRouteDecision["target"];
}) {
  const task = busy && target ? TARGET_LABELS[target] : "处理方式";
  return <ResearchPath label="研报处理流程" steps={[
    { scene: "report", title: count ? "勾选资料" : "上传研报", detail: count ? `已选 ${count} 份` : "勾选要用的文件", state: count ? "done" : "active" },
    { scene: "revise", title: "描述目标", detail: hasGoal && count ? "已填写" : "要核对什么", state: count ? hasGoal ? "done" : "active" : "pending" },
    { scene: "query", title: task, detail: busy ? (target ? "处理中" : "正在判断") : "由系统自动判断", state: busy ? "active" : "pending" },
    { scene: "board", title: "查看结果", detail: "深研可在任务中心查询", state: "pending" },
  ]}/>;
}

export function MyReports({ infoOpen = false }: {
  /** 一进来就打开页头的说明（测试用） */
  infoOpen?: boolean;
} = {}) {
  const [params, setParams] = useSearchParams();
  const linkedReport = params.get("report");
  const linkedPage = params.get("page");
  const linkedRun = params.get("run");
  const resultRun = linkedRun && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(linkedRun) ? linkedRun : null;
  const currentTaskRun = useRef(linkedRun);
  const openedCitation = useRef("");
  const panelOrigin = useRef<"citation" | "manual" | null>(null);
  const [citationError, setCitationError] = useState("");
  const [reports, setReports] = useState<MyReport[]>([]);
  const [busy, setBusy] = useState(false);
  const uploading = useRef(false);
  const uploadSequence = useRef(0);
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [panel, setPanel] = useState<{ kind: "preview" | "delete"; report: MyReport; text?: string; truncated?: boolean; error?: string; downloadError?: string; page?: string | null } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const previewSequence = useRef(0);
  const downloadSequence = useRef(0);
  const [downloadError, setDownloadError] = useState<{ report: MyReport; message: string } | null>(null);
  useEffect(() => {
    if (panel && !dialogRef.current?.open) dialogRef.current?.showModal();
  }, [panel]);
  useEffect(() => () => { previewSequence.current += 1; }, []);
  const closePanel = () => {
    if (deleting) return;
    previewSequence.current += 1;
    setPanel(null); panelOrigin.current = null;
    if (linkedReport) setParams(previous => {const next=new URLSearchParams(previous);next.delete("report");next.delete("page");return next;}, { replace: true });
  };
  const preview = async (r: MyReport, page?: string | null, origin: "citation" | "manual" = "manual") => {
    panelOrigin.current = origin;
    const pageNumber = Number(page);
    const verifiedPage = Number.isSafeInteger(pageNumber) && pageNumber > 0 && r.pages !== null && pageNumber <= r.pages ? String(pageNumber) : null;
    const sequence = ++previewSequence.current;
    setPanel({ kind: "preview", report: r, page: verifiedPage });
    try {
      const result = await backend.reportPreview(r.id);
      if (previewSequence.current === sequence) setPanel(current => current?.kind === "preview" ? { ...current, text: result.text, truncated: result.truncated } : current);
    } catch (e) {
      if (previewSequence.current === sequence) setPanel(current => current?.kind === "preview" ? { ...current, error: friendlyAgentError(e) } : current);
    }
  };
  const [err, setErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    const key = linkedReport ? `${linkedReport}:${linkedPage ?? ""}` : "";
    if (openedCitation.current !== key && panelOrigin.current === "citation") {
      previewSequence.current += 1; setPanel(null); panelOrigin.current = null;
    }
    if (!linkedReport) { openedCitation.current = ""; setCitationError(""); return; }
    if (!loaded || openedCitation.current === key) return;
    const found = reports.find(r => r.id === linkedReport);
    if (found) { openedCitation.current = key; setCitationError(""); void preview(found, linkedPage, "citation"); }
    else { openedCitation.current = ""; setCitationError("这条引用对应的资料已移除或当前资料库没有收录，无法打开原文。原始对话仍保留。"); }
  }, [linkedReport, linkedPage, loaded, reports]);
  const [drag, setDrag] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  // 任务目标没做成前留草稿（刷新后回来还在）；任务出了结果或转入完整研究后删掉草稿，输入框里的字照旧留着
  const [objective, setObjective] = useDraft("reports-task-objective");
  const [taskBusy, setTaskBusy] = useState(false);
  const [taskError, setTaskError] = useState("");
  const [routeDecision, setRouteDecision] = useState<TaskRouteDecision | null>(null);
  const [taskAnswer, setTaskAnswer] = useState("");
  const [taskNotice, setTaskNotice] = useState("");
  const [deepRunId, setDeepRunId] = useState<string | null>(null);
  useEffect(() => { if (taskAnswer || deepRunId) clearDraft("reports-task-objective"); }, [taskAnswer, deepRunId]);
  const [deepFingerprint, setDeepFingerprint] = useState<string | null>(null);
  const [cancelPending, setCancelPending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const taskAbortRef = useRef<AbortController | null>(null);
  const listSequence = useRef(0);
  const rememberRun = (id: string | null) => {
    currentTaskRun.current = id;
    setParams(previous => {
      const next = new URLSearchParams(previous);
      if (id) next.set("run", id); else next.delete("run");
      return next;
    }, { replace: true });
  };
  useEffect(() => {
    if (linkedRun === currentTaskRun.current) return;
    currentTaskRun.current = linkedRun;
    taskAbortRef.current?.abort();
    setDeepRunId(null); setDeepFingerprint(null);
    setRouteDecision(null); setTaskAnswer(""); setTaskError(""); setTaskNotice("");
  }, [linkedRun]);

  const load = async () => {
    const version = ++listSequence.current;
    try {
      // 和侧栏「最近资料」同一份查询：同时打开只取一次
      const rows = await queryClient.fetchQuery({ ...myReportsQuery(), staleTime: 0 });
      if (listSequence.current !== version) return;
      setReports(rows);
      setLoaded(true);
      setErr(null);
    } catch (e) {
      if (listSequence.current === version) setErr(e instanceof ApiError ? e.message : "加载研报列表失败");
    }
  };
  useEffect(() => {
    load();
  }, []);
  useEffect(() => () => taskAbortRef.current?.abort(), []);

  const upload = async (files: FileList | File[], retry = false) => {
    if (taskBusy || deleting || uploading.current) return;
    const pending: UploadRow[] = retry
      ? uploads.filter(row => row.state === "失败")
      : Array.from(files, file => ({ id: ++uploadSequence.current, file, name: file.name, state: "待上传" }));
    if (!pending.length) return;
    uploading.current = true;
    setBusy(true);
    if (retry) setUploads(rows => rows.map(row => row.state === "失败" ? { ...row, state: "待上传", error: undefined } : row));
    else setUploads(rows => [...rows.filter(row => row.state === "失败"), ...pending]);
    const update = (id: number, patch: Partial<UploadRow>) =>
      setUploads(rows => rows.map(row => row.id === id ? { ...row, ...patch } : row));
    let next = 0;
    const worker = async () => {
      while (next < pending.length) {
        const row = pending[next++]!;
        update(row.id, { state: "上传中" });
        try {
          if (row.file!.size > 25 * 1024 * 1024) throw Error("单份文件不能超过 25 MB");
          await api.uploadReport(row.name, await fileToB64(row.file!));
          update(row.id, { state: "已入库", file: undefined });
        } catch (e) {
          update(row.id, { state: "失败", error: e instanceof Error ? e.message : "上传失败" });
        }
      }
    };
    try {
      await Promise.all([worker(), worker()]);
      await load();
    } finally {
      uploading.current = false;
      setBusy(false);
    }
  };

  const remove = async (r: MyReport) => {
    if (taskBusy || busy || deleting) return;
    setDeleting(true);
    try {
      await api.deleteReport(r.id);
      setSelected((ids) => ids.filter((id) => id !== r.id));
      setPanel(null);
      await load();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "删除失败");
      setPanel((current) => current ? { ...current, error: e instanceof ApiError ? e.message : "删除失败，请重试。" } : null);
    } finally { setDeleting(false); }
  };

  const download = async (r: MyReport) => {
    const sequence = previewSequence.current;
    const operation = ++downloadSequence.current;
    const current = () => previewSequence.current === sequence && downloadSequence.current === operation;
    setDownloadError(null);
    setPanel(panel => current() && panel?.kind === "preview" && panel.report.id === r.id ? { ...panel, downloadError: undefined } : panel);
    try {
      await downloadReport(r.id, r.name);
    } catch (e) {
      if (!current()) return;
      const message = e instanceof ApiError ? e.message : "下载失败，请重试。";
      setDownloadError({ report: r, message });
      setPanel(panel => current() && panel?.kind === "preview" && panel.report.id === r.id ? { ...panel, downloadError: message } : panel);
    }
  };

  const [filter, setFilter] = useState("");
  const grouped = useMemo(() => {
    const g: Record<string, MyReport[]> = {};
    const needle = filter.trim().toLowerCase();
    for (const r of reports) {
      if (needle && !`${r.name} ${r.symbols.join(" ")}`.toLowerCase().includes(needle)) continue;
      const group = r.symbols.length ? r.symbols.slice(0, 3).join(" / ") : "未识别标的";
      (g[group] ||= []).push(r);
    }
    // 「未识别标的」排最后，其余按条数多→少
    return Object.entries(g).sort((a, b) =>
      a[0] === "未识别标的" ? 1 : b[0] === "未识别标的" ? -1 : b[1].length - a[1].length,
    );
  }, [reports, filter]);

  const toggleReport = (id: string) => {
    setSelected((ids) => ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]);
  };

  const submitTask = async () => {
    const goal = objective.trim();
    if (!goal || !selected.length || taskBusy || busy || deleting || deepRunId || taskAbortRef.current || uploading.current) return;
    const controller = new AbortController();
    taskAbortRef.current = controller;
    if (currentTaskRun.current) rememberRun(null);
    const selectedReports = reports.filter((report) => selected.includes(report.id));
    const selectedSymbols = [...new Set(selectedReports.flatMap((report) => report.symbols))];
    // 界面只交“材料 + 目标”；是有界定位还是完整深研，由服务端路由器判定。
    const task: ResearchTaskRequest = {
      schemaVersion: 1,
      id: newAnalysisSession("report"),
      kind: "locate_passages",
      requestedMode: "auto",
      objective: goal,
      evidenceScope: "existing",
      workflow: "single_step",
      inputRefs: selected.map((id) => ({ kind: "report" as const, id })),
      outputFormat: "text",
      operation: null,
    };
    setTaskBusy(true);
    setTaskError("");
    setTaskAnswer("");
    setTaskNotice("");
    setDeepRunId(null); setCancelPending(false);
    setRouteDecision(null);
    try {
      // 先只路由，让系统选择理由可见；AI 来源随请求发送，只用于绑定不可逆路由指纹，
      // 不写入运行产物、配置或日志。执行阶段换来源会被拒绝。
      const routed = await backend.routeTask(task, controller.signal);
      if (controller.signal.aborted) return;
      setRouteDecision(routed.route);
      // 系统也可能因材料规模转入完整研究；在启动前把上下文上限明确告诉用户，
      // 不让合法的界面操作走到后端才以通用配置错误失败。
      if (routed.route.target === "deep" && selected.length > DEEP_REPORT_LIMIT) {
        setTaskError(`系统判断需要完整研究，但一次最多使用 ${DEEP_REPORT_LIMIT} 份资料；请缩小勾选范围后重试。`);
        return;
      }
      if (routed.route.target === "deep" && (selectedSymbols.length !== 1 || !/^(?:0|3|4|6|8|9)\d{5}$/.test(selectedSymbols[0] ?? ""))) {
        setTaskError(selectedSymbols.length > 1
          ? "系统判断需要完整研究；请只选择同一个 A 股代码的资料。"
          : "系统判断需要完整研究，但所选资料中没有可确认的 A 股代码。");
        return;
      }
      if (!routed.executionAvailable) {
        setTaskError("系统判断需要完整研究，但当前环境启动不了完整研究。");
        return;
      }
      const result = await backend.runTask(task, routed.route.routeFingerprint, controller.signal);
      if (controller.signal.aborted) return;
      setRouteDecision(result.route);
      let taskStatus = result.status;
      let taskEvents = result.events;
      const started = result.events.find((event) => event.type === "started");
      if (result.status === "running" && routed.route.target === "deep" && started) {
        rememberRun(started.runId);
        setDeepRunId(started.runId);
        setDeepFingerprint(routed.route.routeFingerprint);
        setTaskNotice("完整六阶段研究已启动。当前页面会持续更新；即使离开页面，研究仍会在本机继续运行，并进入「个股研究」的历史记录。");
        while (!controller.signal.aborted && taskStatus === "running") {
          await waitFor(2_000, controller.signal);
          const snapshot = await pollDeepRun(started.runId, routed.route.routeFingerprint, (id, fingerprint) => backend.resumeTask(id, fingerprint, controller.signal));
          taskStatus = snapshot.status;
          taskEvents = snapshot.events;
        }
      }
      if (controller.signal.aborted) return;
      setDeepRunId(null); setDeepFingerprint(null);
      const artifact = taskEvents.find((event) => event.type === "artifact");
      const failed = taskEvents.find((event) => event.type === "failed");
      if (taskStatus === "completed" && typeof artifact?.payload?.answer === "string") {
        setTaskAnswer(artifact.payload.answer);
      } else if (taskStatus === "completed" && typeof artifact?.payload?.report === "string") {
        setTaskAnswer(artifact.payload.report);
        setTaskNotice("六阶段研究已完成，正式报告已写入本机研究历史。");
      } else {
        setTaskError(typeof failed?.payload?.message === "string"
          ? failed.payload.message : "这次任务没有生成结果，请稍后重试。");
      }
    } catch (e) {
      if (!controller.signal.aborted) setTaskError(friendlyAgentError(e));
    } finally {
      if (taskAbortRef.current === controller) {
        taskAbortRef.current = null;
        setTaskBusy(false);
        setCancelPending(false);
      }
    }
  };

  const retryDeep = async () => {
    if (!deepRunId || !deepFingerprint || taskBusy) return;
    const controller = new AbortController();
    taskAbortRef.current = controller; setTaskBusy(true); setTaskError("");
    try {
      let snapshot = await pollDeepRun(deepRunId, deepFingerprint, (id, fingerprint) => backend.resumeTask(id, fingerprint, controller.signal));
      while (snapshot.status === "running" && !controller.signal.aborted) {
        await waitFor(2_000, controller.signal);
        snapshot = await pollDeepRun(deepRunId, deepFingerprint, (id, fingerprint) => backend.resumeTask(id, fingerprint, controller.signal));
      }
      if (controller.signal.aborted) return;
      const artifact = snapshot.events.find(event => event.type === "artifact");
      const failed = snapshot.events.find(event => event.type === "failed");
      const answer = artifact?.payload?.answer ?? artifact?.payload?.report;
      if (snapshot.status === "completed" && typeof answer === "string") { setTaskAnswer(answer); setTaskNotice("研究已完成，正式报告已写入本机研究历史。"); }
      else setTaskError(typeof failed?.payload?.message === "string" ? failed.payload.message : "这次任务没有生成可交付结果。");
      setDeepRunId(null); setDeepFingerprint(null);
    } catch (e) { if (!controller.signal.aborted) setTaskError(friendlyAgentError(e)); }
    finally { if (taskAbortRef.current === controller) { taskAbortRef.current = null; setTaskBusy(false); setCancelPending(false); } }
  };

  const cancelDeep = async () => {
    if (!deepRunId || cancelPending) return;
    const controller = taskAbortRef.current;
    setCancelPending(true);
    try {
      const status = await backend.cancelResearch(deepRunId);
      if (taskAbortRef.current !== controller) return;
      setTaskNotice(status.finished_at ? "研究已结束，正在读取最终状态。" : status.status === "finalizing"
        ? "研究已进入归档收尾，不能再取消，正在等待最终状态。"
        : "已请求取消，等待后台确认停止；已经取到的数据会保留。");
    } catch (e) {
      if (taskAbortRef.current === controller) { setCancelPending(false); setTaskError(friendlyAgentError(e)); }
    }
  };

  useAiPage({
    key: "my-reports",
    title: "研报资料",
    context: reports.length
      ? `我的研报（本地归档，共 ${reports.length} 份）：\n` +
        reports.slice(0, 60).map((r) => `- ${r.name}｜标的 ${r.symbols.join("/") || "未识别"}｜已提取 ${r.chars} 字`).join("\n")
      : "我的研报：还没有归档任何文件。",
    suggestions: ["我归档的研报覆盖了哪些标的", "从我的研报里找核心观点", "帮我给这些资料排个阅读顺序"],
  });

  const taskOpen = selected.length > 0 || taskBusy || !!deepRunId || !!routeDecision || !!taskAnswer || !!taskError || !!taskNotice || !!linkedRun;
  const pick = () => inputRef.current?.click();
  const selection = reports.filter(report => selected.includes(report.id));
  const selectionMissing = selected.length > selection.length;
  const workflow = <ReportWorkflow count={selected.length} hasGoal={!!objective.trim()} busy={taskBusy}
    target={routeDecision?.target} />;
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    if (!taskBusy && !deleting && e.dataTransfer.files.length) upload(e.dataTransfer.files);
  };

  return (
    <div onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }} onDrop={onDrop}>
      <PageHeader
        title="研报资料"
        status={loaded && <StatusChip tone="idle" detailLabel="资料库状态" text={`共 ${reports.length} 份`}>
          <p>共 <span className="num">{reports.length}</span> 份 · 按识别到的代码分组 · 可以把文件直接拖进页面</p>
          <p className="text-3">支持 PDF / DOCX / TXT / MD / CSV，单个 ≤ 25MB。</p>
        </StatusChip>}
        info={<InfoButton label="隐私说明" defaultOpen={infoOpen}>
          <p>上传后在本机提取正文进资料库；AI 回答引用时标注资料与页码。原文件只存本机。</p>
          <p>原文件不会上传。材料任务只读取勾选文件；系统会根据目标自动选择处理方式。
            模型只会收到本轮需要的已提取正文或命中片段，正式报告保存在本机。</p>
          <p>未识别出代码的文件仍可在对话中检索。识别出的 A 股、港股、美股代码会用于归档分组、对话检索和同一标的个股研究的自动召回。</p>
        </InfoButton>}
        actionsLabel="研报资料工具"
        actions={<>
          <ToolbarGroup>
            <IconButton label="刷新" hint="重新读取资料列表" icon={<RefreshCw />} busy={reloading} disabled={reloading}
              onClick={() => { setReloading(true); void load().finally(() => setReloading(false)); }} />
          </ToolbarGroup>
          {(!loaded || reports.length > 0 || err) && <ToolbarGroup>
            <IconButton primary label="上传研报" hint="PDF / DOCX / TXT / MD / CSV，单个 ≤ 25MB，也可以直接拖进页面" icon={<Upload />} busy={busy}
              disabled={busy || deleting || taskBusy} onClick={pick}>{busy ? "上传中…" : "上传研报"}</IconButton>
          </ToolbarGroup>}
        </>}
      />
      <input ref={inputRef} type="file" multiple accept=".pdf,.docx,.txt,.md,.markdown,.csv" className="hidden"
        onChange={(e) => { if (e.target.files?.length) upload(e.target.files); e.target.value = ""; }} />

      {drag && <div className="mb-3 rounded border border-dashed border-accent bg-accent/10 py-6 text-center text-body text-1">松手上传 · PDF / DOCX / TXT / MD / CSV，单个 ≤ 25MB</div>}

      {!!uploads.length && <Panel className="mb-3" title="上传" meta={<span className="num">{uploads.filter((row) => row.state === "已入库").length} / {uploads.length} 已入库</span>}>
        <ul className="space-y-0.5 text-caption text-2" aria-live="polite">{uploads.map(row => <li key={row.id} className="break-all">{row.name} · <span className={row.state === "失败" ? "text-error" : row.state === "已入库" ? "text-1" : ""}>{row.state}</span>{row.error && ` · ${row.error}`}</li>)}</ul>
        {uploads.some(row => row.state === "失败") && <button type="button" disabled={busy || deleting || taskBusy} onClick={() => void upload([], true)} className="mt-2 text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">仅重试失败文件</button>}
      </Panel>}

      {/* 材料任务：勾选资料以后才展开；有进行中 / 已完成的任务也展开 */}
      {(!loaded || reports.length > 0 || taskOpen) && <section className={cn("ai-surface mb-3", taskOpen ? "p-3" : "px-3 py-2")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-body font-semibold text-1"><Bot className="h-4 w-4 text-2" strokeWidth={1.75} /> 材料任务
            {selected.length > 0 ? <span className="num font-normal text-caption text-3">已选 {selected.length} 份</span>
              : <InfoButton label="材料任务怎么用">勾选下面的资料，描述目标，系统自动选择处理方式。</InfoButton>}</h2>
          <Button size="sm" variant="ghost" disabled={!reports.length || taskBusy || busy || deleting}
            onClick={() => setSelected(selected.length === reports.length ? [] : reports.map((report) => report.id))}>
            {selected.length === reports.length && reports.length ? "取消全选" : "选择全部"}
          </Button>
        </div>

        {taskOpen && <>
        {selected.length > 0 && <>
          <div className="mt-3">{workflow}</div>
          <details className="mt-2 rounded border border-line px-3 py-2">
            <summary className="cursor-pointer break-all text-caption text-2 hover:text-1">
              核对所选资料 · {selection.slice(0, 2).map(r => r.name).join("、")}{selection.length > 2 && ` 等 ${selection.length} 份`}
            </summary>
            <ul className="mt-2 max-h-48 divide-y divide-line overflow-auto">
              {selection.map(r => <li key={r.id} className="flex min-w-0 items-center justify-between gap-2 py-1 text-caption">
                <button type="button" className="break-all text-left text-2 hover:text-accent" onClick={() => void preview(r)} disabled={taskBusy || busy || deleting}>{r.name}</button>
                <button type="button" className="shrink-0 text-3 hover:text-1" disabled={taskBusy || busy || deleting}
                  onClick={() => toggleReport(r.id)} aria-label={`取消选择 ${r.name}`}>取消选择</button>
              </li>)}
            </ul>
          </details>
          {selectionMissing && <p role="alert" className="mt-2 text-caption text-warn">有资料已移除。请重新选择，或
            <button type="button" className="underline" disabled={taskBusy || busy || deleting} onClick={() => setSelected(selection.map(r => r.id))}>清除失效项</button>。</p>}
        </>}
        <textarea aria-label="研报处理目标" value={objective} onChange={(e) => setObjective(e.target.value)} disabled={taskBusy || busy || deleting} rows={3}
          maxLength={8000} placeholder="例如：找出这些研报中关于收入变化、原因和风险提示的原文段落"
          className="mt-3 w-full resize-y rounded border border-line-strong bg-selected px-3 py-2 text-body outline-none placeholder:text-3 focus:border-accent disabled:opacity-50" />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <p className="text-caption text-3"><span>由系统自动判断，可能转为深研</span> · <Link className="underline decoration-line-strong underline-offset-2 hover:text-1" to="/tasks">在任务中心查找深研记录</Link></p>
          <span className="flex flex-wrap items-center gap-2">
          {taskBusy && deepRunId && <Button variant="secondary" onClick={() => void cancelDeep()} disabled={cancelPending}>
            {cancelPending ? "正在取消…" : "取消研究"}
          </Button>}
          <Button variant="primary" onClick={() => void submitTask()} disabled={!selected.length || selectionMissing || !objective.trim() || busy || deleting || !!deepRunId}
            loading={taskBusy} icon={<Play strokeWidth={1.75} />}>
            {taskBusy ? "正在判断并处理…" : "开始任务"}
          </Button>
          </span>
        </div>

        {routeDecision && <div className="mt-3 rounded bg-layer p-3">
          <p className="flex items-center gap-2 text-body font-medium text-1"><Route className="h-3.5 w-3.5 text-3" strokeWidth={1.75} />
            {taskBusy ? "本次任务" : "上次任务"} · {TARGET_LABELS[routeDecision.target]}
          </p>
          <p className="mt-1 text-caption leading-5 text-2">{routeDecision.reason}</p>
        </div>}
        {taskNotice && <div className="mt-3 text-body alert-warn">{taskNotice}</div>}
        {resultRun && <div className="mt-3 break-all text-body text-2"><JourneyLink className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={researchResultHref(resultRun)} context={{symbol: ""}}>打开本次研究进度与结果</JourneyLink><span className="ml-2 text-caption text-3">运行 ID <span className="font-mono">{resultRun}</span></span>{deepRunId === resultRun && !taskBusy && <button type="button" className="ml-3 text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={() => void retryDeep()}>重试查询原研究</button>}</div>}
        {linkedRun && !resultRun && <p role="alert" className="mt-3 text-body text-warn">研究运行编号无效。</p>}
        {taskError && <div className="mt-3 text-body alert-error">{taskError}</div>}
        {taskAnswer && <div className="research-paper mt-4 rounded">
          <p className="mb-3 flex flex-wrap items-center gap-x-2 text-body font-semibold text-1">任务结果</p>
          <div className="prose prose-sm dark:prose-invert max-w-none prose-blockquote:border-primary/40 prose-blockquote:text-1">
            <ReportAnswer content={taskAnswer} />
          </div>
        </div>}
        </>}
      </section>}

      {citationError && <div role="alert" className="mb-4 text-body alert-error">{citationError} <button type="button" className="underline" onClick={() => void load()}>重新读取列表</button></div>}
      {downloadError && <div role="alert" className="mb-4 text-body alert-error">{downloadError.message} <button type="button" className="ml-2 underline" onClick={() => void download(downloadError.report)}>重试下载</button></div>}
      {err && (
        <div className="mb-4 text-body alert-error">
          {err} <button type="button" className="ml-2 underline" onClick={()=>void load()}>重新读取列表</button>
        </div>
      )}

      {panel && <dialog ref={dialogRef} aria-labelledby="report-panel-title"
        onCancel={(e) => { e.preventDefault(); e.stopPropagation(); closePanel(); }}
        className="floating w-[min(48rem,92vw)] max-h-[85vh] p-4 text-1 backdrop:bg-black/60">
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 id="report-panel-title" className="break-all text-title font-semibold">{panel.kind === "preview" ? "正文预览" : "确认删除"} · {panel.report.name}</h2>
          <Button size="sm" variant="ghost" autoFocus disabled={deleting} onClick={closePanel}>关闭</Button>
        </div>
        {panel.kind === "preview" ? <>
          <p className="mb-3 text-caption text-3">本地提取的正文，不保留原文件版式；完整文件可下载查看。{panel.truncated ? "内容较长，此处仅显示前 10 万字或已提取部分。" : ""}</p>
          {panel.page && <p className="mb-2 text-caption text-1">引用指向第 {panel.page} 页，正文加载后将定位到对应页。</p>}
          <Button size="sm" variant="secondary" className="mb-3" icon={<Download strokeWidth={1.75} />} onClick={() => void download(panel.report)}>下载完整原文件</Button>
          {panel.downloadError && <p role="alert" className="mb-3 text-body text-1 err-icon">{panel.downloadError}</p>}
          {panel.error ? <p role="alert">{panel.error} <button type="button" className="ml-2 underline" onClick={()=>void preview(panel.report,panel.page,panelOrigin.current ?? "manual")}>重新读取正文</button></p> : panel.text === undefined ? <p role="status">正在读取正文…</p> : <ReportText key={panel.report.id} text={panel.text} page={panel.page} />}
        </> : <>
          <p className="mb-4 text-body text-1">将从本地资料库移除这份研报及正文索引，此操作不可撤销。</p>
          {panel.error && <p role="alert" className="mb-3 text-body text-1 err-icon">{panel.error}</p>}
          <Button variant="danger" disabled={deleting} onClick={() => void remove(panel.report)}>{deleting ? "删除中…" : "确认删除"}</Button>
        </>}
      </dialog>}

      {/* 列表（按正文里识别到的标的代码分组） */}
      {!loaded&&!err ? <p role="status" className="py-8 text-center text-body text-3">正在读取本地资料库…</p> : reports.length === 0 ? (
        err ? <Panel><p className="py-8 text-center text-body text-3">资料列表未取得，请重试；这不代表资料库为空。</p></Panel> :
        <Panel bodyClassName="grid justify-items-center gap-3 px-4 py-8 text-center">
          <Upload className="mb-2 h-10 w-10 text-accent" strokeWidth={1.35} aria-hidden="true"/>
          <h2 className="text-title font-semibold text-1">拖入研报，或选择文件</h2>
          <p className="text-caption text-2">PDF / DOCX / TXT / MD / CSV　·　每份 ≤ 25 MB</p>
          <Button className="my-2" variant="primary" onClick={pick} disabled={busy || deleting || taskBusy}>
            {busy ? "上传中…" : "上传研报"}
          </Button>
          <div className="mt-4 w-full max-w-5xl">{workflow}</div>
          <p className="max-w-xl text-caption leading-relaxed text-3">原文件不会上传。AI 仅接收本轮需要的正文或检索命中片段，引用标注资料与页码。</p>
        </Panel>
      ) : (
        <div className="space-y-2">
          <label className="mb-1 flex h-8 w-72 max-w-full items-center gap-2 rounded-md bg-layer px-2.5 text-3 focus-within:shadow-[inset_0_0_0_1px_hsl(var(--accent))]">
            <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
            <input aria-label="筛选资料" placeholder="按文件名或代码筛选" value={filter} onChange={(e) => setFilter(e.target.value)}
              className="h-full min-w-0 flex-1 bg-transparent text-body text-1 outline-none placeholder:text-3" />
          </label>
          {!grouped.length && <p className="py-6 text-center text-body text-3">没有匹配的资料。<button type="button" className="ml-1 underline" onClick={() => setFilter("")}>清除筛选</button></p>}
          {grouped.map(([group, items]) => (
            <Panel key={group} title={group} meta={<span className="num">{items.length} 份</span>} bodyClassName="px-3 py-0">
              <div className="divide-y divide-line/70">
                {items.map((r) => (
                  <div key={r.id} className="flex items-center gap-3 py-2">
                    <input type="checkbox" checked={selected.includes(r.id)} onChange={() => toggleReport(r.id)}
                      aria-label={`选择 ${r.name}`} disabled={taskBusy || busy || deleting}
                      className="h-3.5 w-3.5 shrink-0 accent-[hsl(var(--accent))]" />
                    <FileText className="h-4 w-4 shrink-0 text-3" strokeWidth={1.75} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body font-medium text-1">{r.name}</p>
                      <p className="num text-caption text-3">
                        {r.ext} · {fmtSize(r.size)} · {r.pages ? `${r.pages} 页 · ` : ""}{r.chars.toLocaleString()} 字 · {fmtDate(r.ts)}
                        {r.truncated ? " · 正文超长，已截取前 100 万字" : " · 已提取"}
                      </p>
                    </div>
                    <span className="flex shrink-0 items-center gap-0.5">
                      <Button size="sm" variant="ghost" onClick={() => void preview(r)} disabled={taskBusy || busy || deleting} title="预览正文">预览</Button>
                      <IconButton label="下载" icon={<Download />} tooltipAlign="end" onClick={() => void download(r)} />
                      <IconButton label="删除" icon={<Trash2 />} tooltipAlign="end" disabled={taskBusy || busy || deleting}
                        onClick={() => { previewSequence.current += 1; panelOrigin.current = "manual"; setPanel({ kind: "delete", report: r }); }} />
                    </span>
                  </div>
                ))}
              </div>
            </Panel>
          ))}
        </div>
      )}

      <Disclaimer />
    </div>
  );
}
