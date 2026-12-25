// 复盘总览里严重异动三格：涨跌幅、停牌、没取到时各写什么。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";

const DAY = "2026-12-21";
const NOT_KEPT = "这一天的接近度名单没有存下，东财只给最近一个交易日的";
const data = {
  date: DAY,
  blocks: {
    near: null,
    disclosures: [{ code: "002630", name: "公告股", market: "SZ", title: "严重异常波动公告", pct: null }],
    monitor: [
      { code: "605255", name: "监控股", market: "SH", start: "2026-12-15", end: "2026-12-28", pct: -9.99 },
      { code: "603360", name: "停牌股", market: "SH", start: "2026-12-15", end: "2026-12-28", pct: null, suspended: true },
      { code: "688130", name: "缺数股", market: "SH", start: "2026-12-15", end: "2026-12-29", pct: null },
    ],
  },
  gaps: { near: NOT_KEPT },
};

async function tile(r: Renderer, kind: string, value: unknown, pending = false) {
  const { alertLens } = await r.load("/src/verticals/finance/atlas/ReviewAtlas.tsx");
  const { Atlas } = await r.load("/src/verticals/finance/atlas/Atlas.tsx");
  const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
  const market = { day: DAY, stamp: DAY, metrics: [], topics: [], panels: [alertLens("异动", kind, DAY, value, pending)] };
  const html = r.html(() => h(AiPageProvider, {}, h(Atlas, { market, active: true, focus: null, onFocus() {} })), {});
  return textOf(html.slice(html.indexOf("am-body"), html.indexOf("am-foot")));
}

test("往日的异动三格：有涨跌幅写涨跌幅，停牌写停牌，没取到的写监控期或公告，不留一排「—」", async () => {
  await withRenderer(async (r) => {
    const monitor = await tile(r, "monitor", data);
    assert.match(monitor, /监控股\s+-9\.99%/);
    assert.match(monitor, /停牌股\s+停牌/);
    assert.match(monitor, /缺数股\s+监控至 12-29/);
    assert.doesNotMatch(monitor, /—/);
    assert.match(await tile(r, "disclosures", data), /公告股\s+严重异常波动公告\s+已公告/);
  });
});

test("信息流里的异动名单：停牌的写「停牌」，有涨跌幅的写涨跌幅，没取到涨跌幅的不编一个数", async () => {
  await withRenderer(async (r) => {
    const { AlertList } = await r.load("/src/verticals/finance/components/ReviewAbnormalAlerts.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = r.html(() => h(MemoryRouter, {}, h(AlertList, { kind: "monitor", rows: data.blocks.monitor, loading: false, filtered: false })), {});
    const text = textOf(html);
    assert.match(text, /3 只/);
    assert.match(text, /监控股\s*605255\s*-9\.99%/);
    assert.match(text, /停牌股\s*603360\s*停牌/);
    assert.match(text, /缺数股\s*688130\s*监控期 2026-12-15 — 2026-12-29/, "没有涨跌幅：代码后面直接是监控期");
    assert.doesNotMatch(text, /0\.00%|NaN/);
  });
});

test("那天的名单没存下就照实说；没取到、正在取、当日无记录各写各的", async () => {
  await withRenderer(async (r) => {
    assert.match(await tile(r, "near", data), new RegExp(NOT_KEPT));
    assert.match(await tile(r, "near", undefined, true), /正在取数/);
    assert.match(await tile(r, "near", undefined), /严重异动这次没取到/);
    assert.match(await tile(r, "near", { ...data, blocks: { ...data.blocks, near: [] } }), /当日无记录/);
    // 手里还是前一个复盘日的那份：不拿来冒充这一天
    assert.doesNotMatch(await tile(r, "monitor", { ...data, date: "2026-12-18" }, true), /监控股/);
  });
});
