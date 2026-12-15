import assert from "node:assert/strict";
import test from "node:test";
import {disclosurePaths,type Daily} from "../src/finance/shortline/dragon_review.ts";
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
