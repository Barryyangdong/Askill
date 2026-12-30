import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {snapshotKey,writeSnapshot} from "../src/snapshot.ts";
import type {FetchResult} from "../src/service.ts";
import {archivedIntradayFrames,closeViewFrame,intradayViewFrame,readMentorViewFrames} from "../src/finance/mentor_view_frames.ts";
import {frozenThemePlans,measureGroups} from "../src/finance/mentor_view_samples.ts";
import {lineThemes} from "../src/finance/mentor_theme_lines.ts";
import {captureSnapshot,type Quote,type Snapshot} from "../src/finance/shortline/intraday.ts";
import {freshScanBreadth} from "../src/finance/shortline/scan_breadth.ts";

const day="2026-11-27",prev="2026-11-26", sh=(date:string,time:string)=>new Date(date+"T"+time+"+08:00");
const ctxFor=(dataRoot:string)=>({dataRoot,repoRoot:"",python:"",node:process.execPath});
function source(day:string,stamp:string,rows:object[]):FetchResult {
  return {cached:true,duration_ms:0,exit_code:0,out_dir:"",stderr_tail:"",fetched_at:stamp,
    envelope:{status:"ok",extra:{date:day,settled:true},evidence:rows.map(row=>({...row,period:day}))}};
}
/** 那天的连板天梯:甲股 2 板、乙股首板,原因都写「甲题材」 */
const LADDER="cn_shortline_board_ladder";
function ladder(d:string,stamp:string,stocks:[string,string,number,string][]=[["600001","甲股",2,"甲题材"],["600002","乙股",1,"甲题材"]],prev_date="") {
  const res=source(d,stamp,[{field:"limit_up_count",value:stocks.length}]);
  Object.assign(res.envelope.extra as object,{result:{date:d,prev_date,ladder:{available:true,reason_available:true,reason_missing:[],total_limit_up:stocks.length,
    levels:[{boards:1,stocks:stocks.map(([code,name,boards,tags])=>({code,name,boards,label:boards>1?boards+"板":"首板",first_seal:"093000",tags:tags.split("+")}))}]}}});
  return res;
}
/** 题材表(按题材线数出来的那份) */
const themes=(d:string,stamp:string)=>lineThemes("",d,ladder(d,stamp)).source!;
function cache(root:string,key:string,d:string,result:FetchResult) {
  writeSnapshot(root,snapshotKey(key,"",{date:d}),{endpoint:key,symbol:""},result,()=>true);
}
const stamp=(hm:string)=>day.replaceAll("-","")+hm.replace(":","")+"00";
const quote=(time:string):Quote=>({name:"甲股",price:11,last_close:10,open:10.5,change_pct:10,limit_up:11,quote_time:time});
const captureGroups=(root:string,day:string,prev:string,basis:"latest",slot:string,end:Date,quotes:Map<string,Quote>,prior?:ReturnType<typeof frozenThemePlans>)=>
  measureGroups(frozenThemePlans(root,day,prev,slot,end,prior),day,basis,slot,end,quotes);

test("归组冻结开盘前可知的昨日样本；未来、过期报价留空；收盘补采标注获取时刻",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"view-sample-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const pool=ladder(prev,sh(prev,"16:20").toISOString()), now=sh(day,"10:01");
  cache(dir,LADDER,prev,pool);
  const quotes=new Map([["600001",quote(stamp("10:00"))],["600002",quote(stamp("09:52"))]]);
  const groups=captureGroups(dir,day,prev,"latest","10:00",now,quotes);
  assert.equal(groups.length,1);assert.deepEqual(groups[0].members.map(m=>m.pct),[10,null]);assert.equal(groups[0].members[0].atLimit,true);
  quotes.set("600001",quote(stamp("11:30")));
  assert.deepEqual(captureGroups(dir,day,prev,"latest","10:00",now,quotes)[0].members.map(m=>m.pct),[null,null]);
  cache(dir,LADDER,prev,{...pool,fetched_at:sh(day,"12:19").toISOString()});
  assert.deepEqual(captureGroups(dir,day,prev,"latest","10:00",now,quotes),[]);
  assert.equal(captureGroups(dir,day,prev,"latest","11:30",sh(day,"11:31"),quotes,groups)[0].sourceAt,pool.fetched_at);
  assert.equal(closeViewFrame(prev,null,themes(prev,sh(day,"12:19").toISOString()),sh(day,"11:30").getTime()),null);
  const after=closeViewFrame(prev,null,themes(prev,sh(day,"12:19").toISOString()),sh(day,"13:00").getTime());
  assert.equal(after?.slot,"补采收盘");assert.equal(after?.candidates[0].limitUp,2);assert.equal(after?.candidates[0].numerator,null);
});

