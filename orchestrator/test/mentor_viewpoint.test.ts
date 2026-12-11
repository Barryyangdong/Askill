import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { askViewpoint, mentorViewpoint } from "../src/finance/mentor_viewpoint.ts";
import { directionConditions, reviewIntradayWatches, saveVersion, updateViewWatch, visibleWatches } from "../src/finance/mentor_view_observations.ts";
import { continuityLeader, viewpointEvidence } from "../src/finance/mentor_view_evidence.ts";
import { buildMentorPlaybook } from "../src/finance/mentor_playbook.ts";
import {publicMethodsEdition, sampleThemeRule} from "./helpers/mentor_edition.ts";
import { readMarketThroughMentor } from "../src/finance/mentor_market_readout.ts";
import type { MentorMarketWindow } from "../src/finance/mentor_market_window.ts";
import { fileURLToPath } from "node:url";
import type { readMentorViewFrames, ViewFrame } from "../src/finance/mentor_view_frames.ts";
import { mentorRoute, type MentorPack } from "../src/finance/mentors.ts";
import type { lightChatTurn } from "../src/light_chat.ts";

const pack:MentorPack={id:"example",name:"样例",summary:"",version:"1",methods:[],cases:[],
  quotes:[{date:"2018-02-05 15:00",text:"先看主流形成，再等分歧。",source:"本人原帖",url:"https://example.org/post"},
    {date:"2025-06-03 14:00",text:"此时才公开的午后判断",source:"午后原帖",url:"https://example.org/late"}]};
