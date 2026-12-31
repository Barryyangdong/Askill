import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, type LedgerRecord } from "@/lib/backend";
import { ledgerQuery } from "@/lib/query/personal";
import { useDraft } from "@/lib/useDraft";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { beijingDay } from "@/lib/homeTasks";
import { debateRule, ruleText, OBS_MODES, type ObsMode } from "@/lib/observationForm";
import { observationDueDay } from "@/lib/observationCalendar";
import { marketOfSymbol } from "@/lib/marketSymbol";
import { verdictLabel } from "@/lib/verdicts";
import type { VerdictWatch } from "@/lib/debateModel";
import { fieldClass } from "../ui/Field";
import { Button } from "../ui/Button";

type Source = VerdictWatch & {session:string;point:number;previous_id?:string};
export function linkedConditions(records:LedgerRecord[],symbol:string,session:string,point:number) {
  return records.filter(r=>{
    const source=r.debate_source as Source|undefined;
    return r.symbol===symbol && source?.session===session && source.point===point;
  }).sort((a,b)=>b.created_at.localeCompare(a.created_at));
}
export const favorLabel=(side:unknown)=>side==="pro"?"支持多方":side==="con"?"支持空方":"方向待确认";

export function DebateObservation({symbol,session,point,watch,open,initial}:{symbol:string;session:string;point:number;watch:VerdictWatch;open:boolean;initial:string}) {
  const {on:hide}=usePrivacyMode();
  const client=useQueryClient();
  const ledger=useQuery(ledgerQuery);
  const source=ledger.data?.records.note?.find(n=>n.category==="debate" && n.title===`多空辩论 · ${symbol}` && String(n.body).trimEnd().endsWith(`<!-- run:${session} -->`));
  const linked=linkedConditions(ledger.data?.records.criterion??[],symbol,session,point);
  const prior=linked[0];
  const [saved,setSaved]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const writing=useRef(false);
  const [statement,setStatement]=useDraft(`debate-observation:${symbol}:${session}:${point}`,initial);
  const [due,setDue]=useState(()=>observationDueDay(beijingDay(),marketOfSymbol(symbol),1)??"");
  const [metric,setMetric]=useState(watch.metric);
  const [threshold,setThreshold]=useState(watch.threshold);
  const [side,setSide]=useState(watch.favors);
  const [mode,setMode]=useState<ObsMode|"text">("text");
  const rule=debateRule(metric,threshold);
  const control=fieldClass("md",{className:"min-w-0 w-full"});
  if(hide)return open?<p className="text-caption text-3">退出隐私模式后可建立观察条件。</p>:null;
  const automatic=mode!=="text" && rule;
  return <div className="text-caption text-2">
    {linked.length>0 && <div className="flex flex-wrap gap-3 py-1">{linked.map((r,i)=><Link className="underline underline-offset-2" key={r.id} to={`/observations?id=${encodeURIComponent(r.id)}`}>
      {linked.length>1?`第 ${linked.length-i} 版 · `:"已加进观察条件 · "}{r.status==="pending"&&r.first_hit?"已触达待复核":verdictLabel(r.type,r.status)} · {String(r.judged_at||r.due||"未设日期")}
    </Link>)}</div>}
    {open && (saved ? <Link to={`/observations?id=${encodeURIComponent(saved)}`} className="underline">已加进观察条件，去看看</Link> :
      <form className="mt-2 grid gap-2 rounded-lg bg-layer p-3 sm:grid-cols-2" onSubmit={async event=>{
        event.preventDefault();
        if(writing.current||!statement.trim()||!due||!source||ledger.isError||ledger.data?.issues?.criterion?.length)return;
        setBusy(true);writing.current=true;setError("");
        try{
          const row=await backend.ledgerSave("criterion",{symbol,status:"pending",type:"decision_point",statement:statement.trim(),due,
            debate_source:{session,point,what:watch.what,metric:metric.trim(),threshold:threshold.trim(),favors:side,ev:watch.ev,...(prior?{previous_id:prior.id}:{})},
            workspace_source:{page:"/notes",id:source.id,symbol},...(automatic?{rule:{...automatic,mode}}:{})});
          setSaved(row.id);setStatement("");
          void client.invalidateQueries({queryKey:ledgerQuery.queryKey});
        }catch(e){setError(e instanceof Error?e.message:"保存失败，请重试");}
        finally{writing.current=false;setBusy(false);}
      }}>
        <p className="sm:col-span-2">这一条是辩论写的，保存前可以改成自己的话 · {symbol}</p>
        <textarea aria-label="观察点" required maxLength={1000} className={`${control} sm:col-span-2`} value={statement} onChange={e=>setStatement(e.target.value)}/>
        <label>指标<input maxLength={80} value={metric} className={control} onChange={e=>setMetric(e.target.value)}/></label>
        <label>判定标准<input maxLength={120} value={threshold} className={control} onChange={e=>setThreshold(e.target.value)}/></label>
        <label>条件满足时<select className={control} value={side} onChange={e=>setSide(e.target.value as VerdictWatch["favors"])}>
          {["neutral","pro","con"].map(s=><option key={s} value={s}>{favorLabel(s)}</option>)}
        </select></label>
        <label>复核日 · 默认下一个交易日<input required type="date" min={beijingDay()} value={due} className={control} onChange={e=>setDue(e.target.value)}/></label>
        {rule?<label>盘中帮你盯 · {ruleText(rule)}<select className={control} value={mode} onChange={e=>setMode(e.target.value as ObsMode|"text")}>
          <option value="text">不用，只记下来</option>{Object.entries(OBS_MODES).map(([v,l])=><option key={v} value={v}>{l}</option>)}
        </select></label>:<p>这一条盘中没法自动盯，先记下来，到日子自己回来看。</p>}
        <Button type="submit" size="sm" variant="primary" disabled={busy||!statement.trim()||!source||ledger.isError||!!ledger.data?.issues?.criterion?.length}>{busy?"保存中…":prior?"保存新版本，保留旧条件":"确认建立观察条件"}</Button>
        {(!source||ledger.isError||!!ledger.data?.issues?.criterion?.length)&&<p role="status" className="sm:col-span-2">还没读到这一场的记录，暂时存不了。<button type="button" className="underline" onClick={()=>void ledger.refetch()}>再读一次</button></p>}
        {error&&<p className="sm:col-span-2 text-warn" role="alert">{error}</p>}
      </form>)}
  </div>;
}
