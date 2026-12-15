import { useEffect, useState } from "react";
import { backend } from "../lib/backend";
import type { BacktestView } from "../lib/backtestView";
import "./trace.css";

const sections = { fills:"模拟成交", closed:"平仓配对", positions:"期末未平仓" };
const actions:Record<string,string> = {open:"开仓",increase:"加仓",reduce:"减仓",partial_reduction:"部分平仓",close:"平仓",sell:"空头",buy:"多头",signal:"策略信号",end_of_backtest:"期末结算"};
type Group=keyof typeof sections;
type Page=Awaited<ReturnType<typeof backend.guidedRecords>>;
const fmt=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)?n.toLocaleString("zh-CN",{maximumFractionDigits:6}):"—";
const date=(d:unknown)=>String(d??"—").replace("T"," ").replace(/ 00:00:00$/,"");
export function TraceTable({group,rows}:{group:Group;rows:Page["rows"]}){
  const head=group==="fills"?["时间","动作","成交价","数量 ±","成交额","费用"]:group==="closed"?["开仓 → 平仓","方向","开 → 平","数量","双边费用","净损益"]:["期末日期","期末权重"];
  return <div className="scroll-x"><table><thead><tr>{["序号 / 代码",...head,"原因"].map(h=><th key={h}>{h}</th>)}</tr></thead>
  <tbody>{rows.map(r=><tr key={String(r.seq)}><td><small>#{String(r.seq)}</small>　{String(r.code)}</td>
  {group==="positions"?<><td>{date(r.date)}</td><td>{typeof r.weight==="number"?fmt(r.weight*100)+"%":"—"}</td></>:<>
  <td>{group==="closed"&&date(r.start)+" → "}{date(r.date)}</td><td>{actions[String(r.action)]??String(r.action)}</td>
  <td>{group==="closed"&&fmt(r.entry)+" → "}{fmt(r.price)}</td><td>{fmt(r.qty)}</td>
  {group==="fills"&&<td>{fmt(r.notional)}</td>}<td>{fmt(r.fee)}</td>
  {group==="closed"&&<td>{typeof r.gross==="number"&&typeof r.fee==="number"?fmt(r.gross-r.fee):"—"}</td>}</>}
  <td>{actions[String(r.reason)]??String(r.reason??"—")}</td></tr>)}</tbody></table></div>;
}
export function SimulationTrace({job,hide,result,view}:{job:string;hide:boolean;result:unknown;view:BacktestView|null}){
  const r=(result as {result?:{strategy?:string;plan?:{engine:string;currency:string};ui_only?:{record_counts?:Record<Group,number>;records_error?:string}}}|null)?.result;
  const counts=r?.ui_only?.record_counts;
  const [group,setGroup]=useState<Group>("fills"),[code,setCode]=useState(""),[page,setPage]=useState(1),[dd,setDd]=useState(-1);
  const [data,setData]=useState<Page|null>(null),[error,setError]=useState(false),[retry,setRetry]=useState(0);
  const range=group==="positions"?null:view?.drawdowns[dd];
  const params=new URLSearchParams({group,code:code.trim(),page:String(page),start:range?.start??"",end:range?.trough??""}).toString();
  const ready=!!counts&&!hide;
  useEffect(()=>{
    setData(null);setError(false);
    if(!ready)return;
    let done=false;
    const t=setTimeout(()=>{void backend.guidedRecords(job,new URLSearchParams(params)).then(v=>{if(!done)setData(v);},()=>{if(!done)setError(true);});},140);
    return ()=>{done=true;clearTimeout(t);};
  },[job,params,ready,retry]);
  if(!r)return null;
  if(!counts||hide)return <p className="text-caption text-3 py-2">{hide?"隐私模式已隐藏模拟成交与金额。":r.ui_only?.records_error??"这份报告未留存逐笔明细。"}</p>;
  return <section className="panel dx-trace my-3" aria-label="模拟路径核对">
    <div className="row-controls"><h3>模拟路径核对</h3><small>{String(r.strategy??"")} · {r.plan?.engine} · {r.plan?.currency}</small></div>
    <div className="row-controls">{(Object.keys(sections) as Group[]).map(k=><button key={k} aria-pressed={group===k} onClick={()=>{setGroup(k);setPage(1);}}>{sections[k]} {counts[k]}</button>)}
      {group!=="positions"&&<select aria-label="回撤区间" value={dd} onChange={e=>{setDd(+e.target.value);setPage(1);}}><option value={-1}>全部日期</option>
      {view?.drawdowns.map((d,i)=><option key={d.start+i} value={i}>{i===0?"最大回撤":"回撤 "+(i+1)} · {d.start} → {d.trough}</option>)}</select>}
      <input aria-label="筛选标的代码" placeholder="搜索代码" value={code} maxLength={32} onChange={e=>{setCode(e.target.value);setPage(1);}}/></div>
    {error?<button onClick={()=>setRetry(retry+1)}>读取失败 · 重试</button>:!data?<p role="status">正在读取原始记录…</p>:!data.total?<p>本组没有匹配记录。</p>:<>
    <TraceTable rows={data.rows} group={group}/>
    <div className="row-controls"><small>共 {data.total} 条</small><button disabled={data.page<=1} onClick={()=>setPage(data.page-1)}>上页</button>{data.page} / {Math.ceil(data.total/16)}<button disabled={data.page*16>=data.total} onClick={()=>setPage(data.page+1)}>下页</button></div></>}
    <p className="hint">使用本次主实验的引擎记录。回撤按峰日至谷日筛选，成交按发生日，平仓按退出日。平仓净损益为价差损益扣双边费用，含未平仓估值的账户净值另见原曲线。</p>
  </section>;
}
