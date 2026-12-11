import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { lightChatTurn } from "../src/light_chat.ts";
import { createApiServer } from "../src/api.ts";
import {snapshotKey,writeSnapshot} from "../src/snapshot.ts";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createServer } from "node:http";
import { removeTestTemp } from "./helpers/temp_cleanup.ts";
import { askMentor, savedSynthesis, synthesizeMentor } from "../src/finance/mentor_interpretation.ts";
import { buildMentorInsight } from "../src/finance/mentor_insight.ts";
import { emptyFrame } from "../src/finance/mentor_insight_market.ts";
import { mentorRoute, type MentorPack } from "../src/finance/mentors.ts";
import {archiveReplay, publicMethodsEdition, sampleFirsthandPack} from "./helpers/mentor_edition.ts";

const repoRoot = fileURLToPath(new URL("../../",import.meta.url));
const pack:MentorPack = JSON.parse(fs.readFileSync(path.join(repoRoot,"knowledge","mentors","tuixue.json"),"utf8"));
const trader:MentorPack=publicMethodsEdition ? sampleFirsthandPack()
  : JSON.parse(fs.readFileSync(path.join(repoRoot,"knowledge/mentors/tgb-1116585.json"),"utf8"));
const reviewedDay="2023-11-27";
function reviewedView(){
  return buildMentorInsight(trader,reviewedDay,{...emptyFrame(),breadth:70,feedback:2,theme:"机器人 12 只",
    sources:{cn_market_breadth_history:"收盘广度",cn_shortline_daily:"涨停反馈",cn_shortline_themes:"题材归组"}});
}
function context(t:TestContext) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(),"vra-mentor-interpretation-"));
  t.after(()=>removeTestTemp(dataRoot));
  return {dataRoot,repoRoot,python:"python",node:process.execPath};
}

archiveReplay("追问从当时可见的整个人物库找原文，模型只收到命中片段",async t=>{
  const ctx=context(t);
  const question="关于国企改革的顶层方案，他当时怎么理解？";
  const view=buildMentorInsight(pack,"2017-04-24",emptyFrame());
  const wanted=pack.quotes.find(q=>q.text.includes("顶层方案"))!;
  assert.ok(!view.evidence.some(e=>e.text.includes("顶层方案")));
  let received="";
  const reply=await askMentor(ctx,pack,view,{question,llm:{provider:"local-codex"}},async opts=>{
    received=opts.contextText ?? "";
    return {session:"probe",reply:"",redacted:0,duration_ms:0};
  });
  assert.ok(received.includes(wanted.text));
  assert.ok(received.length<=16000);
  assert.ok(reply.evidence.length<=7);
  const before=await askMentor(ctx,pack,buildMentorInsight(pack,"2015-09-09",emptyFrame()),{question});
  assert.ok(!before.evidence.some(e=>e.text.includes("顶层方案")));
});

test("当日市场面板很多时仍保留方法行情与人物证据，并限制整段模型上下文",async t=>{
  const ctx=context(t);
  const ghzw:MentorPack = JSON.parse(fs.readFileSync(path.join(repoRoot,"knowledge","mentors","ghzw.json"),"utf8"));
  const view=buildMentorInsight(ghzw,"2026-11-27",emptyFrame());
  for (let i=0;i<24;i++) view.evidence.push({
    id:ghzw.id+"/market/"+i,kind:"market",title:"市场广度",date:view.date,source:"盘面统计",text:"市场成交量".repeat(450),
  });
  view.evidence.push({id:ghzw.id+"/market/"+view.date+"/method-stock-price-volume",kind:"market",date:view.date,title:"方法核对",text:"成交活跃样本",source:"收盘快照"});
  let prompt="";
  await askMentor(ctx,ghzw,view,{question:"题材跟涨与成交量",llm:{provider:"local-codex"}},async opts=>{
    prompt=opts.contextText ?? "";
    return {reply:"",redacted:0,duration_ms:0,session:"budget"};
  },true);
  assert.equal(prompt,"","未与方法核对的行情面板不能单独触发研判");
  const tested=reviewedView();
  for (const fact of view.evidence.filter(e=>e.kind==="market")) tested.evidence.push({...fact,date:reviewedDay});
  await askMentor(ctx,trader,tested,{question:"题材跟涨",llm:{provider:"local-codex"}},async opts=>{
    prompt=opts.contextText ?? "";
    return {reply:"",redacted:0,duration_ms:0,session:"budget"};
  },true);
  assert.ok(prompt.length>0 && prompt.length<=16_000);
  assert.match(prompt,publicMethodsEdition ? /人物打法手册 · 本人资料提炼 · 待验证/ : /人物资料 · 已核对打法/);
  assert.doesNotMatch(prompt,/人物资料 · 本人原话|人物资料 · 二手整理/);
});
test("六万字公开材料可经页面使用的 HTTP 入口导入",async t=>{
  const ctx = context(t);
  const token = randomUUID();
  const server = createApiServer(ctx,{token});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    const url = "http://127.0.0.1:"+(server.address() as AddressInfo).port+"/mentors/tuixue/materials";
    const response = await fetch(url,{method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify({kind:"statement",publicSource:true,title:"资料长度验收",sourceUrl:"https://example.org/long",publishedAt:"2017-07-10",text:"收盘观察。".repeat(12_000)})});
    const result = await response.json();
    assert.equal(response.status,200,result.error);
    assert.equal(result.version,1);
  } finally {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});
