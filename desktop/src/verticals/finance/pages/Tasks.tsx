import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { backend, type BackgroundJob, type DebateState, type RunListItem } from "../lib/backend";
import { jobNote, jobStatusLabel, jobTitle, stageReason, taskHistory, taskRows, unfinishedText } from "../lib/taskResults";
import { useStockNames } from "../lib/useStockNames";
import { pollWhileVisible } from "../lib/pollLoop";
import { CheckCircle2, ChevronRight, CircleAlert, CircleDashed, CircleSlash, RefreshCw } from "lucide-react";
import { TaskCenterHeader } from "../components/TaskCenterHeader";
import { Button } from "../components/ui/Button";
import { IconButton } from "../components/ui/IconButton";
import { StatusChip } from "../components/ui/StatusChip";
import { Tabs } from "../components/ui/Tabs";
import { ToolbarGroup } from "../components/ui/Toolbar";
import { DebateReport } from "../components/DebateReport";
import { JourneyLink } from "../components/JourneyLink";
import { MonitorStatus } from "../components/MonitorStatus";
import { SourcePanel } from "../components/SourcePanel";
import { hydrateNotes, loadNotes } from "../lib/notes";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { useTaskLists } from "../lib/taskLists";
import { RUN_PAGE_SIZE } from "../lib/query/personal";
import "./tasks.css";

const START_TASKS = [
  { path: "/research", title: "深度研究", note: "选公司、核对证据、查看报告" },
  { path: "/debate", title: "多空辩论", note: "对照多空观点与反证" },
  { path: "/backtest", title: "AI 回测", note: "描述规则，用历史数据验证" },
] as const;

/** 空状态先说这一页管什么，再给三个入口；只跳转，不替用户发起任何 AI 任务。 */
export function TaskStart() {
  return <section className="ac-box ac-task-start">
    <h2>还没有任务</h2>
    <p>深度研究、多空辩论和 AI 回测要跑几分钟。发起后可以去看别的，进度和结果回这里找。</p>
    <div className="ac-task-options">
      {START_TASKS.map(({ path, title, note }) => <JourneyLink key={path} to={path}>
        <svg viewBox="0 0 164 70" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          {path === "/research" ? <>
            {[0, 1, 2].map(i => <rect key={i} x={42+i*8} y={6+i*5} width="58" height="45" rx="5" fill="hsl(var(--bg-1))" opacity={.45 + i*.25}/>)}
            <path d="M70 28h25m-25 9h18m-18 9h12" strokeLinecap="round"/>
            <circle cx="106" cy="43" r="12" fill="hsl(var(--bg-2))"/><path d="m115 52 11 11" strokeWidth="3"/>
          </> : path === "/debate" ? <>
            <path d="M25 12h48v31H58l-10 8v-8H25Z" fill="currentColor" fillOpacity=".14"/>
            <path d="M91 18h48v31h-16v8l-10-8H91Z" fill="currentColor" fillOpacity=".14"/>
            <path d="M35 23h20m-20 9h28m38-3h27m-27 9h18M83 9v52" strokeDasharray="6 2" />
          </> : <>
            {[13,20,15,24,14,10,18,14,9,21,27,30].map((v,i) => <rect key={i} x={24+i*10} y={60-v} width="6" height={v} fill="currentColor" stroke="none" opacity=".36"/>)}
            <path d="M24 37 44 18l18 11 13-10 19 13 9-12 14 5 18-16" strokeWidth="2"/>
          </>}
        </svg>
        <strong>{title}</strong>
        <span>{note}</span>
      </JourneyLink>)}
    </div>
  </section>;
}

const STAGE_LABEL: Record<string, string> = { done:"已完成", pending:"待开始", running:"进行中", failed:"未完成", cancelled:"已中止", aborted:"已中止" };

/** 任务已经停下来以后，没轮到的那步写「没做」：它不会自己接着跑，写「待开始」会让人一直等 */
const ENDED_LABEL: Record<string, string> = { pending:"没做", running:"没做完" };
const stageWord = (status: string, live: boolean) => (!live && ENDED_LABEL[status]) || (STAGE_LABEL[status] ?? status);

