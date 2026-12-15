import { useMemo } from "react";
import { ReviewPlot } from "@/components/ReviewPlot";
import { usePalette } from "@/components/ui/chartPalette";
import { finite, rate } from "./format";
import type { EmotionCycle } from "./types";

export function ReviewCycle({cycle, day}: {cycle:EmotionCycle; day:string}) {
  const p=usePalette();
  const rows=useMemo(()=>(cycle.series ?? []).filter(r=>r.date<=day),[cycle.series,day]);
  const option=useMemo(()=>({
    grid:{left:31,right:8,top:9,bottom:21},
    tooltip:{trigger:"axis"},
    xAxis:{type:"category", data:rows.map(r=>r.date.slice(5)),axisLabel:{color:p.text,fontSize:11,hideOverlap:true},
      axisTick:{show:false},axisLine:{lineStyle:{color:p.axis}}},
    yAxis:{type:"value",min:0,max:1,interval:.5,axisLabel:{color:p.text,fontSize:11},
      splitLine:{lineStyle:{color:p.grid}}},
    series:[{name:"涨停池周期分",type:"bar",barMaxWidth:28,data:rows.map(r=>({
      value:finite(r.score), itemStyle:{color:r.date===cycle.trough_date?p.rise:p.primary,opacity:r.date===day?1:.72,borderRadius:[3,3,0,0]},
    }))}],
  }),[rows,p,day,cycle.trough_date]);
  if(!rows.length)return null;
  return <ReviewPlot label="涨停池周期" dates={rows.map(r=>r.date)} height={114} option={option}
    read={i=>{
      const r=rows[i]!;
      return <><b>{finite(r.score)?.toFixed(2) ?? "—"}</b>
        <span>涨停 {r.limit_up ?? "—"}</span><span>炸板 {rate(r.broken_rate)}</span></>;
    }}/>;
}
