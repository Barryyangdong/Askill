import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { withRenderer } from "./helpers/render.ts";

test("新鲜度:有内容时重取中标「更新中」、失败标「没更新上 · 几点的数据」、刚取的不标;没内容不显示", async () => {
  await withRenderer(async r => {
    const { Freshness, DataState } = await r.load("/src/verticals/finance/components/ui/DataState.tsx");
    const now = Date.now();
    const text = (props: Record<string, unknown>) => r.html(() => createElement(Freshness, props), {}).replace(/<[^>]+>/g, "");
    assert.equal(text({ at: now }), "");
    assert.match(text({ at: now, fetching: true }), /更新中/);
    assert.match(text({ at: now, error: "重取失败" }), /没更新上 · \d{2}:\d{2} 的数据/);
    assert.match(text({ at: now - 2 * 3600_000 }), /\d{2}:\d{2} 的数据/, "半小时前取的标时刻");
    assert.equal(text({ at: 0, fetching: true }), "");
    // DataState 给了 updatedAt:失败也留着内容
    const kept = r.html(() => createElement(DataState, { error: "源站超时", updatedAt: now }, "上涨 3000 家"), {});
    assert.match(kept, /上涨 3000 家/);
    assert.match(kept, /没更新上/);
    const plain = r.html(() => createElement(DataState, { error: "源站超时" }, "上涨 3000 家"), {});
    assert.doesNotMatch(plain, /上涨 3000 家/, "没给 updatedAt 照老样子只说原因");
  });
});

test("用了候补来源:更新时间那里写「用了候补」、悬停看是哪份改用了谁;没用不写", async () => {
  await withRenderer(async r => {
    const { Freshness } = await r.load("/src/verticals/finance/components/ui/DataState.tsx");
    const now = Date.now();
    const note = "2026-12-09 涨停池:东财没取到:连接超时,用的同花顺(只有沪深,不含北交所)";
    const html = (props: Record<string, unknown>) => r.html(() => createElement(Freshness, props), {});
    const text = (props: Record<string, unknown>) => html(props).replace(/<[^>]+>/g, "");
    assert.equal(text({ at: now, notes: [] }), "", "没用候补:刚取的什么都不标");
    assert.equal(text({ at: now, notes: [note] }), "用了候补");
    assert.match(html({ at: now, notes: [note] }), /title="2026-12-09 涨停池:东财没取到:连接超时,用的同花顺/);
    assert.match(text({ at: now, fetching: true, notes: [note] }), /^更新中 · 用了候补$/);
  });
});

test("屏幕上的查询里收集候补说明:只看有组件在用的,去重", async () => {
  const { QueryClient, QueryObserver } = await import("@tanstack/react-query");
  const { collectFallbackNotes, fallbackNotesOf } = await import("../src/verticals/finance/lib/fallbackNotes.ts");
  const qc = new QueryClient();
  const a = "12-09 涨停池:东财没取到,用的同花顺";
  qc.setQueryData(["view", "a"], { fallback_notes: [a, a] });
  qc.setQueryData(["view", "b"], { fallback_notes: ["12-09 炸板池:东财没取到,用的同花顺"] });
  qc.setQueryData(["view", "c"], { rows: [] });
  assert.equal(collectFallbackNotes(qc), "", "没有组件在用的不算");
  const unsubs = [["view", "a"], ["view", "c"]].map((key) => new QueryObserver(qc, { queryKey: key, enabled: false }).subscribe(() => {}));
  assert.equal(collectFallbackNotes(qc), a);
  unsubs.forEach((u) => u());
  assert.deepEqual(fallbackNotesOf({ fallback_notes: ["x", 1, ""] }), ["x"]);
  assert.deepEqual(fallbackNotesOf({ blocks: [{ title: "资金流", via_fallback: { note: "新浪口径" } }, { title: "行情" }] }), ["资金流：主来源没取到，用的备用来源（新浪口径）"], "页面查询的块换了备用来源也算");
  assert.deepEqual(fallbackNotesOf(null), []);
});
