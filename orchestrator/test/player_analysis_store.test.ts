import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../src/finance/register.ts";
import { bindPlayerProfile, readPlayerAnalysis, writePlayerAnalysis } from "../src/finance/player_analysis.ts";
import { normalizePlayerImport } from "../src/finance/player_analysis_import.ts";

const sample = {schemaVersion:1, matchId:"m",matchName:"赛事",divisionId:"all",divisionName:"总榜",date:"2025-01-03",rankComplete:true,
  expected:2,players:[{id:"a",name:"甲",state:"reported",rank:1,exposure:.6,dayReturn:.01,totalReturn:.1,holdingsState:"complete",symbols:["sh600001"]},
  {id:"b",name:"乙",state:"reported",rank:2,exposure:0,dayReturn:0,totalReturn:0,holdingsState:"empty",symbols:[]}]};

test("当日核图需同场资格，逐字段保存依据，重复提交、历史版本和统计一致",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"player-screenshot-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const ctx={repoRoot:root,dataRoot:root,python:"python",node:process.execPath};
  const scope={matchId:"m",divisionId:"all",date:sample.date,expectedUserId:"101"};
  const base={...sample,players:[{...sample.players[0],state:"unknown",symbols:[],holdingsState:"unknown"},sample.players[1]]};
  const image="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/M9sAAAAASUVORK5CYII=";
  const body={action:"reviewScreenshot",...scope,playerId:"a",revision:1,image,confirmed:true,exposure:1.12};
  await assert.rejects(writePlayerAnalysis(ctx,body),/核验/);
  await bindPlayerProfile(ctx,"101",new AbortController().signal,async()=>({userId:"101",checkedAt:"",matches:[{matchId:"m",name:"赛事"}]}));
  const pre=await writePlayerAnalysis(ctx,{action:"previewImport",data:base});assert.ok("previewId" in pre);
  await writePlayerAnalysis(ctx,{action:"commitImport",previewId:pre.previewId});
  await assert.rejects(writePlayerAnalysis(ctx,{...body,confirmed:false}),/确认/);
  await assert.rejects(writePlayerAnalysis(ctx,{...body,image:"data:image/png;base64,AAAA"}),/识别/);
  await assert.rejects(writePlayerAnalysis(ctx,{...body,expectedUserId:"102"}),/账号/);
  assert.deepEqual(await writePlayerAnalysis(ctx,body),{revision:2});
  assert.deepEqual(await writePlayerAnalysis(ctx,body),{revision:2});
  await assert.rejects(writePlayerAnalysis(ctx,{...body,exposure:.6}),/新版本/);
  const stockReview={...body,revision:2,exposure:undefined,holdingsState:"complete",symbols:["sh600001"]};
  assert.deepEqual(await writePlayerAnalysis(ctx,stockReview),{revision:3});
  const q={...scope,mode:"screenshot",playerId:"a",revision:"3",field:"exposure"};
  assert.deepEqual(readPlayerAnalysis(ctx,q),{image});
  assert.throws(()=>readPlayerAnalysis(ctx,{...q,playerId:"b"}),/没有/);
  assert.throws(()=>readPlayerAnalysis(ctx,{...q,revision:"1"}),/没有/);
  const latest=readPlayerAnalysis(ctx,{...scope,rankBasis:"today"});
  assert.ok("analysis" in latest&&latest.analysis);
  assert.equal(latest.analysis.coverage.reported,1);
  assert.equal(latest.analysis.groups.all.exposure.denominator,2);
  assert.equal(latest.analysis.groups.all.dayReturn.denominator,1);
  assert.deepEqual(latest.analysis.stocks[0].all.holders,["a"]);
});

test("导入校验保留未知字段状态，拒绝重复身份、矛盾的持仓及无效日期",()=>{
  assert.equal(normalizePlayerImport(sample).players[0].symbols[0],"600001");
  assert.throws(()=>normalizePlayerImport({...sample,players:[sample.players[0],sample.players[0]]}),/重复/);
  assert.throws(()=>normalizePlayerImport({...sample,date:"2025-02-31"}),/无效/);
  assert.throws(()=>normalizePlayerImport({...sample,date:"2025-01-04"}),/周末/);
  assert.throws(()=>normalizePlayerImport({...sample,players:[sample.players[0],{...sample.players[1],rank:3}]}),/断档/);
  assert.throws(()=>normalizePlayerImport({...sample,players:[{...sample.players[0],holdingsState:"empty"}]}),/冲突/);
  assert.throws(()=>normalizePlayerImport({...sample,previousTradeDate:sample.date}),/早于/);
});

