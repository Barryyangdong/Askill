import fs from "node:fs";
import { readJsonIfExists,sha256Text } from "../fsutil.ts";
import { localClock } from "../notify.ts";
import { fetchEndpoint, safePath, ServiceError, type FetchResult, type ServiceContext } from "../service.ts";
import { cachedReviewDay, viewDayMarket, type MarketFrame } from "./mentor_insight_market.ts";
import { resolveSession } from "./session.ts";
import { lineThemes,savedLadder } from "./mentor_theme_lines.ts";
import { cachedMarketSource,settledRows,themePools,type ThemeMember } from "./mentor_view_samples.ts";
import { retentionFloor,roundTo,validDate } from "./shortline/history.ts";
import { fetchTodayCalendar,isWeekend,loadDay,validWindow,writeNewJson,type Snapshot } from "./shortline/intraday.ts";
import { LINE_LADDER } from "./shortline/theme_line_day.ts";

export type MarketGroup="index"|"breadth"|"emotion"|"themes"|"flows"|"leaders"|"intraday"|"events";
export interface ViewFact { id:string; label:string; text:string; source:string; group?:MarketGroup }
export interface ViewCandidate {
  id:string; name:string; scope:string; source:string; members:ThemeMember[]; membershipId:string;
  numerator:number|null; denominator:number|null; expected:number|null; limitUp:number|null; factIds:string[];
  frontCode?:string; frontAtLimit?:boolean; firstSeen?:boolean;
}
export interface ViewFrame {
  id:string; date:string; slot:string; asOf:string; kind:"intraday"|"close";
  facts:ViewFact[]; candidates:ViewCandidate[]; gaps:string[];
  marketScope?:"full-day"|"as-of";
}
interface FrameRequest { date?:string; frameId?:string }
interface FrameResult {
  date:string;available:Pick<ViewFrame,"id"|"slot"|"asOf"|"kind">[];frames:ViewFrame[];selected:ViewFrame|null;gaps:string[];
}
interface FrameDeps { now?:Date; fetch?:typeof fetchEndpoint }
const dailyEndpoint="cn_shortline_daily";
const themeSource="收盘题材 · 按涨停原因归组，同一条线的几种写法并在一起，股票可以属于几条线";
const shortHash=(s:string)=>sha256Text(s).slice(0,16);
const candidateId=(name:string)=>"theme-"+shortHash(name);
const membershipId=(day:string,name:string,members:ThemeMember[])=>shortHash(JSON.stringify([day,name,members.map(m=>m.code).sort()]));
const finite=(v:unknown):v is number=>typeof v==="number" && Number.isFinite(v);
const percent=(fraction:number)=>Number((fraction*100).toFixed(2))+"%";

/**
 * 截面编号只按读数本身算：事实的编号、标题、正文，候选题材的成员和计数；收盘版不含时点（取数时间、出处里的取得时刻、
 * 「补采收盘」这类按取数日变的标签、缺口说明都不进）。同样的读数补跑一次编号不变，已经写过这份盘面的人物不再重写；
 * 盘中截面的时点就是它是哪一张，按时点区分。
 */
export function frameKey(frame:Omit<ViewFrame,"id">):string {
  const body={
    date:frame.date,kind:frame.kind,...(frame.kind==="intraday"?{slot:frame.slot}:{}),...(frame.marketScope?{marketScope:frame.marketScope}:{}),
    facts:frame.facts.map(f=>[f.id,f.label,f.text,f.group??""]),
    candidates:frame.candidates.map(({source:_source,...c})=>c),
  };
  return frame.date+"-"+frame.kind+"-"+shortHash(JSON.stringify(body));
}
function seal(frame:Omit<ViewFrame,"id">):ViewFrame {
  return {id:frameKey(frame),...frame};
}

