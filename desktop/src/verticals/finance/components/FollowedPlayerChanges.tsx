import { useMemo } from "react";
import { Panel } from "./ui/Panel";
import { holdingsLabels, ratio, reportLabels, type Analysis } from "../lib/playerAnalysis";
import { stockTitle } from "./PlayerAnalysisTable";
import { signClass } from "./ui/numFormat";

/** 关注选手的盘后变化：分组迁移、今天新增和退出的股票。只写已经发生的事实。 */
export function FollowedPlayerChanges({analysis:a,followed,revision,select,browse}:{analysis:Analysis;followed:Set<string>;revision:number;select:(id:string)=>void;browse?:()=>void}){
  const changes=useMemo(()=>{
    const facts=new Map<string,{added:string[];exited:string[]}>();
    for(const s of a.stocks)for(const kind of ["added","exited"] as const){
      for(const id of s.all[kind]){
        if(!followed.has(id))continue;
        const entry=facts.get(id)??{added:[],exited:[]};
        entry[kind].push(s.symbol);
        facts.set(id,entry);
      }
    }
    return facts;
  },[a.stocks,followed]);
  const rows=a.players.filter(p=>followed.has(p.id));
  return <Panel title="关注选手盘后变化" meta={`${a.previousDate??"前一日未知"} → ${a.date} · v${revision}`}>
    {!rows.length?<div className="flex flex-wrap items-center gap-3 text-body text-3"><span>还没有关注选手。在选手详情点「关注」，这里每天列出他们的分组迁移和持仓进出。</span>
      {browse&&<button type="button" className="pa-link" onClick={browse}>看领先组 →</button>}</div>:
    <div className="pa-facts max-h-80 overflow-auto">{rows.map(p=>{
      const fact=changes.get(p.id);
      const group=a.groups.top.ids.includes(p.id)?"领先组":a.groups.bottom.ids.includes(p.id)?"落后组":a.groupReason?"分组待定":"未在首尾组";
      const moves=p.migration==="new"?"新晋领先组":p.migration==="out"?"跌出领先组":p.migration==="stayed"?"留在领先组":"";
      const holdings=fact?[fact.added.length?"新增 "+fact.added.map(stockTitle).join("、"):"",fact.exited.length?"退出 "+fact.exited.map(stockTitle).join("、"):""].filter(Boolean).join("；"):
        p.holdingsComparable?"持股没变":"缺少两日完整可比持仓";
      return <button type="button" key={p.id} className="pa-fact" onClick={()=>select(p.id)}>
        <span className="pa-fact-title">{p.name}<span>{p.rank!=null?"第 "+p.rank+" 名 · ":""}{group} · {reportLabels[p.state]} · {holdingsLabels[p.holdingsState]}</span>
          <span className={"ml-auto num "+signClass(p.dayReturn)}>{ratio(p.dayReturn)}</span></span>
        <p>{[moves,holdings].filter(Boolean).join(" · ")}</p></button>;
    })}</div>}
  </Panel>;
}