test("实际定点捕获、按日回放和不可变收盘版本共用同一组契约",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"view-replay-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const ctx=ctxFor(dir),signal=new AbortController().signal;
  cache(dir,LADDER,prev,ladder(prev,sh(prev,"17:10").toISOString()));
  for (const hm of ["09:35","10:00"] as const) {
    const seen=sh(day,hm+":20");
    const acquired=await captureSnapshot(ctx,hm,signal,{clock:()=>seen,fetch:async (_ctx,q)=>{
      if(q.endpoint==="cn_shortline_ladder") return {envelope:{status:"ok",extra:{result:{quote_date:day,sample_date:prev,
        stocks:[{code:"600001",name:"甲股",boards:2},{code:"600002",name:"乙股",boards:1}]}}}};
      if(q.endpoint==="cn_shortline_live") return {envelope:{status:"ok",extra:{result:{date:day,live:{limit_up:10,broken_rate:.2}}}}};
      return {envelope:{status:"ok",evidence:["600001","600002"].flatMap((code,i)=>
        Object.entries({price:i===0||hm==="10:00"?11:9,last_close:10,limit_up_price:11,change_pct:i===0?10:-10,quote_time:stamp(hm)})
          .map(([field,value])=>({field,value,period:day,record_key:"sh"+code})))}};
    }});
    assert.equal(acquired.ok,true);
  }
  const morning=await readMentorViewFrames(ctx,{date:day},signal,{now:sh(day,"10:02")});
  assert.equal(morning.frames.length,2);assert.equal(morning.selected?.candidates[0].numerator,2);
  assert.equal(archivedIntradayFrames(ctx,day,sh(day,"10:00:01").getTime()).length,1,"实际 10:00:20 才取得的截面不能提前使用");
  assert.equal(morning.selected?.candidates[0].frontAtLimit,true);
  assert.equal(morning.selected?.marketScope,"as-of");
  assert.match(morning.selected!.facts.find(f=>f.id==="day-path")!.text,/09:35.*10:00/s);
  assert.match(morning.selected!.facts.at(-1)!.text,/此刻位于涨停价/);
  // 材料里的说法他会照抄进稿子，不用记录用语；涨幅和行情软件一样两位小数，免得核对时对不上
  for (const f of morning.selected!.facts) assert.doesNotMatch(f.label+f.text,/样本|有效高度|快照价/);
  const before=await readMentorViewFrames(ctx,{date:day,frameId:morning.frames[0].id},signal,{now:sh(day,"10:02")});
  assert.equal(before.frames.length,1);assert.equal(before.available.length,2);assert.equal(before.selected?.candidates[0].numerator,1);
  assert.equal(before.selected?.candidates[0].membershipId,morning.selected?.candidates[0].membershipId);
  assert.doesNotMatch(before.selected!.facts.find(f=>f.id==="day-path")!.text,/10:00/);
  const legacy=intradayViewFrame(JSON.parse(fs.readFileSync(path.join(dir,"shortline","intraday",day,"0935.json"),"utf8")));
  const pinned=await readMentorViewFrames(ctx,{date:day,frameId:legacy.id},signal,{now:sh(day,"10:02")});
  assert.deepEqual(pinned.selected,legacy);
  cache(dir,LADDER,day,ladder(day,sh(day,"15:40").toISOString()));
  cache(dir,"cn_shortline_daily",day,source(day,sh(day,"15:35").toISOString(),[{field:"limit_up_count",value:20}]));
  const offline=async()=>{throw new Error("无其他盘面来源");};
  const atClose=await readMentorViewFrames(ctx,{date:day},signal,{now:sh(day,"15:50"),fetch:offline});
  const firstClose=atClose.selected!;
  assert.equal(firstClose.kind,"close");assert.equal(firstClose.candidates[0].limitUp,2);assert.equal(firstClose.asOf,sh(day,"15:40").toISOString());
  cache(dir,"cn_shortline_daily",day,source(day,sh(day,"16:55").toISOString(),[{field:"limit_up_count",value:21}]));
  const later=await readMentorViewFrames(ctx,{date:day},signal,{now:sh(day,"17:00"),fetch:offline});
  assert.notEqual(later.selected?.id,firstClose.id);
  const replay=await readMentorViewFrames(ctx,{date:day,frameId:firstClose.id},signal,{now:sh(day,"17:00")});
  assert.deepEqual(replay.selected,firstClose);
  await assert.rejects(readMentorViewFrames(ctx,{date:day,frameId:"bad"},signal,{now:sh(day,"17:00")}),/找不到/);
});

