import assert from "node:assert/strict";
import test from "node:test";
import { askMentor, withMaterialEvidence } from "../src/finance/mentor_interpretation.ts";
import { buildMentorInsight } from "../src/finance/mentor_insight.ts";
import { emptyFrame } from "../src/finance/mentor_insight_market.ts";
import type { MentorPack } from "../src/finance/mentors.ts";
import type { lightChatTurn } from "../src/light_chat.ts";

const ctx = { repoRoot:".", dataRoot:".", python:"python", node:process.execPath };
const person: MentorPack = { id:"example", name:"样例人物", summary:"", version:"1", quotes:[], methods:[], cases:[] };
const id = "a".repeat(32), citation = "[资料:"+id+" p.-]";
const view = withMaterialEvidence(buildMentorInsight(person,"2026-11-20",{
  ...emptyFrame(), breadth:70, feedback:2, sources:{cn_market_breadth_history:"广度统计",cn_shortline_daily:"情绪样本"},
}),[{ id,kind:"statement",date:"2026-11-18",title:"公开访谈",sourceUrl:"https://example.org/s",
  summary:"人物自述",excerpt:"我先观察成交量。",selfReported:true,topics:["量能"],citation,
}],person);
const engine = (text: string): typeof lightChatTurn => async () => ({reply:text,redacted:0,duration_ms:1,session:"test"});
const ask = (text: string) => askMentor(ctx,person,view,{question:"他说过怎样观察成交量？",llm:{provider:"local-codex"}},engine(text));

test("a real citation on one sentence never licenses a second unsupported claim or an invented trade",async ()=>{
  assert.equal((await ask("他先观察成交量。"+citation)).mode,"ai");
  assert.equal((await ask("他先观察成交量。"+citation+"\n他已经决定次日清仓。")).mode,"local");
  assert.equal((await ask("他先观察成交量。"+citation+"他已经决定次日清仓。"+citation)).mode,"local");
  assert.equal((await ask("他已经决定次日清仓。"+citation)).mode,"local");
  assert.equal((await ask("他获得了诺贝尔奖。"+citation)).mode,"local");
  assert.equal((await ask("他先观察成交量，并获得了诺贝尔奖。"+citation)).mode,"local");
});
test("a why-question with an unsupported premise or no information match abstains, without a generic market answer",async ()=>{
  const askLocal = (q:string) => askMentor(ctx,person,view,{question:q});
  const trade = await askLocal("为什么他昨天清仓了？");
  assert.match(trade.text,/无法核实.*2026-11-19/);
  assert.deepEqual(trade.evidence,[]);
  const outside = await askLocal("为什么他昨天跟家人吵架？");
  assert.match(outside.text,/没有找到/);
  assert.deepEqual(outside.evidence,[]);
  const relevant = await askLocal("他为什么观察成交量？");
  assert.match(relevant.text,/我先观察成交量/);
  assert.ok(relevant.evidence.some(e => e.id === id));
  assert.ok((await askLocal("怎么看今天的盘面？")).evidence.length>0);
});

test("a caveat in a separate clause cannot establish an unrelated trade or date",async ()=>{
  assert.equal((await ask("无法确认原因，但他已经决定次日清仓。"+citation)).mode,"local");
  assert.equal((await ask("他在2024-08-12表示先观察成交量。"+citation)).mode,"local");
  assert.equal((await ask("依据现有片段，无法确认他是否清仓。"+citation)).mode,"ai");
});
test("dated executions respect the stock code; a publication-day summary is not an execution",async ()=>{
  const imported = [
    {id:"b".repeat(32),date:"2026-11-18",summary:"公开交割摘录记录 买入 000001",excerpt:"2026-11-18 · 000001 · 买入"},
    {id:"c".repeat(32),date:"2026-11-19",summary:"样本内存在跨日重复买入",excerpt:"多次买入000001",basisIds:["b".repeat(32)]},
  ].map(row=>({...row,kind:"trades" as const,title:"交易资料",sourceUrl:"https://example.org/trades",
    topics:["披露成交"],selfReported:false,citation:"[资料:"+row.id+" p.-]"}));
  const tradeView = withMaterialEvidence(view,imported,person);
  const query = (question:string)=>askMentor(ctx,person,tradeView,{question});
  assert.equal((await query("他在2026-11-18买入600002了吗？")).evidence.length,0);
  assert.equal((await query("他在2026-11-19买入000001了吗？")).evidence.length,0);
  assert.equal((await query("他在2026-11-18买入000001了吗？")).evidence.length,1);
});

