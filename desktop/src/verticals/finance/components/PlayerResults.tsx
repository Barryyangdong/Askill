import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Search, Star, X } from "lucide-react";
import "./playerAnalysis.css";
import { InfoButton } from "./ui/InfoButton";
import { Panel } from "./ui/Panel";
import { MetricStrip } from "./ui/MetricStrip";
import { Num } from "./ui/Num";
import { Tabs } from "./ui/Tabs";
import { SegmentedToggle } from "./ui/SegmentedToggle";
import { SortTh } from "./ui/SortTh";
import { signClass } from "./ui/numFormat";
import { backend } from "../lib/backend";
import { nextSort, sortRows, type SortDir, type SortState } from "../lib/tableSort";
import {
  disclosedCount, disclosedDaysOf, disclosedIdsOf, groupKeys, groupLabels, holdRate, holdingsLabels, migrationLabels, pp, ratio, reportLabels, signedInt,
  type AnalysisResult, type Contest, type Group, type GroupKey, type Metric, type Player, type Stock,
} from "../lib/playerAnalysis";
import { MemberDialog, StockName, stockTitle } from "./PlayerAnalysisTable";
import { PlayerDetail, StockDetail } from "./PlayerDetail";
import { PlayerScreenshot } from "./PlayerScreenshot";
import { PlayerShifts } from "./PlayerShifts";
import { PlayerComparison } from "./PlayerComparison";
import { PlayerDistribution } from "./PlayerDistribution";
import { exposureLabels, returnLabels } from "../lib/playerVisibleStandings";
import { FollowedPlayerChanges } from "./FollowedPlayerChanges";
import { playerDigest } from "../../../../../orchestrator/src/finance/player_digest";
import { loadWatch } from "../lib/watchlist";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { beijingText } from "../../../core/lib/beijingTime.ts";

type View = "overview" | "stocks" | "players";
const metricRows = [
  {key:"profit", label:"盈利人数占比", hint:"当日收益大于 0 的人数 ÷ 当日收益可读人数（零收益计入分母）"},
  {key:"dayReturn", label:"当日收益中位数", hint:"组内当日收益可读选手的中位数"},
  {key:"exposure", label:"收盘仓位中位数", hint:"组内收盘仓位可读选手的中位数"},
  {key:"rising", label:"仓位上升人数占比", hint:"连续两日仓位都可读的选手中，今天仓位比昨天高的比例；行情波动也会造成变化"},
] as const;
const playerScopes = {all:"全部", top:"领先组", bottom:"落后组", new:"新晋", stayed:"留榜", out:"跌出", eligible:"持续领先", following:"我关注的"} as const;
type PlayerScope = keyof typeof playerScopes;
const stockScopes = {all:"全部", top:"领先组持有", watch:"我的自选"} as const;
type StockScope = keyof typeof stockScopes;
const PAGE = 50;

