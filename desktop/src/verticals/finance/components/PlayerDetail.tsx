import type { ECharts } from "echarts/core";
import { PlayerWindow, type TimelinePoint } from "./PlayerWindow";
import { useRead } from "../lib/query/useRead";
import { queryKeys } from "../lib/query/keys";
import { useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowLeft, Star, X } from "lucide-react";
import { Panel } from "./ui/Panel";
import { EChart } from "./ui/EChart";
import { chartTokens } from "./ui/echartsTheme";
import { useThemeVersion } from "./ui/chartPalette";
import { signClass } from "./ui/numFormat";
import { SegmentedToggle } from "./ui/SegmentedToggle";
import { KlineCard } from "./KlineCard";
import { ObservationDraftButton } from "./ui/ObservationDraftButton";
import { MemberDialog, StockName, stockTitle } from "./PlayerAnalysisTable";
import { backend } from "../lib/backend";
import {
  disclosedDaysOf, groupKeys, groupLabels, holdRate, holdingsLabels, migrationLabels, pp, ratio, reportLabels, signedInt,
  type AnalysisResult, type Contest, type GroupKey, type Holdings, type Player, type Stock,
} from "../lib/playerAnalysis";

function useHistory<T>(query:string, field:"playerId"|"symbol",value:string){
  // 选手 / 个股的历史（own，只在内存）：同一位来回点直接出
  const r=useRead<T[]>(queryKeys.own.any("player-history",query,field,value),async signal=>{
    const q=new URLSearchParams(query);q.set("mode","history");q.set(field,value);
    return (await backend.playerAnalysis<{history:T[]}>(q,signal)).history;
  });
  return {rows:r.data,error:r.data?undefined:r.error||undefined,retry:r.retry};
}
function HistoryState({error,retry}:{error?:string;retry:()=>void}) {
  return error?<p role="alert" className="text-caption text-error">{error} <button type="button" className="pa-link underline" onClick={retry}>重试</button></p>:<p role="status" className="text-caption text-3">正在读取历史记录…</p>;
}
function DetailHead({title,sub,close,backLabel,actions}:{title:ReactNode;sub:ReactNode;close?:()=>void;backLabel?:string;actions?:ReactNode}){
  return <div className="pa-detail-head">
    {close&&<button type="button" className="pa-detail-close pa-back" style={{marginLeft:0}} onClick={close} aria-label={"返回"+(backLabel??"列表")}><ArrowLeft size={15}/></button>}
    <div className="min-w-0"><h2 className="truncate">{title}</h2><p>{sub}</p></div>
    <div className="ml-auto flex items-center gap-1">{actions}{close&&<button type="button" className="pa-detail-close pa-x" onClick={close} aria-label="关闭详情"><X size={15}/></button>}</div>
  </div>;
}

type HistoryRow=TimelinePoint;
function PlayerTrend({rows,select}:{rows:HistoryRow[];select:(date:string)=>void}){
  useThemeVersion();
  const points=rows.flatMap((r,i)=>{
    const point={...r,totalReturn:["reported","published"].includes(r.state)?r.totalReturn:null};
    return i && r.previousDate && r.previousDate>rows[i-1]!.date
      ? [{...point,date:r.previousDate,totalReturn:null,rank:null},point] : [point];
  });
  const chartRef=useMemo(()=>{
    let current:ECharts|null=null;
    function pick(event:unknown){
      const date=(event as {name?:string}).name;
      if(date)select(date);
    }
    return {get current(){return current;},set current(chart:ECharts|null){
      current?.off("click",pick); current=chart; current?.on("click",pick);
    }};
  },[select]);
  if(points.length<2)return <p className="text-caption text-3">至少两个交易日的记录才画走势。</p>;
  const t=chartTokens();
  return <figure aria-label="累计收益与名次走势">
    <figcaption className="mb-1 flex flex-wrap gap-x-3 text-caption text-2">
      <span className="inline-flex items-center gap-1"><i aria-hidden="true" className="status-dot" style={{background:t.text1}}/>累计收益</span>
      <span className="inline-flex items-center gap-1"><i aria-hidden="true" className="status-dot" style={{background:t.warn}}/>名次（越高越好）</span>
    </figcaption>
    <EChart chartRef={chartRef} height={180} option={{
      animation:false,grid:{top:10,bottom:22,left:8,right:44},legend:{show:false},
      tooltip:{trigger:"axis",renderMode:"richText"},
      xAxis:{type:"category",data:points.map(r=>r.date),axisLabel:{formatter:(d:string)=>d.slice(5)}},
      yAxis:[{type:"value",position:"right",scale:true,splitNumber:3,axisLabel:{formatter:"{value}%"}},
        {type:"value",inverse:true,scale:true,show:false}],
      series:[
        {name:"累计收益",type:"line",showSymbol:true,symbolSize:5,lineStyle:{width:1.5},color:t.text1,connectNulls:false,
          data:points.map(r=>r.totalReturn==null?null:Number((r.totalReturn*100).toFixed(2)))},
        {name:"名次",type:"line",yAxisIndex:1,showSymbol:true,symbolSize:5,lineStyle:{width:1,type:"dashed"},color:t.warn,connectNulls:false,
          data:points.map(r=>r.rank)},
      ],
    }}/>
  </figure>;
}