export function intradayViewFrame(s:Snapshot):ViewFrame {
  const facts:ViewFact[]=[], candidates:ViewCandidate[]=[], gaps=[...s.gaps];
  const quoteSource="腾讯分批行情 · "+s.captured_at;
  const add=(id:string,label:string,text:string,source:string)=>facts.push({id,label,text,source});
  if (finite(s.cohort.avg)) add("cohort","昨天涨停的票今天的反馈",
    `昨天涨停的 ${s.cohort.expected} 只里有 ${s.cohort.sample} 只取到报价，${s.basis==="open"?"开盘":"此刻"}相对昨收平均 ${s.cohort.avg}%。`,quoteSource);
  if (s.live) {
    const source="东财盘中情绪三池 · "+s.captured_at;
    if (finite(s.live.limit_up)) add("limit-up","市场涨停",`盘中涨停 ${s.live.limit_up} 家。`,source);
    if (finite(s.live.broken_rate)) add("broken-rate","炸板率",`炸板率 ${percent(s.live.broken_rate)}，分母为涨停与炸板之和。`,source);
  } else gaps.push(s.live_reason || "这一截面没有盘中情绪三池。");
  for (const g of s.themeGroups ?? []) {
    const emerging=g.sourceDay===s.date && !!g.firstSlot && g.firstSlot<=s.slot;
    if (!Array.isArray(g.members) || !g.members.length ||
        !(emerging ? Date.parse(g.sourceAt)<=Date.parse(s.captured_at) && Date.parse(g.sourceAt)<Date.parse(s.date+"T15:00:00+08:00") :
          g.sourceDay<s.date && Date.parse(g.sourceAt)<=Date.parse(s.date+"T09:25:00+08:00"))) continue;
    const members=g.members;
    const active=members.filter(m=>finite(m.pct) && m.quoteTime && Date.parse(m.quoteTime)<=Date.parse(s.captured_at));
    const up=active.filter(m=>m.pct!>0).length;
    const id=candidateId(g.name),fact=id+"-breadth";
    const origin=emerging ? `盘中首次入组于 ${g.firstSlot}（当时临时涨停题材代表股）` : `${g.sourceDay} 涨停题材代表股`;
    const scope=`${origin}，按高度从高到低选，共 ${members.length} 只，并非全板块。`+
      (emerging && g.firstSlot===s.slot ? "首次观察，尚无第二截面确认。" : "");
    const source=(emerging?"当日盘中的题材 · 首次可见的归组版本":themeSource)+" · "+g.sourceAt+"；"+quoteSource;
    add(fact,g.name+" · 代表股",`${g.name}｜${scope} ${active.length ? `有效报价 ${active.length} 只，其中高于昨收 ${up} 只。` : "全部缺有效报价。"}`,source);
    if (active.length<members.length) gaps.push(g.name+` 的代表股只取到 ${active.length}/${members.length} 只的报价，没取到的不算下跌。`);
    const factIds=[fact];
    // 昨日高度首位只作为优先核对的样本。一个截面碰到涨停价不能证明曾开板再回封。
    const first=members[0];
    if (active.includes(first)) {
      const position=first.atLimit===true?"，此刻位于涨停价":first.atLimit===false?"，此刻未在涨停价":"";
      add(id+"-sample",g.name+" · 最高的代表股",`代表股里高度最高的是 ${first.name}（${first.code}），此刻较昨收 ${roundTo(first.pct!,2)}%${position}。报价时间 ${first.quoteTime}；单点不能确认回封过程。`,source);
      factIds.push(id+"-sample");
    }
    candidates.push({id,name:g.name,source,scope,members,membershipId:membershipId(g.sourceDay,g.name,members),
      ...(active.includes(first) && typeof first.atLimit==="boolean" ? {frontCode:first.code,frontAtLimit:first.atLimit} : {}),
      ...(emerging ? {firstSeen:g.firstSlot===s.slot} : {}),
      numerator:active.length?up:null,denominator:active.length||null,expected:members.length,limitUp:null,factIds});
  }
  if (!candidates.length) gaps.push("当时没有题材代表股的报价，只能看市场整体。");
  if (!candidates.some(c=>c.firstSeen!==undefined)) gaps.push("到这一刻盘中没有新冒出来的题材，不等于没有别的新方向。");
  return seal({date:s.date,slot:s.slot,asOf:s.captured_at,kind:"intraday",facts,candidates,gaps});
}

