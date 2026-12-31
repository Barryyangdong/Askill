import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {withRenderer,textOf} from './helpers/render.ts';

// 🔴 在日本时区下跑：速览里的时间照样是北京时间
process.env.TZ='Asia/Tokyo';
const G=await import('../src/verticals/finance/lib/glance.ts');

const row=(code:string,name:string,pct:number|null,today=true)=>({code,name,price:pct===null?null:10,pct,amount_yuan:null,quote_time:'20261012100130',today});
const V:any={date:'2026-10-12',clock:'10:01:32',phase:'morning',phase_label:'上午连续竞价',trading_day:true,detecting:true,poll_ms:3000,quote_day:'2026-10-12',
 holdings:[{...row('000001','平安银行',1.2),pnl_pct:20}],watchlist:[row('300750','宁德时代',-0.8),row('002594','比亚迪',2.1)],
 ladder:{sample_date:'2026-10-09',quote_date:'2026-10-12',highest:9,rows:[{...row('600825','新华传媒',10),boards:9,label:'9板',sector:'出版',at_limit:true}]},
 turnover:null,bigcap:null,notes:[],rules:{surge_pct:1.5,window_min:3,cooldown_min:5},source:'腾讯实时行情',
 alerts:[{ts:'10:01:30',code:'300750',name:'宁德时代',kind:'急跌',change_pct:-2,price:10,pct:-0.8,msg:'',sources:['自选']},{ts:'10:01:00',code:'000001',name:'平安银行',kind:'急拉',change_pct:2,price:12,pct:1.2,msg:'',sources:['持仓']}]};
const gate:any={read:{score:54.2,band:3,band_label:'中性',verdict:'ok',verdict_label:'可以开仓',items:[],rules:[],coverage:1,reason:null},
 breadth:{limit_up:61,limit_down:4},prev_limit_up:{date:'2026-10-09',count:50,priced:50,avg_pct:2.345,median_pct:1.9,down_share:0.3,pullback_pct:1}};
const cohort:any={expected:50,sample:48,coverage_rate:0.96,avg:1.5,median:1.23,up_count:30,down_count:18,up_rate:0.625,deep_loss_5:3,by_tier:{},top_board_level:9,top_boards:[{code:'600825',name:'新华传媒',pct:4.5}]};
const snap:any={slot:'10:00',live:{limit_up:55,limit_down:5,highest_board:9,broken_rate:0.25,promotion_1to2:0.4,broken:10,consec_count:12,seal_rate:0.75,promotion_all:0.3},cohort};
const R:any={date:'2026-10-12',today:true,trading_day:true,auction:{cohort},auction_reason:null,
 slots:[{slot:'10:00',state:'saved',snapshot:snap}],
 checks:{set_date:'2026-10-09',items:[{id:'a',metric:'limit_up',label:'涨停家数',unit:'家',direction:'up',direction_label:'变多',points:[{slot:'10:00',value:55,actual:'up',actual_label:'变多',verified:true}]},{id:'b',metric:'broken_rate',label:'炸板率',unit:'%',direction:'down',direction_label:'下降',points:[{slot:'10:00',value:25,actual:'up',actual_label:'上升',verified:false}]}]}};

test('一天分五段：盘前、集合竞价、盘中（含午休）、收盘后、休市',()=>{
 assert.equal(G.glanceStage(null),null);
 assert.equal(G.glanceStage({phase:'pre_open',trading_day:true} as any),'pre');
 assert.equal(G.glanceStage({phase:'auction',trading_day:true} as any),'auction');
 assert.equal(G.glanceStage({phase:'morning',trading_day:true} as any),'live');
 assert.equal(G.glanceStage({phase:'lunch',trading_day:true} as any),'live');
 assert.equal(G.glanceStage({phase:'closed',trading_day:true} as any),'closed');
 assert.equal(G.glanceStage({phase:'weekend',trading_day:false} as any),'rest');
 assert.equal(G.glanceStage({phase:'pre_open',trading_day:false} as any),'rest','节假日按休市');
});

