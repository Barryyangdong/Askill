import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { mentorRoute } from "../src/finance/mentors.ts";
import { mentorToday } from "../src/finance/mentor_market.ts";
import { mentorShortline } from "../src/finance/mentor_shortline.ts";
import type { lightChatTurn } from "../src/light_chat.ts";
import type { MentorPlaybook } from "../src/finance/mentor_playbook.ts";

test("imported independent accounts build a dated candidate and repeated research reuses the revision",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-study-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const ctx={dataRoot:root,repoRoot:process.cwd(),python:"python",node:process.execPath};
  let calls=0;
  const coach:typeof lightChatTurn=async opts=>{
    calls++;
    if (calls===1) return {session:"test",duration_ms:1,redacted:1,reply:""};
    const {groups}=JSON.parse(opts.contextText!);
    const group=groups.find((g:{purpose:string})=>g.purpose==="theme");
    const excerpts=group.episodes.map((e:{id:string})=>e.id);
    const rule={title:"看板块有没有跟随",question:"个股冲高以后板块有没有持续跟随",logic:"先核对同组持续性，再判断个股带动",limits:"单一强股走强时只能观察",purpose:"theme",windowLabel:"从首次走强看到板块跟随",basisKind:"判断方法",
      events:excerpts};
    return {session:"test",duration_ms:1,redacted:0,reply:JSON.stringify({rules:[rule]})};
  };
  const request=(method:string,parts:string[],body={})=>mentorRoute(ctx,method,parts,async()=>body,{coach,today:mentorToday,shortline:mentorShortline});
  const person=await request("POST",[],{name:"跨日研究样本"}) as {id:string};
  const evidence=[
    ["2018-03-01","首日个股","如果龙头走强而板块没有带动，我先等同组有没有跟随，只有个股冲高还不能认定主线。"],
    ["2019-02-12","板块联动","因为主流板块连续出现承接，领涨个股后面的股票也都跟上，所以我会重新审视题材持续性。"],
  ];
  for (const [day,title,text] of evidence) await request("POST",[person.id,"materials"],{kind:"statement",title,text,publicSource:true,publishedAt:day,sourceUrl:"https://example.org/"+day});
  const body={llm:{provider:"cli-codebuddy",model:"codebuddy"}};
  const result=await request("POST",[person.id,"distill"],body);
  assert.deepEqual(result,{version:1,count:1});
  assert.deepEqual(await request("POST",[person.id,"distill"],body),result);
  assert.equal(calls,2);
  const profile=await request("GET",[person.id]) as {playbook:MentorPlaybook};
  assert.equal(profile.playbook.rules[0].status,"candidate");
  assert.equal(profile.playbook.rules[0].sources.length,2);
  const boot=JSON.parse(fs.readFileSync(path.join(root,"mentor-playbooks",person.id,"revisions.json"),"utf8"));
  assert.equal(boot.length,1);
  await request("POST",[person.id,"materials"],{kind:"statement",title:evidence[0][1],text:"更正记录。当时材料不全，无法还原先后顺序。",publicSource:true,publishedAt:evidence[0][0],sourceUrl:"https://example.org/"+evidence[0][0]});
  const corrected=await request("GET",[person.id]) as {playbook:MentorPlaybook};
  assert.equal(corrected.playbook.rules.length,0);
});

test("换一个存储：人物档案、资料、规则草稿都进新存储，行为不变，原数据目录下不落文件",async t=>{
  const { filesUnder, swapStore } = await import("./helpers/swap_store.ts");
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-study-swap-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const other=swapStore(t,root);
  const ctx={dataRoot:root,repoRoot:process.cwd(),python:"python",node:process.execPath};
  const coach:typeof lightChatTurn=async opts=>{
    const {groups}=JSON.parse(opts.contextText!);
    const group=groups.find((g:{purpose:string})=>g.purpose==="theme");
    const rule={title:"看板块有没有跟随",question:"个股冲高以后板块有没有持续跟随",logic:"先核对同组持续性，再判断个股带动",limits:"单一强股走强时只能观察",purpose:"theme",windowLabel:"从首次走强看到板块跟随",basisKind:"判断方法",
      events:group.episodes.map((e:{id:string})=>e.id)};
    return {session:"test",duration_ms:1,redacted:0,reply:JSON.stringify({rules:[rule]})};
  };
  const request=(method:string,parts:string[],body={})=>mentorRoute(ctx,method,parts,async()=>body,{coach,today:mentorToday,shortline:mentorShortline});
  const person=await request("POST",[],{name:"跨日研究样本"}) as {id:string};
  for (const [day,title,text] of [
    ["2018-03-01","首日个股","如果龙头走强而板块没有带动，我先等同组有没有跟随，只有个股冲高还不能认定主线。"],
    ["2019-02-12","板块联动","因为主流板块连续出现承接，领涨个股后面的股票也都跟上，所以我会重新审视题材持续性。"],
  ]) await request("POST",[person.id,"materials"],{kind:"statement",title,text,publicSource:true,publishedAt:day,sourceUrl:"https://example.org/"+day});
  assert.deepEqual(await request("POST",[person.id,"distill"],{llm:{provider:"cli-codebuddy",model:"codebuddy"}}),{version:1,count:1});
  const profile=await request("GET",[person.id]) as {playbook:MentorPlaybook};
  assert.equal(profile.playbook.rules[0].status,"candidate");
  const listed=await request("GET",[]) as {mentors:{id:string}[]};
  assert.ok(listed.mentors.some(m=>m.id===person.id));
  const stored=filesUnder(other).filter(f=>!f.endsWith(".lockdb"));
  assert.ok(stored.includes(path.join("mentor-profiles",person.id+".json")));
  assert.ok(stored.includes(path.join("mentor-materials",person.id,"index.json")));
  assert.ok(stored.includes(path.join("mentor-playbooks",person.id,"revisions.json")));
  assert.deepEqual(filesUnder(root),[]);
});
