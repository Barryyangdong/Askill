/**
 * 页面请求里这几处不等上游:上游很慢(取数一直卡着)时照样马上回手上有的、缺的写明「正在取」;
 * 后台补完再取就有;源站没给的写出原因,不显示成 0。每个用例都是真走取数层,只把取数脚本换成假的。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { abnormalWatch } from "../src/finance/abnormal.ts";
import { earningsBrief } from "../src/finance/earnings_brief.ts";
import { handFetch, isFetching, resetHand } from "../src/finance/hand_fetch.ts";
import { journalExcursion } from "../src/finance/journal/view.ts";
import { marketOf } from "../src/finance/news/desk.ts";
import { archived, archiveFile } from "../src/finance/review_archive.ts";
import { resetBehind } from "../src/finance/shortline/behind.ts";
import { reviewBoardMetrics, resetBoardMetricMisses } from "../src/finance/shortline/board_review.ts";
import { shortlineHistory, shortlineLimitTrend } from "../src/finance/shortline/history.ts";
import { resetIndexDays } from "../src/finance/shortline/index_days.ts";
import { shortlineSamples } from "../src/finance/shortline/samples.ts";
import { reviewSentimentRhythm, resetRhythmMisses } from "../src/finance/shortline/sentiment_rhythm.ts";
import { refreshIdle, resetRefresh } from "../src/finance/shortline/stale_refresh.ts";
import { resetStockCacheMemory, writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import { shortlineStructure } from "../src/finance/shortline/structure.ts";
import { shortlineWeekly } from "../src/finance/shortline/weekly.ts";
import { verdictReview } from "../src/finance/verdicts.ts";
import { ledgerInsertMany, ledgerUpsert } from "../src/service.ts";
import { servingStale } from "../src/snapshot.ts";
import { fakeUpstream, until, type FakeCtx } from "./helpers/fake_upstream.ts";

const sig = new AbortController().signal;
const DAY = "2026-10-09", NOW = new Date("2026-10-10T08:00:00Z");
const WEEK = ["2026-09-28", "2026-09-29", "2026-09-30", "2026-10-08", "2026-10-09"];

async function run(fn: (ctx: FakeCtx) => Promise<void>) {
  const reset = () => { resetHand(); resetBehind(); resetRefresh(); resetIndexDays(); resetStockCacheMemory(); resetRhythmMisses(); resetBoardMetricMisses(); };
  const ctx = fakeUpstream();
  fs.mkdirSync(path.join(ctx.dataRoot, "ledger"), { recursive: true });
  reset();
  try { await fn(ctx); } finally { ctx.set({}); reset(); ctx.close(); }
}
/** 页面在等的一次请求。上游卡着也要在 4 秒内回(真去等的话要 15 秒) */
async function page<T>(view: () => Promise<T>): Promise<{ value: T; stale: boolean }> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("页面在等上游")), 4_000); });
  try { return await Promise.race([servingStale(view), late]); } finally { clearTimeout(timer); }
}
/** 过几秒再取:后台补完为止。先等正在补的做完再清掉「刚补过」:不等就清的话,同一份会一直重复排队,电脑一忙后面的就轮不到 */
async function settled<T>(view: () => Promise<T>): Promise<T> {
  let last: { value: T; stale: boolean } | undefined;
  await until(async () => { await refreshIdle(); resetRefresh(); last = await page(view); return !last.stale; }, "后台补完");
  return last!.value;
}
/** 交易日清单(后台常备,index_days.ts):10-09 前 25 个工作日(国庆去掉) */
const TRADING = (() => { const out: string[] = []; for (let t = Date.parse(DAY); out.length < 25; t -= 86_400_000) { const d = new Date(t), s = d.toISOString().slice(0, 10); if (d.getUTCDay() % 6 && !(s >= "2026-10-01" && s <= "2026-10-07")) out.unshift(s); } return out; })();
const knownDays = (ctx: FakeCtx) => writeStockCache(ctx, null, "index-days", TRADING, Date.parse("2026-10-09T15:10:00+08:00"));
const daily = (n: number) => ({ status: "ok", extra: { settled: true }, evidence: [{ field: "limit_up_count", value: n }, { field: "ladder_highest", value: 5 }, { field: "broken_rate", value: 0.2 }, { field: "money_effect_median_ret", value: 1.5 }] });

