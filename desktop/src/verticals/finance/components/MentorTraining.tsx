import {beijingText} from "../../../core/lib/beijingTime.ts";
import {useState,useRef,useEffect,type ReactNode} from "react";
import {useQuery,useQueryClient} from "@tanstack/react-query";
import {callBackend} from "../lib/backend";
import {queryKeys} from "../lib/query/keys";
import {hallApi,type LedgerCell,type PersonaMode,type PersonaSources} from "../lib/mentorHall";
import {clearDraft,useDraft} from "../lib/useDraft";
import {shortModeTitle} from "../lib/mentorJournal";
import {Block,Refs,Tag} from "./mentorParts";
import {DataState} from "./ui/DataState";
import {signClass} from "./ui/numFormat";

interface Scene {
  id:string;date:string;title:string;method:string;setup:string;edition:string;readings:LedgerCell[];holdout:boolean;
}
interface Answer extends Scene {
  at:string;expectation:string;reason:string;condition:string;invalid:string;next:string;actual:number;matched:boolean|null;mistake?:string;
}
interface WindowData {scene:Scene|null;available:number;history:Answer[];similar:number;gap:string}
const choices=["正溢价","零溢价","负溢价","证据不足"];
const control="rounded-md border border-line bg-panel px-2.5 py-1.5 text-caption text-2 hover:bg-layer aria-pressed:bg-selected aria-pressed:text-1 aria-pressed:font-semibold";
const input="mt-1 w-full rounded-md border border-line-strong bg-panel p-2 text-body text-1";
function Facts({scene}:{scene:Scene}){
  return <>
    <header className="flex flex-wrap items-center gap-2 text-caption">
      <strong className="num">{scene.date} 收盘</strong>
      <Tag tone="plain">{scene.holdout?"档案留出期":"历史复习"}</Tag>
      <span className="text-3">公开市场 · 当日定稿</span>
    </header>
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md bg-line sm:grid-cols-4">
      {scene.readings.map(c=><div key={c.key} className="bg-layer p-2">
        <dt className="text-caption text-3">{c.label}</dt>
        <dd className="num text-title font-semibold">{c.value==null?"—":c.value+c.unit}</dd>
      </div>)}
    </dl>
    <p className="text-body text-2">{scene.setup}</p>
  </>;
}
export function TrainingQuestion({scene,submit,busy}:{scene:Scene;submit:(input:Record<string,string>)=>void;busy:boolean}){
  const key="mentor-training:"+scene.id;
  const [expectation,pick]=useState("");
  const [reason,setReason]=useDraft(key+":reason"),[condition,setCondition]=useDraft(key+":condition");
  function send(skip:boolean){
    if(!busy)submit({id:scene.id,expectation:skip?"只看对照":expectation,reason:skip?"":reason,condition:skip?"":condition});
  }
  return <section aria-label="打法独立作答" className="space-y-3">
    <Facts scene={scene}/>
    <fieldset className="space-y-1.5">
      <legend className="text-body font-semibold">按这条打法判断，今天的涨停股次日收盘涨幅中位数会落在哪一侧？</legend>
      <div className="flex flex-wrap gap-1.5">{choices.map(x=><button type="button" key={x} className={control} aria-pressed={expectation===x} onClick={()=>pick(x)}>{x}</button>)}</div>
    </fieldset>
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="text-caption text-2">当时依据<textarea className={input} maxLength={300} rows={2} value={reason} onChange={e=>setReason(e.target.value)} placeholder="哪些条件已满足？还缺什么？"/></label>
      <label className="text-caption text-2">失效条件<textarea className={input} maxLength={300} rows={2} value={condition} onChange={e=>setCondition(e.target.value)} placeholder="什么变化会推翻判断？"/></label>
    </div>
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className="mentor-button is-primary" disabled={busy||!expectation||!reason.trim()||!condition.trim()} onClick={()=>send(false)}>锁定初答并揭晓</button>
      <button type="button" className="mh-text-button" disabled={busy} onClick={()=>send(true)}>只看对照 · 放弃独立作答</button>
    </div>
  </section>;
}
export function TrainingReview({answer:a}:{answer:Answer}){
  return <div className="space-y-2 text-body">
    <Facts scene={a}/>
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="rounded-md border border-line p-3"><h4 className="font-semibold">初答 · {a.expectation}</h4>
        {a.reason&&<><p>{a.reason}</p><p className="text-2">失效条件 · {a.condition}</p></>}
      </div>
      <div className="rounded-md bg-layer p-3">
        <h4 className="font-semibold">市场事实 · {a.next} 收盘</h4>
        <p>昨日涨停溢价 <b className={"num "+signClass(a.actual)}>{a.actual}%</b> · {a.matched==null?"不判方向":a.matched?"方向一致":"方向相反"}</p>
        <p className="text-caption text-3">按定稿读数核验，不能据此判断打法盈亏。</p>
      </div>
    </div>
    <p><b>档案中的失效条件</b> · {a.invalid}</p>
    {a.mistake&&<p className="text-2">曾犯的错 · {a.mistake}</p>}
    <small className="num text-3">{a.edition} · 题目 {a.id.slice(0,8)} · 作答 {beijingText(a.at,"datetime")}</small>
  </div>;
}
type Sources=NonNullable<PersonaSources>["links"]|null;
function Evidence({mode,links}:{mode:PersonaMode;links:Sources}){
  const [filter,setFilter]=useState("");
  const examples=mode.cases.filter(c=>!filter||[c.what,c.stock,c.outcome].join(" ").includes(filter));
  return <section className="space-y-2 border-t border-line pt-3">
    <h4 className="text-body font-semibold">同打法档案 · {mode.cases.length} 条</h4>
    <p className="text-caption text-3">这些是事后整理的样本，仅供阅读。可按原文检索失败、不做及资料缺口。</p>
    <div className="flex flex-wrap gap-1">
      <input type="search" className={control} value={filter} onChange={e=>setFilter(e.target.value)} placeholder="股票或结果关键词" aria-label="检索同打法案例"/>
      {["亏","吃面","放弃","未披露"].map(t=><button type="button" key={t} className={control} aria-pressed={t===filter} onClick={()=>setFilter(t===filter?"":t)}>{t}</button>)}
    </div>
    {examples.map((c,i)=><details key={c.date+c.stock+i} className="rounded-md bg-layer p-2 text-body">
      <summary className="cursor-pointer"><span className="num text-caption text-3">{c.date}</span> {c.stock} · {c.outcome}</summary>
      <p className="my-1">{c.what}</p><Refs refs={c.refs} links={links}/>
    </details>)}
    {!examples.length&&<p className="text-caption text-3">档案中未找到匹配原文，不能据此推断没有发生。</p>}
  </section>;
}
function Session({mentorId,mode,links}:{mentorId:string;mode:PersonaMode;links:Sources}){
  const url="/mentors/"+encodeURIComponent(mentorId)+"/training/"+encodeURIComponent(mode.id);
  const client=useQueryClient(),queryKey=queryKeys.own.any("mentor-training",mentorId,mode.id);
  const read=useQuery({queryKey,queryFn:({signal})=>callBackend<WindowData>(url,{signal}),retry:false,staleTime:0,refetchOnWindowFocus:false});
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[selected,setSelected]=useState("");
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function submit(input:Record<string,string>){
    if(busy)return;
    setBusy(true);setError("");
    const request=new AbortController();pending.current=request;
    try{
      const data=await callBackend<WindowData&{answer:Answer}>(url,{method:"POST",signal:request.signal,body:JSON.stringify(input)});
      if(request.signal.aborted)return;
      clearDraft("mentor-training:"+input.id+":reason");clearDraft("mentor-training:"+input.id+":condition");
      client.setQueryData(queryKey,data);setSelected(data.answer.id);
    }catch(e){setError(e instanceof Error?e.message:"未保存，请重试。");}
    finally{setBusy(false);}
  }
  const data=read.data;
  if(!data)return <DataState loading={read.isPending} error={read.error?.message} onRetry={()=>void read.refetch()} skeleton="text"/>;
  const current=data.history.find(a=>a.id===selected),skips=data.history.filter(a=>a.expectation==="只看对照").length;
  return <div className="space-y-3">
    <header className="flex flex-wrap items-center gap-2">
      <h3 className="font-semibold">{mode.title}</h3>
      <p className="num text-caption text-3">独立作答 {data.history.length-skips} · 只看 {skips} · 未见盘面 {data.available}</p>
    </header>
    {current?<><TrainingReview answer={current}/><button type="button" className="mentor-button" onClick={()=>setSelected("")}>继续练习</button></>:data.scene?<>{data.similar>0&&<p className="text-caption text-warn">优先复练 · 同方向溢价环境下曾有 {data.similar} 次判断相反</p>}
      <TrainingQuestion key={data.scene.id} scene={data.scene} busy={busy} submit={input=>void submit(input)}/>
    </>:<p className="text-body text-2">{data.gap||"近 15 个交易日没有未见过的连续定稿样本，可回看初答。"}</p>}
    {error&&<p role="alert" className="text-caption text-error">{error} <button type="button" className="underline" onClick={()=>void read.refetch()}>重新核对</button></p>}
    {!!data.history.length&&<div className="flex flex-wrap gap-1">{data.history.map(a=><button type="button" key={a.id} className={control} onClick={()=>setSelected(a.id)} aria-pressed={a.id===selected}>{a.date} · {a.matched==null?a.expectation:a.matched?"一致":"相反"}</button>)}</div>}
    <Evidence mode={mode} links={links}/>
  </div>;
}
export function MentorTraining({mentorId,initialMode,children,history}:{mentorId:string;initialMode?:string;children:ReactNode;history:ReactNode}){
  const [route,open]=useState("按打法练"),[picked,select]=useState(initialMode);
  const read=useQuery({queryKey:queryKeys.kb.any("mentor-persona",mentorId),queryFn:({signal})=>hallApi.persona(mentorId,signal),retry:false});
  const view=read.data?.available?read.data:null;
  const mode=view?.persona.modes.find(m=>m.id===picked)??view?.persona.modes[0];
  return <>
    <nav aria-label="练习类型" className="flex flex-wrap gap-1.5">{["按打法练","历史原帖与行为","AI 手记对照"].map(x=><button type="button" key={x} className={control} aria-pressed={route===x} onClick={()=>open(x)}>{x}</button>)}</nav>
    {route==="AI 手记对照"?children:route==="历史原帖与行为"?history:<Block title="定稿盘面盲练" label="定稿盘面盲练">
      <div className="mh-pad space-y-3">
        <p className="text-caption text-3">用公开市场练习识别环境。仅核对涨停股次日收盘涨跌幅中位数的方向，不推断人物当时的操作。判断和失效条件不交给 AI。</p>
        {view&&mode?<><div className="flex flex-wrap gap-1">{view.persona.modes.map(m=><button type="button" key={m.id} className={control} aria-pressed={mode.id===m.id} onClick={()=>select(m.id)}>{shortModeTitle(m.title)}</button>)}</div>
          <Session key={mode.id} mentorId={mentorId} mode={mode} links={view.sources?.links??null}/></>:
          <DataState loading={read.isPending} error={read.error?.message} emptyText="暂无已核实的打法档案。" onRetry={()=>void read.refetch()}/>}
      </div>
    </Block>}
  </>;
}