export function closeViewFrame(day:string,daily:FetchResult|null,themes:FetchResult|null,knownBy:number):ViewFrame|null {
  const facts:ViewFact[]=[],candidates:ViewCandidate[]=[],gaps:string[]=[],stamps:number[]=[];
  const rows=settledRows(daily,day,knownBy);
  const fields=[
    ["limit_up_count","市场涨停","家"],["broken_rate","收盘炸板率","小数"],["money_effect_median_ret","昨天涨停的票今天涨幅中位数","%"],
  ];
  for (const [key,label,unit] of fields) {
    const value=rows.find(r=>r.field===key)?.value;
    if (!finite(value)) continue;
    facts.push({id:key,label,text:label+" "+(unit==="小数"?percent(value):value+unit)+"。",source:"收盘情绪 · "+daily!.fetched_at});
  }
  if (facts.length) stamps.push(Date.parse(daily!.fetched_at));
  else gaps.push("缺少可核验的同日收盘情绪。");
  for (const pool of themePools(settledRows(themes,day,knownBy))) {
    const id=candidateId(pool.name),source=themeSource+" · "+themes!.fetched_at;
    const scope="按涨停原因归组，只算涨停的票。";
    const ways=pool.ways ? `原因的写法有 ${pool.ways}（一只票可以有几种写法，不能相加）。` : "";
    const fact=id+"-limits";
    const continuation=pool.previous!==null && pool.continued!==null ?
      `上个交易日涨停的 ${pool.previous} 只里，今天继续涨停 ${pool.continued} 只。` : "";
    const memberNames=pool.members.map(m=>m.name+"("+m.code+")").join("、");
    facts.push({id:fact,label:pool.name+" · 题材里涨停的票",source,
      text:`${pool.name} 涨停 ${pool.count} 只。${ways}${continuation}${memberNames?"高度排在前面的："+memberNames+"。":""}${scope}`});
    candidates.push({id,name:pool.name,scope,source,members:pool.members,membershipId:membershipId(day,pool.name,pool.members),
      numerator:null,denominator:null,expected:null,limitUp:pool.count,factIds:[fact]});
  }
  if (candidates.length) stamps.push(Date.parse(themes!.fetched_at));
  else gaps.push("当天的题材还没定稿，列不出有依据的题材方向。");
  if (!facts.length) return null;
  const latest=Math.max(...stamps),asOf=new Date(latest).toISOString();
  const later=localClock(new Date(latest),"Asia/Shanghai").day!==day;
  if (later) gaps.push("这份收盘资料于交易日后取得，仅用于事后重看；不能证明当日收盘时已有全部资料。");
  return seal({date:day,slot:later?"补采收盘":"收盘",asOf,kind:"close",facts,candidates,gaps});
}

function grouped(facts:ViewFact[]):ViewFact[] {
  return facts.map(f=>({...f,group:f.id.endsWith("-sample")?"leaders":f.id.startsWith("theme-")?"themes":"emotion"}));
}

function intradayPath(snapshots:Snapshot[]):ViewFact[] {
  const points=snapshots.map(s=>{
    const details=[];
    if (finite(s.live?.limit_up)) details.push("涨停 "+s.live.limit_up+" 家");
    if (finite(s.live?.broken_rate)) details.push("炸板率 "+percent(s.live.broken_rate));
    if (s.cohort.sample>0 && finite(s.cohort.median)) details.push("昨天涨停的票"+(s.basis==="open"?"开盘":"当时")+"涨幅中位数 "+s.cohort.median+"%（昨日涨停 "+s.cohort.expected+" 只，"+(s.cohort.sample===s.cohort.expected?"报价都取到了":"取到报价 "+s.cohort.sample+" 只")+"）");
    return details.length ? s.slot+" "+details.join("，") : "";
  }).filter(Boolean);
  const source="盘中情绪池和昨天涨停的票 · "+snapshots.map(s=>s.captured_at).join("、");
  const facts:ViewFact[]=points.length ? [{id:"day-path",group:"intraday",label:"当日已留档的盘中变化",text:points.join("；")+"。",source}] : [];
  if(snapshots.length>1) {
    const levels=snapshots.flatMap(s=>{
      const details=[];
      if(finite(s.live?.highest_board)) details.push("当时最高 "+s.live.highest_board+" 板");
      if(finite(s.live?.consec_count)) details.push("连板 "+s.live.consec_count+" 家");
      const front=(s.cohort.top_boards??[]).filter(stock=>finite(stock.pct)).slice(0,3)
        .map(stock=>stock.name+" "+stock.pct+"%");
      if(front.length) details.push("昨天最高板那几只 "+front.join("、"));
      return details.length ? [s.slot+" "+details.join("，")] : [];
    });
    if(levels.length) facts.push({id:"day-leader-path",group:"leaders",label:"连板梯队与昨日高标的盘中变化",source,text:levels.join("；")+"。"});
  }
  return facts;
}