export function PlayerDetail({initialRange=[],player:p,compareAction,query,followed,busy,follow,openSymbol,availableSymbols,close,backLabel,children}:{initialRange?:string[];player:Player;compareAction?:ReactNode;query:string;followed:boolean;busy:boolean;follow:()=>void;openSymbol:(s:string)=>void;availableSymbols:Set<string>;close?:()=>void;backLabel?:string;children?:ReactNode}){
  const history=useHistory<HistoryRow>(query,"playerId",p.id);
  const [showAll,setShowAll]=useState(false);
  const [range,setRange]=useState(initialRange);
  function inspect(date:string){
    const rows=history.rows??[];
    const i=rows.findIndex(r=>r.date===date);
    if(i>=0&&rows.length>=2)setRange([rows[Math.max(0,i-1)]!.date,rows[Math.max(1,i)]!.date]);
  }
  const facts:[string,ReactNode][]=[
    ["连续领先",p.streak===null?"—":(p.streakIsLowerBound?"至少 ":"")+p.streak+" 日"],
    ["近20日前10%",p.topDays+" / "+p.rankDays+" 个可判定日"],
    ["近20日有报单",disclosedDaysOf(p)+" / "+p.windowDays+" 日"],
    ["观察期最大回撤",ratio(p.drawdown)],
  ];
  const timeline=history.rows?.slice().reverse()??[];
  return <>
    <Panel>
      <DetailHead title={p.name} close={close} backLabel={backLabel}
        sub={<>ID {p.id} · {reportLabels[p.state]}{p.migration?" · "+migrationLabels[p.migration]:""}</>}
        actions={<button type="button" className="pa-btn" disabled={busy} aria-pressed={followed} onClick={follow}>
          <span className="pa-star" data-on={followed?"":undefined}><Star fill={followed?"currentColor":"none"}/></span>{followed?"取消关注":"关注选手"}</button>}/>
      {compareAction}
      <dl className="pa-stat4 mt-3" aria-label="选手当日">
        {([["总榜名次",<span key="r" className="num">{p.rank??"—"}</span>],["累计收益",<span key="t" className={"num "+signClass(p.totalReturn)}>{ratio(p.totalReturn)}</span>],
          ["当日收益",<span key="d" className={"num "+signClass(p.dayReturn)}>{ratio(p.dayReturn)}</span>],["收盘仓位",<span key="e" className="num">{ratio(p.exposure)}</span>]] as [string,ReactNode][]).map(([label,value])=>
          <div key={label} className="grid gap-0.5 border-l border-line px-2 py-2.5 first:border-l-0"><dt className="text-micro text-3">{label}</dt><dd className="text-metric font-semibold leading-7 text-1">{value}</dd></div>)}
      </dl>
      <dl className="pa-kv mt-3">{facts.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <div className="mt-3 border-t border-line pt-3">
        <p className="mb-2 text-caption text-2">当日持仓 · {holdingsLabels[p.holdingsState]}{p.symbols.length?" · "+p.symbols.length+" 只":""}</p>
        {p.symbols.length?<div className="pa-symbols">{p.symbols.map(s=>availableSymbols.has(s)?<button type="button" className="pa-chip hover:bg-layer" key={s} onClick={()=>openSymbol(s)}><StockName symbol={s}/></button>:<span className="pa-chip" key={s}><StockName symbol={s}/></span>)}</div>:
          <p className="text-caption text-3">{p.holdingsState==="empty"?"官网披露空仓。":"没有可读的持仓明细。"}</p>}
      </div>
      {children}
    </Panel>
    <Panel title="选手时间轴" meta={history.rows?history.rows.length+" 个交易日":undefined}>
      {!history.rows?<HistoryState {...history}/>:<>
        <PlayerTrend rows={history.rows} select={inspect}/>
        <PlayerWindow rows={history.rows} range={range} select={setRange} dip={p.drawdownRange}/>
        <div className="mt-2 overflow-x-auto"><table className="pa-table"><thead><tr><th>交易日</th><th>报单</th><th className="r">名次</th><th className="r">日收益</th><th className="r">累计</th><th className="r">仓位</th><th>持股</th></tr></thead><tbody>
          {(showAll?timeline:timeline.slice(0,10)).map(r=><tr key={r.date}><td className="num"><button type="button" className="pa-link" onClick={()=>inspect(r.date)}>{r.date.slice(5)}</button></td><td className="muted">{reportLabels[r.state]}</td><td className="r num">{r.rank??"—"}</td>
            <td className={"r num "+signClass(r.dayReturn)}><button type="button" className="hover:underline" onClick={()=>inspect(r.date)}>{ratio(r.dayReturn)}</button></td><td className="r num">{ratio(r.totalReturn)}</td><td className="r num">{ratio(r.exposure)}</td>
            <td className="max-w-[14rem] truncate" title={r.symbols.map(stockTitle).join("、")}><span className="muted">{holdingsLabels[r.holdingsState]}</span> {r.symbols.map(stockTitle).join("、")}</td></tr>)}
        </tbody></table></div>
        {timeline.length>10&&<button type="button" className="pa-link mt-2" onClick={()=>setShowAll(v=>!v)}>{showAll?"只看最近 10 日":"展开全部 "+timeline.length+" 日"}</button>}
      </>}
    </Panel>
  </>;
}

type StockDay={date:string;all:Holdings;top:Holdings;bottom:Holdings};
function HoldersTrend({rows,group}:{rows:StockDay[];group:GroupKey}){
  useThemeVersion();
  if(rows.length<2)return null;
  const t=chartTokens();
  return <EChart height={120} option={{
    animation:false,grid:{top:8,bottom:20,left:8,right:36},legend:{show:false},tooltip:{trigger:"axis",renderMode:"richText"},
    xAxis:{type:"category",data:rows.map(r=>r.date),axisLabel:{formatter:(d:string)=>d.slice(5)}},
    yAxis:{type:"value",position:"right",minInterval:1,splitNumber:2},
    series:[{name:"持有人数",type:"bar",barMaxWidth:18,color:t.text3,data:rows.map((r,i)=>({value:r[group].holders.length,itemStyle:i===rows.length-1?{color:t.text1}:undefined}))}],
  }}/>;
}

export function StockDetail({stock:s,result,contest,query,names,openPlayer,close,backLabel}:{stock:Stock;result:AnalysisResult;contest:Contest;query:string;names:Map<string,Player>;openPlayer:(id:string)=>void;close?:()=>void;backLabel?:string}){
  const [params]=useSearchParams();
  const initialGroup=params.get("holdingGroup");
  const [group,setGroup]=useState<GroupKey>(initialGroup==="top"||initialGroup==="bottom"?initialGroup:"all");
  const [showChart,setShowChart]=useState(false);
  const [members,setMembers]=useState<{label:string;ids:string[]}|null>(null);
  const history=useHistory<StockDay>(query,"symbol",s.symbol);
  const link=new URLSearchParams(query);link.delete("expectedUserId");link.set("symbol",s.symbol);link.set("tab","stocks");link.set("holdingGroup",group);
  const totals=s[group];
  const changes=["holders","added","kept","exited"] as const;
  const labels={holders:"当日持有",added:"新增持有",kept:"继续持有",exited:"退出持有"};
  const sourceNote=contest.matchName+" · "+contest.divisionName+" · "+result.date+" · v"+result.revision+"\n/player-analysis?"+link;
  return <>
    <Panel>
      <DetailHead title={<StockName symbol={s.symbol}/>} close={close} backLabel={backLabel}
        sub={<>{result.date} · 领先组比全组持有率{s.preference==null?"差值未知":(s.preference>=0?"高 ":"低 ")+Math.abs(s.preference).toFixed(1)+" 个百分点"}</>}/>
      <div className="mt-3 grid grid-cols-3 gap-3">{groupKeys.map(g=><div key={g}><p className="text-micro text-3">{groupLabels[g]}持有率</p>
        <p className="num text-title font-semibold text-1">{ratio(holdRate(s[g]))}</p><p className="num text-micro text-3">{s[g].holders.length} / {s[g].denominator} 人</p></div>)}</div>
      <div className="mt-3 flex items-center justify-between gap-2"><SegmentedToggle label="分组" value={group} onChange={setGroup} options={groupKeys.map(g=>({key:g,label:groupLabels[g]}))}/>
        <span className="num text-caption text-3">偏好差 {pp(s.preference)} pp · 净增 {signedInt(totals.net)}</span></div>
      <div className="pa-stat4 mt-3">{changes.map(k=>{const usable=k==="holders"?totals.denominator:totals.comparable;
        return <button type="button" key={k} disabled={!usable} onClick={()=>setMembers({label:groupLabels[group]+" · "+labels[k],ids:totals[k]})}><span>{labels[k]}</span><b>{usable?totals[k].length:"—"}</b></button>;})}</div>
      <p className="mt-2 text-caption text-3">当日有效 {totals.denominator} 人，连续两日可比 {totals.comparable} 人。点数字看是谁。</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="pa-btn" onClick={()=>setShowChart(!showChart)}>{showChart?"收起 K 线":"查看截至 "+result.date+" 的 K 线"}</button>
        <ObservationDraftButton key={query+s.symbol+group} initialSymbol={s.symbol} initialNote={sourceNote} question={stockTitle(s.symbol)+" 持仓观察"} reply={result.date+"，"+groupLabels[group]+"共有 "+totals.denominator+" 人持仓可读，其中 "+totals.holders.length+" 人持有该股。"} />
      </div>
      {showChart&&<div className="mt-3"><KlineCard key={s.symbol+result.date} symbol={s.symbol} asOf={result.date} compact/></div>}
    </Panel>
    <Panel title="近五日持仓变化" meta={groupLabels[group]}>
      {!history.rows?<HistoryState {...history}/>:<>
        <HoldersTrend rows={history.rows} group={group}/>
        <div className="overflow-x-auto"><table className="pa-table"><thead><tr><th>交易日</th><th className="r">持有 / 有效</th><th className="r">新增</th><th className="r">继续</th><th className="r">退出</th><th className="r">净增</th><th className="r">可比人数</th></tr></thead><tbody>
          {history.rows.map(d=><tr key={d.date}><td className="num">{d.date.slice(5)}</td><td className="r num">{d[group].holders.length} / {d[group].denominator}</td>
            {(["added","kept","exited"] as const).map(k=><td key={k} className="r num">{d[group].comparable?d[group][k].length:"—"}</td>)}
            <td className="r num">{signedInt(d[group].net)}</td><td className="r num muted">{d[group].comparable}</td></tr>)}
        </tbody></table></div></>}
    </Panel>
    {members&&<MemberDialog {...members} names={names} close={()=>setMembers(null)} select={id=>{setMembers(null);openPlayer(id);}}/>}
  </>;
}
