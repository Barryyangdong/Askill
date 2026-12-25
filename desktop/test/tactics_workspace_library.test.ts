import assert from "node:assert/strict";
import test from "node:test";
import templates from "../../backtest/tactics/presets.json" with { type: "json" };
import examples from "../../backtest/tactics/mode_presets.json" with { type: "json" };
import { textOf, withRenderer } from "./helpers/render.ts";

const root = "/src/verticals/finance/tactics/TacticWorkspace.tsx";
const first = { kind: "preset", id: "ice_turnover_first" };
const other = { kind: "preset", id: "breadth_decline_narrow" };
const chosen = { kind: "tactic", id: "custom", version: 1 };
const latest = { ...chosen, version: 2 };
const template = templates.presets.find(p => p.id === first.id)!;
const mine = {
  id: chosen.id, enabled: true, name: "二版试验", version: 2, run_count: 1,
  versions: [1, 2].map(version => ({
    version, name: version === 1 ? "初版试验" : "二版试验", tactic: template.tactic,
    rules_text: ["【择股】测试条件" + version], strict_rules_text: ["【择股】严格条件" + version],
  })),
  last_run: {
    run_id: "custom-v2", owner: latest, status: "done", settings: { execution: "strict", range: { months: 3 } },
    stats: { n: 23, nav_return_pct: 23.68, nav_closed: 23, nav_trades: 24, nav_win_rate: 56.5 },
  },
};
const example = examples.presets[0]!;
const view = {
  presets: templates.presets.map(p => ({ ...p, valid: true, rules_text: ["【择股】筛选条件"], last_run: null, run_count: 0 })),
  tactics: [mine], running: [], errors: [], modes: [],
  examples: [{
    id: example.id, name: example.spec.name, version: 1, example: { key: example.id }, versions: [{ spec: example.spec }],
    refs: [{ ...first, name: "冰点换手首板", state: "ok", enabled: true, index: 0, version: null }],
  }],
};
const props = { view, refs: [first], search: { filter: "all", text: "" }, selected: first, hide: false, full: false, busy: false };

test("战法库按来源查看，独立回测与使用这条战法的模式分别显示，隐私模式下不画曲线", async () => {
  await withRenderer(async r => {
    const { TacticWorkspace } = await r.load(root);
    const html = r.html(TacticWorkspace, props);
    const text = textOf(html);
    assert.match(text, /切换战法.*全部.*系统.*我的.*已选 1.*新建战法.*系统战法.*我的战法/);
    assert.match(text, /冰点换手首板.*加入模式.*完整详情.*复制并编辑.*战法规则/);
    assert.match(text, /使用这条战法的模式.*冰点首板模式.*独立回测.*系统回测.*历史统计不代表未来收益/);
    assert.match(html, /查看预设战法每日累计收益/);
    assert.match(text, /独立回测 对比回测 回测战法/);
    assert.doesNotMatch(text, /正在核对回测口径/);
    const hidden = r.html(TacticWorkspace, { ...props, hide: true });
    assert.doesNotMatch(hidden, /查看预设战法每日累计收益|选择回测交易日/);
    assert.match(textOf(hidden), /隐私模式已隐藏净值曲线/);
    const result = (filter: string, text = "") => textOf(r.html(TacticWorkspace, { ...props, search: { filter, text } }));
    assert.doesNotMatch(result("preset"), /二版试验/);
    assert.doesNotMatch(result("selected"), /二版试验|普跌日小振幅/);
    assert.match(result("all", "严格条件2"), /二版试验.*我的最近回测/);
    assert.doesNotMatch(result("all", "严格条件2"), /冰点换手首板|普跌日小振幅/);
    assert.match(result("mine", "无匹配词"), /没有匹配的战法.*查看全部/);
  });
});

