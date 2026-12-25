// 预设的固定区间与用户自行验证的结果必须能分辨，规则变化时宁可留空。
import test from "node:test";
import assert from "node:assert/strict";
import { textOf, withRenderer } from "./helpers/render.ts";
import templates from "../../backtest/tactics/presets.json" with { type: "json" };
import history from "../src/verticals/finance/tactics/tacticHistory.json" with { type: "json" };

const presets = templates.presets.map(p => ({ ...p, valid: true, rules_text: [], last_run: null, run_count: 0 }));
const view = { presets, indicators: [], panel: null, running: [], errors: [], tactics: [] };
const pct = (value: number) => (value > 0 ? "+" : "") + value.toFixed(2) + "%";

test("系统战法用同一时段比较：写明几条照历史挑过条件、没挑过的同期多少，不数几条为正、不标红绿，亏损曲线仍可见", async () => {
  await withRenderer(async r => {
    const { TacticWorkspace } = await r.load("/src/verticals/finance/tactics/TacticWorkspace.tsx");
    const { comparisonRows, historyCaution, presetResult } = await r.load("/src/verticals/finance/tactics/TacticHistory.tsx");
    const rows = comparisonRows(presets) as { preset: typeof presets[number]; result: typeof history.presets.first_board }[];
    const first = rows[0]!.preset;
    const listed = presets.filter(p => !p.archived);
    const results = listed.map(p => history.presets[p.id as keyof typeof history.presets]);
    assert.ok(results.length && results.every(row => row && Number.isFinite(row.return_pct)), "每条在架战法都有实测结果");
    assert.deepEqual(listed.filter(p => !p.experimental).map(p => p.id), ["first_board", "second_board"]);
    const shelf = (id: string) => {
      const html = r.html(TacticWorkspace, { view, refs: [], search: { filter: "preset", text: "" }, selected: { kind: "preset", id }, hide: false, full: false, busy: false });
      const from = html.indexOf('aria-label="战法列表"');
      return html.slice(from, html.indexOf("</aside>", from));
    };
    const html = shelf(first.id);
    const text = textOf(html);
    const tuned = listed.filter(p => p.experimental).length, plain = history.presets.first_board, second = history.presets.second_board;
    assert.ok(text.includes(`系统回测 ${history.start} 至 ${history.end}`));
    assert.ok(text.includes(`${tuned} 条照这段行情挑过条件，收益偏高；没挑过的首板同期 ${pct(plain.return_pct)}。`));
    assert.match(html, /aria-label="读数的来历"/);
    assert.ok(text.includes(`这 ${tuned} 条是从一千多组条件里、照这段行情挑出来的，所以多数为正，不代表以后还能这样。`));
    assert.ok(text.includes(`没挑过的原始规则同期：首板 ${pct(plain.return_pct)}、二板确认 ${pct(second.return_pct)}。`));
    assert.match(text, /带提醒的排在后面，不按收益高低排/);
    assert.match(text, /首板 原始规则 .*二板确认 原始规则 /, "没挑过条件的两条在清单里标出来");
    assert.doesNotMatch(text, /条为正|正收益排在前面|实验战法|规则示例|实验模板|只看正收益|空间龙头/);
    assert.doesNotMatch(html, /text-up|text-down/, "系统读数不标红绿");
    for (const id of [first.id, "first_board"]) {
      const catalog = shelf(id);
      assert.equal(catalog.match(/<svg viewBox="0 0 1000 100"/g)?.length, results.length);
      for (const row of results) {
        assert.ok(textOf(catalog).includes(row.name) && textOf(catalog).includes(pct(row.return_pct)));
      }
    }
    // 历史回测的盈亏不决定上下架，旧链接仍能查到完整原版。
    assert.deepEqual(rows.slice(-2).map(x => x.preset.id).sort(), ["first_board", "second_board"], "没挑过条件的原始规则排在最后做对照");
    const flagged = rows.slice(0, -2).map(x => !!historyCaution(x.result) || x.result.checks.previous.partial);
    assert.deepEqual(flagged, [...flagged].sort((a, b) => Number(a) - Number(b)), "带提醒的排在后面");
    assert.ok(rows[0]!.result.return_pct < Math.max(...results.map(x => x.return_pct)), "不是收益最高的排第一");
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
    assert.match(text, /系统回测 固定区间 · \d+ 个交易日 条件照这段行情挑过，收益偏高，不能当成以后的预期。 累计收益.*最大回撤.*已平仓.*平均仓位.*累计收益曲线/, "来历写在数字前面");
    assert.doesNotMatch(r.html(TacticHistory, { result, experimental: true }), /text-up|text-down/);
    assert.ok(text.includes(pct(result.first_pct)) && text.includes(pct(result.last_pct)));
    assert.match(text, /佣金万.*滑点.*前后两段和近 3 个月也都在挑条件时看过的行情里，不能当作独立验证。/);
    const plain = textOf(r.html(TacticHistory, { result: history.presets.first_board }));
    assert.match(plain, /原始规则，没照历史挑过条件。.*年度与近 12 个月区间有重叠，不能当作独立验证。/);
    assert.doesNotMatch(plain, /收益偏高|挑条件时看过/);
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
    assert.doesNotMatch(r.html(TacticHistory,{result:history.presets.first_board}),/tch-reference/);
  });
});
