import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {envelopeOutcome,faultOf,hourOf,noteFetched,noteSourceAttempts,recordSource,recordSourceHour,registerSourceAttemptSink,sourceHealth,sourceHourly,type SourceAttempt} from '../src/source_health.ts';
import {stateDbFast} from '../src/state_db.ts';
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'askill-health-'));
test('cached responses do not inflate live success rate or latency percentiles',()=>{
 const root=tmp();
 try{
  recordSource(root,'sample',{outcome:'ok',ms:100});recordSource(root,'sample',{outcome:'broken',ms:900});
  for(let i=0;i<10;i++)recordSource(root,'sample',{outcome:'ok',cached:true,ms:1});
  const r=sourceHealth(root)[0]!;
  assert.equal(r.success_rate,.5);assert.equal(r.p50_ms,100);assert.equal(r.p95_ms,900);assert.equal(r.latency_samples,2);
  assert.equal(r.consecutive_failures,1);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('field consistency anomalies are recorded separately from failures',()=>{
 const root=tmp();
 try{
  recordSource(root,'tx_quotes_batch',{outcome:'ok',ms:50,extra:{field_anomalies:{'600002':['limit'],'600003':['hl']}}});
  recordSource(root,'tx_quotes_batch',{outcome:'ok',ms:50});
  recordSource(root,'tx_quotes_batch',{outcome:'ok',cached:true,ms:1,extra:{field_anomalies:{'600002':['limit']}}});
  const r=sourceHealth(root)[0]!;
  assert.equal(r.success,2);assert.equal(r.failed,0);
  assert.equal(r.field_anomalies,2,'cached replays are not counted again');
  assert.match(r.last_field_anomaly??'',/600002\(limit\)/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('按原因记:只有「坏了」「内容不全」算故障;还没有、参数不对、演练关掉都不算失败,也不清零之前的连续失败',()=>{
 const root=tmp();
 try{
  // 线上 2026-12-15:收盘后每分钟问一次当天的通达信盘后包(17 点后才发布),健康检查报「连续失败 56 次」
  for(let i=0;i<5;i++)recordSource(root,'cn_shortline_turnover_top',{outcome:'not_available',ms:30});
  let r=sourceHealth(root)[0]!;
  assert.deepEqual([r.requests,r.success,r.failed,r.consecutive_failures,r.not_available],[5,0,0,0,5]);
  assert.equal(r.success_rate,null,'没有一次真取数,成功率无从谈起');
  // 真失败照样累计;随后的「还没有」「参数不对」「演练关掉」不把它抹掉
  recordSource(root,'cn_shortline_turnover_top',{outcome:'broken',ms:3000});
  recordSource(root,'cn_shortline_turnover_top',{outcome:'not_available',ms:30});
  recordSource(root,'cn_shortline_turnover_top',{outcome:'bad_params',ms:1});
  recordSource(root,'cn_shortline_turnover_top',{outcome:'drill',ms:1});
  r=sourceHealth(root)[0]!;
  assert.deepEqual([r.failed,r.broken,r.consecutive_failures,r.not_available,r.bad_params,r.drill],[1,1,1,6,1,1]);
  assert.equal(r.latency_samples,7,'参数不对、演练关掉没真去取,不进耗时');
  recordSource(root,'cn_shortline_turnover_top',{outcome:'incomplete',ms:500});
  r=sourceHealth(root)[0]!;
  assert.deepEqual([r.failed,r.incomplete,r.consecutive_failures],[2,1,2],'内容不全算故障');
  recordSource(root,'cn_shortline_turnover_top',{outcome:'ok',ms:200});
  assert.equal(sourceHealth(root)[0]!.consecutive_failures,0);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('老行(分原因之前)接着累加:「当天还没发布」并进「还没有」,记下分原因从哪一刻起',()=>{
 const root=tmp();
 try{
  const d=stateDbFast(root);
  d.prepare('INSERT INTO source_health(endpoint,row) VALUES (?,?)').run('ep',JSON.stringify({endpoint:'ep',requests:9,success:3,failed:2,cached:0,consecutive_failures:2,last_ms:1,last_at:'2026-12-14T01:00:00.000Z',not_yet_published:4,last_not_yet_published_at:'2026-12-14T09:00:00.000Z'}));
  // 还没再记一次时也照样读得出
  let r=sourceHealth(root)[0]!;
  assert.deepEqual([r.not_available,r.broken,r.incomplete,r.drill],[4,0,0,0]);
  assert.equal(r.last_not_available_at,'2026-12-14T09:00:00.000Z');
  const now=new Date('2026-12-15T02:00:00.000Z');
  recordSource(root,'ep',{outcome:'not_available',ms:5,now});
  r=sourceHealth(root)[0]!;
  assert.deepEqual([r.requests,r.failed,r.not_available,r.consecutive_failures],[10,2,5,2]);
  assert.equal(r.causes_since,now.toISOString());
  assert.ok(!('not_yet_published' in r),'老写法的字段不再出现');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('信封归类:取到 / 内容不全 / 坏了 / 还没有 / 参数不对 / 演练关掉',()=>{
 const att=(...xs:[string,string][])=>({source_attempts:xs.map(([source,outcome])=>({source,iface:'quotes',outcome,note:''}))});
 assert.equal(envelopeOutcome({status:'ok'}),'ok');
 assert.equal(envelopeOutcome({status:'partial',missing:[]}),'ok');
 assert.equal(envelopeOutcome({status:'partial',missing:['600001']}),'incomplete');
 // 缺的那部分还没到发布时刻(取数层标 not_yet_published):到点就齐,算「还没有」,不算内容不全
 assert.equal(envelopeOutcome({status:'partial',missing:[{field:'a',reason:'还没公布'}],extra:{not_yet_published:true}}),'not_available');
 assert.equal(envelopeOutcome({status:'partial',missing:[{field:'a',reason:'还没公布'}],extra:{not_yet_published:'yes'}}),'incomplete','标记只认 true');
 assert.equal(envelopeOutcome({status:'partial',missing:[],extra:{not_yet_published:true}}),'ok','没缺项就是取到了');
 assert.equal(envelopeOutcome({status:'partial',missing:[{field:'a',reason:'x'}],extra:{not_yet_published:true,...att(['tencent','incomplete'])}}),'incomplete','来源尝试里真有一条内容不全的,照算内容不全');
 assert.equal(envelopeOutcome({status:'ok',extra:att(['tencent','incomplete'],['em_push2','ok'])}),'incomplete','有一条内容不全就算内容不全(候补补上了也算)');
 assert.equal(envelopeOutcome({status:'ok',extra:att(['tencent','broken'],['em_push2','ok'])}),'ok','坏了一个、候补取到了:整次算取到');
 assert.equal(envelopeOutcome({status:'failed',errors:[{source:'eastmoney',message:'HTTP 502'}]}),'broken');
 assert.equal(envelopeOutcome({status:'failed',extra:{fail_kind:'bad_params'}}),'bad_params');
 assert.equal(envelopeOutcome({status:'failed',extra:{fail_kind:'not_available'}}),'not_available');
 assert.equal(envelopeOutcome({status:'failed',extra:{not_yet_published:true}}),'not_available');
 assert.equal(envelopeOutcome({status:'failed',extra:{not_yet_published:'yes'}}),'broken','标记只认 true');
 assert.equal(envelopeOutcome({status:'failed',errors:[{source:'input',message:'bad'}]}),'bad_params');
 assert.equal(envelopeOutcome({status:'failed',extra:{drill_blocked:['tencent'],fail_kind:'not_available'}}),'drill','演练关掉优先');
 assert.equal(envelopeOutcome({status:'failed',extra:att(['tencent','disabled'])}),'drill');
 assert.equal(envelopeOutcome({status:'failed',extra:att(['tencent','cooling'],['sina','not_available'])}),'not_available');
 assert.equal(envelopeOutcome({status:'failed',extra:att(['tencent','incomplete'],['sina','not_available'])}),'incomplete');
 assert.equal(envelopeOutcome({status:'failed',extra:att(['tencent','incomplete'],['sina','broken'])}),'broken');
 assert.equal(envelopeOutcome(null),'broken');
});
test('故障原因:不全的记缺项说明,坏了的记错误(脱敏、截短);那一次没写原因就清掉;取到了不动它',()=>{
 assert.equal(faultOf({status:'partial',missing:[{field:'a',reason:'北证50(899050) 没取到'},{field:'b',reason:'x'},{field:'c',reason:''}]}),'北证50(899050) 没取到(另有 1 项)');
 assert.equal(faultOf({status:'partial',missing:[],extra:{source_attempts:[{source:'s1',iface:'i1',outcome:'incomplete',note:'少了一段'}]}}),'少了一段');
 assert.equal(faultOf({status:'failed',errors:[{source:'s1',error:''},{source:'s1',error:'ConnectionError: reset'}]}),'ConnectionError: reset');
 assert.equal(faultOf({status:'failed',errors:[],extra:{source_attempts:[{source:'s1',iface:'i1',outcome:'broken',note:'超时'}]}}),'超时');
 assert.equal(faultOf({status:'ok'}),'');assert.equal(faultOf(null),'');
 const root=tmp();
 try{
  recordSource(root,'sample',{outcome:'incomplete',fault:'北证50 没取到'});
  assert.equal(sourceHealth(root)[0]!.last_fault,'北证50 没取到');
  recordSource(root,'sample',{outcome:'broken',fault:'HTTPError: 403 for https://h.example/api?token=abc123&x=1 '+'长'.repeat(300)});
  const why=sourceHealth(root)[0]!.last_fault??'';
  assert.ok(!why.includes('abc123'),'链接里的口令要遮掉');assert.ok(why.length<=160);
  recordSource(root,'sample',{outcome:'ok'});
  assert.ok(sourceHealth(root)[0]!.last_fault,'取到了不清最近一次故障的原因');
  recordSource(root,'sample',{outcome:'broken'});
  assert.equal(sourceHealth(root)[0]!.last_fault,undefined,'这一次没写原因:不留上一次的');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('按小时记:每个来源每个小时各类各几次(北京时间),读近 7 天;8 天以前的清掉',()=>{
 const root=tmp();
 try{
  const t=new Date('2026-12-15T01:30:00.000Z');   // 北京 09:30
  assert.equal(hourOf(t),'2026-12-15 09');
  assert.equal(hourOf(new Date('2026-12-15T16:10:00.000Z')),'2026-12-16 00','跨过北京时间零点');
  recordSourceHour(root,'eastmoney','','ok',t);
  recordSourceHour(root,'eastmoney','','ok',t);
  recordSourceHour(root,'eastmoney','','broken',t);
  recordSourceHour(root,'em_push2','quotes','incomplete',t);
  recordSourceHour(root,'tencent','quotes','not_available',new Date('2026-12-15T02:05:00.000Z'));
  recordSourceHour(root,'tencent','quotes','bad_params',new Date('2026-12-15T02:06:00.000Z'));
  recordSourceHour(root,'','quotes','ok',t);   // 没有来源名的不记
  recordSourceHour(root,'tencent','quotes','cooling' as never,t);   // 不认识的结果不记
  const rows=sourceHourly(root,{now:new Date('2026-12-15T03:00:00.000Z')});
  assert.deepEqual(rows,[
   {hour:'2026-12-15 09',source:'eastmoney',iface:'',ok:2,broken:1,incomplete:0,not_available:0,bad_params:0},
   {hour:'2026-12-15 09',source:'em_push2',iface:'quotes',ok:0,broken:0,incomplete:1,not_available:0,bad_params:0},
   {hour:'2026-12-15 10',source:'tencent',iface:'quotes',ok:0,broken:0,incomplete:0,not_available:1,bad_params:1},
  ]);
  // 7 天以前的不在近 7 天里;再过一天(另一个小时第一次写)时 8 天以前的被清掉
  assert.equal(sourceHourly(root,{now:new Date('2026-12-22T03:00:00.000Z')}).length,0,'第 8 天读近 7 天:已不含 12-15');
  assert.equal(sourceHourly(root,{days:8,now:new Date('2026-12-22T03:00:00.000Z')}).length,3);
  recordSourceHour(root,'sina','quotes','ok',new Date('2026-12-23T03:00:00.000Z'));
  assert.deepEqual(sourceHourly(root,{days:8,now:new Date('2026-12-23T03:00:00.000Z')}).map(r=>r.source),['sina']);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('一次真取数:登记的来源按小时记整次结果,信封里的来源尝试逐条记并交给接收方(没去取的不记)',()=>{
 const root=tmp();
 const got:SourceAttempt[][]=[];
 const off=registerSourceAttemptSink((_r,a)=>{got.push([...a]);});
 try{
  const now=new Date('2026-12-15T06:00:00.000Z');
  noteFetched(root,'tencent+eastmoney',{status:'ok',extra:{source_attempts:[
   {source:'tencent',iface:'quotes',outcome:'broken',note:'HTTP 502'},
   {source:'em_push2',iface:'quotes',outcome:'ok',note:''},
   {source:'sina',iface:'quotes',outcome:'cooling',note:''},
   {source:'Bad Id',iface:'quotes',outcome:'ok',note:''},
   {source:'sina',iface:'quotes',outcome:'whatever',note:''},
  ]}},now);
  noteFetched(root,'eastmoney',{status:'failed',extra:{drill_blocked:['eastmoney']}},now);
  noteSourceAttempts(root,'not-an-array',now);
  const rows=sourceHourly(root,{now});
  assert.deepEqual(rows.map(r=>[r.source,r.iface,r.ok,r.broken]),[['em_push2','quotes',1,0],['tencent','quotes',0,1],['tencent+eastmoney','',1,0]],'演练关掉的整次不记;冷却中的、形状不对的不记');
  assert.equal(got.length,1);
  assert.deepEqual(got[0]!.map(a=>`${a.source}:${a.outcome}`),['tencent:broken','em_push2:ok','sina:cooling'],'接收方拿到没去取的那条(好补「已改用谁」)');
 }finally{off();fs.rmSync(root,{recursive:true,force:true});}
});
test('旧的 source-health.json 导入库里后改名保留,接着累加',()=>{
 const root=tmp();
 try{
  const old={endpoint:'cn_quotes',requests:7,success:5,failed:2,cached:0,consecutive_failures:2,last_ms:300,last_at:'2026-10-09T07:00:00.000Z',durations:[100,300]};
  fs.writeFileSync(path.join(root,'source-health.json'),JSON.stringify([old]));
  recordSource(root,'cn_quotes',{outcome:'ok',ms:200});
  const r=sourceHealth(root)[0]!;
  assert.deepEqual([r.requests,r.success,r.failed,r.consecutive_failures,r.latency_samples],[8,6,2,0,3]);
  assert.ok(!fs.existsSync(path.join(root,'source-health.json')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'source-health.json.migrated'),'utf8')),[old]);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('两个进程同时记同一个端点:计数累加,不互相覆盖',async()=>{
 const root=tmp();
 try{
  const mod=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','src','source_health.ts');
  const script=path.join(root,'w.ts');
  fs.writeFileSync(script,`import {recordSource,recordSourceHour} from ${JSON.stringify(mod)};\nfor(let i=0;i<50;i++){recordSource(process.argv[2],'ep',{outcome:i%5!==0?'ok':'broken',ms:10});recordSourceHour(process.argv[2],'src','',i%5!==0?'ok':'broken');}\n`);
  const codes=await Promise.all([0,1,2].map(()=>new Promise<number|null>((resolve)=>spawn(process.execPath,[script,root],{stdio:'inherit'}).on('exit',resolve))));
  assert.deepEqual(codes,[0,0,0]);
  const r=sourceHealth(root)[0]!;
  assert.deepEqual([r.requests,r.success,r.failed],[150,120,30]);
  const h=sourceHourly(root).filter(x=>x.source==='src');
  assert.deepEqual([h.reduce((a,x)=>a+x.ok,0),h.reduce((a,x)=>a+x.broken,0)],[120,30],'按小时的也累加');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