test("只有盘中已得到的临时归组可新增样本；首见不能确认，下一截面保持初次成员",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"view-emerging-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const first=ladder(day,sh(day,"09:37").toISOString());first.envelope.status="partial";(first.envelope.extra as {settled:boolean}).settled=false;
  cache(dir,LADDER,day,first);
  const plans=frozenThemePlans(dir,day,prev,"10:00",sh(day,"10:00"));
  assert.equal(plans[0].firstSlot,"10:00");
  assert.equal(frozenThemePlans(dir,day,prev,"09:35",sh(day,"09:35")).length,0);
  cache(dir,LADDER,day,ladder(day,sh(day,"15:40").toISOString()));
  const second=frozenThemePlans(dir,day,prev,"11:30",sh(day,"11:30"),plans);
  assert.deepEqual(second,plans);assert.equal(frozenThemePlans(dir,day,prev,"11:30",sh(day,"11:30")).length,0);
  const snapshot:Snapshot={schema:1,date:day,prev_date:prev,slot:"10:00",clock:"10:01:00",drift_minutes:1,basis:"latest",
    captured_at:sh(day,"10:01").toISOString(),gaps:[],live:null,themeGroups:plans,cohort:{expected:2,sample:2,coverage_rate:1,
      avg:0,median:0,up_count:1,down_count:1,up_rate:.5,deep_loss_5:0,by_tier:{},top_board_level:2,top_boards:[]}};
  assert.equal(intradayViewFrame(snapshot).candidates[0].firstSeen,true);
  const long=intradayViewFrame({...snapshot,themeGroups:plans.map(g=>({...g,members:g.members.map(m=>({...m,pct:3.6422,quoteTime:sh(day,"10:00").toISOString()}))}))});
  assert.match(long.facts.at(-1)!.text,/此刻较昨收 3\.64%/,"涨幅写两位小数：原来带四位，他照行情软件说 3.64%，核对时却标成没对上");
  assert.equal(intradayViewFrame({...snapshot,slot:"11:30",captured_at:sh(day,"11:30").toISOString(),themeGroups:second}).candidates[0].firstSeen,false);
});

