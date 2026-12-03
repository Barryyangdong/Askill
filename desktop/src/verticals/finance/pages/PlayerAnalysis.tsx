import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { ChevronDown, ChevronLeft, ChevronRight, Database, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import "../components/playerAnalysis.css";
import { Panel } from "../components/ui/Panel";
import { Tabs } from "../components/ui/Tabs";
import { DataState } from "../components/ui/DataState";
import { PlayerEnrollment } from "../components/PlayerEnrollment";
import { PlayerSync } from "../components/PlayerSync";
import { PlayerBrowserReceive } from "../components/PlayerBrowserReceive";
import { activeMembership, type PlayerMembership } from "../lib/playerEnrollment";
import { PlayerImport } from "../components/PlayerImport";
import { PlayerResults } from "../components/PlayerResults";
import { backend } from "../lib/backend";
import { dayLabel, type Contest, type AnalysisResult } from "../lib/playerAnalysis";
import { storageGet, storageSet } from "../lib/storage";
import { listPlayerTableDrafts } from "../lib/playerTableDrafts";
import { usePrivacyMode } from "../hooks/usePrivacyMode";
import { isImeComposing } from "../../../core/lib/hotkeys";

const lastScope="player-analysis-last-scope";
type DrawerTab="sync"|"import"|"account";
type Scope={membership:PlayerMembership|null;matches:Contest[]};

/**
 * 选手：淘股吧实盘比赛的盘后看板。
 * 页面只放分析；同步、导入、参赛核验收进右侧「数据」抽屉（抽屉关着也保持挂载，后台同步完成会刷新看板）。
 * 没有可看的快照时显示起步页：粘贴链接采集 → 核验本人报名 → 每天盘后同步。
 */
export function PlayerAnalysis(){
  const [,setParams]=useSearchParams();
  const receipt=/^#contest-receive=([a-f0-9-]{36})$/.exec(useLocation().hash)?.[1];
  const [scope,setScope]=useState<Scope|null>(null);
  const [checking,setChecking]=useState(false);
  const [epoch,setEpoch]=useState(0);
  const [scopeError,setScopeError]=useState("");
  const [bindError,setBindError]=useState("");
  const [drawer,setDrawer]=useState<DrawerTab|null>(null);
  const {on:privateMode}=usePrivacyMode();
  const member=scope?.membership??null;
  const active=activeMembership(member)&&!checking;
  const matches=active&&scope&&member?scope.matches.filter(m=>member.matches.some(allowed=>allowed.matchId===m.matchId)):[];
  const hasSnapshots=matches.length>0;
  function refresh(){setScope(null);setScopeError("");setEpoch(v=>v+1);}
  useEffect(()=>{
    if(privateMode||checking)return;
    const ctl=new AbortController();
    let sequence=0;
    function readScope(){const request=++sequence;backend.playerAnalysis<Scope>(new URLSearchParams(),ctl.signal)
      .then(value=>{if(!ctl.signal.aborted&&sequence===request){setScopeError("");setScope(value);}})
      .catch(e=>{if(!ctl.signal.aborted&&sequence===request){setScope(null);const message=e instanceof Error?e.message:"无法读取绑定状态";setScopeError(/没有这个视图[:：]\s*player_analysis/.test(message)?"本机后端还在运行旧版本。请重新启动短线王后重新读取。":message);}});}
    readScope();
    const onVisible=()=>{if(document.visibilityState==="visible")readScope();};
    document.addEventListener("visibilitychange",onVisible);
    return ()=>{ctl.abort();document.removeEventListener("visibilitychange",onVisible);};
  },[epoch,privateMode,checking]);
  useEffect(()=>{
    if(privateMode||!member||member.expired)return;
    const expires=Date.parse(member.expiresAt);
    if(!Number.isFinite(expires))return;
    // setTimeout 超过 2^31-1 毫秒会立刻触发，这里封顶
    const timer=window.setTimeout(refresh,Math.min(2**31-1,Math.max(0,expires-Date.now()+1)));
    return ()=>window.clearTimeout(timer);
  },[member,privateMode]);
  useEffect(()=>{
    if(!drawer)return;
    const onKey=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!isImeComposing(e)&&!document.querySelector("dialog[open]"))setDrawer(null);};
    window.addEventListener("keydown",onKey);return ()=>window.removeEventListener("keydown",onKey);
  },[drawer]);

  if(privateMode)return <main className="pa-page"><Header title="选手"/><Panel><p className="text-body text-2">隐私模式开着。关掉后再看选手和持仓（按 . 切换）。</p></Panel></main>;

  const reverify=member?.expired&&<div className="flex flex-wrap items-center gap-3 rounded bg-layer px-3 py-2 text-body">
    <span className="text-2">参赛核验已到期（每次核验管 10 分钟），本地快照先收起来了。</span>
    <button type="button" className="pa-btn" data-primary="" disabled={checking} onClick={async()=>{
      setChecking(true);setBindError("");
      try{await backend.playerAnalysisAction({action:"bindProfile",userId:member.userId});}
      catch(e){setBindError(e instanceof Error?e.message:"暂时无法核验参赛记录");}
      finally{setChecking(false);refresh();}
    }}>{checking?"正在核验…":"重新核验，打开看板"}</button></div>;
  const alerts=<>
    {receipt&&<PlayerBrowserReceive key={receipt} nonce={receipt} membership={member} onSaved={saved=>{
      setParams({matchId:saved.matchId,divisionId:saved.divisionId,date:saved.date,revision:String(saved.revision)},{replace:true});refresh();
    }}/>}
    {bindError&&<p role="alert" className="text-body text-error">{bindError}</p>}
    {scopeError&&<DataState error={scopeError} errorTitle="没读到参赛状态" onRetry={refresh}/>}
    {reverify}
  </>;

  // 数据抽屉：三块内容常驻，抽屉只控制显隐
  const drawerBody=<DataDrawer open={drawer} setOpen={setDrawer} member={member} active={active}>
    {{
      sync:<PlayerSync onChanged={()=>setEpoch(v=>v+1)} membership={member} flat/>,
      import:active&&member?<PlayerImport membership={member} onImported={saved=>{setDrawer(null);setParams({matchId:saved.matchId,divisionId:saved.divisionId,date:saved.date,revision:String(saved.revision)});setEpoch(v=>v+1);}}/>:
        <p className="text-body text-3">手动导入要先核验本人参赛记录。</p>,
      account:scope?<PlayerEnrollment key={member?.userId??"new"} membership={member} onMatch={id=>setParams({matchId:id})} onChecking={value=>{setChecking(value);if(value)setBindError("");}} onVerified={error=>{setBindError(error??"");refresh();}}/>:
        <DataState loading skeleton="text" rows={2}/>,
    }}
  </DataDrawer>;

  if(hasSnapshots&&member)return <main className="pa-page">
    <ParticipantWorkspace key={member.userId} membership={member} matches={matches} epoch={epoch} onRefresh={()=>setEpoch(v=>v+1)} openDrawer={setDrawer} alerts={alerts}/>
    {drawerBody}
  </main>;

  return <main className="pa-page">
    <Header title="选手" actions={scope&&<button type="button" className="pa-btn" onClick={()=>setDrawer("account")}><Database/>数据与账号</button>}/>
    <div className="grid gap-2">{alerts}
      {!scope&&!scopeError?<DataState loading skeleton="table" rows={4}/>:
      <Onboarding member={member} active={active}
        sync={drawer?null:<PlayerSync onChanged={()=>setEpoch(v=>v+1)} membership={member}/>}
        enrollment={drawer||!scope?null:<PlayerEnrollment key={member?.userId??"new"} membership={member} onMatch={id=>setParams({matchId:id})} onChecking={value=>{setChecking(value);if(value)setBindError("");}} onVerified={error=>{setBindError(error??"");refresh();}}/>}
        openImport={()=>setDrawer("import")}/>}
    </div>
    {drawer&&drawerBody}
  </main>;
}

