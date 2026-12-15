import test from "node:test";
import assert from "node:assert/strict";
import {withRenderer,textOf} from "./helpers/render.ts";
test("完全清仓同日两笔可以复核到原记录，金额与比例排序独立",async()=>{
 await withRenderer(async r=>{
   const {deepest,linkTrades,contributions,ContributionPanel,DrawdownReview}=await r.load("/src/verticals/finance/journal/DrawdownReview.tsx");
   const points=[100,-300,-80,40].map((pnl,i)=>({pnl,drawdown:[0,300,380,340][i],cum_pnl:[100,-200,-280,-240][i],key:"key"+i,date:"2026-12-10"}));
   assert.deepEqual(deepest(points),[1,2]);
   const rows=points.map((p,i)=>({key:p.key,symbol:"60000"+i,name:"样本"+i,playbook:"打法"+i,pnl_pct:[2,-3,-8,2][i],episode:{closed:true,trade_ids:["id"+i],fills:[]}}));
   const trades=linkTrades(points,[...rows].reverse(),[],{criteria:[],trades:[],reviews:[]});
   assert.equal(contributions(trades,"打法",false)[0].label,"打法1");
   assert.equal(contributions(trades,"打法",true)[0].label,"打法2");
   const s=textOf(r.html(ContributionPanel,{points,trades}));
   assert.match(s,/-380/);assert.match(s,/未关联/);assert.match(s,/样本1/);assert.doesNotMatch(s,/样本3/);
   assert.equal(r.html(DrawdownReview,{v:{risk:{equity:{available:true,points}}},hide:true,env:[]}),"");
 });
});
test("模拟回测从记录渲染双边费用、净额和缺失值",async()=>{
 await withRenderer(async r=>{
   const {TraceTable}=await r.load("/src/verticals/finance/components/SimulationTrace.tsx");
   const s=textOf(r.html(TraceTable,{group:"closed",rows:[{seq:3,code:"TEST",gross:202,fee:5.5,action:"buy"}]}));
   assert.match(s,/双边费用/);assert.match(s,/196\.5/);assert.match(s,/TEST/);assert.match(s,/—/);
 });
});
