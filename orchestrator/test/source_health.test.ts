import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
