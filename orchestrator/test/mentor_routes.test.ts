import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mentorRoute } from "../src/finance/mentors.ts";
import { buildMentorInsight } from "../src/finance/mentor_insight.ts";
import { emptyFrame } from "../src/finance/mentor_insight_market.ts";
import { retrieveMentorEvidence } from "../src/finance/mentor_retrieval.ts";
import type {MentorPack, MentorStudyProfile} from "../src/finance/mentors.ts";
import {materialActionCheck} from "../src/finance/mentor_material_validation.ts";
import {mentorToday} from "../src/finance/mentor_market.ts";
import {mentorShortline} from "../src/finance/mentor_shortline.ts";
import {savedSynthesis,synthesizeMentor} from "../src/finance/mentor_interpretation.ts";
import {sha256Text} from "../src/fsutil.ts";

test("公开帖案例可以独立作答，未知持仓保留为空，揭晓按真实披露时间生效",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-public-lesson-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,"knowledge","mentors");fs.mkdirSync(dir,{recursive:true});
  const url="https://m.tgb.cn/a/demo";
  const archivePath="/mentor-archives/first/样例/demo/阅读.html#r123";
  const item={id:"forum-1",evidenceType:"author_post" as const,date:"2018-07-09",nextDate:"2018-07-10",prompt:"依据收盘资料作出判断",
    market:{pct:-0.5,d5:2,d20:1},holdingCount:null,positionPct:null,
    scene:{asOf:"2018-07-09T15:00:00+08:00",metrics:[{key:"indexClose",label:"上证指数收盘",value:2800,unit:"点",definition:"指数当日收盘",source:"指数日线"}],missing:[]},
    context:{text:"降低预期",source:"上日主帖",date:"2018-07-09 15:00",url,archivePath},
    reveal:{action:"open" as const,summary:"公开回复披露了买入龙头的操作",publishedAt:"2018-07-10 15:08",sources:["楼主实盘"],
      sourcePosts:[{title:"实盘",url,archivePath}]}};
  const pack:MentorPack={id:"forum",name:"样例",version:"1",summary:"",methods:[],quotes:[],cases:[item]};
  const file=path.join(dir,"forum.json");fs.writeFileSync(file,JSON.stringify(pack));
  const ctx={repoRoot:root,dataRoot:path.join(root,"local"),python:"python",node:process.execPath};
  const call=(method:string,parts:string[],fields:Record<string,unknown>={})=>mentorRoute(ctx,method,parts,async()=>fields);
  const profile=await call("GET",["forum"]) as MentorStudyProfile;
  assert.ok("cases" in profile && Array.isArray(profile.cases));
  assert.equal(profile.cases[0].evidenceType,"author_post");
  assert.equal(profile.cases[0].context?.date,item.context.date);
  assert.equal(profile.cases[0].positionPct,null);
  assert.equal(profile.cases[0].holdingCount,null);
  assert.equal("reveal" in profile.cases[0],false);
  const result=await call("POST",["forum","attempt"],{caseId:item.id,choice:"unknown",reason:"仓位不详",condition:"观察后续成交"}) as {reveal:typeof item.reveal;feedback:string};
  assert.equal(result.reveal.sourcePosts[0].archivePath,archivePath);
  assert.doesNotMatch(result.feedback,/从空仓/);
  assert.match(result.feedback,/作者公开帖中的自述/);
  const coached=await mentorRoute(ctx,"POST",["forum","coach"],async()=>({caseId:item.id}),{
    today:mentorToday,shortline:mentorShortline,coach:async (_ctx,req)=>{
      assert.match(req.message,/open 表示买入/);
      return {reply:"根据交割单，他满仓新开仓了。",session:"mentor",redacted:0,duration_ms:1};
    },
  });
  assert.match(JSON.stringify(coached),/公开自述/);
  assert.doesNotMatch(JSON.stringify(coached),/新开仓|交割单/);
  const market=buildMentorInsight(pack,item.date,emptyFrame());
  assert.equal(market.status,"partial");
  assert.ok(market.evidence.some(e=>e.kind==="market" && e.text.includes("2800点")));
  const verified = materialActionCheck("如果收盘后仓位超过五成，次日会新开仓。",[{...item,positionPct:100}],"2018-07-12");
  assert.equal(verified?.known,0);
  const search=(day:string)=>retrieveMentorEvidence(pack,buildMentorInsight(pack,day,emptyFrame()),"买入龙头");
  assert.deepEqual(search("2018-07-10"),[]);
  assert.equal(search("2018-07-11")[0]?.caseId,item.id);
  assert.match(search("2018-07-11")[0].text,/作者在公开帖中自述/);
  item.context.date="2018-07-09 15:01";
  fs.writeFileSync(file,JSON.stringify(pack));
  await assert.rejects(call("GET",["forum"]),/资料包格式异常/);
});