test("同一条线的几种写法并在一起数;换了写法不当成盘中新出现的题材",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"view-lines-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  cache(dir,LADDER,prev,ladder(prev,sh(prev,"17:10").toISOString(),[["600001","甲股",2,"人形机器人"],["600002","乙股",1,"人形机器人+减速器"],["600003","丙股",1,"算力租赁"]]));
  const live=ladder(day,sh(day,"09:37").toISOString(),[["600004","丁股",1,"机器人概念"],["600005","戊股",1,"机器人"],["600006","己股",1,"固态电池"]],prev);
  live.envelope.status="partial";(live.envelope.extra as {settled:boolean}).settled=false;
  cache(dir,LADDER,day,live);
  const plans=frozenThemePlans(dir,day,prev,"10:00",sh(day,"10:00"));
  // 昨天叫「人形机器人」,今天并成了「机器人」:还是那条线,新加进来的只有固态电池
  assert.deepEqual(plans.map(g=>[g.name,g.sourceDay,g.firstSlot]),[["人形机器人",prev,undefined],["算力租赁",prev,undefined],["固态电池",day,"10:00"]]);
  // 收盘的截面:写明并了哪几种写法、昨天的票今天剩几只
  const shut=ladder(day,sh(day,"17:05").toISOString(),[["600001","甲股",3,"人形机器人"],["600004","丁股",1,"机器人概念"],["600005","戊股",1,"机器人"]],prev);
  const frame=closeViewFrame(day,null,lineThemes(dir,day,shut).source,sh(day,"18:00").getTime())!;
  assert.deepEqual(frame.candidates.filter(c=>c.limitUp).map(c=>[c.name,c.limitUp]),[["机器人",3]]);
  assert.match(frame.facts[0]!.text,/^机器人 涨停 3 只。原因的写法有 机器人 1 只、机器人概念 1 只、人形机器人 1 只（一只票可以有几种写法，不能相加）。上个交易日涨停的 2 只里，今天继续涨停 1 只。/);
});

test("周末空安装、交易日盘前、长假日历与当日无快照时，不把上次收盘冒充今日",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"view-calendar-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const ctx=ctxFor(dir),signal=new AbortController().signal;
  for(const [date,time,review,isTrading] of [["2026-11-28","10:30",day,false],[day,"09:15",prev,true],["2026-10-05","13:10","2026-09-30",false]] as const){
    const now=sh(date,time),stamp=now.toISOString(),calls:string[]=[],dates:unknown[]=[];
    const fetch:NonNullable<Parameters<typeof readMentorViewFrames>[3]>["fetch"]=async (_ctx,req)=>{
      calls.push(req.endpoint);
      if(req.endpoint==="fetch_trade_calendar") return source(date,stamp,Object.entries({last_trading_day:isTrading?date:review,previous_trading_day:review,
        is_today_trading_day:isTrading,session_phase:isTrading?"pre_open":"non_trading_day"}).map(([field,value])=>({field,value})));
      dates.push(req.args?.date??req.args?.day??req.args?.end);
      if(req.endpoint==="cn_shortline_daily") return source(review,stamp,[{field:"limit_up_count",value:21}]);
      if(req.endpoint===LADDER) return ladder(review,stamp);
      throw new Error("缺乏其他交易日数据");
    };
    const r=await readMentorViewFrames(ctx,{},signal,{now,fetch});
    assert.equal(r.date,review);assert.equal(r.selected?.candidates.length,1);
    assert.equal(r.selected?.asOf,stamp);assert.equal(r.selected?.slot,"补采收盘");
    for (const required of ["fetch_trade_calendar","cn_shortline_daily",LADDER,"em_market_trend","cn_market_breadth_history","cn_review_industry_close"]) assert.ok(calls.includes(required));
    assert.ok(dates.every(value=>value===review));
    assert.ok(!calls.includes("cn_shortline_live") && !calls.includes("cn_review_dragon"),"历史日期不请求实时或披露时点无法回溯的来源");
  }
  const emptyHoliday=await readMentorViewFrames(ctx,{date:"2026-10-03"},signal,{now:sh("2026-10-05","13:10"),fetch:async()=>{throw Error("不应取周末定稿")}});
  assert.equal(emptyHoliday.selected,null);
});

test("空安装日历单点故障时用星期五请求作为探针，只有日期匹配的真实收盘才可见",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"view-weekend-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const ctx=ctxFor(dir),signal=new AbortController().signal,now=sh("2026-11-28","10:30");
  const result=await readMentorViewFrames(ctx,{},signal,{now,fetch:async(_ctx,req)=>{
    if(req.endpoint==="fetch_trade_calendar") throw new Error("缺日历");
    assert.equal(req.args?.date,day);
    return req.endpoint===LADDER?ladder(day,now.toISOString()):source(prev,now.toISOString(),[{field:"limit_up_count",value:99}]);
  }});
  assert.equal(result.date,day);assert.equal(result.selected?.candidates[0].limitUp,2);
  assert.equal(result.selected?.facts.some(f=>f.text.includes("99")),false);
});

