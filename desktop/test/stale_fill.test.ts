/** 本机服务先给手上有的、后台在补（stale）：页面写「正在取 / 正在补」，过几秒再取，补好就停；不把没到的写成没取到 */
import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

const F = "/src/verticals/finance";
const DAY = "2026-10-09";

test("财报卡：一份都没有时说正在取，不画空来源；有上一份就摆出来", async () => {
  await withRenderer(async (r) => {
    const { EarningsBriefCard } = await r.load(`${F}/components/EarningsBriefCard.tsx`);
    const { earningsQuery } = await r.load(`${F}/lib/stockQueries.ts`);
    const base = { symbol: "600519", market: "CN", upcoming: null, consensus: null, forecast: null, history: [], reaction: null, intraday: false, fetched_at: null, cached: false, generated_at: "", stale: true };
    const show = (value: object) => {
      const client = r.queryClient();
      client.setQueryData(earningsQuery.key("600519"), value);
      return textOf(r.html(EarningsBriefCard, { symbol: "600519", onData: () => {} }, { client }));
    };
    const waiting = show({ ...base, gaps: ["正在取财报日和预期,取到就补上"], sources: [] });
    assert.match(waiting, /正在取财报日、预期和日 K…/);
    assert.doesNotMatch(waiting, /没取到的|来源：/);
    const last = show({ ...base, upcoming: { period: null, label: "2026年三季报", date: "2026-10-24", days: 14, note: "" }, gaps: [], sources: ["东财"] });
    assert.match(last, /2026-10-24.*来源：东财/);
    assert.doesNotMatch(last, /正在取/);
  });
});

test("复盘的涨跌停、情绪节奏、打板指标：在补的写正在补，补完还缺的才说缺", async () => {
  await withRenderer(async (r) => {
    const { ReviewLimitTrend, limitsQuery } = await r.load(`${F}/components/ReviewMarketCharts.tsx`);
    const { ReviewSentimentRhythm, rhythmQuery } = await r.load(`${F}/components/ReviewSentimentRhythm.tsx`);
    const { ReviewBoardMetrics, dayQuery } = await r.load(`${F}/components/ReviewBoardMetrics.tsx`);
    const { keepStale } = await r.load(`${F}/lib/query/cached.ts`);
    const show = (component: any, key: readonly unknown[], value: unknown) => {
      const client = r.queryClient();
      client.setQueryData(key, value);
      return textOf(r.html(component, { day: DAY }, { client }));
    };
    const limits = [{ date: "2026-10-08", up: null, down: null }, { date: DAY, up: 50, down: 3 }];
    assert.match(show(ReviewLimitTrend, limitsQuery.key(DAY), keepStale({ stale: true }, limits)), /有几天的读数正在补，补完就有/);
    assert.match(show(ReviewLimitTrend, limitsQuery.key(DAY), limits), /部分交易日读数暂缺/);
    const series = [{ date: "2026-10-08", up: null, total: null, score: null }, { date: DAY, up: 3000, total: 5000, score: 60 }];
    assert.match(show(ReviewSentimentRhythm, rhythmQuery.key(DAY), { date: DAY, series, stale: true }), /10-08 的读数正在补/);
    assert.match(show(ReviewSentimentRhythm, rhythmQuery.key(DAY), { date: DAY, series }), /10-08 部分读数缺失/);
    assert.doesNotMatch(show(ReviewSentimentRhythm, rhythmQuery.key(DAY), { date: DAY, series: series.slice(0, 1), stale: true }), /没取到/);
    const none = { date: DAY, series: [{ date: DAY, values: null }], gap: "1 个交易日的打板指标正在补" };
    assert.doesNotMatch(show(ReviewBoardMetrics, dayQuery.key(DAY), { ...none, stale: true }), /打板指标没取到/);
  });
});

test("再取的间隔：3、6、12、30 秒，补好就不再取", async () => {
  await withRenderer(async (r) => {
    const { staleDelay } = await r.load(`${F}/lib/useStaleRetry.ts`);
    assert.deepEqual([0, 1, 2, 3, 9].map((n) => staleDelay({ stale: true }, n)), [3_000, 6_000, 12_000, 30_000, 30_000]);
    assert.deepEqual([staleDelay({}, 0), staleDelay(null, 0)], [null, null]);
    const { journalExtraQuery } = await r.load(`${F}/journal/useJournal.ts`);
    const { newsDeskQuery } = await r.load(`${F}/news/queries.ts`);
    const every = (q: any, data: unknown) => q.refetchInterval({ queryHash: "x", state: { data } });
    assert.equal(every(journalExtraQuery("journal_env"), { stale: true }), 3_000);
    assert.equal(every(journalExtraQuery("journal_env"), {}), false);
    assert.equal(every(newsDeskQuery.options(DAY), { stale: true }), 3_000);
    assert.equal(every(newsDeskQuery.options(DAY), {}), false);
  });
});