function throughSlot(s:Snapshot,trail:Snapshot[]):ViewFrame {
  const base=intradayViewFrame(s);
  const facts=intradayPath(trail), source="昨天涨停的票 · "+s.captured_at;
  const breadth=s.marketBreadth;
  if(breadth && Date.parse(breadth.observedAt)<=Date.parse(s.captured_at)) facts.push({id:"intraday-breadth",group:"breadth",label:"沪深京当时有效行情的涨跌分布",
    text:`沪深京名单 ${breadth.expected} 只，其中 ${breadth.sample} 只有当时有效行情，上涨 ${breadth.up} 只、下跌 ${breadth.down} 只、平盘 ${breadth.flat} 只。`,
    source:"全市场扫描 · "+breadth.observedAt});
  const {cohort,live}=s;
  if (cohort.sample>0) {
    facts.push({id:"intraday-feedback",group:"emotion",label:"昨日强势股的盈亏分布",source,
      text:`昨日涨停的 ${cohort.expected} 只中有 ${cohort.sample} 只有效报价，${cohort.up_count} 只上涨，${cohort.down_count} 只下跌，${cohort.deep_loss_5} 只跌幅至少 5%，涨幅中位数 ${cohort.median}%。`});
    const tiers=Object.entries(cohort.by_tier??{}).filter(([,tier])=>tier.sample>0).map(([name,tier])=>`昨日${name}组 ${tier.sample} 只，涨幅中位数 ${tier.median}%，收红比例 ${percent(tier.up_rate)}`);
    if(tiers.length) facts.push({id:"intraday-tiers",group:"leaders",label:"昨日各梯队的当场反馈",source,text:tiers.join("；")+"。"});
    const front=(cohort.top_boards??[]).filter(stock=>finite(stock.pct)).map(stock=>`${stock.name}（${stock.code}）昨日 ${stock.boards} 板，当时涨幅 ${stock.pct}%`);
    if(front.length) facts.push({id:"intraday-leaders",group:"leaders",label:"昨日最高板的当场反馈",source,text:front.join("；")+"。"});
  }
  if(live) {
    const levels=[[live.limit_down,"跌停","家"],[live.broken,"炸板","家"],[live.highest_board,"最高连板","板"],[live.consec_count,"连板","家"]] as const;
    const rows=levels.flatMap(([value,label,unit])=>finite(value)?[label+" "+value+" "+unit]:[]);
    if(finite(live.promotion_1to2)) rows.push("一进二晋级率 "+percent(live.promotion_1to2));
    if(finite(live.seal_rate)) rows.push("封板率 "+percent(live.seal_rate));
    if(rows.length) facts.push({id:"intraday-ladder",group:"emotion",label:"盘中连板与封板质量",source:"盘中情绪三池 · "+s.captured_at,text:rows.join("，")+"。"});
  }
  const gaps=[...base.gaps];
  if(!facts.some(f=>f.group==="breadth")) gaps.push("当时未留档全市场涨跌家数。");
  return seal({date:s.date,slot:s.slot,asOf:s.captured_at,kind:"intraday",marketScope:"as-of",facts:[...facts,...grouped(base.facts)],candidates:base.candidates,gaps});
}

