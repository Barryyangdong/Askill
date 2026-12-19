import test from "node:test";
import assert from "node:assert/strict";
import {textOf,withRenderer} from "./helpers/render.ts";

const folder="/src/verticals/finance/tactics/";
const report={curve:[{equity:110},{equity:104}],capital:{initial:100,total_return_pct:4,max_drawdown:{pct:5.45}},
  contrast:{axis:"sell_clock",changed:1,base_buys:2,buys:3,total:8,drawdown:2,through:"2026-03-05",path:[101,108]}};
test("同条件对照标出研究假设，展示两份账户曲线、回撤与收益差",async()=>{
  await withRenderer(async r=>{
    const {ContrastResult,ContrastPicker}=await r.load(folder+"ModeContrast.tsx");
    const html=r.html(ContrastResult,{report});
    assert.match(textOf(html),/相差 \+4.00 个百分点/);
    assert.match(textOf(html),/研究假设.*实际可能无法成交/);
    assert.match(textOf(html),/-5.45%.*-2.00%/);
    assert.equal((html.match(/<polyline/g)??[]).length,2);
    assert.match(textOf(r.html(ContrastPicker,{value:"buy_clock",change:()=>{}})),/开盘与收盘互换/);
    assert.equal(r.html(ContrastResult,{report:{}}),"");
    const {parseModeSettings}=await r.load(folder+"ModesTab.tsx");
    assert.equal(parseModeSettings('{"contrast":"sell_clock"}').contrast,"sell_clock");
    assert.equal(parseModeSettings('{"contrast":"bad"}').contrast,undefined);
  });
});

test("落选不产生虚构盈亏，选股日成交额单位为亿元，历史龙一有当时的成分快照",async()=>{
  await withRenderer(async r=>{
    const {DecisionRow}=await r.load(folder+"ModeTrace.tsx");
    const row={event_date:"2026-04-13",name:"样本",code:"600001",strategy_name:"甲（v1）",strategy_version:1,
      rank_tier:"20%涨停",rank_value:3.51,rank_by:"amount",rank_in_strategy:4,status:"rank_cut",status_label:"排名未入围",rank_top:3,
      leader_history:{theme:"题材甲",date:"2026-04-10",days_ago:1,snapshot:"2026-04-09"}};
    const text=textOf(r.html(DecisionRow,{r:row,report}));
    assert.match(text,/20%涨停 · 3.51 亿元/);
    assert.match(text,/2026-04-10 龙一.*成分快照 2026-04-09/);
    assert.match(text,/排名未入围.*每天只取前 3 名/);
    assert.doesNotMatch(text,/盈亏|对照|v1） v1/);
    const detail=textOf(r.html(DecisionRow,{r:{...row,status:"crowded",status_label:"同轮被挤出",rank_top:undefined,
      occupied:[{strategy:0,name:"前一只",code:"600002",buy_date:"2026-04-14"}]},report:{strategies:[{index:0,name:"乙战法"}]}}));
    assert.match(detail,/前一只 · 乙战法.*2026-04-14 买入/);
  });
});
