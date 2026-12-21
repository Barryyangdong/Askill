import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { DeskItem, FlashVersion } from "../../../../../orchestrator/src/finance/contract/news";
import { api } from "../lib/api";
import { backend } from "../lib/backend";
import { queryKeys } from "../lib/query/keys";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { ObservationDraftButton } from "../components/ui/ObservationDraftButton";
import { beijingText } from "../../../core/lib/beijingTime";
import "../components/trace.css";

const ext=(url?:string)=>url&&/^https?:\/\//i.test(url)?<a className="link" target="_blank" rel="noreferrer" href={url}>原文 ↗</a>:null;
function Version({v,label}:{v:FlashVersion;label:string}){
 return <div className="rounded border border-line p-2">
  <small>{label} · {v.source} · {v.time}　{ext(v.url)}</small>
  <p className="font-medium">{v.title}</p>{v.title!==v.content&&<p className="break-words">{v.content}</p>}
 </div>;
}
function Checks({code,day}:{code:string;day:string}){
 const checks=useQuery({queryKey:queryKeys.own.any("evidence-observations"),queryFn:()=>backend.publicObservations(),retry:false});
 const filings=useQuery({queryKey:queryKeys.own.any("evidence-filings",code),queryFn:()=>api.announcements(code,false),retry:false,staleTime:60_000});
 const announcements=(filings.data??[]).filter(a=>/^\d{4}-\d{2}-\d{2}/.test(a.date)&&a.date.slice(0,10)<=day);
 const items=(checks.data?.thesis??[]).filter(r=>String(r.symbol??"").replace(/\D/g,"")===code);
 return <div className="trace-split my-2">
  <div><h3>公司公告 · 截至 {day}</h3>{filings.isError?<p>公告暂未取到</p>:!filings.data?<p>正在核对…</p>:announcements.length?announcements.slice(0,4).map(a=><p className="py-1" key={a.date+a.title}><small>{a.date}</small> {a.title} {ext(a.url)}</p>):<p>返回范围内未见公告</p>}
   <Link className="link" to={`/intel/filings?symbol=${code}`}>查更多公告与更正</Link></div>
  <div><h3>当前观察记录 · 复核日</h3>{checks.isError?<p>观察记录读取失败</p>:!checks.data?<p>正在核对…</p>:!items.length?<p>此代码尚无关联观察。</p>:items.map(r=><details key={r.id}><summary>{String(r.title)} · {String(r.review_by||"未设日期")}</summary>
   <p className="break-words">{String(r.statement??"")}</p>
   <Link className="link mr-3" to={`/research?symbol=${code}#observation-${encodeURIComponent(r.id)}`}>原记录</Link>
   {!!r.review_by&&<Link className="link" to={`/observations?${new URLSearchParams({ tab: "mine", kind: "thesis", object: r.id, due: String(r.review_by) })}`}>定位复核日</Link>}</details>)}
   <p className="hint">按股票代码匹配，是否影响原判断由你核对。</p></div></div>;
}
export function EvidenceTimeline({item:f,items}:{item:DeskItem;items:DeskItem[]}){
 const [chosen,select]=useState("");
 const stock=f.stocks.find(s=>s.code===chosen)??f.stocks[0];
 const {on:hide}=usePrivacyMode();
 const related=items.filter(x=>x.id!==f.id&&(stock?x.stocks.some(s=>s.code===stock.code):x.themes.some(t=>f.themes.some(n=>n.name===t.name)))).sort((a,b)=>a.time.localeCompare(b.time));
 const original=f.original_time??f.time;
 const after=f.time.slice(11,16)>="15:00";
 const rumor=/传闻|网传|据悉|消息人士|未经证实/.test(f.title+f.content);
 return <section className="dx-trace panel mt-2" aria-label="事件依据时间线">
   <div className="row-controls"><h3>{rumor?"待核实报道":"来源快讯"}</h3><span>最早收录的发布时间 {original}</span>
    <small>首次采集 {f.captured_at?beijingText(f.captured_at):"旧档未记录"} {f.revised_at&&` · 发现修订 ${beijingText(f.revised_at)}`}</small></div>
   {f.original&&<details><summary>查看最早版本和来源</summary><Version label="首次" v={f.original}/></details>}
   {f.previous&&<div className="trace-split"><Version label="上一版" v={f.previous}/><Version label="当前版" v={f}/></div>}
   {f.related?.map(x=><p key={x.id}>{x.time} · {x.source} · 合并报道 {ext(x.url)}</p>)}
   <div className="row-controls">{f.stocks.map(s=><button key={s.code} aria-pressed={stock?.code===s.code} onClick={()=>select(s.code)}>{s.name} {s.code}</button>)}</div>
   <p>{after?"盘后发布 · 当日盘中走势早于这条消息":stock?.seal_after_min!=null?`同日首封 ${stock.first_seal} · 晚于消息 ${stock.seal_after_min} 分钟`:"没有可核对的消息后首封时刻"}。先后顺序不能确定因果。</p>
   {related.length>0&&<details><summary>同日相关报道 · {related.length} 条</summary><div style={{maxHeight:220,overflowY:"auto"}}>{related.map(i=><p className="py-1" key={i.id}><small>{i.time.slice(11)} {i.source}</small>　{i.title} {ext(i.url)}</p>)}</div></details>}
   {!hide&&stock&&<Checks code={stock.code} day={f.time.slice(0,10)}/>}
   {!hide&&<ObservationDraftButton key={f.id+stock?.code+f.revision_count} question={f.title} reply={f.content||f.title} initialSymbol={stock?.code??""} initialNote={`来源快讯 · ${f.source} · ${f.time} ${f.url} · 请核对原文与生效日期`}/>}
   <p className="hint">公开快讯、公告和复核日分别按来源展示。未确认的生效日不自动填写。</p>
 </section>;
}