test("本人直接引语必须逐字落在对应发言，整理意见和未知发言人均不可冒充本人",async ()=>{
  assert.equal((await ask("他写道“我先观察成交量。”"+citation+"。")).mode,"ai");
  assert.equal((await ask("他写道“我只看题材”"+citation+"。")).mode,"local");
  assert.equal((await ask("他自述先观察题材"+citation+"。")).mode,"local");
  assert.equal((await ask("他写道“人物自述”"+citation+"。")).mode,"local");
  for (const origin of ["unconfirmed","secondary"] as const) {
    const changed = {...view,evidence:view.evidence.map(e=>e.id===id ? {...e,origin} : e)};
    const question = "盘面怎么看？";
    const reply = await askMentor(ctx,person,changed,{question,llm:{provider:"local-codex"}},engine("他写道“我先观察成交量。”"+citation+"。"));
    assert.equal(reply.mode,"local");
  }
});

test("二手方法可用于当日条件对照，不能以整理者权重宣称本人硬阈值",async ()=>{
  const imported = {id,title:"二手资料",kind:"secondary" as const,date:"2026-11-18",sourceUrl:"https://example.org/ref",
    summary:"第三方方法归纳",excerpt:"观察成交量，整理者设定阈值 55。",selfReported:false,topics:["量能"],citation};
  const base=buildMentorInsight(person,"2026-11-20",emptyFrame());
  const added=withMaterialEvidence(base,[imported],person);
  const e=added.evidence.find(e=>e.id===id)!;
  assert.equal(e.origin,"secondary"); assert.equal(e.kind,"behavior");
  const askSecondary=(response:string)=>askMentor(ctx,person,added,{question:"成交量怎么观察？",llm:{provider:"local-codex"}},engine(response+citation+"。"));
  assert.equal((await askSecondary("整理资料将 55 列作观察条件，尚无可核实的本人原话")).mode,"ai");
  assert.equal((await askSecondary("实测证明他的阈值是 55")).mode,"local");
  assert.equal((await askSecondary("他自述“观察成交量”")).mode,"local");
});

test("同一份收盘证据里的指标、正负号和交易日期不能互换",async ()=>{
  const market = (key:string,date:string,body:string)=>({
    id:key.repeat(32),kind:"market" as const,date,title:"收盘行情",text:body,source:"收盘数据",
  });
  const today = market("b",view.date,"上涨 5382 家，下跌 181 家，平盘 13 家。首板晋级率 43.10%，炸板率 9.20%。昨日涨停股今日涨幅中位数 -2.37%。");
  const past = market("c","2026-11-19","上涨 181 家，下跌 5382 家。炸板率 43.10%。");
  const sample = {...view,evidence:[today,past,...view.evidence]};
  const refs = [today,past].map(e=>"[资料:"+e.id+" p.-]").join("");
  const answer = (text:string)=>askMentor(ctx,person,sample,{question:"上涨、下跌、炸板率与晋级率、涨幅中位数？",llm:{provider:"local-codex"}},engine(text+refs+"。"));
  assert.equal((await answer("今日上涨 5,382 家，下跌 181 家，炸板率为 9.2%")).mode,"ai");
  assert.equal((await answer("今日上涨 181 家，下跌 5382 家")).mode,"local");
  assert.equal((await answer("今日炸板率为 43.10%")).mode,"local");
  assert.equal((await answer("昨日涨停股今日涨幅中位数为 2.37%")).mode,"local");
});

test("多条成交引用无法给错配的股票、动作和执行日背书",async ()=>{
  const rows = [["b","000001","买入"],["c","000002","卖出"]].map(([key,code,side])=>({
    id:key!.repeat(32),kind:"trades" as const,date:"2026-11-18",title:"公开成交",sourceUrl:"https://example.org/trades",
    summary:"公开交割摘录记录 "+side+" "+code,excerpt:"2026-11-18 · "+code+" · "+side,
    selfReported:false,topics:["披露成交"],citation:"[资料:"+key!.repeat(32)+" p.-]",
  }));
  const sample=withMaterialEvidence(view,rows,person);
  const refs=rows.map(row=>row.citation).join("");
  const answer=(text:string)=>askMentor(ctx,person,sample,{question:"公开成交记录",llm:{provider:"local-codex"}},engine(text+refs+"。"));
  assert.equal((await answer("公开成交记录显示买入 000001，卖出 000002")).mode,"ai");
  assert.equal((await answer("公开成交记录显示买入 000002")).mode,"local");
  assert.equal((await answer("公开成交记录显示买入 000003")).mode,"local");
  assert.equal((await answer("今日公开成交记录显示买入 000001")).mode,"local");
});

test("仅提取原话时直接返回引文，空结果不会被模型补写",async ()=>{
  let calls=0;
  const lookup=(question:string)=>askMentor(ctx,person,view,{question,llm:{provider:"local-codex"}},async ()=>{
    calls++;
    assert.fail("逐字原话不应请求模型");
  });
  const found = await lookup("观察成交量的原话？");
  assert.equal(found.mode,"local"); assert.equal(found.text,"我先观察成交量。"+citation);
  const missing = await lookup("量子隧穿有何原话？");
  assert.equal(missing.evidence.length,0); assert.match(missing.text,/未找到/);
  assert.equal(calls,0);
});
