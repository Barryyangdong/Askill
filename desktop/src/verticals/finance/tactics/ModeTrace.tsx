import { useEffect, useRef, useState } from "react";
import { fmtMoney, fmtPct, tacticsApi, type ModeReport, type ModeSample, type SamplePage } from "../lib/tactics";
import { ContrastResult, LeaderBadge } from "./ModeContrast";
import "../components/trace.css";

function rankText(r:ModeSample) {
  if (r.rank_value==null) return null;
  const number=r.rank_by==="amount" ? fmtMoney(r.rank_value,2)+" 亿元" :
    r.rank_by==="pct" ? fmtPct(r.rank_value,2,true) : null;
  return [r.rank_tier,number].filter(Boolean).join(" · ");
}

function FillDetail({row}:{row:Pick<ModeSample,"buy_date"|"sell_date"|"amount"|"pnl"|"buy_at"|"sell_at">}) {
  if (!row.buy_date) return null;
  return <div className="mt-1 text-micro text-2">
    <div>买 {row.buy_date} {row.buy_at} · {fmtMoney(row.amount)} 元</div>
    {row.sell_date && <div>卖 {row.sell_date} {row.sell_at} · {fmtMoney(row.pnl,2,true)} 元</div>}
  </div>;
}

export function DecisionRow({r,report}:{r:ModeSample;report:ModeReport}) {
  return <article className="mc-decision">
    <div><b>{r.name} {r.code}</b><small>{r.event_date} · {r.strategy_name}</small>
      <small>第 {r.rank_in_strategy??"—"} 名{rankText(r)?" · "+rankText(r):""}</small>
      <LeaderBadge info={r.leader_history}/></div>
    <div><b><span title={r.status_label}>{r.status_label.split("（")[0]}</span>{r.capacity_limited?" · 已限额":""}</b>
      {r.rank_top!=null && <small>每天只取前 {r.rank_top} 名</small>}
      {r.slots_before!=null && <small>剩余 {r.slots_before} 个名额 · 可用现金 {fmtMoney(r.cash_before)} 元</small>}
      {r.occupied?.map(x=><small key={x.code}>{x.name} · {report.strategies.find(t=>t.index===x.strategy)?.name??"已持仓"}{x.buy_date?" · "+x.buy_date+" 买入":""}</small>)}
      {r.budget!=null && <small>预算 {fmtMoney(r.budget)} 元{r.available_budget!=null && r.available_budget!==r.budget ? " · 限额后 "+fmtMoney(r.available_budget)+" 元":""}</small>}
      {r.minimum_cost!=null && <small>{r.constraint}不足 · 起买需 {fmtMoney(r.minimum_cost,2)} 元{r.reserved_other?" · 已预留 "+fmtMoney(r.reserved_other)+" 元":""}</small>}
      <FillDetail row={r}/>
      {r.holding && <small>持仓浮盈亏 {fmtMoney(r.float_pnl,2,true)} 元</small>}</div>
    {report.contrast && r.status!=="rank_cut" && <div><b>对照 · {r.alternate?.status_label.split("（")[0]??"一致"}</b>
      {r.alternate && <FillDetail row={r.alternate}/>}</div>}
  </article>;
}