export function PlayerResults({result,contest,query,onReload}:{result:AnalysisResult;contest:Contest;query:string;onReload:()=>void}){
  const a=result.analysis, c=a.coverage;
  const [params,setParams]=useSearchParams();
  const tab=(["overview","stocks","players"].includes(params.get("tab")??"")?params.get("tab"):"overview") as View;
  const [group,setGroup]=useState<GroupKey>("all");
  const [filter,setFilter]=useState("");
  const [stockScope,setStockScope]=useState<StockScope>("all");
  const [stockSort,setStockSort]=useState<SortState|null>({key:"preference",dir:"desc"});
  const [playerScope,setPlayerScope]=useState<PlayerScope>("all");
  const [playerSort,setPlayerSort]=useState<SortState|null>(null);
  const [minTopDays,setMinTopDays]=useState(1);
  const [reportedOnly,setReportedOnly]=useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const [followState,setFollowState]=useState<{base:string[];ids:string[]}|null>(null);
  const follows=followState?.base===result.followed?followState.ids:result.followed;
  const followed=useMemo(()=>new Set(follows),[follows]);
  const [members,setMembers]=useState<{label:string;ids:string[]}|null>(null);
  const [page,setPage]=useState(0);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  function nav(changes:Record<string,string|null>){
    setParams(prev=>{const next=new URLSearchParams(prev);for(const [k,v] of Object.entries(changes)){if(v)next.set(k,v);else next.delete(k);}return next;});
  }
  const aside=useRef<HTMLElement>(null);
  const listPosition=useRef<{element:Element;top:number}|null>(null);
  const detailId=params.get("player")||params.get("symbol")||"";
  // 和 CSS 的 @container (max-width: 71.99rem) 同一口径：页面容器窄于 72rem 时详情盖住列表
  const narrow=()=>typeof document!=="undefined"&&(document.querySelector(".pa-page")?.clientWidth??Infinity)<72*16;
  function rememberList(){
    if(detailId||!narrow())return;
    const element=document.getElementById("workspace-main")??document.scrollingElement;
    if(element)listPosition.current={element,top:element.scrollTop};
  }
  useEffect(()=>{
    if(!narrow())return;
    const frame=requestAnimationFrame(()=>{
      if(detailId)aside.current?.scrollIntoView({block:"start"});
      else if(listPosition.current){listPosition.current.element.scrollTop=listPosition.current.top;listPosition.current=null;}
    });
    return ()=>cancelAnimationFrame(frame);
  },[detailId]);
  function selectPlayer(id:string,range?:string[]){rememberList();nav({player:id,symbol:null,inspectFrom:range?.[0]??null,inspectTo:range?.[1]??null});}
  function selectStock(symbol:string, holdingGroup?: GroupKey){rememberList();nav({symbol,player:null,holdingGroup:holdingGroup??null});}
  function closeDetail(){nav({symbol:null,player:null});}
  function switchTab(id:View){nav({tab:id==="overview"?null:id,symbol:null,player:null});setPage(0);setFilter("");setMembers(null);}
  const selectedPlayer=a.players.find(p=>p.id===params.get("player"));
  const selectedStock=a.stocks.find(s=>s.symbol===params.get("symbol"));
  const reference=new URLSearchParams(query);
  reference.set("revision",String(result.revision));if(result.asOf)reference.set("asOf",result.asOf);
  const byId=useMemo(()=>new Map(a.players.map(p=>[p.id,p])),[a.players]);
  const compareIds = selection.filter(id => byId.has(id));
  function toggleCompare(id: string) {
    setSelection(ids => {
      const retained = ids.filter(value => byId.has(value));
      return retained.includes(id) ? retained.filter(value => value !== id)
        : retained.length >= 3 ? retained : [...retained, id];
    });
  }
  const watch=useMemo(()=>new Set(loadWatch()),[result]);
  const digest=useMemo(()=>followState?.base===result.followed?playerDigest(a.stocks,watch,followed):a.digest,[a,followed,watch,result.followed,followState]);
  const term=filter.trim().toLowerCase();

  const stocks=useMemo(()=>{
    const rows=a.stocks.filter(s=>(stockScope!=="watch"||watch.has(s.symbol))&&(stockScope!=="top"||s.top.holders.length>0)&&
      (!term||stockTitle(s.symbol).toLowerCase().includes(term)));
    const base=[...rows].sort((x,y)=>(y.preference??-Infinity)-(x.preference??-Infinity)||y.top.holders.length-x.top.holders.length||x.symbol.localeCompare(y.symbol));
    return sortRows(base,stockSort,(s,k)=>k==="symbol"?s.symbol:k==="all"||k==="top"||k==="bottom"?holdRate(s[k]):k==="holders"?s.all.holders.length:k==="net"?s.all.net:s.preference);
  },[a.stocks,stockScope,watch,term,stockSort]);

  const players=useMemo(()=>{
    const rows=a.players.filter(p=>(!term||(p.name+" "+p.id).toLowerCase().includes(term))&&(
      playerScope==="all"||(playerScope==="following"?followed.has(p.id):playerScope==="eligible"?p.rankDays>0&&p.topDays>=minTopDays&&(!reportedOnly||disclosedDaysOf(p)===20):
      playerScope==="top"||playerScope==="bottom"?a.groups[playerScope].ids.includes(p.id):p.migration===playerScope)));
    const base=[...rows].sort((x,y)=>(playerScope==="eligible"?y.topDays-x.topDays||(x.drawdown??Infinity)-(y.drawdown??Infinity):0)||(x.rank??Infinity)-(y.rank??Infinity)||x.id.localeCompare(y.id));
    return sortRows(base,playerSort,(p,k)=>k==="name"?p.name:k==="disclosedDays"?disclosedDaysOf(p):(p as unknown as Record<string,number|null>)[k]);
  },[a,term,playerScope,followed,minTopDays,reportedOnly,playerSort]);

  async function follow(p:Player){if(busy)return;setBusy(true);setError("");
    try{await backend.playerAnalysisAction({action:"setFollow",expectedUserId:reference.get("expectedUserId"),matchId:contest.matchId,divisionId:contest.divisionId,playerId:p.id,followed:!followed.has(p.id)});setFollowState({base:result.followed,ids:followed.has(p.id)?follows.filter(id=>id!==p.id):[...follows,p.id]});}
    catch(e){setError(String(e instanceof Error?e.message:e));}finally{setBusy(false);}
  }
  function openMembers(label:string,ids:string[]){setMembers({label,ids});}

  // 列表里 J / K 上下换行，Enter 已经由行点击处理
  const list:readonly {key:string}[]=tab==="stocks"?stocks.map(s=>({key:s.symbol})):tab==="players"?players.map(p=>({key:p.id})):[];
  const listRef=useRef(list);listRef.current=list;
  useEffect(()=>{
    if(tab==="overview")return;
    function onKey(e:KeyboardEvent){
      const target=e.target as HTMLElement|null;
      if(e.metaKey||e.ctrlKey||e.altKey||isImeComposing(e)||target?.closest("input,textarea,select,[contenteditable=true],dialog"))return;
      if(e.key!=="j"&&e.key!=="k")return;
      const rows=listRef.current;if(!rows.length)return;
      const i=rows.findIndex(r=>r.key===detailId);
      const next=rows[Math.max(0,Math.min(rows.length-1,i<0?0:i+(e.key==="j"?1:-1)))]!;
      e.preventDefault();e.stopPropagation();
      if(tab==="stocks")nav({symbol:next.key,player:null});else nav({player:next.key,symbol:null});
      const index=rows.indexOf(next);setPage(Math.floor(index/PAGE));
    }
    window.addEventListener("keydown",onKey,true);
    return ()=>window.removeEventListener("keydown",onKey,true);
  });

  const paged=tab==="stocks"?stocks:players;
  const pages=Math.max(1,Math.ceil(paged.length/PAGE));const currentPage=Math.min(page,pages-1);
  const slice=<T,>(rows:T[])=>rows.slice(currentPage*PAGE,currentPage*PAGE+PAGE);
  const pager=<div className="pa-pager"><span className="num">{paged.length} 条{pages>1?` · ${currentPage+1}/${pages}`:""}</span>
    {pages>1&&<><button type="button" className="pa-btn" disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>上一页</button><button type="button" className="pa-btn" disabled={currentPage+1>=pages} onClick={()=>setPage(currentPage+1)}>下一页</button></>}</div>;

  const detail=(selectedStock||selectedPlayer)?<aside ref={aside} aria-label="分析详情" className="pa-detail">
    {error&&<p className="text-caption text-error" role="alert">{error}</p>}
    {selectedPlayer?<PlayerDetail key={JSON.stringify([selectedPlayer.id,reference.toString(),params.get("inspectFrom"),params.get("inspectTo")])} initialRange={[params.get("inspectFrom")??"",params.get("inspectTo")??""]} player={selectedPlayer} compareAction={
      <div className="ps-actions">
        <button type="button" className="pa-btn" aria-pressed={compareIds.includes(selectedPlayer.id)}
          disabled={compareIds.length >= 3 && !compareIds.includes(selectedPlayer.id)}
          onClick={() => toggleCompare(selectedPlayer.id)}>
          {compareIds.includes(selectedPlayer.id) ? "移出对比" : compareIds.length === 3 ? "已选满" : "加入同期对比"}
        </button>
        <span>已选 {compareIds.length}/3 人</span>
        {compareIds.length >= 2 && <button type="button" className="pa-link" onClick={() => setComparing(true)}>查看对比 ↗</button>}
      </div>} query={reference.toString()} followed={followed.has(selectedPlayer.id)} busy={busy} follow={()=>void follow(selectedPlayer)} availableSymbols={new Set(a.stocks.map(s=>s.symbol))} openSymbol={selectStock} close={closeDetail} backLabel={tab==="overview"?"赛事总览":"选手榜"}>
      <PlayerScreenshot key={selectedPlayer.id+reference.toString()} player={selectedPlayer} query={reference.toString()} seq={result.officialMatchSeq} onSaved={revision=>{nav({revision:String(revision),asOf:null});onReload();}}/></PlayerDetail>:
      selectedStock&&<StockDetail key={params.get("holdingGroup") || "all"} stock={selectedStock} result={result} contest={contest} query={reference.toString()} openPlayer={selectPlayer} names={byId} close={closeDetail} backLabel={tab==="overview"?"赛事总览":"股票表"}/>}</aside>:null;

  const search=<label className="relative inline-flex items-center"><Search size={13} className="pointer-events-none absolute left-2 z-[1] text-3" aria-hidden="true"/>
    <input className="pa-input w-48 pl-7" aria-label="搜索列表" placeholder={tab==="stocks"?"代码或名称":"选手名称或 ID"} value={filter} onChange={e=>{setFilter(e.target.value);setPage(0);}}/></label>;

  return <div className="pa-split" data-detail={detail?"":undefined}><section className="min-w-0">
    <div className="pa-bar">
      <Tabs variant="segment" label="分析视图" value={tab} onChange={switchTab} options={[
        {key:"overview",label:"赛事总览"},{key:"stocks",label:"股票持仓",badge:a.stocks.length||undefined},{key:"players",label:"选手榜单",badge:a.players.length||undefined}]}/>
      {a.groupReason&&<span className="pa-note" data-tone="warn">{a.groupReason}{a.rankBasis==="previous"&&<> <button type="button" className="pa-link underline" onClick={()=>nav({rankBasis:"today"})}>按当日榜分组</button></>}</span>}
    </div>

    {(tab === "players" || compareIds.length > 0) && <div className="pa-tray" role="group" aria-label="同期对比栏">
      <strong>同期对比</strong><span className="num" role="status">{compareIds.length}/3</span>
      {compareIds.map(id => <button type="button" key={id} className="pa-chip" onClick={() => toggleCompare(id)}
        aria-label={"移出对比 " + byId.get(id)?.name}><span>{byId.get(id)?.name}</span><X/></button>)}
      {compareIds.length < 2 && (tab === "players" ? <span>{compareIds.length ? "再选一位" : "勾选姓名前的方框，比较 2–3 位选手"}</span> :
        <button type="button" className="pa-link" onClick={() => switchTab("players")}>去选手榜再选一位 ↗</button>)}
      {compareIds.length > 0 && <button type="button" className="pa-link ml-auto" onClick={() => setSelection([])}>清空</button>}
      {compareIds.length >= 2 && <button type="button" className="pa-btn" data-primary="" onClick={() => setComparing(true)}>查看对比 ↗</button>}
    </div>}
    {tab==="overview"?<div className="grid gap-2">
      <MetricStrip aria-label="当日概况" items={[
        {key:"report",label:"当日有效报单",value:<><Num value={disclosedCount(c)} digits={0}/><span className="text-title text-3"> / {c.expected??c.roster}</span></>,
          delta:[c.reported&&c.published?`主动 ${c.reported} · 榜单披露 ${c.published}`:"",c.carried?`沿用 ${c.carried}`:""].filter(Boolean).join(" · ")||`未报 ${c.missing} 人`,
          hint:"当天有收益、仓位或持仓可用的人数（主动报单 + 官网榜单披露）/ 参赛人数；请假、停牌沿用旧报单的不算"},
        {key:"complete",label:"完整持仓可读",value:<><Num value={c.complete} digits={0}/><span className="text-title text-3"> 人</span></>,delta:`未报 ${c.missing} · 状态未知 ${c.unknown}`},
        {key:"profit",label:"全组盈利占比",value:ratio(a.groups.all.profit.value),delta:<Spread top={a.groups.top.profit} bottom={a.groups.bottom.profit}/>,hint:metricRows[0].hint},
        {key:"day",label:"当日收益中位数",value:<span className={signClass(a.groups.all.dayReturn.value)}>{ratio(a.groups.all.dayReturn.value)}</span>,delta:<Spread top={a.groups.top.dayReturn} bottom={a.groups.bottom.dayReturn}/>},
        {key:"exposure",label:"收盘仓位中位数",value:ratio(a.groups.all.exposure.value),delta:<Spread top={a.groups.top.exposure} bottom={a.groups.bottom.exposure}/>},
      ]}/>
      <PlayerShifts analysis={a} onRank={scope => {setPlayerScope(scope);switchTab("players");}} onStock={selectStock}/>
      <div className="pa-grid" data-cols="wide">
        <Panel title="分组对照" meta={`排名日 ${a.rankDate??"未取得"}`} info={<InfoButton label="分组对照说明">点数字看样本名单。</InfoButton>}>
          <GroupCompare a={a} size={a.size} open={openMembers} byId={byId}/>
        </Panel>
        <Panel title="领先组在拿什么" meta="按持有率差排序" actions={<button type="button" className="pa-link" onClick={()=>{setStockScope("all");setStockSort({key:"preference",dir:"desc"});switchTab("stocks");}}>全部 {a.stocks.length} 只 →</button>}>
          <LeaderPicks stocks={a.stocks} open={selectStock} complete={c.complete}/>
        </Panel>
      </div>
      <Panel title="仓位与盈亏分布" meta={`${groupLabels[group]} ${a.groups[group].ids.length} 人`} info={<InfoButton label="分布说明">点人数看名单。</InfoButton>} actions={<SegmentedToggle label="分组" value={group} onChange={setGroup} options={groupKeys.map(g=>({key:g,label:groupLabels[g]}))}/>}>
        <div className="player-distributions"><div className="distribution-pair">
          <Bins kind="exposureBins" data={a.groups[group]} open={openMembers}/>
          <Bins kind="returnBins" data={a.groups[group]} open={openMembers}/>
        </div></div>
      </Panel>
      <div className="pa-grid" data-cols="2">
        <FollowedPlayerChanges analysis={a} followed={followed} revision={result.revision} select={selectPlayer} browse={()=>{setPlayerScope("top");switchTab("players");}}/>
        <Panel title="自选股收盘速览" meta={`按当前自选匹配 ${a.date}`} actions={<button type="button" className="pa-link" onClick={()=>{setStockScope("watch");switchTab("stocks");}}>全部匹配 →</button>}>
          {digest.length?<div className="pa-facts">{digest.map(d=><button type="button" key={d.symbol} className="pa-fact" onClick={()=>selectStock(d.symbol)}>
            <span className="pa-fact-title"><StockName symbol={d.symbol}/></span><p>{d.text}</p></button>)}</div>:
            <p className="text-body text-3">{!watch.size?"自选股是空的。":!c.complete?"持仓明细不足，暂时匹配不了。":!a.stocks.some(s=>watch.has(s.symbol))?"自选股和选手持仓没有交集。":"有交集，今天没有值得提的变化。"}</p>}
        </Panel>
      </div>
    </div>:<Panel dense>
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-2">
        {search}
        {tab==="stocks"?<Tabs variant="chip" size="sm" label="股票范围" value={stockScope} onChange={v=>{setStockScope(v);setPage(0);}} options={Object.entries(stockScopes).map(([key,label])=>({key:key as StockScope,label}))}/>:
          <Tabs variant="chip" size="sm" label="选手范围" value={playerScope} onChange={v=>{setPlayerScope(v);setPage(0);}} options={Object.entries(playerScopes).map(([key,label])=>({key:key as PlayerScope,label,badge:key==="following"&&followed.size?followed.size:undefined}))}/>}
        {tab==="players"&&playerScope==="eligible"&&<div className="flex flex-wrap items-center gap-3 text-caption text-2">
          <label className="inline-flex items-center gap-1.5">近 20 日进前 10% 至少<select className="pa-input" value={minTopDays} onChange={e=>{setMinTopDays(Number(e.target.value));setPage(0);}}>{Array.from({length:21},(_,i)=><option key={i} value={i}>{i} 日</option>)}</select></label>
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={reportedOnly} onChange={e=>{setReportedOnly(e.target.checked);setPage(0);}}/>仅看近 20 日天天有报单</label></div>}
        <span className="ml-auto inline-flex"><InfoButton label="列表操作说明" align="end">J / K 上下切换，选中行在右侧展开详情。</InfoButton></span>
      </div>
      <div className="overflow-x-auto">
        {tab==="stocks"?<StockTable rows={slice(stocks)} sort={stockSort} onSort={(k,d)=>{setStockSort(s=>nextSort(s,k,d));setPage(0);}} selected={selectedStock?.symbol} open={selectStock} watch={watch}/>:
          <PlayerTable rows={slice(players)} sort={playerSort} onSort={(k,d)=>{setPlayerSort(s=>nextSort(s,k,d));setPage(0);}} selected={selectedPlayer?.id} open={selectPlayer} followed={followed}
            compare={compareIds} toggleCompare={toggleCompare}/>}
      </div>
      {!paged.length&&<p role="status" className="p-4 text-body text-3">{tab==="players"&&playerScope==="eligible"?"没有符合进榜天数和报单条件的选手。":tab==="players"&&playerScope==="following"?"还没有关注选手。打开选手详情点「关注」。":tab==="stocks"&&stockScope==="watch"?"自选股和选手持仓没有交集。":"没有符合条件的记录。"}</p>}
      {pager}
    </Panel>}
    <p className="mt-3 text-micro text-3">{contest.matchName} · {contest.divisionName} · 本地快照 v{result.revision} · {beijingText(result.importedAt)} 入库 · 统计只描述参赛样本，不构成买卖建议。</p>
    {members&&<MemberDialog label={members.label} ids={members.ids} names={byId} close={()=>setMembers(null)} select={id=>{setMembers(null);selectPlayer(id);}}/>}
  </section>{detail}
    {comparing && compareIds.length >= 2 && <dialog className="ps-comparison floating" aria-label="同期对比"
      ref={el => {if (el && !el.open) el.showModal();}} onCancel={() => setComparing(false)}
      onClick={e => { if (e.target === e.currentTarget) setComparing(false); }}>
      <div>
        <header><h3>同期对比 · {compareIds.length} 人</h3><button type="button" aria-label="关闭对比" className="pa-detail-close" onClick={() => setComparing(false)}><X size={16}/></button></header>
        <PlayerComparison ids={compareIds} names={byId} query={reference.toString()} remove={toggleCompare} inspect={(id,from,to)=>{setComparing(false);selectPlayer(id,[from,to]);}}/>
      </div>
    </dialog>}
  </div>;
}