// Use the same packaged rule and holdout evidence as the product, with a tiny market fixture.
const realPack:MentorPack=JSON.parse(fs.readFileSync(fileURLToPath(new URL("../../knowledge/mentors/tgb-1116585.json",import.meta.url)),"utf8"));
const historicalBook=buildMentorPlaybook(realPack,"2025-06-03T09:30:00+08:00");
const buildTestBook=()=>{
  if (publicMethodsEdition) return {mentorId:pack.id,version:"fixture",rules:[sampleThemeRule],episodes:[]};
  const rules=historicalBook.rules.filter(r=>r.id==="theme-continuity" && r.status==="tested");
  assert.equal(rules.length,1);
  return {...historicalBook,mentorId:pack.id,rules};
};
const date="2025-06-03";
const makeFrame=(id:string,slot:string,up:number,group="frozen"):ViewFrame=>({
  date,id,slot,asOf:date+"T"+slot+":00+08:00",kind:"intraday",gaps:[],
  candidates:[{id:"robot",name:"机器人",scope:"固定组",source:"示例源",members:[{name:"样本股",code:"600000"}],
    membershipId:group,numerator:up,denominator:8,expected:8,limitUp:null,factIds:["group"]}],
  facts:[{id:"group",label:"机器人同组",text:"固定组高于昨收 "+up+"/8 只。",source:"定点行情"}],
});
const all=[makeFrame("a","09:35",2),makeFrame("b","10:00",6),makeFrame("c","11:30",3),makeFrame("d","14:00",7)];
const read:typeof readMentorViewFrames=async (_ctx,input)=>{
  const selected=all.find(f=>f.id===input.frameId) ?? all[all.length-1];
  return {date,selected,available:all.map(({id,slot,asOf,kind})=>({id,slot,asOf,kind})),frames:all.slice(0,all.indexOf(selected)+1),gaps:[]};
};
function setup(t:test.TestContext) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-views-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return {repoRoot:root,dataRoot:root,node:process.execPath,python:"python"};
}
test("同人同帧的模型结果去重、冻结并隔离模型与午后资料",async t=>{
  const ctx=setup(t);
  let calls=0;
  const run:typeof lightChatTurn=async (opts,req)=>{
    calls++;
    const data=JSON.parse(opts.contextText!);
    for(const value of ["偏进攻","有条件观察","等待","偏防守","主攻观察","备选","回避","前排核心待核","容量中军待核","同组跟随","后排补涨待核","题材代表样本"])
      assert.ok(req.message.includes("「"+value+"」"),"CLI 提示应包含有效中文枚举 "+value);
    assert.match(req.message,/来源编号只放 evidenceIds/);
    assert.match(req.message,/本次缺少连续三个交易日/);
    assert.doesNotMatch(opts.contextText!,/午后判断/);
    const person=data.来源.find((s:{kind:string})=>s.kind==="人物打法").id;
    assert.ok(opts.outputSchema);
    const evidenceIds=[person,data.候选[0].factIds[0]];
    const reply=JSON.stringify({stance:"有条件观察",lens:"分歧",headline:"先观察机器人",summary:"机器人这组已经有股票往上走，我先看有分歧的时候这股劲能不能传开。",
      reconsider:"要是接下来只剩前排在涨，我就先把它放一边。",
      evidenceIds,directions:[{candidateId:data.候选[0].candidateId,role:"同组跟随",rank:"等待",play:"观察机器人组的后续跟随。",evidenceIds}]});
    return {reply,redacted:0,duration_ms:1,session:"unit"};
  };
  const req={date,frameId:"b",llm:{provider:"codex",model:"demo"}};
  const [a,b]=await Promise.all([mentorViewpoint(ctx,pack,req,run,read,buildTestBook),mentorViewpoint(ctx,pack,req,run,read,buildTestBook)]);
  assert.equal(calls,1);assert.equal(a.view?.mode,"ai");assert.equal(b.view?.id,a.view?.id);
  assert.equal((await mentorViewpoint(ctx,pack,{date,frameId:"b"},run,read,buildTestBook)).view?.id,a.view?.id);
  assert.equal((await mentorViewpoint(ctx,pack,{...req,llm:{provider:"codex",model:"other"}},run,read,buildTestBook)).view?.mode,"ai");
  assert.equal(calls,2);
  const past=await mentorViewpoint(ctx,pack,{date,frameId:"a"},run,read);
  assert.equal(past.view?.mode,"rules");assert.ok(past.history.every(h=>h.frameId==="a"));
  await assert.rejects(mentorViewpoint(ctx,pack,{date,frameId:"a",viewId:a.view!.id},run,read),/不对应/);
});
test("匿名规则不能冒充模型，虚构引用不能发布，补采截面封顶到交易日",async t=>{
  const ctx=setup(t);
  const broken:typeof lightChatTurn=async ()=>({reply:"{}",redacted:0,session:"mock",duration_ms:0});
  const offline=await mentorViewpoint(ctx,pack,{date,frameId:"a",llm:{provider:"broken"}},broken,read,buildTestBook);
  assert.equal(offline.view?.mode,"rules");assert.match(offline.view!.notice,/未发布/);
  const loaded=await mentorViewpoint(ctx,pack,{date,frameId:"a"},broken,read,buildTestBook);
  assert.doesNotMatch(loaded.view!.notice,/未发布/);
  const e=viewpointEvidence(buildTestBook(),all[0]);assert.ok(e.every(s=>!s.text.includes("午后判断")));
  const late={...all[0],asOf:"2025-06-04T16:00:00+08:00"};
  const futurePack:MentorPack={...pack,quotes:[...pack.quotes,{date:"2025-06-04 09:30",text:"次日新资料",source:"次日",url:"https://example.org/future"}]};
  const backfill=await mentorViewpoint(ctx,futurePack,{date},broken,async()=>({date,selected:late,available:[],frames:[late],gaps:[]}));
  assert.ok(backfill.view!.evidence.every(s=>!s.text.includes("次日新资料")));
});
test("结构化观点接受超过三百字的有效摘要与真实跨候选引用；新题材首帧不得主攻",async t=>{
  const ctx=setup(t), frame=makeFrame("b","10:00",6);
  frame.facts=[];
  frame.candidates=Array.from({length:4},(_,i)=>{
    const id="theme"+i, factIds=[id+"a",id+"b",id+"c"];
    for (const fact of factIds) frame.facts.push({id:fact,label:"题材样本",text:"同一观察组部分跟随。",source:"定点行情"});
    return {...all[1].candidates[0],id,factIds};
  });
  const readFrame:typeof readMentorViewFrames=async()=>({date,available:[],frames:[frame],selected:frame,gaps:[]});
  const run:typeof lightChatTurn=async opts=>{
    const data=JSON.parse(opts.contextText!), ids=data.来源.map((s:{id:string})=>s.id);
    assert.equal(ids.length,13);
    return {reply:JSON.stringify({stance:"有条件观察",lens:"分歧",headline:"机器人还要看跟随",summary:"出现分歧，再看群体的反馈与持续性。".repeat(22),
      reconsider:"如果它自己走强，同组反而都掉下去，这条线要往后排。",
      evidenceIds:ids,directions:[{candidateId:"T1",role:"同组跟随",rank:frame.candidates[0].firstSeen?"主攻观察":"等待",play:"观察样本延续。",evidenceIds:["P1","M1"]}]}),
      session:"model",redacted:0,duration_ms:1};
  };
  const input={date,llm:{provider:"cli-codebuddy"}};
  const response=await mentorViewpoint(ctx,pack,input,run,readFrame,buildTestBook);
  assert.equal(response.view?.mode,"ai");assert.equal(response.view.evidenceIds.length,13);
  frame.candidates[0].firstSeen=true; frame.id="first";
  const first=await mentorViewpoint(ctx,pack,input,run,readFrame,buildTestBook);
  assert.equal(first.view?.mode,"rules");assert.match(first.view.notice,/主攻/);
});

