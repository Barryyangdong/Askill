import {archiveReplay} from "./helpers/mentor_edition.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";
import {askMentor, synthesizeMentor} from "../src/finance/mentor_interpretation.ts";
import {buildMentorInsight} from "../src/finance/mentor_insight.ts";
import {emptyFrame, type MarketFrame} from "../src/finance/mentor_insight_market.ts";
import {retrieveMentorEvidence} from "../src/finance/mentor_retrieval.ts";
import type {MentorPack} from "../src/finance/mentors.ts";
import type {lightChatTurn} from "../src/light_chat.ts";

const repoRoot = fileURLToPath(new URL("../../",import.meta.url));
function bundled(id: string): MentorPack {
  return JSON.parse(fs.readFileSync(path.join(repoRoot,"knowledge","mentors",id+".json"),"utf8"));
}
const tuixue = bundled("tuixue");
const ghzw = bundled("ghzw");
const day = "2026-11-27";
const fixture: MarketFrame = {
  ...emptyFrame(), breadth:80,feedback:3,theme:"机器人 12 只",
  sources:{cn_market_breadth_history:"测试收盘统计",cn_shortline_daily:"测试涨停样本",cn_shortline_themes:"测试题材统计"},
};

// Exercise the real synthesis entry point while observing only the context sent to the model.
// The empty answer is deliberate: replay never calls a provider or persists a generated report.
async function capture(pack:MentorPack, date:string, frame:MarketFrame) {
  const dataRoot=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-replay-"));
  try {
    let context:string|undefined;
    const model:typeof lightChatTurn=async opts=>{
      context??=opts.contextText;
      return {reply:"",duration_ms:0,redacted:0,session:"replay"};
    };
    const view=buildMentorInsight(pack,date,frame);
    await synthesizeMentor({repoRoot,dataRoot,node:process.execPath,python:"python"},pack,view,"replay",{llm:{provider:"local-codex"}},model);
    return context;
  } finally { fs.rmSync(dataRoot,{recursive:true,force:true}); }
}

archiveReplay("收盘推演只把所选人物的已核对打法和当日盘面交给模型",async()=>{
  const trader=bundled("tgb-1116585");
  assert.equal(await capture(ghzw,day,fixture),undefined);
  assert.equal(await capture(trader,"2015-01-05",fixture),undefined);
  assert.equal(await capture(trader,day,emptyFrame()),undefined);
  const first=await capture(trader,day,fixture);
  const next=await capture(trader,"2026-11-26",{...fixture,breadth:20});
  assert.match(first ?? "",/80\.00%/);
  assert.match(next ?? "",/20\.00%/);
  assert.doesNotMatch(next ?? "",/80\.00%/);
  assert.match(first ?? "",/人物资料 · 已核对打法/);
  assert.doesNotMatch(first ?? "",/人物资料 · 本人原话|人物资料 · 二手整理/);
  assert.match(first ?? "",/缺同一题材连续各日/);
});

archiveReplay("特定追问从完整人物包召回，换人或退回发言前不能引用该条",async()=>{
  const ctx={repoRoot,dataRoot:os.tmpdir(),node:process.execPath,python:"python"};
  const queries=[
    ["他怎么看国企改革顶层方案出炉后趋势投资者的态度？","顶层方案的出炉"],
    ["他怎样评价打板福建板块的人获取消息的速度？","打板福建板块的那些人"],
    ["博敏电子和邦宝益智那一轮次新股补跌，他当时怎么复盘？","博敏电子的一字跌停"],
    ["他怎么描述自己的隔日交易和打板低吸？","我是隔日交易的"],
  ] as const;
  async function find(pack:MentorPack,date:string,question:string) {
    let context="";
    await askMentor(ctx,pack,buildMentorInsight(pack,date,fixture),{question,llm:{provider:"local-codex"}},async opts=>{
      context=opts.contextText??"";
      return {reply:"",duration_ms:0,redacted:0,session:"replay"};
    });
    return context;
  }
  for (const [question,excerpt] of queries) {
    assert.ok(tuixue.quotes.some(q=>q.text.includes(excerpt)),excerpt);
    assert.ok((await find(tuixue,day,question)).includes(excerpt),question);
    assert.ok(!(await find(ghzw,day,question)).includes(excerpt),question);
  }
  assert.doesNotMatch(await find(tuixue,"2015-09-09",queries[0][0]),/顶层方案的出炉/);
});

archiveReplay("真实原文回放区分发言日期、换一种问法和明确转载的消息",()=>{
  const insight=buildMentorInsight(tuixue,day,fixture);
  const find=(question:string)=>retrieveMentorEvidence(tuixue,insight,question,4);
  assert.deepEqual(find("2015年9月10日他谈国企改革的原话？").map(e=>e.date),["2015-09-10 08:44"]);
  assert.deepEqual(find("2015年9月9日他谈国企改革的原话？"),[]);
  assert.match(find("当天买进下一交易日就卖的原话")[0]?.text ?? "",/我是隔日交易的/);
  const news=find("中国青年网 尼伯特")[0];
  assert.equal(news?.origin,"secondary");
  assert.equal(find("中国青年网转载的尼伯特新闻原文")[0]?.origin,"secondary");
  assert.equal(news?.kind,"behavior");
  assert.deepEqual(find("中国青年网 尼伯特的本人原话？"),[]);
  assert.deepEqual(retrieveMentorEvidence(ghzw,buildMentorInsight(ghzw,day,fixture),"关于盘口强度的本人原话？"),[]);
});
