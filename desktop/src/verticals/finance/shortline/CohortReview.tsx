import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { callBackend } from "@/lib/backend";
import { useDraft } from "@/lib/useDraft";
import { beijingText } from "../../../core/lib/beijingTime";
import "./observation.css";

interface Stock {code:string; name:string; boards:number}
interface Group {id:string; name:string; members:Stock[]; definition?:string[]}
const criteria={original:"原名单续板",leader:"最高板晋级",expansion:"题材新增"};
type Criterion=keyof typeof criteria;
interface Frozen extends Group {criterion:Criterion; written:string; reason:string}
interface Outcome {
  date:string;late:boolean|null;times:(string|null)[];
  rows:(Stock & {high:boolean;phases:(number|null)[];next:number|null;outcome:string;ret:number|null})[];
  more:Stock[]|null;
}
interface Cohorts {date:string;groups:Group[];items:Frozen[];previous:string|null;prior:{id:string;name:string}[];available:boolean;result?:Outcome|null}
const pct=(n:number|null)=>n==null?"—":(n>0?"+":"")+n.toFixed(2)+"%";
const style=(n:number|null)=>n==null||n===0?"":n>0?"text-up":"text-down";

export function CohortResult({result:r,criterion}:{result:Outcome;criterion:Criterion}){
  const promoted=r.rows.filter(x=>x.next!==null).length;
  const missing=r.rows.filter(x=>x.outcome==="待核").length;
  const high=r.rows.filter(x=>x.high);
  return <section className="ob-result">
    <div className="ob-line"><b>{r.date} 收盘核对</b>
      <span>{r.late===null?"历史对照 · 未保存判断":r.late?"事后补记 · 不计入事前判断":"事前记录 · 已锁定"}</span>
    </div>
    <div className="ob-counts">
      <span data-hit={criterion==="original"}>原名单续板<b>{promoted} / {r.rows.length}</b></span>
      <span data-hit={criterion==="leader"}>高标晋级<b>{high.filter(x=>x.next!=null).length} / {high.length}</b></span>
      <span>未续板<b>{r.rows.length-promoted-missing}</b></span>
      <span>待核<b>{missing}</b></span>
      <span data-hit={criterion==="expansion"}>另增<b>{r.more?.length??"—"}</b></span>
    </div>
    <div className="ob-result-table"><table>
      <thead><tr><th>原名单</th><th>当日</th>{["竞价","早盘","尾盘"].map((t,i)=><th key={t}>{t}<small>{r.times[i]??"未留存"}</small></th>)}<th>收盘核对</th></tr></thead>
      <tbody>{r.rows.map(s=><tr key={s.code}><td><b>{s.name}</b><small>{s.code}</small></td><td>{s.boards} 板</td>
        {s.phases.map((n,i)=><td className={style(n)} key={i}>{pct(n)}</td>)}
        <td>{s.next!=null?<b className="text-up">续至 {s.next} 板</b>:<>{s.outcome} <span className={style(s.ret)}>{pct(s.ret)}</span></>}</td></tr>)}</tbody>
    </table></div>
    {r.more && r.more.length>0 && <p>新增（不进入原分母）　{r.more.map(x=>x.name+" "+x.code).join("、")}</p>}
    <p className="text-3">按股票代码核对。盘中取昨日梯队留存报价，收盘取定稿天梯。— 表示缺读数或不适用。涨跌幅不代表可成交收益。</p>
  </section>;
}

