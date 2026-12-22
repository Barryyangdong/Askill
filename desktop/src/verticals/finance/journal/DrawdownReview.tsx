import {useMemo,useState,useRef,type PointerEvent} from "react";
import {useQuery} from "@tanstack/react-query";
import {backend,type LedgerRecord} from "../lib/backend";
import {queryKeys} from "../lib/query/keys";
import {type JournalRow,type JournalView,type Equity,type EnvRow,moneySigned,pctSigned,tone,boardText} from "../lib/journal";
import {executionLabels} from "./PlanReview";
import "../components/trace.css";
type Data=Awaited<ReturnType<typeof backend.planReview>>;
type Points=Extract<Equity,{available:true}>["points"];
type Trade={row:JournalRow;point:Points[number];seq:number;env?:EnvRow;reviews:LedgerRecord[];execution:string};
const fields={
  执行:(t:Trade)=>t.execution,打法:(t:Trade)=>t.row.playbook,股票:(t:Trade)=>t.row.name+" "+t.row.symbol,
  入场环境:(t:Trade)=>t.env?.regime,板位:(t:Trade)=>t.env?.board,自评:(t:Trade)=>t.row.as_planned===null?null:t.row.as_planned?"按计划":"计划外",
};
type Field=keyof typeof fields;
export function deepest(points:Points):[number,number]{
  let a=0,b=points.length-1,peak=0,depth=0;
  points.forEach((p,i)=>{
    if(p.drawdown===0)peak=i+1;
    else if(p.drawdown>depth){depth=p.drawdown;a=peak;b=i;}
  });
  return [a,b];
}
export function linkTrades(points:Points,rows:JournalRow[],env:EnvRow[],data?:Data):Trade[]{
  const records=new Map(rows.map(r=>[r.key,r])),day=new Map(env.map(e=>[e.key,e]));
  const latest=new Set<string>(),byId=new Map<string,LedgerRecord[]>(),labels=new Map<string,string>();
  const criteria=new Map(data?.criteria.map(c=>[c.id,c])),trades=new Map(data?.trades.map(t=>[t.id,t]));
  for(const r of data?.reviews??[]){
    const id=String(r.criterion_id);
    if(latest.has(id))continue;
    latest.add(id);
    const snap=r.snapshot as {criterion?:unknown;trades?:LedgerRecord[]}|undefined;
    const stale=!criteria.has(id)||JSON.stringify(snap?.criterion)!==JSON.stringify(criteria.get(id))||
      !snap?.trades?.every(t=>JSON.stringify(t)===JSON.stringify(trades.get(t.id)));
    labels.set(r.id,stale?"快照已变更":executionLabels[String(r.outcome)]??"证据不足");
    if(Array.isArray(r.trade_ids))for(const trade of r.trade_ids)byId.set(trade,[...byId.get(trade)??[],r]);
  }
  return points.flatMap((point,i)=>{
    const row=point.key?records.get(point.key):null;
    if(!row?.episode?.closed)return [];
    const reviews=[...new Set(row.episode.trade_ids.flatMap(id=>byId.get(id)??[]))];
    const statuses=new Set(reviews.map(r=>labels.get(r.id)!));
    const execution=!data?"复核待读取":statuses.size>1?"多项复核":statuses.values().next().value??"未关联";
    return [{row,point,seq:i+1,env:day.get(row.key),reviews,execution}];
  });
}
export function contributions(trades:Trade[],field:Field,byPct:boolean){
  const groups=new Map<string,Trade[]>();
  for(const t of trades){
    const label=fields[field](t)||"未标注 / 缺数据";
    if(!groups.has(label))groups.set(label,[]);
    groups.get(label)!.push(t);
  }
  return [...groups].map(([label,items])=>{
    const vals=items.flatMap(t=>t.row.pnl_pct===null?[]:[t.row.pnl_pct]);
    return {label,items,sum:items.reduce((s,t)=>s+Math.round(t.point.pnl*100),0)/100,avg:vals.length?vals.reduce((a,b)=>a+b,0)/vals.length:null};
  }).sort((a,b)=>byPct?(a.avg??Infinity)-(b.avg??Infinity):a.sum-b.sum);
}
export function DrawdownReview({v,env,hide}:{v:Extract<JournalView,{available:true}>;env:EnvRow[];hide:boolean}){
  const eq=v.risk.closed_equity??v.risk.equity;
  if(hide||!eq.available||!eq.points.length)return null;
  return <AccountPath key={eq.points.length+"-"+eq.net_pnl} points={eq.points} rows={v.rows} env={env}/>;
}
function AccountPath({points,rows,env}:{points:Points;rows:JournalRow[];env:EnvRow[]}){
  const q=useQuery({queryKey:queryKeys.own.any("plan-review"),queryFn:()=>backend.planReview(),retry:false,staleTime:0});
  const trades=useMemo(()=>linkTrades(points,rows,env,q.data),[points,rows,env,q.data]);
  if(trades.length!==points.length)return <p className="text-caption text-3">曲线缺少对应交易编号，请刷新后查看。</p>;
  return <ContributionPanel points={points} trades={trades} error={q.isError}/>;
}
export function ContributionPanel({points,trades,error=false}:{points:Points;trades:Trade[];error?:boolean}){
  const [[a,b],setRange]=useState(()=>deepest(points));
  const [field,setField]=useState<Field>("执行"),[pct,setPct]=useState(false),[focus,setFocus]=useState(""),[limit,setLimit]=useState(10);
  const block=trades.slice(a,b+1),groups=contributions(block,field,pct);
  const chosen=groups.find(g=>g.label===focus);
  const details=(chosen?.items??block).slice().sort((x,y)=>pct?(x.row.pnl_pct??Infinity)-(y.row.pnl_pct??Infinity):x.point.pnl-y.point.pnl);
  const net=points[b]!.cum_pnl-(points[a-1]?.cum_pnl??0);
  const xs=points.map(p=>p.cum_pnl);
  const lo=xs.reduce((x,y)=>Math.min(x,y),0),hi=xs.reduce((x,y)=>Math.max(x,y),0);
  const pos=(x:number)=>1000*x/points.length;
  const line=[0,...xs].map((n,i)=>pos(i)+","+(78-74*(n-lo)/(hi-lo||1))).join(" ");
  const losses=block.reduce((s,t)=>s+Math.min(t.point.pnl,0),0);
  const anchor=useRef<number|null>(null);
  const indexAt=(e:PointerEvent<SVGSVGElement>)=>{
    const rect=e.currentTarget.getBoundingClientRect();
    return Math.min(points.length-1,Math.max(0,Math.floor((e.clientX-rect.left)/rect.width*points.length)));
  };
  function range(x:number,y:number){setRange([x,y]);setFocus("");setLimit(10);}
  return <section aria-label="回撤逐笔核对" className="panel dx-trace">
    <div className="row-controls"><h3>这段回撤由哪些交易构成</h3>
    <button onClick={()=>range(...deepest(points))} disabled={!points.some(p=>p.drawdown>0)}>最大回撤</button>
    <button onClick={()=>range(Math.max(0,points.length-20),points.length-1)}>最近 20 笔</button>
    <button onClick={()=>range(0,points.length-1)}>全部平仓</button></div>
    <svg viewBox="0 0 1000 82" style={{width:"100%",height:82,cursor:"crosshair",touchAction:"pan-y"}}
      onPointerDown={e=>{if(e.button!==0)return;e.currentTarget.setPointerCapture(e.pointerId);anchor.current=indexAt(e);range(anchor.current,anchor.current);}}
      onPointerMove={e=>{if(anchor.current===null||!e.currentTarget.hasPointerCapture(e.pointerId))return;const i=indexAt(e);range(Math.min(i,anchor.current),Math.max(i,anchor.current));}}
      onLostPointerCapture={()=>{anchor.current=null;}} preserveAspectRatio="none" role="img" aria-label="完全清仓累计净损益，阴影为选中区间">
      <rect x={pos(a)} width={pos(b+1-a)} height="82" fill="hsl(var(--accent)/.12)"/>
      <polyline points={line} stroke="hsl(var(--accent))" strokeWidth={1.7} vectorEffect="non-scaling-stroke" fill="none"/>
    </svg>
    <div className="row-controls"><span>#{a+1}　{points[a]!.date}</span>
    <input type="range" min={0} max={points.length-1} value={a} aria-label="第一笔平仓" onChange={e=>range(+e.target.value,Math.max(b,+e.target.value))}/>
    <input type="range" min={0} max={points.length-1} value={b} aria-label="最后一笔平仓" onChange={e=>range(Math.min(a,+e.target.value),+e.target.value)}/>
    <span>{points[b]!.date}　#{b+1}</span></div>
    <div className="trace-totals">{[["区间净额",net],["亏损合计",losses],["盈利合计",net-losses]].map(([k,n])=><div key={k}>{k} · 元<strong className={tone(Number(n))}>{moneySigned(Number(n))}</strong></div>)}
    <div>完全平仓<strong>{block.length} 笔</strong></div></div>
    <div className="row-controls">{(Object.keys(fields) as Field[]).map(k=><button key={k} aria-pressed={k===field} onClick={()=>{setField(k);setFocus("");setLimit(10);}}>{k}</button>)}
    <select className="ml-auto" aria-label="亏损排序" value={pct?"pct":"net"} onChange={e=>setPct(e.target.value==="pct")}><option value="net">净额从低到高</option><option value="pct">笔均收益率从低到高</option></select></div>
    <div className="trace-split"><div className="scroll-x" style={{maxHeight:390}}><table><thead><tr><th>按{field} · 点选筛查</th><th>笔数</th><th>净额</th><th>笔均</th></tr></thead>
    <tbody>{groups.map(g=><tr key={g.label}><td><button aria-pressed={chosen===g} onClick={()=>{setFocus(chosen===g?"":g.label);setLimit(10);}}>{g.label}</button></td><td>{g.items.length}</td><td className={tone(g.sum)}>{moneySigned(g.sum)}</td><td>{pctSigned(g.avg)}</td></tr>)}</tbody></table></div>
    <div className="min-w-0">{chosen&&<button onClick={()=>setFocus("")}>清除筛选 · {chosen.label} ×</button>}
    {details.slice(0,limit).map(({point,row:r,seq,reviews,execution,env})=><details key={r.key}><summary>
      <small>#{seq}　{point.date}</small>　<b>{r.name} {r.symbol}</b>　<span className={tone(point.pnl)}>{moneySigned(point.pnl)}　{pctSigned(r.pnl_pct)}</span></summary>
      <p>入场 {r.date} · {r.playbook||"未标打法"} · {env?.regime??"环境未知"} · {boardText(env)} · {execution}</p>
      <p>计划止损 {r.planned_stop??"—"} · 目标 {r.planned_target??"—"} {r.plan_late?"· 事后补记":""}{r.plan_before_split?"· 送转前":""}</p>
      {reviews.map(r=><p key={r.id} className="break-words">复核原文 · {String((r.snapshot as {criterion?:{statement?:string}})?.criterion?.statement??"条件未留存")} · {String(r.reason??"")}</p>)}
      <div className="scroll-x"><table><thead><tr><th>分批记录</th><th>方向</th><th>价格</th><th>股数</th><th>费用</th></tr></thead>
      <tbody>{r.episode?.fills.map(f=><tr key={f.trade_id}><td>{f.date}</td><td>{{sell:"卖出",buy:"买入",opening:"期初"}[f.type]}</td><td>{f.price}</td><td>{f.shares}</td><td>{f.fee_estimated?"估 ":""}{f.fee}</td></tr>)}</tbody></table></div>
      <p className="hint">费用合计 {r.episode?.fees??"—"} · 分红 {r.episode?.dividends??"—"} {r.episode?.has_split?"· 含送转":""} {r.episode?.settlement_warning}</p>
    </details>)}
    {details.length>limit&&<button onClick={()=>setLimit(limit+20)}>继续查看 · 余 {details.length-limit} 笔</button>}</div></div>
    <p className="hint">{error?"复核暂时无法更新。":""}拖选曲线或调整滑块。按最后卖出日整笔计入，同日按曲线序号区分。未清仓、部分卖出和无金额手记不计入。执行分组仅依据本人关联的最新复核，笔均排除收益率未知项。</p>
  </section>;
}