test('首屏一句话：各段说该段最要紧的读数，全角标点，取不到写「—」不写 0',()=>{
 const live=G.glanceHero({stage:'live',v:V,r:R,gate,gateDay:'2026-10-12'});
 // 涨停、跌停、昨涨停中位和盯盘页最上面那一排同一个数（涨停池、逐只报价）；开仓读数按全市场报价数、含 ST（61 / 4），不拿来当家数
 assert.equal(live.sentence,'盘中 10:01 · 涨停 55，跌停 5，最高 9 板 · 情绪 54 中性，开仓判定「可以开仓」');
 assert.match(G.glanceHero({stage:'live',v:{...V,phase:'lunch',clock:'11:32:00'},r:R,gate,gateDay:'2026-10-12'}).sentence,/^上午收盘 · 涨停 55/,'午休不写「盘中」');
 // 涨停池几分钟没取到，手上是 14:20 的：写明是几点的，不当成此刻
 const stuck=G.glanceHero({stage:'live',v:{...V,phase:'afternoon',clock:'14:39:10',live_now:{counts:{limit_up:40,broken:9,limit_down:5,highest_board:4},at:'2026-10-12T06:20:00.000Z'}},r:null,gate,gateDay:'2026-10-12'});
 assert.match(stuck.sentence,/^盘中 14:39 · 涨停 40，跌停 5，最高 4 板（停在 14:20，没更新上） · /);
 assert.equal(live.dateNote,null);
 const blocked=(labels:string[])=>G.glanceHero({stage:'live',v:V,r:R,gateDay:'2026-10-12',gate:{...gate,read:{...gate.read,blocked:true,verdict_label:'绝对规则触发',rules:[
  ...labels.map((label,i)=>({id:`r${i}`,label,value:3,threshold:2,hit:true})),{id:'no',label:'没命中的',value:0,threshold:2,hit:false}]}} as any}).sentence;
 assert.match(blocked(['主线题材跌停家数 ≥ 2 家']),/开仓判定「绝对规则触发」（主线题材跌停家数 ≥ 2 家）$/,'写出命中的是哪一条');
 assert.match(blocked(['主线题材跌停家数 ≥ 2 家','跌停 ≥ 30 家']),/（主线题材跌停家数 ≥ 2 家 等 2 条）$/);
 assert.deepEqual(live.cells.map(c=>`${c.label}=${c.text}`),['涨停=55','跌停=5','炸板率=25%','1进2=40%','情绪指数=54 中性','昨涨停中位=+10.00%']);
 const noPool=G.glanceHero({stage:'live',v:{...V,ladder:null},r:null,gate,gateDay:'2026-10-12'});
 assert.match(noPool.sentence,/涨停 61，跌停 4 ·/,'涨停池还没取到：先用开仓读数垫着，不空着');
 assert.deepEqual(noPool.cells.map(c=>`${c.label}=${c.text}`),['涨停=61','跌停=4','炸板率=—','1进2=—','情绪指数=54 中性','昨涨停中位=+1.90%']);
 const auction=G.glanceHero({stage:'auction',v:V,r:R,gate:null,gateDay:null});
 assert.equal(auction.sentence,'竞价：昨日涨停股中位 +1.23%，高开 63%（取到 48/50 只）');
 assert.match(G.glanceHero({stage:'auction',v:V,r:{...R,auction:null},gate:null,gateDay:null}).sentence,/竞价读数还没存到/);
 const pre=G.glanceHero({stage:'pre',v:{...V,clock:'08:40:00'},r:R,gate,gateDay:'2026-10-09'});
 assert.equal(pre.sentence,'盘前 08:40 · 上个交易日 2026-10-09：涨停 61，情绪 54 中性 · 今天要验证 2 条');
 assert.equal(pre.dateNote,'2026-10-09');
 // 交易日 00:00–09:15 的实际情形：行情日已经是今天、开仓读数还没有。按日历上的上一个交易日对上定稿读数，不摆四个「—」
 const preReal=G.glanceHero({stage:'pre',v:{...V,clock:'08:40:00'},r:R,gate:null,gateDay:'2026-10-12',prevDay:'2026-10-09',settled:{date:'2026-10-09',limit_up:57,highest_board:9,broken_rate:0.2}});
 assert.equal(preReal.sentence,'盘前 08:40 · 上个交易日 2026-10-09：涨停 57，最高 9 板，炸板率 20% · 今天要验证 2 条');
 assert.equal(preReal.dateNote,'2026-10-09');
 assert.deepEqual(preReal.cells.map(c=>`${c.label}=${c.text}`),['涨停=57','最高板=9 板','炸板率=20%']);
 const preEmpty=G.glanceHero({stage:'pre',v:{...V,clock:'08:40:00'},r:R,gate:null,gateDay:'2026-10-12',prevDay:'2026-10-09',settled:{date:'2026-10-08',limit_up:40,highest_board:3,broken_rate:0.3}});
 assert.equal(preEmpty.sentence,'盘前 08:40 · 今天要验证 2 条','定稿读数不是上一个交易日的：不拿别的日子冒充');
 assert.equal(preEmpty.dateNote,null);
 const rest=G.glanceHero({stage:'rest',v:{...V,date:'2026-10-11'},r:null,gate:null,gateDay:'2026-10-09'});
 assert.equal(rest.sentence,'休市 · 上个交易日 2026-10-09：涨停 —，跌停 —，情绪 —');
 assert.ok(rest.cells.every(c=>c.text==='—'),'没取到的读数是「—」');
 const settled=G.glanceHero({stage:'rest',v:{...V,date:'2026-10-11'},r:null,gate,gateDay:'2026-10-09',settled:{date:'2026-10-09',limit_up:57,highest_board:9,broken_rate:0.2}});
 assert.equal(settled.sentence,'休市 · 上个交易日 2026-10-09：涨停 57，最高 9 板，情绪 54 中性','涨停家数用收盘定稿的涨停池，和「这一周」同一个数');
 assert.deepEqual(settled.cells.map(c=>`${c.label}=${c.text}`),['涨停=57','最高板=9 板','炸板率=20%','情绪指数=54 中性','昨涨停中位=+1.90%']);
 // 收盘后涨停池定稿了:用定稿的数(和复盘盘面一致),不写报价口径的跌停和实时池的 1进2;没定稿照旧
 const closedFixed=G.glanceHero({stage:'closed',v:V,r:R,gate,gateDay:'2026-10-12',settled:{date:'2026-10-12',limit_up:53,highest_board:5,broken_rate:0.284,settled:true}});
 assert.equal(closedFixed.sentence,'收盘 · 涨停 53，最高 5 板，炸板率 28% · 情绪 54 中性，开仓判定「可以开仓」');
 assert.deepEqual(closedFixed.cells.map(c=>`${c.label}=${c.text}`),['涨停=53','最高板=5 板','炸板率=28%','情绪指数=54 中性','昨涨停中位=+10.00%']);
 const closedOpen=G.glanceHero({stage:'closed',v:V,r:R,gate,gateDay:'2026-10-12',settled:{date:'2026-10-12',limit_up:53,highest_board:5,broken_rate:0.284,settled:false}});
 assert.match(closedOpen.sentence,/^收盘 · 涨停 55，跌停 5/,'涨停池还没定稿:照旧用盘中读数');
 for(const h of [live,auction,pre,rest,closedFixed])assert.doesNotMatch(h.sentence,/[,;]|:(?!\d)/,'句子里不出现半角标点');
});

