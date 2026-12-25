import fs from 'node:fs';
import path from 'node:path';
import {fetchEndpoint,type ServiceContext} from '../../service.ts';
import {withFetchPriority} from '../../fetch_priority.ts';
import {registerView} from '../../views.ts';
import {failedNote,pool,rowsOf} from '../schedule.ts';
import {clockOf,fetchTodayCalendar} from './intraday.ts';
import {recordMarketCycle,marketHealth} from './market_health.ts';
import {phaseOf,detect,newDetectState,type Alert} from './watch.ts';
import {marketDrivenElsewhere,monitorLoopElsewhere,writePrivateJson} from './monitor_state.ts';
import {cooling,noteFallback,recordSource,type SourceId} from './source_fallback.ts';
import {drillOf,drillText} from '../source_drill.ts';
import {SETTLE_HM} from './settle_clock.ts';

type Stock={symbol:string;name:string};
export type MarketQuote=Stock&{price:number|null;pct:number|null;open:number|null;last_close:number|null;high:number|null;low:number|null;amount:number|null;limit_up:number|null;quote_time:string;source?:string;
 /** 跌停价、流通市值(亿元)、成交量(手;科创板源站给的是股)。备源没有这些,旧扫描文件里也没有 */
 limit_down?:number|null;float_cap?:number|null;volume?:number|null;
 /** 只在行情时间落在 09:15–09:29 时有:集合竞价的虚拟匹配量、没匹配上的买量 / 卖量(手) */
 auction?:{match:number|null;unmatched_buy:number|null;unmatched_sell:number|null}};
interface Scan {day:string;inventory_at:string|null;expected:number|null;stocks:Stock[];quotes:MarketQuote[];started_at:string|null;completed_at:string|null;duration_ms:number|null;running:boolean;error:string|null;failed_batches:number;repaired:number;cycle:number}
const states=new Map<string,Scan>();
const active=new Map<string,Promise<void>>();
const controllers=new Map<string,AbortController>();
const detectors=new Map<string,{day:string;state:ReturnType<typeof newDetectState>;times:Map<string,number>}>();
const marketAlerts=new Map<string,Alert[]>();
export const MARKET_CADENCE_MS=30000;
const file=(ctx:ServiceContext)=>path.join(ctx.dataRoot,'market-scan.json');
const loadedAt=new Map<string,number>();
const fileStamp=(ctx:ServiceContext)=>{try{return fs.statSync(file(ctx)).mtimeMs;}catch{return 0;}};
/**
 * 本进程没在采集时,磁盘上的结果比内存新就重新读:双进程形态下采集在后台进程里跑、写 market-scan.json,
 * 本机 API 进程(页面、形态实验)读的是那份文件(见 monitor_state.ts)。
 */