test("independent attempts stay blind, survive retries and keep separate revisions", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"mentor-route-"));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const dir = path.join(root,"knowledge","mentors");
  fs.mkdirSync(dir,{recursive:true});
  const pack = {id:"example",name:"样例",summary:"",version:"1",quotes:[],
    cases:[{id:"lesson",date:"2017-05-03",nextDate:"2017-05-04",prompt:"提问",market:{pct:1,d5:1,d20:0},
      positionPct:0,holdingCount:0,reveal:{action:"open",summary:"揭晓专用",sources:["可信原件"]}}]};
  fs.writeFileSync(path.join(dir,"example.json"),JSON.stringify(pack));
  const ctx = {repoRoot:root,dataRoot:path.join(root,"local"),python:"python",node:process.execPath};
  const get = () => mentorRoute(ctx,"GET",["example"],async()=>({}));
  const post = (op:string, fields:Record<string,unknown>) => mentorRoute(ctx,"POST",["example",op],async()=>fields);
  assert.doesNotMatch(JSON.stringify(await get()),/揭晓专用|可信原件/);
  await assert.rejects(post("coach",{caseId:"lesson"}),/先独立提交/);
  const original = {caseId:"lesson",choice:"unknown",reason:"样本太少",condition:"核对市场宽度"};
  const entry = await post("attempt",original);
  assert.match(JSON.stringify(entry),/揭晓专用/);
  assert.deepEqual(await post("attempt",{...original,choice:"open"}),entry);
  await post("revise",{caseId:"lesson",revision:"记录起始仓位"});
  assert.match(JSON.stringify(await get()),/记录起始仓位/);
  assert.match(JSON.stringify(await get()),/样本太少/);
  await assert.rejects(mentorRoute(ctx,"GET",[".."],async()=>({})),/人物编号/);
  assert.deepEqual(fs.readdirSync(path.join(ctx.dataRoot,"mentor-study")).filter(n=>n.endsWith(".json")),["example.json"],"只有这一位人物的学习记录（另有原子更新用的锁文件）");
});

test("speech-only mentor has no exercises or data from other mentors",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-speech-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,"knowledge","mentors");fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,"speech.json"),JSON.stringify({id:"speech",name:"发言",version:"1",summary:"",quotes:[],cases:[]}));
  fs.writeFileSync(path.join(dir,"bad.json"), "{");
  fs.writeFileSync(path.join(dir,"other.json"),JSON.stringify({id:"other",name:"损坏",version:"1",summary:"",quotes:[],cases:[{id:"wrong"}]}));
  const ctx={repoRoot:root,dataRoot:path.join(root,"local"),python:"python",node:process.execPath};
  await assert.rejects(mentorRoute(ctx,"GET",["other"],async()=>({})),/资料包格式异常/);
  assert.deepEqual(await mentorRoute(ctx,"GET",[],async()=>({})),{mentors:[{id:"speech",name:"发言",summary:"",version:"1",quoteCount:0,caseCount:0}]});
  await assert.rejects(mentorRoute(ctx,"POST",["speech","attempt"],async()=>({caseId:"other"})),/未找到历史案例/);
});

