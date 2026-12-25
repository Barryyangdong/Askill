import assert from "node:assert/strict";
import test from "node:test";
import templates from "../../backtest/tactics/presets.json" with { type: "json" };
import examples from "../../backtest/tactics/mode_presets.json" with { type: "json" };
import { textOf, withRenderer } from "./helpers/render.ts";

const path = "/src/verticals/finance/tactics/";
const presets = templates.presets.map(p => ({
  ...p, valid: true, last_run: null, rules_text: ["【择股】" + p.tactic.name + "的选股条件"],
}));
const spec = examples.presets.find(p => p.id === "wujiang_halfway")!.spec;
const mode = {
  name: spec.name, id: "rotation-test", version: 2, example: {key:"wujiang_halfway"}, versions: [{spec}],
  refs: spec.strategies.map((s, index) => ({
    ...s.ref, index, state:"ok", enabled:true, name:presets.find(p => p.id === s.ref.id)!.tactic.name,
  })),
};
const first = spec.strategies[0]!.ref;
const old = {kind:"tactic", id:"mine", version:1};
const latest = {...old, version:2};
const tactics = [{
  id:old.id, version:2, enabled:true, name:"新版条件",
  versions:[1, 2].map(version => ({
    version, name:version === 1 ? "原始条件" : "新版条件", tactic:presets[0]!.tactic,
    rules_text:["【择股】普通规则"], strict_rules_text:["【择股】严格条件" + version],
  })),
}];
const view = {presets, tactics, examples:[mode], modes:[]};
const props = {view, mode, hide:false, detail:null};

test("组合按真实行情阈值显示参与资格，组合贡献按位置和版本匹配并遮住隐私金额", async () => {
  await withRenderer(async r => {
    const { ModeCombination } = await r.load(path + "ModeCombination.tsx");
    const row = {index:0, id:"preset:" + first.id, version:null, bought:12, pnl:1234};
    const contributions = [{...row, version:2, bought:321}, {...row, index:1, bought:322}, row];
    const html = r.html(ModeCombination, {...props, contributions});
    const text = textOf(html);
    assert.match(text, /行情预览 普跌 分化 普涨.*35% 至不足 60%.*70%.*最多持有 4 只/);
    assert.match(text, /组合内战法 本档可参与 4 \/ 6 条 系统模式只读/);
    assert.match(text, /次新主升.*本档参与 单只预算 15%.*组合内 · 买入 12 笔.*1,?234 元/);
    assert.match(text, /恐慌低吸.*本档暂停.*历史统计不代表未来收益/);
    assert.doesNotMatch(text, /32[12] 笔|添加战法|调仓位/);
    for (const detail of [first, null]) {
      const hidden = r.html(ModeCombination, {...props, contributions, detail, hide:true});
      assert.match(textOf(hidden), /买入 12 笔 ••••/);
      assert.doesNotMatch(hidden, /1,?234 元/);
      // 系统示例的回测金额只陈述、不标红绿；复制成自己的照常标
      assert.doesNotMatch(r.html(ModeCombination, {...props, contributions, detail}), /text-up|text-down/);
      assert.match(r.html(ModeCombination, {...props, mode:{...mode, example:undefined}, contributions, detail}), /text-up/);
    }
  });
});

test("详情说明所选战法在这个模式的预算、顺位与适用行情，旧版只关联同版本", async () => {
  await withRenderer(async r => {
    const { ModeCombination } = await r.load(path + "ModeCombination.tsx");
    const detail = textOf(r.html(ModeCombination, {...props, detail:first}));
    assert.match(detail, /战法详情 1 \/ 6 关闭详情.*次新主升.*在战法库查看/);
    assert.match(detail, /在当前模式中.*分化档单只预算 15%.*第 1 位.*分化、普涨.*轮流选/);
    assert.match(detail, /战法规则 择股 次新主升的选股条件.*回测战法.*复制并编辑.*更多操作.*也在这些模式中使用 0/);
    const personal = (name: string, ref = old) => ({
      name, id:name, version:3, versions:[{spec:{
        ...spec, default_tier:8, max_per_stock:1.5, tiers:[],
        strategies:[{...spec.strategies[0], ref, lot:"equal", gate:{mode:"always", items:[]}}],
      }}],
      refs:[{...ref, index:0, state:ref === old ? "stale" : "ok", latest_version:2, enabled:true, name:"原始条件"}],
    });
    const mine = personal("模式甲");
    const custom = {...view, modes:[mine, personal("模式乙"), personal("引用新版本", latest)]};
    const text = textOf(r.html(ModeCombination, {...props, mode:mine, view:custom, detail:old}));
    assert.match(text, /原始条件 旧版 v1.*单只预算 15%.*按名额平分.*战法已有 v2.*严格条件1/);
    assert.match(text, /也在这些模式中使用 1 模式乙 我的 单只 15%/);
    assert.doesNotMatch(text, /新版条件|严格条件2|普通规则|引用新版本|编辑战法/);
  });
});

