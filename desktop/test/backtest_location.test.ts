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