/** 指标带里的「领先 / 落后」小字 */
function Spread({top,bottom}:{top:Metric;bottom:Metric}){
  return <span className="num">领先 {ratio(top.value)} · 落后 {ratio(bottom.value)}</span>;
}

function GroupCompare({a,size,open,byId}:{a:AnalysisResult["analysis"];size:number;open:(label:string,ids:string[])=>void;byId:Map<string,Player>}){
  const heads={all:"全组",top:"前 "+size+" 名",bottom:"后 "+size+" 名"};
  return <table className="pa-compare"><thead><tr><th>指标</th>{groupKeys.map(g=><th key={g}>{heads[g]}</th>)}</tr></thead><tbody>
    <tr><th scope="row" title="当天有收益、仓位或持仓可用的人数">有效报单 / 组内人数</th>{groupKeys.map(g=>{const grp=a.groups[g];const reported=disclosedIdsOf(grp,id=>byId.get(id)?.state);
      return <td key={g}><div className="pa-cell"><span className="pa-cell-v text-1">
        <button type="button" className="hover:underline" aria-label={groupLabels[g]+"有效报单名单"} onClick={()=>open(groupLabels[g]+" · 有效报单",reported)}>{reported.length}</button>
        <span className="text-3"> / </span>
        <button type="button" className="hover:underline" aria-label={groupLabels[g]+"组内名单"} onClick={()=>open(groupLabels[g]+" · 组内成员",grp.ids)}>{grp.ids.length}</button></span>
        <Track value={grp.ids.length?reported.length/grp.ids.length:null} lead={g==="top"}/></div></td>;})}</tr>
    {metricRows.map(m=>{const signed=m.key==="dayReturn";const values=groupKeys.map(g=>a.groups[g][m.key].value);
      const scale=signed?Math.max(0.0001,...values.map(v=>Math.abs(v??0))):1;
      return <tr key={m.key}><th scope="row" title={m.hint}>{m.label}</th>{groupKeys.map(g=>{const v=a.groups[g][m.key];
        return <td key={g}><button type="button" className="pa-cell" onClick={()=>open(groupLabels[g]+" · "+m.label,v.ids)}>
          <span className={"pa-cell-v "+(signed?signClass(v.value):"text-1")}>{ratio(v.value)}</span>
          <Track value={v.value==null?null:signed?v.value/scale:v.value} lead={g==="top"} center={signed}/>
          <span className="pa-cell-n num">{v.numerator===null?"":v.numerator+" / "}{v.denominator} 人</span></button></td>;})}</tr>;})}
  </tbody></table>;
}

