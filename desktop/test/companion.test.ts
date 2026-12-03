import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {withRenderer,textOf} from './helpers/render.ts';
test('companion restores a specific task and distinguishes input required from completion',async()=>{
 await withRenderer(async r=>{
  const {CompanionJobs}=await r.load('/src/verticals/finance/pages/Companion.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const html=r.html(()=>createElement(MemoryRouter,null,createElement(CompanionJobs,{jobs:[{id:'example',title:'公开样本',status:'completed',outcome:'needs_input'}]})),{});
  assert.match(textOf(html),/等待补充参数/);assert.doesNotMatch(textOf(html),/已完成/);assert.match(html,/tasks\?job=example/);
 });
});

const row=(code:string,name:string,pct:number|null,today=true)=>({code,name,price:pct===null?null:10,pct,amount_yuan:null,quote_time:'20261012100130',today});
const V:any={date:'2026-10-12',clock:'10:01:32',phase:'morning',phase_label:'上午连续竞价',trading_day:true,detecting:true,poll_ms:3000,quote_day:'2026-10-12',
 holdings:[{...row('000001','平安银行',1.2),pnl_pct:20}],watchlist:[row('300750','宁德时代',-0.8),row('002594','比亚迪',2.1)],
 ladder:{sample_date:'2026-10-09',quote_date:'2026-10-12',highest:9,rows:[{...row('600825','新华传媒',10),boards:9,label:'9板',sector:'出版',at_limit:true},{...row('002001','新和成',-3.5),boards:2,label:'2板',sector:'化工',at_limit:false}]},
 turnover:null,bigcap:null,notes:[],rules:{surge_pct:1.5,window_min:3,cooldown_min:5},source:'腾讯实时行情',
 alerts:[{ts:'10:01:30',code:'600825',name:'新华传媒',kind:'封板',change_pct:null,price:10,pct:10,msg:'',sources:['昨日9板']},{ts:'10:01:00',code:'000001',name:'平安银行',kind:'急拉',change_pct:2,price:12,pct:1.2,msg:'',sources:['持仓']}]};
test('随身看板的盘面一眼：阶段、昨涨停强弱、自选按涨幅排、最新异动；不列持仓，隐私模式下只因持仓才进的异动也不列',async()=>{
 await withRenderer(async r=>{
  const {CompanionMarketView}=await r.load('/src/verticals/finance/pages/CompanionMarket.tsx');
  const {MemoryRouter}=await r.load('react-router-dom');
  const t=(hide:boolean,v=V)=>textOf(r.html(()=>createElement(MemoryRouter,null,createElement(CompanionMarketView,{v,hide})),{}));
  const open=t(false);
  assert.match(open,/上午连续竞价 北京时间 10:01:32 进盯盘/);
  assert.match(open,/昨涨停 · 红 \/ 绿 1 \/ 1 昨涨停 · 封住 1 今天异动 2/);
  assert.match(open,/自选 比亚迪 \+2\.10% 宁德时代 -0\.80%/,'自选按今日涨幅从高到低');
  assert.match(open,/10:01 封板 新华传媒 10:01 急拉 平安银行/);
  assert.doesNotMatch(open,/\+20\.00%|浮动盈亏/,'持仓和浮动盈亏不在随身看板');
  const hidden=t(true);
  assert.doesNotMatch(hidden,/平安银行/);
  assert.match(t(false,{...V,watchlist:[],detecting:false,phase_label:'已收盘',alerts:[]}),/自选里还没有 A 股。 添加自选.*已收盘,不判断异动。/);
 });
});