function Header({title,kicker="淘股吧实盘比赛 · 盘后复盘",actions,children}:{title:ReactNode;kicker?:string;actions?:ReactNode;children?:ReactNode}){
  return <header className="pa-head"><div className="pa-identity"><p className="pa-kicker">{kicker}</p>{typeof title==="string"?<h1 className="pa-contest-static">{title}</h1>:<><h1 className="sr-only">选手</h1>{title}</>}</div>
    {children}{actions&&<div className="flex flex-wrap items-center gap-2">{actions}</div>}</header>;
}

function Onboarding({member,active,sync,enrollment,openImport}:{member:PlayerMembership|null;active:boolean;sync:ReactNode;enrollment:ReactNode;openImport:()=>void}){
  const steps=[
    {title:"粘贴比赛链接，登录采集",text:"在弹出的窗口登录淘股吧，读取全场累计榜。没报名也能看官网可见榜单。",done:false},
    {title:"核验本人报名",text:"填本人淘股吧主页。核验到同场报名后，解锁持仓对照、关注和历史补采。",done:active},
    {title:"每天盘后同步",text:"立即同步或定时同步。看板按交易日留版本，旧版本随时回看。",done:false},
  ];
  return <div className="pa-start">
    <div className="grid content-start gap-2">
      <Panel title="从一场比赛开始">
        <ol className="pa-steps">{steps.map((s,i)=><li key={s.title} className="pa-step" data-done={s.done?"":undefined}><b>{s.done?"✓":"0"+(i+1)}</b><strong>{s.title}</strong><p>{s.text}</p></li>)}</ol>
        {active&&member&&<p className="mt-3 text-body text-2">已核验账号 {member.userId}，参赛 {member.matches.map(m=>m.name).join("、")}。本地还没有快照：在右侧采集，或 <button type="button" className="pa-link underline" onClick={openImport}>手动导入</button>。</p>}
      </Panel>
      {sync}
    </div>
    {enrollment}
  </div>;
}