test("候选或有反例的方法只能给观察条件，无手册时仅保留公共行情，旧版原样回放",async t=>{
  const ctx=setup(t);
  const req={date,frameId:"b",llm:{provider:"cli-codebuddy"}};
  const never:typeof lightChatTurn=async()=>{assert.fail("没有适用规则时不应调用模型");};
  for(const status of ["candidate","contested"] as const){
    const reader=()=>({...buildTestBook(),rules:buildTestBook().rules.map(r=>({...r,status}))});
    const view=(await mentorViewpoint(ctx,pack,{date,frameId:"b"},never,read,reader)).view!;
    assert.equal(view.mode,"rules");assert.equal(view.readout?.level,status);
    assert.equal(view.evidence.find(e=>e.ruleId)?.methodLevel,status);
    assert.ok(view.directions.every(d=>d.rank==="等待"));
  }
  const raw=(await mentorViewpoint(ctx,pack,req,never,read)).view!;
  assert.equal(raw.mode,"rules");assert.equal(raw.readout?.level,"none");
  assert.doesNotMatch(raw.headline,/机器人/);assert.deepEqual(raw.evidenceIds,[]);
  const reply=await askViewpoint(ctx,pack,{...req,viewId:raw.id,question:"为什么优先回购？"},never);
  assert.match(reply.answer,/没有可应用/);
  const {playbook:_book,...legacy}=raw;
  await saveVersion(ctx,{...legacy,id:"old-cache",basis:"old-basis",mode:"ai",summary:"原来的原话匹配稿"});
  const normal=await mentorViewpoint(ctx,pack,{date,frameId:"b"},never,read);
  assert.notEqual(normal.view?.id,"old-cache");
  const pinned=await mentorViewpoint(ctx,pack,{date,frameId:"b",viewId:"old-cache"},never,read);
  assert.equal(pinned.view?.id,"old-cache");assert.match(pinned.view.notice,/历史稿/);
});

