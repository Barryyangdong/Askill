import test from 'node:test';
import assert from 'node:assert/strict';
import {coverage,quoteAge,type MarketQuote} from '../src/finance/shortline/market_scan.ts';
import {assertArgs} from '../src/service.ts';
test('larger batches require a bounded trusted endpoint declaration',()=>{
 const ep={id:'example',module:'example',function:'example',market:[],args:{codes:[]}};
 assert.throws(()=>assertArgs(ep,{codes:Array(51).fill('x')}));
 assert.equal((assertArgs({...ep,arg_array_limits:{codes:200}},{codes:Array(200).fill('x')}).codes as string[]).length,200);
 assert.throws(()=>assertArgs({...ep,arg_array_limits:{codes:200}},{codes:Array(201).fill('x')}));
 assert.throws(()=>assertArgs({...ep,arg_array_limits:{codes:10000}},{codes:Array(51).fill('x')}));
 assert.throws(()=>assertArgs(ep,{arg_array_limits:200}));
});
const now=Date.parse('2026-11-16T10:00:30+08:00');
const quote:MarketQuote={symbol:'sh600000',name:'样本',price:10.3,pct:3,open:9.9,last_close:10,high:10.4,low:9.8,amount:100,limit_up:11,quote_time:'20261116100000'};
test('coverage keeps missing inventory, stale prices and invalid future time visible',()=>{
 const stocks=[quote,{symbol:'sz000001',name:'二'},{symbol:'bj920001',name:'三'}];
 const c=coverage(stocks,[quote,{...quote,symbol:'sz000001',quote_time:'20261113095900'}],4,now);
 assert.deepEqual([c.fresh,c.stale,c.missing,c.unlisted,c.inventory_complete],[1,1,1,1,false]);
 assert.equal(quoteAge('20261116110000',now),null);assert.equal(quoteAge('garbage',now),null);
 assert.equal(coverage(stocks,[{...quote,price:0}],3,now).missing,3);
});