/** 只根据服务端返回的环节渲染，直接定位并展开所选环节。openable 是有内容可展开的那几步，其余的点不开。 */
export function TaskStages({ stages, live = true, openable }: { stages: DebateState["stages"]; live?: boolean; openable?: ReadonlySet<string> }) {
  if (!stages.length) return null;
  return <ol className="ac-stages" aria-label="辩论阶段">
    {stages.map((stage,i) => <li key={stage.id}>
      <button type="button" data-state={stage.status} disabled={openable && !openable.has(stage.id)}
        aria-controls={openable && !openable.has(stage.id) ? undefined : `task-stage-${stage.id}`}
        onClick={() => {
          const target = document.getElementById(`task-stage-${stage.id}`);
          if (target instanceof HTMLDetailsElement) {
            target.open = true;
            target.querySelector("summary")?.focus({ preventScroll: true });
            target.scrollIntoView({ block: "nearest" });
          }
        }}>
        <span>{String(i+1).padStart(2,"0")} · {stageWord(stage.status, live)}</span>
        <b>{stage.label}</b>
      </button>
    </li>)}
  </ol>;
}

type TaskRow = ReturnType<typeof taskRows>[number];

function running(job: BackgroundJob) {
  return job.status === "running" || job.status === "cancelling";
}

type TaskEvents = NonNullable<BackgroundJob["events"]>;

// 进度只需要当前快照。中间稿逐段变长，保留所有历史预览会反复占用同一份正文的内存。
export function latestTaskEvents(events: TaskEvents): TaskEvents {
  const latest = new Map<string, TaskEvents[number]>();
  for (const row of events) {
    const { event } = row;
    if (event.type === "preview") latest.set("preview:" + event.stage, row);
    else if (event.type === "state" || event.type === "done") latest.set("state", row);
    else if (["dossier", "guided_phase"].includes(event.type)) latest.set(event.type, row);
  }
  return [...latest.values()];
}

const useJobNames = (jobs: readonly BackgroundJob[]) => useStockNames(jobs.map(job => job.title.trim()));

export function Tasks() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const fromList = (useLocation().state as { fromTaskList?: boolean } | null)?.fromTaskList === true;
  const selected = params.get("job") ?? "";
  const [preview, setPreview] = useState("");
  const id = selected || preview;
  const [received, setDetail] = useState<BackgroundJob | null>(null);
  const [detailError, setDetailError] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const detail = received?.id === id ? received : null;

  useEffect(() => {
    setDetailError("");
    if (!id) return;
    // 只加载所选任务的增量事件。切换、手动刷新时各自从头同步，旧请求不能写回新任务。
    let after = 0;
    let events: TaskEvents = [];
    return pollWhileVisible(async signal => {
      const job = await backend.backgroundJob(id, after, signal);
      if (signal.aborted) return null;
      const fresh = (job.events ?? []).filter(row => row.seq > after);
      after = fresh.at(-1)?.seq ?? after;
      if (fresh.length) events = latestTaskEvents(events.concat(fresh));
      setDetail({ ...job, events });
      setDetailError("");
      return running(job) ? 2500 : null;
    }, 2500, { onFail: () => setDetailError("任务详情暂时无法更新，请重试。") });
  }, [id, refreshVersion]);

  return <TaskBoard selected={selected} detail={detail} detailError={detailError} preview={setPreview}
    reloadDetail={() => setRefreshVersion(n => n + 1)}
    choose={job => {
      const step = taskHistory(selected, job, fromList);
      if (step.back) { void navigate(-1); return; }
      setParams(previous => {
        const next = new URLSearchParams(previous);
        if (job) next.set("job", job); else next.delete("job");
        return next;
      }, { replace: step.replace, state: step.fromList ? { fromTaskList: true } : null });
    }} />;
}

