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
    const {tacticsViewQuery}=await r.load("/src/verticals/finance/lib/query/shared.ts");
    const {ModeReturn}=await r.load("/src/verticals/finance/tactics/ModeReturn.tsx");
    const draw=(source:object,target:object)=>{
      const client=r.queryClient();
      client.setQueryData(tacticsViewQuery().queryKey,{presets:[],tactics:[],running:[],errors:[],modes:[source]});
      return r.html(()=>createElement(MemoryRouter,{initialEntries:["/modes/report/x?m=personal-1"]},
        createElement(ModeReturn,{target,settings})),{},{client});
    };
    const incoming={tactic_id:"rule",version:3};
    const html=draw(mode,incoming);
    assert.match(textOf(html),/加入「练习账户」.*另建模式/);
    assert.match(html,/simulate=rule.*version=3.*addTo=personal-1/);
    const included=draw(mode,{preset:"ice_turnover_first"});
    assert.match(textOf(included),/查看「练习账户」/);
    assert.doesNotMatch(included,/addTo/);
    assert.doesNotMatch(draw({...mode,example:{}},incoming),/addTo/);
  });
});