test("revealing an analogy labels subsequent work; coach input excludes private answers",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-privacy-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,"knowledge","mentors");fs.mkdirSync(dir,{recursive:true});
  const item={id:"k",date:"2017-06-09",nextDate:"2017-06-12",prompt:"选择",market:{pct:1,d5:0,d20:0},holdingCount:1,positionPct:20,
    reveal:{action:"open",summary:"公开的历史动作",sources:["公开出处"]}};
  fs.writeFileSync(path.join(dir,"person.json"),JSON.stringify({id:"person",name:"案例",version:"2",summary:"",quotes:[],cases:[item]}));
  const ctx={repoRoot:root,dataRoot:path.join(root,"local"),python:"python",node:process.execPath};
  let date="2025-03-03",sent="";
  let status:"ready"|"unavailable"="ready";
  const services={
    shortline:async (_ctx:unknown,date:string)=>({date,groups:[]}),
    today:async()=>({date,status,asOf:date+"T15:00:00+08:00",summary:"公开的历史动作",market:item.market,
      matches:[{caseId:"k",date:item.date,action:"open",summary:"公开的历史动作"}]}),
    coach:async (_ctx:unknown,req:{message:string})=>{sent=req.message;return {reply:"模型追问",session:"mentor",redacted:0,duration_ms:1}},
  };
  const request=(method:string,route:string,body:Record<string,unknown>={})=>mentorRoute(ctx,method,["person",route],async()=>body,services);
  assert.doesNotMatch(JSON.stringify(await request("GET","today")),/公开的历史动作/);
  assert.match(JSON.stringify(await request("POST","today")),/公开的历史动作/);
  const input={caseId:"k",choice:"open",reason:"指数 private-alpha",condition:"如果 private-beta"};
  assert.match(JSON.stringify(await request("POST","attempt",input)),/"hinted":true/);
  assert.match(JSON.stringify(await request("POST","plan",{...input,date,hinted:false})),/"hinted":true/);
  await assert.rejects(request("POST","review",{date,review:"事后复核"}),/下一交易日/);
  date="2025-03-04";
  assert.match(JSON.stringify(await request("POST","review",{date:"2025-03-03",review:"事后复核"})),/事后复核/);
  const plan={...input,date,reason:"独立计划"};
  assert.doesNotMatch(JSON.stringify(await request("GET","today")),/公开的历史动作/);
  assert.match(JSON.stringify(await request("POST","plan",plan)),/"hinted":false/);
  await request("POST","today");
  const retry=await request("POST","plan",{...plan,reason:"重复提交"});
  assert.match(JSON.stringify(retry),/独立计划/);
  const saved=JSON.parse(JSON.stringify(retry));
  assert.deepEqual(saved.market,item.market);
  assert.equal(saved.asOf,"2025-03-04T15:00:00+08:00");
  assert.doesNotMatch(JSON.stringify(retry),/重复提交/);
  date="2025-03-05";
  status="unavailable";
  await assert.rejects(request("POST","plan",{...plan,date}),/完整收盘数据/);
  await request("POST","coach",{caseId:"k"});
  assert.doesNotMatch(sent,/private-|事后复核/);
  assert.match(sent,/提示后作答/);
  assert.match(sent,/提及指数/);
});


test("methods hide evidence roles until opened and preserve the original hint status",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-method-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,"knowledge","mentors");fs.mkdirSync(dir,{recursive:true});
  const ctx={repoRoot:root,dataRoot:path.join(root,"local"),python:"python",node:process.execPath};
  const scene={asOf:"2017-06-09T15:00:00+08:00",metrics:[{key:"width",label:"收盘宽度",value:30,unit:"只",definition:"当日口径",source:"当日行",members:["000001","600002"]}],missing:[]};
  const item={id:"bbb",date:"2017-06-09",nextDate:"2017-06-12",prompt:"选择",market:{pct:1,d5:0,d20:0},holdingCount:1,positionPct:20,scene,
    reveal:{action:"open",summary:"结局已展开",sources:["公开出处"]}};
  const method={id:"practice",title:"区分新开仓",principle:"分辨动作",limits:"语境有限",trigger:"有完整持仓",quoteDate:"2015-01-01",
    support:{caseId:"bbb",note:"独有的支持证据"},counter:{caseId:"aaa",note:"独有的边界证据"}};
  const pack={id:"subject",name:"案例",version:"3",summary:"",quotes:[{date:method.quoteDate,text:"反思",source:"楼层",url:"https://example.org/1"}],
    behavior:{title:"实盘画像",scope:"已观测样本",metrics:[{label:"前日强弱",value:"样本中位数",comparison:"同日市场"}],interpretation:"仅描述行为",source:"归档记录"},
    methods:[method],cases:[item,{...item,id:"aaa"}]};
  const file=path.join(dir,"subject.json");fs.writeFileSync(file,JSON.stringify(pack));
  const detail=()=>mentorRoute(ctx,"GET",["subject"],async()=>({}));
  const post=(action:string,input:Record<string,unknown>)=>mentorRoute(ctx,"POST",["subject",action],async()=>input);
  const overview=JSON.stringify(await detail());
  assert.doesNotMatch(overview,/独有的支持证据|独有的边界证据|结局已展开|"support"|"counter"/);
  assert.match(overview,/"exampleIds":\["aaa","bbb"\]/);
  assert.match(overview,/收盘宽度/);
  assert.deepEqual(JSON.parse(overview).cases[0].scene.metrics[0].members,["000001","600002"]);
  assert.deepEqual(JSON.parse(overview).behavior,pack.behavior);
  const answer={choice:"unknown",reason:"观察",condition:"核对持仓"};
  await post("attempt",{caseId:"aaa",...answer});
  assert.match(JSON.stringify(await post("example",{caseId:"aaa",methodId:"practice"})),/"role":"counter"/);
  assert.match(JSON.stringify(await post("attempt",{caseId:"aaa",...answer})),/"hinted":false/);
  assert.match(JSON.stringify(await detail()),/已看配对案例/);
  assert.match(JSON.stringify(await post("example",{caseId:"bbb",methodId:"practice"})),/独有的支持证据/);
  const attempt=JSON.stringify(await post("attempt",{caseId:"bbb",...answer}));
  assert.match(attempt,/"hinted":true/);assert.match(attempt,/方法案例 · 区分新开仓/);
  item.scene.asOf="2017-06-12T15:00:00+08:00";
  fs.writeFileSync(file,JSON.stringify(pack));
  await assert.rejects(detail(),/资料包格式异常/);
});