function TaskBoard({ selected, detail, detailError, preview, choose, reloadDetail }: {
  selected: string; detail: BackgroundJob | null; detailError: string;
  preview: (id: string) => void; choose: (id: string) => void; reloadDetail: () => void;
}) {
  const [filter, setFilter] = useState("all");
  const [runPages, setRunPages] = useState<string[]>([]);
  const before = runPages.at(-1);
  const { jobs, runs } = useTaskLists(before);
  const page = (runs.data ?? []).slice(0, RUN_PAGE_SIZE);
  const nameOf = useJobNames(jobs.data ?? []);
  const rows = taskRows(jobs.data ?? [], page, nameOf).sort((a, b) =>
    Number(b.group === "active") - Number(a.group === "active") || b.date.localeCompare(a.date));
  const pending = rows.filter(row => row.group === "attention").length;
  const active = rows.filter(row => row.group === "active").length;
  const visible = rows.filter(row => filter === "all" || row.group === filter);
  const first = visible[0];
  const loading = jobs.isPending || runs.isPending;
  const error = jobs.isError || runs.isError;
  const empty = !loading && !error && !rows.length && !selected && !before;
  const panel = useRef<HTMLElement>(null);
  const list = useRef<HTMLElement>(null);
  const refresh = () => { void jobs.refetch(); void runs.refetch(); reloadDetail(); };
  const updated = Math.max(jobs.dataUpdatedAt, runs.dataUpdatedAt);

  // 窄屏上没点开任务时详情整块不显示（tasks.css 里列表、详情二选一），那时不替它取数，也不把第一条标成选中
  const [panelShown, setPanelShown] = useState(true);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setPanelShown(el.offsetWidth > 0));
    watch.observe(el);
    return () => watch.disconnect();
  }, [empty]);
  // 未点选时优先展开最前面的活动任务。不自动读取历史报告或全量笔记。
  const auto = !selected && panelShown && first && !first.href && (first.group === "active" || first.id === detail?.id) ? first.id : "";
  useEffect(() => { preview(auto); }, [auto, preview]);
  const displayId = selected || auto;
  const shown = detail?.id === displayId ? detail : null;
  const listed = jobs.data?.find(job => job.id === displayId);
  const refetchJobs = jobs.refetch;
  useEffect(() => {
    if (shown && !running(shown) && listed && running(listed)) void refetchJobs();
  }, [shown, listed, refetchJobs]);

  const open = (id: string) => {
    choose(id);
    requestAnimationFrame(() => {
      panel.current?.focus({ preventScroll: true });
      if (panel.current && list.current && panel.current.offsetTop > list.current.offsetTop) {
        panel.current.scrollIntoView({ block: "start" });
      }
    });
  };
  const selectFilter = (value: string) => {
    setFilter(value);
    if (selected) choose("");
  };

  return <div className="ac-center ac-tasks">
    <TaskCenterHeader tab="tasks"
      status={!error && !loading && !before && active > 0
        ? <StatusChip tone="live" text={<><span className="num">{active}</span> 个进行中，离开也会继续</>} /> : undefined}
      actionsLabel="任务工具" actions={<ToolbarGroup>
        {updated > 0 && !error && <span className="task-sync num">{beijingText(updated, "time-sec")} 更新</span>}
        <IconButton label="刷新任务" icon={<RefreshCw />} busy={jobs.isFetching || runs.isFetching}
          disabled={jobs.isFetching || runs.isFetching} onClick={refresh}>刷新</IconButton>
      </ToolbarGroup>} />
    <MonitorStatus />
    <SourcePanel />
    {error && <div className="mb-3 text-sm text-warning" role="alert">
      {jobs.isError && "辩论和回测列表暂未更新。"}{runs.isError && "深度研究列表暂未更新。"}
      <Button variant="link" onClick={refresh}>重新读取</Button>
    </div>}
    {empty ? <TaskStart /> : <div className="task-board" data-open={selected ? "" : undefined}>
      <section aria-label="后台任务" className="task-list ac-box" ref={list} tabIndex={-1}>
        <Tabs variant="segment" label="任务状态筛选" value={filter} onChange={selectFilter}
          options={[{key:"all",label:"全部"},{key:"active",label:"进行中"},{key:"attention",label:"未完成",badge: !loading && !error && pending ? pending : undefined},{key:"done",label:"已完成"}]} />
        {loading && <p role="status" className="task-placeholder">正在读取任务列表…</p>}
        {!loading && !error && !visible.length && <div className="task-placeholder" role="status">
          <p>{rows.length ? "这个状态下没有任务。" : "没有找到任务记录。"}</p>
          {filter !== "all" && <Button variant="link" onClick={() => selectFilter("all")}>查看全部任务</Button>}
        </div>}
        <div className="task-scroll">
          {visible.map(row => <TaskEntry key={(row.href ? "run:" : "job:") + row.id}
            row={row} run={row.href ? page.find(run => run.run_id === row.id) : undefined}
            current={selected ? !row.href && row.id === selected : panelShown && row === first} onOpen={open} />)}
        </div>
        {(before || (runs.data?.length ?? 0) > RUN_PAGE_SIZE) && <div className="mt-3 flex flex-wrap justify-between gap-3 text-caption">
          {before && <Button variant="link" onClick={() => setRunPages(p => p.slice(0, -1))}>上一页深研</Button>}
          {(runs.data?.length ?? 0) > RUN_PAGE_SIZE && <Button variant="link" onClick={() => setRunPages(p => [...p, page.at(-1)!.run_id])}>查看更早的深研</Button>}
        </div>}
      </section>

      <section aria-label="任务详情" className="task-panel ac-box" ref={panel} tabIndex={-1}>
        <button type="button" className="task-back" onClick={() => { choose(""); requestAnimationFrame(() => list.current?.focus({ preventScroll: true })); }}>返回任务列表</button>
        {displayId ? <>
          {detailError && <p role="alert" className="mb-3 text-sm text-warning">{detailError} <Button variant="link" onClick={reloadDetail}>重试</Button></p>}
          {shown ? <TaskDetail key={shown.id} detail={shown} explicit={!!selected} stale={!!detailError} refresh={refresh} />
            : <p role="status" className="task-placeholder">{detailError ? "任务内容尚未取得。" : "正在读取所选任务…"}</p>}
        </> : first ? <TaskOverview row={first} run={first.href ? page.find(run => run.run_id === first.id) : undefined} open={open} />
          : <p role="status" className="task-placeholder">{loading ? "正在同步进度…" : "选择一项任务查看详情。"}</p>}
      </section>
    </div>}
  </div>;
}