test("同版战法占两个顺位时，逐条核对预算、贡献和上下条导航", async () => {
  await withRenderer(async r => {
    const { ModeCombination, UsageList } = await r.load(path + "ModeCombination.tsx");
    const repeated = {
      name:"双顺位模式", id:"same", version:1,
      versions:[{spec:{...spec, default_tier:8, max_per_stock:3, tiers:[],
        strategies:[1, 2].map(lot => ({...spec.strategies[0], ref:old, lot, gate:{mode:"always", items:[]}})),
      }}],
      refs:[0, 1].map(index => ({...old, index, enabled:true, state:"stale", latest_version:2})),
    };
    const contributions = [1, 0].map(index => ({index, id:old.id, version:1, bought:index + 3, pnl:index ? -89 : 123}));
    const args = {...props, mode:repeated, contributions, detail:old};
    const firstSlot = r.html(ModeCombination, {...args, detailIndex:0});
    assert.match(textOf(firstSlot), /战法详情 1 \/ 2.*单只预算 10%.*第 1 位.*买入 3 笔 \+123 元/);
    assert.match(firstSlot, /aria-label="上一条战法" disabled/);
    const secondSlot = r.html(ModeCombination, {...args, detailIndex:1});
    assert.match(textOf(secondSlot), /战法详情 2 \/ 2.*单只预算 20%.*第 2 位.*买入 4 笔 -89 元/);
    assert.match(secondSlot, /aria-label="下一条战法" disabled/);
    assert.doesNotMatch(secondSlot, /\+123 元|严格条件2/);
    const hidden = textOf(r.html(ModeCombination, {...args, detailIndex:1, hide:true}));
    assert.match(hidden, /买入 4 笔 ••••/);
    assert.doesNotMatch(hidden, /-89 元|\+123 元/);
    const uses = r.html(UsageList, {strategy:old, view:{...view, modes:[repeated]}});
    assert.match(textOf(uses), /使用这条战法的模式 1 双顺位模式 我的 第 1、2 位/);
  });
});

test("混合条件不显示行情预览，未启用及失效战法留在卡片上，单条战法展开规则", async () => {
  await withRenderer(async r => {
    const { ModeCombination } = await r.load(path + "ModeCombination.tsx");
    const mixed = {...spec, tiers:spec.tiers.slice(0, 1)};
    const refs = mode.refs.map((info, i) => i === 0 ? {...info, state:"deleted", in_trash:true}
      : i === 1 ? {...info, state:"disabled"} : info);
    const personal = {...mode, example:undefined, refs, versions:[{spec:mixed}]};
    const html = r.html(ModeCombination, {...props, mode:personal, onAdd:() => {}, onAdjust:() => {}});
    assert.match(textOf(html), /默认档总仓上限 45%.*启用 4 \/ 6 条.*调仓位 添加战法/);
    assert.match(textOf(html), /次新主升 不可用.*在回收区.*强势半路.*已停用/);
    assert.doesNotMatch(textOf(html), /行情预览|系统模式只读/);
    const single = {...mode, versions:[{spec:{...spec, tiers:[], strategies:spec.strategies.slice(0, 1)}}]};
    assert.match(textOf(r.html(ModeCombination, {...props, mode:single})), /战法规则 择股 次新主升的选股条件/);
  });
});

test("草稿内可收起选择器，暂时移出的旧版仍可重选，停用与满额时允许取消勾选", async () => {
  await withRenderer(async r => {
    const { StrategyPicker } = await r.load(path + "ModeCombination.tsx");
    const archived = {kind:"preset", id:"third_board_plus"};
    const picker = {view, expanded:true, refs:[first], previousRefs:[old, archived]};
    const html = r.html(StrategyPicker, picker);
    assert.match(textOf(html), /战法组合 1 \/ 10 条 收起 全部 预设 我的 已选.*原始条件 旧版 v1.*新版条件 我的 v2/);
    assert.match(textOf(html), /三连板及以上 旧版预设.*新建战法 完成选择/);
    assert.match(html, /aria-label="搜索战法"/);
    assert.doesNotMatch(textOf(r.html(StrategyPicker, {...picker, expanded:false})), /新建战法|原始条件|完成选择/);
    const full = r.html(StrategyPicker, {...picker, refs:[old, ...presets.filter(p => !p.archived).slice(0, 9).map(p => ({kind:"preset", id:p.id}))],
      view:{...view, tactics:[{...tactics[0], enabled:false}]}});
    assert.match(textOf(full), /已选满 10 条.*原始条件 旧版 v1 · 已停用/);
    assert.equal(full.match(/<button[^>]*aria-pressed="true"[^>]*disabled/g)?.length ?? 0, 0);
    assert.match(full, /aria-pressed="false" disabled=""/);
  });
});

// ------------------------------------------------------------------ 2026-12-24：挑战法时卡片上直接有表现读数

test("挑战法的卡片上直接看表现：系统战法是同一区间的系统回测，自己的战法是最近一次回测；隐私模式不显示", async () => {
  await withRenderer(async r => {
    const { StrategyPicker } = await r.load(path + "ModeCombination.tsx");
    const ran = [{ ...tactics[0], run_count: 1, last_run: {
      run_id: "mine-v2", owner: latest, status: "done", settings: { range: { months: 12 } },
      stats: { n: 41, nav_return_pct: 8.4, nav_closed: 41, nav_trades: 43 },
    } }];
    const picker = { view: { ...view, tactics: ran }, expanded: true, refs: [first], previousRefs: [] };
    const text = textOf(r.html(StrategyPicker, picker));
    assert.match(text, /系统回测 \d{4}-\d\d-\d\d 至 \d{4}-\d\d-\d\d \d+ 条照这段行情挑过条件，收益偏高；没挑过的首板同期 [+-]\d+\.\d\d%。/);
    assert.match(text, /首板 预设 · 原始规则/);
    assert.ok((text.match(/[+-]\d+\.\d\d% 平仓 \d+ 笔/g)?.length ?? 0) >= 5, "系统战法逐张带累计收益和平仓笔数");
    assert.match(text, /新版条件 我的 v2.*\+8\.40% 近 12 个月 平仓 41 笔/);
    const hidden = textOf(r.html(StrategyPicker, { ...picker, hide: true }));
    assert.doesNotMatch(hidden, /系统回测 \d|挑过条件|平仓 \d+ 笔|8\.40/);
  });
});
