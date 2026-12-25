import { createElement as h } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";

const day = "2026-12-10";
const root = "/src/verticals/finance";
test("普通复盘的题材表按涨停家数排序，保留归因入口与个股交易日", async () => {
  await withRenderer(async r => {
    const { ReviewSelection } = await r.load(root+"/components/MarketSelection.tsx");
    const { TopicBreakdown } = await r.load(root+"/shortline/ReviewBreakdowns.tsx");
    const rows = [
      { tag:"低位", state:"维持", limit_up:1, first_boards:1, consec_boards:0, members:[] },
      { tag:"电子", state:"延续", limit_up:2, first_boards:1, consec_boards:1, highest:2,
        first_seal:"093000", last_seal:"101000", members:[{code:"000001", name:"样本股", boards:2}] },
    ];
    const html=r.html(()=>h(ReviewSelection,{day,themes:rows},h(TopicBreakdown,{rows,open() {}})),{});
    assert.match(textOf(html), /电子.*低位.*题材复盘.*样本股/);
    assert.match(html,/href="[^"]+000001\?date=2026-12-10"/);
    assert.match(textOf(html),/09:30/);
    const count=(tree:object)=>textOf(r.html(TopicBreakdown,{rows,tree}));
    assert.match(count({tag_count:225,theme_count_today:141}),/当天 141 个题材有涨停，含昨日共 225 个/);
    assert.match(count({tag_count:225}),/共 225 个题材（含昨日有涨停的）/);
  });
});
test("昨日反馈展示真实零与缺失值，赢亏明细可通过板位查看", async () => {
  await withRenderer(async r => {
    const { FeedbackGrid } = await r.load(root+"/shortline/ReviewBreakdowns.tsx");
    const html=r.html(FeedbackGrid,{tiers:["首板"],matrix:{首板:{合计:2,晋级涨停:1,收红:0,小跌:0,跌停:1,晋级率:.5}},
      details:[{name:"样本股",code:"000001",prev_tier:"首板",result:"跌停",ret:-10,sector:"汽车零部"}]});
    assert.match(html,/aria-label="首板 · 收红 0 家"/);
    assert.match(html,/aria-label="首板 · 跌超5% — 家"/);
    assert.match(textOf(html),/样本股.*-10.00%.*汽车零部件/);
  });
});
