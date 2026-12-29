import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";

test("题材消息只采信同日来源，盘后快讯不作收盘前线索", async () => {
  await withRenderer(async renderer => {
    const {themeArticles} = await renderer.load("/src/verticals/finance/shortline/ThemeNews.tsx");
    const day = "2026-11-20";
    const row = {field:"market_news_title", period:day, value:"半导体盘中消息", note:"time=2026-11-20 14:59:00;url=https://wallstreetcn.com/livenews/123"};
    const env = {evidence:[row, {...row,period:"2026-11-19"}, {...row,note:row.note.replace("14:59","15:01")}, {...row,note:row.note.replace(".com/",".com.invalid/")}]};
    assert.equal(themeArticles(env,day).length,1);
  });
});

test("成分股公告：四只一个请求；还在取的、没取到的分开写，不说成「没有相关消息」；点重试才让后台马上再取", async () => {
  await withRenderer(async renderer => {
    const { ThemeNews } = await renderer.load("/src/verticals/finance/shortline/ThemeNews.tsx");
    const { dayNoticesQuery } = await renderer.load("/src/verticals/finance/lib/dayNotices.ts");
    const { queryKeys } = await renderer.load("/src/verticals/finance/lib/query/keys.ts");
    const { backend } = await renderer.load("/src/verticals/finance/lib/backend.ts");
    const { MemoryRouter } = await renderer.load("react-router-dom");
    const day = "2026-12-28";
    const members = [{code:"600519",name:"贵州茅台"},{code:"000001",name:"平安银行"},{code:"603986",name:"兆易创新"},{code:"002058",name:"紫竹高科"},{code:"300750",name:"宁德时代"}];
    const codes = ["000001","002058","600519","603986"];
    const calls: unknown[][] = [];
    backend.dayNotices = async (...args: unknown[]) => { calls.push(args.slice(0, 3)); return { day, items: {}, pending: codes, missing: [], stale: true }; };
    await dayNoticesQuery.read({ day, codes });
    await dayNoticesQuery.read({ day, codes }, true);
    assert.deepEqual(calls, [[day, codes, false], [day, codes, true]]);

    const text = (notices: object, news: object[] = []) => {
      const client = renderer.queryClient();
      client.setQueryData(queryKeys.market.theme("news", day), news);
      client.setQueryData(dayNoticesQuery.key({ day, codes }), { day, items: {}, pending: [], missing: [], ...notices });
      try { return textOf(renderer.html(() => createElement(MemoryRouter, {}, createElement(ThemeNews, { day, name: "存储", members })), {}, { client })); }
      finally { client.clear(); }
    };
    const some = text({ items: { "600519": [{ title: "分红公告", url: "https://static.cninfo.com.cn/a.PDF" }], "000001": [] }, pending: ["603986"], missing: ["002058"], stale: true });
    assert.match(some, /分红公告 巨潮资讯 · 2026-12-28 · 贵州茅台/);
    assert.match(some, /兆易创新的公告正在取，取到就补上。/);
    assert.match(some, /未取得：紫竹高科 重试/);
    assert.match(some, /查看更多成分股公告（已选 4 \/ 5）/);
    assert.doesNotMatch(text({ pending: codes, stale: true }), /未匹配到/, "还没到手不说成没有");
    const none = text({ items: Object.fromEntries(codes.map(c => [c, []])), archive_final: true });
    assert.match(none, /已读取的记录中未匹配到相关消息。/);
    assert.doesNotMatch(none, /正在取|未取得/);
  });
});

test("题材日线：一批股票只发一个请求；没取到的记空，还在取的过几秒再要；定稿的不再取", async () => {
  await withRenderer(async renderer => {
    const { barsQuery, themePriceMetrics } = await renderer.load("/src/verticals/finance/shortline/ThemePriceChart.tsx");
    const { backend } = await renderer.load("/src/verticals/finance/lib/backend.ts");
    const { serverStale } = await renderer.load("/src/verticals/finance/lib/query/cached.ts");
    const days = Array.from({length: 21}, (_, i) => [new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), 10, 12, 9, i === 20 ? 12 : 10]);
    const day = days.at(-1)![0] as string;
    const symbols = ["sh000001", "sz000001", "sz000002", "sz000003"];
    const calls: unknown[][] = [];
    const base = { day, bars: { sh000001: days, sz000001: days.filter((_, i) => i !== 10) }, fetched_at: null };
    let reply: Record<string, unknown> = { ...base, pending: ["sz000002"], missing: ["sz000003"], stale: true };
    backend.themeBars = async (...args: unknown[]) => { calls.push(args.slice(0, 2)); return reply; };
    const first = await barsQuery.read({ day, symbols });
    assert.deepEqual(calls, [[day, symbols]], "四只一个请求");
    assert.deepEqual(first.rows.sz000003, [], "没取到的是空，图上写暂无可核验");
    assert.equal(first.rows.sz000002, undefined, "还在取的不当成没有");
    assert.equal(serverStale(first), true, "带着标记，查询层会自动再要一次");
    const metrics = themePriceMetrics(first.rows.sz000001, first.rows.sh000001);
    assert.equal(metrics.close, 12);
    assert.ok(Math.abs(metrics.change - 20) < 1e-8);
    assert.equal(metrics.return10, null);
    assert.ok(Math.abs(metrics.return20 - 20) < 1e-8);
    reply = { ...base, pending: [], missing: [], archive_final: true };
    await barsQuery.read({ day, symbols });
    assert.equal(calls.length, 2, "旧的那份不算新鲜，再要一次");
    await barsQuery.read({ day, symbols });
    assert.equal(calls.length, 2, "定稿的不再取");
  });
});

test("题材走势：还在取时照样画已有的，写「读取中」；上一次的内容先摆出来", async () => {
  await withRenderer(async renderer => {
    const { ThemePriceChart, barsQuery } = await renderer.load("/src/verticals/finance/shortline/ThemePriceChart.tsx");
    const day = "2026-10-21", symbols = ["sh000001", "sz000001"];
    const props = { day, name: "半导体", members: [{ code: "000001", name: "平安银行" }] };
    assert.match(renderer.html(ThemePriceChart, props), /正在读取历史行情/);
    const client = renderer.queryClient();
    const bar = { date: day, open: 10, high: 12, low: 9, close: 11 };
    client.setQueryData(barsQuery.key({ day, symbols }), { rows: { sh000001: [bar], sz000001: [bar] }, pending: [], missing: [] });
    const html = renderer.html(ThemePriceChart, props, { client });
    assert.match(html, /覆盖 1\/1 只/);
    assert.doesNotMatch(html, /正在读取/);
  });
});