test('和我的票有关：异动、点名我的票的快讯、公告合成一条流，新的在前；隐私模式下只在持仓里的不列',()=>{
 const news:any[]=[
  {time:'2026-10-12 09:58:00',title:'宁德时代签下大单',url:'https://x/1',stocks:[{code:'300750',name:'宁德时代'}]},
  {time:'2026-10-12 09:30:00',title:'平安银行公告回购',url:'',stocks:[{code:'000001',name:'平安银行'}]},
  {time:'2026-10-12 09:20:00',title:'和我无关',url:'',stocks:[{code:'600519',name:'贵州茅台'}]},
  {time:'2026-10-09 14:00:00',title:'宁德时代旧闻',url:'',stocks:[{code:'300750',name:'宁德时代'}]},
  {time:'2026-10-12 09:58:00',title:'宁德时代签下大单',url:'https://x/2',stocks:[{code:'300750',name:'宁德时代'}]},
 ];
 const filings=[{code:'300750',name:'宁德时代',date:'2026-10-12',title:'关于回购股份的公告',url:'https://f/1'},{code:'300750',name:'宁德时代',date:'2026-10-08',title:'旧公告',url:''}];
 const base={day:'2026-10-12',alerts:V.alerts,news,filings,watch:new Set(['300750','002594']),held:new Set(['000001']),since:'2026-10-09 15:00'};
 const open=G.mineStream({...base,hide:false});
 assert.deepEqual(open.map(r=>`${r.at} ${r.kind} ${r.name} ${r.text}${r.held?' 持仓':''}`),[
  '2026-10-12 10:01 异动 宁德时代 急跌 -0.80%',
  '2026-10-12 10:01 异动 平安银行 急拉 +1.20% 持仓',
  '2026-10-12 09:58 快讯 宁德时代 宁德时代签下大单',
  '2026-10-12 09:30 快讯 平安银行 平安银行公告回购 持仓',
  '2026-10-12 00:00 公告 宁德时代 关于回购股份的公告',
 ],'09:00 前的旧闻、10-08 的旧公告、无关的快讯和重复的那条都不列');
 // 同一只票一天二三十条异动：只占一行，写最近那条和一共几条
 const busy=G.mineStream({...base,news:[],filings:[],hide:false,alerts:[...V.alerts,
  {...V.alerts[0],ts:'10:20:00',code:'300750',name:'宁德时代',msg:'涨停打开（现价 9，今日 +9.0%）'},{...V.alerts[0],ts:'09:40:00',code:'300750',name:'宁德时代',msg:'触及涨停 10'}] as any});
 assert.deepEqual(busy.map(r=>`${r.at.slice(11)} ${r.name} ${r.text}`),['10:20 宁德时代 涨停打开（现价 9，今日 +9.0%） · 今天 3 条','10:01 平安银行 急拉 +1.20%']);
 // 重组复牌那天一次发十几份：一只票一天只占一行，写最要紧的那份，后面带份数；重复的不算两份
 const filing=(title:string,date='2026-10-12')=>({code:'300750',name:'宁德时代',date,title,url:`https://f/${title}`});
 const many=G.mineStream({...base,alerts:[],news:[],hide:false,filings:[filing('第三届董事会第二十次会议决议公告'),filing('关于筹划重组事项停牌前一个交易日前十大股东持股情况的公告'),
  filing('董事会关于本次交易符合重组管理办法第十一条规定的说明'),filing('发行股份购买资产预案（摘要）'),filing('关于披露预案的风险提示暨公司股票复牌的公告'),filing('发行股份购买资产预案（摘要）'),filing('关于回购股份的公告','2026-10-13')]});
 assert.deepEqual(many.map((r:any)=>`${r.at.slice(5,10)} ${r.text}`),['10-13 关于回购股份的公告','10-12 关于披露预案的风险提示暨公司股票复牌的公告 · 同日 5 份']);
 assert.equal(many[1].url,'https://f/关于披露预案的风险提示暨公司股票复牌的公告');
 const hidden=G.mineStream({...base,hide:true});
 assert.ok(hidden.every(r=>r.name!=='平安银行'),'隐私模式下只因持仓出现的不列');
 assert.equal(G.mineStream({...base,hide:false,limit:2}).length,2);
});