test("后台进程自己会取的那几份:页面这边只读手上的,没有就说正在取,不另取一遍;有旧的先给旧的", async () => {
  await run(async (ctx) => {
    const req = { endpoint: "tx_quotes_batch", args: { codes: ["sh600519"] } };
    ctx.set({ reply: { tx_quotes_batch: { status: "ok", evidence: [{ field: "last_price", value: 1 }] } } });
    const none = await page(() => handFetch(ctx, req, { elsewhere: true }).then(() => null, (e: unknown) => e));
    assert.ok(isFetching(none.value) && none.stale, "过几秒再来");
    assert.deepEqual(ctx.calls(), []);
    await handFetch(ctx, req);
    await new Promise((r) => setTimeout(r, 20));
    const n = ctx.calls().length;
    const aged = await page(() => handFetch(ctx, { ...req, consistency: { mode: "prefer_cache", max_age_ms: 1 } }, { elsewhere: true }));
    assert.deepEqual([aged.value.stale, aged.stale], [true, true]);

    // 消息台配当天盘面(涨停池、近 5 个交易日的涨停名单)也是这么读的
    knownDays(ctx);
    const market = await page(() => marketOf(ctx, DAY, sig, true));
    assert.ok(market.value.notes.some((x) => x.includes("涨停池正在取")), market.value.notes.join("|"));
    assert.ok(market.stale);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(ctx.calls().length, n, "一次都没去取");
    await page(() => marketOf(ctx, DAY, sig));
    await until(() => ctx.calls().some((c) => c.ep === "em_zt_pool"), "没有后台进程时自己取");
  });
});

test("handFetch:没有就说正在取,取到就给;旧的先顶着并标出来;补不到给旧的加原因;不在页面请求里的照旧等", async () => {
  await run(async (ctx) => {
    const req = { endpoint: "tx_quotes_batch", args: { codes: ["sh600519"] } };
    const reply = (value: number) => ({ reply: { tx_quotes_batch: { status: "ok", evidence: [{ field: "last_price", value }] } } });
    const price = (r: { envelope: unknown }) => (r.envelope as { evidence: { value: number }[] }).evidence[0]!.value;
    ctx.set({ ...reply(1), hold: true });
    const first = await page(() => handFetch(ctx, req).then(() => null, (e: unknown) => e));
    assert.ok(isFetching(first.value) && first.stale);
    ctx.set(reply(1));
    assert.equal(price(await settled(() => handFetch(ctx, req).catch((e) => { if (isFetching(e)) return { envelope: { evidence: [{ value: 0 }] } }; throw e; }))), 1);
    // 只要 1 毫秒内的:手上那份算旧了,先给它
    await new Promise((r) => setTimeout(r, 20));
    resetRefresh(); resetHand();
    ctx.set({ hold: true });
    const old = { ...req, consistency: { mode: "prefer_cache" as const, max_age_ms: 1 } };
    const aged = await page(() => handFetch(ctx, old));
    assert.deepEqual([price(aged.value), aged.stale, aged.value.stale, aged.value.late], [1, true, true, undefined]);
    ctx.set({});
    await until(async () => (await page(() => handFetch(ctx, old))).value.late !== undefined, "补失败");
    const failed = await page(() => handFetch(ctx, old));
    assert.deepEqual([price(failed.value), failed.stale], [1, false], "补不到不让页面一直再来问");
    assert.match(failed.value.late!, /源站没回/);
    ctx.set(reply(2));
    assert.equal(price(await handFetch(ctx, old)), 2, "后台任务、给 AI 的照旧等取完");
  });
});