test("预览隔离、提交幂等、修订回看、关注持久化与跨日历史",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"player-analysis-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const ctx={repoRoot:root,dataRoot:root,python:"python",node:process.execPath};
  assert.deepEqual(readPlayerAnalysis(ctx,{}),{matches:[],membership:null});
  assert.deepEqual(fs.readdirSync(root),[]);
  const prepare=async (data:unknown)=> {
    const result=await writePlayerAnalysis(ctx,{action:"previewImport",data});
    assert.ok("previewId" in result);
    return result.previewId;
  };
  const commit=(previewId:string)=>writePlayerAnalysis(ctx,{action:"commitImport",previewId});
  const bind=(userId:string, ids:string[])=>bindPlayerProfile(ctx,userId,new AbortController().signal,
    async()=>({userId,checkedAt:new Date().toISOString(),matches:ids.map(matchId=>({matchId,name:"赛事",spmatchSeq:"88"}))}));
  await assert.rejects(prepare(sample),/核验/);
  await bind("100",["m"]);
  await bind("200",["m"]);
  await assert.rejects(prepare({...sample,sourceUserId:"100",sourceMatchSeq:"88"}),/登录账号或战绩赛事序号/);
  await assert.rejects(prepare({...sample,sourceUserId:"200",sourceMatchSeq:"89"}),/登录账号或战绩赛事序号/);
  assert.ok(await prepare({...sample,sourceUserId:"200",sourceMatchSeq:"88"}));
  await assert.rejects(prepare({...sample,matchId:"other"}),/有效参赛/);
  const preview=await prepare(sample);
  await assert.rejects(writePlayerAnalysis({...ctx,dataRoot:path.join(root,"other")},{action:"commitImport",previewId:preview}),/过期/);
  assert.deepEqual(await commit(preview),await commit(preview));
  await assert.rejects(bind("100",["m"]),/其他账号/);
  await assert.rejects(writePlayerAnalysis(ctx,{action:"setFollow",matchId:"m",divisionId:"all",playerId:"a",followed:true,expectedUserId:"100"}),/账号已变更/);
  await assert.rejects(writePlayerAnalysis(ctx,{action:"setFollow",matchId:"m",divisionId:"all",playerId:"absent",followed:true}),/没有此选手/);
  await writePlayerAnalysis(ctx,{action:"setFollow",matchId:"m",divisionId:"all",playerId:"a",followed:true});
  const q={matchId:"m",divisionId:"all",date:sample.date,rankBasis:"today"};
  const first=readPlayerAnalysis(ctx,q);
  assert.ok("analysis" in first && first.analysis);
  assert.deepEqual(first.followed,["a"]);
  // Repeated overview reads return independent results and recheck authorization and follows.
  first.analysis.players[0].name="已修改的调用方副本";
  const repeated=readPlayerAnalysis(ctx,q);
  assert.ok("analysis" in repeated && repeated.analysis);
  assert.equal(repeated.analysis.players[0].name,"甲");
  assert.throws(()=>readPlayerAnalysis(ctx,{...q,expectedUserId:"100"}),/账号/);
  await writePlayerAnalysis(ctx,{action:"setFollow",matchId:"m",divisionId:"all",playerId:"a",followed:false});
  const afterUnfollow=readPlayerAnalysis(ctx,q);
  assert.ok("analysis" in afterUnfollow && afterUnfollow.analysis);
  assert.equal(afterUnfollow.analysis.players.find(row=>row.id==="a")?.followed,false);
  await writePlayerAnalysis(ctx,{action:"setFollow",matchId:"m",divisionId:"all",playerId:"a",followed:true});
  const missingPlayer = {...sample,rankComplete:false,players:sample.players.slice(0,1)};
  const staleDay = await prepare(missingPlayer);
  await commit(await prepare({...sample,matchName:"赛事",players:sample.players.map(p=>({...p,name:p.name+"修订"}))}));
  await assert.rejects(commit(staleDay),/已发布新版本/);
  const previewAgain=await writePlayerAnalysis(ctx,{action:"previewImport",data:missingPlayer});
  assert.ok("warnings" in previewAgain && previewAgain.warnings.some(w=>w.includes("覆盖下降")));
  // An already-published identical payload remains safe to retry even after another revision.
  assert.deepEqual(await commit(preview),{matchId:"m",divisionId:"all",date:sample.date,revision:1});
  await commit(await prepare({...sample,date:"2025-01-06",previousTradeDate:"2025-01-03"}));
  const observed=readPlayerAnalysis(ctx,{...q,mode:"history",asOf:first.asOf,playerId:"a"});
  assert.ok("history" in observed && observed.history);
  assert.equal(observed.revision,1);
  assert.equal((observed.history[0] as {name:string}).name,"甲");
  const old=readPlayerAnalysis(ctx,{...q,mode:"history",revision:"1",playerId:"a"});
  assert.ok("history" in old && old.history);
  assert.equal((old.history[0] as {name:string}).name,"甲");
  const current=readPlayerAnalysis(ctx,{...q,date:"2025-01-06",mode:"history",playerId:"a"});
  assert.ok("history" in current && current.history);
  assert.deepEqual(current.history.map(row=>row.date),["2025-01-03","2025-01-06"]);
  assert.equal((current.history[0] as {name:string}).name,"甲修订");
  const stale=await prepare(sample);
  await bind("200",["m"]);
  await assert.rejects(commit(stale),/重新预览/);
  const revoked=await prepare(sample);
  await bind("200",[]);
  assert.throws(()=>readPlayerAnalysis(ctx,{...q,mode:"history",playerId:"a"}),/有效参赛/);
  await assert.rejects(commit(revoked),/有效参赛/);
  await assert.rejects(writePlayerAnalysis(ctx,{action:"setFollow",...q,playerId:"a",followed:false}),/有效参赛/);
  assert.deepEqual(readPlayerAnalysis(ctx,{}).matches,[]);
  await bind("200",["m"]);
  const future=Date.now()+11*60_000;
  t.mock.method(Date,"now",()=>future);
  assert.throws(()=>readPlayerAnalysis(ctx,q),/核验已过期/);
  assert.deepEqual(readPlayerAnalysis(ctx,{}).matches,[]);
});

