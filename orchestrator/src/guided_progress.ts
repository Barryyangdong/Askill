/**
 * 对话式工具每一轮的进度。存在使用者的数据存储里(`sessions/guided/<工具>.<会话>.json`),别的服务进程也查得到;
 * 「这个会话已在跑」以协调层的占位为准,占位随结束状态归还(进程没了也会释放)。
 */
import { coordination, type Release } from "./coordination.ts";
import { declareDocKind, userStore } from "./user_store.ts";

export type GuidedPhase='catalog'|'plan'|'execute'|'compose'|'complete'|'needs_input'|'failed'|'cancelled';
interface Progress {phase:GuidedPhase;started_at:string;updated_at:string}

const KIND='guided-progress';
declareDocKind(KIND,{dir:'sessions/guided'});
const RUNNING:GuidedPhase[]=['catalog','plan','execute','compose'];
/** 结束了的进度保留多久 */
const KEEP_MS=3600000;
/** 每个使用者至多几条 */
const MAX_ENTRIES=200;
/** 本进程正在跑的,查询时直接给(最新) */
const live=new Map<string,Progress>();

function idOf(name:string,session:string){
 if(!/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name)||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(session))throw Error('Invalid progress identifier');
 return `${name}.${session}`;
}
const busyName=(id:string)=>`sessions/busy/guided-${id}`;
const liveKey=(root:string,id:string)=>`${root}\0${id}`;

export async function progressOf(root:string,name:string,session:string):Promise<Progress|null>{
 const id=idOf(name,session);
 const mine=live.get(liveKey(root,id));
 if(mine)return {...mine};
 const doc=await userStore(root).docs.get(KIND,id);
 if(!doc)return null;
 let p:Progress;
 try{p=JSON.parse(doc.body) as Progress;}catch{return null;}
 if(RUNNING.includes(p.phase)){
  // 占着的进程没了:当作没有
  if(!(await coordination(root).held(busyName(id))))return null;
 }else if(Date.now()-doc.updatedAt>KEEP_MS)return null;
 return {phase:p.phase,started_at:p.started_at,updated_at:p.updated_at};
}

/** 开始一轮;同一会话已在跑就抛错。返回的函数记下新阶段,结束状态写完后归还占位 */
export async function beginProgress(root:string,name:string,session:string):Promise<(phase:GuidedPhase)=>Promise<void>>{
 const id=idOf(name,session);
 const coord=coordination(root),docs=userStore(root).docs;
 const release:Release|null=await coord.tryHold(busyName(id));
 if(!release)throw Error('This session is already running');
 let started='';
 try{
  const now=Date.now(),idle:{id:string;updatedAt:number}[]=[];
  let count=0;
  for(const d of await docs.list(KIND)){
   if(d.id===id)continue;
   if(await coord.held(busyName(d.id))){count++;continue;}
   if(now-d.updatedAt>KEEP_MS){await docs.remove(KIND,d.id);continue;}
   idle.push(d);count++;
  }
  if(count>=MAX_ENTRIES){
   const oldest=idle.sort((a,b)=>a.updatedAt-b.updatedAt)[0];
   if(!oldest)throw Error('Too many active sessions');
   await docs.remove(KIND,oldest.id);
  }
  started=new Date().toISOString();
  const first:Progress={phase:'catalog',started_at:started,updated_at:started};
  await docs.put(KIND,id,JSON.stringify(first));
  live.set(liveKey(root,id),first);
 }catch(e){await release();throw e;}
 let chain=Promise.resolve();
 let done=false;
 return (phase:GuidedPhase)=>{
  const value:Progress={phase,started_at:started,updated_at:new Date().toISOString()};
  const ending=!RUNNING.includes(phase);
  if(!done)live.set(liveKey(root,id),value);
  chain=chain.then(async()=>{
   try{await docs.put(KIND,id,JSON.stringify(value));}catch{/* 进度写不进去不影响这一轮本身 */}
   if(ending&&!done){done=true;live.delete(liveKey(root,id));await release();}
  });
  return chain;
 };
}

/** 测试用:忘掉本进程正在跑的进度(模拟另一个进程) */
export function resetGuidedProgressForTest():void{live.clear();}