test("情绪历史、近 5 天、样本、结构:更早的日子写明哪几天正在补,补完就有;没补完的不进复盘数据仓", async () => {
  await run(async (ctx) => {
    knownDays(ctx);
    const q = { date: DAY, days: "5" };
    const reply = Object.fromEntries(WEEK.slice(1).map((d, i) => [`cn_shortline_daily|${d}`, daily(40 + i)]));
    ctx.set({ reply, hold: true });
    const views = [
      () => shortlineHistory(ctx, q, sig, NOW), () => shortlineWeekly(ctx, { date: DAY }, sig, NOW),
      () => shortlineSamples(ctx, { date: DAY, days: "10" }, sig, NOW), () => shortlineStructure(ctx, { date: DAY }, sig, NOW),
    ] as (() => Promise<{ gaps: string[] }>)[];
    for (const v of views) {
      const r = await page(v), text = r.value.gaps.join("|");
      assert.equal(r.stale, true);
      assert.match(text, /2026-10-09 的.{2,8}正在取,取到就补上/);
      assert.match(text, /个交易日的.{2,8}正在补\((?:9 月 \d+ 日、?)+.*补完就有/);
      assert.doesNotMatch(text, /没取到/);
    }
    const saves = archived("shortline_history", (c, query, s) => shortlineHistory(c, query, s, NOW), { ok: () => true });
    await page(() => saves(ctx, q, sig));
    const file = archiveFile(ctx.dataRoot, "shortline_history", q)!;
    assert.equal(fs.existsSync(file), false, "没补完的只回给页面,不存");
    ctx.set({ reply });
    const done = await settled(() => shortlineHistory(ctx, q, sig, NOW));
    const by = new Map(done.series.map((s) => [s.date, s]));
    assert.equal(by.get(DAY)!.values.limit_up, 43);
    assert.equal(by.get(WEEK[0]!)!.values.limit_up, null, "没取到的不写成 0");
    assert.match(by.get(WEEK[0]!)!.note, /源站没回/, "写出真实原因");
    assert.match(done.gaps.join("|"), /1 个交易日没取到读数/);
    assert.doesNotMatch(done.gaps.join("|"), /正在/);
    await page(() => saves(ctx, q, sig));
    assert.equal(fs.existsSync(file), true, "补完以后才存");
  });
});

test("近 5 天的龙头走势:先写正在取;后台也没取到的写原因、记进缺口,不当齐的存", async () => {
  await run(async (ctx) => {
    knownDays(ctx);
    const leader = (code: string, name: string) => [{ field: "leader_name", value: name, record_key: code }, { field: "leader_boards", value: 3, record_key: code }];
    const reply = { ...Object.fromEntries(WEEK.flatMap((d, i) => [[`cn_shortline_daily|${d}`, daily(40 + i)], [`cn_shortline_structure|${d}`, { status: "ok", extra: { settled: true }, evidence: [{ field: "structure_leader_total", value: 1 }] }]])),
      [`cn_shortline_structure|${DAY}`]: { status: "ok", extra: { settled: true }, evidence: [...leader("600519", "贵州茅台"), ...leader("600036", "招商银行")] } };
    const cfg = { reply, bars: { "600519": [[DAY, 11, 12, 10]] as [string, number, number, number][] } };
    const saves = archived("shortline_weekly", (c, q, s) => shortlineWeekly(c, q, s, NOW), { ok: (r) => !(r as { gaps: string[] }).gaps.length });
    const view = () => saves(ctx, { date: DAY }, sig) as Promise<Awaited<ReturnType<typeof shortlineWeekly>>>, file = archiveFile(ctx.dataRoot, "shortline_weekly", { date: DAY })!;
    ctx.set(cfg);
    const done = await settled(view), by = new Map(done.lineage.map((l) => [l.name, l]));
    assert.deepEqual([by.get("贵州茅台")!.cum_return_since, by.get("贵州茅台")!.series_warning], [0, ""]);
    assert.match(by.get("招商银行")!.series_warning, /后续收盘行情没取到\(源站没回/);
    assert.deepEqual(done.gaps, ["招商银行的走势没取全"]);
    assert.equal(fs.existsSync(file), false);
    ctx.set({ ...cfg, bars: { ...cfg.bars, "600036": [[DAY, 30, 31, 29]] } });
    resetHand(); resetBehind(); resetRefresh();
    assert.deepEqual((await settled(view)).gaps, []);
    assert.equal(fs.existsSync(file), true, "补齐了才存");
  });
});

test("情绪历史从最近的一天取起:手上一天都没有时,「较昨日」和昨日复盘要的先到;页面拿到的照旧从早到晚", async () => {
  await run(async (ctx) => {
    knownDays(ctx);
    ctx.set({ reply: Object.fromEntries(WEEK.map((d, i) => [`cn_shortline_daily|${d}`, daily(40 + i)])) });
    const r = await shortlineHistory(ctx, { date: DAY, days: "5" }, sig, NOW);
    assert.deepEqual(r.series.map((s) => [s.date, s.values.limit_up]), WEEK.map((d, i) => [d, 40 + i]));
    const asked = ctx.calls().filter((c) => c.ep === "cn_shortline_daily").map((c) => String((c.args as { date?: string }).date));
    assert.deepEqual([...asked].sort(), WEEK);
    assert.ok(asked.indexOf(WEEK[0]!) > asked.indexOf(DAY), asked.join(","));
  });
});

test("涨跌停走势、情绪节奏、打板指标:第一次打开不等,写明在补;没取到写原因、留空", async () => {
  await run(async (ctx) => {
    knownDays(ctx);
    const pool = (day: string, n: number) => ({ status: "ok", evidence: [{ field: "limit_up_count", value: n, period: day }, { field: "limit_down_count", value: 3, period: day }] });
    const cfg = { reply: {
      "em_limit_up_sentiment|20261009": pool(DAY, 50),
      [`cn_review_board_metrics|${DAY}`]: { status: "ok", evidence: [{ field: "x", value: 1 }], extra: { date: DAY, complete: true, values: { "all:all": { up: 50 } } } },
    } };
    ctx.set({ ...cfg, hold: true });
    type V = { gaps?: string[]; gap?: string | null; series: Record<string, unknown>[] };
    const limits = () => shortlineLimitTrend(ctx, { date: DAY }, sig, NOW) as Promise<V>;
    const rhythm = () => reviewSentimentRhythm(ctx, { date: DAY }, sig, NOW) as Promise<V>;
    const board = () => reviewBoardMetrics(ctx, { date: DAY, days: "1" }, sig, { now: NOW }) as Promise<V>;
    const [a, b, c] = [await page(limits), await page(rhythm), await page(board)];
    assert.ok(a.stale && b.stale && c.stale);
    assert.match(a.value.gaps!.join("|"), /涨跌停家数正在补/);
    assert.match(b.value.gaps!.join("|"), /涨跌家数正在补/);
    assert.match(c.value.gap!, /打板指标正在补/);
    ctx.set(cfg);
    const done = await settled(limits);
    assert.deepEqual(done.series.at(-1), { date: DAY, up: 50, down: 3 });
    assert.deepEqual([done.series.at(-2)!.up, done.series.at(-2)!.down], [null, null]);
    assert.match(done.gaps!.join("|"), /没取到\(.*源站没回/);
    const metrics = await settled(board);
    assert.ok(metrics.series.at(-1)!.values);
    assert.equal(metrics.gap, null);
    const r = await settled(rhythm);
    assert.equal(r.series.at(-1)!.score, null);
    assert.doesNotMatch(JSON.stringify(r), /正在补/);
  });
});

const fill = (symbol: string, type: string, date: string, price: number) => ({ symbol, type, date, shares: 7300, price, fee: 5 });
/** 行情缓存(快照、现成份)里所有文件的内容 */
const cached = (ctx: FakeCtx) => ["snapshots", "stock-cache", "shortline", "raw", "fetch"].map((d) => path.join(ctx.dataRoot, d)).filter((d) => fs.existsSync(d))
  .flatMap((d) => (fs.readdirSync(d, { recursive: true }) as string[]).map((f) => path.join(d, f))).filter((f) => fs.statSync(f).isFile())
  .map((f) => fs.readFileSync(f, "utf8")).join("\n");

test("交易日志的浮盈浮亏:缺的正在取,补完就有;行情缓存里没有买卖日和成交", async () => {
  await run(async (ctx) => {
    await ledgerInsertMany(ctx, { kind: "trade", records: [
      fill("600519", "buy", "2026-09-14", 10), fill("600519", "sell", "2026-09-17", 11),
      fill("600036", "buy", "2026-09-15", 30), fill("600036", "sell", "2026-09-16", 31),
    ] });
    const cfg = {
      bars: { "600519": [["2026-09-14", 10, 10.5, 9], ["2026-09-15", 11, 12, 9.5], ["2026-09-17", 11, 12.5, 10.6]] as [string, number, number, number][] },
    };
    ctx.set({ ...cfg, hold: true });
    const exc = () => journalExcursion(ctx, {}, sig, NOW);
    const e1 = await page(exc);
    assert.ok(e1.stale);
    assert.match(JSON.stringify(e1.value), /2 笔的行情正在取/);
    ctx.set(cfg);
    const e2 = JSON.stringify(await settled(exc));
    assert.match(e2, /600519/);
    assert.doesNotMatch(e2, /正在取|正在补/);
    assert.doesNotMatch(cached(ctx), /7300|2026-09-17","|"end":"2026-09-17"|"start":"2026-09-14"/);
  });
});

test("交易日志的浮盈浮亏:卖出那天的日 K 源站还没给,写没取到,不拿缺着卖出日的算", async () => {
  await run(async (ctx) => {
    await ledgerInsertMany(ctx, { kind: "trade", records: [fill("600519", "buy", "2026-09-14", 10), fill("600519", "sell", "2026-09-17", 11)] });
    const day14: [string, number, number, number] = ["2026-09-14", 10, 10.5, 9], day17: [string, number, number, number] = ["2026-09-17", 11, 12.5, 10.6];
    const exc = () => journalExcursion(ctx, {}, sig, NOW);
    ctx.set({ bars: { "600519": [day14] }, today: { "600519": "unknown" } });
    assert.match(JSON.stringify(await settled(exc)), /1 笔行情没取到/);
    resetHand(); resetBehind(); resetRefresh();
    ctx.set({ bars: { "600519": [day14, day17] } });
    const done = JSON.stringify(await settled(exc));
    assert.match(done, /"mfe_pct":25/, "最高点就在卖出那天");
  });
});

test("异动接近度:名单马上出来,日 K 正在取;取不到的写原因", async () => {
  await run(async (ctx) => {
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "600519", name: "贵州茅台" } });
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "600036", name: "招商银行" } });
    const bars = (last: number) => Array.from({ length: 60 }, (_, i) => { const c = i === 59 ? last : 100; return [new Date(Date.UTC(2026, 7, 11 + i)).toISOString().slice(0, 10), c, c, c]; }) as [string, number, number, number][];
    const cfg = { bars: { "600519": bars(110), sh000002: bars(100) } };
    ctx.set({ ...cfg, hold: true });
    const view = () => abnormalWatch(ctx, {}, sig, NOW);
    const first = await page(view);
    assert.equal(first.stale, true);
    assert.deepEqual(first.value.rows.map((r) => [r.name, r.result]).sort(), [["招商银行", null], ["贵州茅台", null]]);
    assert.ok(first.value.rows.every((r) => /正在取,取到就算出来/.test(r.skipped ?? "")));
    ctx.set(cfg);
    const done = await settled(view);
    const by = new Map(done.rows.map((r) => [r.symbol, r]));
    assert.ok(by.get("600519")!.result, JSON.stringify(done.rows));
    assert.equal(by.get("600036")!.result, null);
    assert.doesNotMatch(by.get("600036")!.skipped!, /正在取/);
  });
});

