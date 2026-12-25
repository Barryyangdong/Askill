import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {LABELS_VERSION,disclosurePaths,type Daily} from "../src/finance/shortline/dragon_review.ts";
import {backgroundLane} from "../src/finance/shortline/stale_refresh.ts";
const day=(date:string,net:number|null,span=1):Daily=>{
  const amount={net,buy:null,sell:null,turnover:null};
  return {date,gaps:[],rows:[{span,name:"甲股",symbol:"600001",board:"SH",pct:null,total:amount,
    hot:{...amount,seats:[{name:"甲",seat:"营业部",...amount}]},institution:{...amount,seats:[]}}]};
};
test("逐笔保留相反披露、多日榜和缺报，零额、净卖、缺额可以复核",()=>{
  const paths=disclosurePaths([day("04",100,3),day("02",-30),day("01",30),{date:"03",rows:[],gaps:["缺失"]}]);
  assert.equal(paths[0].net,0);
  assert.equal(paths[0].days,2);
  assert.deepEqual(paths[0].path.map(p=>p.net),[30,-30,null,100]);
  assert.equal(paths[0].path[2].status,"未采集");
  assert.equal(disclosurePaths([day("01",-1)])[0].net,-1);
  assert.equal(disclosurePaths([day("01",1),day("02",null)])[0].net,null);
  assert.equal(disclosurePaths([day("01",0)])[0].net,0);
});
test("那只股票当天按投资者类别披露、或者席位明细对不上账:路径里写明,净额不凭空算",()=>{
  const by=day("02",null); by.rows[0]!.seat_state="by_investor"; by.rows[0]!.seat_complete=false; by.rows[0]!.hot.seats=[];
  const loose=day("03",40); loose.rows[0]!.seat_state="incomplete"; loose.rows[0]!.seat_complete=false;
  const paths=disclosurePaths([day("01",30),by,loose]);
  assert.deepEqual(paths[0].path.map(p=>[p.status,p.net]),[["已披露",30],["按投资者类别披露",null],["明细不全",null]]);
  assert.equal(paths[0].net,null,"有一天的净额不知道,累计不给");
});
test("后台一次换十几天的席位:同时最多做两天,出错的不挡后面的",async()=>{
  const lane=backgroundLane(2);let busy=0,most=0;
  const done=await Promise.allSettled([1,2,3,4,5].map(n=>lane(async()=>{
    most=Math.max(most,++busy);
    await new Promise(go=>setTimeout(go,5));
    busy--;
    if(n===2)throw new Error("没取到");
    return n;
  })));
  assert.deepEqual([most,busy,done.map(d=>d.status==="fulfilled"?d.value:null)],[2,0,[1,null,3,4,5]]);
});
test("席位对照表的版本两边同号:取数层 dragon_seats.py 改了表,服务端的 LABELS_VERSION 要跟着改,否则每次都当旧数据重取",()=>{
  const seats=fs.readFileSync(new URL("../../.agents/skills/data-access/scripts/sources/dragon_seats.py",import.meta.url),"utf8");
  assert.equal(Number(/^SEATS_VERSION = (\d+)$/m.exec(seats)?.[1]),LABELS_VERSION);
});
