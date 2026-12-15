import { useRead } from "../lib/query/useRead";
import { queryKeys } from "../lib/query/keys";
import { backend } from "../lib/backend";
import { ratio,type Player } from "../lib/playerAnalysis";
import { EChart } from "./ui/EChart";
import { chartTokens } from "./ui/echartsTheme";
import { useThemeVersion } from "./ui/chartPalette";
import { DataTable,stockTitle } from "./PlayerAnalysisTable";

interface Comparison {
  dates:string[]; commonReturnDates:string[]; navDates:string[]; rankDates:string[];
  members:{id:string;totalReturn:number|null;periodReturn:number|null;drawdownRange?:string[]|null;drawdown:number|null;missingReturnDays:number;topDays:number|null}[];
  overlap:{symbols:string[];union:number}|null;
  series:{date:string;returns:(number|null)[]}[];
}
function period(dates:string[]){
  return dates.length ? dates[0]+" 至 "+dates.at(-1)+"（"+dates.length+" 日）" : "无共同样本";
}
function ReturnsChart({comparison,labels}:{comparison:Comparison;labels:string[]}){
  const {series,dates,commonReturnDates}=comparison;
  useThemeVersion();
  if(!series.some(row=>row.returns.some(value=>value!==null)))return <p>观察区间内暂无已披露的累计收益。</p>;
  const t=chartTokens(), colors=[t.text1,t.accent,t.warn];
  return <figure aria-label="选手累计收益趋势图">
    <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-2">
      <span className="text-1">累计收益趋势</span>
      {labels.map((name,i)=><span key={name} className="inline-flex items-center gap-1"><i aria-hidden="true" className="status-dot" style={{background:colors[i]}}/>{name}</span>)}
      <span className="text-3">共同披露 {period(commonReturnDates)}</span>
    </figcaption>
    <EChart height={220} option={{
      animation:false, color:colors,
      grid:{top:16,bottom:28,left:8,right:48},legend:{show:false},
      tooltip:{trigger:"axis",renderMode:"richText",valueFormatter:(value:unknown)=>typeof value==="number"?value+"%":"—"},
      xAxis:{type:"category",data:dates,axisLabel:{formatter:(date:string)=>date.slice(5)}},
      yAxis:{type:"value",scale:true,axisLabel:{formatter:"{value}%"}},
      series:labels.map((name,i)=>({name,type:"line",connectNulls:false,showSymbol:true,symbolSize:4,lineStyle:{width:1.5},
        symbol:["circle","diamond","triangle"][i],
        data:series.map(day=>{const value=day.returns[i];return value==null?null:Number((value*100).toFixed(4));})}))
    }}/>
  </figure>;
}
export function PlayerComparison({ids,names,query,remove,inspect}:{inspect?:(id:string,from:string,to:string)=>void;ids:string[];names:Map<string,Player>;query:string;remove:(id:string)=>void}){
  const q=new URLSearchParams(query);
  q.set("mode","compare");
  q.set("playerIds",JSON.stringify(ids));
  const key=q.toString(),ready=ids.length>=2;
  // 对比结果（own，只在内存）：同一组人来回切直接出
  const read=useRead<Comparison>(queryKeys.own.any("player-compare",key),async signal=>(await backend.playerAnalysis<{comparison:Comparison}>(new URLSearchParams(key),signal)).comparison,{enabled:ready,fallbackError:"读取对比失败"});
  const data=read.data?{key,result:read.data}:read.error?{key,error:read.error}:null;

  if(!ids.length)return null;
  const current=data?.key===key?data:null, comparison=current?.result;
  const labels=ids.map(id=>(names.get(id)?.name??"选手")+" ("+id+")");
  // 选中的人和「移出」按钮在选手表上方的对比托盘里，这里只放对比结果
  void remove;
  return <section className="space-y-2 py-3 text-body" aria-label="同期对比">
    {!ready?<p className="text-caption text-3">在姓名前再勾一位，最多同时比 3 人。</p>:current?.error?<p role="alert" className="text-error">{current.error} <button type="button" className="underline" onClick={()=>read.retry()}>重试</button></p>:!comparison?<p role="status" className="text-caption text-3">正在读取同期记录…</p>:<>
      <p className="text-caption text-3">观察区间 {period(comparison.dates)} · 快照 v{q.get("revision")}</p>
      <ReturnsChart comparison={comparison} labels={labels}/>
      <DataTable labels={["指标",...labels]}>
        <tr><td>区间收益 · {period(comparison.commonReturnDates)}</td>{comparison.members.map(p=><td key={p.id}>
          {p.periodReturn!=null&&inspect?<button type="button" className="pa-link font-semibold" onClick={()=>inspect(p.id,comparison.commonReturnDates[0]!,comparison.commonReturnDates.at(-1)!)}>{ratio(p.periodReturn)} ↗</button>:ratio(p.periodReturn)}
        </td>)}</tr>
        <tr><td>累计收益 · {comparison.commonReturnDates.at(-1)??"无共同披露日"}</td>{comparison.members.map(p=><td key={p.id}>{ratio(p.totalReturn)}</td>)}</tr>
        <tr><td>累计收益缺失日数</td>{comparison.members.map(p=><td key={p.id}>{p.missingReturnDays} 日</td>)}</tr>
        <tr><td>最大回撤 · 共同净值日 {period(comparison.navDates)}</td>{comparison.members.map(p=><td key={p.id}>{p.drawdownRange&&inspect?<button type="button" className="pa-link" onClick={()=>inspect(p.id,p.drawdownRange![0]!,p.drawdownRange![1]!)}>{ratio(p.drawdown)} · {p.drawdownRange.map(d=>d.slice(5)).join(" → ")} ↗</button>:ratio(p.drawdown)}</td>)}</tr>
        <tr><td>进前 10% · 共同可判定 {comparison.rankDates.length} 日</td>{comparison.members.map(p=><td key={p.id}>{p.topDays??"—"}</td>)}</tr>
      </DataTable>
      <p className="text-caption text-3">区间收益按首尾共同披露日的（1 + 累计收益）相除再减 1。点数值核对两端快照。最大回撤要求共同区间内净值连续、起点有效且至少两日。</p>
      <p>收盘持仓重合 · {q.get("date")} · {comparison.overlap===null?"持仓披露不足":comparison.overlap.union===0?"均已确认空仓":
        comparison.overlap.symbols.length+" / "+comparison.overlap.union+" 只（交集 / 并集） "+comparison.overlap.symbols.map(stockTitle).join("、")}</p>
      <details><summary className="cursor-pointer text-caption text-2">逐日核对累计收益</summary><DataTable labels={["日期",...labels]}>{comparison.series.map(d=><tr key={d.date}><td>{d.date}</td>{d.returns.map((v,i)=><td key={ids[i]}>{ratio(v)}</td>)}</tr>)}</DataTable></details>
    </>}
  </section>;
}
