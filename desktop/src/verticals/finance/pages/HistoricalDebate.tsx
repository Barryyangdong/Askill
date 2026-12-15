import { useEffect, useState } from 'react';
import { useQuery } from "@tanstack/react-query";
import { ledgerQuery } from "../lib/query/personal";
import { Link } from 'react-router-dom';
import { backend, type BackgroundJob, type DebateState } from '../lib/backend';
import { pollWhileVisible } from '../lib/pollLoop';
import { jobStatusLabel } from '../lib/taskResults';
import { buildDebateView } from '../lib/debateModel';
import { DebateResult } from '../components/debate/DebateResult';
import { DebateLive } from '../components/debate/DebateLive';

export function validateDebateJob(job: BackgroundJob, id: string, symbol: string) {
  if (job.id !== id || !/^debate:\d{6}$/.test(job.key) || (symbol && job.key !== `debate:${symbol}`)) throw Error('任务 ID 或股票不匹配，未打开其他轮次。');
  return job;
}
/** 任务中心打开的那一轮：跑完的用结果页，还在跑的用进行中的样子（不给中止，中止在任务中心） */
export function HistoricalDebateResult({job}: {job: BackgroundJob}) {
  const events = [...(job.events??[])].reverse().map(r=>r.event);
  const found = events.find(e=>e.type==='done'||e.type==='state');
  const state: DebateState | null = found && 'state' in found ? found.state : null;
  // 没写完的那一段用最后一次正文预览补上
  const stages = (state?.stages ?? []).map(s => {
    const preview = events.find(e=>e.type==='preview'&&e.stage===s.id);
    return { ...s, text: s.text || (preview && 'text' in preview ? preview.text : '') };
  });
  const symbol = job.key.replace(/^debate:/, '');
  const ledger=useQuery(ledgerQuery);
  const archived=ledger.data?.records.note?.find(n=>n.category==="debate" && n.title===`多空辩论 · ${symbol}` &&
    (n.workspace_source as {job?:string}|undefined)?.job===job.id && (!state?.id||String(n.body).trimEnd().endsWith(`<!-- run:${state.id} -->`)));
  const running = ['running','cancelling'].includes(job.status);
  const started = stages.map(s => (s.started_at ? Date.parse(s.started_at) : NaN)).filter(Number.isFinite);
  return <section className="space-y-3"><header><h1 className="workspace-title">多空辩论 · 指定任务</h1><p className="mt-1 text-caption text-3">{job.title} · {jobStatusLabel(job)} · 任务 ID <span className="font-mono">{job.id}</span></p></header>
    {job.error&&<p role="alert" className="text-body text-1 err-icon">{job.error}</p>}
    {!state || !stages.length ? <p className="text-body text-3">本轮尚无已保存阶段内容。</p>
      : running ? <><DebateLive symbol={symbol} stages={stages} dossierReady startedAt={started.length ? Math.min(...started) : Date.now()} now={Date.now()} dossier={[]} /><p className="dbt-live-foot">正文还在生成，数字跑完才复核</p></>
      : <DebateResult view={buildDebateView({ ...state, stages })} />}
    {archived?<Link className="text-caption underline" to={`/notes?id=${encodeURIComponent(archived.id)}`}>打开本场原始归档 →</Link>:
    <p className="text-caption text-3">本轮归档尚无法可靠关联；这里仅展示该任务已保存的成果。<Link to="/notes" className="ml-2 text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">浏览全部记录</Link></p>}
  </section>;
}
export function HistoricalDebate({id,symbol}: {id:string;symbol:string}) {
  const [job,setJob]=useState<BackgroundJob|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0);
  useEffect(() => pollWhileVisible(async signal => {
    try {
      const result = validateDebateJob(await backend.backgroundJob(id, 0, signal), id, symbol);
      if (!signal.aborted) { setJob(result); setError(''); }
      return ['running','cancelling'].includes(result.status) ? 3000 : null;
    } catch (e) {
      if (!signal.aborted) setError(e instanceof Error ? e.message : '任务读取失败');
      return 10000;
    }
  }, 10000), [id,symbol,retry]);
  return <div className="space-y-3"><Link to={`/tasks?job=${encodeURIComponent(id)}`} className="text-caption text-2 hover:text-1">← 返回该任务</Link>{error&&<p role="alert" className="text-body text-1 err-icon">{error} · 已有内容可能未更新 <button onClick={()=>setRetry(n=>n+1)} className="ml-1 text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">重试</button></p>}{job && job.id===id && (!symbol||job.key===`debate:${symbol}`)?<HistoricalDebateResult job={job}/>:!error&&<p role="status" className="text-body text-3">正在读取指定任务…</p>}</div>;
}