test('日历：某一天的公司事件和到期待办分开，逾期的并进待办；隐私模式下只在持仓里的公司不列',()=>{
 const ev=(date:string,kind:string,symbol:string|null,title:string)=>({date,kind,symbol,name:symbol?'某公司':null,title} as any);
 const events=[ev('2026-10-13','earnings','300750','三季报'),ev('2026-10-13','dividend','000001','分红登记'),ev('2026-10-13','criterion',null,'复核判据'),ev('2026-10-14','earnings','002594','三季报')];
 const overdue=[ev('2026-10-10','action',null,'补交易日志'),ev('2026-10-10','lockup','000001','解禁')];
 const a=G.dayAgenda(events,overdue,'2026-10-13',new Set(['000001']),false);
 assert.deepEqual(a.company.map(e=>e.title),['三季报','分红登记']);
 assert.deepEqual(a.tasks.map(e=>e.title),['补交易日志','复核判据']);
 const h=G.dayAgenda(events,overdue,'2026-10-13',new Set(['000001']),true);
 assert.deepEqual(h.company.map(e=>e.title),['三季报']);
});

test('下一个时点：收盘后、休市时给下一个交易日，节假日跳过；那一年的安排还没公布才写明是估的',()=>{
 const note=(stage:string,day:string)=>G.nextMoment(stage,day,'15:30:00').note;
 assert.equal(note('closed','2026-10-09'),'10月12日 周一 · 3 天后');
 assert.equal(note('closed','2026-12-29'),'12月30日 周三 · 明天');
 assert.equal(note('closed','2026-12-31'),'1月4日 周一 · 4 天后','元旦是周五，工作日也休市');
 assert.equal(note('rest','2027-01-01'),'1月4日 周一 · 3 天后');
 assert.equal(note('closed','2027-12-31'),'1月3日 周一 · 3 天后 · 按工作日估计');
 assert.deepEqual(G.nextMoment('pre','2026-12-31','08:30:00'),{at:'09:15',what:'开盘集合竞价',note:'今天 12-31'});
 assert.equal(G.nextMoment('live','2026-12-31','13:05:00').at,'15:00');
});

