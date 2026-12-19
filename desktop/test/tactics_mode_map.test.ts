import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

const mode = {
  id:"personal-1", name:"练习账户", version:1,
  refs:[{kind:"preset",id:"ice_turnover_first",name:"冰点换手首板",index:0,enabled:true}],
  versions:[{spec:{default_tier:10,max_per_stock:3,max_holdings:3,tiers:[],
    strategies:[{ref:{kind:"preset",id:"ice_turnover_first"},enabled:true,lot:3}]}}],
  book:{enabled:true,as_of:"2026-12-18",mode_version:1,holdings:2},
};
const settings={capital:200000,range:{months:12},commission_bps:1,slippage_pct:0.1,oos_ratio:0.3};

test("关系图用实参展示战法、可用名额和名义预算，隐私模式不含金额",async()=>{
  await withRenderer(async r=>{
    const {MemoryRouter} = await r.load("react-router-dom");
    const {ModeMap} = await r.load("/src/verticals/finance/tactics/ModeMap.tsx");
    const draw=(hide:boolean)=>r.html(()=>createElement(MemoryRouter,{},createElement(ModeMap,{
      settings,mode,view:{presets:[],tactics:[]},page:"history",hide,
    })),{});
    const shown=textOf(draw(false));
    assert.match(shown,/战法.*选股与买卖.*冰点换手首板.*资金分配.*200,000.*最多 3 只.*30%.*60,000.*模拟账户.*余 1 个名额/);
    assert.match(shown,/历史回测.*每日模拟.*交易规则/);
    assert.doesNotMatch(draw(true),/200,000|60,000|200000|60000/);
  });
});

test("从规则回到原模式只添加一个版本，拒绝误写到示例、已满或已删除的账户", async()=>{
  await withRenderer(async r=>{
    const { appendStrategy }=await r.load("/src/verticals/finance/tactics/modeModel.ts");
    const old=mode.versions[0]!.spec;
    const item={ref:{kind:"tactic",id:"rule",version:3},lot:"equal",enabled:true};
    const current=appendStrategy(mode,item).initial;
    assert.deepEqual(current,{...old,strategies:[...old.strategies,item]});
    assert.equal(old.strategies.length,1);
    assert.match(appendStrategy(mode,old.strategies[0]).error,/已在模式中/);
    assert.match(appendStrategy({...mode,example:{}},item).error,/来源模式/);
    assert.match(appendStrategy(undefined,item).error,/来源模式/);
    assert.match(appendStrategy({...mode,versions:[{spec:{strategies:Array(10).fill(old.strategies[0])}}]},item).error,/已满/);
  });
});

test("回测结果可以加回来源模式，已引用的版本直接返回，示例只允许新建",async()=>{
  await withRenderer(async r=>{
    const {MemoryRouter}=await r.load("react-router-dom");
    const {SourceMode,ModeReturn}=await r.load("/src/verticals/finance/tactics/ModeReturn.tsx");
    const draw=(source:object,target:object)=>r.html(()=>createElement(MemoryRouter,{},createElement(SourceMode.Provider,{value:source},
      createElement(ModeReturn,{target,settings}))),{});
    const incoming={tactic_id:"rule",version:3};
    const html=draw(mode,incoming);
    assert.match(textOf(html),/加入「练习账户」.*另建模式/);
    assert.match(html,/simulate=rule.*version=3.*addTo=personal-1/);
    assert.doesNotMatch(draw(mode,{preset:"ice_turnover_first"}),/addTo/);
    assert.doesNotMatch(draw({...mode,example:{}},incoming),/addTo/);
  });
});
