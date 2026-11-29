import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { buildMentorPlaybook } from "../src/finance/mentor_playbook.ts";
import type { MentorPack } from "../src/finance/mentors.ts";
import {archiveReplay, publicMethodsEdition} from "./helpers/mentor_edition.ts";

const archives=new URL("../../knowledge/mentors/",import.meta.url);
function pack(id:string):MentorPack {
  return JSON.parse(fs.readFileSync(new URL(id+".json",archives),"utf8").replace(/^\uFEFF/,""));
}
const cutoff="2026-11-27";

test("每位内置人物的观察问题都能追到本人的材料或明确标注的二手档案",()=>{
  for (const file of fs.readdirSync(archives).filter(name=>name.endsWith(".json"))) {
    const person=pack(file.slice(0,-5));
    const {rules}=buildMentorPlaybook(person,cutoff);
    assert.ok(rules.length,person.name);
    for (const rule of rules) {
      assert.ok(rule.reading?.dimensions.length,person.name+" "+rule.id);
      assert.ok(rule.reading.question.length>8);
      if (rule.reading.basis==="secondary") {
        if (!publicMethodsEdition) assert.equal(person.id,"ghzw");
        assert.equal(rule.sources[0].url,person.referenceProfile?.url);
      } else if (rule.status==="candidate") {
        assert.ok(new Set(rule.sources.map(s=>s.date.slice(0,10))).size>=2);
        for (const source of rule.sources) assert.ok(person.quotes.some(q=>q.origin!=="secondary" &&
          q.date===source.date && q.url===source.url && q.text.includes(source.text)),person.name);
      }
    }
  }
});

archiveReplay("炒股养家手册绑定不同日期的原帖；截止、修订和归属变更均会撤下相应方法",()=>{
  const person=pack("tgb-134434");
  const rule=buildMentorPlaybook(person,cutoff).rules.find(r=>r.id==="leader-laggard-feedback")!;
  assert.equal(rule.status,"candidate");
  assert.deepEqual(rule.reading?.dimensions,["emotion","breadth","leaders","themes"]);
  const last=rule.sources.map(s=>s.date).sort().at(-1)!;
  const before=Date.parse(last.replace(" ","T")+":00+08:00")-1;
  assert.ok(!buildMentorPlaybook(person,new Date(before).toISOString()).rules.some(r=>r.id===rule.id));
  for (const bad of [{text:"已校正的内容"},{origin:"secondary" as const}]) {
    const copy={...person,quotes:person.quotes.map(q=>q.url===rule.sources[0].url?{...q,...bad}:q)};
    assert.ok(!buildMentorPlaybook(copy,cutoff).rules.some(r=>r.id===rule.id));
  }
  assert.deepEqual(buildMentorPlaybook({...person,id:"empty-custom"},cutoff).rules,[]);
});

test("只有已发表且可逐字核对的二手档案能提供整理视角",()=>{
  const person=pack("ghzw");
  const ref=person.referenceProfile!;
  assert.equal(buildMentorPlaybook(person,ref.asOf).rules.length,0);
  assert.equal(buildMentorPlaybook(person,cutoff).rules[0].reading?.basis,"secondary");
  const changed={...person,referenceProfile:{...ref,rules:ref.rules.map(r=>({...r,observation:"编辑后的简介"}))}};
  assert.deepEqual(buildMentorPlaybook(changed,cutoff).rules,[]);
});