test("到期判据:条件马上列出来,公告正在取;补完带上公告;源站没给写原因,不写成 0 条", async () => {
  await run(async (ctx) => {
    for (const symbol of ["300308", "600519"]) await ledgerUpsert(ctx, { kind: "criterion", record: { symbol, type: "decision_point", statement: symbol, due: "2026-10-01", status: "pending" } });
    const cfg = { reply: { "fetch_announcements|300308": { status: "ok", evidence: [{ field: "announcement_title", value: "三季度业绩预告", period: "2026-10-05", record_key: "a" }] } } };
    ctx.set({ ...cfg, hold: true });
    const view = () => verdictReview(ctx, {}, sig, NOW);
    const first = await page(view);
    assert.equal(first.stale, true);
    assert.deepEqual(first.value.due.map((d) => [d.facts_total, d.facts_note]), [[0, "公告正在取,取到就补上"], [0, "公告正在取,取到就补上"]]);
    ctx.set(cfg);
    const by = new Map((await settled(view)).due.map((d) => [d.symbol, d]));
    assert.deepEqual(by.get("300308")!.facts.map((f) => f.title), ["三季度业绩预告"]);
    assert.match(by.get("600519")!.facts_note, /^公告没取到\(.*源站没回/);
  });
});

test("财报卡:一份都没有先说正在取;算好的存下,之后上游再慢也先给上一份", async () => {
  await run(async (ctx) => {
    const disc = { result: { data: [{ REPORT_TYPE_NAME: "2026年 三季报", REPORT_DATE: "2026-09-30 00:00:00", ACTUAL_PUBLISH_DATE: null, APPOINT_PUBLISH_DATE: "2026-10-24 00:00:00" }] } };
    const cfg = { raw: { "next_disclosure|600519": disc } };
    ctx.set({ ...cfg, hold: true });
    const view = (now = NOW) => () => earningsBrief(ctx, { symbol: "600519" }, sig, now);
    const first = await page(view());
    assert.deepEqual([first.stale, first.value.upcoming, first.value.sources, first.value.gaps], [true, null, [], ["正在取财报日和预期,取到就补上"]]);
    ctx.set(cfg);
    const done = await settled(view());
    assert.deepEqual([done.upcoming?.date, done.upcoming?.days], ["2026-10-24", 14]);
    assert.match(done.gaps.join("|"), /没取到|源站没回/);
    assert.equal(done.consensus, null);
    resetRefresh();
    ctx.set({ hold: true });
    const next = await page(view(new Date("2026-10-11T08:00:00Z")));
    assert.equal(next.value.upcoming?.days, 13, "上一份先摆出来,还有几天按今天算");
  });
});