function Track({value,lead,center}:{value:number|null;lead?:boolean;center?:boolean}){
  const v=value==null?0:Math.max(-1,Math.min(1,value));
  const width=center?Math.abs(v)*50:Math.max(0,v)*100;
  return <span className="pa-track" aria-hidden="true" data-tone={lead?"lead":undefined} data-center={center?"":undefined} data-neg={center&&v<0?"":undefined}><i style={{width:width+"%"}}/></span>;
}

function LeaderPicks({stocks,open,complete}:{stocks:Stock[];open:(s:string)=>void;complete:number}){
  const picks=useMemo(()=>stocks.filter(s=>s.top.holders.length>0&&s.preference!=null).sort((x,y)=>(y.preference??0)-(x.preference??0)||y.top.holders.length-x.top.holders.length).slice(0,8),[stocks]);
  if(!picks.length)return <p className="text-body text-3">{complete?"领先组今天没有可读的共同持仓。":"持仓明细不足，暂时算不出领先组偏好。"}</p>;
  const max=Math.max(...picks.map(s=>Math.max(holdRate(s.top)??0,holdRate(s.all)??0)),0.0001);
  return <div><div className="pa-pick-head"><span>股票</span><span>领先组 ▬ / 全组 ▭ 持有率</span><span>偏好差</span><span>净增</span></div>
    <div className="pa-picks">{picks.map(s=>{const top=holdRate(s.top),all=holdRate(s.all);
      return <button type="button" key={s.symbol} className="pa-pick" onClick={()=>open(s.symbol)} aria-label={stockTitle(s.symbol)+" 领先组 "+s.top.holders.length+" 人持有"}>
        <span className="pa-pick-name"><StockName symbol={s.symbol}/></span>
        <span className="pa-pick-bars"><span className="pa-cap num">{s.top.holders.length}/{s.top.denominator} · {ratio(top)}　全组 {ratio(all)}</span>
          <Track value={(top??0)/max} lead/><Track value={(all??0)/max}/></span>
        <span className="pa-pick-num text-1">{pp(s.preference)}<small className="text-3"> pp</small></span>
        <span className="pa-pick-num text-2">{signedInt(s.all.net)}</span></button>;})}</div></div>;
}

