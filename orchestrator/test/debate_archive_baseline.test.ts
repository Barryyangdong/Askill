import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../src/finance/register.ts';
import {currentPlugin} from '../src/plugin.ts';
import {upsertRecord} from '../src/ledger.ts';
import {latestArchivedComparison,type ServiceContext} from '../src/service.ts';
import {debateStagePromptRefs} from '../src/debate.ts';
test('latest server archive selects exact subject and excludes audit appendix',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'askill-baseline-'));
 try{
  const add=(symbol:string,text:string)=>upsertRecord(root,'note',{category:'debate',title:`多空辩论 · ${symbol}`,body:`## 综合判断\n${text}\n### 数字复核\n不应进入比较基线`});
  await add('600825','较早判断');await new Promise(r=>setTimeout(r,10));
  const latest=await add('600825','最近一次已保存判断');await add('600519','其他股票不得混入');
  const result=await latestArchivedComparison({dataRoot:root} as ServiceContext,currentPlugin().debate!,'600825');
  assert.deepEqual(result,{text:'最近一次已保存判断',at:latest.created_at});
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('辩论各角色带上提示词版本;归档记录可以写溯源字段,旧记录不写照样能读',async ()=>{
 const def=currentPlugin().debate!;
 for(const s of def.stages){
  const refs=debateStagePromptRefs(s);
  // 多空两方另带一份立场说明(stance-pro / stance-con);综合者只有角色 + 共用纪律
  const sided=s.id!=='referee';
  assert.equal(refs.length,sided?3:2,`${s.id}:角色 + 共用纪律${sided?' + 立场':''}`);
  if(sided)assert.ok(refs.some(r=>/^finance\.debate\.stance-(pro|con)@/.test(r)),s.id);
  assert.ok(refs.every(r=>/^finance\.debate\.[a-z-]+@\d+#[0-9a-f]{8}$/.test(r)),s.id);
  assert.equal(s.prompt,undefined,`${s.id}:角色指令只写提示词 id,到用时才渲染`);
 }
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'askill-provenance-'));
 try{
  const rec=await upsertRecord(root,'note',{category:'debate',title:'多空辩论 · 600825',body:'## 综合判断\n有溯源',prompt_refs:debateStagePromptRefs(def.stages[0]!),model:'cli-claude'});
  assert.deepEqual(rec.prompt_refs,debateStagePromptRefs(def.stages[0]!));
  await assert.rejects(()=>upsertRecord(root,'note',{category:'debate',title:'多空辩论 · 600825',body:'x',prompt_refs:['不是引用']}));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
