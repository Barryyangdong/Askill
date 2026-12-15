import {useEffect,useState} from "react";
import {tacticsApi,fmtMoney,fmtPct,type ModeReport,type ModeSample,type SamplePage} from "../lib/tactics";
import "../components/trace.css";
export function ModeTrace({report,id}:{report:ModeReport;id:string}){
 const c=report.contrast,first=c?.first;
 const [open,setOpen]=useState(false),[filter,setFilter]=useState("all"),[term,setTerm]=useState(""),[start,setStart]=useState(""),[end,setEnd]=useState("");
 const [changes,setChanges]=useState(false),[limited,setLimited]=useState(false),[page,setPage]=useState(1),[retry,setRetry]=useState(0);
 const [data,setData]=useState<SamplePage<ModeSample>|null>(null),[error,setError]=useState("");
 useEffect(()=>{
   if(!open)return;
   const ctl=new AbortController();setData(null);setError("");
   const t=setTimeout(()=>{void tacticsApi.modeRunSamples(id,{trace:true,filter,term,start,end,changes,limited,page,size:12,sort:{key:"event_date",dir:"asc"}},ctl.signal)
    .then(d=>{if(!ctl.signal.aborted)setData(d);},()=>{if(!ctl.signal.aborted)setError("明细读取失败");});},150);
   return ()=>{clearTimeout(t);ctl.abort();};
 },[id,open,filter,term,start,end,changes,limited,page,retry]);
 const reset=()=>{setFilter("all");setPage(1);};
 return <section className="panel dx-trace" aria-label="组合路径核对">
   <div className="row-controls"><h3>信号进入组合后</h3><small>入选 → 冲突与名额 → 预算 → 成交 → 退出</small>
    <button className="ml-auto" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"收起":"按时段查约束"}</button></div>
   {c?<><div className="trace-totals">
    <div>原组合<strong>{fmtPct(report.capital.total_return_pct,2,true)}</strong></div><div>只放开{c.label}<strong>{fmtPct(c.total,2,true)}</strong></div>
    <div>总收益差 · 百分点<strong>{(c.total-report.capital.total_return_pct).toFixed(2)}</strong></div><div>路径变化<strong>{c.changed} 条</strong></div></div>
    {first?<button onClick={()=>{setTerm(first.code);setChanges(true);setLimited(false);setOpen(true);setStart("");setEnd("");reset();}}>首处分歧 · {first.difference_day} · {first.name} {first.code}　{first.status_label} {first.shares??"—"} 股 → {first.alternate?.status_label} {first.alternate?.shares??"—"} 股</button>:<p>逐条对照未发现成交路径差异。</p>}
    <p className="hint">同一版规则、行情、本金与计费，截至 {c.through}。逐笔路径含区间后跟踪，资金收益只算区间内。后续仓位会互相影响，不同对照的差额不能相加。</p></>:<p className="hint">本次未记录对照。在回测设置中选择一项约束，新实验会用同一份行情同步计算两套结果。</p>}
   {open&&<>
    <div className="row-controls"><input type="date" aria-label="入选起日" value={start} onChange={e=>{setStart(e.target.value);reset();}}/>至
    <input type="date" aria-label="入选止日" value={end} onChange={e=>{setEnd(e.target.value);reset();}}/>
    <input placeholder="股票 / 代码 / 战法" value={term} onChange={e=>{setTerm(e.target.value);reset();}}/>
    {c&&<button aria-pressed={changes} onClick={()=>{setChanges(!changes);reset();}}>只看不同</button>}
    <button aria-pressed={limited} onClick={()=>{setLimited(!limited);reset();}}>触及成交额限制</button>
    <button onClick={()=>{setStart("");setEnd("");setTerm("");setChanges(false);setLimited(false);reset();}}>清空筛选</button></div>
    {start&&end&&start>end?<p>起日不能晚于止日。</p>:error?<button onClick={()=>setRetry(retry+1)}>{error} · 重试</button>:!data?<p>正在读取原始样本…</p>:<>
    <div className="row-controls"><button aria-pressed={filter==="all"} onClick={reset}>全部 {data.total_all}</button>
     {[...data.counts].sort((a,b)=>b.count-a.count).map(g=><button key={g.key} aria-pressed={filter===g.key} onClick={()=>{setFilter(g.key);setPage(1);}}>{g.label} {g.count}</button>)}</div>
    <div className="scroll-x"><table><thead><tr>{["入选 / 股票","战法 · 名次","原组合去向","剩余名额","可用现金 / 预算","买入 / 金额","退出 / 损益",...(c?["对照去向 / 金额 / 损益"]:[])].map(k=><th key={k}>{k}</th>)}</tr></thead>
    <tbody>{data.rows.map((r,i)=><tr key={i}><td>{r.event_date}　{r.name} {r.code}</td><td>{r.strategy_name} · {r.rank_in_strategy??"—"}</td><td>{r.status_label}{r.capacity_limited?" · 限额":""}</td>
    <td>{r.slots_before??"—"}</td><td>{fmtMoney(r.cash_before)} / {fmtMoney(r.budget)}</td><td>{r.buy_date??"—"} / {fmtMoney(r.amount)}</td><td>{r.sell_date??(r.holding?"持有中":"—")} / {fmtMoney(r.pnl,2,true)}</td>
    {c&&<td>{r.alternate?<>{r.alternate.status_label} / {fmtMoney(r.alternate.amount)} / {fmtMoney(r.alternate.pnl,2,true)}</>:"一致"}</td>}</tr>)}</tbody></table></div>
    <div className="row-controls"><small>{data.total} 条 · 第 {data.page} / {data.pages} 页</small><button disabled={data.page<=1} onClick={()=>setPage(data.page-1)}>上页</button><button disabled={data.page>=data.pages} onClick={()=>setPage(data.page+1)}>下页</button></div>
    <p className="hint">按入选日归组。只列战法排序后进入组合的候选，未进入撮合或旧报告未记录的值用横线表示。未成交不计算假想盈利。</p></>}
   </>}
 </section>;
}