test("人物注册、资料修订和追问只使用所选复盘日可见的版本，保留同名人物",async t=>{
  const ctx = context(t);
  const day="2017-07-14", endpoint="cn_shortline_daily";
  writeSnapshot(ctx.dataRoot,snapshotKey(endpoint,"",{date:day}),{endpoint,symbol:""},{
    fetched_at:day+"T16:01:00+08:00",envelope:{status:"ok",extra:{date:day,settled:true},
      evidence:[{period:day,field:"money_effect_median_ret",value:1}]}},()=>true);
  const call = (parts:string[],body:Record<string,unknown>)=>mentorRoute(ctx,"POST",parts,async()=>body);
  const created = await call([],{name:"研究人物"});
  assert.deepEqual(await call([],{name:"研究人物"}),created);
  const info = JSON.parse(JSON.stringify(created));
  assert.match(info.id,/^person-/);
  const base = {kind:"statement",publicSource:true,title:"公开谈话",sourceUrl:"https://example.org/interview",text:"只有市场广度得到确认，我才会再研究题材。"};
  await call(["tuixue","materials"],{...base,publishedAt:"2017-07-13T10:00"});
  await call(["tuixue","materials"],{...base,publishedAt:"2017-07-14T18:00",text:"之后才公布的修订。"});
  const view = JSON.parse(JSON.stringify(await call(["tuixue","insight"],{date:"2017-07-14"})));
  assert.match(JSON.stringify(view.observations),/只有市场广度得到确认/);
  assert.doesNotMatch(JSON.stringify(view),/之后才公布/);
  const ask = await call(["tuixue","ask"],{date:view.date,basis:view.basis,question:"公开谈话里怎么说市场广度？"});
  assert.match(JSON.stringify(ask),/只有市场广度得到确认/);
  await assert.rejects(call(["tuixue","ask"],{date:view.date,basis:"旧快照",question:"依据"}),/依据已更新/);
  assert.deepEqual(await mentorRoute(ctx,"GET",[info.id,"materials"],async()=>({})),{version:0,materials:[]});
});
archiveReplay("人物自由追问可顺着前文列出八个已披露反例，同时保留时间边界",async t=>{
  const ctx = context(t);
  const ask = (date:string)=>askMentor(ctx,pack,buildMentorInsight(pack,date,emptyFrame()),{
    question:"哪些天是反例？",history:["下跌家数超过上涨家数三倍，会暂缓开新仓吗？"],
  });
  const reply = await ask("2026-11-20");
  assert.equal(reply.evidence.length,8);
  assert.match(reply.text,/英维克/);
  assert.ok((await ask("2017-05-23")).evidence.every(e=>e.date<="2017-05-23"));
});
function spokenFixture(context:string) {
  const market=context.match(/(M\d+) 当日盘面 · 市场广度/)?.[1] ?? context.match(/(M\d+) 当日盘面/)![1]!;
  const person=context.match(/(P\d+) 人物资料 · 本人原话/)?.[1] ?? context.match(/(P\d+) 人物(?:资料|打法手册)/)![1]!;
  const theme=context.match(/(M\d+) 当日盘面 · 收盘涨停题材[^\n]*\n([^、，\s]+) \d+ 只/);
  return {
    judgment:{text:"我先看上涨面能不能撑住，光看收红还分不出谁强",sources:[market]},
    focus:{text:"我更在意昨天强的今天还有没有人跟，"+(theme?.[2] ?? "")+"涨得齐还得看能不能接住",sources:[theme?.[1] ?? market,person]},
    reversal:{text:"要是上涨家数缩回去、强股也没人跟，这股劲我就要打个折",sources:[market,person]},
  };
}

