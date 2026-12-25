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

test("空组合没有隐式持仓，加入再移除只改目标项，仓位和门槛随引用保存",async()=>{
  await withRenderer(async r=>{
    const {ModeComposer,toggleCard}=await r.load(root+"ModeComposer.tsx");
    const {specToForm,emptyMode,formToSpec}=await r.load(root+"modeModel.ts");
    const {catalogOf}=await r.load(root+"editorModel.ts");
    const empty=specToForm(emptyMode());
    assert.match(textOf(r.html(ModeComposer,{view,form:empty,capital:"200000"})),/已选战法 0 \/ 10/);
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

test("预设统一展示，旧模式仍可查看和移除已归档的战法",async()=>{
  await withRenderer(async r=>{
    const {StrategyPicker}=await r.load(root+"ModeCombination.tsx");
    const old={kind:"preset",id:"space_leader"};
    const show=(refs:object[])=>r.html(StrategyPicker,{view,refs,expanded:true,busy:false,hide:false});
    const library=show([ref]);
    const visible = presets.filter(p => !p.archived).length;
    assert.equal(library.match(/class="mc-mark"/g)?.length,visible);
    assert.match(textOf(library),/普涨换手二板.*二板确认/);
    assert.doesNotMatch(textOf(library),/实验|示例|空间龙头/);
    const selected=show([ref,old]);
    assert.match(textOf(selected),/空间龙头 旧版预设/);
    assert.match(selected,/<button type="button" aria-pressed="true"><span class="mc-mark"(?:(?!<\/button>).)*空间龙头/,"已归档的仍可取消勾选");
    const {refChoices, firstModeRef, modeSource}=await r.load(root+"modeModel.ts");
    assert.equal(firstModeRef([],presets.filter(p=>p.archived)),null);
    assert.equal(refChoices([],presets,null).presets.length,visible);
    assert.equal(refChoices([],presets,old).presets.length,visible+1);
    assert.equal(modeSource(old,[],presets).tactic.name,"空间龙头");
  });
});


test("草稿按实际顺序列出战法，显示停用状态，预算按新的单只上限算",async()=>{
  await withRenderer(async r=>{
    const {ModeComposer,toggleCard}=await r.load(root+"ModeComposer.tsx");
    const {specToForm}=await r.load(root+"modeModel.ts");
    const form=toggleCard(specToForm(examples.presets[0]!.spec),other);
    form.name="我的二号组合";
    form.max_per_stock="1.3";
    form.strategies.reverse();
    form.strategies[0].enabled=false;
    const html=r.html(ModeComposer,{form,view,capital:"200000",hide:false});
    assert.match(html,/value="我的二号组合"/);
    assert.match(textOf(html),/已选战法 2 \/ 10.*1 普跌日小振幅 已停用.*2 冰点换手首板 已启用.*按上限 约 26,000 元/);
  });
});

test("三档只预览可参与战法，按实际门槛切换，门槛和仓位复制后不变", async () => {
  await withRenderer(async r => {
    const { ModeCombination } = await r.load(root+"ModeCombination.tsx");
    const { breadthBands, specToForm, formToSpec } = await r.load(root+"modeModel.ts");
    const { catalogOf } = await r.load(root+"editorModel.ts");
    const spec = examples.presets.find(p => p.id === "wujiang_halfway")!.spec;
    const refs = spec.strategies.map((s,index) => ({
      ...s.ref, index, enabled: true, state: "ok", name: presets.find(p => p.id === s.ref.id)!.tactic.name,
    }));
    const mode = { id: "rotation", name: spec.name, version: 1, versions: [{ spec }], refs };
    const html = r.html(ModeCombination, { mode, view, hide: false, detail: null });
    const text = textOf(html);
    for (const cap of ["普跌|45%", "分化|70%", "普涨|90%"]) {
      const [label, limit] = cap.split("|");
      assert.match(html, new RegExp("总仓上限 " + limit + "\"[^>]*>" + label));
    }
    assert.match(text, /行情预览.*收盘上涨家数占比.*70%.*总仓上限.*本档可参与 \d+ \/ 6 条/);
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
