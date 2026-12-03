import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../src/finance/register.ts';
import {currentPlugin} from '../src/plugin.ts';
import {upsertRecord} from '../src/ledger.ts';
import {latestArchivedComparison,type ServiceContext} from '../src/service.ts';
test('latest server archive selects exact subject and excludes audit appendix',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'askill-baseline-'));
 try{
  const add=(symbol:string,text:string)=>upsertRecord(root,'note',{category:'debate',title:`多空辩论 · ${symbol}`,body:`## 综合判断\n${text}\n### 数字复核\n不应进入比较基线`});
  add('600825','较早判断');await new Promise(r=>setTimeout(r,10));
  const latest=add('600825','最近一次已保存判断');add('600519','其他股票不得混入');
  const result=latestArchivedComparison({dataRoot:root} as ServiceContext,currentPlugin().debate!,'600825');
  assert.deepEqual(result,{text:'最近一次已保存判断',at:latest.created_at});
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('辩论各角色带上提示词版本;归档记录可以写溯源字段,旧记录不写照样能读',()=>{
 const def=currentPlugin().debate!;
 for(const s of def.stages){
  assert.ok(s.promptRefs?.length,`${s.id} 没有 promptRefs`);
  assert.ok(s.promptRefs!.every(r=>/^finance\.debate\.[a-z-]+@\d+#[0-9a-f]{8}$/.test(r)),s.id);
 }
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'askill-provenance-'));
 try{
  const rec=upsertRecord(root,'note',{category:'debate',title:'多空辩论 · 600825',body:'## 综合判断\n有溯源',prompt_refs:[...def.stages[0]!.promptRefs!],model:'cli-claude'});
  assert.deepEqual(rec.prompt_refs,def.stages[0]!.promptRefs);
  assert.throws(()=>upsertRecord(root,'note',{category:'debate',title:'多空辩论 · 600825',body:'x',prompt_refs:['不是引用']}));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