test("内置人物列表默认退学，股海贼王画像不含虚构练习",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-ghzw-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const repo=path.resolve("..");
  const ctx={repoRoot:repo,dataRoot:root,python:"python",node:process.execPath};
  const list=await mentorRoute(ctx,"GET",[],async()=>({})) as {mentors:{id:string}[]};
  assert.equal(list.mentors[0].id,"tuixue");
  const profile=await mentorRoute(ctx,"GET",["ghzw"],async()=>({})) as {referenceProfile:{rules:unknown[]},cases:unknown[],quotes:unknown[]};
  assert.equal(profile.referenceProfile.rules.length,6);
  assert.deepEqual(profile.cases,[]);assert.deepEqual(profile.quotes,[]);
});

test("研习原话采用已公开的最新材料版本，排除提问和未确认说话人", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"mentor-quotes-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const ctx = {repoRoot:root,dataRoot:path.join(root,"local"),python:"python",node:process.execPath};
  const call = (method:string, parts:string[],fields:Record<string,unknown>={}) => mentorRoute(ctx,method,parts,async()=>fields);
  const card = await call("POST",[],{name:"材料样例"}) as {id:string};
  const fields = {kind:"interview",publicSource:true,title:"公开访谈",sourceUrl:"https://example.org/dialogue",publishedAt:"2020-03-01"};
  await call("POST",[card.id,"materials"],{...fields,text:"无署名的话。\n问：如何回顾？\n答：关注成交量。"});
  await call("POST",[card.id,"materials"],{...fields,publishedAt:"2020-04-01",text:"无署名的话。\n问：如何回顾？\n答：关注市场广度。"});
  await call("POST",[card.id,"materials"],{...fields,kind:"secondary",text:"整理者归纳了持仓特点。"});
  const result = await call("GET",[card.id]) as {quotes:{text:string}[],secondarySources:{text:string}[],capabilities:{quotes:boolean;practice:boolean;methods:boolean}};
  assert.deepEqual(result.secondarySources.map(s=>s.text),["整理者归纳了持仓特点。"]);
  assert.equal(result.capabilities.methods,true);
  assert.deepEqual(result.quotes.map(q=>q.text),["关注市场广度。"]);
  assert.equal(result.capabilities.quotes,true);
  assert.equal(result.capabilities.practice,false);
  const list = await call("GET",[]) as {mentors:{quoteCount:number}[]};
  assert.equal(list.mentors[0].quoteCount,1);
});

