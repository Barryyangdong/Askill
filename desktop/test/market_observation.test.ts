import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer,textOf } from "./helpers/render.ts";
import { traceDiff, type Trace } from "../src/verticals/finance/shortline/watch/traceDiff.ts";

test("离开十分钟，途中离开与缺口能区分，截止之前看不到后续变化",async()=>{
  const trace:Trace={date:"2026-12-10",from:"10:20",time:"10:23",rows:[
    {time:"10:20",at:"10:20:21",stocks:[["000001","甲"],["000002","乙"]]},
    {time:"10:21",at:"10:21:04",stocks:[["000002","乙"]]},
    {time:"10:23",at:"10:23:05",stocks:[["000001","甲"],["000003","丙"]]},
  ]};
  const d=traceDiff(trace);
  assert.deepEqual(d.gaps,["10:22"]);
  assert.deepEqual(d.roster.map(x=>x.status),[1,2,3]);
  assert.equal(d.roster.at(-1)?.steps.at(-1)?.before,"10:21");
  assert.equal(traceDiff(trace,"10:21").roster.some(x=>x.code==="000003"),false);
  await withRenderer(async r=>{
    const { TraceSheet }=await r.load("/src/verticals/finance/shortline/watch/MarketTrace.tsx");
    const text=textOf(r.html(TraceSheet,{trace,jump() {}}));
    assert.match(text,/10:22.*中途变化 1.*甲.*上一时点 10:21.*定位 10:23/);
    const { CohortResult }=await r.load("/src/verticals/finance/shortline/CohortReview.tsx");
    const row={code:"000001",name:"甲",boards:1,high:true,phases:[null,null,null],next:2,outcome:"续板",ret:null};
    const html=r.html(CohortResult,{criterion:"original",result:{date:"2026-12-11",late:true,times:[],rows:[row,{...row,code:"000002",name:"乙",next:null,outcome:"炸板",ret:6.34}],more:[{name:"丙",code:"000003"}]}});
    assert.match(textOf(html),/事后补记.*原名单续板.*1 \/ 2.*乙.*炸板.*6.34%.*新增.*丙/);
  });
});
