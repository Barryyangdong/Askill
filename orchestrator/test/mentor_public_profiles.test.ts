import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {mentorRoute, type MentorPack} from "../src/finance/mentors.ts";
import type {MentorPlaybook} from "../src/finance/mentor_playbook.ts";
import {publicMethodsEdition} from "./helpers/mentor_edition.ts";

test("公开发行的十五个人物能从入口打开，方法都带公开出处", {skip:!publicMethodsEdition}, async t=>{
  const repoRoot=fileURLToPath(new URL("../../",import.meta.url));
  const dataRoot=fs.mkdtempSync(path.join(os.tmpdir(),"mentor-public-methods-"));
  t.after(()=>fs.rmSync(dataRoot,{recursive:true,force:true}));
  const ctx={repoRoot,dataRoot,python:"python",node:process.execPath};
  const body=async()=>({});
  const listing=await mentorRoute(ctx,"GET",[],body) as {mentors:{id:string}[]};
  // 只有人格档案、没有原帖资料包的人物也列在入口里，这里只核对带资料包的十五位
  listing.mentors=listing.mentors.filter(m=>fs.existsSync(path.join(repoRoot,"knowledge/mentors",m.id+".json")));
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
});