const taskIcon = { active: CircleDashed, attention: CircleAlert, done: CheckCircle2, closed: CircleSlash };

function StageCount({ done, total }: { done?: number | null; total?: number | null }) {
  if (done == null || total == null || !Number.isInteger(total) || !Number.isInteger(done) || total < 1 || done < 0 || done > total) return null;
  return <span className="task-progress">
    <progress value={done} max={total} aria-label="已完成阶段" />
    <span className="num">已完成 {done} / {total} 阶段</span>
  </span>;
}

function TaskEntry({ row, run, current, onOpen }: {
  row: TaskRow; run?: RunListItem; current: boolean; onOpen: (id: string) => void;
}) {
  const Icon = taskIcon[row.group as keyof typeof taskIcon] ?? CircleDashed;
  const body = <>
    <span className="task-entry-status"><Icon size={14} aria-hidden="true" />{row.label}</span>
    <time dateTime={row.date || undefined} className="num">{beijingText(row.date, "md-time", "时间未记录")}</time>
    <strong>{row.title}</strong>
    <ChevronRight size={16} aria-hidden="true" />
    {run && row.group === "active" && <StageCount done={run.stages_done} total={run.stages_total} />}
    {row.note && <span className="task-entry-note">{row.note}</span>}
  </>;
  const style = { className: "task-entry", "data-group": row.group, "data-current": current || undefined };
  return row.href
    ? <JourneyLink {...style} context={{ symbol: "" }} to={row.href}>{body}</JourneyLink>
    : <button {...style} type="button" aria-pressed={current} onClick={() => onOpen(row.id)}>{body}</button>;
}

