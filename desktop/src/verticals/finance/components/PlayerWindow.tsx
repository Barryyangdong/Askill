import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { klineQuery } from "../lib/stockQueries";
import { ratio, holdingsLabels, reportLabels, playerControl, type PlayerRow } from "../lib/playerAnalysis";
import { signClass } from "./ui/numFormat";
import { StockName } from "./PlayerAnalysisTable";
import { KlineCard } from "./KlineCard";

export type TimelinePoint=PlayerRow&{date:string;revision?:number;previousDate?:string|null};
const disclosed=(row:TimelinePoint)=>row.state==="reported"||row.state==="published";
const known=(row:TimelinePoint)=>row.state!=="withdrawn" && (disclosed(row)||row.screenshot?.holdings)
  && (row.holdingsState==="complete"||row.holdingsState==="empty");

export function windowChanges(from:TimelinePoint,to:TimelinePoint) {
  if(!known(from)||!known(to))return null;
  const a=new Set(from.symbols), b=new Set(to.symbols);
  return [
    {label:"新增",symbols:[...b].filter(x=>!a.has(x))},
    {label:"延续",symbols:[...b].filter(x=>a.has(x))},
    {label:"退出",symbols:[...a].filter(x=>!b.has(x))},
  ];
}

/** 只按用户点开的股票读取公开行情，缺少任一端点不得向前或向后补价。 */
function StockPeriod({symbol,from,to}:{symbol:string;from:string;to:string}){
  const read=useQuery({...klineQuery.options({symbol,period:"day",adjust:"none"}),retry:false});
  const view=read.data?.ok?read.data.view:null;
  const at=(day:string)=>view?.series.close[view.series.dates.indexOf(day)];
  const a=at(from),b=at(to);
  const change=a!=null&&a>0&&b!=null&&b>0?b/a-1:null;
  return <div className="mt-2 border-t border-line pt-2">
    <StockName symbol={symbol}/> · 不复权收盘 {a??"—"} → {b??"—"} · <strong className={signClass(change)}>{ratio(change)}</strong>
    {change==null&&<span className="ml-2 text-3">{read.isFetching?"取价中":"缺起止日价格，无法核对"}</span>}
    <p className="text-micro text-3">价格变动未调整除权除息。缺成交价和个股权重，不能分摊选手盈亏。</p>
    {view&&<KlineCard key={symbol+to} symbol={symbol} asOf={to} compact/>}
  </div>;
}

export function PlayerWindow({rows,range,select,dip}:{rows:TimelinePoint[];range:string[];select:(range:string[])=>void;dip?:string[]|null}){
  const [active,setActive]=useState("");
  if(rows.length<2)return <p className="text-caption text-3">只有单日快照，暂不能计算回撤和名单变化。</p>;
  const to=rows.find(r=>r.date===range[1]&&r.date>rows[0]!.date)??rows.at(-1)!;
  const from=rows.find(r=>r.date===range[0]&&r.date<to.date)??rows[rows.indexOf(to)-1]!;
  const changes=windowChanges(from,to);
  const start=from.totalReturn,end=to.totalReturn;
  const delta=disclosed(from)&&disclosed(to)&&start!=null&&start>-1&&end!=null&&end>=-1?(1+end)/(1+start)-1:null;
  const key=from.date+to.date;
  return <section aria-label="披露快照对照" className="space-y-2 rounded-lg border border-line bg-layer p-2 text-caption">
    <div className="flex flex-wrap items-center gap-1.5">
      <select aria-label="对照起日" className={playerControl} value={from.date} onChange={e=>select([e.target.value,to.date])}>
        {rows.filter(r=>r.date<to.date).map(r=><option key={r.date}>{r.date}</option>)}
      </select>→
      <select aria-label="对照止日" className={playerControl} value={to.date} onChange={e=>select([from.date,e.target.value])}>
        {rows.filter(r=>r.date>from.date).map(r=><option key={r.date}>{r.date}</option>)}
      </select>
      <strong className={"num ml-auto "+signClass(delta)}>区间 {ratio(delta)}</strong>
      {dip&&<button type="button" className="pa-link" onClick={()=>select(dip)}>最大回撤 {dip.map(d=>d.slice(5)).join(" → ")}</button>}
    </div>
    <div className="grid grid-cols-2 gap-2">{[from,to].map(r=><div key={r.date} className="min-w-0 rounded bg-panel p-2">
      <p className="num font-medium">{r.date} · v{r.revision??"—"}</p>
      <p className="text-3">{reportLabels[r.state]} · {holdingsLabels[r.holdingsState]}</p>
      <p className="num">累计 {ratio(disclosed(r)?r.totalReturn:null)} · 仓位 {ratio(r.exposure)}</p>
      <p className="break-words text-2">{r.symbols.map(s=><span key={s} className="mr-1 inline-block"><StockName symbol={s}/></span>)}</p>
    </div>)}</div>
    {changes ? <>
      {changes.map(group=><div key={group.label} className="flex flex-wrap items-center gap-1.5">
        <span className="text-3">{group.label} {group.symbols.length}</span>
        {group.symbols.map(s=><button key={s} type="button" className="pa-chip hover:bg-panel aria-pressed:bg-selected" aria-pressed={active===key+s} onClick={()=>setActive(active===key+s?"":key+s)}><StockName symbol={s}/> ↗</button>)}
      </div>)}
      <p className="text-micro text-3">仅对照两端名单，期间交易未知。点股票核对同期价格。</p>
      {changes.flatMap(g=>g.symbols).filter(s=>key+s===active).map(s=><StockPeriod key={active} symbol={s} from={from.date} to={to.date}/>)}
    </>:<p className="text-3">至少一端持股名单不完整，无法判断新增、延续或退出。</p>}
  </section>;
}