export function ModeTrace({report,id,drillTo}:{report:ModeReport;id:string;drillTo?:{status:string;seq:number}}){
 const c=report.contrast, first=c?.first, cuts=report.rank_cut_summary;
 const root=useRef<HTMLElement>(null);
 const [open,setOpen]=useState(false),[filter,setFilter]=useState("all"),[term,setTerm]=useState(""),[start,setStart]=useState(""),[end,setEnd]=useState("");
 const [changes,setChanges]=useState(false),[limited,setLimited]=useState(false),[page,setPage]=useState(1),[retry,setRetry]=useState(0);
 const [data,setData]=useState<SamplePage<ModeSample>|null>(null),[error,setError]=useState("");
 const reset=()=>{setFilter("all");setPage(1);};
 function select(status:string,code="",onlyChanges=false) {
   setTerm(code);setStart("");setEnd("");setChanges(onlyChanges);setLimited(false);setFilter(status);setPage(1);setOpen(true);
 }
 useEffect(()=>{
   if (!drillTo) return;
   select(drillTo.status);
   root.current?.focus({preventScroll:true});
   root.current?.scrollIntoView({block:"start"});
 },[drillTo]);
 useEffect(()=>{
   if(!open)return;
   const ctl=new AbortController();setData(null);setError("");
   const t=setTimeout(()=>{void tacticsApi.modeRunSamples(id,{trace:true,include_cuts:true,filter,term,start,end,changes,limited,page,size:10,sort:{key:"event_date",dir:"asc"}},ctl.signal)
    .then(d=>{if(!ctl.signal.aborted)setData(d);},()=>{if(!ctl.signal.aborted)setError("明细读取失败");});},150);
   return ()=>{clearTimeout(t);ctl.abort();};
 },[id,open,filter,term,start,end,changes,limited,page,retry]);
 return <section ref={root} tabIndex={-1} className="panel dx-trace mc-trace" aria-label="组合路径核对">
   <div className="row-controls"><h3>候选与落选原因</h3>
    {cuts && cuts.shown>0 && <button onClick={()=>select("rank_cut")}>看差一点入选的票</button>}
    <button className="ml-auto" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"收起":"查候选明细"}</button></div>
   {c && <><ContrastResult report={report}/>
     {first?<button onClick={()=>select("all",first.code,true)}>首处分歧 · {first.difference_day} · {first.name} {first.code} ↗</button>:<p>两组候选的成交路径相同。</p>}</>}
   {open&&<>
    <div className="row-controls"><input type="date" aria-label="选股起日" value={start} onChange={e=>{setStart(e.target.value);reset();}}/>至
    <input type="date" aria-label="选股止日" value={end} onChange={e=>{setEnd(e.target.value);reset();}}/>
    <input aria-label="查找候选" placeholder="股票 / 代码 / 战法" value={term} onChange={e=>{setTerm(e.target.value);reset();}}/>
    {c&&<button aria-pressed={changes} onClick={()=>{setChanges(!changes);reset();}}>只看不同</button>}
    <button aria-pressed={limited} onClick={()=>{setLimited(!limited);reset();}}>触及成交额限制</button>
    <button onClick={()=>select("all")}>清空筛选</button></div>
    {start&&end&&start>end?<p>起日不能晚于止日。</p>:error?<button onClick={()=>setRetry(retry+1)}>{error} · 重试</button>:!data?<p>正在读取候选…</p>:<>
    <div className="row-controls"><button aria-pressed={filter==="all"} onClick={reset}>全部 {data.total_all}</button>
     {[...data.counts].sort((a,b)=>b.count-a.count).map(g=><button key={g.key} aria-pressed={filter===g.key} onClick={()=>{setFilter(g.key);setPage(1);}}>{g.label} {g.count}</button>)}</div>
    {cuts && cuts.total>0 && <p className="hint">全期排名落选 {cuts.total} 次。每个选股日每条战法最多展示紧随其后的 3 只，共 {cuts.shown} 次{cuts.shown===cuts.limit?"（已达展示上限）":""}，不计入交易。</p>}
    {!cuts && <p className="hint">旧报告仅保留入围候选。重跑后可查排名落选记录。</p>}
    {data.rows.map((r,i)=><DecisionRow key={i} r={r} report={report}/>)}
    {!data.total?<p className="text-2">没有符合条件的候选。</p>:<div className="row-controls"><small>{data.total} 条 · 第 {data.page} / {data.pages} 页</small><button disabled={data.page<=1} onClick={()=>setPage(page-1)}>上页</button><button disabled={data.page>=data.pages} onClick={()=>setPage(page+1)}>下页</button></div>}
    <p className="hint">按选股日查询。每条最多列出 3 只占位股。未成交不计算假想盈利。</p></>}
   </>}
 </section>;
}