function state(ctx:ServiceContext){let s=states.get(ctx.dataRoot);const stamp=fileStamp(ctx);if(s&&!active.has(ctx.dataRoot)&&stamp>(loadedAt.get(ctx.dataRoot)??0))s=undefined;if(!s){try{s=JSON.parse(fs.readFileSync(file(ctx),'utf8')) as Scan;}catch{s={day:'',inventory_at:null,expected:null,stocks:[],quotes:[],started_at:null,completed_at:null,duration_ms:null,running:false,error:null,failed_batches:0,repaired:0,cycle:0};}s.running=false;states.set(ctx.dataRoot,s);loadedAt.set(ctx.dataRoot,stamp);}return s;}
/** 这个进程判过异动就用内存里的;否则(异动由另一个进程判)读当天归档的最近 100 条 */
function alertsOf(ctx:ServiceContext):Alert[]{
 if(detectors.has(ctx.dataRoot))return marketAlerts.get(ctx.dataRoot)??[];
 try{const lines=fs.readFileSync(path.join(ctx.dataRoot,'shortline','market-alerts',clockOf(new Date()).day+'.jsonl'),'utf8').trim().split('\n').filter(Boolean);return lines.slice(-100).map(l=>JSON.parse(l) as Alert).reverse();}catch{return [];}
}
const result=(env:unknown)=> (env as {extra?:{result?:Record<string,unknown>}})?.extra?.result;
const number=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:null;
export function quoteAge(time:string,now:number):number|null{
 if(!/^\d{14}$/.test(time))return null;
 const stamp=Date.parse(`${time.slice(0,4)}-${time.slice(4,6)}-${time.slice(6,8)}T${time.slice(8,10)}:${time.slice(10,12)}:${time.slice(12)}+08:00`);
 const age=now-stamp;return Number.isFinite(age)&&age>=-5000?Math.max(0,age):null;
}
export function coverage(stocks:Stock[],quotes:MarketQuote[],expected:number|null,now=Date.now()){
 const by=new Map(quotes.map(q=>[q.symbol,q]));let fresh=0,stale=0,unknown=0,missing=0;
 for(const s of stocks){const q=by.get(s.symbol);if(!q||q.price===null||q.price<=0){missing++;continue;}const age=quoteAge(q.quote_time,now);if(age===null)unknown++;else if(age<=60000)fresh++;else stale++;}
 const markets={sh:stocks.filter(s=>s.symbol.startsWith('sh')).length,sz:stocks.filter(s=>s.symbol.startsWith('sz')).length,bj:stocks.filter(s=>s.symbol.startsWith('bj')).length};
 return {expected,listed:stocks.length,markets,inventory_complete:expected!==null&&expected===stocks.length,fresh,stale,unknown,missing,unlisted:expected===null?null:Math.max(0,expected-stocks.length),fresh_ratio:expected?fresh/expected:null};
}
function view(ctx:ServiceContext,query:Record<string,string>={}){const s=state(ctx);const term=(query.q??'').trim();const now=Date.now();const rows=s.quotes.filter(q=>!term||q.symbol.includes(term)||q.name.includes(term)).sort((a,b)=>(b.amount??-1)-(a.amount??-1));return {...s,health:marketHealth(ctx.dataRoot,clockOf(new Date()).day),stocks:undefined,quotes:undefined,alerts:alertsOf(ctx),coverage:coverage(s.stocks,s.quotes,s.expected,now),rows:rows.slice(0,200).map(q=>({...q,age_ms:quoteAge(q.quote_time,now)})),matched:rows.length,phase:phaseOf(new Date()),cadence_ms:MARKET_CADENCE_MS,source:'新浪沪深京名单 · 腾讯时间戳报价（失败时新浪备源）',scope_note:'源端名单核验；每轮分批轮询，不是同一时刻的推送快照。停牌或无新成交也计入旧报价，不冒充实时覆盖。'};}
export function marketQuotes(ctx:ServiceContext){return state(ctx).quotes;}
/** 最近一次取到的沪深京名单(代码带 sh / sz / bj 前缀)、取到的时刻、源站报的总数(有一页没取到时名单比总数少);还没扫过就是空的 */
export function marketInventory(ctx:ServiceContext):{stocks:Stock[];inventory_at:string|null;expected:number|null}{const s=state(ctx);return {stocks:s.stocks,inventory_at:s.inventory_at,expected:s.expected};}
/** 名单节点:沪深京 A 股(默认),或场内基金(ETF、LOF;带当日成交额) */
export type InventoryNode='hs_a'|'etf_hq_fund'|'lof_hq_fund';
const INVENTORY_RANGE:Record<InventoryNode,[number,number]>={hs_a:[1000,10000],etf_hq_fund:[300,6000],lof_hq_fund:[50,3000]};
/**
 * 取一遍名单(新浪,每页 100 只);总数对不上就抛。全市场扫描每天取一次沪深京 A 股;
 * 本机标的名单(symbol_index.ts)另取场内基金,没人扫全市场的时候也自己取 A 股。
 */