archiveReplay("收盘发言必须同时保有判断、具体方向和改判画面；不刊发资料口吻或指标清单",async t=>{
  const ctx=context(t);
  const secondary=trader;
  const day="2026-11-27";
  const view=buildMentorInsight(secondary,day,{...emptyFrame(),breadth:70,feedback:2,theme:"题材甲 12 只、题材乙 7 只",
    sources:{cn_market_breadth_history:"收盘广度",cn_shortline_daily:"封板反馈",cn_shortline_themes:"题材归组"},
    reviewEvidence:[{key:"theme-structure",title:"主要涨停题材结构",date:day,source:"题材归组",
      text:"题材甲 涨停 12 只，昨天涨停的 2 只，今天 2 只继续涨停；题材乙 涨停 7 只，昨日样本延续 100.00%；题材丙 涨停 3 只，状态 今日新出现。"}]});
  const run=(key:string,edit?:(draft:ReturnType<typeof spokenFixture>)=>void)=>synthesizeMentor(ctx,secondary,view,key,
    {llm:{provider:"local-codex"}},async opts=>{
      const draft=spokenFixture(opts.contextText!);
      const themes=opts.contextText!.match(/(M\d+) 当日盘面 · 主要涨停题材结构/)![1]!;
      draft.focus={text:"题材甲封住的多，我先看这批票能不能把旁边的也带起来",sources:[themes,draft.focus.sources[1]!]};
      edit?.(draft);
      return {reply:JSON.stringify(draft),redacted:0,duration_ms:1,session:"review"};
  });
  const published=await run("valid");
  assert.equal(published.mode,"ai");
  assert.equal(published.text.split("\n\n").length,3);
  assert.ok(published.evidence.some(e=>e.origin==="secondary"));
  const defects=[
    (d:ReturnType<typeof spokenFixture>)=>{d.judgment.text="整理者记录的配图文字也把系统性风险列为反向条件";},
    (d:ReturnType<typeof spokenFixture>)=>{d.judgment.text="上涨占比70%，昨日反馈2%，题材甲12只涨停";},
    (d:ReturnType<typeof spokenFixture>)=>{d.focus.text="我先等方向自己走出来再看";},
    (d:ReturnType<typeof spokenFixture>)=>{d.focus.text="题材甲跟我当年买过的那拨很像";},
    (d:ReturnType<typeof spokenFixture>)=>{d.focus.text="我看题材甲延续满格，才像真延续";},
    (d:ReturnType<typeof spokenFixture>)=>{d.focus.text="题材甲昨天封住的少，我看整个板块已经延续";},
    (d:ReturnType<typeof spokenFixture>)=>{d.focus.text="题材乙昨天的票都续上了，我就优先看它";},
    (d:ReturnType<typeof spokenFixture>)=>{d.focus.text="题材甲是我今天的首选";},
    (d:ReturnType<typeof spokenFixture>)=>{d.focus.sources=[d.judgment.sources[0]!,d.focus.sources[1]!];},
    (d:ReturnType<typeof spokenFixture>)=>{d.focus.sources=["P999"];},
    (d:ReturnType<typeof spokenFixture>)=>{d.reversal.text="下个时段先看反证，如果再次上涨到70%我就重估";},
  ];
  assert.equal((await run("bounded",d=>{d.focus.text="题材甲昨天封住的两只今天也封着，我想先看它们能不能再带起同组。";})).mode,"ai");
  assert.equal((await run("detailed-theme",d=>{d.focus.text="题材丙今天刚冒出来，我想等它明天还有人跟再看。";})).mode,"ai");
  assert.equal((await run("repeat-cohort",d=>{
    d.judgment.text="我看到题材甲涨停有12只，可谁在接昨天的2只才值得细看";
    d.judgment.sources=d.focus.sources;
    d.focus.text="题材甲昨天的2只今天接住了，接下来我看前排能否带着同组走";
  })).mode,"ai");
  for(const [i,edit] of defects.entries()){
    const key="rejected-"+i;
    const rejected=await run(key,edit);
    assert.equal(rejected.mode,"local",key);assert.ok(rejected.text && rejected.evidenceIds.length);
    assert.equal("issue" in rejected && rejected.issue,"verification_failed");
    assert.equal(await savedSynthesis(ctx,secondary,day,key),undefined);
  }
});