function DataDrawer({open,setOpen,member,active,children}:{open:DrawerTab|null;setOpen:(t:DrawerTab|null)=>void;member:PlayerMembership|null;active:boolean;children:Record<DrawerTab,ReactNode>}){
  const tab=open??"sync";
  return <>
    <div className="pa-drawer-scrim" hidden={!open} onClick={()=>setOpen(null)}/>
    <aside className="pa-drawer" hidden={!open} aria-label="数据与账号" role="dialog" aria-modal={open?"true":undefined}>
      <div className="pa-drawer-head"><h2>数据与账号</h2>
        {member&&<span className="text-caption text-3">账号 {member.userId}{active?"":" · 待核验"}</span>}
        <button type="button" className="pa-detail-close" onClick={()=>setOpen(null)} aria-label="关闭"><X size={15}/></button></div>
      <div className="border-b border-line px-4"><Tabs variant="nav" label="数据分类" value={tab} onChange={t=>setOpen(t)} options={[
        {key:"sync",label:"同步与补采"},{key:"import",label:"手动导入"},{key:"account",label:"参赛资格"}]}/></div>
      <div className="pa-drawer-body">
        {(["sync","import","account"] as const).map(k=><div key={k} hidden={tab!==k}>{children[k]}</div>)}
      </div>
    </aside>
  </>;
}

