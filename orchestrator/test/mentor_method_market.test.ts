import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {methodMarketContext,readMethodStockBars} from "../src/finance/mentor_method_market.ts";
import {emptyFrame,frameFromResults} from "../src/finance/mentor_insight_market.ts";
import type {MentorPack} from "../src/finance/mentors.ts";
import type {FetchResult} from "../src/service.ts";
import {writeSnapshot,snapshotKey} from "../src/snapshot.ts";

const date="2025-10-10";
const pack:MentorPack={id:"test",name:"人物",summary:"",version:"1",methods:[],cases:[],quotes:[],referenceProfile:{
  source:"整理",url:"https://example.org",asOf:"2025-10-09",scope:"样本",metrics:[],invalidation:"待复核",
  rules:[{title:"价量与题材",condition:"逐股核对",weight:1,marketEvidenceNeeds:["theme_followthrough","stock_price_volume","dragon_activity"]}],
}};
const result=(extra:object,evidence:object[]=[],time=date+"T16:00:00+08:00"):FetchResult=>({envelope:{status:"ok",extra,evidence},fetched_at:time,exit_code:0,out_dir:"",duration_ms:0,stderr_tail:"",cached:true});
const theme=result({date,settled:true},[
  {field:"topic_limit_up",record_key:"题材 A",period:date,value:8},
  {field:"topic_members",record_key:"题材 A",period:date,value:"甲（600001）3板"},
]);
test("收盘题材延续给出昨天的样本家数，缺家数时保留来源的读数和缺口",()=>{
  function structure(previous: number|null, continued: number|null) {
    const rows=[{field:"topic_limit_up",value:18},{field:"topic_continuation_rate",value:1,unit:"小数"},
      {field:"topic_prev_members",value:previous},{field:"topic_prev_still_up",value:continued}]
      .map(row=>({...row,record_key:"甲题材",period:date}));
    const frame=frameFromResults({cn_shortline_themes:result({date,settled:true},rows)},date);
    return frame.reviewEvidence.find(e=>e.key==="theme-structure")!.text;
  }
  assert.match(structure(2,2),/昨天涨停的 2 只，今天 2 只继续涨停/);
  assert.doesNotMatch(structure(2,2),/100%|100\.00%/);
  assert.match(structure(0,0),/昨天没有涨停样本可比/);
  assert.match(structure(null,null),/原表延续率 100.00%.+缺少可核对的样本家数/);
});
test("同一盘面按当时可见方法取核对样本，题材涨停子集无法证明跑赢市场",()=>{
  const frame=frameFromResults({cn_shortline_themes:theme,cn_review_dragon:result({date},[
    {field:"dragon_total_net",record_key:"SH:600001",period:date,value:1e8},
    {field:"dragon_total_net",record_key:"SH:600002",period:date,value:9e8},
  ])},date);
  frame.breadth=99;
  const read=methodMarketContext(pack,date,frame);
  assert.match(read.evidence.find(e=>e.key==="method-theme-followthrough")!.text,/99.00%.*无法据此判断/s);
  assert.match(read.evidence.find(e=>e.key==="method-dragon-activity")!.text,/600001/);
  assert.doesNotMatch(read.evidence.find(e=>e.key==="method-dragon-activity")!.text,/600002/);
  assert.ok(read.gaps.some(s=>s.includes("个股分时")));
  assert.equal(methodMarketContext({...pack,referenceProfile:undefined},date,frame).evidence.length,0);
  assert.equal(methodMarketContext(pack,"2025-10-09",frame).evidence.length,0);
  assert.equal(methodMarketContext(pack,date,emptyFrame()).evidence.length,0);
});
test("仅将同一标的、复盘日可见的配对日 K 送入价量核对，分钟证据独立",t=>{
  const dataRoot=mkdtempSync(path.join(os.tmpdir(),"mentor-kline-"));
  t.after(()=>rmSync(dataRoot,{recursive:true,force:true}));
  const symbol="600001";
  const ctx={dataRoot,repoRoot:"",python:"",node:process.execPath};
  const frame=frameFromResults({cn_shortline_themes:theme},date);
  const bars={code:"sh"+symbol,period:"day",last3:[{date:"2025-10-09",close:10,volume:20},{date,close:11,volume:30}]};
  const save=(time:string)=>writeSnapshot(dataRoot,snapshotKey("tx_kline",symbol,{count:80}),{endpoint:"tx_kline",symbol},result(bars,[],time),()=>true);
  save(date+"T16:00:00+08:00");
  readMethodStockBars(ctx,frame,pack,date);
  let context=methodMarketContext(pack,date,frame);
  assert.match(context.evidence.find(e=>e.key==="method-stock-price-volume")!.text,/10.00%.*1.50 倍/);
  assert.ok(context.gaps.some(s=>s.includes("个股分时")));
  writeSnapshot(dataRoot,snapshotKey("tx_kline",symbol,{period:"m5"}),{endpoint:"tx_kline",symbol},
    result({code:"sh"+symbol,period:"m5",last3:[{datetime:date+" 14:55",close:10.9},{datetime:date+" 15:00",close:11}]}),()=>true);
  save("2025-10-11T16:00:00+08:00");
  readMethodStockBars(ctx,frame,pack,date);
  context=methodMarketContext(pack,date,frame);
  assert.ok(!context.evidence.some(e=>e.key==="method-stock-price-volume"));
  assert.match(context.evidence.find(e=>e.key==="method-stock-minutes")!.text,/14:55.*15:00.*仅覆盖尾盘两点/);
});
