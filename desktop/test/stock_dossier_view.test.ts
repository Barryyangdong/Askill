import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {withRenderer,textOf} from './helpers/render.ts';
import {dossierChips,limitGap,priceDigits,seatNets,stockNews,stockTrades,TAB_KEYS,TAB_LABEL,tabFromParam} from '../src/verticals/finance/lib/stockPage.ts';
import {zhText} from '../src/verticals/finance/lib/zhText.ts';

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

test('同一位游资有两个席位上榜：合成一条净额，不摆两遍名字',()=>{
 // 2026-12-24 爱丽家居：章盟主一个席位买、一个席位卖
 assert.deepEqual(seatNets([{name:'章盟主',net:26218500},{name:'章盟主',net:-21058100},{name:'宁波桑田路',net:13262600}]),
  [{name:'宁波桑田路',net:13262600},{name:'章盟主',net:5160400}]);
 assert.deepEqual(seatNets([]),[]);
});

test('只有它一只涨停的题材不写「最高板」，写「只有它涨停」；有别的票一起涨停才谈最高板',async()=>{
 await withRenderer(async r=>{
  const {DossierSummary,DossierTab}=await r.load('/src/verticals/finance/stock/Dossier.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const {dossierQuery}=await r.load('/src/verticals/finance/lib/stockQueries.ts');
  const themes=[{tag:'存储测试',limit_up:1,rank:8,of:16,highest:3,state:null,member:{boards:3,label:'3板'},is_top:true},{tag:'PCB',limit_up:4,rank:2,of:16,highest:3,state:null,member:{boards:3,label:'3板'},is_top:true}];
  const client=r.queryClient();client.setQueryData(dossierQuery.key({symbol:'002281'}),{...D,themes});
  const show=(el:any)=>textOf(r.html(()=>createElement(MemoryRouter,null,createElement(el,{symbol:'002281'})),{},{client}));
  assert.match(show(DossierSummary),/存储测试 只有它涨停 · 第 8 \/ 16 PCB 涨停 4 · 第 2 \/ 16 · 题材最高板/);
  assert.match(show(DossierTab),/存储测试 它 3板 涨停 1/);
  assert.match(show(DossierTab),/PCB 它 3板 题材最高板 涨停 4/);
  assert.equal(dossierChips({...D,themes})[1]!.text,'存储测试 · 第 8');
 });
});

test('原因写的是少见的叫法：写线名，整页另写它的原文；票全在更大的线里的不排名，写明在哪条线里',async()=>{
 await withRenderer(async r=>{
  const {DossierSummary,DossierThemes}=await r.load('/src/verticals/finance/stock/Dossier.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const {dossierQuery}=await r.load('/src/verticals/finance/lib/stockQueries.ts');
  // 2026-12-25 的全市场最高标：原来档案里写的是没有对应的题材
  const robot={tag:'机器人',via:['机器人关节模组壳体'],limit_up:4,rank:1,of:16,highest:4,state:'降温',member:{boards:4,label:'4板'},is_top:true};
  const inner={tag:'减速器',limit_up:7,rank:null,of:16,inside:'机器人',highest:2,state:'维持',member:null,is_top:false};
  const d={...D,themes:[robot,inner]};
  const client=r.queryClient();client.setQueryData(dossierQuery.key({symbol:'002281'}),d);
  const text=(el:any)=>textOf(r.html(()=>createElement(MemoryRouter,null,el),{},{client}));
  const side=text(createElement(DossierSummary,{symbol:'002281'}));
  assert.match(side,/机器人 涨停 4 · 第 1 \/ 16 · 题材最高板/);
  assert.match(side,/减速器 它当天没涨停 涨停 7 · 都在「机器人」里/);
  const block=text(createElement(DossierThemes,{d}));
  assert.match(block,/机器人 它 4板 题材最高板 涨停原因里写的是「机器人关节模组壳体」 涨停 4 · 第 1 \/ 16 · 最高 4 板 · 降温/);
  assert.deepEqual([dossierChips({...D,themes:[robot]})[1]!.text,dossierChips({...D,themes:[inner]})[1]!.text],['机器人 · 第 1 · 最高板','减速器 · 涨停 7']);
  // 没有位置可说的几种，各写各的
  assert.match(text(createElement(DossierThemes,{d:{...D,themes:[],last_limit_up:null}})),/近 4 个交易日没看到它涨停，没有位置可说/);
  assert.match(text(createElement(DossierThemes,{d:{...D,themes:[],last_limit_up:null,days:[day('2026-12-04',{missing:'2026-12-04 涨停池正在取'})]}})),/涨停记录正在取/);
  assert.match(text(createElement(DossierThemes,{d:{...D,themes:[],last_limit_up:{...D.days[1]!,reason:null,tags:[]}}})),/原因没取到，排不出位置/);
 });
});

test('页头的价至少两位小数，场内基金三位的照写三位',()=>{
 assert.deepEqual([1531,12.3,20.88,1.234,0.1+0.2,null].map(p=>p===null?priceDigits(p):p.toFixed(priceDigits(p))),['1531.00','12.30','20.88','1.234','0.30',2]);
});

test('消息：异动、快讯、公告合成一条流，新的在前，去重，只要窗口以内的',()=>{
 const rows=stockNews({alerts:D.alerts,
  flashes:[{time:'2026-12-04 09:30:00',title:'光迅科技获大单',url:'https://x/1'},{time:'2026-12-04 09:30:00',title:'光迅科技获大单',url:'https://x/2'},{time:'2026-11-20 10:00:00',title:'旧闻',url:''}],
  filings:[{date:'2026-12-03',title:'关于回购的公告',url:'https://f/1'}],since:'2026-12-01'});
 assert.deepEqual(rows.map(r=>`${r.at} ${r.kind} ${r.text}`),['2026-12-04 09:35 异动 2 分钟 -3.1%','2026-12-04 09:30 快讯 光迅科技获大单','2026-12-03 00:00 公告 关于回购的公告']);
});

test('消息：同一天急拉急跌三次以上收成一行，点开是逐条；封板、快讯照旧逐条列，不被淹掉',async()=>{
 const at=(date:string,ts:string,kind:string,msg:string)=>({date,ts,kind,msg,pct:null});
 const rows=stockNews({alerts:[at('2026-12-24','10:09:00','急拉','2 分钟 +1.8%(现价 20.88,今日 +10.0%)'),at('2026-12-24','10:09:00','封板','触及涨停 20.88'),
   at('2026-12-24','10:07:27','急跌','36 秒 -1.8%(现价 20.51,今日 +8.1%)'),at('2026-12-24','09:57:00','急拉','1 分钟 +1.6%'),at('2026-12-23','09:31:00','急拉','2 分钟 +2.0%')],
  flashes:[{time:'2026-12-24 10:08:00',title:'数据安全板块高开',url:''}],filings:[],since:'2026-12-01'});
 assert.deepEqual(rows.map(r=>`${r.at.slice(5)} ${r.kind} ${r.text}`),['12-24 10:09 异动 触及涨停 20.88','12-24 10:09 异动 急拉 2 次、急跌 1 次，最近一次 2 分钟 +1.8%（现价 20.88，今日 +10.0%）','12-24 10:08 快讯 数据安全板块高开','12-23 09:31 异动 2 分钟 +2.0%']);
 assert.deepEqual(rows[1]!.more!.map(r=>r.at.slice(11)),['10:09','10:07','09:57']);
 const full=Array.from({length:50},(_,i)=>at(i<40?'2026-12-24':'2026-12-23',`10:${String(59-i).padStart(2,'0')}:00`,i%2?'急拉':'急跌','1 分钟 +1.6%'));
 assert.deepEqual(stockNews({alerts:full,flashes:[],filings:[]}).map(r=>r.text),['急拉 20 次、急跌 20 次，最近一次 1 分钟 +1.6%','急拉急跌至少 10 次，最近一次 1 分钟 +1.6%'],'档案装满 50 条时，最早那天可能不全，不报准数');
 assert.equal(zhText('营收 1,234.5 万元,同比(未审计):16:30 公布;'),'营收 1,234.5 万元，同比（未审计）：16:30 公布；','数字中间的逗号、几点几分的冒号不动');
 assert.equal(zhText('公告原文:https://example.org/a'),'公告原文：https://example.org/a','网址里的冒号不动');
 await withRenderer(async r=>{
  const {StockNewsList}=await r.load('/src/verticals/finance/stock/StockNews.tsx');
  const html=r.html(StockNewsList,{rows});
  assert.match(html,/<details[^>]*><summary[^>]*>急拉 2 次、急跌 1 次/);
  assert.equal(html.match(/<details/g)!.length,1);
  assert.match(textOf(html),/10:07 ?36 秒 -1\.8%（现价 20\.51，今日 \+8\.1%）/);
 });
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
  const {MemoryRouter}=await r.load('react-router-dom');
  const client=r.queryClient();const {dossierQuery}=await r.load('/src/verticals/finance/lib/stockQueries.ts');client.setQueryData(dossierQuery.key({symbol:'002281'}),D);
  const tab=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(DossierTab,{symbol:'002281'})),{},{client}));
  assert.match(tab,/近 4 个交易日涨停 2 次/);
  assert.match(tab,/涨停记录.*12-03 涨停池没取到.*12-02 2板 09:31 \/ 09:31 0/);
  assert.match(tab,/光模块 它当天没涨停 涨停 5 · 第 2 \/ 30 · 最高 4 板 · 扩散中/);
  assert.match(tab,/章盟主 国泰君安上海江苏路 \+5,000\.00万/);
  assert.doesNotMatch(tab,/买入|卖出建议|目标价/,'只写已经发生的事');
  const side=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(DossierSummary,{symbol:'002281',onOpen:()=>{}})),{},{client}));
  assert.match(side,/近 4 个交易日涨停 2 次 1 日涨停池缺数/,'摘要第一行是涨停次数，缺数的日子也在这里说');
  assert.doesNotMatch(side,/最近一次 12-02 2板（首封/,'那句长话和下面几行是同一组事实，摘要里不再重复');
  assert.match(side,/光模块 它当天没涨停 涨停 5 · 第 2 \/ 30/);
  assert.match(side,/12-02 龙虎榜 合计 \+8,800\.00万 机构 -2,000\.00万 游资 \+5,000\.00万 章盟主 \+5,000\.00万/,'龙虎榜写净额，不只写认没认出游资');
  assert.match(side,/完整档案/);
  // 题材位置是空的（涨停原因全是公司自己的事，题材排行不收）：写出涨停原因，不留白
  const last={...D.days[1]!,reason:'拟收购+回购',tags:['拟收购','回购']};
  client.setQueryData(dossierQuery.key({symbol:'002281',date:'2026-12-02'}),{...D,themes:[],last_limit_up:last,dragon:[{...D.dragon[0],hot:[],hot_net:0,institution_net:0}]});
  const bare=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(DossierSummary,{symbol:'002281',date:'2026-12-02'})),{},{client}));
  assert.match(bare,/12-02 涨停原因： 拟收购、回购 是公司自己的事，不算题材/);
  assert.match(bare,/12-02 龙虎榜 合计 \+8,800\.00万 席位里没有认出常见的游资/,'机构、游资是 0 就不占地方');
  const hk=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(DossierTab,{symbol:'00700'})),{}));
  assert.match(hk,/短线档案只有 A 股有/);
 });
});

