import path from "node:path";
import {fetchEndpoint,type ServiceContext} from "../../service.ts";
import { registerBackgroundService } from "../../background_services.ts";
import { tryAcquireOwnership } from "../../process_ownership.ts";
import { registerView } from "../../views.ts";
import { shortlineWatchAct,phaseOf } from "./watch.ts";
import {clockOf,fetchTodayCalendar} from './intraday.ts';
import { evaluateObservations } from "../observation_rules.ts";
import {tickModes} from "../mode_studio.ts";
import {tickMarket,cancelMarket} from "./market_scan.ts";
import { shortlineWatchThemes } from "./watch_themes.ts";
import { loopIsLocal, loopOwnerFile, loopRunningAnywhere, markLocalLoop, readControl, readStatusFile, statusFile, writeControl, writePrivateJson } from "./monitor_state.ts";

interface CoverageGap {from:string;to:string;reason:string}
interface Monitor { enabled: boolean; running: boolean; last_at: string | null; started_at: string; error: string | null; interval_ms: number; interruptions: number; gaps:CoverageGap[] }
/** 监测循环所在进程的内存状态(另一个进程只读 monitor.json,见 monitor_state.ts) */
const states = new Map<string,Monitor>();
function state(ctx:ServiceContext) {
  let value=states.get(ctx.dataRoot);
  if(!value) {
    const previous: Partial<Monitor>=readStatusFile(ctx.dataRoot) ?? {};
    const started=new Date().toISOString();
    const gaps=Array.isArray(previous.gaps)?previous.gaps.slice(-49):[];
    if(previous.enabled&&previous.last_at)gaps.push({from:previous.last_at,to:started,reason:'服务重启，期间未覆盖'});
    value={enabled:previous.enabled===true,running:false,last_at:previous.last_at??null,started_at:started,error:previous.enabled?"服务已重启；中断期间未监测，不补造异动。":null,interval_ms:3000,interruptions:(previous.interruptions??0)+(previous.enabled?1:0),gaps};
    // 用户在另一个进程(本机 API)里改过开关:以开关文件为准
    const control=readControl(ctx.dataRoot);
    if(control)applyToggle(ctx,value,control.enabled);
    states.set(ctx.dataRoot,value);
  }
  return value;
}
function applyToggle(ctx:ServiceContext,current:Monitor,enabled:boolean) {
  if(enabled && !current.enabled) { current.last_at=null; current.error=null; }
  current.enabled=enabled; if(!current.enabled)cancelMarket(ctx);
}
function persist(ctx:ServiceContext) { writePrivateJson(statusFile(ctx.dataRoot),state(ctx)); }

const RESTARTING='后台进程未在运行（正在自动重启）；恢复后继续监测，中断期间不补造异动。';
/** 页面看到的监测状态:循环在本进程就用内存,否则读循环写下的文件,开关以用户最新的意图为准 */
function monitorView(ctx:ServiceContext):Monitor {
  if(loopIsLocal(ctx.dataRoot)||states.has(ctx.dataRoot)) return {...state(ctx)};
  const saved=(readStatusFile(ctx.dataRoot) ?? {}) as Partial<Monitor>;
  const control=readControl(ctx.dataRoot);
  const enabled=control?.enabled ?? saved.enabled===true;
  const view:Monitor={enabled:saved.enabled===true,running:saved.running===true,last_at:saved.last_at??null,started_at:saved.started_at??new Date().toISOString(),
    error:saved.error??null,interval_ms:saved.interval_ms??3000,interruptions:saved.interruptions??0,gaps:Array.isArray(saved.gaps)?saved.gaps:[]};
  if(enabled&&!view.enabled){view.last_at=null;view.error=null;}
  view.enabled=enabled;
  if(enabled&&!loopRunningAnywhere(ctx.dataRoot))view.error=RESTARTING;
  return view;
}
registerView({id:"monitor",label:"持续监测",run:async ctx=>monitorView(ctx),act:async(ctx,body)=>{
  if(typeof body.enabled!=="boolean") throw Error("请选择开启或暂停监测");
  writeControl(ctx.dataRoot,body.enabled);
  if(loopIsLocal(ctx.dataRoot)) { const current=state(ctx); applyToggle(ctx,current,body.enabled); persist(ctx); }
  return monitorView(ctx);
}});
registerBackgroundService("finance-monitor",ctx=>{
  // 同一数据目录只让一个进程跑监测循环(内核锁,进程退出自动释放)。拿不到 = 别的进程在跑(或上一个后台进程
  // 正在退出,如更新后整套重启):每 5 秒再试,拿到才开始,不并行跑两份。
  let stopRun:(()=>void)|null=null; let waiting:ReturnType<typeof setTimeout>|undefined; let closed=false; let told=false;
  const attempt=()=>{
    if(closed) return;
    let release:(()=>void)|null=null;
    try { release=tryAcquireOwnership(loopOwnerFile(path.resolve(ctx.dataRoot))); }
    catch (e) { if(!told) console.error(`[monitor] 监测锁没建成:${e instanceof Error ? e.message.slice(0,120) : String(e)}`); told=true; }
    if(release) { stopRun=runLoop(ctx,release); return; }
    if(!told) console.error("[monitor] 另一个进程正在运行持续监测，本进程等它结束后再接手"); told=true;
    waiting=setTimeout(attempt,5000); waiting.unref();
  };
  attempt();
  return ()=>{closed=true;clearTimeout(waiting);stopRun?.();};
});