test("盘面相同，手册里的问题决定引用、标题和侧重；全市场证据可独立于题材生成及追问",async t=>{
  const ctx=setup(t), frame=makeFrame("market","14:00",6);
  frame.candidates=[];frame.facts=[];
  const add=(id:string,group:NonNullable<ViewFrame["facts"][number]["group"]>,text:string)=>frame.facts.push({id,label:id,group,text,source:"盘面留档"});
  add("day-index","index","上证指数收涨 2%。");
  add("day-breadth-counts","breadth","上涨 100 家，下跌 200 家。");
  add("money_effect_median_ret","emotion","昨日涨停样本今日涨幅中位数 3%。");
  for(let i=0;i<12;i++) add("flow-"+i,"flows","行业成交数据。");
  add("day-abnormal","events","收盘有个股进入重点监控。");
  const book=buildTestBook(),baseRule=book.rules[0];
  const risk={...book,rules:[{...baseRule,id:"risk-demo",title:"受追捧的股票还有溢价吗",reading:{basis:"firsthand",dimensions:["emotion","breadth"],question:"领涨股还有溢价吗？"},status:"candidate"}]} as typeof book;
  const news={...book,rules:[{...baseRule,id:"news-demo",title:"事件的反馈",reading:{basis:"secondary",dimensions:["events","index"],question:"个股事件是否有大盘响应？"},status:"candidate"}]} as typeof book;
  const a=readMarketThroughMentor(risk,frame.facts),b=readMarketThroughMentor(news,frame.facts);
  assert.deepEqual(a.factIds,["money_effect_median_ret","day-breadth-counts"]);assert.match(a.summary,/多数股票下跌，昨天的涨停组却仍有溢价/);
  assert.deepEqual(b.factIds,["day-abnormal","day-index"]);assert.equal(b.level,"secondary");assert.notEqual(a.headline,b.headline);
  const req={date,llm:{provider:"cli-codebuddy"}};
  const readFrame:typeof readMentorViewFrames=async()=>({date,available:[],frames:[frame],selected:frame,gaps:[]});
  const run:typeof lightChatTurn=async(opts,input)=>{
    const prompt=JSON.parse(opts.contextText!),sources=prompt.来源 ?? prompt.sources;
    const ids=["events","index"].map(g=>sources.find((e:{group?:string})=>e.group===g).id);
    ids.push(sources.find((e:{methodLevel?:string})=>e.methodLevel==="secondary").id);
    const copy="有个股进入重点监控，指数收涨，能否扩散还要看同题材的反应。";
    const obj=input.session==="mentor-viewpoint-followup"?{answer:copy,evidenceIds:ids}:{headline:"个股受监控，观察同组的反馈",summary:copy,reconsider:"如果同组也走弱，需重看风险。",stance:"有条件观察",evidenceIds:ids,directions:[]};
    return {reply:JSON.stringify(obj),session:"test",duration_ms:0,redacted:0};
  };
  const imposter:typeof lightChatTurn=async(opts,input)=>{
    const response=await run(opts,input);
    const obj=JSON.parse(response.reply);obj.headline="我先看监控事件";
    return {...response,reply:JSON.stringify(obj)};
  };
  const rejected=await mentorViewpoint(ctx,pack,req,imposter,readFrame,()=>news);
  assert.equal(rejected.view?.mode,"rules");assert.match(rejected.view.notice,/中性/);
  const answer=await mentorViewpoint(ctx,pack,req,run,readFrame,()=>news);
  assert.equal(answer.view?.mode,"ai");assert.deepEqual(answer.view.directions,[]);assert.equal(answer.view.readout?.level,"secondary");
  assert.ok(answer.view.evidenceIds.includes("day-abnormal"));assert.ok(answer.frame?.facts.every(f=>f.group));
  const follow=await askViewpoint(ctx,pack,{...req,frameId:frame.id,viewId:answer.view.id,question:"监控事件如何看？"},run);
  assert.ok(follow.evidenceIds.includes("day-abnormal"));
});

test("同一盘面的首要提问只取所需证据，题材作为背景维度不会让首板表挤进正文",()=>{
  const book=buildTestBook(), base=book.rules[0], facts:ViewFrame["facts"]=[];
  type Group=NonNullable<ViewFrame["facts"][number]["group"]>;
  const add=(id:string,group:Group,text:string)=>facts.push({id,group,label:id,text,source:"日终资料"});
  add("day-theme-structure","themes","甲题材 涨停 30 只，首板 28只，昨天涨停的 3 只，今天 1 只继续涨停。");
  add("money_effect_median_ret","emotion","昨日涨停样本今日涨幅中位数 6%。");
  add("day-facts","emotion","昨日涨停股有反馈 60只；昨日涨停股跌幅至少 5% 2只。");
  add("day-breadth-counts","breadth","上涨 5200 家，下跌 200 家。");
  add("limit_up_count","emotion","市场涨停 300家。");
  add("day-index","index","沪深成交额 2026-11-27 19800亿元；20 日均量 沪深两市成交额近 20 个交易日均值（avg） 16000亿元。");
  add("day-board-flow","flows","电子（801080） 120亿元；通信（801770） 90亿元。");
  add("day-turnover","leaders","甲股（600001） 80亿元；乙股（600002） 60亿元。");
  const ask=(question:string,dimensions:Group[])=>readMarketThroughMentor({...book,rules:[{...base,title:"观察条件",reading:{basis:"firsthand",question,dimensions},status:"candidate"}]},facts);
  const loss=ask("领跌股的亏钱效应有没有扩散到强股？",["emotion","breadth","leaders","themes"]);
  assert.deepEqual(loss.factIds,["money_effect_median_ret","day-facts","day-breadth-counts"]);
  assert.match(loss.summary,/2 只跌幅至少 5%/);
  const cash=ask("成交量有没有落到一批能持续走强的容量股上？",["index","flows","leaders","themes"]);
  assert.deepEqual(cash.factIds,["day-index","day-board-flow","day-turnover"]);
  assert.match(cash.summary,/19800 亿元，高于近 20 个交易日均额 16000 亿元/);
  const plans=ask("盘面热闹，哪些机会能说清？",["breadth","themes","leaders"]);
  assert.deepEqual(plans.factIds,["day-breadth-counts","limit_up_count"]);
  for(const r of [loss,cash,plans]) assert.doesNotMatch(r.summary,/甲题材|28 只/);
  const continuity=ask("这个题材今天还有多少股票接力？",["themes","leaders"]);
  assert.match(continuity.summary,/首板.*续板/);
});

