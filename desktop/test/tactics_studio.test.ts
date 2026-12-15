import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { difference, outlineConditions, simulationHref, withoutCondition } from "../src/verticals/finance/tactics/studio.ts";
import type { TacticAst, TodayResult } from "../src/verticals/finance/lib/tactics.ts";

const path = "/src/verticals/finance/tactics/";
const ast = {
  name:"样例",scope:"theme",theme:{mode:"all",items:[{ind:"theme_score"}]},pool_exclude:[],
  timing:{mode:"all",items:[]},stock:{mode:"all",items:[{ind:"zt"}]},exits:[{type:"limit_broken"}]
} as unknown as TacticAst;
const settings = {range:{months:3 as const},slippage_pct:.1,commission_bps:2.5,oos_ratio:.3};
const picks = (codes:string[])=>({date:"2026-12-03",picks:codes.map((code,i)=>({code,name:"样例"+code,order:i+1})),
  counts:{picked:codes.length,passed:codes.length+1,missing:1}} as unknown as TodayResult);

test("单条件变体不改原始规则，删去最后一个题材条件后切回个股",()=>{
  assert.deepEqual(outlineConditions(ast).map(c=>c.path),["theme.0","stock.0"]);
  const alt = withoutCondition(ast,"theme.0");
  assert.equal(alt.scope,"stock");
  assert.equal(alt.stock.items.length,1);
  assert.equal(ast.theme.items.length,1);
  assert.equal(ast.scope,"theme");
  assert.equal(alt.theme.items.length,0);
});

test("对照计算新增、移出、共有和换位，以证券代码匹配",()=>{
  const d = difference(picks(["1","2","3"]),picks(["2","1","4"]));
  assert.deepEqual(d.added.map(p=>p.code),["4"]);
  assert.deepEqual(d.removed.map(p=>p.code),["3"]);
  assert.equal(d.shared.length,2);
  assert.equal(d.reordered.length,2);
});

test("虚拟模式链接锁版本并带入区间、成本与样本外比例",()=>{
  const query = new URL(simulationHref({tactic_id:"t1",version:3},settings),"http://localhost").searchParams;
  assert.deepEqual(Object.fromEntries(query),{simulate:"t1",version:"3",months:"3",commission_bps:"2.5",slippage_pct:"0.1",oos_ratio:"0.3"});
  assert.match(simulationHref({preset:"p"},{...settings,range:{start:"2026-04-01",end:"2026-05-01"}}),/simulate=preset%3Ap&start=2026-04-01&end=2026-05-01/);
});

test("预检完整呈现缺口、阻断原因及口径，禁用的指标不标可用",async()=>{
  await withRenderer(async r=>{
    const { Preflight }=await r.load(path+"Preflight.tsx");
    const { MemoryRouter }=await r.load("react-router-dom");
    const data={ready:false,days:2,warmup:1,first:"2026-12-02",last:"2026-12-03",
      blockers:["分钟线无覆盖"],warnings:["预热较短"],needs:[{key:"minute",label:"分钟线",ok:false,first:null,days:0}]};
    const html = r.html(()=>createElement(MemoryRouter,{},createElement(Preflight,{state:{data},ast,settings,target:{preset:"p"}})),{});
    assert.match(textOf(html),/严格执行 历史探索 收盘确认.*暂不可运行.*2 个交易日.*预热 1 日.*分钟线 当前不可用 0 \/ 2 日.*分钟线无覆盖/);
    assert.match(html,/aria-pressed="true"/);
  });
});

test("回放读取光标之前的行情，未来高点不会影响纵轴、图元和文字",async()=>{
  await withRenderer(async r=>{
    const { ReplayChart }=await r.load(path+"Replay.tsx");
    const first = {time:"09:31",open:12,close:12.2,low:11,high:12.4,volume:6000};
    const before = r.html(ReplayChart,{tape:{bars:[first]},cursor:0});
    const tape = {bars:[first,{...first,time:"14:59",high:99.99,volume:999999}]};
    assert.equal(r.html(ReplayChart,{tape,cursor:0}),before);
    assert.match(textOf(before),/09:31.*开 12\.00.*收 12\.20/);
    assert.match(textOf(r.html(ReplayChart,{tape,cursor:1})),/14:59.*99\.99/);
    assert.match(textOf(r.html(ReplayChart,{tape:{bars:[]},cursor:0})),/没有可回放行情/);
  });
});

test("样本对比拒绝跨口径数字，缺失收益显示破折号",async()=>{
  await withRenderer(async r=>{
    const { SampleCompare, StudyReport }=await r.load(path+"StudyReport.tsx");
    const state={data:{comparable:false,reasons:["数据快照变化"],shared:113,changed:8,only_before:9,only_after:10}};
    const rejected=textOf(r.html(SampleCompare,{state}));
    assert.match(rejected,/暂停数值对比 数据快照变化/);
    assert.doesNotMatch(rejected,/113/);
    state.data.comparable=true;
    assert.match(textOf(r.html(SampleCompare,{state})),/共有 113 笔 新增 10 移出 9 共有中变化 8/);
    const {MemoryRouter}=await r.load("react-router-dom");
    const report={header:{},audit:{execution:"strict",stock_count:4,fill_pct:null,rank_missing:0,ambiguous:1,cross_boundary:2,
      day_equal_pct:null,without_best_day_pct:null,without_best_stock_pct:null,tail5_pct:null},stats:{avg_return:null,n:7,covered_days:2}};
    const record={owner:{kind:"preset",id:"p"},settings,forward:"f"};
    const content=textOf(r.html(()=>createElement(MemoryRouter,{},createElement(StudyReport,{record,report})),{}));
    assert.match(content,/前向验证 · 严格执行.*独立股票 4 模拟成交率 — 排序缺数 0 先后不明 1 跨界剔除 2/);
    assert.match(content,/信号日等权 2 日 —/);
    assert.doesNotMatch(content,/0\.00%/);
  });
});

test("样本路径区分信号、成交、退出和无法断定的先后",async()=>{
  await withRenderer(async r=>{
    const { SampleStory }=await r.load(path+"SampleStory.tsx");
    const sample={event_date:"2026-12-01",rank:2,signal_time:931,buy_date:"2026-12-02",buy_time:932,buy_price:10,
      sell_date:"2026-12-03",sell_time:1001,sell_price:11,ambiguous:true};
    const text=textOf(r.html(SampleStory,{target:{preset:"p"},sample,execution:"strict"}));
    assert.match(text,/入选 2026-12-01.*第 2 名.*信号 09:31.*09:32.*10:01.*先后无法确认/);
    assert.match(text,/复算入选依据.*载入行情/);
  });
});


test("用上海自然日算历史数据落后几天，五天内不误报；缺数不显示今日筛选",async()=>{
  await withRenderer(async r=>{
    const { historyLag }=await r.load(path+"studio.ts");
    const fresh=Date.parse("2026-08-05T15:59:59Z"), stale=Date.parse("2026-08-05T16:00:00Z");
    assert.equal(historyLag("2026-07-31",fresh),5);
    assert.equal(historyLag("2026-07-31",stale),6);
    assert.equal(historyLag(null,stale),0);
    const { TodayPicks }=await r.load(path+"TodayPicks.tsx");
    const text = textOf(r.html(TodayPicks,{panel:{empty:true,first:null,last:null},target:{preset:"p"}}));
    assert.match(text,/历史筛选 暂无可用交易日.*历史数据未就绪/);
  });
});
