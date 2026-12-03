import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {recordSource,sourceHealth} from '../src/source_health.ts';
test('cached responses do not inflate live success rate or latency percentiles',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'askill-health-'));
 try{
  recordSource(root,'sample',true,false,100);recordSource(root,'sample',false,false,900);
  for(let i=0;i<10;i++)recordSource(root,'sample',true,true,1);
  const r=sourceHealth(root)[0]!;
  assert.equal(r.success_rate,.5);assert.equal(r.p50_ms,100);assert.equal(r.p95_ms,900);assert.equal(r.latency_samples,2);
  assert.equal(r.consecutive_failures,1);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('field consistency anomalies are recorded separately from failures',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'askill-health-'));
 try{
  recordSource(root,'tx_quotes_batch',true,false,50,{field_anomalies:{'600002':['limit'],'600003':['hl']}});
  recordSource(root,'tx_quotes_batch',true,false,50);
  recordSource(root,'tx_quotes_batch',true,true,1,{field_anomalies:{'600002':['limit']}});
  const r=sourceHealth(root)[0]!;
  assert.equal(r.success,2);assert.equal(r.failed,0);
  assert.equal(r.field_anomalies,2,'cached replays are not counted again');
  assert.match(r.last_field_anomaly??'',/600002\(limit\)/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('旧的 source-health.json 导入库里后改名保留,接着累加',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'askill-health-'));
 try{
  const old={endpoint:'cn_quotes',requests:7,success:5,failed:2,cached:0,consecutive_failures:2,last_ms:300,last_at:'2026-10-09T07:00:00.000Z',durations:[100,300]};
  fs.writeFileSync(path.join(root,'source-health.json'),JSON.stringify([old]));
  recordSource(root,'cn_quotes',true,false,200);
  const r=sourceHealth(root)[0]!;
  assert.deepEqual([r.requests,r.success,r.failed,r.consecutive_failures,r.latency_samples],[8,6,2,0,3]);
  assert.ok(!fs.existsSync(path.join(root,'source-health.json')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'source-health.json.migrated'),'utf8')),[old]);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('两个进程同时记同一个端点:计数累加,不互相覆盖',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'askill-health-'));
 try{
  const mod=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','src','source_health.ts');
  const script=path.join(root,'w.ts');
  fs.writeFileSync(script,`import {recordSource} from ${JSON.stringify(mod)};\nfor(let i=0;i<50;i++)recordSource(process.argv[2],'ep',i%5!==0,false,10);\n`);
  const codes=await Promise.all([0,1,2].map(()=>new Promise<number|null>((resolve)=>spawn(process.execPath,[script,root],{stdio:'inherit'}).on('exit',resolve))));
  assert.deepEqual(codes,[0,0,0]);
  const r=sourceHealth(root)[0]!;
  assert.deepEqual([r.requests,r.success,r.failed],[150,120,30]);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
