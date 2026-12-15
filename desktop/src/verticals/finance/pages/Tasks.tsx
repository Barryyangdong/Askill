import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { backend, type BackgroundJob, type DebateState, type RunListItem } from "../lib/backend";
import { jobStatusLabel, taskRows } from "../lib/taskResults";
import { pollWhileVisible } from "../lib/pollLoop";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "../components/ui/PageHeader";
import { Button } from "../components/ui/Button";
import { IconButton } from "../components/ui/IconButton";
import { StatusChip } from "../components/ui/StatusChip";
import { Tabs } from "../components/ui/Tabs";
import { ToolbarGroup } from "../components/ui/Toolbar";
import { DebateReport } from "../components/DebateReport";
import { JourneyLink } from "../components/JourneyLink";
import { MonitorStatus } from "../components/MonitorStatus";
import { hydrateNotes, loadNotes } from "../lib/notes";
import { beijingText } from "../../../core/lib/beijingTime.ts";

const STAGE_LABEL: Record<string, string> = { done:"已完成", pending:"待开始", running:"进行中", failed:"未完成", cancelled:"已中止", aborted:"已中止" };

export function Tasks() {
  const [params,setParams]=useSearchParams();
  const [filter,setFilter]=useState('all');
  const [jobs, setJobs] = useState<BackgroundJob[]>([]);
  const [runs, setRuns] = useState<RunListItem[] | null>(null);
  const [runsError, setRunsError] = useState(false);
  const [runPages, setRunPages] = useState<string[]>([]);
  const beforeRun = runPages.at(-1);
  const [hasOlderRuns, setHasOlderRuns] = useState(false);
  const selected = params.get('job')??"";
  const [received, setDetail] = useState<BackgroundJob | null>(null);
  const detail = received?.id === selected ? received : null;
  const [error, setError] = useState("");
  const [healthError, setHealthError] = useState(false);
  const [health,setHealth]=useState<Awaited<ReturnType<typeof backend.sourceHealth>> | null>(null);
  const [listLoading,setListLoading]=useState(true);
  const [detailError,setDetailError]=useState('');
  const [refreshVersion,setRefreshVersion]=useState(0);
  const [archiveMatch,setArchiveMatch]=useState<{job:string; id:string}|null>(null);
  useEffect(()=>{
    if(!selected || !detail || ['running','cancelling'].includes(detail.status))return;
    let gone=false;
    void hydrateNotes().then(()=>{if(gone)return;const found=loadNotes().filter(n=>n.source?.job===selected);setArchiveMatch(found.length===1?{job:selected,id:found[0]!.id}:null);}).catch(()=>{if(!gone)setArchiveMatch(null);});
    return()=>{gone=true;};
  },[selected,detail?.status]);
  useEffect(() => pollWhileVisible(async signal => {
    try {
      const rows = await backend.backgroundJobs(signal);
      if (!signal.aborted) { setJobs(rows); setError(''); }
      return rows.some(j => ['running','cancelling'].includes(j.status)) ? 2000 : 15000;
    } catch { if (!signal.aborted) setError('任务列表暂未更新，已有任务仍在后台运行。'); return 10000; }
    finally { if (!signal.aborted) setListLoading(false); }
  }, 10000), [refreshVersion]);
  useEffect(() => pollWhileVisible(async signal => {
    try {
      const rows = await backend.runs(51, signal, beforeRun);
      if (!signal.aborted) {
        setRuns(rows.slice(0, 50)); setHasOlderRuns(rows.length > 50); setRunsError(false);
      }
    } catch { if (!signal.aborted) setRunsError(true); }
    return 30000;
  }, 30000), [refreshVersion, beforeRun]);
  useEffect(() => {
    if (!selected) return;
    setDetailError('');
    return pollWhileVisible(async signal => {
      try {
        const job = await backend.backgroundJob(selected, 0, signal);
        if (!signal.aborted) { setDetail(job); setDetailError(''); }
        return ['running','cancelling'].includes(job.status) ? 2000 : null;
      } catch { if (!signal.aborted) setDetailError('所选任务暂时无法读取。可重试或选择其他任务。'); return 10000; }
    }, 10000);
  }, [selected, refreshVersion]);
  // 数据源的成功率、缓存命中和耗时是运行观测
  useEffect(() => pollWhileVisible(async signal => {
    try {
      const sources = await backend.sourceHealth();
      if (!signal.aborted) { setHealth(sources); setHealthError(false); }
    } catch { if (!signal.aborted) setHealthError(true); }
    return 30000;
  }, 30000), []);
  const rows = taskRows(jobs, runs ?? []);
  const visibleJobs = rows.filter(row => filter === 'all' || row.group === filter);
  const state = [...(detail?.events ?? [])].reverse().find(r => r.event.type === "done" || r.event.type === "state")?.event as { state?: DebateState } | undefined;
  const latestPreview=(id:string)=>[...(detail?.events??[])].reverse().find(r=>r.event.type==='preview'&&r.event.stage===id)?.event as {text?:string}|undefined;
  const dossier=[...(detail?.events??[])].reverse().find(r=>r.event.type==='dossier')?.event as {title?:string;loaded?:number;total?:number}|undefined;
  const phase=[...(detail?.events??[])].reverse().map(r=>r.event as unknown as {type:string;phase?:string}).find(e=>e.type==='guided_phase')?.phase;
  const active = rows.filter(row => row.group === 'active').length;
  const empty = !listLoading && !error && !runsError && runs && !rows.length && !selected && !beforeRun;
  return <div>
    <PageHeader title="任务中心" description={active ? "离开页面后继续运行" : undefined}
      status={active>0 ? <StatusChip tone="live" text={<><span className="num">{active}</span> 个进行中</>} /> : undefined}
      actionsLabel="任务工具"
      actions={<ToolbarGroup><IconButton label="刷新" icon={<RefreshCw />} busy={listLoading} onClick={()=>setRefreshVersion(n=>n+1)} /></ToolbarGroup>} />
    <MonitorStatus />
    <details className="panel mb-4 p-3"><summary className="cursor-pointer text-body text-1">数据源状态 · {healthError || !health ? "最近失败数未知" : `${health.filter(r=>r.consecutive_failures>0).length} 项最近失败`}</summary>
      {healthError && <p role="status" className="text-xs text-warning">数据源统计暂未更新，任务状态独立更新。</p>}
      <div className="mt-3 overflow-auto"><table className="data-table num"><thead><tr><th>来源端点</th><th>成功 / 失败</th><th>缓存命中</th><th>直连成功率</th><th>近100次耗时 P50 / P95</th><th>最近耗时</th><th>最近访问</th></tr></thead><tbody>{health?.map(r=><tr key={r.endpoint}><td>{r.endpoint}</td><td className={r.consecutive_failures?"text-warning":""}>{r.success} / {r.failed}</td><td>{r.cached}</td><td>{r.success_rate==null?"—":`${(r.success_rate*100).toFixed(1)}%`}</td><td>{r.p50_ms==null?"—":`${r.p50_ms} / ${r.p95_ms} ms`}<span className="ml-2 text-muted-foreground">n={r.latency_samples??0}</span></td><td>{r.last_ms} ms</td><td>{beijingText(r.last_at)}</td></tr>)}</tbody></table></div>
      <p className="mt-2 text-xs text-muted-foreground">本机观测；缓存命中单列，成功次数不代表行情实时性。</p>
    </details>
    {error && <p role="alert" className="mb-3 text-sm text-warning">{error}</p>}
    {empty ? <div className="panel grid min-h-64 place-content-center gap-2 text-center" role="status">
      <h2>暂无后台任务</h2><p className="text-caption text-2">深度研究、多空辩论和回测的进度将显示在这里。</p>
    </div> : <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
      <section aria-label="后台任务" className="space-y-2">
        <Tabs variant="segment" label="任务状态筛选" className="mb-3" value={filter} onChange={setFilter}
          options={[{key:'all',label:'全部'},{key:'active',label:'进行中'},{key:'attention',label:'待处理'},{key:'done',label:'已完成'}]} />
        {!listLoading && !runsError && !error && runs && !!rows.length && !visibleJobs.length && <p role="status" className="p-3 text-xs text-muted-foreground">这个状态下没有任务。</p>}

        {(listLoading || (!runs && !runsError)) && <p role="status" className="p-4 text-sm text-muted-foreground">正在读取任务列表…</p>}
        {runsError && <p role="status" className="text-sm text-warning">深研列表暂未更新。 <Button variant="link" onClick={()=>setRefreshVersion(n=>n+1)}>重试</Button></p>}
        {!listLoading && !error && !runsError && runs && !rows.length && <p className="p-4 text-sm text-muted-foreground">还没有后台任务。发起深研、多空辩论或回测后可在此跟踪。</p>}
        {visibleJobs.map(row => {
          const body = <><span className="flex justify-between gap-2 text-body"><strong className="min-w-0 truncate font-medium text-1">{row.title}</strong><span className="shrink-0 text-caption text-2">{row.label}</span></span>
            <span className="mt-1 block break-all text-xs text-muted-foreground">{row.date && beijingText(row.date)}{row.href && ` · ${row.id}`}</span></>;
          const cls = "block w-full rounded-lg border p-3 text-left transition-colors hover:bg-layer ";
          return row.href
            ? <JourneyLink key={'run:'+row.id} className={cls+'border-transparent bg-layer/40'} context={{symbol: ""}} to={row.href}>{body}</JourneyLink>
            : <button key={'job:'+row.id} aria-pressed={selected === row.id} className={cls+(selected === row.id ? "border-transparent bg-selected shadow-[inset_2px_0_0_hsl(var(--accent))]" : "border-transparent bg-layer/40")}
                onClick={() => setParams(previous => { const next = new URLSearchParams(previous); next.set("job",row.id); return next; }, {replace:true})}>{body}</button>;
        })}
        {(hasOlderRuns || beforeRun) && <div className="flex gap-3 text-xs">
          {beforeRun && <Button variant="link" onClick={() => { setRuns(null); setHasOlderRuns(false); setRunPages(p => p.slice(0,-1)); }}>上一页深研</Button>}
          {hasOlderRuns && runs?.length && <Button variant="link" onClick={() => { setRunPages(p => [...p, runs[runs.length-1]!.run_id]); setHasOlderRuns(false); setRuns(null); }}>查看更早的深研</Button>}
        </div>}
      </section>
      <section aria-label="任务详情" className="panel min-w-0 p-4">
        {detailError&&<p role="alert" className="mb-3 text-sm text-warning">{detailError} <Button variant="link" onClick={()=>setRefreshVersion(n=>n+1)}>重试</Button></p>}
        {!detail ? <p role="status" className="text-sm text-muted-foreground">{selected ? (detailError ? "任务内容尚未取得。" : "正在读取所选任务…") : "选择任务查看阶段和已生成内容。"}</p> : <>
          <div className="mb-4 flex flex-wrap items-center gap-3 text-sm"><strong>{detail.title} · {jobStatusLabel(detail)}</strong>
            {detail.key.startsWith("debate:") && <JourneyLink className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/debate?job=${encodeURIComponent(detail.id)}&symbol=${encodeURIComponent(detail.key.slice(7))}`}>打开辩论</JourneyLink>}
            {detail.key.startsWith("guided:backtest:")&&<JourneyLink className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/backtest?job=${encodeURIComponent(detail.id)}`}>查看回测结果 / 继续补充</JourneyLink>}
            {archiveMatch?.job===detail.id?<JourneyLink className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/notes?id=${encodeURIComponent(archiveMatch.id)}`}>查看本轮记录</JourneyLink>:<><JourneyLink className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to="/notes">浏览全部记录</JourneyLink><span className="text-xs text-muted-foreground">本轮归档尚无法可靠关联，请以任务内成果为准。</span></>}
            {detail.status === "running" && <Button variant="danger" size="sm" className="ml-auto" onClick={() => void backend.cancelBackgroundJob(detail.id).catch(() => setError("中止请求未送达，请重试。"))}>中止任务</Button>}
          </div>
          {detail.error && <p role="alert" className="mb-3 text-sm text-warning">{detail.error}</p>}
          {detail.status==='running'&&<p role="status" className="mb-3 text-xs text-muted-foreground">已运行 {Math.max(0,Math.floor((Date.now()-Date.parse(detail.created_at))/1000))} 秒 · {dossier?.title}{dossier?.total?` ${dossier.loaded}/${dossier.total}`:''}</p>}
          {state?.state?.stages.map(s => <details id={`task-stage-${s.id}`} key={s.id} className="mb-3 rounded-lg bg-layer p-3" open={s.id === "referee"}>
            <summary className="cursor-pointer text-sm font-medium">{s.label} · {STAGE_LABEL[s.status] ?? s.status}</summary>
            {(s.text||latestPreview(s.id)?.text)&&<div className="mt-3">{s.status==='running'&&<p className="mb-2 text-xs text-muted-foreground">正在生成 · 尚未定稿</p>}<DebateReport content={s.text||latestPreview(s.id)!.text!} /></div>}
          </details>)}
          {!state && <p role="status" className="text-sm text-muted-foreground">{detail.key.startsWith("guided:")?`${detail.status==='running'?({catalog:'读取工具能力',plan:'确认参数与实验规则',execute:'读取历史数据并计算',compose:'整理结果与口径'} as Record<string,string>)[phase??'']??'正在准备':''} · 完整回复与图表可从上方入口查看。`:detail.status==="running"?"正在准备共同资料…":"本轮没有生成完整阶段内容。"}</p>}
        </>}
      </section>
    </div>}
  </div>;
}