test("长赛程只解析最近 61 个交易日做统计，选手时间轴仍给整场；榜单披露计入有效报单",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"player-window-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const ctx={repoRoot:root,dataRoot:root,python:"python",node:process.execPath};
  await bindPlayerProfile(ctx,"101",new AbortController().signal,async()=>({userId:"101",checkedAt:"",matches:[{matchId:"m",name:"赛事"}]}));
  const dates:string[]=[];
  for(const d=new Date("2025-01-02T00:00:00Z");dates.length<70;d.setUTCDate(d.getUTCDate()+1))if(![0,6].includes(d.getUTCDay()))dates.push(d.toISOString().slice(0,10));
  for (const [i,date] of dates.entries()) {
    const players=[{id:"a",name:"甲",state:"published",rank:1,exposure:.5,dayReturn:.01,totalReturn:.01*(i+1),holdingsState:"complete",symbols:["600001"]},
      {id:"b",name:"乙",state:"published",rank:2,exposure:0,dayReturn:-.01,totalReturn:-.01*(i+1),holdingsState:"empty",symbols:[]}];
    const pre=await writePlayerAnalysis(ctx,{action:"previewImport",data:{...sample,date,previousTradeDate:dates[i-1]??null,expected:2,players}});
    assert.ok("previewId" in pre);
    await writePlayerAnalysis(ctx,{action:"commitImport",previewId:pre.previewId});
  }
  const scope={matchId:"m",divisionId:"all",date:dates.at(-1)!,expectedUserId:"101",groupSize:"1"};
  const out=readPlayerAnalysis(ctx,scope);
  assert.ok("analysis" in out&&out.analysis);
  assert.equal(out.analysis.coverage.reported,0);
  assert.equal(out.analysis.coverage.disclosed,2);
  const a=out.analysis.players.find(p=>p.id==="a")!;
  assert.equal(a.windowDays,20);
  assert.equal(a.disclosedDays,20);
  assert.equal(a.streak,61);
  assert.equal(a.streakIsLowerBound,true);
  const timeline=readPlayerAnalysis(ctx,{...scope,mode:"history",playerId:"a"});
  assert.ok("history" in timeline);
  assert.equal(timeline.history.length,70);
  assert.equal(timeline.history[0].date,dates[0]);
  assert.equal(Number((timeline.history.at(-1) as {totalReturn:number}).totalReturn.toFixed(4)),.7);
  const stock=readPlayerAnalysis(ctx,{...scope,mode:"history",symbol:"600001"});
  assert.ok("history" in stock);
  assert.equal(stock.history.length,5);
});

test("两个进程：预览存成文档，另一处确认得到；同时确认两次只写入一个版本；每人最多留 8 份预览",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"player-two-proc-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const ctx={repoRoot:root,dataRoot:root,python:"python",node:process.execPath};
  await bindPlayerProfile(ctx,"101",new AbortController().signal,async()=>({userId:"101",checkedAt:"",matches:[{matchId:"m",name:"赛事"}]}));
  const pre=await writePlayerAnalysis(ctx,{action:"previewImport",data:sample});
  assert.ok("previewId" in pre);
  // 预览不在进程内存里：落在数据目录的文档里（换进程照样读得到）
  const dir=path.join(root,"player-analysis","previews");
  assert.deepEqual(fs.readdirSync(dir),[pre.previewId+".json"]);
  const both=await Promise.all([1,2].map(()=>writePlayerAnalysis(ctx,{action:"commitImport",previewId:pre.previewId})));
  assert.deepEqual(both[0],both[1]);
  assert.ok("revision" in both[0] && both[0].revision===1);
  const history=readPlayerAnalysis(ctx,{matchId:"m",divisionId:"all",date:sample.date,mode:"history",playerId:"a"});
  assert.ok("history" in history);
  assert.equal(history.revision,1,"只写入了一个版本");
  for (let i=0;i<9;i++) await writePlayerAnalysis(ctx,{action:"previewImport",data:sample});
  assert.equal(fs.readdirSync(dir).length,8);
  await assert.rejects(writePlayerAnalysis(ctx,{action:"commitImport",previewId:pre.previewId}),/过期/,"最旧的那份被挤掉");
});
