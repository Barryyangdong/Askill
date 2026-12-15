import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { callBackend } from "@/lib/backend";
import { storageGet, storageSet } from "@/lib/storage";
import { categories, timePos, traceDiff, tradingClock, type Trace } from "./traceDiff";
import { useReplayStore } from "./stores";
import type { WatchData } from "./WatchData";
import "../observation.css";

export function TraceSheet({ trace, focusCodes = [], jump }: { trace: Trace; focusCodes?: string[]; jump: (t:string)=>void }) {
  const [filter,setFilter] = useState(0);
  const [selected,select] = useState("");
  const [end,setEnd] = useState(trace.time);
  const { first,last,frames,times,gaps,byTime,roster } = traceDiff(trace,end);
  const rows = (k:number) => roster.filter(r => k ? r.status === k : r.status !== 4);
  const shortlist = rows(filter).sort((a,b) => Number(focusCodes.includes(b.code))-Number(focusCodes.includes(a.code)));
  const item = shortlist.find(r => r.code===selected) ?? shortlist[0];
  const stride = Math.max(1,Math.ceil(times.length/28));
  const peak = Math.max(1,...frames.map(f=>f.names.size));
  return <section className="observation">
    <div className="ob-line"><strong>天梯名单</strong>
      {first && last && <b className="num">{first.time}　{first.names.size} → {last.time}　{last.names.size} 只</b>}
      <span>{frames.length} 份现场快照</span>
      {trace.delayed && <span>延迟行情</span>}
      {end !== trace.time && <button onClick={()=>setEnd(trace.time)}>恢复至 {trace.time}</button>}
    </div>
    {gaps.length>0 && <p className="text-warn" title={gaps.join("、")}>未留存天梯 {gaps.length} 分钟 · {gaps.slice(0,6).join("、")}{gaps.length>6?"…":""}</p>}
    {frames.length<2 ? <p>至少需要两个时点的现场记录才能比较。收盘后补算的行情不参与比较。</p> : <>
      <div className="ob-bars" aria-label="每分钟天梯只数，点击改变截止时间">
        {times.map((time,i)=>{
          const f=byTime.get(time);
          return <button key={time} disabled={!f} aria-label={time+(f?" 名单 "+f.names.size+" 只":" 缺失")} title={f?f.at+" · "+f.names.size+" 只":time+" 缺失"}
            onClick={()=>setEnd(time)} aria-pressed={time===last?.time}>
            {i%stride===0 && <span>{f?.names.size??"缺"}</span>}
            <i style={{height:f?Math.max(2,34*f.names.size/peak):8}}/>
            {i%stride===0 && <span>{i===0?time:time.slice(3)}</span>}
          </button>;
        })}
      </div>
      <div className="ob-line">{categories.map((t,k)=><button key={t} onClick={()=>setFilter(k)} aria-pressed={filter===k}>{t} {rows(k).length}</button>)}</div>
      <div className="ob-trace">
        <div className="ob-list">{shortlist.map(r=><button key={r.code} aria-pressed={item===r} onClick={()=>select(r.code)}>
          <span>{focusCodes.includes(r.code)?"★ ":""}{r.name}<small>{r.code}</small></span>
          <span className="ob-track">{times.map(t=><i key={t} title={t} data-state={!byTime.has(t)?"gap":byTime.get(t)?.names.has(r.code)?"in":"out"}/>)}</span>
          <span>{categories[r.status]}</span></button>)}
          {!shortlist.length && <p>所选分类没有股票。</p>}</div>
        {item && <div className="ob-detail" aria-live="polite"><b>{item.name} · {item.code}</b>
          <p>绿色在列 · 灰色未在列 · 琥珀色缺失</p>
          {item.steps.map(s=><div className="ob-line" key={s.at}>
            <strong>{s.at}　{s.present?"在列":"未在列"}</strong>
            {s.before && <button onClick={()=>jump(s.before!)}>上一时点 {s.before}</button>}
            <button onClick={()=>jump(s.time)}>定位 {s.time}</button>
          </div>)}
          <p>按采集时刻定位。名单变化也可能源于数据覆盖变化，不能单凭它判定开板或回封。</p>
        </div>}
      </div>
    </>}
  </section>;
}

function TraceDialog({date, time, data, close}:{date:string; time:string; data:WatchData; close:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const dialog=ref.current; dialog?.showModal();return ()=>dialog?.close();},[]);
  const key="watch:last-confirmed";
  const [confirmed,confirm]=useState(()=>storageGet(key)?.split("|"));
  const canCompare=confirmed?.[0]===date && !!confirmed[1] && confirmed[1]<time;
  const [since,setSince]=useState(Boolean(canCompare));
  const from=since && canCompare ? confirmed![1]! : tradingClock(timePos(time)-10);
  const q=useQuery({queryKey:["shortline_watch_trace",date,from,time],retry:false,queryFn:async({signal})=>{
    const read=(a:string,b:string)=>callBackend<Trace>("/view/shortline_watch_trace?"+new URLSearchParams({date,from:a,time:b}),{signal});
    const result=await read(from,time);
    if(!since && result.delayed && result.time<time && result.time>="09:25")
      return read(tradingClock(timePos(result.time)-10),result.time);
    return result;
  }});
  const jump=(t:string)=>{useReplayStore.getState().dispatch({type:"enter",pos:timePos(t)});close();};
  const last=q.data?.rows.at(-1)?.time;
  return <dialog ref={ref} data-overlay-open className="ob-dialog" onCancel={close} aria-label="盯盘变化">
    <div className="ob-line"><b>{date} · {q.data?.from ?? from} — {q.data?.time ?? time}</b>
      <button aria-pressed={!since} onClick={()=>setSince(false)}>近十分钟</button>
      {canCompare && <button aria-pressed={since} onClick={()=>setSince(true)}>自上次确认 {confirmed![1]}</button>}
      {!data.replay && last && <button disabled={confirmed?.join("|")===date+"|"+last} onClick={()=>{storageSet(key,date+"|"+last);confirm([date,last]);setSince(false);}}>已看到 {last}</button>}
      <button className="ml-auto" onClick={close}>关闭</button>
    </div>
    {data.r?.checks.items.length ? <p>昨日条件　{data.r.checks.items.map(x=>x.label+" "+x.direction_label).join("　·　")}</p> : null}
    {q.isPending?<p>读取现场天梯…</p>:q.isError?<p role="alert">名单读取失败 <button onClick={()=>void q.refetch()}>重试</button></p>
      :<TraceSheet key={from} trace={q.data} focusCodes={data.poll.data?.watchlist.map(s=>s.code)} jump={jump}/>}
  </dialog>;
}
export function MarketTrace({data}:{data:WatchData}){
  const [open,setOpen]=useState<{date:string;time:string}|null>(null);
  const poll=data.poll.data;
  const date=data.replay?.date ?? poll?.quote_day ?? data.board.view?.quote_day;
  const time=data.replay?.clock ?? (poll?.date===date && poll?.clock ? tradingClock(timePos(poll.clock)):"15:00");
  return <>
    <button type="button" className="ob-open" disabled={!date} onClick={()=>{if(!date)return; useReplayStore.getState().dispatch({type:"pause"});setOpen({date,time});}}>十分钟变化</button>
    {open && open.date===date && <TraceDialog date={date} time={open.time} data={data} close={()=>setOpen(null)}/>}
  </>;
}