function timing(date: string, live: boolean) {
  const started = Date.parse(date);
  if (!Number.isFinite(started)) return "开始时间未记录";
  const minutes = Math.floor((Date.now() - started) / 60_000);
  const elapsed = minutes >= 60 ? `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟` : `${minutes} 分钟`;
  return beijingText(date, "datetime") + " 开始" + (live && minutes >= 1 ? ` · 已运行 ${elapsed}` : "");
}

export function TaskOverview({ row, run, open }: { row: TaskRow; run?: RunListItem; open: (id: string) => void }) {
  const active = row.group === "active";
  const attention = row.group === "attention";
  const readable = row.group === "done" || run?.status === "incomplete";
  const action = active ? "查看研究进度" : readable ? "打开研究报告" : "查看这次研究";
  return <>
    <div className="task-summary" data-group={row.group}>
      <span>{row.label}</span>
      <h2>{row.title}</h2>
      <p className="num">{timing(row.date, active)}</p>
      {run && <StageCount done={run.stages_done} total={run.stages_total} />}
    </div>
    {attention && row.note && <p className="task-note">{row.note}</p>}
    {row.href ? <JourneyLink className="task-action" context={{ symbol: "" }} to={row.href}>{action}</JourneyLink>
      : <button type="button" className="task-action" onClick={() => open(row.id)}>查看任务详情</button>}
  </>;
}

function StopTask({ id, refresh, stale }: { id: string; refresh: () => void; stale: boolean }) {
  const [step, setStep] = useState<"idle" | "confirm" | "sending" | "sent" | "failed">("idle");
  const cancel = async () => {
    setStep("sending");
    try {
      const result = await backend.cancelBackgroundJob(id);
      setStep(result.requested ? "sent" : "failed");
      refresh();
    } catch { setStep("failed"); }
  };
  if (step === "sent") return <span role="status">已请求中止，等待确认…</span>;
  if (step === "failed") return <span role="alert">未能确认中止状态。 <Button variant="link" onClick={() => { setStep("idle"); refresh(); }}>刷新状态</Button></span>;
  if (step === "idle") return <Button variant="ghost" size="sm" className="ml-auto" disabled={stale} onClick={() => setStep("confirm")}>中止任务</Button>;
  return <div className="task-confirm" role="group" aria-label="确认中止任务">
    <span>中止后无法继续本次任务。</span>
    <Button size="sm" disabled={step === "sending"} onClick={() => setStep("idle")}>继续运行</Button>
    <Button variant="danger" size="sm" loading={step === "sending"} disabled={stale} onClick={() => void cancel()}>确认中止</Button>
  </div>;
}

const PHASES: Record<string, string> = {
  catalog: "读取工具能力", plan: "确认参数与实验规则", execute: "读取历史数据并计算", compose: "整理结果与口径",
};