test("深入研判按人物、快照和大脑复用；伪造引用没有进入档案",async t=>{
  const ctx = context(t);
  const view = reviewedView();
  let calls = 0;
  const engine:typeof lightChatTurn = async (opts)=>{
    calls++;
    return {reply:JSON.stringify(spokenFixture(opts.contextText!)),redacted:0,duration_ms:1,session:"test"};
  };
  const input = {llm:{provider:"local-codex"}};
  const [one,two] = await Promise.all([1,2].map(()=>synthesizeMentor(ctx,trader,view,"abc",input,engine)));
  assert.equal(one.mode,"ai");assert.deepEqual(two,one);assert.equal(calls,1);
  assert.deepEqual(await savedSynthesis(ctx,trader,view.date,"abc"),one);
  assert.deepEqual(await savedSynthesis(ctx,trader,view.date,"abc",input.llm),one);
  assert.deepEqual(await savedSynthesis(ctx,trader,view.date,"abc",{...input.llm,model:"",baseURL:""}),one);
  assert.equal(await savedSynthesis(ctx,trader,view.date,"abc",{provider:"local-claude"}),undefined);
  await synthesizeMentor(ctx,trader,view,"abc",input,engine);assert.equal(calls,1);
  const oldFile = path.join(ctx.dataRoot,"mentor-synthesis",trader.id,view.date,"abc.json");
  const [old] = JSON.parse(fs.readFileSync(oldFile,"utf8"));
  old.groundingVersion=12;
  fs.writeFileSync(oldFile,JSON.stringify([old]));
  assert.equal(await savedSynthesis(ctx,trader,view.date,"abc"),undefined);
  await synthesizeMentor(ctx,trader,view,"abc",input,engine);assert.equal(calls,2);
  for (const corrupt of ["{","null",JSON.stringify([null]),JSON.stringify([{...old,reply:{mode:"ai",text:"残缺缓存"}}])]) {
    fs.writeFileSync(oldFile,corrupt);
    assert.equal(await savedSynthesis(ctx,trader,view.date,"abc"),undefined);
    assert.equal((await synthesizeMentor(ctx,trader,view,"abc",input,engine)).mode,"ai");
    assert.equal((await savedSynthesis(ctx,trader,view.date,"abc"))?.mode,"ai");
  }
  const fake:typeof engine = async ()=>({reply:"[资料:00000000000000000000000000000000 p.-]",redacted:0,duration_ms:1,session:"test"});
  const rejected = await synthesizeMentor(ctx,trader,view,"changed",input,fake);
  assert.equal(rejected.mode,"local");
  assert.equal(await savedSynthesis(ctx,trader,view.date,"changed"),undefined);
  const disconnected:typeof engine = async opts=>{
    const draft=spokenFixture(opts.contextText!);
    draft.focus.sources=[...draft.judgment.sources];
    return {reply:JSON.stringify(draft),redacted:0,duration_ms:1,session:"test"};
  };
  assert.equal((await synthesizeMentor(ctx,trader,view,"disconnected",input,disconnected)).mode,"local");
  let attempts = 0;
  const repair:typeof engine = async (opts,req)=>{
    attempts++;
    if (attempts===1)
      return {reply:"只有市场描述，并且没有引用。",redacted:0,duration_ms:1,session:"test"};
    assert.match(req.message,/上一稿未通过校验/);
    return {reply:JSON.stringify(spokenFixture(opts.contextText!)),redacted:0,duration_ms:1,session:"test"};
  };
  const repaired = await synthesizeMentor(ctx,trader,view,"repair",input,repair);
  assert.equal(repaired.mode,"ai");
  assert.equal(attempts,2);
  assert.deepEqual(await savedSynthesis(ctx,trader,view.date,"repair",input.llm),repaired);
  assert.ok(rejected.text && rejected.evidenceIds.length);
  assert.doesNotMatch(rejected.text,/00000000000000000000000000000000/);
  const noProfile = {...view,evidence:view.evidence.filter(e=>e.kind==="market")};
  const count = calls;
  const missing = await synthesizeMentor(ctx,trader,noProfile,"missing",input,engine);
  assert.equal(missing.mode,"local");
  assert.match("note" in missing && typeof missing.note === "string" ? missing.note : "",/资料不足/);
  assert.equal(calls,count);
});

