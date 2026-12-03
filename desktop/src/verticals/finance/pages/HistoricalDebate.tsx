import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { backend, type BackgroundJob } from '../lib/backend';
import { DebateReport } from '../components/DebateReport';
import { pollWhileVisible } from '../lib/pollLoop';
import { jobStatusLabel } from '../lib/taskResults';
import { AuditBar } from '../components/StockDebate';

const STAGE_STATUS: Record<string,string> = {done:'已完成',failed:'未完成',cancelled:'已中止',running:'未确认完成',pending:'未运行'};

export function validateDebateJob(job: BackgroundJob, id: string, symbol: string) {
  if (job.id !== id || !/^debate:\d{6}$/.test(job.key) || (symbol && job.key !== `debate:${symbol}`)) throw Error('任务 ID 或股票不匹配，未打开其他轮次。');
  return job;
}
export function HistoricalDebateResult({job}: {job: BackgroundJob}) {
  const state = [...(job.events??[])].reverse().map(r=>r.event).find(e=>e.type==='done'||e.type==='state');
  return <section className="space-y-3"><header><h1 className="workspace-title">多空辩论 · 指定任务</h1><p className="mt-1 text-caption text-3">{job.title} · {jobStatusLabel(job)} · 任务 ID <span className="font-mono">{job.id}</span></p></header>
    {job.error&&<p role="alert" className="text-body text-1 err-icon">{job.error}</p>}
    {state && 'state' in state ? state.state.stages.map(s=>{
      const preview=[...(job.events??[])].reverse().map(r=>r.event).find(e=>e.type==='preview'&&e.stage===s.id);
      const text=s.text||(preview&&'text'in preview?preview.text:'');
      return <section key={s.id} className="panel p-3"><h2 className="mb-2 text-body font-semibold text-1">{s.label} <span className="font-normal text-3">· {STAGE_STATUS[s.status]??s.status}</span></h2>
        {s.error&&s.status!=='done'&&<p role="alert" className="mb-2 text-caption text-1 err-icon">没完成的原因：{s.error}</p>}
        {text?<DebateReport content={text}/>:<p className="text-body text-3">这个环节没有保存正文。</p>}
        {s.audit&&<AuditBar a={s.audit}/>}</section>;
    }):<p className="text-body text-3">本轮尚无已保存阶段内容。</p>}
    <p className="text-caption text-3">本轮归档尚无法可靠关联；这里仅展示该任务已保存的成果。<Link to="/notes" className="ml-2 text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">浏览全部记录</Link></p>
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
  return <div className="space-y-3"><Link to={`/tasks?job=${encodeURIComponent(id)}`} className="text-caption text-2 hover:text-1">← 返回该任务</Link>{error&&<p role="alert" className="text-body text-1 err-icon">{error} · 已有内容可能未更新 <button onClick={()=>setRetry(n=>n+1)} className="ml-1 text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">重试</button></p>}{job?<HistoricalDebateResult job={job}/>:!error&&<p role="status" className="text-body text-3">正在读取指定任务…</p>}</div>;
}
