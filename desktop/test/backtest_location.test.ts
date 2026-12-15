import test from 'node:test';
import assert from 'node:assert/strict';
import {backtestSourceKey,backtestJobParams,pendingBacktestTurn} from '../src/verticals/finance/lib/backtestLocation.ts';
test('回测从模式提交、继续补充、恢复任务时来源身份保持稳定',()=>{
 const source=new URLSearchParams('pattern=leader&mode=custom&version=2&symbol=600000&job=old');
 const start=backtestJobParams(source);
 const running=backtestJobParams(start,'new');
 assert.equal(start.get('job'),null);assert.equal(source.get('job'),'old');
 assert.equal(running.get('job'),'new');assert.equal(running.get('symbol'),'600000');
 assert.equal(backtestSourceKey(source),backtestSourceKey(start));
 assert.equal(backtestSourceKey(start),backtestSourceKey(running));
 assert.notEqual(backtestSourceKey(source),backtestSourceKey(new URLSearchParams('mode=custom&version=3')));
});
test('响应丢失后的同一个回测请求复用轮次，新内容、会话或已确认后的再次提交另起轮次',()=>{
 let seq=0;
 const next=()=>String(++seq);
 const initial=pendingBacktestTurn(null,'session','请求',next);
 assert.equal(pendingBacktestTurn(initial,'session','请求',next),initial);
 assert.notEqual(pendingBacktestTurn(initial,'session','改动',next).turn,initial.turn);
 assert.notEqual(pendingBacktestTurn(initial,'other','请求',next).turn,initial.turn);
 assert.notEqual(pendingBacktestTurn(null,'session','请求',next).turn,initial.turn);
});


test("没发出去的回测轮次存进草稿：读得回来，清掉后读不到",async()=>{
 const {resetDraftsForTest}=await import("../src/core/lib/draftStore.ts");
 const {readPendingTurn,savePendingTurn}=await import("../src/verticals/finance/lib/backtestLocation.ts");
 const turn={session:"s1",turn:"m1",text:"没发出去的问题"};
 try{
   savePendingTurn("experiment",turn);
   assert.deepEqual(readPendingTurn("experiment"),turn);
   savePendingTurn("experiment",null);
   assert.equal(readPendingTurn("experiment"),null);
 }finally{resetDraftsForTest();}
});

test("隐私模式不渲染回测草稿、模拟费用和权益曲线",async()=>{
 const {withRenderer,textOf}=await import("./helpers/render.ts");
 await withRenderer(async r=>{
   const {BacktestFigures,BacktestInput}=await r.load("/src/verticals/finance/pages/Backtest.tsx");
   const props={draft:"使用 998877 元进行模拟",running:false,onChange(){},onSend(){}};
   const hidden=r.html(BacktestInput,{...props,hide:true});
   assert.match(hidden,/disabled/);
   assert.doesNotMatch(hidden,/998877/);
   assert.match(r.html(BacktestInput,{...props,hide:false}),/998877/);
   const figures=r.html(BacktestFigures,{hide:true,view:{costs:{fees:123456.75}}});
   assert.match(textOf(figures),/已隐藏权益曲线和费用明细/);
   assert.doesNotMatch(figures,/123456/);
 });
});