const reviewGroups:Record<string,MarketGroup>={
  index:"index","index-intraday":"intraday","breadth-counts":"breadth","breadth-distribution":"breadth",
  "theme-structure":"themes",emotion:"emotion",facts:"emotion","broken-pool":"emotion",structure:"leaders",
  "board-flow":"flows","dragon-net":"flows",margin:"flows",turnover:"leaders",abnormal:"events",
  "session-events":"events",firstboard:"leaders",rotation:"themes",volume:"index",ladder:"leaders",path:"intraday",
  breadth:"breadth",feedback:"emotion","index-ohlc":"index",themes:"themes",amount:"index",dragon:"flows",
};
function tradingDayFrame(date:string,base:ViewFrame|null,market:MarketFrame,snapshots:Snapshot[]):ViewFrame|null {
  const facts:ViewFact[]=market.reviewEvidence.map(e=>({id:"day-"+e.key,group:reviewGroups[e.key],label:e.title,
    text:(e.date!==date?"数据所属日 "+e.date+"。":"")+e.text,source:e.source+" · "+e.date}));
  if(finite(market.turnover)) facts.push({id:"day-volume",group:"index",label:"沪深京成交额",text:"沪深京三地合计成交 "+(market.turnover/1e8).toFixed(2)+" 亿元。",source:market.sources.cn_market_breadth_history!});
  const ladder=[];
  if(finite(market.height)) ladder.push("收盘最高连板 "+market.height+" 板");
  if(finite(market.promotion)) ladder.push("一进二晋级率 "+percent(market.promotion));
  if(ladder.length) facts.push({id:"day-ladder",group:"leaders",label:"收盘连板梯队",text:ladder.join("，")+"。",source:market.sources.cn_shortline_daily!});
  if(!base && !facts.length) return null;
  const latest=Math.max(...[...market.fetchedAt,...(base?[base.asOf]:[]),...snapshots.map(s=>s.captured_at)].map(Date.parse));
  const later=localClock(new Date(latest),"Asia/Shanghai").day!==date;
  const gaps=[...(base?.gaps??[]),...market.gaps,...market.reviewGaps];
  if(!snapshots.length) gaps.push("当天没有定点留档的盘中情绪和昨日强势股反馈。");
  if(later && !gaps.some(g=>g.includes("事后重看"))) gaps.push("部分资料于交易日后补采，收盘版可用于事后重看。");
  return seal({date,slot:later?"补采收盘":"收盘",asOf:new Date(latest).toISOString(),kind:"close",marketScope:"full-day",
    facts:[...facts,...intradayPath(snapshots),...grouped(base?.facts??[])],candidates:base?.candidates??[],gaps:[...new Set(gaps)]});
}

function savedCloses(ctx:ServiceContext,date:string,now:number) {
  const dir=safePath(ctx,"mentor-view-frames",date);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(n=>/^\d{4}-\d{2}-\d{2}-close-[0-9a-f]{16}\.json$/.test(n)).flatMap(n=>{
    const row=readJsonIfExists<ViewFrame>(safePath(ctx,"mentor-view-frames",date,n));
    if (!row || row.date!==date || row.kind!=="close" || row.id+".json"!==n || !(Date.parse(row.asOf)<=now)
      || !Array.isArray(row.facts) || !Array.isArray(row.gaps) || !Array.isArray(row.candidates)) return [];
    return [row];
  });
}

/** 收盘的情绪读数,或连板天梯(题材由它按题材线数) */
async function closeSource(ctx:ServiceContext,date:string,endpoint:string,now:Date,signal:AbortSignal,fetch:typeof fetchEndpoint,budgetMs:number) {
  const cached=cachedMarketSource(ctx.dataRoot,endpoint,date);
  const rows=settledRows(cached,date,now.getTime());
  const ready=endpoint===LINE_LADDER ? rows.length>0 : rows.some(row=>["limit_up_count","broken_rate","money_effect_median_ret"].includes(row.field??"") && finite(row.value));
  if (ready || rows.length && now.getTime()-Date.parse(cached!.fetched_at)<300_000) return cached;
  if (date<retentionFloor(now) || budgetMs<1000) return cached;
  try {
    // 天梯要对两个交易日的涨停池和涨停原因，空安装明显慢于日历/情绪读数。
    return await fetch(ctx,{endpoint,args:{date},consistency:{mode:"fresh"},signal,timeout_ms:Math.min(budgetMs,endpoint===LINE_LADDER?48_000:22_000)});
  } catch {
    signal.throwIfAborted();
    return cached;
  }
}