function ParticipantWorkspace({membership,matches,onRefresh,openDrawer,epoch,alerts}:{membership:PlayerMembership;matches:Contest[];onRefresh:()=>void;openDrawer:(t:DrawerTab)=>void;epoch:number;alerts:ReactNode}){
  const [params,setParams]=useSearchParams();
  const [record,setRecord]=useState<{key:string;data:AnalysisResult}|null>(null);
  const [error,setError]=useState("");
  const [reload,setReload]=useState(0);
  const [message,setMessage]=useState("");
  const matchId=params.get("matchId")||"", divisionId=params.get("divisionId")||"";
  const [remembered]=useState(()=>storageGet(lastScope+membership.userId));
  const [resume]=useState(()=>new URLSearchParams(storageGet("player-analysis-last-review-"+membership.userId)??""));
  const pick=matches.find(m=>m.matchId===matchId&&(!divisionId||m.divisionId===divisionId))||
    (!matchId?(matches.find(m=>JSON.stringify([m.matchId,m.divisionId])===remembered)||matches[0]):undefined);
  const date=params.get("date")||pick?.dates[0]||"";
  const firstDay=Boolean(pick&&date===pick.dates.at(-1));
  const basis=params.get("rankBasis")==="today"||(!params.has("rankBasis")&&firstDay)?"today":"previous";
  const pct=params.get("groupPct");const size=pct||params.get("groupSize")||"20";
  const query=pick&&date?new URLSearchParams({expectedUserId:membership.userId,matchId:pick.matchId,divisionId:pick.divisionId,date,rankBasis:basis,[pct?"groupPct":"groupSize"]:size}):null;
  if(params.get("revision"))query?.set("revision",params.get("revision")!);
  if(params.get("asOf"))query?.set("asOf",params.get("asOf")!);
  const key=query?.toString()||"";
  const result=record?.key===key?record.data:null;
  function update(changes:Record<string,string|null>){
    setParams(prev=>{const next=new URLSearchParams(prev);for(const [k,v] of Object.entries(changes)){if(v)next.set(k,v);else next.delete(k);}return next;});
  }
  useEffect(()=>{if(!key)return;const ctl=new AbortController();setError("");
    backend.playerAnalysis<AnalysisResult>(new URLSearchParams(key),ctl.signal).then(data=>{if(!ctl.signal.aborted)setRecord({key,data});})
      .catch(e=>{if(!ctl.signal.aborted){setRecord(null);setError(String(e.message||e));}});return ()=>ctl.abort();
  },[key,reload,epoch]);
  useEffect(()=>{if(pick)storageSet(lastScope+membership.userId,JSON.stringify([pick.matchId,pick.divisionId]));},[pick]);
  useEffect(()=>{
    if(!pick||!result||!params.size)return;
    const saved=new URLSearchParams({matchId:pick.matchId,divisionId:pick.divisionId,date,rankBasis:basis});
    for(const field of ["tab","groupSize","groupPct","revision","asOf"])if(params.has(field))saved.set(field,params.get(field)!);
    storageSet("player-analysis-last-review-"+membership.userId,saved.toString());
  },[pick,result,params,date,basis,membership.userId]);
  // [ / ] 切换交易日（和全站交易日条一致）
  const dates=pick?.dates??[];
  const index=dates.indexOf(date);
  function goDay(offset:number){const next=dates[index+offset];if(next)update({date:next,revision:null,asOf:null,player:null,symbol:null});}
  useEffect(()=>{
    function onKey(e:KeyboardEvent){
      const target=e.target as HTMLElement|null;
      if(e.metaKey||e.ctrlKey||e.altKey||isImeComposing(e)||target?.closest("input,textarea,select,[contenteditable=true],dialog"))return;
      if(e.key==="["){e.preventDefault();e.stopPropagation();goDay(1);}
      if(e.key==="]"){e.preventDefault();e.stopPropagation();goDay(-1);}
    }
    window.addEventListener("keydown",onKey,true);return ()=>window.removeEventListener("keydown",onKey,true);
  });
  const canResume=!params.size&&matches.some(m=>m.matchId===resume.get("matchId")&&m.divisionId===resume.get("divisionId")&&m.dates.includes(resume.get("date")??""));
  const drafts=listPlayerTableDrafts(membership, pick?.matchId??(matchId||undefined));
  const latest=index===0;
  const status=result?<span className="pa-status" title={"本地快照 v"+result.revision+"，"+new Date(result.importedAt).toLocaleString("zh-CN")+" 入库"}>
    <i className="pa-dot" data-tone={latest&&!params.get("revision")?"live":"warn"} aria-hidden="true"/>
    <span className="num">v{result.revision} · {new Date(result.importedAt).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"})} 入库</span>
    {!latest&&<span className="text-3">· 历史日</span>}
  </span>:null;

  const contestPicker=<div className="pa-contest">
    <select aria-label="比赛与赛组" value={pick?matches.indexOf(pick):""} onChange={e=>{const m=matches[Number(e.target.value)];if(m){setMessage("");setParams({matchId:m.matchId,divisionId:m.divisionId});}}}>
      {!pick&&<option value="">选择比赛</option>}{matches.map((m,i)=><option key={m.matchId+"|"+m.divisionId} value={i}>{m.matchName} · {m.divisionName}</option>)}</select>
    <ChevronDown size={16}/></div>;

  return <>
    <Header title={contestPicker} kicker={"选手 · "+(pick?pick.divisionName+" · "+pick.dates.length+" 个交易日有快照":"淘股吧实盘比赛")}
      actions={<>
        {canResume&&<button type="button" className="pa-btn" onClick={()=>setParams(resume)}>继续上次 · {resume.get("date")}</button>}
        {pick&&<Caliber basis={basis} pct={pct} size={size} result={result} revision={params.get("revision")||""} update={update}/>}
        <button type="button" className="pa-btn" onClick={onRefresh} title="重读本地数据" aria-label="重读本地数据"><RefreshCw/></button>
        <button type="button" className="pa-btn" onClick={()=>openDrawer("sync")}><Database/>数据{drafts.length?` · ${drafts.length} 份草稿`:""}</button>
      </>}>
      {pick&&<div className="pa-day" role="group" aria-label="交易日">
        <button type="button" onClick={()=>goDay(1)} disabled={index<0||index>=dates.length-1} aria-label="前一交易日" title="前一交易日 ["><ChevronLeft size={15}/></button>
        <select aria-label="交易日" value={date} onChange={e=>update({date:e.target.value,revision:null,asOf:null,player:null,symbol:null})}>{dates.map(d=><option key={d} value={d}>{dayLabel(d)}</option>)}</select>
        <button type="button" onClick={()=>goDay(-1)} disabled={index<=0} aria-label="后一交易日" title="后一交易日 ]"><ChevronRight size={15}/></button>
      </div>}
      {status}
    </Header>
    <div className="grid gap-2">
      {alerts}
      {message&&<p role="status" className="text-caption text-2">{message}</p>}
      {pick&&firstDay&&!params.has("rankBasis")&&<p className="pa-note">本地只有这一天的快照，先按 {date} 当天榜单分组。<button type="button" className="pa-link underline" onClick={()=>openDrawer("sync")}>补采前几个交易日</button> 之后才能看排名迁移和持仓进出。</p>}
      {error?<DataState error={error} errorTitle="没读到这一天的数据" onRetry={()=>setReload(v=>v+1)}/>:
        !result||!pick?<DataState loading skeleton="table" rows={6} source="本地赛事库"/>:
        <PlayerResults key={key} result={result} contest={pick} query={key} onReload={()=>setReload(v=>v+1)}/>}
    </div>
  </>;
}

/** 分析口径：分组依据、前后范围、数据版本。平时收起，只在按钮上写当前值。 */
function Caliber({basis,pct,size,result,revision,update}:{basis:string;pct:string|null;size:string;result:AnalysisResult|null;revision:string;update:(c:Record<string,string|null>)=>void}){
  return <details className="pa-pop">
    <summary className="pa-btn cursor-pointer"><SlidersHorizontal/>{basis==="today"?"当日榜":"前一日榜"} · 前后 {size}{pct?"%":" 名"}{revision?" · v"+revision:""}</summary>
    <div className="pa-pop-body">
      <label className="pa-field">按哪天的累计收益榜分组
        <select className="pa-input" value={basis} onChange={e=>update({rankBasis:e.target.value})}><option value="previous">上一交易日（看这批人今天怎么做）</option><option value="today">所选交易日（看今天的领先者拿什么）</option></select></label>
      <div className="grid grid-cols-2 gap-2">
        <label className="pa-field">前后组范围
          <select className="pa-input" value={pct?"pct":"count"} onChange={e=>update(e.target.value==="pct"?{groupPct:"10",groupSize:null}:{groupSize:"20",groupPct:null})}><option value="count">前后 N 名</option><option value="pct">前后百分比</option></select></label>
        <label className="pa-field">{pct?"每组百分比（%）":"每组人数"}
          <input key={(pct?"p":"n")+size} type="number" min={1} max={pct?50:10000} defaultValue={size} className="pa-input" onBlur={e=>{const v=Number(e.target.value);if(Number.isSafeInteger(v)&&v>0&&v<=(pct?50:10000)&&v!==Number(size))update({[pct?"groupPct":"groupSize"]:String(v)});else e.target.value=size;}} onKeyDown={e=>{if(e.key==="Enter"&&!isImeComposing(e))e.currentTarget.blur();}}/></label>
      </div>
      {result&&<label className="pa-field">数据版本
        <select className="pa-input" value={revision} onChange={e=>update({revision:e.target.value,asOf:null})}><option value="">最新（v{result.versions[0]?.revision??result.revision}）</option>{result.versions.map(v=><option key={v.revision} value={v.revision}>v{v.revision} · {v.importedAt.slice(0,10)}</option>)}</select></label>}
      <p className="text-micro text-3">名额在排名日确定，当天缺报也保留名额；前后组互斥，百分比向上取整。</p>
    </div>
  </details>;
}

