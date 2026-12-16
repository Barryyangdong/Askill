// 个股分时用了候补（腾讯没取到，用的东财）时，个股抽屉框下那行和个股页分时标题右边写明；平时只写几点更新；两家都没取到写原因。
import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";

const FETCHED = "2026-12-16T07:00:30.000Z";   // 北京 15:00
const minute = (over: Record<string, unknown> = {}) => ({
  symbol: "600519", date: "2026-12-16", prev_close: 1525, source: "腾讯分时", gaps: [], fetched_at: FETCHED,
  points: [{ time: "09:30", price: 1521.11, avg: 1521.11, main_net: 1e6 }, { time: "15:00", price: 1515.5, avg: 1514.92, main_net: -2e6 }],
  ...over,
});
const fallback = { source: "东财分时", fallback: "腾讯没取到，用的东财" };
const bothFailed = { source: null, date: null, prev_close: null, points: [], fetched_at: null, gaps: ["分时没取到（腾讯：拒绝访问（HTTP 502）；东财 push2：连不上）"] };
const q = (data: unknown) => ({ data, isPending: false, isError: false, error: null, refetch: async () => ({}), isFetching: false, dataUpdatedAt: Date.now() });

test("个股抽屉：平时框下只写几点更新，不写来源；腾讯没取到用了东财时写明", async () => {
  await withRenderer(async (r) => {
    const { DrawerMinute } = await r.load("/src/verticals/finance/components/StockDrawerCharts.tsx");
    const usual = textOf(r.html(DrawerMinute, { q: q(minute()), day: null, clock: null }));
    assert.match(usual, /2026-12-16 15:00 更新/);
    assert.match(usual, /虚线是昨收/);
    assert.doesNotMatch(usual, /腾讯|东财/, "平时不加来源标签");
    const em = textOf(r.html(DrawerMinute, { q: q(minute(fallback)), day: null, clock: null }));
    assert.match(em, /15:00 更新 · 腾讯没取到，用的东财/);
    // 盯盘回放：分时画到回放那一分钟，候补那句照写
    const replay = textOf(r.html(DrawerMinute, { q: q(minute(fallback)), day: "2026-12-16", clock: "10:00" }));
    assert.match(replay, /09:30 价 1521\.11/);
    assert.doesNotMatch(replay, /1515\.50/, "回放那一分钟之后的不画");
    assert.match(replay, /腾讯没取到，用的东财/);
  });
});

test("个股抽屉：两家都没取到写明每家的原因，不说成「不是那一天」", async () => {
  await withRenderer(async (r) => {
    const { DrawerMinute } = await r.load("/src/verticals/finance/components/StockDrawerCharts.tsx");
    for (const day of [null, "2026-12-15"]) {
      const text = textOf(r.html(DrawerMinute, { q: q(minute(bothFailed)), day, clock: null }));
      assert.match(text, /分时没取到（腾讯：拒绝访问（HTTP 502）；东财 push2：连不上）/);
      assert.doesNotMatch(text, /源站只给最近一个交易日|null|虚线是昨收/);
    }
  });
});

test("个股页分时：标题右边写几点更新，用了候补时接「腾讯没取到，用的东财」；缺的那样写在图下", async () => {
  await withRenderer(async (r) => {
    const { MinutePanel } = await r.load("/src/verticals/finance/stock/MinutePanel.tsx");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const render = (data: unknown) => {
      const client = r.queryClient();
      client.setQueryData(queryKeys.market.stock("minute", "600519"), data);
      return textOf(r.html(MinutePanel, { symbol: "600519", live: false }, { client }));
    };
    const usual = render(minute());
    assert.match(usual, /分时 2026-12-16 15:00 更新/);
    assert.doesNotMatch(usual, /腾讯|东财/);
    const em = render(minute({ ...fallback, gaps: ["主力净流入没取到（腾讯：拒绝访问（HTTP 502））；东财的主力口径和腾讯不一样，不拿来补"] }));
    assert.match(em, /15:00 更新 · 腾讯没取到，用的东财/);
    assert.match(em, /主力净流入没取到（腾讯：拒绝访问（HTTP 502））；东财的主力口径和腾讯不一样，不拿来补/);
    assert.match(render(minute(bothFailed)), /分时没取到（腾讯：拒绝访问（HTTP 502）；东财 push2：连不上）/);
  });
});
