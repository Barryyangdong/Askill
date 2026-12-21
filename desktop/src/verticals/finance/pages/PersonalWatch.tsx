import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { INBOX_PATH } from "@/lib/reminders";
import { Plus, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { beijingText } from "../../../core/lib/beijingTime";
import { RuleEditor } from "@/shortline/personal/RuleEditor";
import { Evidence, Rules } from "@/shortline/personal/Evidence";
import { Preview } from "@/shortline/personal/Preview";
import { endpoint, observedPlans, statusText, type Action, type Draft, type Plan, type View } from "@/shortline/personal/model";
import "@/shortline/personal/personal.css";

const base=queryKeys.own.any("personal-watch");
const key=(date:string)=>[...base,date] as const;

/** 专属盯盘：固定一组股票和一个题材，盘中由后台按全市场扫描核对两个条件，记下首次满足、首次失效和收盘读数。 */
export function PersonalWatch() {
  return <div className="pw-shell">
    <PageHeader title="专属盯盘" actionsLabel="盯盘导航" actions={<>
      <Link className="pw-link" to="/observations?tab=mine">提醒条件</Link><Link className="pw-button" to="/watch">盘中看板</Link>
    </>}/>
    <Workspace/>
    <p className="pw-note">交易日按北京时间 09:30–11:30、13:00–15:00 采集。15:01 起核对收盘，缺报会再采集，最迟一轮从 15:08 开始。封板按当时价格达到涨停价统计。只记录已观察到的变化，不构成投资建议。</p>
  </div>;
}

function incoming(state:unknown): Draft|null {
  const data=(state as {watchDraft?:Draft}|null)?.watchDraft;
  if(!data || typeof data.name!=="string" || typeof data.origin!=="string" || !Array.isArray(data.stocks) ||
    !data.stocks.every(s=>s&&typeof s.name==="string"&&/^\d{6}$/.test(s.code)))return null;
  return {name:data.name,stocks:data.stocks,origin:data.origin};
}

function Workspace() {
  const client=useQueryClient();
  const [params,setParams]=useSearchParams();
  const date=params.get("day")??"";
  const selected=params.get("plan");
  const location=useLocation();
  const [draft,edit]=useState<Draft|null>(()=>incoming(location.state));
  const [confirmation,confirmStop]=useState<string|null>(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const anchor=useRef<HTMLDivElement>(null);
  const query=useQuery({
    queryKey:key(date),queryFn:({signal})=>callBackend<View>(endpoint+(date?"?"+new URLSearchParams({date}):""),{signal}),
    staleTime:10_000,retry:false,refetchInterval:q=>busy||draft||(date&&date!==q.state.data?.today)?false:30_000,refetchOnWindowFocus:true,
  });
  const view=query.data;
  const change=(plan:string|null,day=date)=>{
    setError("");confirmStop(null);edit(null);
    setParams({...plan?{plan}:{},...day?{day}:{}},{replace:true,state:null});
  };
  if(!view) return query.isError?<div role="alert" className="pw-warn">{query.error.message}
    <button type="button" className="pw-link" onClick={()=>void query.refetch()}>重新读取</button>
    {date&&<button type="button" className="pw-link" onClick={()=>change(null,"")}>回到今天</button>}</div>:
    <p role="status">正在读取观察计划…</p>;
  const rows=observedPlans(view);
  const active=rows.find(r=>r.plan.id===selected)??rows[0];
  const p=active?.plan;
  const r=active?.record;
  const enabled=p&&view.plans.some(item=>item.id===p.id);
  const full=view.plans.length>=view.max_plans;
  const start=(source?:Plan,replace=false)=>{
    setError("");confirmStop(null);
    edit({from:source,replace,stocks:source?.codes.map(code=>({code,name:r?.latest.stocks.find(s=>s.code===code)?.name??code}))??[]});
    anchor.current?.scrollIntoView({block:"start"});
  };
  async function submit(a:Action) {
    if (busy) return;
    setError("");setBusy(true);
    try {
      const next=await callBackend<View>(endpoint,{method:"POST",body:JSON.stringify(a)});
      await client.cancelQueries({queryKey:base});
      await client.invalidateQueries({queryKey:base,refetchType:"none"});
      client.setQueryData(key(""),next);
      change(next.plans[0]?.id??null,"");
    } catch(e) {
      setError(e instanceof Error?e.message:"保存失败，请稍后重试。");
    } finally { setBusy(false); }
  }
  return <div ref={anchor} className="pw-stack">
    {query.isError&&<div className="pw-warn" role="alert">刷新失败，以下是上次读取的记录。{query.error.message}</div>}
    {view.notice&&<div className="pw-notice" role="status">{view.notice}</div>}
    {draft&&(!full||draft.replace)?<RuleEditor view={view} draft={draft} error={error} busy={busy} submit={a=>void submit(a)}
      cancel={()=>change(selected)}/>:<>
      <div className="pw-line">
        <div className="pw-line">
          <select aria-label="观察日期" value={date} disabled={busy} onChange={e=>change(null,e.target.value)}>
            <option value="">今天 · {view.today}</option>
            {[...new Set([...(date?[date]:[]),...view.dates.filter(d=>d!==view.today)])].map(d=><option key={d} value={d}>{d}</option>)}
          </select>
          <button type="button" className="pw-link" onClick={()=>void query.refetch()} disabled={busy||query.isFetching}><RefreshCw size={14}/>刷新</button>
        </div>
        <div className="pw-line">
          <span>跟踪中 {view.plans.length} / {view.max_plans}</span>
          {!full&&<button type="button" className="pw-button pw-primary" disabled={busy} onClick={()=>start()}><Plus size={15}/>新建计划</button>}
        </div>
      </div>
      {full&&<p className="pw-warn">已达计划上限，请先停止一项再创建。停止后仍能查看已采集的历史。</p>}
      {error&&<p role="alert" className="pw-warn">{error}</p>}
      {selected&&p?.id!==selected&&<p>所选时间没有这份计划的记录。{p?"下面显示其他计划。":""}</p>}
      {p?<div className="pw-layout">
        <div className="pw-rail" role="group" aria-label="观察计划">
          {rows.map(({plan,record})=><button key={plan.id} type="button" disabled={busy} aria-pressed={plan.id===p.id} onClick={()=>change(plan.id)}>
            <div className="pw-line"><strong>{plan.name}</strong><span>v{plan.version}</span></div>
            <div className="pw-line"><span>{plan.theme_name} · {plan.codes.length} 只</span><span>{record?.close?"收盘":""}{statusText(record?.latest)}</span></div>
          </button>)}
        </div>
        <div className="pw-box pw-stack pw-details">
          <div className="pw-line">
            <h2>{p.name} <small>v{p.version}</small></h2>
            <div className="pw-line">
              {!full&&<button className="pw-link" type="button" disabled={busy} onClick={()=>start(p)}>复制计划</button>}
              {enabled&&!date&&<>
                <button className="pw-link" type="button" disabled={busy} onClick={()=>start(p,true)}>调整条件</button>
                <button className="pw-link" type="button" disabled={busy} onClick={()=>confirmStop(p.id)}>停止跟踪</button>
              </>}
            </div>
          </div>
          <p>{beijingText(p.created_at,"datetime-sec")} 保存 · {enabled?"持续跟踪":"已归档"}{p.stopped_at?" · "+beijingText(p.stopped_at,"datetime")+" 停止":""}</p>
          {confirmation===p.id&&<div className="pw-line pw-warn"><strong>停止后不再发提醒，已采集的记录会保留。</strong>
            <div className="pw-line"><button type="button" className="pw-link" disabled={busy} onClick={()=>confirmStop(null)}>取消</button>
              <button type="button" className="pw-button" disabled={busy} onClick={()=>void submit({action:"stop",id:p.id})}>确认停止</button></div></div>}
          <Rules plan={p}/>
          {r?<Evidence key={p.id+r.date+params.get("event")} record={r} event={p.id===selected?params.get("event"):null}/>:<div className="pw-wait"><strong>等待交易时段首轮核对</strong>
            <p>计划已保存，交易时段由后台持续核对。关闭页面后也能在「提醒 · 收到的」查看。</p>
            <details><summary>已固定 {p.codes.length} 只</summary>{p.codes.join("　")}</details></div>}
        </div>
      </div>:date?<button type="button" className="pw-button" onClick={()=>change(null,"")}>返回今天的计划</button>:<Preview create={()=>start()}/>}
      <p className="pw-note">每天首次满足、首次失效、收盘复核各提醒一次，后续变化记在计划中。 <Link className="pw-link" to={INBOX_PATH}>查看收到的提醒</Link></p>
    </>}
  </div>;
}
