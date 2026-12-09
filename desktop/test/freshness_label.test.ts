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