function runLoop(ctx:ServiceContext,release:()=>void):()=>void {
  markLocalLoop(ctx.dataRoot,true);
  let disposed=false; let timer:ReturnType<typeof setTimeout>;
  let marketTimer:ReturnType<typeof setTimeout>;
  const current=state(ctx);
  const controller=new AbortController();
  /** 每轮开始前读一次用户的开关(可能是另一个进程写的) */
  const sync=()=>{ const control=readControl(ctx.dataRoot); if(control&&control.enabled!==current.enabled){applyToggle(ctx,current,control.enabled); try{persist(ctx);}catch{/* 下一轮再写 */}} };
  const marketLoop=async()=>{
    const started=Date.now();
    try{
      sync();
      if(!disposed&&current.enabled&&['auction','morning','afternoon','closing_auction'].includes(phaseOf(new Date()))){
        const calendar=await fetchTodayCalendar(ctx,clockOf(new Date()).day,fetchEndpoint,controller.signal);
        if(!disposed&&current.enabled&&calendar?.is_today_trading_day===true){await tickMarket(ctx,controller.signal);
          // 页面关着也照常攒题材分时、事件和回放帧(这一步不等取数,只用手上的报价算一遍)
          if(!disposed)await shortlineWatchThemes(ctx,true,{},controller.signal).catch(()=>{});}
      }
    }catch{if(!disposed)current.error='全市场采集未完成，请查看覆盖记录。';}
    finally{if(!disposed){marketTimer=setTimeout(marketLoop,current.enabled?Math.max(1000,30000-(Date.now()-started)):3000);marketTimer.unref();}}
  };
  const loop=async()=>{
    if(disposed) return;
    const loopStarted=Date.now();
    sync();
    if(current.enabled) {
      current.running=true;
      try {
        const view=await shortlineWatchAct(ctx,{action:"poll"},controller.signal,{publish:true});
        if(!disposed&&current.enabled&&view.trading_day===true&&["morning","afternoon"].includes(view.phase)) {
          await evaluateObservations(ctx,controller.signal);
          void tickModes(ctx,controller.signal).catch(()=>{current.error="模式观察状态未保存，请检查磁盘与权限。";});
        }
        const finished=new Date().toISOString();
        if(current.last_at&&Date.parse(current.last_at)>=Date.parse(current.started_at)&&Date.now()-Date.parse(current.last_at)>Math.max(120000,current.interval_ms*3)) {
          current.interruptions++;
          current.gaps=[...current.gaps,{from:current.last_at,to:finished,reason:'两次成功运行间隔过长，期间覆盖不完整'}].slice(-50);
        }
        current.last_at=finished; current.interval_ms=view.poll_ms;
        current.error=view.trading_day===null?"交易日历未确认，异动判断受限。":null;
      } catch { current.error="本轮数据未更新，正在退避重试。"; current.interval_ms=Math.min(60000,Math.max(5000,current.interval_ms*2)); }
      finally { current.running=false; try {persist(ctx);} catch {current.error="监测状态无法写入磁盘，请检查空间与权限。";current.enabled=false;} }
    }
    if(!disposed) { timer=setTimeout(loop,current.enabled?(current.error?current.interval_ms:Math.max(500,current.interval_ms-(Date.now()-loopStarted))):3000); timer.unref(); }
  };
  void loop();void marketLoop();
  return ()=>{disposed=true;controller.abort();clearTimeout(timer);clearTimeout(marketTimer);markLocalLoop(ctx.dataRoot,false);states.delete(ctx.dataRoot);release();};
}