const endpoint="/view/shortline_cohorts";
function Freeze({day,g}:{day:string;g:Group}){
  const client=useQueryClient();
  const [criterion,choose]=useState<Criterion>("original");
  const [reason,write]=useDraft("cohort:"+day+":"+g.id);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const freeze=async()=>{
    if(!reason.trim()||busy)return;
    setBusy(true);setError("");
    try{
      await callBackend(endpoint,{method:"POST",body:JSON.stringify({action:"freeze",date:day,id:g.id,name:g.name,codes:g.definition,criterion,reason})});
      write("");
      await client.invalidateQueries({queryKey:["shortline_cohorts"]});
    } catch(e){setError(e instanceof Error?e.message:"保存失败，请重试");}
    finally{setBusy(false);}
  };
  return <>
    <div className="ob-line">{(Object.keys(criteria) as Criterion[]).filter(k=>k!=="expansion"||!g.id.startsWith("level:")).map(k=>
      <button key={k} aria-pressed={criterion===k} onClick={()=>choose(k)}>{criteria[k]}</button>)}</div>
    <textarea rows={2} maxLength={400} value={reason} aria-label="原始理由" placeholder="预计会发生什么？写下核对理由…" onChange={e=>write(e.target.value)}/>
    <div className="ob-line"><button disabled={busy||!reason.trim()} onClick={()=>void freeze()}>{busy?"正在固定…":"固定名单与理由"}</button>
      <span>保存后锁定 · 次日 09:15 起写入只作事后记录</span></div>
    {error && <p role="alert" className="text-warn">{error}</p>}
  </>;
}
function ReviewGroups({day,initial,custom,back,prior}:{day:string;initial?:string;custom?:Group;back?:()=>void;prior:(d:string,id:string)=>void}){
  const [id,choose]=useState(initial??"");
  const [reveal,show]=useState(Boolean(back));
  const url=(key:string)=>endpoint+"?"+new URLSearchParams({date:day,...(key?{id:key}:{})});
  const q=useQuery({queryKey:["shortline_cohorts",day],queryFn:({signal})=>callBackend<Cohorts>(url(""),{signal}),retry:false});
  const data=q.data;
  const all=new Map<string,Group>();
  if(custom)all.set(custom.id,custom);
  for(const group of [...(data?.items??[]),...(data?.groups??[])])if(!all.has(group.id))all.set(group.id,group);
  const items=data?.items??[];
  const selected=items.find(x=>x.id===id)??all.get(id)??(id?undefined:all.values().next().value);
  const frozen=items.find(x=>x.id===selected?.id);
  const g=frozen??selected;
  const result=useQuery({queryKey:["shortline_cohorts",day,g?.id],enabled:!!g&&reveal,queryFn:({signal})=>callBackend<Cohorts>(url(g!.id),{signal}),retry:false});
  return <div className="observation">
    {back && <button className="ob-open" onClick={back}>返回原复盘日</button>}
    {q.isPending?<p>读取定稿名单…</p>:q.isError?<p role="alert">{q.error.message} <button onClick={()=>void q.refetch()}>重试</button></p>:<>
      {!back && data?.previous && data.prior.length>0 && <div className="ob-line"><strong>核对 {data.previous} 的观察</strong>{data.prior.map(p=><button key={p.id} onClick={()=>prior(data.previous!,p.id)}>{p.name} →</button>)}</div>}
      {g ? <>
        <div className="ob-line"><b>{day}</b>
          <select value={g.id} aria-label="观察题材或梯队" onChange={e=>{choose(e.target.value);show(false);}}>
            {[...all.values()].map(x=><option value={x.id} key={x.id}>{items.some(t=>t.id===x.id)?"已存 · ":""}{items.find(t=>t.id===x.id)?.name??x.name}　{x.members.length} 只</option>)}
          </select>
          <strong>原名单 {g.members.length} 只</strong>
        </div>
        <div className="ob-roster">{g.members.map(s=><span key={s.code}>{s.name} <small>{s.code}　{s.boards} 板</small></span>)}</div>
        {frozen?<div className="ob-detail"><b>{criteria[frozen.criterion]} · {beijingText(frozen.written)} 记录</b><p>{frozen.reason}</p></div>
          :g.members.length>0 && data?.available?<Freeze key={g.id} day={day} g={g}/>:<p>没有可固定的已定稿涨停股。</p>}
        {(!g.definition || frozen) && <div className="ob-line"><button aria-pressed={reveal} onClick={()=>show(!reveal)}>{reveal?"收起次日结果":"揭晓次日结果 →"}</button></div>}
        {reveal && (result.isPending?<p>核对次日归档…</p>:result.isError?<p role="alert">{result.error.message} <button onClick={()=>void result.refetch()}>重试</button></p>:
          result.data.result?<CohortResult result={result.data.result} criterion={frozen?.criterion??"original"}/>:<p>暂无能确认相邻交易日的定稿天梯，尚不能判定。</p>)}
      </>:<p>该组还没有定稿的涨停名单，无法进行原名单验证。</p>}
    </>}
  </div>;
}

interface Props { day:string; initial?:string; custom?:Group }
function ObservationDialog({day,initial,custom,close}:Props&{close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const dialog=ref.current;dialog?.showModal();return ()=>dialog?.close();},[]);
  const [older,set]=useState<{day:string;id:string}|null>(null);
  return <dialog ref={ref} className="ob-dialog" data-overlay-open onCancel={close} aria-label="原名单验证">
    <div className="ob-line"><strong className="text-sm">原名单验证</strong><span>题材 · 连板梯队</span><button className="ml-auto" onClick={close}>关闭</button></div>
    <ReviewGroups key={older?.day??day} day={older?.day??day} initial={older?.id??initial} custom={older?undefined:custom} prior={(day,id)=>set({day,id})} back={older?()=>set(null):undefined}/>
  </dialog>;
}
export function CohortButton(props:Props){
  const [open,set]=useState(false);
  return <><button type="button" className="ob-open" onClick={() => set(true)}>原名单验证</button>
    {open&&<ObservationDialog key={props.day} {...props} close={()=>set(false)}/>}</>;
}