function Bins({kind,data,open}:{kind:"exposureBins"|"returnBins";data:Group;open:(label:string,ids:string[])=>void}){
  const buckets=data[kind], labels=kind==="exposureBins"?exposureLabels:returnLabels;
  return <PlayerDistribution title={kind==="exposureBins"?"收盘仓位分布":"当日盈亏分布"} population={data.ids.length}
    rows={buckets.map((b,i)=>({label:labels[i]??b.label,count:b.ids.length}))}
    onSelect={i=>open(labels[i]??buckets[i]!.label,buckets[i]!.ids)}/>;
}

function Head({label,k,sort,onSort,right,first,title}:{label:string;k:string;sort:SortState|null;onSort:(k:string,d?:SortDir)=>void;right?:boolean;first?:SortDir;title?:string}){
  return <SortTh label={label} k={k} sort={sort} onSort={onSort} right={right} firstDir={first} className={right?"r":undefined} title={title}/>;
}

function StockTable({rows,sort,onSort,selected,open,watch}:{rows:Stock[];sort:SortState|null;onSort:(k:string,d?:SortDir)=>void;selected?:string;open:(s:string)=>void;watch:Set<string>}){
  // 条形按本页三列里的最高持有率缩放，持有率普遍只有一两成时也看得出高低
  const max=Math.max(0.0001,...rows.flatMap(s=>groupKeys.map(g=>holdRate(s[g])??0)));
  return <table className="pa-table"><thead><tr>
    <Head label="股票" k="symbol" sort={sort} onSort={onSort} first="asc"/>
    <Head label="全组持有率" k="all" sort={sort} onSort={onSort} right/>
    <Head label="领先组持有率" k="top" sort={sort} onSort={onSort} right/>
    <Head label="落后组持有率" k="bottom" sort={sort} onSort={onSort} right/>
    <Head label="偏好差（百分点）" k="preference" sort={sort} onSort={onSort} right title="按领先组与全组持有率之差排序"/>
    <th className="r" data-wide="">全组新增 / 退出</th>
    <Head label="净增" k="net" sort={sort} onSort={onSort} right/>
  </tr></thead><tbody>{rows.map(s=><tr key={s.symbol} data-row="" aria-selected={selected===s.symbol} onClick={()=>open(s.symbol)}>
    <td><button type="button" className="text-left text-1" onClick={e=>{e.stopPropagation();open(s.symbol);}}><StockName symbol={s.symbol}/></button>{watch.has(s.symbol)&&<span className="pa-tag ml-2">自选</span>}</td>
    {groupKeys.map(g=><td key={g} className="r"><Rate h={s[g]} lead={g==="top"} max={max}/></td>)}
    <td className="r num text-1">{pp(s.preference)}</td>
    <td className="r num muted" data-wide="">{s.all.comparable?s.all.added.length+" / "+s.all.exited.length:"—"}</td>
    <td className="r num">{signedInt(s.all.net)}</td></tr>)}</tbody></table>;
}
function Rate({h,lead,max}:{h:Stock["all"];lead?:boolean;max:number}){
  const r=holdRate(h);
  return <span className="pa-rate" title={h.holders.length+" / "+h.denominator+" 人"}><Track value={r==null?null:r/max} lead={lead}/><span className="num">{ratio(r)}</span><span className="sr-only">（{h.holders.length}/{h.denominator}）</span></span>;
}

