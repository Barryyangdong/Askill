// 复盘、盯盘、题材、统计、资讯几页的取数改造：有缓存时首帧就有数、不出「加载中」；复盘日先用本机日历估，各查询同时发出；
// 有现成数据的面板不等滚到附近；预取函数把公开读数放进同一份缓存。往查询客户端里放好数据再渲染，断言用户看得到的内容。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ComponentType } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";

const F = "/src/verticals/finance";
type Client = ReturnType<Renderer["queryClient"]> & {
  getQueryCache(): { findAll(filters?: { queryKey?: readonly unknown[] }): { queryKey: readonly unknown[]; options: { enabled?: unknown } }[] };
};
/** 包上路由和 AI 页面上下文（和组件同一份模块实例，经 vite 加载）再渲染 */
async function htmlOf(r: Renderer, C: ComponentType<any>, props: object, client?: Client) {
  const { MemoryRouter } = await r.load("react-router-dom");
  const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
  return r.html(() => createElement(MemoryRouter, null, createElement(AiPageProvider, null, createElement(C, props))), {}, client ? { client } : undefined);
}
const routed = async (r: Renderer, C: ComponentType<any>, props: object, client?: Client) => textOf(await htmlOf(r, C, props, client));

/** 交易日历：最近交易日是 11-20（早于今天，所以「最近已收盘」就是它，和此刻几点无关） */
const CALENDAR = { tradingDates: ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20"], latest: "2026-11-20", verifiedFrom: "2026-11-16", phase: null };

test("复盘日的本机估计：日历核对过才给；跟着最新 = 最近已收盘的交易日；钉的日子是核对过的交易日才给", async () => {
  await withRenderer(async r => {
    const { reviewDayGuess } = await r.load(`${F}/lib/tradingDay.ts`);
    const ready = { calendar: CALENDAR, calendarState: "ready" };
    assert.equal(reviewDayGuess(undefined, ready), "2026-11-20");
    assert.equal(reviewDayGuess("2026-11-18", ready), "2026-11-18");
    assert.equal(reviewDayGuess("2026-11-15", ready), null, "周末：交给后端说清楚");
    assert.equal(reviewDayGuess("2026-11-21", ready), null, "还没到");
    assert.equal(reviewDayGuess(undefined, { calendar: CALENDAR, calendarState: "loading" }), null, "日历没核对：照旧等页头");
    // 今天是交易日：盘中看上一交易日，收盘后看今天（和后端 session.ts 同一口径）
    const today = { calendar: { tradingDates: ["2026-12-08", "2026-12-09"], latest: "2026-12-09", verifiedFrom: "2026-12-08", phase: null }, calendarState: "ready" };
    assert.equal(reviewDayGuess(undefined, today, new Date("2026-12-09T02:00:00Z")), "2026-12-08", "10:00 盘中");
    assert.equal(reviewDayGuess(undefined, today, new Date("2026-12-09T08:00:00Z")), "2026-12-09", "16:00 收盘后");
  });
});

test("复盘不等页头：日历核对过时，页头、今日情绪四块和排题材线的前四天名单在同一次渲染里一起发出", async () => {
  await withRenderer(async r => {
    const { useTradingDayStore } = await r.load(`${F}/lib/tradingDay.ts`);
    const { useReviewDay } = await r.load(`${F}/shortline/useReviewDay.ts`);
    useTradingDayStore.setState({ calendar: CALENDAR, calendarState: "ready" });
    const View = () => { const { day } = useReviewDay({ date: undefined, blocks: true }); return createElement("p", null, `复盘日 ${day ?? "未定"}`); };
    const client = r.queryClient() as Client;
    assert.equal(textOf(r.html(View, {}, { client })), "复盘日 2026-11-20", "页头还没回来就有复盘日");
    const pages = client.getQueryCache().findAll({ queryKey: ["mkt", "shortline-page"] });
    const live = pages.filter(q => q.options.enabled !== false).map(q => `${q.queryKey[2]}:${q.queryKey[4] ?? "默认"}`).sort();
    assert.deepEqual(live, ["shortline:默认", "shortline_cycle:2026-11-20", "shortline_facts:2026-11-20", "shortline_ladder:2026-11-20", "shortline_themes:2026-11-20"]);
    const lineDays = (c: Client) => c.getQueryCache().findAll({ queryKey: ["mkt", "theme", "line-day"] }).map(q => q.queryKey[3]).sort();
    assert.deepEqual(lineDays(client), ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19"], "主线按题材线数，要看近五日的名单");
    // 日历没核对：只发页头，其余等页头定日子
    useTradingDayStore.setState({ calendarState: "failed" });
    const cold = r.queryClient() as Client;
    assert.equal(textOf(r.html(View, {}, { client: cold })), "复盘日 未定");
    assert.deepEqual(cold.getQueryCache().findAll({ queryKey: ["mkt", "shortline-page"] }).filter(q => q.options.enabled !== false).map(q => q.queryKey[2]), ["shortline"]);
    assert.deepEqual(lineDays(cold), []);
  });
});

test("历史与统计：四章进页就同时取，不等滚到附近", async () => {
  await withRenderer(async r => {
    const { StatsFeed } = await r.load(`${F}/shortline/StatsFeed.tsx`);
    const client = r.queryClient() as Client;
    await routed(r, StatsFeed, { day: "2026-11-20", chapter: "weekly" }, client);
    const views = client.getQueryCache().findAll({ queryKey: ["mkt", "view"] }).filter(q => q.options.enabled !== false).map(q => q.queryKey[2]).sort();
    assert.deepEqual(views, ["shortline_history", "shortline_samples", "shortline_structure", "shortline_weekly"]);
  });
});

test("预取：进复盘时空闲里取统计、题材的公开读数；复盘、资讯也各有一个预取函数，都放进页面用的同一份缓存", async () => {
  await withRenderer(async r => {
    const { prefetchStats } = await r.load(`${F}/shortline/StatsFeed.tsx`);
    const { prefetchThemes } = await r.load(`${F}/shortline/ThemeWorkspace.tsx`);
    const { prefetchReview } = await r.load(`${F}/pages/Shortline.tsx`);
    const { prefetchIntel } = await r.load(`${F}/pages/Intel.tsx`);
    const { useTradingDayStore } = await r.load(`${F}/lib/tradingDay.ts`);
    useTradingDayStore.setState({ calendar: CALENDAR, calendarState: "ready" });
    const keys = (fn: (c: Client) => void) => {
      const client = r.queryClient() as Client;
      fn(client);
      return client.getQueryCache().findAll({ queryKey: ["mkt"] }).map(q => q.queryKey.slice(1, 4).map(String).join(":")).sort();
    };
    assert.deepEqual(keys(c => prefetchStats(c, "2026-11-20")), ["view:shortline_history:2026-11-20", "view:shortline_samples:2026-11-20", "view:shortline_weekly:2026-11-20"],
      "结构变化带着自己登记的事件，不预取");
    assert.deepEqual(keys(c => prefetchStats(c)), keys(c => prefetchStats(c, "2026-11-20")), "不给日子就用本机日历估的复盘日");
    const ready = ["panel:sentiment-rhythm:2026-11-20", "shortline-page:shortline_ladder:ladder"];
    const lineDays = ["theme:line-day:2026-11-16", "theme:line-day:2026-11-17", "theme:line-day:2026-11-18", "theme:line-day:2026-11-19"];
    assert.deepEqual(keys(c => prefetchThemes(c, "2026-11-20")), [...ready, ...lineDays].sort(), "近五日每天的名单都备好");
    assert.deepEqual(keys(c => prefetchThemes(c, "2026-11-18")), ["panel:sentiment-rhythm:2026-11-18", "shortline-page:shortline_ladder:ladder", "shortline-page:shortline_rotation:rotation",
      "theme:line-day:2026-11-12", "theme:line-day:2026-11-13", "theme:line-day:2026-11-16", "theme:line-day:2026-11-17"], "更早的日子日历数不准：问后端这几天是哪几天，同时先按工作日把名单要上，不多等一趟");
    const { weekdayWindow } = await r.load(`${F}/shortline/themeLineData.ts`);
    assert.deepEqual(weekdayWindow("2026-12-22", 5), ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22"]);
    const review = keys(c => prefetchReview(c));
    for (const k of ["shortline-page:shortline:emotion", "shortline-page:shortline_facts:facts", "page:review_limits:close", "panel:sentiment-rhythm:2026-11-20", ...lineDays]) assert.ok(review.includes(k), k);
    const intel = keys(c => prefetchIntel(c));
    assert.ok(intel.some(k => k.startsWith("panel:news-desk:")) && intel.includes("panel:cctv-news") && intel.includes("panel:wscn-overseas") && intel.includes("panel:macro-probability"));
    // 日历没核对：只预取不带日子的
    useTradingDayStore.setState({ calendarState: "failed" });
    assert.deepEqual(keys(c => prefetchStats(c)), []);
  });
});

test("信息流：有现成数据的面板直接画（不等滚到附近），没有的照旧按需", async () => {
  await withRenderer(async r => {
    const { panelsLocal } = await r.load(`${F}/review/panels.tsx`);
    const { rhythmQuery } = await r.load(`${F}/components/ReviewSentimentRhythm.tsx`);
    const { queryClient } = await r.load(`${F}/lib/query/client.ts`);
    const day = "2026-11-20";
    const loading = { state: "loading" };
    const done = { state: "done", status: "ok", result: {}, why: "", settled: true, cached: false, fetched_at: null };
    const panels = { emotion: loading, facts: loading, themes: loading, firstboard: loading, cycle: loading, ladder: loading };
    const input = (p = panels) => ({ data: { day, R: {}, ovDone: false, indicatorsDone: false, fundsDone: false, global: { done: false } }, today: { day, panels: p } });
    assert.equal(panelsLocal(["rhythm"], input()), false, "情绪节奏本机没有：滚到附近再取");
    queryClient.setQueryData(rhythmQuery.key(day), { date: day, series: [] });
    assert.equal(panelsLocal(["rhythm"], input()), true, "内存缓存里有：直接画");
    assert.equal(panelsLocal(["feedback", "lossEffect"], input()), false);
    assert.equal(panelsLocal(["feedback", "lossEffect"], input({ ...panels, facts: done })), true, "盘面事实回来了：这两块直接画");
    assert.equal(panelsLocal([], input()), false);
    queryClient.clear();
  });
});

test("市场复盘页头只说明一次复盘日，盘前不挂盘中条，异常原因与手选历史日各归其位", async () => {
  await withRenderer(async r => {
    const { Shortline } = await r.load(`${F}/pages/Shortline.tsx`);
    const { shortlinePageQuery } = await r.load(`${F}/shortline/api.ts`);
    const { livePulseQuery } = await r.load(`${F}/review/feed/LivePulse.tsx`);
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const prev = "2026-11-20", today = "2026-11-23";
    const pre = { review_date: prev, last_trading_day: today, previous_trading_day: prev, session_phase: "pre_open",
      is_today_trading_day: true, review_reason: "今天还没收盘,显示上一个交易日" };
    const render = (context: object, date?: string, settled = true) => {
      const client = r.queryClient() as Client;
      const day = date ?? (context as typeof pre).review_date;
      const block = { id: "emotion", status: "ok", envelope: { extra: { result: { date: day, settled } } } };
      client.setQueryData(shortlinePageQuery.key({ query: "shortline", ids: ["emotion"], date }), { context, blocks: [block] });
      const url = "/shortline?mode=intraday" + (date ? "&date=" + date : "");
      const html = r.html(() => createElement(MemoryRouter, { initialEntries: [url] },
        createElement(AiPageProvider, null, createElement(Shortline))), {}, { client });
      const text = textOf(html);
      // 页头那一条到「当日一句话」为止
      const heading = textOf(html.match(/<div class="feed-hero-top">([\s\S]*?)<p class="day-line"/)?.[1] ?? "");
      return { text, heading, pulse: client.getQueryCache().findAll({ queryKey: livePulseQuery.key() }).length };
    };
    const first = render(pre);
    assert.match(first.heading, /2026-11-20.*收盘定稿.*盘前.*上一交易日/);
    assert.equal(first.pulse, 0);
    // 标题下面常显一句话的位置（这里没喂读数，写的是空态），不再有要点开的「收盘摘要」
    assert.match(first.text, /正在取数…|这一天还没有可以连成一句话的读数/);
    assert.doesNotMatch(first.text, /收盘摘要/);
    assert.doesNotMatch(first.text, /今天还没收盘|未在交易时段|盘面按收盘口径复盘|没有盘中读数/);
    const live = render({ ...pre, session_phase: "trading", intraday: true });
    assert.equal(live.pulse, 1);
    assert.match(live.heading, /今日未收盘，显示上一交易日/);
    const pinned = render(pre, "2026-11-18");
    assert.match(pinned.heading, /2026-11-18/);
    assert.doesNotMatch(pinned.heading, /盘前|上一交易日|实时/);
    assert.equal(pinned.pulse, 0);
    const unknown = render({ ...pre, session_phase: "unknown", review_reason: "时段无法核实，保守显示上一交易日" });
    assert.match(unknown.heading, /时段无法核实，保守显示上一交易日/);
    assert.equal(unknown.pulse, 0);
    const close = render({ ...pre, session_phase: "post_close", review_date: today, review_reason: "今天已收盘,显示今天" }, undefined, false);
    assert.match(close.heading, /2026-11-23.*尚未定稿/);
    assert.doesNotMatch(close.text, /今天已收盘|收盘定稿/);
  });
});

test("复盘盘中条只显示当前交易日读数，休市不重复说明，异常显示原因", async () => {
  await withRenderer(async r => {
    const { LivePulse, livePulseQuery } = await r.load(`${F}/review/feed/LivePulse.tsx`);
    const props = { today: "2026-11-23", onClose: () => {} };
    assert.ok((await htmlOf(r, LivePulse, props)).includes("盘中读数还在取"));
    const client = r.queryClient() as Client;
    const render = (context: object, blocks: object[] = []) => {
      client.setQueryData(livePulseQuery.key(), { query: "review_pulse", context, blocks, oldest_fetched_at: null });
      return routed(r, LivePulse, props, client);
    };
    assert.equal(await render({ live: false }), "");
    assert.match(await render({ error: "交易日历没有响应" }), /交易日历没有响应/);
    const context = { live: true, review_date: props.today };
    const blocks = [{ id: "sentiment", status: "ok", envelope: { evidence: [{ field: "limit_up_count", value: 31 }] } }];
    assert.match(await render(context, blocks), /今日盘中.*涨停 31.*去盯盘.*切到收盘/);
    const stale = await render({ ...context, review_date: "2026-11-20" }, blocks);
    assert.match(stale, /无法核对盘中行情日期/);
    assert.doesNotMatch(stale, /涨停 31/);
    assert.match(await render(context, [{ id: "sentiment", status: "failed", error: "行情暂时不可用" }]), /行情暂时不可用/);
  });
});

const DESK = {
  day: "2026-12-09", today: "2026-12-09", updated_at: null, coverage_from: null, sources_ok: ["财联社"], failures: [], hot_themes: [], notes: [],
  items: [{ id: "1", source: "财联社", also: [], time: "2026-12-09 10:01:00", title: "某公司签下大单", content: "", url: "", important: false, themes: [], stocks: [] }],
};

test("快讯：记住的 / 缓存里的快讯首帧就有，不出「正在取快讯」；消息解读的旧版本也直接摆出来", async () => {
  await withRenderer(async r => {
    const { NewsFlash } = await r.load(`${F}/news/NewsFlash.tsx`);
    const { newsDeskQuery, digestsKey, holdingCodesQuery } = await r.load(`${F}/news/queries.ts`);
    assert.match(await routed(r, NewsFlash, { day: "2026-12-09", isToday: true }), /正在取快讯/);
    const client = r.queryClient() as Client;
    client.setQueryData(newsDeskQuery.key("2026-12-09"), DESK);
    client.setQueryData(digestsKey("2026-12-09"), [{ id: "v1", at: "2026-12-09T02:00:00Z", day: "2026-12-09", window: "all", window_label: "收盘到现在", brain: "模型", prompt_ref: "", attempts: 1,
      bullets: [{ text: "订单类消息集中", cites: [1] }], pack: [{ n: 1, time: "2026-12-09 10:01:00", source: "财联社", title: "某公司签下大单", url: "" }] }]);
    const text = await routed(r, NewsFlash, { day: "2026-12-09", isToday: true }, client);
    assert.match(text, /某公司签下大单/);
    assert.match(text, /订单类消息集中/);
    assert.doesNotMatch(text, /正在取快讯/);
    // 持仓代码在 own 前缀下（只在内存，不进浏览器存储）
    assert.equal(holdingCodesQuery.queryKey[0], "own");
    assert.equal(newsDeskQuery.key("2026-12-09")[0], "mkt");
  });
});

test("政策与外围：三份公开读数有缓存时首帧就有，不出「正在取…」", async () => {
  await withRenderer(async r => {
    const { OutsidePanel, cctvQuery, wscnQuery, macroQuery } = await r.load(`${F}/news/OutsidePanel.tsx`);
    assert.match(await routed(r, OutsidePanel, { today: "2026-12-09" }), /正在取…/);
    const client = r.queryClient() as Client;
    client.setQueryData(cctvQuery.key(), { day: "2026-12-08", lines: [{ time: "", title: "联播头条一则", url: "", important: false }] });
    client.setQueryData(wscnQuery.key(), [{ time: "2026-12-09 07:00", title: "隔夜美股收涨", url: "", important: false }]);
    client.setQueryData(macroQuery.key(), { items: [], how_to_read: [], updated: "", partial: false });
    const text = await routed(r, OutsidePanel, { today: "2026-12-09" }, client);
    assert.match(text, /联播头条一则/);
    assert.match(text, /07:00\s*隔夜美股收涨/, "当天的只写几点几分");
    assert.doesNotMatch(text, /12-09 07:00/);
    assert.doesNotMatch(text, /正在取…/);
  });
});

test("我的票：自选和持仓的公告缓存在 own 键下（只在内存），切回来首帧就有", async () => {
  await withRenderer(async r => {
    const { MyStocksNews } = await r.load(`${F}/news/MyStocksNews.tsx`);
    assert.match(await routed(r, MyStocksNews, { kind: "filings", focused: "600000", onKind: () => {} }), /正在汇总公告/);
    const client = r.queryClient() as Client;
    client.setQueryData(["own", "my-stocks-news", "filings", "600000"], { rows: [{ code: "600000", name: "浦发银行", when: "2026-12-08", title: "年度业绩预告", cat: "业绩" }], failed: [] });
    const text = await routed(r, MyStocksNews, { kind: "filings", focused: "600000", onKind: () => {} }, client);
    assert.match(text, /年度业绩预告/);
    assert.doesNotMatch(text, /正在汇总/);
  });
});

test("我的票：自选和持仓都空着时当场就能加自选；持仓还没读到时不先说一只都没有", async () => {
  await withRenderer(async r => {
    const { MyStocksNews } = await r.load(`${F}/news/MyStocksNews.tsx`);
    const { holdingCodesQuery } = await r.load(`${F}/news/queries.ts`);
    const props = { kind: "filings", onKind: () => {} };
    const waiting = await routed(r, MyStocksNews, props);
    assert.match(waiting, /正在汇总公告/);
    assert.doesNotMatch(waiting, /加几只你在看的票/);
    const client = r.queryClient() as Client;
    client.setQueryData(holdingCodesQuery.queryKey, []);
    assert.match(await routed(r, MyStocksNews, props, client), /加几只你在看的票，它们最近的公告和新闻会按时间排在这里。/);
    const html = await htmlOf(r, MyStocksNews, props, client);
    assert.match(html, /aria-label="搜一只加进自选"/);
    assert.doesNotMatch(html, /正在汇总|合并后 0 只/, "一只都没有时不摆空的列表");
  });
});

test("后台监测、行情覆盖：状态缓存在同一份查询里，再打开首帧就有", async () => {
  await withRenderer(async r => {
    const { MonitorStatus, monitorKey } = await r.load(`${F}/components/MonitorStatus.tsx`);
    const { MarketCoverage, marketScanKey } = await r.load(`${F}/components/MarketCoverage.tsx`);
    assert.match(await routed(r, MonitorStatus, {}), /正在读取状态/);
    assert.match(await routed(r, MarketCoverage, {}), /正在读取覆盖状态/);
    const client = r.queryClient() as Client;
    client.setQueryData(monitorKey, { enabled: true, running: true, last_at: null, started_at: "", error: null, interval_ms: 5000, interruptions: 0 });
    client.setQueryData(marketScanKey(""), { running: false, error: null, completed_at: null, duration_ms: null, cycle: 1, repaired: 0, source: "源", scope_note: "", matched: 0, cadence_ms: 5000,
      coverage: { expected: 5000, listed: 5000, inventory_complete: true, fresh: 4990, stale: 5, unknown: 0, missing: 5, fresh_ratio: 0.998 }, rows: [] });
    assert.match(await routed(r, MonitorStatus, {}, client), /已开启/);
    const coverage = await routed(r, MarketCoverage, {}, client);
    assert.match(coverage, /4990/);
    assert.doesNotMatch(coverage, /正在读取覆盖状态/);
  });
});

test("AI 周报旁的本周交易：和交易日志页同一个 own 查询，看过交易日志再来直接有", async () => {
  await withRenderer(async r => {
    const { WeeklyReviewTab } = await r.load(`${F}/shortline/WeeklyReviewTab.tsx`);
    const { shortlineViewQuery } = await r.load(`${F}/shortline/useView.ts`);
    const client = r.queryClient() as Client;
    client.setQueryData(shortlineViewQuery.key({ id: "shortline_weekly_review", day: "2026-11-20", days: undefined }),
      { date: "2026-11-20", week_start: "2026-11-16", days: [], runs: [], versions: [] });
    assert.match(await routed(r, WeeklyReviewTab, { day: "2026-11-20" }, client), /交易日志读取中/);
    client.setQueryData(["own", "journal"], { available: true, rows: [] });
    const text = await routed(r, WeeklyReviewTab, { day: "2026-11-20" }, client);
    assert.match(text, /这一周没有卖光的交易，也没有新开的/);
    assert.doesNotMatch(text, /交易日志读取中/);
  });
});