// 日历取不到时，只返回确实留有数据的日子；周末、休市或网络中断都不虚构当场截面。
function latestRecordedDay(ctx:ServiceContext,now:Date) {
  const today=localClock(now,"Asia/Shanghai").day;
  const directories=["mentor-view-frames","shortline/intraday"].flatMap(folder=>{
    const p=safePath(ctx,...folder.split("/"));
    return fs.existsSync(p)?fs.readdirSync(p).filter(d=>validDate(d) && d<=today):[];
  });
  const day=new Date(today+"T00:00:00Z");
  for (let i=0;i<35;i++,day.setUTCDate(day.getUTCDate()-1)) {
    const d=day.toISOString().slice(0,10);
    if (settledRows(cachedMarketSource(ctx.dataRoot,LINE_LADDER,d),d,now.getTime()).length ||
        settledRows(cachedMarketSource(ctx.dataRoot,dailyEndpoint,d),d,now.getTime()).length) {directories.push(d);break;}
  }
  return [...new Set(directories)].sort().reverse().find(d=>
    archivedIntradayFrames(ctx,d,now.getTime()).length>0 || savedCloses(ctx,d,now.getTime()).length>0 ||
    settledRows(cachedMarketSource(ctx.dataRoot,LINE_LADDER,d),d,now.getTime()).length>0 ||
    settledRows(cachedMarketSource(ctx.dataRoot,dailyEndpoint,d),d,now.getTime()).length>0);
}

function validIntraday(s:Snapshot,now:number) {
  const acquired=new Date(s.captured_at);
  return acquired.getTime()<=now && localClock(acquired,"Asia/Shanghai").day===s.date && validWindow(s.slot,localClock(acquired,"Asia/Shanghai").hm);
}
export function archivedIntradayFrames(ctx:ServiceContext,date:string,now:number):ViewFrame[] {
  if (!validDate(date)) return [];
  const trail=loadDay(ctx.dataRoot,date).snapshots.filter(s=>s.date===date && validIntraday(s,now)).sort((a,b)=>Date.parse(a.captured_at)-Date.parse(b.captured_at));
  return trail.map((s,i)=>throughSlot(s,trail.slice(0,i+1)));
}
function lastWeekday(date:string,beforeClose:boolean) {
  const d=new Date(date+"T00:00:00Z");
  if (beforeClose) d.setUTCDate(d.getUTCDate()-1);
  while (isWeekend(d.toISOString().slice(0,10))) d.setUTCDate(d.getUTCDate()-1);
  return d.toISOString().slice(0,10);
}

