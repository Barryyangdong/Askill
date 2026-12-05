import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {withRenderer,textOf} from './helpers/render.ts';
import {dossierChips,limitGap,stockNews,stockTrades,TAB_KEYS,TAB_LABEL,tabFromParam} from '../src/verticals/finance/lib/stockPage.ts';

const day=(date:string,extra:any={})=>({date,limit_up:false,boards:null,label:null,first_seal:null,last_seal:null,broken_times:null,seal_fund:null,reason:null,tags:[],missing:null,...extra});
const D:any={symbol:'002281',name:'光迅科技',date:'2026-12-04',window:['2026-12-01','2026-12-02','2026-12-03','2026-12-04'],
 days:[day('2026-12-01',{limit_up:true,boards:1,label:'1板',first_seal:'09:42:10',last_seal:'10:01:00',broken_times:1,seal_fund:123000000,reason:'CPO+光模块',tags:['CPO','光模块']}),
  day('2026-12-02',{limit_up:true,boards:2,label:'2板',first_seal:'09:31:00',last_seal:'09:31:00',broken_times:0,seal_fund:456000000,reason:'CPO+光模块',tags:['CPO','光模块']}),
  day('2026-12-03',{missing:'2026-12-03 涨停池没取到'}),day('2026-12-04')],
 limit_up_count:2,last_limit_up:null,streak:null,
 theme_date:'2026-12-04',themes:[{tag:'光模块',limit_up:5,rank:2,of:30,highest:4,state:'扩散中',member:null,is_top:false}],
 dragon:[{date:'2026-12-02',board:'日涨幅偏离值达 7%',pct:10,span:1,total_net:88000000,hot_net:50000000,institution_net:-20000000,hot:[{name:'章盟主',seat:'国泰君安上海江苏路',buy:60000000,sell:10000000,net:50000000}]}],
 alerts:[{date:'2026-12-04',ts:'09:35:10',kind:'急跌',msg:'2 分钟 -3.1%',pct:-6.2}],
 sentence:'近 4 个交易日涨停 2 次，最近一次 12-02 2板（首封 09:31:00，开板 0 次，原因：CPO+光模块）；所属「光模块」12-04 涨停 5 只，排第 2，题材最高 4 板；12-02 上龙虎榜',
 gaps:['2026-12-03 涨停池没取到'],generated_at:'2026-12-05T00:00:00Z'};

test('个股页栏目：前三个是程序读数，后三个是深挖；旧链接照常落地',()=>{
 assert.deepEqual(TAB_KEYS.map(k=>TAB_LABEL[k]),['走势','短线档案','消息','财报和事件','深度研究','多空辩论']);
 assert.equal(tabFromParam('overview'),'chart');
 assert.equal(tabFromParam('dossier'),'dossier');
});

test('首屏读数：距涨停 / 距跌停按当天涨跌停价算，取不到写不出数',()=>{
 const g=limitGap({price:112,limit_up:136.07,limit_down:111.33});
 assert.equal(g.up!.toFixed(1),'21.5');
 assert.equal(g.down!.toFixed(1),'0.6');
 assert.deepEqual(limitGap({price:null,limit_up:1,limit_down:1}),{up:null,down:null});
 assert.deepEqual(limitGap({price:10,limit_up:null,limit_down:null}),{up:null,down:null});
});

test('短线标签：近 N 日涨停次数（在连板时写连板）、题材位置能点回题材页、最近龙虎榜',()=>{
 assert.deepEqual(dossierChips(D).map(c=>c.text),['近 4 日涨停 2 次','光模块 · 第 2','12-02 龙虎榜']);
 assert.match(dossierChips(D)[1]!.to!,/^\/shortline\/themes\?theme=/);
 assert.deepEqual(dossierChips({...D,streak:3}).map(c=>c.text)[0],'12-04 3板');
 assert.deepEqual(dossierChips({...D,limit_up_count:0,themes:[],dragon:[]}).map(c=>c.text),['近 4 日没有涨停']);
 assert.equal(dossierChips({...D,theme_date:'2026-12-02'})[1]!.text,'12-02 光模块 · 第 2','题材位置不是所看那天的，写明哪天');
 assert.deepEqual(dossierChips(null),[]);
});

test('消息：异动、快讯、公告合成一条流，新的在前，去重，只要窗口以内的',()=>{
 const rows=stockNews({alerts:D.alerts,
  flashes:[{time:'2026-12-04 09:30:00',title:'光迅科技获大单',url:'https://x/1'},{time:'2026-12-04 09:30:00',title:'光迅科技获大单',url:'https://x/2'},{time:'2026-11-20 10:00:00',title:'旧闻',url:''}],
  filings:[{date:'2026-12-03',title:'关于回购的公告',url:'https://f/1'}],since:'2026-12-01'});
 assert.deepEqual(rows.map(r=>`${r.at} ${r.kind} ${r.text}`),['2026-12-04 09:35 异动 2 分钟 -3.1%','2026-12-04 09:30 快讯 光迅科技获大单','2026-12-03 00:00 公告 关于回购的公告']);
});

test('我在这只上的交易：只取这只的持有段，新的在前（只给本机页面）',()=>{
 const ep=(first:string,last:string|null)=>({first_buy:first,last_sell:last,closed:!!last});
 const row=(symbol:string,first:string,last:string|null,pct:number|null)=>({key:symbol+first,kind:'episode',symbol,name:'',date:first,created_at:'',episode:ep(first,last),tag_id:null,playbook:'首板',as_planned:true,planned_stop:null,planned_target:null,plan_late:false,note:'',pnl_pct:pct,realized_pnl:pct===null?null:pct*1000,hold_days:2});
 const rows:any=[row('002281','2026-11-01','2026-11-03',5),row('600519','2026-11-02',null,null),row('002281','2026-11-20',null,null),{...row('002281','2026-11-25',null,null),kind:'manual'}];
 assert.deepEqual(stockTrades(rows,'002281').map(r=>`${r.from} ${r.closed?'清仓':'持有'}`),['2026-11-20 持有','2026-11-01 清仓']);
});

test('短线档案栏目：一句话、二十格、涨停记录（没取到的那天写原因，不当成没涨停）、题材位置、龙虎榜席位',async()=>{
 await withRenderer(async r=>{
  const {DossierTab,DossierSummary}=await r.load('/src/verticals/finance/stock/Dossier.tsx');
  const {queryKeys}=await r.load('/src/verticals/finance/lib/query/keys.ts');
  const {MemoryRouter}=await r.load('react-router-dom');
  const client=r.queryClient();client.setQueryData(queryKeys.market.stock('dossier','002281','latest'),D);
  const tab=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(DossierTab,{symbol:'002281'})),{},{client}));
  assert.match(tab,/近 4 个交易日涨停 2 次/);
  assert.match(tab,/涨停记录.*12-03 涨停池没取到.*12-02 2板 09:31 \/ 09:31 0/);
  assert.match(tab,/光模块 它当天没涨停 涨停 5 · 第 2 \/ 30 · 最高 4 板 · 扩散中/);
  assert.match(tab,/章盟主 国泰君安上海江苏路 \+5,000\.00万/);
  assert.doesNotMatch(tab,/买入|卖出建议|目标价/,'只写已经发生的事');
  const side=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(DossierSummary,{symbol:'002281',onOpen:()=>{}})),{},{client}));
  assert.match(side,/12-02 龙虎榜：章盟主 \+5,000\.00万/);
  assert.match(side,/完整档案/);
  const hk=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(DossierTab,{symbol:'00700'})),{}));
  assert.match(hk,/短线档案只有 A 股有/);
 });
});