export function TaskDetail({ detail, refresh, explicit, stale }: {
  detail: BackgroundJob; refresh: () => void; explicit: boolean; stale: boolean;
}) {
  const [archive, setArchive] = useState("");
  const live = running(detail);
  useEffect(() => {
    if (!explicit || live) return;
    let gone = false;
    void hydrateNotes().then(() => {
      if (gone) return;
      const found = loadNotes().filter(n => n.source?.job === detail.id);
      if (found.length === 1) setArchive(found[0]!.id);
    }).catch(() => {});
    return () => { gone = true; };
  }, [detail.id, explicit, live]);
  const events = (detail.events ?? []).map(row => row.event).reverse();
  const debate = events.find(event => event.type === "done" || event.type === "state");
  const stages = debate && "state" in debate ? debate.state.stages : [];
  const dossier = events.find(event => event.type === "dossier");
  const phase = (events as { type: string; phase?: string }[]).find(event => event.type === "guided_phase")?.phase;
  const backtest = detail.key.startsWith("guided:backtest:");
  const needsInput = detail.outcome === "needs_input";
  const id = encodeURIComponent(detail.id);
  const code = detail.key.startsWith("debate:") ? encodeURIComponent(detail.key.slice(7)) : "";
  const label = jobStatusLabel(detail);
  const note = jobNote(detail);
  const nameOf = useJobNames([detail]);
  // 有正文或有报错的阶段才展开得开；还没写出东西的、跟着整场一起中止的不留空折叠行
  const bodies = stages.map(s => {
    const preview = events.find(event => event.type === "preview" && event.stage === s.id);
    return { s, text: s.text || (preview?.type === "preview" ? preview.text : "") };
  }).filter(({ s, text }) => text || (s.error && s.status !== "cancelled"));
  const unfinished = detail.status === "completed" && detail.outcome === "partial" ? unfinishedText(stages) : "";
  const writing = stages.find(stage => stage.status === "running");
  const reason = detail.error?.trim();
  return <>
    <div className="task-summary" data-group={taskRows([detail], [])[0]!.group}>
      <span>{label}</span>
      <h2>{jobTitle(detail, nameOf)}</h2>
      <p className="num">{timing(detail.created_at, live)}</p>
      {stages.length > 0 && <StageCount done={stages.filter(stage => stage.status === "done").length} total={stages.length} />}
    </div>
    {reason && (detail.status === "cancelled" ? <p className="task-note">{reason}</p> : <p className="task-note text-warning" role="alert">{reason}</p>)}
    {note && <p className="task-note">{unfinished ? `没做完的阶段：${unfinished}。已经写出来的内容在下面。` : note}</p>}
    {detail.status === "running" && <p role="status" className="task-note">
      {writing ? `正在写「${writing.label}」` : (backtest ? PHASES[phase ?? ""] ?? "正在准备回测"
        : dossier ? <>{dossier.title}{dossier.total > 0 && ` · ${dossier.loaded} / ${dossier.total}`}</> : "正在准备资料…")}
    </p>}
    <div className="task-actions">
      {/* 没做成的先给去重新发起的地方（只打开这只票的辩论页，不替用户发起）；那一场写出过东西的仍能打开看 */}
      {code && detail.status === "failed" && <JourneyLink className="task-action" to={`/debate?symbol=${code}`}>去重新发起</JourneyLink>}
      {code && (detail.status !== "failed" || bodies.length > 0) && <JourneyLink to={`/debate?job=${id}&symbol=${code}`}
        className={detail.status === "failed" ? "text-caption text-2 hover:underline" : "task-action"}>{detail.status === "failed" ? "打开这一场" : "打开辩论"}</JourneyLink>}
      {backtest && <JourneyLink className="task-action" to={`/backtest?job=${id}`}>
        {needsInput ? "继续补充参数" : detail.status === "completed" ? "查看回测结果" : "打开回测"}
      </JourneyLink>}
      {!live && <JourneyLink className="text-caption text-2 hover:underline" to={archive ? `/notes?id=${encodeURIComponent(archive)}` : "/notes"}>
        {archive ? "查看本轮记录" : "浏览全部记录"}
      </JourneyLink>}
      {detail.status === "running" && <StopTask id={detail.id} refresh={refresh} stale={stale} />}
    </div>
    <TaskStages stages={stages} live={live} openable={new Set(bodies.map(({ s }) => s.id))} />
    {bodies.map(({ s, text }) =>
      <details id={`task-stage-${s.id}`} key={s.id} className="mb-3 rounded-lg bg-layer p-3" open={s.id === "referee"}>
        <summary className="cursor-pointer text-sm font-medium">{s.label} · {stageWord(s.status, live)}</summary>
        {s.error && s.status !== "cancelled" && <p className="task-note text-warning">{stageReason(s.error)}</p>}
        {text && <div className="mt-3">{live && s.status === "running" && <p className="mb-2 text-xs text-muted-foreground">正在生成 · 尚未定稿</p>}
          <DebateReport content={text} /></div>}
      </details>)}
  </>;
}