test("赵老哥的收盘判断提供分段证据配对；模型不可用时仍逐段返回本地结论",async t=>{
  const ctx=context(t);
  const person=JSON.parse(fs.readFileSync(path.join(repoRoot,"knowledge/mentors/tgb-154034.json"),"utf8")) as MentorPack;
  const day="2026-11-27";
  const view=buildMentorInsight(person,day,{...emptyFrame(),breadth:70,feedback:2,promotion:.4,broken:.1,height:4,
    sources:{cn_market_breadth_history:"市场广度",cn_shortline_daily:"昨日涨停股反馈"},
    reviewEvidence:[{key:"theme-structure",title:"主要涨停题材结构",text:"机器人 涨停 12 只，首板 11只，昨天涨停的 2 只，今天 0 只继续涨停。",date:day,source:"公开题材归组"}]});
  assert.ok(view.closeVerdict);
  let fromModel="";
  const input={llm:{provider:"local-codex"}};
  const response=await synthesizeMentor(ctx,person,view,"outage",input,async opts=>{
    fromModel=opts.contextText!;
    throw new Error("offline");
  });
  assert.equal(response.mode,"local");
  assert.equal("issue" in response && response.issue,"model_unavailable");
  for (const section of Object.values(view.closeVerdict)) {
    assert.ok(response.text.includes(section.text));
    assert.ok(section.evidenceIds.every(id=>response.evidenceIds.includes(id)));
    assert.ok(fromModel.includes(section.text));
  }
  assert.match(fromModel,/focus 的观察切口：[\s\S]*?能支持这一段的来源：[^\n]*P\d+[^\n]*M\d+|focus 的观察切口：[\s\S]*?能支持这一段的来源：[^\n]*M\d+[^\n]*P\d+/);
  assert.equal(await savedSynthesis(ctx,person,day,"outage"),undefined);
});

