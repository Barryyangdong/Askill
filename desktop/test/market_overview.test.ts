import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";

test("复盘对齐日期、保留真实零、缺测不串日并排除之后的数据", async () => {
  await withRenderer(async r => {
    const { alignSeries, HistoryPlot } = await r.load("/src/verticals/finance/review/feed/MarketOverview.tsx");
    const rows = alignSeries("2026-12-10",
      [{date:"2026-12-09", score:0}, {date:"2026-12-11", score:91}],
      [{date:"2026-12-10", up:10, down:0}, {date:"2026-12-11", up:99, down:0}]);
    const html = r.html(HistoryPlot, { rows, relative:false, select(){} });
    assert.match(html, /12-09 · 情绪分 0 · 涨停 缺测/);
    assert.match(html, /12-10 · 情绪分 缺测 · 涨停 10 · 跌停 0/);
    assert.doesNotMatch(html, /12-11/);
  });
});

test("题材联动突出梯队成员，个股链接保留盘面日期", async () => {
  await withRenderer(async r => {
    const { LevelSummary } = await r.load("/src/verticals/finance/review/feed/MarketOverview.tsx");
    const day = "2026-12-10";
    const stocks = Array.from({ length:4 }, (_,i) => ({ name:"样本"+i, code:"00010"+i, boards:2 }));
    const html = r.html(LevelSummary, {levels:[{boards:2, stocks}],selected:{members:[stocks[3]]},day});
    assert.match(textOf(html), /样本3.*样本0/);
    assert.match(html, /mo-hit/);
    assert.match(html, /000103\?date=2026-12-10/);
    assert.match(html, /展开2 板个股/);
  });
});

test("回放选在采样间隔时标出实际快照时间，成交额缺测不写零", async () => {
  await withRenderer(async r => {
    const { ReplaySnapshot } = await r.load("/src/verticals/finance/shortline/watch/ReplaySnapshot.tsx");
    const frame = {t:"10:20", breadth:{up:80,down:9,flat:1,limit_up:0,limit_down:0,amount_yuan:null}};
    const replay = {minute:624, source:{kind:"minutes", marks:[620,630]}};
    const text = textOf(r.html(ReplaySnapshot,{replay, frame}));
    assert.match(text,/快照 10:20/);
    assert.match(text,/涨停 0.*成交额 —/);
    assert.doesNotMatch(textOf(r.html(ReplaySnapshot,{replay:{...replay,minute:600}, frame})),/10:20/);
  });
});

test("题材地图用涨停数编码面积，同一题材联动选中且可通过键盘进入", async () => {
  await withRenderer(async r => {
    const { divideTopics, TopicMap } = await r.load("/src/verticals/finance/review/feed/MarketSignals.tsx");
    const rows = [8,4,3,1].map((limit_up, i) => ({tag:"题材"+i, limit_up, highest:2}));
    for (const {row,x,y,w,h} of divideTopics(rows)) {
      assert.ok(x>=0 && y>=0 && x+w<=1.000001 && y+h<=1.000001);
      assert.ok(Math.abs(w*h-row.limit_up/16)<1e-6);
    }
    const html = r.html(TopicMap,{rows,selected:rows[1],select(){},empty:""});
    assert.match(html,/aria-pressed="true"[^>]+题材1 涨停 4 家/);
    assert.equal((html.match(/class="ms-tile"/g)??[]).length,4);
  });
});

test("首屏只纳入当日样本，保留晋级零值，不把未知封单当零", async () => {
  await withRenderer(async r => {
    const { MarketSignals } = await r.load("/src/verticals/finance/review/feed/MarketSignals.tsx");
    const day="2026-12-10";
    const panels={ladder:{state:"done"},emotion:{state:"done",result:{date:day,promotion:{available:true,tiers:{"2进3":{base:4,promoted:0,rate:0}}}}},
      facts:{state:"done",result:{date:"2026-12-11",seal_quality:{available:true,never_broken:735},themes:{available:true,timeline:[{slot:"09:35",count:876}]}}}};
    const html = r.html(MarketSignals,{panels,day,levels:[{boards:1,stocks:[{name:"缺测股",seal_fund:null}]}]});
    const text=textOf(html);
    assert.match(text,/2进3.*0\s*\/\s*4.*0%/);
    assert.match(text,/暂无封单数据/);
    assert.doesNotMatch(text,/735|876|缺测股/);
    // 整体晋级率带分子分母（25% 是 32 只里晋级 8 只）；没给人数的旧存档只写比率
    const withOverall=(overall:object)=>textOf(r.html(MarketSignals,{panels:{...panels,emotion:{state:"done",result:{date:day,promotion:{available:true,overall,tiers:{}}}}},day,levels:[]}));
    assert.match(withOverall({base:32,promoted:8,rate:0.25}),/晋级路径\s*整体 8 \/ 32 · 25(\.0)?%/);
    const bare=withOverall({rate:0.25});
    assert.match(bare,/晋级路径\s*整体 25(\.0)?%/);
    assert.doesNotMatch(bare,/undefined|NaN/);
  });
});
