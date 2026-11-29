import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {mentorRoute, type MentorPack} from "../src/finance/mentors.ts";
import {askMentor} from "../src/finance/mentor_interpretation.ts";
import {buildMentorInsight} from "../src/finance/mentor_insight.ts";
import {emptyFrame} from "../src/finance/mentor_insight_market.ts";
import type {MentorPlaybook} from "../src/finance/mentor_playbook.ts";
import {publicMethodsEdition} from "./helpers/mentor_edition.ts";

test("公开发行的十五个人物能从入口打开并生成有出处的收盘判断", {skip:!publicMethodsEdition}, async t=>{
  const repoRoot=fileURLToPath(new URL("../../",import.meta.url));
  const dataRoot=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-public-methods-"));
  t.after(()=>fs.rmSync(dataRoot,{recursive:true,force:true}));
  const ctx={repoRoot,dataRoot,python:"python",node:process.execPath};
  const body=async()=>({});
  const listing=await mentorRoute(ctx,"GET",[],body) as {mentors:{id:string}[]};
  assert.equal(listing.mentors.length,15);
  const guide=fs.readFileSync(path.join(repoRoot,"docs/mentor-method-sources.md"),"utf8");
  for(const {id} of listing.mentors){
    const pack:MentorPack=JSON.parse(fs.readFileSync(path.join(repoRoot,"knowledge/mentors",id+".json"),"utf8"));
    const profile=await mentorRoute(ctx,"GET",[id],body) as {
      playbook:MentorPlaybook; archiveResources:object; quotes:unknown[]; cases:unknown[];
    };
    assert.deepEqual(profile.quotes,[]);
    if (id.startsWith("tgb-")) assert.ok(profile.cases.length>0,id);
    assert.deepEqual(profile.archiveResources,{});
    assert.ok(profile.playbook.rules.length,id);
    assert.ok((pack.referenceProfile?.rules.length ?? 0)>=3,id);
    for (const item of pack.referenceProfile!.rules) {
      assert.ok(item.condition && item.observation && item.reversal, id+" "+item.title);
      assert.ok(item.sourceLinks?.length && item.sourceLinks.every(s=>s.url.startsWith("https://")));
    }
    for(const rule of profile.playbook.rules){
      assert.equal(rule.reading?.basis,"secondary",id);
      assert.equal(rule.status,"candidate");
      assert.ok(rule.sources.every(s=>s.url.startsWith("https://") && !s.archivePath));
    }
    assert.ok(guide.includes("## "+id+"\n"));
    const insight=buildMentorInsight(pack,"2026-11-27",{...emptyFrame(),breadth:70,feedback:2,
      promotion:.4,broken:.1,height:4,sources:{cn_market_breadth_history:"样例收盘",cn_shortline_daily:"样例涨停反馈"}});
    assert.ok(insight.closeVerdict,id);
    for(const claim of Object.values(insight.closeVerdict)){
      assert.ok(claim.text.trim() && claim.evidenceIds.length);
      assert.ok(claim.evidenceIds.every(key=>insight.evidence.some(e=>e.id===key)));
    }
  }
  const id="tgb-1116585";
  const listed=await mentorRoute(ctx,"GET",[id],body) as {cases:{id:string;reveal?:unknown}[];playbook:MentorPlaybook};
  assert.ok(listed.playbook.rules.some(rule=>rule.checks.some(check=>check.result==="counter")));
  const item=listed.cases[0]!;
  assert.equal(item.reveal,undefined);
  const attempt=await mentorRoute(ctx,"POST",[id,"attempt"],async()=>({caseId:item.id,choice:"open",
    reason:"观察盘面后记录历史判断",condition:"等待当时的接力反馈"})) as {reveal:{summary:string;sourcePosts:{url:string}[]}};
  assert.match(attempt.reveal.summary,/公开自述/);
  assert.match(attempt.reveal.sourcePosts[0]!.url,/^https:\/\/m\.tgb\.cn/);
  const pack:MentorPack=JSON.parse(fs.readFileSync(path.join(repoRoot,"knowledge/mentors",id+".json"),"utf8"));
  const answer=await askMentor(ctx,pack,buildMentorInsight(pack,"2026-11-27",emptyFrame()),
    {question:"有没有反例？"});
  assert.match(answer.text,/执行偏离/);
  assert.equal(answer.evidence.length,2);
  assert.ok(answer.evidence.every(e=>e.origin==="secondary" && e.url?.startsWith("https://m.tgb.cn/")));
  const exact=await askMentor(ctx,pack,buildMentorInsight(pack,"2026-11-27",emptyFrame()),
    {question:"请给我 2017-06-28 的本人原话"});
  assert.match(exact.text,/未找到/);
});