test("添加战法只针对当前草稿，按版本去重，不能混用其他版本的最近回测", async () => {
  await withRenderer(async r => {
    const { TacticWorkspace } = await r.load(root);
    const draft = { ...props, selected: chosen, refs: [chosen], search: { filter: "selected", text: "" }, draftName: "组合甲" };
    const previous = r.html(TacticWorkspace, draft);
    assert.match(previous, /<button[^>]+disabled=""[^>]*>[\s\S]*?已在草稿/);
    assert.match(textOf(previous), /初版试验.*旧版 v1.*当前草稿.*组合甲.*1 \/ 10 条.*继续编辑.*严格条件1.*正在核对当前版本的回测/);
    assert.doesNotMatch(textOf(previous), /二版试验|23\.68|用它新建模式|加入模式(?!后)/);
    const current = r.html(TacticWorkspace, { ...draft, selected: latest, search: { filter: "mine", text: "" }, origin: "m=one" });
    assert.match(textOf(current), /加入当前草稿.*编辑战法.*严格条件2.*我的最近回测.*严格执行.*23\.68%/);
    assert.match(current, /href="\/modes\/report\/custom-v2\?m=one"/);
    assert.match(textOf(r.html(TacticWorkspace, { ...props, draftName: "", refs: Array(10).fill(other) })),
      /草稿已满.*未命名模式.*10 \/ 10 条/);
    const disabled = r.html(TacticWorkspace, { ...props, selected: latest, view: { ...view, tactics: [{ ...mine, enabled: false }] } });
    assert.match(textOf(disabled), /战法已停用/);
    assert.doesNotMatch(disabled, /<button[^>]*>[^<]*加入模式/);
  });
});

test("已有模式选择器排除系统示例，锁定重复和满额组合，仍能加入其他个人模式", async () => {
  await withRenderer(async r => {
    const { TacticTargets } = await r.load(root);
    const mode = (name: string, refs: object[]) => ({
      id: name, name, versions: [{ spec: { strategies: refs.map(ref => ({ ref })) } }],
    });
    const modes = [...view.examples, mode("重复", [latest]), mode("旧版本", [chosen]), mode("满额", Array(10).fill(first))];
    const html = r.html(TacticTargets, { modes, strategy: latest, busy: false, full: false });
    const text = textOf(html);
    assert.match(text, /重复 已包含这条战法.*旧版本 1 条战法.*满额 已满 10 条.*用它新建模式/);
    assert.doesNotMatch(text, /冰点首板模式/);
    assert.equal(html.match(/disabled=""/g)?.length, 2);
    const full = r.html(TacticTargets, { modes, strategy: latest, busy: false, full: true });
    assert.match(textOf(full), /个人模式已满/);
    assert.equal(full.match(/disabled=""/g)?.length, 3);
  });
});

test("我的战法支持调整顺序和恢复回收区，筛选系统战法不出现管理项", async () => {
  await withRenderer(async r => {
    const { TacticWorkspace } = await r.load(root);
    const custom = { ...view, tactics: [mine, { ...mine, id: "other", name: "另一条" }],
      trash: { days: 30, tactics: [{ id: "removed", name: "回收样例", version: 1,
        deleted_at: "2026-01-05T09:00:00Z", purge_at: "2026-02-04T09:00:00Z", run_count: 1 }] } };
    const html = (filter: string) => r.html(TacticWorkspace, { ...props, view: custom, search: { filter, text: "" } });
    assert.match(textOf(html("mine")), /调整战法顺序.*回收区.*回收样例.*恢复/);
    assert.match(html("mine"), /aria-label="二版试验 下移"/);
    assert.doesNotMatch(textOf(html("preset")), /回收样例|调整战法顺序/);
  });
});

// ------------------------------------------------------------------ 2026-12-24：清单上直接看表现、跑完给小结和下一步

