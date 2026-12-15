import test from "node:test";
import assert from "node:assert/strict";
import {createElement} from "react";
import {withRenderer,textOf} from "./helpers/render.ts";

test("按打法做题前看不到次日公布和失效条件，揭晓后看初答及证据属性",async()=>{
  await withRenderer(async r=>{
    const {TrainingQuestion,TrainingReview}=await r.load("/src/verticals/finance/components/MentorTraining.tsx");
    const scene={id:"hash",date:"2025-11-11",holdout:true,setup:"观察分歧",readings:[{key:"limit_up",label:"涨停家数",value:42,unit:"家"}]};
    const form=textOf(r.html(TrainingQuestion,{scene,busy:false,submit(){}}));
    assert.match(form,/42家/);
    assert.match(form,/只看对照/);
    assert.doesNotMatch(form,/2025-11-12|后续原文/);
    const review=textOf(r.html(TrainingReview,{answer:{...scene,next:"2025-11-12",actual:-1.5,matched:false,expectation:"正溢价",condition:"无法延续",reason:"承接尚可",invalid:"后续原文",at:"2025-11-13"}}));
    assert.match(review,/初答.*承接尚可.*无法延续.*市场事实.*-1.5%.*方向相反.*后续原文/);
    const {lockDrill}=await r.load("/src/verticals/finance/lib/mentorHall.ts");
    const initial=lockDrill(null,{stageId:"a",judgment:"A",plan:"原条件",at:"1"},{id:"old",reading:{stageId:"s1"}});
    const redo=lockDrill(initial,{stageId:"b",judgment:"B",plan:"改写",at:"2"},{id:"new",reading:{stageId:"s2"}});
    assert.equal(redo.first.plan,"原条件");
    assert.equal(redo.refId,"old");
  });
});
test("选手核对两端版本、持仓变动，不完整名单不作差分",async()=>{
  await withRenderer(async r=>{
    const {PlayerWindow}=await r.load("/src/verticals/finance/components/PlayerWindow.tsx");
    const a={date:"2025-03-14",revision:2,totalReturn:.5,state:"published",holdingsState:"complete",symbols:["600001","600002"]};
    const b={...a,date:"2025-03-17",revision:4,totalReturn:.4,symbols:["600002","600003"]};
    const view=(row:typeof b)=>textOf(r.html(PlayerWindow,{rows:[a,row],range:[],select(){}}));
    assert.match(view(b),/-6.67%.*v2.*v4.*新增 1.*600003.*延续 1.*600002.*退出 1.*600001/);
    assert.match(view({...b,holdingsState:"partial"}),/无法判断新增/);
  });
});
test("席位榜相抵、净卖与单日次数保留可展开入口",async()=>{
  await withRenderer(async r=>{
    const {SeatPaths}=await r.load("/src/verticals/finance/components/ReviewDragon.tsx");
    const {MemoryRouter}=await r.load("react-router-dom");
    const row={last_date:"2026-11-30",stock:"甲股",symbol:"600001",days:2,path:[{date:"2026-11-27",span:1,seats:[{}],net:1},{date:"2026-11-30",span:1,seats:[{}],net:-1}]};
    const view=textOf(r.html(()=>createElement(MemoryRouter,{},createElement(SeatPaths,{rows:[{...row,name:"甲席位",net:0},{...row,name:"乙席位",net:-10000}]})),{}));
    assert.match(view,/甲席位.*↑.*↓.*单日 2 次.*相抵.*乙席位.*净卖.*1 万/);
  });
});
