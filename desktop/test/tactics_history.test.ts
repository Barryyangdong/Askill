// 预设的固定区间与用户自行验证的结果必须能分辨，规则变化时宁可留空。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";
import templates from "../../backtest/tactics/presets.json" with { type: "json" };
import history from "../src/verticals/finance/tactics/tacticHistory.json" with { type: "json" };

const presets = templates.presets.map(p => ({ ...p, valid: true, rules_text: [], last_run: null, run_count: 0 }));
const view = { presets, indicators: [], panel: null, running: [], errors: [], tactics: [] };
const pct = (value: number) => (value > 0 ? "+" : "") + value.toFixed(2) + "%";

test("预设库用同一时段比较，正收益靠前，亏损曲线仍可见", async () => {
  await withRenderer(async r => {
    const { TacticLibrary, firstPreset } = await r.load("/src/verticals/finance/tactics/Library.tsx");
    const first = firstPreset(presets);
    const listed = presets.filter(p => !p.archived);
    const results = listed.map(p => history.presets[p.id as keyof typeof history.presets]);
    assert.ok(results.length && results.every(row => row && Number.isFinite(row.return_pct)), "每条在架战法都有实测结果");
    assert.deepEqual(listed.filter(p => !p.experimental).map(p => p.id), ["first_board", "second_board"]);
    const firstResult = history.presets[first.id as keyof typeof history.presets];
    assert.equal(firstResult.return_pct > 0, results.some(row => row.return_pct > 0));
    const html = r.html(TacticLibrary, { tab: "preset", view, selected: { kind: "preset", id: first.id } });
    const text = textOf(html);
    assert.ok(text.includes(history.start + " 至 " + history.end));
    assert.ok(text.includes(`${results.length} 条同期回测 · ${results.filter(r => r.return_pct > 0).length} 条为正`));
    assert.doesNotMatch(text, /实验战法|规则示例|实验模板|只看正收益|空间龙头/);
    for (const selected of [first.id, "first_board"]) {
      const catalog = r.html(TacticLibrary, { tab: "preset", view, selected: {kind:"preset",id:selected} });
      assert.equal(catalog.match(/<svg viewBox="0 0 1000 100"/g)?.length, results.length);
      for (const row of results) {
        assert.ok(textOf(catalog).includes(row.name) && textOf(catalog).includes(pct(row.return_pct)));
      }
    }
    // 历史回测的盈亏不决定上下架，旧链接仍能查到完整原版。
    const { comparisonRows, presetResult } = await r.load("/src/verticals/finance/tactics/TacticHistory.tsx");
    const old = presets.find(p => p.id === "space_leader")!;
    assert.equal(presetResult(old).return_pct, history.presets.space_leader.return_pct);
    assert.equal(comparisonRows([{ ...old, archived: false }]).length, 1);
    assert.equal(comparisonRows([{ ...first, archived: true }]).length, 0);
  });
});

test("归档与全套规则匹配，改动任一条件不能继续借用原曲线", async () => {
  await withRenderer(async r => {
    const { presetResult, TacticHistory } = await r.load("/src/verticals/finance/tactics/TacticHistory.tsx");
    const preset = presets.find(t => t.id === "ice_turnover_first")!;
    const result = presetResult(preset);
    const text = textOf(r.html(TacticHistory, { result, experimental: true }));
    assert.match(text, /系统回测.*累计收益.*最大回撤.*已平仓.*平均仓位.*累计收益曲线/);
    assert.ok(text.includes(pct(result.first_pct)) && text.includes(pct(result.last_pct)));
    assert.match(text, /佣金万.*滑点.*筛选影响/);
    if (result.partial) assert.match(text, /按可用数据模拟/);
    const align = (end: string) => textOf(r.html(TacticHistory, { result, first: history.start, end, onSettings: () => {} }));
    assert.match(align(history.end), /沿用系统回测设置/);
    assert.doesNotMatch(align(history.start), /沿用系统回测设置/);
    assert.equal(presetResult({ ...preset, tactic: { ...preset.tactic,
      rank: { ...preset.tactic.rank, top: preset.tactic.rank.top + 1 } } }), undefined);
    assert.equal(presetResult({ ...preset, valid: false }), undefined);
    assert.ok(presetResult({ ...preset, tactic: Object.fromEntries(Object.entries(preset.tactic).reverse()) }));
  });
});

test("系统曲线不被个人回测覆盖，从已有模式进入提供原路返回的动作", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { TacticDetail } = await r.load("/src/verticals/finance/tactics/Detail.tsx");
    const settings = { range: { months: 3 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: .3 };
    const preset = { ...presets.find(p => p.id === "breadth_decline_narrow")!, run_count: 1,
      last_run: { status: "done", started_at: "2026-12-18T00:00:00.000Z", run_id: "r1", settings,
        owner: { kind: "preset", id: "breadth_decline_narrow", version: null },
        stats: { n: 25, nav_return_pct: -7.89, nav_closed: 25, nav_max_drawdown_pct: 9.25 } } };
    const props = { view, target: { kind: "preset", preset }, settings };
    const render = (modeAction?: string) => r.html(() =>
      createElement(MemoryRouter, {}, createElement(TacticDetail, { ...props, modeAction })), {});
    const html = render();
    const text = textOf(html);
    assert.ok(text.includes(pct(history.presets.breadth_decline_narrow.return_pct)));
    assert.match(text, /系统回测.*用这条战法建模式.*我的最近一次回测.*-7\.89%/);
    assert.match(html, /simulate=preset%3Abreadth_decline_narrow/);
    const fromMode = textOf(render("加到刚才的模式"));
    assert.match(fromMode, /加到刚才的模式/);
    assert.doesNotMatch(fromMode, /用这条战法建模式/);
  });
});

test("跨期实验用同一纵轴对照原版，展示近期亏损、两次年度回测与双倍滑点", async () => {
  await withRenderer(async r=>{
    const {TacticHistory,comparisonRows}=await r.load("/src/verticals/finance/tactics/TacticHistory.tsx");
    const rows=comparisonRows(presets);
    const tuned=rows.find((p: {preset:{id:string}})=>p.preset.id==="breadth_narrow_low_first");
    const {result}=tuned;
    const h=r.html(TacticHistory,{result,experimental:true});
    assert.match(h,/tch-reference/);
    const t=textOf(h);
    assert.ok(t.includes("原版 · 低位首板") && t.includes(pct(history.presets.low_first_board.return_pct)));
    assert.ok(t.includes("近 3 个月") && t.includes("滑点 0.2%"));
    for(const key of ["previous","current","recent","stress"]) assert.ok(t.includes(pct(result.checks[key].return_pct)));
    assert.equal(tuned.reviewed,[result,result.checks.previous,result.checks.current,result.checks.stress].every(v=>v.return_pct>0 && v.closed>0));
    assert.doesNotMatch(r.html(TacticHistory,{result:history.presets.first_board}),/tch-reference/);
  });
});