test("给有效规则换一种说法无需照搬原话；盘中不得把单一事实写成主攻",async t=>{
  const ctx=setup(t);
  const evidenceIds=["P1","M1"];
  const draft={headline:"机器人还要等后排跟上",stance:"有条件观察",summary:"同组已有股票走强，带动性还要等后排给出反馈。",
    reconsider:"如果只剩前排走强，继续观察。",evidenceIds,
    directions:[{candidateId:"T1",rank:"等待",role:"同组跟随",play:"等同组也跟起来，再看这条线。",evidenceIds}]};
  const runWith=(fields:Partial<typeof draft>):typeof lightChatTurn=>async opts=>{
    assert.doesNotMatch(opts.contextText!,/先看主流形成，再等分歧/);
    return {reply:JSON.stringify({...draft,...fields}),session:"test",redacted:0,duration_ms:1};
  };
  const req={date,frameId:"b",llm:{provider:"cli-codebuddy"}};
  for(const change of [
    {summary:"整理者记录的配图文字提示了同组跟随。"},
    {summary:"我今天买了机器人，就等后排走强。"},
    {summary:"机器人是今天的主攻方向。"},
    {headline:"观察一下",summary:"继续观察这一批。",reconsider:"接下来再看。"},
    {stance:"偏进攻"}, {directions:[{...draft.directions[0],rank:"主攻观察"}]},
  ]) assert.equal((await mentorViewpoint(ctx,pack,req,runWith(change),read,buildTestBook)).view?.mode,"rules");
  const current=await mentorViewpoint(ctx,pack,req,runWith({}),read,buildTestBook);
  assert.equal(current.view?.mode,"ai");assert.equal(current.view.summary,draft.summary+draft.reconsider);
});
test("固定组观察钉住原版；失效写入后回看早帧不泄漏且同日反弹不抹去失效",async t=>{
  const ctx=setup(t);
  const request=(frameId:string)=>mentorViewpoint(ctx,pack,{date,frameId},undefined,read);
  const first=(await request("b")).view!;
  const pin={date,frameId:"b",viewId:first.id,directionId:first.directions[0].id,action:"pin"};
  await updateViewWatch(ctx,pack.id,pin);await updateViewWatch(ctx,pack.id,pin);
  const later=await request("d");
  assert.equal(later.watches.length,1);assert.equal(later.watches[0].status,"条件失效");
  assert.match(later.watches[0].reason,/3 只上涨/);
  assert.equal((await request("a")).watches.length,0);
  const initial=await request("b");
  assert.equal(initial.watches[0].events.length,0);assert.equal(initial.watches[0].status,"待确认");
  await updateViewWatch(ctx,pack.id,{action:"remove",watchId:later.watches[0].id});
  assert.equal((await request("d")).watches.length,0);
});
test("收盘复盘只读核对当人当日的盘中观察，严格按复盘资料时间重放",async t=>{
  const ctx=setup(t);
  const first=(await mentorViewpoint(ctx,pack,{date,frameId:"b"},undefined,read)).view!;
  const pin={action:"pin",date,frameId:first.frameId,viewId:first.id,directionId:first.directions[0].id};
  await updateViewWatch(ctx,pack.id,pin);
  const file=path.join(ctx.dataRoot,"mentor-viewpoints","observations.json");
  const before=fs.readFileSync(file,"utf8");
  const check=(name:string,day:string,cutoff:string)=>reviewIntradayWatches(ctx,name,day,cutoff,()=>all);
  assert.deepEqual(await check("other",date,all[3].asOf),[]);
  assert.deepEqual(await check(pack.id,"2025-06-04",all[3].asOf),[]);
  assert.deepEqual(await check(pack.id,date,all[0].asOf),[]);
  assert.equal((await check(pack.id,date,all[1].asOf))[0].status,"待确认");
  const closed=(await check(pack.id,date,all[3].asOf))[0];
  assert.equal(closed.status,"条件失效");
  assert.equal(closed.events.at(-1)?.frameId,all[2].id);
  assert.equal(closed.viewId,first.id);
  assert.equal(fs.readFileSync(file,"utf8"),before);
  await mentorViewpoint(ctx,pack,{date,frameId:"d"},undefined,read);
  assert.deepEqual((await check(pack.id,date,all[1].asOf))[0].events,[]);
  const dir=path.join(ctx.repoRoot,"knowledge","mentors");
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,pack.id+".json"),JSON.stringify(pack));
  const send=(asOf:string)=>mentorRoute(ctx,"POST",[pack.id,"review-observations"],async()=>({date,asOf}));
  assert.deepEqual(await send(all[1].asOf),await check(pack.id,date,all[1].asOf));
  await assert.rejects(send("invalid"),/复盘日期或数据时间无效/);
});
test("两个角色核验不同谓词；隔日首次打开也能从原日留档补核失效",async t=>{
  const ctx=setup(t);
  const b=makeFrame("b","10:00",6);
  const c=makeFrame("c","11:30",6);
  const d=makeFrame("d","14:00",3);
  for (const f of [b,c,d]) {
    f.candidates[0].frontCode="600000";
    f.candidates[0].frontAtLimit=f===b;
  }
  const base=(await mentorViewpoint(ctx,pack,{date,frameId:"b"},undefined,read)).view!;
  const roleVersion=async(id:string,role:string)=>{
    const dir={...base.directions[0],role,id,...directionConditions(b.candidates[0],"intraday",role)};
    const v=await saveVersion(ctx,{...base,id,directions:[dir]});
    await updateViewWatch(ctx,pack.id,{action:"pin",date,frameId:v.frameId,viewId:v.id,directionId:dir.id});
  };
  await roleVersion("front-demo","前排核心待核");await roleVersion("group-demo","同组跟随");
  const statuses=await visibleWatches(ctx,c,[b,c]);
  assert.equal(statuses.find(w=>w.role==="前排核心待核")?.status,"待确认");
  assert.equal(statuses.find(w=>w.role==="同组跟随")?.status,"条件满足");
  const next={...b,id:"next",date:"2025-06-04",asOf:"2025-06-04T10:00:00+08:00"};
  const later=await visibleWatches(ctx,next,[next],()=>[b,c,d]);
  assert.ok(later.every(w=>w.status==="条件失效" && w.events.at(-1)?.frameId==="d"));
});