test("战法清单每行带一行表现读数：系统战法用同一区间的系统回测，自己的战法用最近一次回测并写明区间；隐私模式不显示", async () => {
  await withRenderer(async r => {
    const { TacticWorkspace } = await r.load(root);
    const aside = (html: string) => { const from = html.indexOf('aria-label="战法列表"'); return html.slice(from, html.indexOf("</aside>", from)); };
    const shelf = (html: string) => textOf(aside(html));
    const html = r.html(TacticWorkspace, props);
    const list = shelf(html);
    assert.match(list, /系统战法 \d+ 条 系统回测 \d{4}-\d\d-\d\d 至 \d{4}-\d\d-\d\d \d+ 条照这段行情挑过条件，收益偏高；没挑过的首板同期 [+-]\d+\.\d\d%。/);
    assert.match(list, /首板 原始规则/, "没挑过条件的在清单里标出来");
    assert.deepEqual(aside(html).match(/text-(?:up|down)[^>]*>[^<]*/g), ['text-up">+23.68%'], "系统读数不标红绿，自己跑的照常标");
    assert.match(list, /冰点换手首板.*[+-]\d+\.\d\d% 平仓 \d+ 笔/, "系统战法：累计收益和平仓笔数");
    assert.match(list, /二版试验.*\+23\.68% 近 3 个月 平仓 23 笔/, "自己的战法：最近一次回测、区间、平仓笔数");
    const never = { ...mine, id: "fresh", name: "新写的", last_run: null, run_count: 0 };
    const failed = { ...mine, id: "bad", name: "没跑成的", last_run: { ...mine.last_run, owner: { kind: "tactic", id: "bad", version: 2 }, status: "refused", stats: null } };
    const few = { ...mine, id: "few", name: "样本少的", last_run: { ...mine.last_run, owner: { kind: "tactic", id: "few", version: 2 }, stats: { n: 4, nav_return_pct: -1.2, nav_closed: 4, nav_trades: 4 } } };
    const more = shelf(r.html(TacticWorkspace, { ...props, view: { ...view, tactics: [mine, never, failed, few] } }));
    assert.match(more, /我的战法 4 条 二版试验 v2 \+23\.68% 近 3 个月 平仓 23 笔 二版试验 v2 未回测 二版试验 v2 上次没跑成 二版试验 v2 -1\.20% 近 3 个月 平仓 4 笔 样本少/,
      "没回测过、上次没跑成、样本少各写各的，不显示成 0");
    // 累计收益算不出来的那次（遇到行情缺口、除权算不清）：报告里已平仓笔数是 0，不能写成「平仓 0 笔 · 样本少」
    const voided = { ...mine, id: "void", name: "净值作废的", last_run: { ...mine.last_run, owner: { kind: "tactic", id: "void", version: 2 }, stats: { n: 100, avg_return: 0.8, nav_return_pct: null, nav_closed: 0, nav_trades: 0 } } };
    const odd = shelf(r.html(TacticWorkspace, { ...props, view: { ...view, tactics: [voided] } }));
    assert.match(odd, /每笔平均 \+0\.80% 近 3 个月 样本 100 笔/);
    assert.doesNotMatch(odd, /平仓 0 笔|样本少/);
    const hidden = shelf(r.html(TacticWorkspace, { ...props, hide: true }));
    assert.doesNotMatch(hidden, /系统回测 \d|挑过条件|平仓 \d+ 笔|23\.68/);
  });
});

test("战法库里最近一次回测带一句小结和下一步：看逐笔样本、加入模式；小结只说发生了什么", async () => {
  await withRenderer(async r => {
    const { TacticWorkspace } = await r.load(root);
    const html = r.html(TacticWorkspace, { ...props, selected: latest, search: { filter: "mine", text: "" }, origin: "m=one" });
    const text = textOf(html);
    assert.match(text, /近 3 个月每个选股日等额买入入选的票，累计 \+23\.68%，期间最深回撤 没算出来。 24 笔买入、23 笔已平仓，赚钱的占 56\.5%。/);
    assert.match(text, /程序按这次回测的数字写成，没有经过模型 逐笔样本 加入模式/);
    assert.match(html, /href="\/modes\/report\/custom-v2\?m=one#tactic-samples"/);
    const said = text.slice(text.indexOf("近 3 个月每个选股日"), text.indexOf("程序按这次回测的数字写成"));
    assert.doesNotMatch(said, /建议|值得|可以买|应该|推荐|目标价/);
  });
});