const props=(stage:string,extra:any={})=>({stage,v:V,r:R,hide:false,hero:G.glanceHero({stage:stage as any,v:V,r:R,gate,gateDay:'2026-10-09'}),
 reminders:[{id:'n1',at:'2026-10-12T00:50:00Z',job:'shortline_premarket',job_label:'盘前提醒',title:'盘前提醒',lines:['昨日涨停 61 家','最高 9 板'],read:false,link:null}],onRead:()=>{},
 mine:{rows:[],loading:false,sinceNote:'今天'},agenda:{title:'今天',day:'2026-10-12',company:[],tasks:[],loading:false},
 nextAgenda:{title:'下一个交易日',day:'2026-10-13',company:[],tasks:[],loading:false},verify:null,weekly:{days:[{date:'2026-10-09',limit_up:61,highest_board:9,broken_rate:0.2}]},
 newsReview:{themes:[{name:'出版',news:[{}]}],matched:1,notes:[]},...extra});

test('今日速览按时段排卡片：盘前先看提醒，竞价、盘中先看昨日涨停分板位反馈，收盘后看结果，休市看这一周',async()=>{
 await withRenderer(async r=>{
  const {GlanceView}=await r.load('/src/verticals/finance/pages/Companion.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const titles=(stage:string,extra?:any)=>{const html=r.html(()=>createElement(MemoryRouter,null,createElement(GlanceView,props(stage,extra))),{});return [...html.matchAll(/<section aria-label="([^"]+)"/g)].map(m=>m[1]);};
  assert.deepEqual(titles('pre'),['此刻','盘前提醒','今天要验证','今天','和我的票有关']);
  assert.deepEqual(titles('auction'),['此刻','昨日涨停 · 分板位反馈','自选竞价','今天要验证','和我的票有关']);
  assert.deepEqual(titles('live'),['此刻','昨日涨停 · 分板位反馈','和我的票有关','今天要验证','自选此刻','今天']);
  assert.deepEqual(titles('closed'),['此刻','盘前提醒','今天的条件','收盘消息复盘','和我的票有关','下一个交易日']);
  assert.deepEqual(titles('rest'),['此刻','近 5 个交易日','下一个交易日','盘前提醒','和我的票有关']);
  const {VerifyCard}=await r.load('/src/verticals/finance/pages/Companion.tsx');
  const written=(day:string)=>textOf(r.html(()=>createElement(MemoryRouter,null,createElement(VerifyCard,{day,verify:{check:null,plan:{date:day,items:[{}],locked:false}}})),{}));
  for(const [day,next] of [['2026-12-30','明天'],['2026-12-31','下周一']] as const){const t=written(day);assert.ok(t.includes(`写${next}的`)&&t.includes(`${next}的条件已写 1 条`),t);}
  const live=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(GlanceView,props('live'))),{}));
  assert.match(live,/盘中 北京时间 10:01:32 进盯盘/);
  // 刚启动、后台还在取第一份：昨日梯队画骨架，不说成没取到
  const noLadder=(more:any)=>textOf(r.html(()=>createElement(MemoryRouter,null,createElement(GlanceView,{...props('live'),v:{...V,ladder:null,...more}})),{}));
  assert.match(noLadder({}),/昨日梯队这次没取到/);
  assert.doesNotMatch(noLadder({preparing:true}),/没取到/);
  assert.match(textOf(r.html(()=>createElement(MemoryRouter,null,createElement(GlanceView,{...props('live'),v:{...V,phase:'lunch',clock:'11:32:00'}})),{})),/午间休市 北京时间 11:32:00 进盯盘/);
  assert.match(live,/2 条里此刻 1 条满足（暂，以收盘为准）/);
  assert.match(live,/自选此刻 自选 比亚迪 \+2\.10% 宁德时代 -0\.80%/,'自选按涨幅从高到低');
  const {MoversCard}=await r.load('/src/verticals/finance/pages/Companion.tsx');
  const movers=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(MoversCard,{title:'自选此刻',v:{...V,watchlist:[{...V.watchlist[0],name:'停牌的',pct:-0.5,today:false},{...V.watchlist[0],code:'002594',name:'还没取到',price:null,pct:null,today:false}]}})),{}));
  assert.match(movers,/停牌的 -0\.50% ?非今日 还没取到 — ?$/,'行情还没到的写「—」，不写成「非今日」');
  assert.doesNotMatch(live,/\+20\.00%|浮动盈亏|研究任务|刷新/,'没有持仓盈亏，也没有研究任务轮询');
  const pre=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(GlanceView,props('pre'))),{}));
  assert.match(pre,/盘前提醒 (10-12 )?08:50 生成 · 未读/,'提醒时间是北京时间');
  assert.match(pre,/标为已读/);
  const rest=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(GlanceView,props('rest'))),{}));
  assert.match(rest,/10-09 61 9 板 20%/);
 });
});