test("追问只向模型提供选中的已存版本，并拒绝跨帧及未收录的引文", async t => {
  const ctx = setup(t);
  const morning = (await mentorViewpoint(ctx, pack, {date, frameId: "a"}, undefined, read, buildTestBook)).view!;
  await mentorViewpoint(ctx, pack, {date, frameId: "d"}, undefined, read);
  const req = {date, frameId: "a", viewId: morning.id, llm: {provider: "cli-codebuddy"}, question: "还需确认哪项条件？"};
  const person = morning.evidence.find(e => e.kind === "人物打法")!;
  const run: typeof lightChatTurn = async context => {
    const frozen = JSON.parse(context.contextText!);
    assert.equal(frozen.asOf, morning.asOf);
    assert.doesNotMatch(context.contextText!, /午后判断/);
    assert.deepEqual(frozen.sources.map((s: {id: string}) => s.id).sort(), ["M1","P1"]);
    assert.ok(context.outputSchema);
    return {reply: JSON.stringify({answer: "还需确认同组是否持续跟随。", evidenceIds: ["P1", "M1"]}), session: "test", redacted: 0, duration_ms: 1};
  };
  const reply=await askViewpoint(ctx, pack, req, run);
  assert.equal(reply.answer, "还需确认同组是否持续跟随。");assert.deepEqual(reply.evidenceIds,[person.id,"group"]);
  await assert.rejects(askViewpoint(ctx, pack, {...req, frameId: "d"}, run), /对应的观点/);
  await assert.rejects(askViewpoint(ctx, pack, req, async () => ({
    reply: JSON.stringify({answer: "参考另一个截面。", evidenceIds: [person.id, "future"]}),
    session: "test", redacted: 0, duration_ms: 1,
  })), /引用核对/);
});
test("题材排序需要所有比较组的连续三日，单一小样本和全市场近邻都不够",()=>{
  const frame={...all[1],kind:"close" as const,candidates:[{...all[1].candidates[0],limitUp:10},
    {...all[1].candidates[0],id:"chips",name:"芯片",limitUp:10}]};
  const dates=["2025-05-29","2025-05-30",date];
  const window:MentorMarketWindow={current:dates.map((date,i)=>({date,previousDate:dates[i-1]??null,acquiredAt:date+"T15:00+08:00",
    feedback:1,promotion:20,broken:20})),comparison:null,note:"",
    themes:frame.candidates.map((c,i)=>({name:c.name,days:dates.map(date=>({date,limitUp:10,previous:10,continued:i?2:8,firstBoards:i?8:2}))}))};
  const evidence=viewpointEvidence(buildTestBook(),frame,window);
  assert.equal(continuityLeader(frame,window,evidence)?.name,"机器人");
  assert.equal(continuityLeader(frame,window,evidence.filter(e=>e.ruleId!=="theme-continuity")),undefined);
  window.themes[1].days[1].continued=null;
  assert.equal(continuityLeader(frame,window,evidence),undefined);
  for(const [i,theme] of window.themes.entries()){
    for(const day of theme.days){day.limitUp=2;day.previous=2;day.continued=i?0:2;}
    frame.candidates[i].limitUp=2;
  }
  assert.equal(continuityLeader(frame,window,evidence),undefined);
});
test("正文点名的主题可加入观察，模型的其他方向不会挤掉这张卡",async t=>{
  const ctx=setup(t),frame=makeFrame("theme-pinned","10:00",6);
  frame.candidates.push({...frame.candidates[0],name:"算力",id:"compute",factIds:["compute-a"]});
  frame.facts.push({id:"compute-a",label:"算力同组",text:"同组部分个股跟随。",source:"行情"});
  const readFrame:typeof readMentorViewFrames=async()=>({date,frames:[frame],selected:frame,available:[],gaps:[]});
  const run:typeof lightChatTurn=async opts=>{
    const data=JSON.parse(opts.contextText!);
    const reply={headline:"机器人要等同组跟上",summary:"眼前只有部分样本走强。",reconsider:"还要看能不能持续带动同组。",stance:"有条件观察",
      evidenceIds:["P1",...data.候选[0].factIds],directions:[{candidateId:"T2",role:"同组跟随",rank:"等待",play:"等算力同组一起走强。",evidenceIds:["P1",...data.候选[1].factIds]}]};
    return {reply:JSON.stringify(reply),session:"sample",duration_ms:1,redacted:0};
  };
  const saved=(await mentorViewpoint(ctx,pack,{date,llm:{provider:"cli-codebuddy"}},run,readFrame,buildTestBook)).view!;
  assert.equal(saved.mode,"ai");assert.deepEqual(saved.directions.map(d=>d.theme),["机器人","算力"]);
  assert.ok(saved.directions[0].evidenceIds.includes("group"));
});

test("换一个存储：观点各版本和盘中观察进新存储，行为不变，原数据目录下不落文件",async t=>{
  const { filesUnder, swapStore } = await import("./helpers/swap_store.ts");
  const ctx=setup(t);
  const other=swapStore(t,ctx.dataRoot);
  const request=(frameId:string)=>mentorViewpoint(ctx,pack,{date,frameId},undefined,read);
  const first=(await request("b")).view!;
  await updateViewWatch(ctx,pack.id,{date,frameId:"b",viewId:first.id,directionId:first.directions[0].id,action:"pin"});
  const later=await request("d");
  assert.equal(later.watches.length,1);assert.equal(later.watches[0].status,"条件失效");
  assert.ok(fs.existsSync(path.join(other,"mentor-viewpoints","observations.json")));
  assert.ok(fs.existsSync(path.join(other,"mentor-viewpoints",pack.id,date+".json")));
  assert.deepEqual(filesUnder(ctx.dataRoot).filter(f=>f.startsWith("mentor-")),[]);
});
