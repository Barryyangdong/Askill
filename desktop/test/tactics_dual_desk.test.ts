import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import examples from "../../backtest/tactics/mode_presets.json" with {type:"json"};
import templates from "../../backtest/tactics/presets.json" with {type:"json"};

const root="/src/verticals/finance/tactics/";
const presets=templates.presets.map(p=>({...p,valid:true,rules_text:[],last_run:null,run_count:0}));
const view={presets,tactics:[],running:[]};
const ref={kind:"preset",id:"ice_turnover_first"};
// 单条战法的模式（每只 3 成、最多 3 只）：测试自带，不依赖内置模式阵容
const single={name:"单条战法",strategies:[{ref,enabled:true,pick_cap:"auto",lot:3,gate:{mode:"always",items:[]},reserve:0}],
  tiers:[],default_tier:10,max_holdings:3,max_per_stock:3,max_per_theme:null,max_turnover_pct:2,pick_cap:3,take_order:"by_order",risk:[],open_gate:null};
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
    const original=structuredClone(single);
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

test("预设卡片统一展示，旧模式仍可查看和移除已归档的战法",async()=>{
  await withRenderer(async r=>{
    const {TacticDeck}=await r.load(root+"TacticDeck.tsx");
    const old={kind:"preset",id:"space_leader"};
    const show=(filter:string,refs=[ref])=>r.html(TacticDeck,{view,refs,search:{filter,text:""},hide:false});
    const library=show("preset");
    const visible = presets.filter(p => !p.archived).length;
    assert.equal(library.match(/role="checkbox"/g)?.length,visible);
    assert.match(textOf(library),/普涨换手二板.*二板确认/);
    assert.doesNotMatch(textOf(library),/实验|示例|空间龙头/);
    assert.doesNotMatch(textOf(show("all")),/空间龙头/);
    const selected=show("selected",[ref,old]);
    assert.match(textOf(selected),/冰点换手首板.*空间龙头 旧版预设/);
    assert.match(selected,/移出模式 · 空间龙头/);
    const {refChoices, firstModeRef, modeSource}=await r.load(root+"modeModel.ts");
    assert.equal(firstModeRef([],presets.filter(p=>p.archived)),null);
    assert.equal(refChoices([],presets,null).presets.length,visible);
    assert.equal(refChoices([],presets,old).presets.length,visible+1);
    assert.equal(modeSource(old,[],presets).tactic.name,"空间龙头");
  });
});


test("组合框显示当前模式与每只仓位，草稿按实际顺序显示停用状态和新上限",async()=>{
  await withRenderer(async r=>{
    const {Composition,toggleCard}=await r.load(root+"ModeComposer.tsx");
    const {specToForm,emptyMode}=await r.load(root+"modeModel.ts");
    const spec=single;
    const mode={name:"首板模拟",versions:[{spec}],refs:[{index:0,state:"ok",name:"冰点换手首板"}]};
    assert.match(textOf(r.html(Composition,{mode})),/首板模拟.*1 条战法.*总仓位 100%.*1.*冰点换手首板.*每只 30%/);
    const form=toggleCard(specToForm(spec),other);
    form.name="我的二号组合";
    form.max_per_stock="1.3";
    form.strategies.reverse();
    form.strategies[0].enabled=false;
    const draft=textOf(r.html(Composition,{form,view}));
    assert.match(draft,/我的二号组合.*草稿.*2 条战法.*1.*普跌日小振幅.*已停用.*2.*冰点换手首板.*每只 13%/);
    assert.doesNotMatch(draft,/首板模拟|30%/);
    assert.match(textOf(r.html(Composition,{form:specToForm(emptyMode()),view})),/新建模式.*0 条战法.*勾选下方卡片/);
  });
});

test("三档只预览可参与战法，按实际门槛切换，门槛和仓位复制后不变", async () => {
  await withRenderer(async r => {
    const { Composition } = await r.load(root+"ModeComposer.tsx");
    const { breadthBands, specToForm, formToSpec } = await r.load(root+"modeModel.ts");
    const { catalogOf } = await r.load(root+"editorModel.ts");
    const spec = examples.presets.find(p => p.id === "wujiang_halfway")!.spec;
    const refs = spec.strategies.map((s,index) => ({
      ...s.ref, index, enabled: true, state: "ok", name: presets.find(p => p.id === s.ref.id)!.tactic.name,
    }));
    const mode = { name: spec.name, versions: [{ spec }], refs };
    const text = textOf(r.html(Composition, {mode}));
    assert.ok(text.includes("单只上限 " + spec.max_per_stock * 10 + "%"));
    assert.match(text, /6 条战法.*收盘上涨占比.*次日总仓上限.*普跌 45%.*分化 70%.*普涨 90%.*允许 .*条参与/);
    for (const row of refs) assert.ok(text.includes(row.name));
    const bands = breadthBands(spec);
    assert.deepEqual(bands.map((b: {from:number}) => b.from), [0, 35, 60]);
    assert.deepEqual(bands.map((b: {cap:number}) => b.cap), [spec.default_tier, spec.tiers[1]!.weight, spec.tiers[0]!.weight]);
    for (const [i,ratio] of [12, 35, 60].entries()) {
      assert.deepEqual(bands[i].active, spec.strategies.map(({gate}) => gate.mode === "always" ||
        gate.items.every(c => c.op === "<" ? ratio < Number(c.value) : ratio >= Number(c.value))));
    }
    assert.equal(text.match(/本档暂停/g)?.length ?? 0, bands[1].active.filter((x:boolean) => !x).length);
    const edited = structuredClone(spec);
    edited.tiers[0]!.conditions[0]!.ind = "zt_count";
    assert.equal(breadthBands(edited), null, "组合混合其他指标后不再套用三档图");
    const catalog = catalogOf([{id:"up_ratio", type:"number", layer:"market", ops:[">=", "<"], offsets:true}]);
    const copy = formToSpec(specToForm(spec),catalog);
    assert.deepEqual(breadthBands(copy), bands);
    assert.deepEqual(copy.strategies.map((s:{lot:number}) => s.lot), spec.strategies.map(s=>s.lot));
  });
});