archiveReplay("自动研判送入当日复盘与已公开资料，材料更新后才重新生成",async t=>{
  const ctx = context(t);
  const day = reviewedDay;
  const fetched_at=day+"T16:00:00+08:00";
  function put(endpoint:string,extra:Record<string,unknown>,evidence:Record<string,unknown>[]) {
    writeSnapshot(ctx.dataRoot,snapshotKey(endpoint,"",{date:day}),{endpoint,symbol:""},{
      fetched_at,envelope:{status:"ok",extra:{date:day,...extra},evidence:evidence.map(r=>({...r,period:day}))},
    },()=>true);
  }
  put("cn_shortline_daily",{settled:true},
    [{field:"money_effect_median_ret",value:1},{field:"promotion_rate",record_key:"1进2",value:.2},{field:"broken_rate",value:.2},{field:"ladder_highest",value:3}]);
  put("cn_shortline_themes",{settled:true},[{field:"topic_limit_up",record_key:"机器人",value:12}]);
  put("cn_market_breadth_history",{exchange_close_dates:{SH:day,SZ:day,BJ:day}},["SH","SZ","BJ"].flatMap(ex=>
    ["market_up_count","market_down_count","market_flat_count"].map(field=>({field,value:5,record_key:"exchange|"+ex,source:"tdx"}))));
  const material = {kind:"statement",publicSource:true,title:"复盘访谈",sourceUrl:"https://example.org/market-talk",
    publishedAt:"2023-11-26T12:00",text:"我先看昨日强势股反馈，也会观察同题材的跟随。"};
  const received:string[] = [];
  const model = createServer(async (req,res)=>{
    let raw = "";
    for await (const part of req) raw += part;
    received.push(raw);
    const messages=JSON.parse(raw).messages.map((m:{content:string})=>m.content).join("\n");
    const draft=spokenFixture(messages);
    res.setHeader("Content-Type","application/json");
    if (received.length===3) draft.focus.text="今天我已经买入了 999999";
    const content=received.length===1 || JSON.parse(raw).model==="unverified" ? "这份初稿缺少引用。" : JSON.stringify(draft);
    res.end(JSON.stringify({choices:[{message:{content}}]}));
  });
  await new Promise<void>(resolve=>model.listen(0,"127.0.0.1",resolve));
  t.after(()=>new Promise<void>(resolve=>model.close(()=>resolve())));
  const llm = {provider:"custom",baseURL:`http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,apiKey:"mentor-test-key",model:"fixture"};
  const call = (action:string,body:Record<string,unknown>)=>mentorRoute(ctx,"POST",[trader.id,action],async()=>body,
  ).then(value=>JSON.parse(JSON.stringify(value)));
  await call("materials",material);
  await call("materials",{...material,publishedAt:"2023-11-27T18:00",text:"次日才披露的访谈"});
  const first = await call("insight",{date:day,llm});
  assert.equal(first.synthesis,undefined);
  assert.equal((await call("synthesis",{date:day,basis:first.basis,llm})).mode,"ai");
  assert.equal((await call("insight",{date:day,llm})).synthesis.mode,"ai");
  assert.equal(received.length,2);
  assert.match(received[1],/上一稿未通过校验/);
  assert.match(received[0],/已核对打法/);
  assert.doesNotMatch(received[0],/复盘访谈/);
  assert.doesNotMatch(received[0],/次日才披露的访谈/);
  await call("materials",{...material,title:"早前访谈补录",text:"我还观察昨日强势股反馈和板块内涨停家数。"});
  const changed = await call("insight",{date:day,llm});
  assert.notEqual(changed.basis,first.basis);
  assert.equal(changed.synthesis,undefined);
  const partial = await call("synthesis",{date:day,basis:changed.basis,llm});
  assert.equal(partial.mode,"ai");
  assert.match(partial.text,/我更在意昨天强的/);
  assert.doesNotMatch(partial.text,/没有引用|2026-12-25|999999/);
  assert.equal(partial.text.split(/\n\n/).length,3);
  assert.deepEqual((await call("insight",{date:day,llm})).synthesis,partial);
  assert.equal(received.length,4);
  const otherModel = {...llm,model:"unverified"};
  const failed = await call("synthesis",{date:day,basis:changed.basis,llm:otherModel});
  assert.equal(failed.mode,"local");
  assert.ok(failed.text && failed.evidenceIds.length);
  assert.equal(failed.issue,"verification_failed");
  assert.deepEqual(failed.archivedSynthesis,partial);
  assert.equal((await call("insight",{date:day,llm:otherModel})).synthesis,undefined);
  await call("materials",{...material,title:"收盘补记",text:"我还会留意首板次日能否封住。"});
  const revised = await call("insight",{date:day,llm:otherModel});
  assert.notEqual(revised.basis,changed.basis);
  const noArchive = await call("synthesis",{date:day,basis:revised.basis,llm:otherModel});
  assert.equal(noArchive.archivedSynthesis,undefined);
});

test("改判由盘面与后果共同决定，末段修复保留已核对的取舍",async t=>{
  const ctx=context(t);
  const view=reviewedView();
  const input={llm:{provider:"local-codex"}};
  const run=(key:string,engine:typeof lightChatTurn)=>synthesizeMentor(ctx,trader,view,key,input,engine);
  const reply=(draft:unknown)=>({reply:JSON.stringify(draft),redacted:0,duration_ms:1,session:"test"});
  for (const legacy of [true,false]) {
    let calls=0;
    const result=await run("spoken-"+legacy,async opts=>{
      calls++;
      const draft=spokenFixture(opts.contextText!);
      const trigger=legacy?"前排封不住，后排也没人跟":"卖单越垒越厚";
      const changedView="我把这个方向退回备选";
      return reply({...draft,reversal:legacy?{text:trigger+"。"+changedView,sources:draft.focus.sources}:
        {trigger,changedView,sources:draft.focus.sources}});
    });
    assert.equal(calls,1);
    assert.equal(result.mode,"ai");
    assert.match(result.text,/退回备选/);
  }
  let calls=0;
  const repaired=await run("repair-only-ending",async (opts,req)=>{
    calls++;
    const draft=spokenFixture(opts.contextText!);
    if (calls===1) return reply({...draft,reversal:{text:"如果情况变化，我会重新判断。",sources:draft.reversal.sources}});
    assert.match(req.message,/只补这份收盘研判的末段/);
    assert(req.message.includes(draft.focus.text));
    assert.deepEqual((opts.outputSchema as {required:string[]}).required,["reversal"]);
    return reply({judgment:{text:"不得覆盖首段"},reversal:{
      trigger:"强股冲高回落",changedView:"我先把它移出备选",sources:draft.reversal.sources,
    }});
  });
  assert.equal(calls,2);
  assert.match(repaired.text,/我先看上涨面/);
  assert.match(repaired.text,/移出备选/);
  assert.doesNotMatch(repaired.text,/不得覆盖/);
  for (const flaw of ["vague","empty-trigger","no-market-scene","uncited","unknown"]) {
    const failed=await run(flaw,async opts=>{
      const draft=spokenFixture(opts.contextText!);
      const trigger=flaw==="no-market-scene"?"明天仔细留意":flaw==="empty-trigger"?"如果行情有变化":"前排封不住";
      const changedView=flaw==="no-market-scene"?"谨慎一点":flaw==="vague"?"我会重新判断":"我把它放回备选";
      return reply({...draft,reversal:{
        trigger,changedView,
        sources:flaw==="uncited"?[draft.focus.sources[1]]:flaw==="unknown"?["M999"]:draft.reversal.sources,
      }});
    });
    assert.equal(failed.mode,"local");
    assert.ok(failed.text && failed.evidenceIds.length);
    assert.doesNotMatch("note" in failed?String(failed.note):"",/sources|请|最后|编号|JSON/);
    assert.equal(await savedSynthesis(ctx,trader,view.date,flaw,input.llm),undefined);
  }
});

archiveReplay("历史请求的完整提示排除未来案例；裁剪后仍须同时有人物和当日依据", async t => {
  const ctx = context(t);
  const view = reviewedView();
  let calls = 0;
  const result = await synthesizeMentor(ctx,trader,view,"historic-test",{llm:{provider:"local-codex"}},async (options, req) => {
    calls++;
    assert.doesNotMatch(req.message,/示例一|2017-04-25|2017-05-24|买入新劲刚/);
    const draft=spokenFixture(options.contextText!);
    draft.focus.text="我更看重上涨 999999999 家这件事";
    return {reply:JSON.stringify(draft),redacted:0,duration_ms:1,session:"test"};
  });
  assert.equal(calls,2);
  assert.equal(result.mode,"local");
  assert.ok(result.text && result.evidenceIds.length);
  assert.doesNotMatch(result.text,/999999999/);
});

test("换一个存储：深入研判存档进新存储，复用行为不变，原数据目录下不落文件",async t=>{
  const { filesUnder, swapStore } = await import("./helpers/swap_store.ts");
  const ctx = context(t);
  const other = swapStore(t, ctx.dataRoot);
  const view = reviewedView();
  let calls = 0;
  const engine:typeof lightChatTurn = async (opts)=>{
    calls++;
    return {reply:JSON.stringify(spokenFixture(opts.contextText!)),redacted:0,duration_ms:1,session:"test"};
  };
  const input = {llm:{provider:"local-codex"}};
  const one = await synthesizeMentor(ctx,trader,view,"abc",input,engine);
  assert.equal(one.mode,"ai");
  assert.deepEqual(await synthesizeMentor(ctx,trader,view,"abc",input,engine),one);
  assert.equal(calls,1);
  assert.deepEqual(await savedSynthesis(ctx,trader,view.date,"abc"),one);
  assert.ok(filesUnder(other).some(f=>f.startsWith("mentor-")));
  assert.deepEqual(filesUnder(ctx.dataRoot).filter(f=>f.startsWith("mentor-")),[]);
});