export async function fetchInventory(ctx:ServiceContext,signal:AbortSignal,fetch:typeof fetchEndpoint=scanDeps.fetch,node:InventoryNode='hs_a'):Promise<{stocks:(Stock&{amount?:number})[];total:number}>{
 const args=(page:number)=>node==='hs_a'?{page}:{page,node};
 const first=result((await fetch(ctx,{endpoint:'cn_market_inventory',args:args(1),consistency:{mode:'fresh'},signal})).envelope);
 const total=number(first?.total);const [low,high]=INVENTORY_RANGE[node];if(!total||total<low||total>high)throw Error('全市场名单总数未确认');
 const pages=await pool(Array.from({length:Math.ceil(total/100)-1},(_,i)=>i+2),3,async page=>{try{return result((await fetch(ctx,{endpoint:'cn_market_inventory',args:args(page),consistency:{mode:'fresh'},signal})).envelope);}catch{return undefined;}});
 if(signal.aborted)throw Error('采集已中止');
 const stocks=[first,...pages].flatMap(p=>Array.isArray(p?.stocks)?p.stocks as (Stock&{amount?:number})[]:[]);
 return {stocks:[...new Map(stocks.filter(x=>/^(sh|sz|bj)\d{6}$/.test(x.symbol)).map(x=>[x.symbol,x])).values()],total};
}
/** 取数入口(测试换成假的) */
export const scanDeps:{fetch:typeof fetchEndpoint}={fetch:fetchEndpoint};
/** 最近扫完的那一轮是几点开扫的(started_at 每次开扫就改,没扫完的那次不算) */
const completedFrom=(s:Scan)=>s.completed_at&&typeof s.duration_ms==='number'?new Date(Date.parse(s.completed_at)-s.duration_ms).toISOString():null;
/** 这一轮扫描是哪天的、什么时候开扫和扫完的（盯盘的综合排名用来判断新旧、攒涨速） */
export function marketScanMeta(ctx:ServiceContext){const s=state(ctx);return {day:s.day,completed_at:s.completed_at,completed_from:completedFrom(s),running:s.running||active.has(ctx.dataRoot),error:s.error,expected:s.expected};}
/**
 * 收盘后还要不要再扫一轮。盘中最后一轮在 14:59 前后开扫,里面是收盘集合竞价(14:57–15:00)撮合之前的价;
 * 收盘后各面板的读数、题材的收盘记录都要一轮「定稿时刻(SETTLE_HM)以后才开扫」的:还没有就该扫,有了就不用再扫。
 * `completedFrom` 是最近扫完的那一轮的开扫时刻(marketScanMeta 的 completed_from)。
 */
