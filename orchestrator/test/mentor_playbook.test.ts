import {archiveReplay} from "./helpers/mentor_edition.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { buildMentorPlaybook, compileMentorPlaybookDraft, registerPlaybookCandidates, type PlaybookCandidate } from "../src/finance/mentor_playbook.ts";
import type { MentorPack } from "../src/finance/mentors.ts";

const pack:MentorPack=JSON.parse(fs.readFileSync(new URL("../../knowledge/mentors/tgb-1116585.json",import.meta.url),"utf8"));

archiveReplay("跨日形成的手册按实际披露时点出现，收盘后的同日行动保留未知",()=>{
  assert.ok(!buildMentorPlaybook(pack,"2017-01-04T11:28:59+08:00").rules.find(r=>r.id==="theme-continuity"));
  assert.equal(buildMentorPlaybook(pack,"2017-01-04T11:29:00+08:00").rules.find(r=>r.id==="theme-continuity")?.status,"candidate");
  assert.equal(buildMentorPlaybook(pack,"2016-11-03").episodes.length,0);
  const episode=buildMentorPlaybook(pack,"2016-11-03T15:07:00+08:00").episodes[0];
  assert.deepEqual(episode.sources.map(s=>s.role),["principle","action"]);
  assert.match(episode.summary,/没有交代/);
});

archiveReplay("先锁定留出问题和预期，再按时点揭晓独立原帖，反向操作保持为反例",()=>{
  const held="2017-06-28T10:00:00+08:00";
  const before=buildMentorPlaybook(pack,held).rules.find(r=>r.id==="risk-confirmation")!;
  assert.equal(before.status,"candidate");
  assert.equal(before.checks[0].result,"unknown");
  assert.equal(before.checks[0].sources.length,1);
  const withoutOutcome={...pack,quotes:pack.quotes.filter(q=>!q.url.endsWith("Msg26145970"))};
  assert.deepEqual(buildMentorPlaybook(withoutOutcome,held),buildMentorPlaybook(pack,held));
  const after=buildMentorPlaybook(pack,"2017-06-28T11:40:00+08:00").rules.find(r=>r.id==="risk-confirmation")!;
  assert.equal(before.checks[0].expected,after.checks[0].expected);
  assert.equal(after.status,"contested");
  assert.equal(after.checks[0].result,"counter");
  assert.ok(after.sources.some(s=>s.role==="mistake"));
  assert.ok(after.checks[0].sources[1].date>after.checks[0].sources[0].date);
});

archiveReplay("正式手册绑定人物和原文；丢失或修改形成材料时规则退出，新人物不会继承旧人手册",()=>{
  const full=buildMentorPlaybook(pack,"2026-11-27");
  assert.deepEqual(full.rules.map(r=>r.status),["tested","contested","tested"]);
  for (const r of full.rules)
    for (const c of r.checks) {
      assert.ok(c.sources.every(s=>s.archivePath && s.date.slice(0,10)>r.sources.at(-1)!.date.slice(0,10)));
      assert.notEqual(c.result,"unknown");
    }
  const changed={...pack,quotes:pack.quotes.map(q=>q.url.endsWith("Msg21720496")?{...q,text:"原文修正"}:q)};
  assert.ok(!buildMentorPlaybook(changed,"2026-11-27").rules.some(r=>r.id==="theme-continuity"));
  assert.equal(buildMentorPlaybook({...pack,id:"dyn"},"2026-11-27").rules.length,0);
});

archiveReplay("新增人物可离线提炼；单日转述、重复原文及未来生成的草案不进入历史手册",()=>{
  const draftPack={...pack,id:"custom"};
  const generated=compileMentorPlaybookDraft(draftPack,"2017-06-30");
  assert.equal(generated.groups.length,4);
  const group=generated.groups[0];
  const sources=group.episodes.map(e=>e.sources[0]);
  const r:PlaybookCandidate={id:"local-rule",title:"关注主线",question:group.question,logic:"观察前排带动",limits:"待复核",purpose:group.purpose,window:{label:"近期",sessions:3},sources};
  registerPlaybookCandidates(draftPack,[r,{...r,id:"fake",sources:sources.map(s=>({...s,text:"补写的原话"}))}],[],"2026-11-28T10:00:00+08:00");
  assert.equal(buildMentorPlaybook(draftPack,"2026-11-27").rules.length,0);
  const actual=buildMentorPlaybook(draftPack,"2026-11-29").rules;
  assert.deepEqual(actual.map(r=>[r.id,r.status]),[["local-rule","candidate"]]);
  const onlyCopies={...pack,id:"other",quotes:[...Array.from({length:3},(_,i)=>({...pack.quotes[0],date:"2017-01-0"+(i+1),text:"如果板块持续带动才会确认，因为龙头还要看跟随者反应。"})),{...pack.quotes[1],origin:"secondary" as const}]};
  assert.equal(compileMentorPlaybookDraft(onlyCopies).groups.length,0);
});

archiveReplay("交割单已公开后才展示按时间留段复核，纳入全部符合口径的动作和未决样本",()=>{
  const pack:MentorPack=JSON.parse(fs.readFileSync(new URL("../../knowledge/mentors/tuixue.json",import.meta.url),"utf8"));
  assert.equal(buildMentorPlaybook(pack,"2017-08-29").rules.length,0);
  const rules=buildMentorPlaybook(pack,"2017-08-30").rules;
  assert.deepEqual(rules.map(r=>[r.id,r.checks.length]),[["plan",2],["follow",6],["manage",8]]);
  for(const r of rules){
    assert.equal(r.status,"contested");
    assert.ok(r.checks.some(c=>c.result==="counter"));
    assert.ok(r.checks.every(c=>c.date>="2017-06-30"));
  }
  assert.ok(rules[1].checks.some(c=>c.result==="unknown"));
});

archiveReplay("选择截止时刻前最近的草案，同一时点重新注册会替换而不污染过去版本",()=>{
  const person={...pack,id:"draft-history"};
  const sources=compileMentorPlaybookDraft(person,"2017-06-30").groups[0].episodes.map(e=>e.sources[0]);
  const v1:PlaybookCandidate={id:"v1",title:"旧稿",question:"问题",logic:"旧判断",limits:"待验",purpose:"theme",window:{label:"短线",sessions:null},sources};
  registerPlaybookCandidates(person,[v1],[],"2026-11-26T16:00:00+08:00");
  registerPlaybookCandidates(person,[{...v1,id:"v2"}],[],"2026-11-28T16:00:00+08:00");
  registerPlaybookCandidates(person,[{...v1,id:"v2-fixed"}],[],"2026-11-28T16:00:00+08:00");
  assert.deepEqual(buildMentorPlaybook(person,"2026-11-26").rules,[]);
  assert.deepEqual(buildMentorPlaybook(person,"2026-11-27").rules.map(r=>r.id),["v1"]);
  assert.deepEqual(buildMentorPlaybook(person,"2026-11-29").rules.map(r=>r.id),["v2-fixed"]);
});