test('今天的涨停池还没定稿：写「还没定稿」，不算缺数，也不说成没取到',async()=>{
 const W={...D,limit_up_count:0,days:[day('2026-12-01'),day('2026-12-02'),day('2026-12-03'),day('2026-12-04',{missing:'2026-12-04 涨停池还没定稿'})],gaps:['12-04 的涨停池 17:00 才定稿，那时再补上']};
 await withRenderer(async r=>{
  const {DossierTab,DossierSummary,DossierChips}=await r.load('/src/verticals/finance/stock/Dossier.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const {dossierQuery}=await r.load('/src/verticals/finance/lib/stockQueries.ts');
  const {debateMaterial}=await r.load('/src/verticals/finance/lib/debateModel.ts');
  const client=r.queryClient();client.setQueryData(dossierQuery.key({symbol:'002281'}),W);
  const draw=(el:any)=>textOf(r.html(()=>createElement(MemoryRouter,null,el),{},{client}));
  const tab=draw(createElement(DossierTab,{symbol:'002281'})),side=draw(createElement(DossierSummary,{symbol:'002281'})),chips=draw(createElement(DossierChips,{d:W}));
  assert.match(tab,/12-04 涨停池还没定稿/);
  for(const t of [tab,side,chips])assert.doesNotMatch(t,/涨停池没取到|涨停池缺数/);
  assert.match(debateMaterial(W).text,/没有涨停（12-04 的涨停池还没定稿）/);
 });
});

test('涨停池还在后台取的那天写「正在取」，和没取到分开，也不说没有涨停',async()=>{
 const W={...D,stale:true,limit_up_count:0,days:[day('2026-12-01',{missing:'2026-12-01 涨停池正在取'}),day('2026-12-02',{missing:'2026-12-02 涨停池没取到'}),day('2026-12-03'),day('2026-12-04')]};
 await withRenderer(async r=>{
  const {DossierTab}=await r.load('/src/verticals/finance/stock/Dossier.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const {dossierQuery}=await r.load('/src/verticals/finance/lib/stockQueries.ts');
  const client=r.queryClient();client.setQueryData(dossierQuery.key({symbol:'002281'}),W);
  const html=r.html(()=>createElement(MemoryRouter,null,createElement(DossierTab,{symbol:'002281'})),{},{client});
  assert.match(html,/12-01[^"]*涨停池正在取/);
  assert.match(html,/12-02[^"]*涨停池没取到/);
 });
});