export function closeScanDue(completedFrom:string|null,now:Date):boolean{
 const {day,hm}=clockOf(now);
 if(hm<'15:00')return false;
 if(!completedFrom)return true;
 const from=clockOf(new Date(completedFrom));
 return from.day!==day||from.hm<SETTLE_HM;
}
/** 这一轮是不是 `day` 那天定稿时刻以后才开扫的(收盘记录只认这样的一轮;休市日里扫到的也是那天的收盘价) */
export function settledScan(completedFrom:string|null,day:string):boolean{
 if(!completedFrom)return false;
 const from=clockOf(new Date(completedFrom));
 return from.day>day||(from.day===day&&from.hm>=SETTLE_HM);
}
async function scan(ctx:ServiceContext,signal:AbortSignal){
 signal=AbortSignal.any([signal,AbortSignal.timeout(180000)]);
 const s=state(ctx),start=Date.now(),day=clockOf(new Date()).day;s.running=true;s.started_at=new Date().toISOString();s.error=null;
 let tradingDay:boolean|null=null;
 try{
  const fetch=scanDeps.fetch;
  const cal=await fetchTodayCalendar(ctx,day,fetch,signal);tradingDay=cal?.is_today_trading_day??null;
  if(s.day!==day||!s.expected||s.stocks.length!==s.expected){
   const inv=await fetchInventory(ctx,signal,fetch);
   s.stocks=inv.stocks;s.expected=inv.total;s.inventory_at=new Date().toISOString();s.day=day;
  }
  const quotes=new Map<string,MarketQuote>();s.failed_batches=0;s.repaired=0;
  const SOURCE_OF:Record<string,string>={cn_market_quotes:'腾讯',em_quotes_batch:'东财',cn_market_quotes_backup:'新浪备源'};
  const fetchBatch=async(batch:Stock[],endpoint='cn_market_quotes'):Promise<string|null>=>{
   try{
    const r=await fetch(ctx,{endpoint,args:{codes:batch.map(x=>x.symbol)},consistency:{mode:'fresh'},signal});
    if((r.envelope as {status?:unknown}|null)?.status==='failed'){const why=failedNote(r.envelope)||'没取到';if(endpoint==='cn_market_quotes')s.failed_batches++;return why;}
    for(const row of rowsOf(r.envelope)){
     const stock=batch.find(s=>s.symbol===row.key);if(!stock)continue;
     const val=(f:string)=>row.f[f]?.value;
     const price=number(val('price')),prev=number(val('last_close'));
     quotes.set(stock.symbol,{...stock,price,pct:number(val('change_pct'))??(price!==null&&prev!==null&&prev>0?(price/prev-1)*100:null),open:number(val('open')),last_close:prev,high:number(val('high')),low:number(val('low')),amount:number(val('turnover_amount')),limit_up:number(val('limit_up_price')),limit_down:number(val('limit_down_price')),float_cap:number(val('float_market_cap')),volume:number(val('turnover_volume')),...(row.f.auction_match_volume?{auction:{match:number(val('auction_match_volume')),unmatched_buy:number(val('auction_unmatched_buy')),unmatched_sell:number(val('auction_unmatched_sell'))}}:{}),quote_time:typeof val('quote_time')==='string'?String(val('quote_time')):'',source:SOURCE_OF[endpoint]??endpoint});
    }
    return null;
   }catch(e){if(signal.aborted)throw Error('采集已中止');if(endpoint==='cn_market_quotes')s.failed_batches++;return e instanceof Error?e.message.slice(0,120):'没取到';}
  };
  const batches:Stock[][]=[];for(let i=0;i<s.stocks.length;i+=200)batches.push(s.stocks.slice(i,i+200));
  // 腾讯是主源，每轮都扫；只记成败（过半批次没取到算这一轮不可用）。演练关掉腾讯时不去取、不记，整份交给下面的候补
  const txDrill=drillOf(ctx.dataRoot,'tencent');
  const mainErrors=txDrill?batches.map(()=>drillText(txDrill)):(await pool(batches,3,b=>fetchBatch(b))).filter((x):x is string=>typeof x==='string');
  if(txDrill)s.failed_batches=batches.length;
  const txOk=!txDrill&&batches.length>0&&mainErrors.length*2<batches.length;
  if(!txDrill)recordSource(ctx.dataRoot,'tencent','quotes',txOk?'ok':'broken',txOk?null:`${mainErrors.length}/${batches.length} 批没取到：${mainErrors[0]??''}`);
  const missingNow=()=>s.stocks.filter(x=>{const q=quotes.get(x.symbol);return !q||q.price===null||q.price<=0;});
  const missing=missingNow();
  // 补一轮，候补顺序 东财 push2 → 新浪；冷却中的源跳过。只补一轮，不放大整源故障
  if(missing.length){
   const repair=async(source:SourceId,endpoint:string,size:number,conc:number)=>{
    const list=missingNow();if(!list.length||cooling(ctx.dataRoot,source,'quotes'))return;
    const parts:Stock[][]=[];for(let i=0;i<list.length;i+=size)parts.push(list.slice(i,i+size));
    const errs=(await pool(parts,conc,b=>fetchBatch(b,endpoint))).filter((x):x is string=>typeof x==='string');
    const ok=errs.length<parts.length;
    recordSource(ctx.dataRoot,source,'quotes',ok?'ok':'broken',ok?null:errs[0]??'没取到');
    if(ok&&!txOk)noteFallback(ctx.dataRoot,'tencent','quotes',source);
   };
   await repair('em_push2','em_quotes_batch',100,2);
   await repair('sina','cn_market_quotes_backup',50,2);
   s.repaired=missing.filter(x=>(quotes.get(x.symbol)?.price??0)>0).length;
  }
  if(signal.aborted)throw Error('采集已中止');
  s.quotes=[...quotes.values()];s.completed_at=new Date().toISOString();s.duration_ms=Date.now()-start;s.cycle++;
  // 监测循环在另一个进程里时,异动只由它判、只追加一次(这里是页面手动刷新,不重复判)
  if(['morning','afternoon'].includes(phaseOf(new Date()))&&!monitorLoopElsewhere(ctx.dataRoot)){
   const segment=day+'-'+phaseOf(new Date());let detector=detectors.get(ctx.dataRoot);
   if(!detector||detector.day!==segment){
    detector={day:segment,state:newDetectState(),times:new Map()};detectors.set(ctx.dataRoot,detector);
    try{const lines=fs.readFileSync(path.join(ctx.dataRoot,'shortline','market-alerts',day+'.jsonl'),'utf8').trim().split('\n').filter(Boolean);marketAlerts.set(ctx.dataRoot,lines.slice(-100).map(l=>JSON.parse(l) as Alert).reverse());}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw Error('全市场异动归档读取失败');marketAlerts.set(ctx.dataRoot,[]);}
   }
   const alerts:Alert[]=[];
   for(const q of s.quotes){const instant=Date.now();const age=quoteAge(q.quote_time,instant);if(age===null||age>60000||!q.price||!q.quote_time.startsWith(day.replaceAll('-','')))continue;const time=instant-age;if(time<=(detector.times.get(q.symbol)??0))continue;detector.times.set(q.symbol,time);alerts.push(...detect(detector.state,q.symbol.slice(2),{name:q.name,price:q.price,pct:q.pct,limit_up:q.limit_up},time,clockOf(new Date(time)).hms,['全市场',q.source??'腾讯']));}
   marketAlerts.set(ctx.dataRoot,[...alerts.reverse(),...(marketAlerts.get(ctx.dataRoot)??[])].slice(0,100));
   if(alerts.length){const dir=path.join(ctx.dataRoot,'shortline','market-alerts');fs.mkdirSync(dir,{recursive:true});fs.appendFileSync(path.join(dir,day+'.jsonl'),[...alerts].reverse().map(a=>JSON.stringify(a)).join('\n')+'\n',{mode:0o600});}
  }
  if(s.stocks.length!==s.expected||s.quotes.filter(q=>(q.price??0)>0).length!==s.stocks.length)s.error='覆盖不完整；缺失项保留缺口，下轮补采。';
 }catch(e){s.error=e instanceof Error?e.message:'采集失败';}
 finally{const end=Date.now();s.running=false;try{const c=coverage(s.stocks,s.quotes,s.expected,end);recordMarketCycle(ctx.dataRoot,day,{started_at:new Date(start).toISOString(),finished_at:new Date(end).toISOString(),duration_ms:end-start,error:s.error,expected:s.expected,fresh:c.fresh,stale:c.stale,missing:c.missing,unknown:c.unknown,inventory_complete:c.inventory_complete,repaired:s.repaired,trading_day:tradingDay});}catch{s.error=[s.error,'采集记录写入失败'].filter(Boolean).join('；');}writePrivateJson(file(ctx),s);loadedAt.set(ctx.dataRoot,fileStamp(ctx));}
}
export function tickMarket(ctx:ServiceContext,signal:AbortSignal,force=false):Promise<void>{
 const existing=active.get(ctx.dataRoot);if(existing)return existing;
 const s=state(ctx);if(!force&&s.started_at&&Date.now()-Date.parse(s.started_at)<(s.error?120000:MARKET_CADENCE_MS))return Promise.resolve();
 const controller=new AbortController();controllers.set(ctx.dataRoot,controller);
 const run=()=>scan(ctx,AbortSignal.any([signal,controller.signal]));
 // 今天还一轮都没扫成:打开盯盘的人正等着综合排名和题材,这一轮按「当场点开」的档取。五十多页名单、几十批报价每次只要零点几秒,
 // 夹在一大批慢的取数中间等空位,一轮要拖过三分钟(2026-12-25 收盘后第一次打开)
 const from=completedFrom(s),opening=!from||clockOf(new Date(from)).day!==clockOf(new Date()).day;
 const task=(opening?withFetchPriority('interactive',run):run()).finally(()=>{active.delete(ctx.dataRoot);controllers.delete(ctx.dataRoot);});active.set(ctx.dataRoot,task);return task;
}
/** 等正在扫的这一轮扫完(没在扫就立即回):它会取全市场名单,要同一份名单的不用另取 */
export const marketScanDone=(ctx:ServiceContext):Promise<void>=>active.get(ctx.dataRoot)??Promise.resolve();
export function cancelMarket(ctx:ServiceContext){controllers.get(ctx.dataRoot)?.abort();}
registerView({id:'market_scan',label:'全市场覆盖',run:async(ctx,q)=>view(ctx,q),act:async(ctx,body,signal)=>{
 if(body.action!=='refresh')throw Error('不支持的操作');
 // 全市场由别的进程在扫(后台进程的常备)时,这里只重读它最近扫完的那一轮:本机 API 进程跟着再扫一遍,五千多条报价在内存里多一份,
 // 还和后台进程抢着写同一个文件(2026-12-10 网站版就是这样把后台进程挤死过)
 if(!marketDrivenElsewhere(ctx.dataRoot))await tickMarket(ctx,signal,true);
 return view(ctx);
}});
