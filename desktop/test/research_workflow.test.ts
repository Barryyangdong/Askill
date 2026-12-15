import test from "node:test";
import assert from "node:assert/strict";
import {createElement} from "react";
import {textOf,withRenderer} from "./helpers/render.ts";
import {debateRule} from "../src/verticals/finance/lib/observationForm.ts";
import {parseEvents} from "../src/verticals/finance/lib/eventStudyView.ts";

test("回看日之前不会借用当前财报缓存和未来事件",async()=>{
  await withRenderer(async r=>{
    const {EarningsBriefCard}=await r.load("/src/verticals/finance/components/EarningsBriefCard.tsx");
    const {earningsQuery}=await r.load("/src/verticals/finance/lib/stockQueries.ts");
    const client=r.queryClient(), symbol="600519", asOf="2026-04-01";
    client.setQueryData(earningsQuery.key(symbol),{symbol,upcoming:{label:"新披露财报"},history:[],sources:[],gaps:[]});
    const old=textOf(r.html(EarningsBriefCard,{symbol,asOf,onData(){}},{client}));
    assert.match(old,/截至 2026-04-01/);
    assert.doesNotMatch(old,/新披露财报/);
    client.clear();
    assert.equal(parseEvents({ok:true,result:{events:[]}},asOf).ok,false);
    assert.equal(parseEvents({ok:true,result:{as_of:asOf,events:[{date:"2026-04-02"}]}},asOf).ok,false);
  });
});

test("分歧按股票、场次、观察点对应，严格不等式、缺单位和不明指标留给人工",async()=>{
  assert.deepEqual(debateRule("成交额","不低于 1.5 亿元"),{metric:"amount_yuan",operator:"gte",value:150000000});
  assert.deepEqual(debateRule("涨跌幅","≤ -2.5%"),{metric:"pct",operator:"lte",value:-2.5});
  assert.equal(debateRule("涨跌幅","高于 2.5%"),null);
  assert.equal(debateRule("涨跌幅","≥2.5"),null);
  assert.equal(debateRule("换手率","≤3%"),null);
  await withRenderer(async r=>{
    const {linkedConditions,DebateObservation}=await r.load("/src/verticals/finance/components/debate/DebateObservation.tsx");
    const r1={symbol:"000001",debate_source:{session:"d1",point:0}};
    assert.deepEqual(linkedConditions([r1,{...r1,symbol:"600519"},{...r1,debate_source:{session:"d2",point:0}},{...r1,debate_source:{session:"d1",point:1}}],"000001","d1",0),[r1]);
    const html=r.html(DebateObservation,{symbol:"000001",session:"d1",point:0,open:true,initial:"公告是否明确",watch:{metric:"资料",threshold:"新增公告",what:"公告是否明确",favors:"neutral",ev:["ev-x"]}});
    assert.match(textOf(html),/方向待确认/);
    assert.match(textOf(html),/人工复核/);
    assert.match(html,/新增公告/);
  });
});

test("个股关注理由与收盘依据能直接定位，隐私模式隐藏理由和首次读数",async()=>{
  await withRenderer(async r=>{
    const {MemoryRouter}=await r.load("react-router-dom");
    const {StockFocus}=await r.load("/src/verticals/finance/components/StockPage.tsx");
    const {ObservationTrail}=await r.load("/src/verticals/finance/pages/ObservationTrail.tsx");
    const record={id:"a",symbol:"000001",statement:"关注理由原文",status:"pending",first_hit:{quote_time:"20261211094400",value:66.66},rule:{metric:"price",operator:"gte",value:55,mode:"close"}};
    const render=(hide:boolean)=>textOf(r.html(()=>createElement(MemoryRouter,null,createElement(StockFocus,{records:{criterion:[record]},symbol:record.symbol,hide})),{}));
    assert.match(render(false),/关注理由原文/);
    assert.doesNotMatch(render(true),/关注理由原文/);
    const trail=(hide:boolean)=>textOf(r.html(ObservationTrail,{record,today:"2026-12-11",hide}));
    assert.match(trail(false),/首次触达.*66.66.*(待收盘核验|缺收盘读数)/);
    assert.doesNotMatch(trail(true),/66.66|55 元/);
    // 同一只有几条记录、其中有的没有更新时间（旧版导入、手工改过）：照常显示，不让整页报错
    const older={...record,id:"b",statement:"没有更新时间的那条",due:"2026-12-20"};
    const newer={...record,id:"c",statement:"有更新时间的那条",due:"2026-12-18",updated_at:"2026-12-11T10:00:00Z"};
    const many=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(StockFocus,{records:{criterion:[older,newer]},symbol:record.symbol,hide:false})),{}));
    assert.match(many,/待核 2/);
    assert.match(many,/2026-12-18 · 有更新时间的那条/);
  });
});

test("两次报告同名章节的证据编号独立，显示各自原文和出处",async()=>{
  await withRenderer(async r=>{
    const {DataRow,reportCitations}=await r.load("/src/verticals/finance/components/ReportCompare.tsx");
    const base=reportCitations("## 依据\n旧论述 [ev-a1]\n另一条 [ev-a12]");
    const next=reportCitations("## 依据\n新论述 [ev-b1]");
    const row={id:"ev-a1",source:"原始公告",as_of:"2026-03-01",value:1};
    const text=textOf(r.html(DataRow,{d:{field:"x",kind:"changed",base:row,next:{...row,id:"ev-b1",source:"修订公告",value:2}},citations:{base,next}}));
    assert.match(text,/原始公告.*旧论述.*修订公告.*新论述/);
    assert.doesNotMatch(text,/另一条/);
  });
});


test("复辩读取上一场本股原文与核验，报价跨日可对照，多条新闻不强行配对",async()=>{
  await withRenderer(async r=>{
    const {MemoryRouter}=await r.load("react-router-dom");
    const {DebateReview,matchingEvidence}=await r.load("/src/verticals/finance/components/debate/DebateReview.tsx");
    const {ledgerQuery}=await r.load("/src/verticals/finance/lib/query/personal.ts");
    const client=r.queryClient(),symbol="000001";
    const old={script:"tx_quote",period:"2026-12-10",field:"price",value:"11元"};
    const current={session:"d2",evidence:{b:{...old,period:"2026-12-11",value:"9元"}}};
    const meta={verdict:{watch:[{what:"前一场观察",metric:"现价",threshold:"≥ 10 元",favors:"con",ev:["a"]}]},evidence:{a:old}};
    const note={id:"n1",kind:"多空辩论",title:`多空辩论 · ${symbol}`,ts:1000,content:`## 综合判断\n上次\n<!-- debate-data:${JSON.stringify(meta)} -->\n<!-- run:d1 -->`};
    const notes=[note,{...note,id:"n2",ts:2000,content:"本场 <!-- run:d2 -->"}];
    client.setQueryData(ledgerQuery.queryKey,{records:{criterion:[{id:"guard",status:"broken",symbol,debate_source:{session:"d1",point:0}}]}});
    const body=textOf(r.html(()=>createElement(MemoryRouter,null,createElement(DebateReview,{symbol,current,notes})),{},{client}));
    assert.match(body,/完成核验 1\/1.*前一场观察.*没兑现.*11元.*9元/);
    assert.equal(matchingEvidence(old,{a:old,b:old}),undefined);
    client.clear();
  });
});
