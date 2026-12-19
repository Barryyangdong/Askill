import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import templates from "../../backtest/tactics/presets.json" with {type:"json"};
import examples from "../../backtest/tactics/mode_presets.json" with {type:"json"};

const root="/src/verticals/finance/tactics/";
const presets=templates.presets.map(p=>({...p,valid:true,rules_text:[],last_run:null,run_count:0}));
const view={presets,tactics:[],running:[]};
const ref={kind:"preset",id:"ice_turnover_first"};
const other={kind:"preset",id:"breadth_decline_narrow"};

test("战法卡片区显示真实曲线，跟随模式选择，隐私时隐藏曲线",async()=>{
  await withRenderer(async r=>{
    const {TacticDeck}=await r.load(root+"TacticDeck.tsx");
    const props={view,refs:[ref],search:{filter:"selected",text:""},hide:false};
    const html=r.html(TacticDeck,props);
    assert.match(textOf(html),/新建战法.*已选 1.*冰点换手首板.*胜率.*回撤.*详情.*回测/);
    assert.match(html,/aria-checked="true"/);
    assert.match(html,/tch-spark/);
    assert.doesNotMatch(r.html(TacticDeck,{...props,hide:true}),/tch-spark/);
    assert.doesNotMatch(textOf(html),/普跌日小振幅/);
    assert.match(textOf(r.html(TacticDeck,{...props,search:{filter:"all",text:"不存在的规则"}})),/没有匹配的战法/);
  });
});

test("空组合没有隐式持仓，加入再移除只改目标项，仓位和门槛随引用保存",async()=>{
  await withRenderer(async r=>{
    const {ModeComposer,toggleCard}=await r.load(root+"ModeComposer.tsx");
    const {specToForm,emptyMode,formToSpec}=await r.load(root+"modeModel.ts");
    const {catalogOf}=await r.load(root+"editorModel.ts");
    const empty=specToForm(emptyMode());
    assert.match(textOf(r.html(ModeComposer,{view,form:empty,capital:"200000"})),/勾选战法卡片/);
    const original=structuredClone(examples.presets[0]!.spec);
    const form=specToForm(original);
    const both=toggleCard(form,other);
    assert.equal(both.strategies.length,2);
    assert.equal(form.strategies.length,1);
    assert.deepEqual(formToSpec(toggleCard(both,other),catalogOf([])),formToSpec(form,catalogOf([])));
    assert.equal(toggleCard(form,ref).strategies.length,0);
    const item=both.strategies[1];
    item.lotEqual=false; item.lot="1.7";item.reserve="2";
    const result=formToSpec(both,catalogOf([]));
    assert.equal(result.strategies[1].lot,1.7);
    assert.equal(result.strategies[1].reserve,2);
    const html=r.html(ModeComposer,{form:both,view,capital:"200000",hide:false});
    assert.match(textOf(html),/冰点换手首板.*30%.*60,000.*普跌日小振幅.*17%.*34,000.*预留 20%/);
    const hidden=textOf(r.html(ModeComposer,{form:both,view,capital:"200000",hide:true}));
    assert.doesNotMatch(hidden,/60,000|34,000|200,000/);
  });
});

test("保存新版本后旧模式仍选中历史版本，卡片不使用新版的回测",async()=>{
  await withRenderer(async r=>{
    const {TacticDeck}=await r.load(root+"TacticDeck.tsx");
    const ast=presets[0]!.tactic;
    const mine={id:"a",enabled:true,version:2,versions:[1,2].map(version=>({version,tactic:{...ast,name:"方案"+version},rules_text:[]})),
      last_run:{status:"done",owner:{kind:"tactic",id:"a",version:2},stats:{nav_return_pct:21.48,n:33}}};
    const text=textOf(r.html(TacticDeck,{view:{...view,tactics:[mine]},refs:[{kind:"tactic",id:"a",version:1}],search:{filter:"selected",text:""}}));
    assert.match(text,/方案1.*旧版 v1.*尚未回测/);
    assert.doesNotMatch(text,/方案2|21.48/);
  });
});

test("战法收益和本版本组合贡献分开展示，隐私模式和其他版本均不暴露盈亏",async()=>{
  await withRenderer(async r=>{
    const {TacticDeck}=await r.load(root+"TacticDeck.tsx");
    const row={index:0,id:"preset:"+ref.id,version:null,bought:22,pnl:8123};
    const props={view,refs:[ref],search:{filter:"selected",text:""},contributions:[row]};
    assert.match(textOf(r.html(TacticDeck,props)),/组合内.*买入 22 笔.*8,123/);
    assert.doesNotMatch(textOf(r.html(TacticDeck,{...props,hide:true})),/8,123/);
    assert.doesNotMatch(textOf(r.html(TacticDeck,{...props,contributions:[{...row,version:3}]})),/组合内/);
  });
});