export async function readMentorViewFrames(ctx:ServiceContext,request:FrameRequest,signal:AbortSignal,deps:FrameDeps={}):Promise<FrameResult> {
  const deadline=Date.now()+54_000;
  const now=deps.now ?? new Date(), clock=localClock(now,"Asia/Shanghai"),gaps:string[]=[];
  const fetch=deps.fetch ?? fetchEndpoint;
  let date=request.date ?? request.frameId?.slice(0,10);
  if (date!==undefined && (!validDate(date) || date>clock.day)) throw new ServiceError("bad_query","请选择有效的交易日期。");
  if (!date) {
    if (archivedIntradayFrames(ctx,clock.day,now.getTime()).length) date=clock.day;
    else {
      date=cachedReviewDay(ctx,now) ?? undefined;
      if (!date) {
        const cal=await fetchTodayCalendar(ctx,clock.day,(c,r)=>fetch(c,{...r,timeout_ms:8_000}),signal);
        if (cal) {
          const resolved=resolveSession(cal).review_date;
          if (validDate(resolved) && resolved<=clock.day && !isWeekend(resolved)) date=resolved;
        }
      }
      if (!date) {
        // 日历断开时，工作日只用作取数探针。日历日与业务日不匹配的结果不会建帧。
        date=lastWeekday(clock.day,clock.hm<"15:00");
        gaps.push("未确认交易日历，按日期核对已结算的真实行情。");
      }
    }
  }
  const loaded=loadDay(ctx.dataRoot,date);
  gaps.push(...loaded.warnings);
  const byId=new Map<string,ViewFrame>();
  const trail=loaded.snapshots.filter(s=>s.date===date && validIntraday(s,now.getTime())).sort((a,b)=>Date.parse(a.captured_at)-Date.parse(b.captured_at));
  for (const [i,s] of trail.entries()) {
    const old=request.frameId ? intradayViewFrame(s) : null;
    const f=old && old.id===request.frameId ? old : throughSlot(s,trail.slice(0,i+1));
    byId.set(f.id,f);
    if(!request.frameId) {
      const file=safePath(ctx,"mentor-view-frames",date,f.id+".json");
      if(!fs.existsSync(file)) writeNewJson(file,f);
    }
  }
  if(request.frameId && /^\d{4}-\d{2}-\d{2}-intraday-[0-9a-f]{16}$/.test(request.frameId) && !byId.has(request.frameId)) {
    const frozen=readJsonIfExists<ViewFrame>(safePath(ctx,"mentor-view-frames",date,request.frameId+".json"));
    if(frozen?.date===date && frozen.id===request.frameId && frozen.kind==="intraday" && Date.parse(frozen.asOf)<=now.getTime()
      && Array.isArray(frozen.facts) && Array.isArray(frozen.candidates) && Array.isArray(frozen.gaps)) byId.set(frozen.id,frozen);
  }
  for (const frame of savedCloses(ctx,date,now.getTime())) byId.set(frame.id,frame);
  const closePossible=!isWeekend(date) && (date<clock.day || clock.hm>="15:00");
  let current:ViewFrame|null=null;
  if (closePossible) {
    const day=date;
    const core=(async()=>{
      const themesFrom=(ladder:FetchResult|null)=>lineThemes(ctx.dataRoot,day,ladder).source;
      if(request.frameId) return {daily:cachedMarketSource(ctx.dataRoot,dailyEndpoint,day),themes:themesFrom(savedLadder(ctx.dataRoot,day))};
      // 两张核心表共用涨停池上游，顺取。独立的全日资料可同时载入。
      const themes=themesFrom(await closeSource(ctx,day,LINE_LADDER,now,signal,fetch,deadline-Date.now()));
      const daily=await closeSource(ctx,day,dailyEndpoint,now,signal,fetch,deadline-Date.now());
      return {daily,themes};
    })();
    const [{daily,themes},market]=await Promise.all([core,viewDayMarket(ctx,date,signal,core,{fetch,now:deps.now,deadline:request.frameId?0:deadline})]);
    const base=closeViewFrame(date,daily,themes,deps.now?.getTime() ?? Date.now());
    const frame=request.frameId && base?.id===request.frameId ? base : tradingDayFrame(date,base,market,trail);
    current=frame;
    if (frame && !byId.has(frame.id)) {
      writeNewJson(safePath(ctx,"mentor-view-frames",date,frame.id+".json"),frame);
      byId.set(frame.id,frame);
    }
  }
  const all=[...byId.values()].sort((a,b)=>Date.parse(a.asOf)-Date.parse(b.asOf) || Number(!!a.marketScope)-Number(!!b.marketScope) || a.id.localeCompare(b.id));
  const latest=all.at(-1);
  const selected=request.frameId ? byId.get(request.frameId) : current && current.asOf===latest?.asOf ? byId.get(current.id) : latest;
  if (request.frameId && !selected) throw new ServiceError("bad_query","找不到指定的行情截面，请重新选择时点。");
  if (!selected && !request.date && !request.frameId) {
    const previous=latestRecordedDay(ctx,now);
    if (previous && previous!==date) {
      const result=await readMentorViewFrames(ctx,{date:previous},signal,deps);
      return {...result,gaps:[...gaps,`${date} 无可核验行情，显示最近留档的 ${previous}。`,...result.gaps]};
    }
  }
  if (!selected) gaps.push(closePossible
    ? `${date} 没有当场盘中归档，也未取得可核验的已结算行情。可重试行情来源，或选择已有归档的交易日。`
    : `${date} 尚无当场采集的行情截面。可选择上一收盘日，或在下一采集时点后刷新。`);
  // 同一实际时刻补全资料可得到新版。列表只占一行，已经钉住的版本仍按原 ID 回放。
  const timeline=new Map<string,ViewFrame>();
  const key=(f:ViewFrame)=>f.kind+"|"+f.slot+"|"+f.asOf;
  for(const f of all) timeline.set(key(f),f);
  if(current) timeline.set(key(current),current);
  if(selected) timeline.set(key(selected),selected);
  const visible=[...timeline.values()];
  const frames=selected ? visible.slice(0,visible.indexOf(selected)+1) : [];
  return {date,available:visible.map(({id,slot,asOf,kind})=>({id,slot,asOf,kind})),frames,selected:selected ?? null,gaps};
}