test('提醒：盘前、竞价摊开今天的盘前提醒，收盘后摊开今天的收盘摘要，休市摊开没读的',async()=>{
 await withRenderer(async r=>{
  const {pickReminders}=await r.load('/src/verticals/finance/pages/Companion.tsx');
  const it=(id:string,job:string,at:string,read=false)=>({id,job,at,read,job_label:'',title:'',lines:[],link:null});
  const items=[it('p1','shortline_premarket','2026-10-12T01:05:00Z'),it('c0','close_digest','2026-10-09T07:40:00Z',true),it('c1','close_digest','2026-10-12T07:40:00Z'),it('x','research_job','2026-10-12T02:00:00Z'),it('p0','shortline_premarket','2026-10-09T01:05:00Z')];
  assert.deepEqual(pickReminders(items,'pre','2026-10-12').map((x:any)=>x.id),['p1']);
  assert.deepEqual(pickReminders(items,'auction','2026-10-12').map((x:any)=>x.id),['p1']);
  assert.deepEqual(pickReminders(items,'closed','2026-10-12').map((x:any)=>x.id),['c1']);
  assert.deepEqual(pickReminders(items,'live','2026-10-12'),[]);
  assert.deepEqual(pickReminders(items,'rest','2026-10-13').map((x:any)=>x.id),['p1','c1']);
 });
});
