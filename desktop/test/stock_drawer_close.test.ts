// 个股抽屉怎么关、图怎么秒出：点外面关（点别的股票是换只、点弹窗和 AI 侧栏不关、拖动不关）；服务端回旧的就很快再要一次。
import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer } from "./helpers/render.ts";

test("点抽屉外面关；点在抽屉里、点在会打开股票的东西或弹窗上、拖动了、这一下又打开了一只，都不关", async () => {
  await withRenderer(async (r) => {
    const { shouldCloseOnClick } = await r.load("/src/verticals/finance/components/StockDrawer.tsx");
    const base = { insideDrawer: false, keep: false, moved: 0, seqAtDown: 3, seqNow: 3 };
    assert.equal(shouldCloseOnClick(base), true, "点空白处关");
    assert.equal(shouldCloseOnClick({ ...base, insideDrawer: true }), false);
    assert.equal(shouldCloseOnClick({ ...base, keep: true }), false);
    assert.equal(shouldCloseOnClick({ ...base, moved: 20 }), false, "拖着选字不关");
    assert.equal(shouldCloseOnClick({ ...base, moved: 4 }), true, "手抖几像素照样算点");
    assert.equal(shouldCloseOnClick({ ...base, seqNow: 4 }), false, "这一下点击打开了另一只：换只，不关");
  });
});

test("不关抽屉的地方：股票行、股票名链接、AI 侧栏、弹窗、菜单都在名单里", async () => {
  await withRenderer(async (r) => {
    const { KEEP_OPEN } = await r.load("/src/verticals/finance/components/StockDrawer.tsx");
    for (const s of ["[data-stock-code]", "[data-stock-link]", "#ai-dock", "[data-overlay-open]", '[role="dialog"]', '[role="menu"]']) assert.ok(KEEP_OPEN.includes(s), s);
  });
});

test("服务端回的是旧的（stale）就 1.5 秒后再要、没补好越隔越久；新的按平常节奏", async () => {
  await withRenderer(async (r) => {
    const { minuteQuery, dailyQuery, minuteStreamId } = await r.load("/src/verticals/finance/lib/stockCharts.ts");
    const { noteStale } = await r.load("/src/verticals/finance/lib/query/cached.ts");
    const at = (data: unknown) => ({ queryHash: "poll-probe", state: { status: "success", data } });
    assert.equal(minuteStreamId("600000"), "stock_minute:600000");
    const live = minuteQuery("600000", true).refetchInterval;
    assert.equal(live(at({ stale: true })), 1_500);
    assert.equal(live(at({})), 30_000);
    assert.equal(minuteQuery("600000").refetchInterval(at({})), false);
    assert.equal(minuteQuery("600000", true, true).refetchInterval(at({})), 60_000, "有推送时轮询只当兜底");
    assert.equal(minuteQuery("600000", true, true).refetchInterval(at({ stale: true })), 1_500);
    assert.equal(dailyQuery("600000").refetchInterval(at({ stale: true })), 1_500);
    assert.equal(dailyQuery("600000").refetchInterval(at({})), false);
    const waits = Array.from({ length: 5 }, () => { noteStale("poll-probe", { stale: true }); return dailyQuery("600000").refetchInterval(at({ stale: true })); });
    assert.deepEqual(waits, [1_500, 3_000, 6_000, 12_000, 12_000]);
    noteStale("poll-probe", {});
  });
});

test("打开同一只、换一只都让打开计数加一；没开着时跟随不动", async () => {
  await withRenderer(async (r) => {
    const { useStockDrawer } = await r.load("/src/verticals/finance/lib/stockDrawer.ts");
    const s = useStockDrawer.getState();
    s.close();
    const n0 = useStockDrawer.getState().seq;
    s.follow("600000");
    assert.equal(useStockDrawer.getState().seq, n0, "关着时跟随不打开");
    s.open("600000");
    s.follow("000001");
    assert.equal(useStockDrawer.getState().seq, n0 + 2);
    assert.equal(useStockDrawer.getState().current?.symbol, "000001");
    s.close();
  });
});

test("脚注的「更新中」：服务端回的旧的，或记着的那份（一分钟前的）还在取新的", async () => {
  await withRenderer(async (r) => {
    const { updating } = await r.load("/src/verticals/finance/components/StockDrawerCharts.tsx");
    const now = 1_000_000_000;
    assert.equal(updating({ isFetching: false, dataUpdatedAt: now, data: { stale: true } }, now), true);
    assert.equal(updating({ isFetching: true, dataUpdatedAt: now - 120_000, data: {} }, now), true);
    assert.equal(updating({ isFetching: true, dataUpdatedAt: now - 5_000, data: {} }, now), false, "平常 30 秒一轮的刷新不闪「更新中」");
    assert.equal(updating({ isFetching: false, dataUpdatedAt: now - 120_000, data: {} }, now), false);
  });
});

test("所属题材：点进来带的、近期涨停时的、我的题材、题材全集合在一起，同名只留一条", async () => {
  await withRenderer(async (r) => {
    const { drawerThemes, THEMES_SHOWN } = await r.load("/src/verticals/finance/components/StockDrawerBody.tsx");
    const rows = drawerThemes({
      context: ["餐饮"], recent: ["中华老字号", "餐饮"], own: ["我的西安"],
      all: [{ name: "预制菜", level: 2, parent: "食品饮料" }, { name: "中华老字号", level: 2, parent: "商贸零售" }, { name: "社会服务", level: 1, parent: null }],
    });
    assert.deepEqual(rows, [
      { name: "餐饮", sub: "" }, { name: "中华老字号", sub: "近期涨停" }, { name: "我的西安", sub: "我的题材" },
      { name: "预制菜", sub: "食品饮料" }, { name: "社会服务", sub: "行业" },
    ]);
    assert.equal(THEMES_SHOWN, 10);
  });
});

test("悬停预取把档案和所属题材一起取上", async () => {
  await withRenderer(async (r) => {
    // 档案查询在统一查询层（stockQueries.ts）；stale 时隔多久再要和分时、日 K 同一套
    const { themesQuery, prefetchStockCharts } = await r.load("/src/verticals/finance/lib/stockCharts.ts");
    const { dossierQuery } = await r.load("/src/verticals/finance/lib/stockQueries.ts");
    assert.deepEqual(dossierQuery.options({ symbol: "600000" }).queryKey.slice(2, 5), ["dossier", "600000", "latest"]);
    const keys: string[] = [];
    prefetchStockCharts({ prefetchQuery: (o: { queryKey: unknown[] }) => { keys.push(String(o.queryKey[2])); return Promise.resolve(); } }, "600000");
    assert.deepEqual(keys.sort(), ["daily", "dossier", "minute", "themes"]);
    assert.deepEqual(themesQuery("600000").queryKey.slice(-2), ["themes", "600000"]);
  });
});

test("抽屉里的「游资怎么看」：没带日期和复盘当天都有，往日没有", () =>
  withRenderer(async (r) => {
    const { takesShown } = await r.load("/src/verticals/finance/components/StockDrawerBody.tsx");
    assert.equal(takesShown(undefined, "2026-12-17"), true);
    assert.equal(takesShown("2026-12-17", "2026-12-17"), true);
    assert.equal(takesShown("2026-12-16", "2026-12-17"), false);
  }));