test("未打开过复盘页也会采集全日来源；没有题材仍可从独立盘面建帧，未来资料留空",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"day-sources-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const now=sh(day,"18:00"), stamp=sh(day,"17:05").toISOString(), signal=new AbortController().signal;
  const result=await readMentorViewFrames(ctxFor(dir),{date:day},signal,{now,fetch:async(_ctx,req)=>{
    if(req.endpoint==="cn_market_breadth_history") {
      const evidence=["SH","SZ","BJ"].flatMap(ex=>Object.entries({market_up_count:2,market_down_count:1,market_flat_count:0,market_turnover_amount:1e8})
        .map(([field,value])=>({record_key:"exchange|"+ex,field,value,source:"tdx"})));
      const res=source(day,stamp,evidence);
      res.envelope.extra={date:day,exchange_close_dates:{SH:day,SZ:day,BJ:day}};
      return res;
    }
    if(req.endpoint==="cn_shortline_facts") return source(day,stamp,[{field:"limit_down_count",value:0},{field:"event",value:"昨日高标跌停"}]);
    if(req.endpoint==="cn_review_abnormal") return source(day,sh(day,"19:01").toISOString(),[{field:"review_abnormal_monitor_count",value:99}]);
    throw new Error("此来源无可用数据");
  }});
  const frame=result.selected!;
  assert.equal(frame.marketScope,"full-day");
  assert.equal(frame.candidates.length,0);
  assert.equal(frame.asOf,stamp);
  assert.match(frame.facts.find(f=>f.group==="breadth")!.text,/上涨 6 家，下跌 3 家/);
  assert.match(frame.facts.find(f=>f.id==="day-volume")!.text,/3.00 亿元/);
  assert.match(frame.facts.find(f=>f.id==="day-facts")!.text,/跌停 0/);
  assert.ok(frame.facts.some(f=>f.id==="day-session-events" && f.group==="events"));
  assert.ok(!frame.facts.some(f=>f.id==="day-abnormal"));
});

test("仅采集时刻有效的扫描报价参与盘中涨跌家数，缺报与过期不会算作平盘",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"view-breadth-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const now=sh(day,"10:00:30"), observedAt=sh(day,"10:00:20").toISOString();
  const quotes=[["sh600001",2,"10:00"],["sz000002",0,"10:00"],["bj800001",-2,"09:55"],["sz000003",-1,"10:01"]]
    .map(([symbol,pct,hm])=>({symbol,pct,price:10,quote_time:stamp(String(hm))}));
  fs.writeFileSync(path.join(dir,"market-scan.json"),JSON.stringify({day,expected:5,completed_at:observedAt,quotes}));
  assert.deepEqual(freshScanBreadth(ctxFor(dir),day,now),{observedAt,expected:5,sample:2,up:1,down:0,flat:1});
  assert.equal(freshScanBreadth(ctxFor(dir),day,sh(day,"09:59:59")),null);
  assert.equal(freshScanBreadth(ctxFor(dir),day,sh(day,"10:01:30")),null);
});

test("截面编号只按读数算：同样的读数换个取数时间（含隔天补采）编号不变，读数变了编号才变",()=>{
  const daily=(stamp:string,limitUp:number)=>source(prev,stamp,[{field:"limit_up_count",value:limitUp},{field:"broken_rate",value:0.25}]);
  const at=(stamp:string,limitUp=50)=>closeViewFrame(prev,daily(stamp,limitUp),themes(prev,stamp),sh(day,"20:00").getTime())!;
  const first=at(sh(prev,"16:20").toISOString()), again=at(sh(prev,"17:40").toISOString()), nextDay=at(sh(day,"09:10").toISOString());
  assert.notEqual(first.asOf,again.asOf);
  assert.equal(nextDay.slot,"补采收盘");
  assert.equal(again.id,first.id);
  assert.equal(nextDay.id,first.id);
  assert.notEqual(at(sh(prev,"16:20").toISOString(),51).id,first.id);
});
