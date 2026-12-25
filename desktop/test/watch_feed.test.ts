import assert from "node:assert/strict";
import test from "node:test";

import { api, ApiError } from "../src/verticals/finance/lib/api.ts";
import { backend, type FetchResult } from "../src/verticals/finance/lib/backend.ts";
import { loadStockFeed } from "../src/verticals/finance/lib/watchFeed.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

test("我的票：一批股票只发一个请求；没取到、还在取的分开列；全部没取到当错误（审计 C8）", async () => {
  const original = backend.stockFeed;
  const calls: unknown[][] = [];
  const row = (title: string, date: string) => ({ field: "announcement_title", value: title, period: date, record_key: title, note: "type=业绩; url=https://static.cninfo.com.cn/a.pdf" });
  let reply: unknown = { kind: "filings", names: { "600000": "浦发银行" }, stale: true, pending: ["600002"], failed: [{ code: "600003", reason: "超时" }],
    items: { "600000": { fetched_at: "", evidence: [row("浦发银行：旧公告", "2026-12-01")] }, "600001": { fetched_at: "", evidence: [row("新公告", "2026-12-08")] }, "600004": { fetched_at: "", evidence: [] } } };
  backend.stockFeed = (async (...args: unknown[]) => { calls.push(args.slice(0, 3)); return reply; }) as typeof backend.stockFeed;
  const codes = ["600000", "600001", "600002", "600003", "600004"];
  try {
    const feed = await loadStockFeed("filings", codes, false);
    assert.deepEqual(calls, [["filings", codes, false]]);
    assert.deepEqual(feed.rows.map((r) => [r.code, r.name, r.title, r.url]), [["600001", "600001", "新公告", "https://static.cninfo.com.cn/a.pdf"], ["600000", "浦发银行", "旧公告", "https://static.cninfo.com.cn/a.pdf"]], "新的在前、去掉公司名前缀");
    assert.deepEqual([feed.failed, feed.pending], [["600003"], ["600002"]]);
    assert.equal((feed as { stale?: boolean }).stale, true, "还在补的带着标记，页面过几秒再要");
    reply = { kind: "news", names: {}, items: {}, pending: [], failed: [{ code: "600000", reason: "超时" }, { code: "600001", reason: "超时" }] };
    await assert.rejects(loadStockFeed("news", codes.slice(0, 2), false), { message: "关注的 2 只股票的新闻都没取到（超时）" });
  } finally { backend.stockFeed = original; }
});

test("我的票页面：没取到的、正在取的各写各的，只有真取到空才写「近期暂无」", async () => {
  await withRenderer(async (r) => {
    const { MyStocksNews } = await r.load("/src/verticals/finance/news/MyStocksNews.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const { createElement } = await import("react");
    const show = (data: unknown) => {
      const client = r.queryClient();
      client.setQueryData(["own", "my-stocks-news", "filings", "600000"], data);
      const Page = () => createElement(MemoryRouter, null, createElement(MyStocksNews, { kind: "filings", focused: "600000", onKind: () => {} }));
      return textOf(r.html(Page, {}, { client }));
    };
    assert.match(show({ rows: [], failed: [], pending: [] }), /近期暂无公告/);
    const waiting = show({ rows: [], failed: [], pending: ["600000"], stale: true });
    assert.match(waiting, /正在汇总公告/);
    assert.doesNotMatch(waiting, /近期暂无/);
    const mixed = show({ rows: [{ code: "600000", name: "浦发银行", when: "2026-12-08", title: "年度业绩预告", cat: "业绩" }], failed: ["600003"], pending: ["600002"], stale: true });
    assert.match(mixed, /另有 1 只这次没取到公告：600003/);
    assert.match(mixed, /还有 1 只正在取公告：600002/);
  });
});

test("🔴 产业资讯：来源故障在**成功返回的信封**里（extra.failures）——全部挂了算没取到，部分挂了记个数（审计第二轮 C8）", async () => {
  const original = backend.fetch;
  const fail = [{ source: "a", error: "timeout" }, { source: "b", error: "502" }];
  const item = { id: "ev-1", field: "news_title", value: "标题", unit: "text", period: "2026-10-09", note: "source=a;link=https://x/1", record_key: "x1" };
  const okCount = (n: number) => ({ id: "ev-ok", field: "rss_sources_ok", value: n, unit: "个", period: "2026-10-09" });
  backend.fetch = async (_e, opts) => {
    const ind = (opts as { args: { industry: string } }).args.industry;
    const extra = ind === "ai" ? { industries: [{ key: "ai", name: "AI" }, { key: "chip", name: "芯片" }, { key: "ev", name: "新能源车" }], failures: fail } : ind === "chip" ? { failures: fail } : { failures: [] };
    const evidence = ind === "ai" ? [okCount(0)] : ind === "chip" ? [okCount(1), item] : [okCount(2)];
    return { cached: false, fetched_at: "2026-10-09T00:00:00Z", envelope: { evidence, errors: [], extra } } as unknown as FetchResult;
  };
  try {
    const [ai, chip, ev] = (await Promise.all(["ai", "chip", "ev"].map((k) => api.radarIndustry(k)))).map((x) => x.industry);
    assert.match(ai!.error ?? "", /2 个来源都没取到（timeout）/, "全部来源都挂了：当没取到，不是「暂无更新」");
    assert.equal(chip!.error, undefined);
    assert.equal(chip!.failedSources, 2, "部分挂了：有条目，另记几个来源没取到");
    assert.equal(ev!.error, undefined, "来源都通、真没有条目：照常「暂无更新」");
    assert.equal(ev!.failedSources, undefined);
  } finally { backend.fetch = original; }
});

test("海外产业线索：只取当前行业；行业取失败报错，不显示成「暂无更新」", async () => {
  const original = backend.fetch;
  backend.fetch = async (_endpoint, opts) => {
    const ind = (opts as { args: { industry: string } }).args.industry;
    if (ind === "chip") throw new ApiError("RSS 超时", 504);
    return { cached: false, fetched_at: "2026-10-09T00:00:00Z", envelope: {
      evidence: [], errors: [], extra: ind === "ai" ? { industries: [{ key: "ai", name: "AI" }, { key: "chip", name: "芯片" }, { key: "ev", name: "新能源车" }] } : {},
    } } as unknown as FetchResult;
  };
  try {
    const ai = await api.radarIndustry("ai");
    assert.deepEqual([ai.industry.key, ai.industry.name, ai.industry.total, ai.industry.error ?? null], ["ai", "AI", 0, null]);
    assert.deepEqual(ai.list.map((x) => x.key), ["ai", "chip", "ev"], "能切的行业名单来自取数层");
    await assert.rejects(api.radarIndustry("chip"), /RSS 超时/, "整个行业没取到：报错给页面，不显示成「暂无更新」");
  } finally { backend.fetch = original; }
});
