import { useEffect, useState } from 'react';
import { useQuery } from "@tanstack/react-query";
import { ledgerQuery } from "../lib/query/personal";
import { Link } from 'react-router-dom';
import { backend, type BackgroundJob, type DebateState } from '../lib/backend';
import { pollWhileVisible } from '../lib/pollLoop';
import { jobStatusLabel, jobTitle } from '../lib/taskResults';
import { useStockNames } from '../lib/useStockNames';
import { currentCode } from '../lib/marketSymbol';
import { buildDebateView } from '../lib/debateModel';
import { DebateResult } from '../components/debate/DebateResult';
import { DebateLive } from '../components/debate/DebateLive';

/** 任务编号里带着发起时的代码，北交所换过代码的和页面上一样给现在的 */
const debateCode = (job: BackgroundJob) => currentCode(job.key.replace(/^debate:/, ''));
export function validateDebateJob(job: BackgroundJob, id: string, symbol: string) {
  if (job.id !== id || !/^debate:\d{6}$/.test(job.key) || (symbol && debateCode(job) !== symbol)) throw Error('这个链接和股票对不上，没有打开别的场次。');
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
  const symbol = debateCode(job);
  const nameOf = useStockNames([symbol]);
  const reason = job.error?.trim();
  const ledger=useQuery(ledgerQuery);
  const archived=ledger.data?.records.note?.find(n=>n.category==="debate" && n.title===`多空辩论 · ${symbol}` &&
    (n.workspace_source as {job?:string}|undefined)?.job===job.id && (!state?.id||String(n.body).trimEnd().endsWith(`<!-- run:${state.id} -->`)));
  const running = ['running','cancelling'].includes(job.status);
  const started = stages.map(s => (s.started_at ? Date.parse(s.started_at) : NaN)).filter(Number.isFinite);
  return <section className="space-y-3"><header><h1 className="workspace-title">{jobTitle({ key: job.key, title: symbol }, nameOf)}</h1><p className="mt-1 text-caption text-3"><span className="num">{symbol}</span> · {jobStatusLabel(job)}</p></header>
    {reason&&<p role="alert" className="text-body text-1 err-icon">{reason}</p>}
    {!state || !stages.length ? <p className="text-body text-3">这一场还没有写出内容。</p>
      : running ? <><DebateLive symbol={symbol} stages={stages} dossierReady startedAt={started.length ? Math.min(...started) : Date.now()} now={Date.now()} dossier={[]} /><p className="dbt-live-foot">正文还在生成，数字跑完才复核</p></>
      : <DebateResult view={buildDebateView({ ...state, stages })} />}
    {archived?<Link className="text-caption underline" to={`/notes?id=${encodeURIComponent(archived.id)}`}>在研究记录中打开这一场</Link>:
    <p className="text-caption text-3">{running?"跑完会自动存进辩论记录。":"研究记录里没找到这一场，下面是后台跑出来的内容。"}<Link to="/notes" className="ml-2 text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">看全部记录</Link></p>}
  </section>;
}
export function HistoricalDebate({id,symbol}: {id:string;symbol:string}) {
  const [job,setJob]=useState<BackgroundJob|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0);
  useEffect(() => pollWhileVisible(async signal => {
    const result = validateDebateJob(await backend.backgroundJob(id, 0, signal), id, symbol);
    if (!signal.aborted) { setJob(result); setError(''); }
    return ['running','cancelling'].includes(result.status) ? 3000 : null;
  }, 3000, { onFail: e => setError(e instanceof Error ? e.message : '任务读取失败') }), [id,symbol,retry]);
  return <div className="space-y-3"><Link to={`/tasks?job=${encodeURIComponent(id)}`} className="text-caption text-2 hover:text-1">← 回任务中心</Link>{error&&<p role="alert" className="text-body text-1 err-icon">{error} · 已有内容可能未更新 <button onClick={()=>setRetry(n=>n+1)} className="ml-1 text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">重试</button></p>}{job && job.id===id && (!symbol||debateCode(job)===symbol)?<HistoricalDebateResult job={job}/>:!error&&<p role="status" className="text-body text-3">正在读取这一场…</p>}</div>;
}