test("WorkBuddy 快捷接入与省略订阅模型可复用各自原有的已核对收盘稿",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-workbuddy-cache-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const ctx={repoRoot:root,dataRoot:root,python:"python",node:process.execPath};
  const pack:MentorPack={id:"sample",name:"样例",version:"1",summary:"",quotes:[],methods:[],cases:[]};
  const view=buildMentorInsight(pack,"2026-11-27",emptyFrame());
  const dir=path.join(root,"mentor-synthesis",pack.id,view.date);
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,"basis.json");
  const id="sample/market";
  const reply={mode:"ai",text:"已核对的收盘稿",evidenceIds:[id],evidence:[
    {id,citationId:sha256Text(id).slice(0,32),kind:"market",date:view.date,title:"市场广度",source:"收盘统计",text:"市场广度"},
  ]};
  const picker={provider:"cli-codebuddy",model:"codebuddy",baseURL:""};
  const implicit={provider:"cli-codebuddy"};
  const legacyHashes=[null,"codebuddy"].map(model=>sha256Text(JSON.stringify([picker.provider,model,null])));
  for (const runtime of legacyHashes) {
    fs.writeFileSync(file,JSON.stringify([{runtime,groundingVersion:16,reply}]));
    assert.equal(await savedSynthesis(ctx,pack,view.date,"basis",picker),undefined,"旧核验版本不可作为本轮已核对稿");
    fs.writeFileSync(file,JSON.stringify([{runtime,groundingVersion:17,reply}]));
    for (const llm of [picker,implicit]) {
      assert.deepEqual(await savedSynthesis(ctx,pack,view.date,"basis",llm),reply);
      const fetched=await synthesizeMentor(ctx,pack,view,"basis",{llm},async()=>assert.fail("已有同一订阅的稿件"));
      assert.deepEqual(fetched,reply);
    }
    for (const other of [{provider:"cli-codex"}, {...picker,model:"other"}, {...picker,baseURL:"https://custom.example/v1"}])
      assert.equal(await savedSynthesis(ctx,pack,view.date,"basis",other),undefined);
  }
  const api={provider:"openai-compatible",model:"codebuddy",baseURL:"https://custom.example/v1"};
  const runtime=sha256Text(JSON.stringify([api.provider,api.model,api.baseURL]));
  fs.writeFileSync(file,JSON.stringify([{runtime,groundingVersion:17,reply}]));
  assert.equal(await savedSynthesis(ctx,pack,view.date,"basis",picker),undefined);
  assert.equal(await savedSynthesis(ctx,pack,view.date,"basis",{...api,model:"another-model"}),undefined);
  assert.equal(await savedSynthesis(ctx,pack,view.date,"basis",{...api,baseURL:"https://other.example/v1"}),undefined);
  assert.deepEqual(await savedSynthesis(ctx,pack,view.date,"basis",api),reply);
});

test("换一个存储：学习记录（作答、修改）和导入的人物包进新存储，原数据目录下不落文件", async t => {
  const { filesUnder, swapStore } = await import("./helpers/swap_store.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"mentor-route-swap-"));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const dir = path.join(root,"knowledge","mentors");
  fs.mkdirSync(dir,{recursive:true});
  const pack = {id:"example",name:"样例",summary:"",version:"1",quotes:[],
    cases:[{id:"lesson",date:"2017-05-03",nextDate:"2017-05-04",prompt:"提问",market:{pct:1,d5:1,d20:0},
      positionPct:0,holdingCount:0,reveal:{action:"open",summary:"揭晓专用",sources:["可信原件"]}}]};
  fs.writeFileSync(path.join(dir,"example.json"),JSON.stringify(pack));
  const ctx = {repoRoot:root,dataRoot:path.join(root,"local"),python:"python",node:process.execPath};
  const other = swapStore(t, ctx.dataRoot);
  const post = (op:string, fields:Record<string,unknown>) => mentorRoute(ctx,"POST",["example",op],async()=>fields);
  const original = {caseId:"lesson",choice:"unknown",reason:"样本太少",condition:"核对市场宽度"};
  const [a, b] = await Promise.all([post("attempt",original), post("attempt",{...original,choice:"open"})]);
  assert.deepEqual(a, b, "并发的两次初答只记下一份");
  await post("revise",{caseId:"lesson",revision:"记录起始仓位"});
  const profile = await mentorRoute(ctx,"GET",["example"],async()=>({})) as {attempts:{revision?:string}[]};
  assert.deepEqual(profile.attempts.map(x=>x.revision),["记录起始仓位"]);
  const imported = {id:"custom-one",name:"自建",summary:"",version:"1",quotes:[],cases:[],methods:[]};
  await mentorRoute(ctx,"POST",["import-pack"],async()=>imported);
  const listed = await mentorRoute(ctx,"GET",[],async()=>({})) as {mentors:{id:string}[]};
  assert.deepEqual(listed.mentors.map(m=>m.id).sort(),["custom-one","example"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(other,"mentor-study","example.json"),"utf8")).attempts.length,1);
  assert.ok(fs.existsSync(path.join(other,"mentor-profiles","custom-one.json")));
  assert.deepEqual(filesUnder(ctx.dataRoot),[]);
});
