// 战法详情里的「今日入选」：入选的股票带链接、逐条依据和「建立观察条件」；缺数据的单独列出并写原因；拒绝和出错各写各的。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import type { TodayResult } from "../src/verticals/finance/lib/tactics.ts";

const result = (over: Partial<TodayResult> = {}): TodayResult => ({
  date: "2026-12-04", panel: { first: "2026-04-03", last: "2026-12-04" }, tactic_name: "空间龙头", rules_text: [],
  timing: { result: true, mode: "all", items: [{ condition: "全市场涨停家数 ≥ 30", value: "62", ok: true, reason: null }] },
  rank: { text: "按「成交额」从大到小取前 10 只", top: 10, skip_prev_selected: false },
  buy_at: "下一个交易日开盘",
  picks: [{
    order: 1, code: "600519", name: "贵州茅台", theme: "白酒", rank_value: 12.5, rank_shown: "12.5 亿元", rank_text: "按「成交额」从大到小排在第 1 名",
    basis: [
      { section: "股票池", kind: "exclude", condition: "是否 ST 是", value: "否", ok: true },
      { section: "择股", kind: "require", condition: "是否全市场最高板 是", value: "是", ok: true },
    ],
  }],
  counts: { stocks: 5100, passed: 3, missing: 2, consecutive: 1, rank_cut: 1, picked: 1 },
  consecutive: [{ code: "000001", name: "平安银行" }],
  rank_cut: [{ code: "000002", name: "万科A", rank_shown: "3 亿元" }],
  missing: [{ code: "830001", name: "北交样本", conditions: [{ section: "择股", condition: "市盈率(TTM) ≤ 20", reason: "腾讯行情里没有这只股票的市盈率" }] }],
  missing_by_condition: [{ condition: "市盈率(TTM) ≤ 20", count: 2 }],
  notes: ["市盈率、市净率是 2026-12-04 腾讯行情的原值"],
  computed_at: "2026-12-04T18:00:00+08:00",
  statement: "这是程序按这条战法的规则算出的结果，不是买卖建议",
  note: "按这条战法的盘后选股层在这一天选一次，程序计算，不经过模型",
  ...over,
});

const router = async (r: any, el: any) => { const { MemoryRouter } = await r.load("react-router-dom"); return r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes"] }, el), {}); };

test("今日入选：入选股票链到个股页，带逐条依据和「建立观察条件」；缺数据的单独列出写原因；带固定提示", async () => {
  await withRenderer(async (r) => {
    const { TodayPicksView } = await r.load("/src/verticals/finance/tactics/TodayPicks.tsx");
    const html = await router(r, createElement(TodayPicksView, { state: { kind: "done", result: result() } }));
    const text = textOf(html);
    assert.match(html, /href="\/workbench\?symbol=600519"/);
    assert.match(html, /href="\/observations\?symbol=600519"/);
    assert.match(html, /href="\/workbench\?symbol=000001"/);
    assert.match(html, /href="\/workbench\?symbol=000002"/);
    assert.match(text, /2026-12-04 收盘后/);
    assert.match(text, /当日有行情 5100 符合条件 3 昨日达标 1 排名靠后 1 最终入选 1 缺数据 2/);
    assert.match(text, /贵州茅台 600519 白酒 按「成交额」从大到小排在第 1 名 · 12.5 亿元 建立观察条件/);
    assert.match(text, /股票池 · 剔除 是否 ST 是 否 不剔除/);
    assert.match(text, /择股 是否全市场最高板 是 是 满足/);
    assert.match(text, /按规则在下一个交易日开盘买入/);
    assert.match(text, /前一交易日已达标、这次不再列入： ?平安银行 000001/);
    assert.match(text, /排在前 10 名之后： ?万科A 000002（3 亿元）/);
    assert.match(text, /缺数据、无法判定的 2 只/);
    assert.match(text, /市盈率\(TTM\) ≤ 20：腾讯行情里没有这只股票的市盈率/);
    assert.match(text, /市盈率、市净率是 2026-12-04 腾讯行情的原值/);
    assert.match(text, /历史统计不代表未来收益，不构成投资建议/);
  });
});

test("今日入选：择时不满足写明不选股；拒绝和出错各写各的；没点之前只说明怎么用", async () => {
  await withRenderer(async (r) => {
    const { TodayPicksView } = await r.load("/src/verticals/finance/tactics/TodayPicks.tsx");
    const off = textOf(await router(r, createElement(TodayPicksView, { state: { kind: "done", result: result({ picks: [], timing: { result: false, mode: "all", items: [{ condition: "全市场涨停家数 ≥ 30", value: "12", ok: false, reason: null }] }, counts: { stocks: 5100, passed: 0, missing: 0, consecutive: 0, rank_cut: 0, picked: 0 }, consecutive: [], rank_cut: [], missing: [], missing_by_condition: [] }) } })));
    assert.match(off, /择时（全部满足）：不满足，这一天不选股/);
    assert.match(off, /择时条件不满足，这一天没有入选的股票/);
    assert.doesNotMatch(off, /缺数据、无法判定/);
    const refused = textOf(r.html(TodayPicksView, { state: { kind: "refused", reason: "面板里没有 2026-12-05 这一天", remedy: "换一个交易日" } }));
    assert.match(refused, /没选成：面板里没有 2026-12-05 这一天 ?（换一个交易日）/);
    assert.match(textOf(r.html(TodayPicksView, { state: { kind: "error", message: "今日入选没算成：超时" } })), /没选成：今日入选没算成：超时/);
    assert.match(textOf(r.html(TodayPicksView, { state: { kind: "idle" } })), /点「按收盘筛选」/);
  });
});

test("战法详情里有「今日入选」一块，按钮是「按收盘筛选」", async () => {
  await withRenderer(async (r) => {
    const { TodayPicks } = await r.load("/src/verticals/finance/tactics/TodayPicks.tsx");
    const text = textOf(r.html(TodayPicks, { target: { preset: "space_leader" } }));
    assert.match(text, /今日入选 最近一个已收盘交易日 按收盘筛选/);
  });
});

test("历史反查展示未入选原因、排序缺数与按层筛选，不把未知当成零",async()=>{
  await withRenderer(async r=>{
    const { TodayPicksView }=await r.load("/src/verticals/finance/tactics/TodayPicks.tsx");
    const data=result({
      explain:{code:"000002",name:"样例",status:"排序缺数据",reason:"没有对应快照",rank:null,rank_shown:"缺数据",basis:[]},
      stages:[{label:"排序有效",input:2,passed:1,missing:1}],
      rank:{text:"按成交额排序",top:1,skip_prev_selected:true,dedupe:"ranked"},
    });
    const text=textOf(await router(r,createElement(TodayPicksView,{state:{kind:"done",result:data}})));
    assert.match(text,/单股反查 样例 000002 缺数据 排序缺数据 没有对应快照 排序有效 2 → 1 缺数 1/);
    assert.match(text,/昨日前列.*前一交易日排名靠前/);
    assert.doesNotMatch(text,/第 0 名/);
  });
});
