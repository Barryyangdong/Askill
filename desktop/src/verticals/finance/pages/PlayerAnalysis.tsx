import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "../lib/query/keys";
import { ChevronDown, ChevronLeft, ChevronRight, Database, History, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import "../components/playerAnalysis.css";
import { Panel } from "../components/ui/Panel";
import { PageHeader } from "../components/ui/PageHeader";
import { Button } from "../components/ui/Button";
import { IconButton } from "../components/ui/IconButton";
import { InfoButton } from "../components/ui/InfoButton";
import { StatusChip } from "../components/ui/StatusChip";
import { ToolbarGroup } from "../components/ui/Toolbar";
import { Tabs } from "../components/ui/Tabs";
import { DataState } from "../components/ui/DataState";
import { PlayerEnrollment } from "../components/PlayerEnrollment";
import { PlayerSync, type SyncStatus } from "../components/PlayerSync";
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
import { beijingText } from "../../../core/lib/beijingTime.ts";

const lastScope="player-analysis-last-scope";
type DrawerTab="sync"|"import"|"account";
type Scope={membership:PlayerMembership|null;matches:Contest[]};
const SCOPE_KEY=queryKeys.own.any("player-scope");

/**
 * 选手：淘股吧实盘比赛的盘后看板。
 * 页面只放分析；同步、导入、参赛核验收进右侧「数据」抽屉（抽屉关着也保持挂载，后台同步完成会刷新看板）。
 * 没有可看的快照时显示起步页：粘贴链接采集 → 核验本人报名 → 每天盘后同步。
 */
export function PlayerAnalysis(){
  const [,setParams]=useSearchParams();
  const receipt=/^#contest-receive=([a-f0-9-]{36})$/.exec(useLocation().hash)?.[1];
  // 参赛状态和看板都是个人数据：走查询层（own），只在内存，不进浏览器存储；再进来先摆上次的
  const client=useQueryClient();
  const [checking,setChecking]=useState(false);
  // scopeEpoch 只重读参赛状态；dataEpoch 让看板重读分析（同步入库、导入、手动刷新）
  const [scopeEpoch,setScopeEpoch]=useState(0);
  const [dataEpoch,setDataEpoch]=useState(0);

  const [bindError,setBindError]=useState("");
  const [drawer,setDrawer]=useState<DrawerTab|null>(null);
  const [sync,setSync]=useState<SyncStatus|null>(null);
  const [poke,setPoke]=useState(0);
  // 核验到期后自动重新核验一次（每个 checkedAt 只自动试一次，失败再让用户手动点）
  const [renewing,setRenewing]=useState(false);
  const autoTried=useRef("");
  const lastMatches=useRef<Contest[]>([]);
  const {on:privateMode}=usePrivacyMode();
  const scopeRead=useQuery({queryKey:SCOPE_KEY,enabled:!privateMode&&!checking,retry:false,staleTime:0,refetchOnWindowFocus:true,
    queryFn:({signal})=>backend.playerAnalysis<Scope>(new URLSearchParams(),signal).catch(e=>{
      const message=e instanceof Error?e.message:"无法读取绑定状态";
      throw new Error(/没有这个视图[:：]\s*player_analysis/.test(message)?"本机后端还在运行旧版本。请重新启动短线王后重新读取。":message);
    })});
  const {refetch:refetchScope}=scopeRead;
  const seenScopeEpoch=useRef(scopeEpoch);
  useEffect(()=>{if(seenScopeEpoch.current!==scopeEpoch){seenScopeEpoch.current=scopeEpoch;void refetchScope();}},[scopeEpoch,refetchScope]);
  const scope:Scope|null=scopeRead.isError?null:scopeRead.data??null;
  const scopeError=scopeRead.isError?scopeRead.error.message:"";
  const member=scope?.membership??null;
  const active=activeMembership(member)&&!checking;
  const pendingRenewal=Boolean(member?.expired&&member.matches.length&&(renewing||autoTried.current!==member.checkedAt));
  const fresh=active&&scope&&member?scope.matches.filter(m=>member.matches.some(allowed=>allowed.matchId===m.matchId)):[];
  if(fresh.length)lastMatches.current=fresh;
  // 自动续核验的一两秒里看板不收起，沿用刚才的赛事列表
  const matches=fresh.length?fresh:pendingRenewal&&!checking?lastMatches.current:[];
  const hasSnapshots=matches.length>0;
  function refresh(){void client.resetQueries({queryKey:SCOPE_KEY,exact:true});setScopeEpoch(v=>v+1);setDataEpoch(v=>v+1);}
  useEffect(()=>{
    if(privateMode||!member||member.expired)return;
    const expires=Date.parse(member.expiresAt);
    if(!Number.isFinite(expires))return;
    // 到点只重读参赛状态，不清空页面；setTimeout 超过 2^31-1 毫秒会立刻触发，这里封顶
    const timer=window.setTimeout(()=>setScopeEpoch(v=>v+1),Math.min(2**31-1,Math.max(0,expires-Date.now()+1)));
    return ()=>window.clearTimeout(timer);
  },[member,privateMode]);
  async function renew(userId:string){
    setRenewing(true);setBindError("");
    try{await backend.playerAnalysisAction({action:"bindProfile",userId});}
    catch(e){setBindError((e instanceof Error?e.message:"暂时无法核验参赛记录")+" 本地快照先收起来了，可以稍后重新核验。");}
    finally{setRenewing(false);setScopeEpoch(v=>v+1);}
  }
  useEffect(()=>{
    if(privateMode||checking||renewing||!member?.expired||!member.matches.length||autoTried.current===member.checkedAt)return;
    if(document.visibilityState!=="visible")return;
    autoTried.current=member.checkedAt;
    void renew(member.userId);
  });
  useEffect(()=>{
    if(!drawer)return;
    const onKey=(e:KeyboardEvent)=>{if(e.key==="Escape"&&!isImeComposing(e)&&!document.querySelector("dialog[open]"))setDrawer(null);};
    window.addEventListener("keydown",onKey);return ()=>window.removeEventListener("keydown",onKey);
  },[drawer]);

  if(privateMode)return <main className="pa-page"><PageHeader title="选手" info={<PageInfo/>}/><Panel><p className="text-body text-2">隐私模式开着。关掉后再看选手和持仓（按 . 切换）。</p></Panel></main>;

  const reverify=member?.expired&&!pendingRenewal&&<div className="flex flex-wrap items-center gap-3 rounded bg-layer px-3 py-2 text-body">
    <span className="text-2">参赛核验已到期，本地快照先收起来了。</span>
    <Button variant="primary" size="sm" loading={renewing} onClick={()=>void renew(member.userId)}>{renewing?"正在核验…":"重新核验，打开看板"}</Button></div>;
  const alerts=<>
    {receipt&&<PlayerBrowserReceive key={receipt} nonce={receipt} membership={member} onSaved={saved=>{
      setParams({matchId:saved.matchId,divisionId:saved.divisionId,date:saved.date,revision:String(saved.revision)},{replace:true});refresh();
    }}/>}
    {bindError&&<p role="alert" className="text-body text-error">{bindError}</p>}
    {scopeError&&<DataState error={scopeError} errorTitle="没读到参赛状态" onRetry={refresh}/>}
    {reverify}
  </>;
  const synced=()=>{setScopeEpoch(v=>v+1);setDataEpoch(v=>v+1);};

  // 数据抽屉：三块内容常驻，抽屉只控制显隐
  const drawerBody=<DataDrawer open={drawer} setOpen={setDrawer} member={member} active={active}>
    {{
      sync:<PlayerSync onChanged={synced} membership={member} flat onStatus={setSync} poke={poke}/>,
      import:active&&member?<PlayerImport membership={member} onImported={saved=>{setDrawer(null);setParams({matchId:saved.matchId,divisionId:saved.divisionId,date:saved.date,revision:String(saved.revision)});synced();}}/>:
        <p className="text-body text-3">手动导入要先核验本人参赛记录。</p>,
      account:scope?<PlayerEnrollment key={member?.userId??"new"} membership={member} onMatch={id=>setParams({matchId:id})} onChecking={value=>{setChecking(value);if(value)setBindError("");}} onVerified={error=>{setBindError(error??"");refresh();}}/>:
        <DataState loading skeleton="text" rows={2}/>,
    }}
  </DataDrawer>;

  if(hasSnapshots&&member)return <main className="pa-page">
    <ParticipantWorkspace key={member.userId} membership={member} matches={matches} epoch={dataEpoch} openDrawer={setDrawer} alerts={alerts}
      sync={sync} renewing={renewing||pendingRenewal} startSync={async(matchId)=>{
        try{await backend.playerSync({action:"sync",url:"https://www.tgb.cn/spmatch/matchAll?tid="+encodeURIComponent(matchId)});setBindError("");}
        catch(e){setBindError(e instanceof Error?e.message:"同步没有启动");}
        finally{setPoke(v=>v+1);}
      }}/>
    {drawerBody}
  </main>;

  return <main className="pa-page">
    <PageHeader title="选手" info={<PageInfo/>} actionsLabel="选手工具" actions={scope&&<ToolbarGroup><IconButton label="数据与账号" icon={<Database/>} aria-haspopup="dialog" onClick={()=>setDrawer("account")}>数据与账号</IconButton></ToolbarGroup>}/>
    <div className="grid gap-2">{alerts}
      {!scope&&!scopeError?<DataState loading skeleton="table" rows={4}/>:
      <Onboarding member={member} active={active}
        sync={drawer?null:<PlayerSync onChanged={synced} membership={member}/>}
        enrollment={drawer||!scope?null:<PlayerEnrollment key={member?.userId??"new"} membership={member} onMatch={id=>setParams({matchId:id})} onChecking={value=>{setChecking(value);if(value)setBindError("");}} onVerified={error=>{setBindError(error??"");refresh();}}/>}
        openImport={()=>setDrawer("import")}/>}
    </div>
    {drawer&&drawerBody}
  </main>;
}

/** 页头标题旁的 ⓘ：这一页看的是什么（原来写在标题上方的一行小字） */
const PageInfo=()=><InfoButton label="选手页说明"><p>淘股吧实盘比赛 · 盘后复盘</p><p className="text-3">同步、导入和参赛核验在「数据与账号」里。</p></InfoButton>;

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
        {active&&member&&<p className="mt-3 text-body text-2">已核验账号 {member.userId}，参赛 {member.matches.map(m=>m.name).join("、")}。在下方粘贴本场链接采集，或 <button type="button" className="pa-link underline" onClick={openImport}>手动导入</button>。</p>}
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

function ParticipantWorkspace({membership,matches,openDrawer,epoch,alerts,sync,renewing,startSync}:{membership:PlayerMembership;matches:Contest[];openDrawer:(t:DrawerTab)=>void;epoch:number;alerts:ReactNode;
  sync:SyncStatus|null;renewing:boolean;startSync:(matchId:string)=>Promise<void>}){
  const [starting,setStarting]=useState(false);
  const [params,setParams]=useSearchParams();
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
  // 看板：按查询参数一份（own，只在内存）；同步入库、导入、手动刷新（epoch / 重试）就重取
  const analysis=useQuery({queryKey:queryKeys.own.any("player-analysis",key),enabled:!!key,retry:false,staleTime:30_000,
    queryFn:({signal})=>backend.playerAnalysis<AnalysisResult>(new URLSearchParams(key),signal)});
  const {refetch:refetchAnalysis}=analysis;
  const reloadAnalysis=()=>{void refetchAnalysis();};
  const seenEpoch=useRef(epoch);
  useEffect(()=>{if(seenEpoch.current!==epoch){seenEpoch.current=epoch;void refetchAnalysis();}},[epoch,refetchAnalysis]);
  const error=analysis.isError?String(analysis.error.message||analysis.error):"";
  const result:AnalysisResult|null=analysis.data??null;
  function update(changes:Record<string,string|null>){
    setParams(prev=>{const next=new URLSearchParams(prev);for(const [k,v] of Object.entries(changes)){if(v)next.set(k,v);else next.delete(k);}return next;});
  }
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
  const pinned=Boolean(params.get("revision"));
  const connection=pick?sync?.contests.find(c=>c.id===pick.matchId):undefined;
  // 页头状态：同步中 / 续核验 / 这一天快照的版本和入库时间；完整说明点开看
  const status=sync?.busy?<StatusChip tone="warn" text="同步中" detailLabel="同步状态">{sync.message||"正在读取官网榜单"}</StatusChip>:
    renewing?<StatusChip tone="warn" text="正在续核验参赛资格"/>:
    result?<StatusChip tone={latest&&!pinned?"live":"warn"} text={"v"+result.revision+(latest?"":" · 历史日")} meta={beijingText(result.importedAt,"md-time")+" 入库"} detailLabel="快照详情">
      <dl className="detail-list">
        <dt>本地快照</dt><dd>v{result.revision}{pinned?"（指定版本）":""}</dd>
        <dt>入库</dt><dd>{beijingText(result.importedAt)}</dd>
        <dt>交易日</dt><dd>{date}{latest?"":"（历史日）"}</dd>
        {pick&&<><dt>赛组</dt><dd>{pick.divisionName}</dd><dt>有快照</dt><dd>{pick.dates.length} 个交易日</dd></>}
      </dl>
    </StatusChip>:null;
  // 顶栏的「同步官网」：连上同步账号才出；同步断了换成「重新连接」
  const syncButton=connection?.userId&&!connection.paused&&!sync?.busy?<IconButton label={starting?"正在启动同步…":"同步官网"} hint={connection.message||"从官网读取最新榜单"} icon={<RefreshCw/>} busy={starting} disabled={starting}
    onClick={async()=>{setStarting(true);try{await startSync(pick!.matchId);}finally{setStarting(false);}}}/>:
    connection?.paused?<IconButton label="重新连接同步账号" hint={connection.message} icon={<RefreshCw/>} dot="warn" onClick={()=>openDrawer("sync")}>重新连接</IconButton>:null;
  const contestPicker=<div className="pa-contest">
    <select aria-label="比赛与赛组" value={pick?matches.indexOf(pick):""} onChange={e=>{const m=matches[Number(e.target.value)];if(m){setMessage("");setParams({matchId:m.matchId,divisionId:m.divisionId});}}}>
      {!pick&&<option value="">选择比赛</option>}{matches.map((m,i)=><option key={m.matchId+"|"+m.divisionId} value={i}>{m.matchName} · {m.divisionName}</option>)}</select>
    <ChevronDown size={16}/></div>;

  return <>
    <PageHeader title="选手" heading={contestPicker} status={status} actionsLabel="选手工具"
      info={<InfoButton label="选手页说明"><p>淘股吧实盘比赛 · 盘后复盘</p>
          {pick&&<p>{pick.divisionName} · <span className="num">{pick.dates.length}</span> 个交易日有快照</p>}
          <p className="text-3">同步、导入和参赛核验在「数据」里。</p></InfoButton>}
      actions={<>
        {pick&&<ToolbarGroup label="交易日" className="pa-day">
          <IconButton label="前一交易日" shortcut="[" icon={<ChevronLeft/>} onClick={()=>goDay(1)} disabled={index<0||index>=dates.length-1}/>
          <select aria-label="交易日" value={date} onChange={e=>update({date:e.target.value,revision:null,asOf:null,player:null,symbol:null})}>{dates.map(d=><option key={d} value={d}>{dayLabel(d)}</option>)}</select>
          <IconButton label="后一交易日" shortcut="]" icon={<ChevronRight/>} onClick={()=>goDay(-1)} disabled={index<=0}/>
        </ToolbarGroup>}
        <ToolbarGroup>
          {canResume&&<IconButton label={"继续上次 · "+resume.get("date")} hint="回到上次看的比赛、交易日和口径" icon={<History/>} onClick={()=>setParams(resume)}/>}
          {pick&&<Caliber basis={basis} pct={pct} size={size} result={result} revision={params.get("revision")||""} update={update}/>}
          {syncButton}
          <IconButton label={drafts.length?`数据与账号 · ${drafts.length} 份草稿`:"数据与账号"} icon={<Database/>} dot={drafts.length?"accent":undefined} aria-haspopup="dialog" onClick={()=>openDrawer("sync")}>数据{drafts.length?` · ${drafts.length} 份草稿`:""}</IconButton>
        </ToolbarGroup>
      </>}/>
    <div className="grid gap-2">
      {alerts}
      {message&&<p role="status" className="text-caption text-2">{message}</p>}
      {pick&&firstDay&&!params.has("rankBasis")&&<p className="pa-note">本地只有这一天的快照，先按 {date} 当天榜单分组。<button type="button" className="pa-link underline" onClick={()=>openDrawer("sync")}>补采前几个交易日</button> 之后才能看排名迁移和持仓进出。</p>}
      {error?<DataState error={error} errorTitle="没读到这一天的数据" onRetry={reloadAnalysis}/>:
        !result||!pick?<DataState loading skeleton="table" rows={6} source="本地赛事库"/>:
        <PlayerResults key={key} result={result} contest={pick} query={key} onReload={reloadAnalysis}/>}
    </div>
  </>;
}

/** 分析口径：分组依据、前后范围、数据版本。平时收起，只在按钮上写当前值。 */
function Caliber({basis,pct,size,result,revision,update}:{basis:string;pct:string|null;size:string;result:AnalysisResult|null;revision:string;update:(c:Record<string,string|null>)=>void}){
  return <details className="pa-pop">
    <summary className="icon-btn cursor-pointer" data-labelled="" aria-label="分析口径" title="分析口径：分组依据、前后范围、数据版本"><span className="icon-btn-glyph" aria-hidden="true"><SlidersHorizontal/></span><span className="icon-btn-text">{basis==="today"?"当日榜":"前一日榜"} · 前后 {size}{pct?"%":" 名"}{revision?" · v"+revision:""}</span></summary>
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