function PlayerTable({rows,sort,onSort,selected,open,followed,compare,toggleCompare}:{rows:Player[];sort:SortState|null;onSort:(k:string,d?:SortDir)=>void;selected?:string;open:(id:string)=>void;followed:Set<string>;compare:string[];toggleCompare:(id:string)=>void}){
  return <table className="pa-table"><thead><tr>
    <Head label="名次" k="rank" sort={sort} onSort={onSort} right first="asc"/>
    <Head label="选手" k="name" sort={sort} onSort={onSort} first="asc"/>
    <th>报单</th>
    <Head label="当日收益" k="dayReturn" sort={sort} onSort={onSort} right/>
    <Head label="累计收益" k="totalReturn" sort={sort} onSort={onSort} right/>
    <Head label="仓位" k="exposure" sort={sort} onSort={onSort} right/>
    <th data-wide="">迁移</th>
    <Head label="近20日前10%" k="topDays" sort={sort} onSort={onSort} right/>
    <Head label="有报单" k="disclosedDays" sort={sort} onSort={onSort} right/>
    <Head label="最大回撤" k="drawdown" sort={sort} onSort={onSort} right first="asc"/>
  </tr></thead><tbody>{rows.map(p=><tr key={p.id} data-row="" aria-selected={selected===p.id} onClick={()=>open(p.id)}>
    <td className="r num muted">{p.rank??"—"}</td>
    <td><label className="ps-check" onClick={e=>e.stopPropagation()}>
      <input type="checkbox" aria-label={"同期对比 "+p.name} checked={compare.includes(p.id)}
        disabled={!compare.includes(p.id)&&compare.length>=3} onChange={()=>toggleCompare(p.id)}/></label>
      <button type="button" className="inline-flex items-center gap-1.5 text-left text-1" onClick={e=>{e.stopPropagation();open(p.id);}}>
      {followed.has(p.id)&&<span className="pa-star" data-on="" aria-label="已关注"><Star fill="currentColor"/></span>}{p.name}</button></td>
    <td className="muted">{reportLabels[p.state]}</td>
    <td className={"r num "+signClass(p.dayReturn)}>{ratio(p.dayReturn)}</td>
    <td className={"r num "+signClass(p.totalReturn)}>{ratio(p.totalReturn)}</td>
    <td className="r num" title={holdingsLabels[p.holdingsState]}>{ratio(p.exposure)}</td>
    <td data-wide="">{p.migration?<span className="pa-tag" data-tone={p.migration==="new"?"up":undefined}>{migrationLabels[p.migration]}</span>:<span className="muted">—</span>}</td>
    <td className="r num">{p.topDays}<span className="muted"> / {p.rankDays} 日</span></td>
    <td className="r num muted">{disclosedDaysOf(p)} / {p.windowDays} 日</td>
    <td className="r num">{ratio(p.drawdown)}</td>
  </tr>)}</tbody></table>;
}

