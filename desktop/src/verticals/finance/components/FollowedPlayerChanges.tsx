import { useMemo } from "react";
import { GlassCard } from "./ui/GlassCard";
import { holdingsLabels, reportLabels,type Analysis } from "../lib/playerAnalysis";
import { stockTitle } from "./PlayerAnalysisTable";

export function FollowedPlayerChanges({analysis:a,followed,revision,select}:{analysis:Analysis;followed:Set<string>;revision:number;select:(id:string)=>void}){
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
  if(!followed.size)return null;
  return <GlassCard><h2 className="font-semibold">关注选手盘后变化</h2>
    <p className="my-2 text-xs text-muted-foreground">前一交易日 {a.previousDate??"未知"} → {a.date} · v{revision} · 领先组迁移按两日各自累计收益榜核对</p>
    <ul className="max-h-80 overflow-auto">{a.players.filter(p=>followed.has(p.id)).map(p=>{
      const fact=changes.get(p.id);
      const group=a.groups.top.ids.includes(p.id)?"领先组":a.groups.bottom.ids.includes(p.id)?"落后组":a.groupReason?"分组待定":"未在首尾组";
      return <li key={p.id} className="space-y-1 border-t border-line py-2 text-xs">
        <button className="text-sm text-2 underline-offset-2 hover:text-1 hover:underline" onClick={()=>select(p.id)}>{p.name} →</button>
        <span> · {group} · {reportLabels[p.state]} · {holdingsLabels[p.holdingsState]}</span>
        <p>{p.migration==="new"?"新晋领先组 · ":p.migration==="out"?"跌出领先组 · ":p.migration==="stayed"?"留在领先组 · ":""}
          {fact?[fact.added.length?"新增持有 "+fact.added.map(stockTitle).join("、"):"",fact.exited.length?"退出持有 "+fact.exited.map(stockTitle).join("、"):""].filter(Boolean).join("；"):
          p.holdingsComparable?"收盘持股集合未变":"缺少两日完整可比持仓"}</p></li>;
    })}</ul></GlassCard>;
}
