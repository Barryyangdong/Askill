import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";
import { type Day, type Plan, type Snapshot, type View, checkpoints, observedPlans } from "../src/verticals/finance/shortline/personal/model.ts";

const date="2026-12-18";
const plan: Plan={name:"观察 A",id:"id-1",theme:"t",theme_name:"示例题材",created_at:"2026-12-17T14:10:00Z",
  version:1,previous:null,min_sealed:5,min_up:1,codes:["600001"],stopped_at:null};
function point(hm:string,met:boolean|null):Snapshot{
  return {at:date+"T"+hm+":00+08:00",scanned_at:date+"T"+hm+":00+08:00",universe_date:"2026-12-17",
    met,sealed:met===null?null:5,sealed_codes:[],theme_total:9,theme_valid:met===null?0:8,up:1,
    stocks:[{code:"600001",name:"示例甲",price:12,last_close:10,up:true,time:hm+":00",source:null,reason:null}],
    reason:met===null?"题材行情中断":null};
}
const lost=point("10:40",false),again=point("11:08",true);
const day:Day={plan,date,latest:point("14:23",null),first:point("09:54",true),lost,transitions:[lost,again],close:null,gaps:[],samples:12,changes:2};
const view:View={date,today:date,dates:[date],plans:[{...plan,id:"new",version:2}],records:[day],
  themes:[{code:"t",name:"示例题材",members:9}],universe_date:date,notice:null,max_plans:10,max_codes:50};
const root="/src/verticals/finance/shortline/personal/";

test("专属盯盘按版本核对名单，留存日期不混入今天新建的计划",()=>{
  assert.deepEqual(observedPlans(view).map(r=>r.plan.id),["new","id-1"]);
  assert.deepEqual(observedPlans({...view,today:"2026-12-19"}).map(r=>r.plan.id),["id-1"]);
  assert.deepEqual(checkpoints(day).map(p=>p.label),["首次满足","首次失效","再次满足","最近采集"]);
  assert.equal(checkpoints({...day,close:day.latest}).at(-1)?.label,"收盘复核");
  assert.equal(checkpoints({...day,latest:lost,close:lost,transitions:[lost]}).at(-1)?.label,"首次失效 · 收盘");
});

test("从提醒恢复当时的读数，缺数不写成零，名称和时刻可核对",async()=>{
  await withRenderer(async r=>{
    const {Evidence}=await r.load(root+"Evidence.tsx");
    const latest=textOf(r.html(Evidence,{record:day}));
    assert.match(latest,/数据待核/);
    assert.match(latest,/题材行情中断/);
    assert.match(latest,/14:23:00/);
    const first=textOf(r.html(Evidence,{record:day,event:"first"}));
    assert.match(first,/示例甲/);
    assert.match(first,/判定 09:54:00/);
    assert.match(first,/≥ 5/);
    assert.match(first,/已核 8 \/ 9/);
    assert.doesNotMatch(first,/题材行情中断/);
    const partial=textOf(r.html(Evidence,{record:day,event:"lost"}));
    assert.doesNotMatch(partial,/与首次满足时/);
    const {RuleEditor}=await r.load(root+"RuleEditor.tsx");
    const editor=textOf(r.html(RuleEditor,{view,draft:{from:plan,replace:true,stocks:[{code:"600001",name:"示例甲"}]}}));
    assert.match(editor,/封板达到 5 家/);
    assert.match(editor,/保存并启用新版/);
    assert.match(editor,/历史采集仍按旧版显示/);
    const {Preview}=await r.load(root+"Preview.tsx");
    const preview=textOf(r.html(Preview,{create(){}}));
    assert.match(preview,/虚构数据/);
    assert.match(preview,/失效提醒.*新建我的观察计划/);
    assert.doesNotMatch(preview,/会员|站内/);
  });
});
