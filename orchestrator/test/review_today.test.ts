/**
 * 复盘「今天」由后台常备、各块按自己的定稿时刻进仓、整屏查询和收盘消息复盘进仓。全程不联网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/review_page_store.ts";
import { tryAcquireOwnershipIn } from "../src/process_ownership.ts";
import { pageQuery, type FetchResult, type PageResult, type ServiceContext } from "../src/service.ts";
import { settledSnapshot } from "../src/snapshot.ts";
import { archived, daySettled, DRAGON_HM, LAST_SETTLE_HM, noGaps, readArchive, readComplete, SETTLE_HM, settleHmOf, TODAY_SETTLED_HM, writeArchive } from "../src/finance/review_archive.ts";
import { makeReviewPageStore, PAGE_ARCHIVE_IDS, PAGE_LIVE_IDS, pageDay, pageFinal } from "../src/finance/review_page_store.ts";
import { archiveSlot, dayTasks, prepareOnce, runDayInChild } from "../src/finance/review_prepare.ts";
import { LIVE_MAX_AGE_MS, markTodayLocal, pruneToday, readTodayFile, resetTodayState, servedToday, setTodayBusy, todayBusy, todayOwnerFile, TODAY_MAX_AGE_MS, writeToday } from "../src/finance/review_today.ts";
import { settlingDelay, todayOnce, todayPhase, TODAY_CLOSE_FAST_MS, TODAY_CLOSE_MS, TODAY_FETCH_REFRESH_MS, TODAY_SESSION_MS, warmLiveRound, warmTodayRound } from "../src/finance/review_today_warm.ts";
import { newsReviewComplete } from "../src/finance/news/review.ts";
import { POOL_FINAL_HM } from "../src/finance/shortline/settle_clock.ts";

const signal = new AbortController().signal;
function ctxOf(): ServiceContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-today-"));
  return { repoRoot: root, dataRoot: root, python: "/nonexistent/python", node: process.execPath };
}
/** 北京时间 */
const at = (s: string) => new Date(`${s}+08:00`);
/** 假装后台常备在另一个进程里跑:拿着锁,但本进程不标「本地」 */
function holdOwner(ctx: ServiceContext): () => void {
  resetTodayState();
  const release = tryAcquireOwnershipIn(todayOwnerFile(ctx.dataRoot));
  assert.ok(release);
  return release!;
}

// ---------------------------------------------------------------- 按块定稿

test("定稿时刻:每块按自己的,龙虎榜那一档最晚;没登记的按 16:00", () => {
  assert.equal(settleHmOf("review_tiers"), POOL_FINAL_HM, "带涨停池读数的块跟涨停池定稿");
  assert.equal(settleHmOf("review_dragon"), DRAGON_HM);
  assert.equal(settleHmOf("page_review_funds"), DRAGON_HM, "整屏里有龙虎榜:跟最晚那块");
  assert.equal(settleHmOf("page_review_limits"), POOL_FINAL_HM);
  assert.equal(settleHmOf("news_review"), POOL_FINAL_HM);
  assert.equal(settleHmOf("没登记的"), TODAY_SETTLED_HM);
  assert.equal(LAST_SETTLE_HM, DRAGON_HM);
  assert.ok(DRAGON_HM > "17:00", "2026-12-09 实测上交所龙虎榜 16:51 还没出来");
  assert.ok(DRAGON_HM > POOL_FINAL_HM);
  // 后台每天要备的每一块都登记了自己的定稿时刻(不靠默认值碰运气)
  for (const t of dayTasks()) {
    const slot = archiveSlot(t, "2026-12-09");
    if (slot) assert.ok(SETTLE_HM[slot.id], `${slot.id} 没登记定稿时刻`);
  }
  assert.ok(dayTasks().some((t) => t.kind === "view" && t.id === "news_review"), "收盘消息复盘进了每天要备的任务");
  assert.ok(dayTasks().some((t) => t.kind === "view" && t.id === "shortline_verify_market"), "明日验证的全市场序列进了每天要备的任务");
  assert.equal(daySettled("2026-12-09", at("2026-12-09T15:31:00"), "15:30"), true);
  assert.equal(daySettled("2026-12-09", at("2026-12-09T15:29:00"), "15:30"), false);
  assert.equal(daySettled("2026-12-08", at("2026-12-09T09:00:00"), DRAGON_HM), true, "往日都算定稿");
});

test("按块定稿进仓:涨停分档 17:00 就进仓,龙虎榜要等到傍晚(之前算出来的再齐也不进仓、不带定稿标记)", async () => {
  const ctx = ctxOf();
  resetTodayState();
  let clock = at("2026-12-09T16:50:00");
  let runs = 0;
  const run = async (_c: ServiceContext, q: Record<string, string>) => ({ date: q.date, n: ++runs, gaps: [], rows: [1] });
  const tiers = archived("review_tiers", run, { ok: noGaps }, () => clock);
  const dragon = archived("review_dragon", run, { ok: noGaps }, () => clock);
  const q = { date: "2026-12-09" };
  assert.equal((await tiers(ctx, q, signal) as { archive_final?: boolean }).archive_final, undefined, "16:50:涨停池收盘后还在变,不进仓");
  assert.equal(readArchive(ctx, "review_tiers", q), undefined);
  clock = at("2026-12-09T17:05:00");
  assert.equal((await tiers(ctx, q, signal) as { archive_final?: boolean }).archive_final, true, "17:05:涨停分档定稿");
  const d1 = await dragon(ctx, q, signal) as { archive_final?: boolean };
  assert.equal(d1.archive_final, undefined, "17:05:龙虎榜还没定稿");
  assert.equal(readArchive(ctx, "review_dragon", q), undefined);
  clock = at("2026-12-09T17:30:00");
  await dragon(ctx, q, signal);
  assert.equal(readArchive(ctx, "review_dragon", q), undefined, "17:30 上交所可能还没进来,不进仓");
  clock = at(`2026-12-09T${DRAGON_HM}:00`);
  assert.equal((await dragon(ctx, q, signal) as { archive_final?: boolean }).archive_final, true);
  const before = runs;
  await dragon(ctx, q, signal);
  assert.equal(runs, before, "进仓以后直接读");
});

// ---------------------------------------------------------------- 常备区读写

test("常备区:后台在别的进程里跑、文件是今天的、没停更太久才回;后台自己、刷新、往日都不读", () => {
  const ctx = ctxOf();
  const now = at("2026-12-09T15:10:00").getTime();
  const q = { date: "2026-12-09" };
  writeToday(ctx, "review_tiers", q, { n: 1 }, now);
  resetTodayState();
  assert.equal(servedToday(ctx, "review_tiers", q, now), undefined, "没人拿着常备锁(单进程形态):不读");
  const release = holdOwner(ctx);
  try {
    assert.deepEqual(servedToday(ctx, "review_tiers", q, now + 60_000), { n: 1 });
    assert.equal(servedToday(ctx, "review_tiers", q, now + TODAY_MAX_AGE_MS + 1), undefined, "停更太久:不读");
    assert.equal(servedToday({ ...ctx, fetchTimeoutFloorMs: 120_000 }, "review_tiers", q, now), undefined, "后台自己要新算的");
    assert.equal(servedToday(ctx, "review_tiers", { ...q, refresh: "1" }, now), undefined, "刷新照常现算");
    assert.equal(servedToday(ctx, "review_tiers", { date: "2026-12-08" }, now), undefined, "往日不读常备");
    assert.equal(servedToday(ctx, "review_tiers", q, now + 6 * 60_000, LIVE_MAX_AGE_MS), undefined, "盘中读数超过 5 分钟就不认");
    assert.equal(servedToday(ctx, "review_tiers", { ...q, days: "5" }, now), undefined, "参数不同是另一份");
    markTodayLocal(ctx.dataRoot, true);
    assert.equal(servedToday(ctx, "review_tiers", q, now), undefined, "后台进程自己不读自己写的");
  } finally { release(); resetTodayState(); }
  assert.ok(readTodayFile(ctx, "review_tiers", q));
  assert.equal(pruneToday(ctx.dataRoot, "2026-12-10"), 1, "换日后旧的删掉");
  assert.equal(readTodayFile(ctx, "review_tiers", q), null);
});

test("视图读常备:今天没定稿时页面请求直接回常备算好的,不现算;常备停了才退回现算;进了仓先读仓", async () => {
  const ctx = ctxOf();
  const release = holdOwner(ctx);
  try {
    let clock = at("2026-12-09T15:10:00");
    let runs = 0;
    const view = archived("review_dragon", async (_c, q) => ({ date: q.date, n: ++runs, gaps: [] }), { ok: noGaps }, () => clock);
    const q = { date: "2026-12-09" };
    writeToday(ctx, "review_dragon", q, { date: "2026-12-09", n: 0, warm: true }, clock.getTime());
    assert.deepEqual(await view(ctx, q, signal), { date: "2026-12-09", n: 0, warm: true });
    assert.equal(runs, 0, "没现算");
    clock = new Date(clock.getTime() + TODAY_MAX_AGE_MS + 60_000);
    assert.equal((await view(ctx, q, signal) as { n: number }).n, 1, "常备停更太久:退回现算");
    clock = at(`2026-12-09T${DRAGON_HM}:30`);
    writeArchive(ctx, "review_dragon", q, { date: "2026-12-09", n: 9, gaps: [] });
    writeToday(ctx, "review_dragon", q, { stale: true }, clock.getTime());
    assert.deepEqual(await view(ctx, q, signal), { date: "2026-12-09", n: 9, gaps: [], archive_final: true }, "进了仓:先读仓");
  } finally { release(); resetTodayState(); }
});

// ---------------------------------------------------------------- 整屏查询

const block = (id: string, extra: Partial<PageResult["blocks"][number]>): PageResult["blocks"][number] => ({ id, title: id, status: "ok", ...extra });
const page = (query: string, blocks: PageResult["blocks"], context: Record<string, unknown> | null = null): PageResult =>
  ({ query, title: query, intent: "", context, blocks, oldest_fetched_at: null, mixed_ages: false });

test("整屏齐不齐:盘面各块要核对过是那一天;两融、估值、国债截到之前也算;情绪各块看读数自己说齐没齐", () => {
  const day = "2026-12-09";
  const ctxv = { review_date: day, session_phase: "post_close", live: false };
  assert.equal(pageFinal("review_limits", page("review_limits", [block("sentiment", { business_date: day }), block("zt_pool", { business_date: day })], ctxv), day), true);
  assert.equal(pageFinal("review_limits", page("review_limits", [block("sentiment", { business_date: "2026-12-08" })], ctxv), day), false, "日期对不上");
  assert.equal(pageFinal("review_limits", page("review_limits", [block("sentiment", { status: "missing" })], ctxv), day), false);
  assert.equal(pageFinal("review_limits", page("review_limits", [block("sentiment", { business_date: day })], { ...ctxv, live: true }), day), false, "盘中看今天不进仓");
  assert.equal(pageFinal("review_indicators", page("review_indicators", [
    block("yzt", { business_date: day }), block("margin", { status: "partial", business_date: "2026-12-08" }),
    block("valuation", { status: "missing", error: `该指标包含 ${day} 之后的观测，无法核验本次复盘值。` }), block("bond", { business_date: day }),
  ], ctxv), day), true, "两融 T+1、往日的估值序列里有之后的观测:都是定论");
  assert.equal(pageFinal("review_indicators", page("review_indicators", [block("margin", { status: "missing", error: "网络断了" })], ctxv), day), false, "真没取到不算");
  const sl = (result: Record<string, unknown>, status: "ok" | "partial" = "ok") => block("facts", { status, envelope: { extra: { result } } });
  assert.equal(pageFinal("shortline_facts", page("shortline_facts", [sl({ date: day })]), day), true);
  assert.equal(pageFinal("shortline_facts", page("shortline_facts", [sl({ date: day, settled: false })]), day), false, "端点说还没收稳");
  assert.equal(pageFinal("shortline_facts", page("shortline_facts", [sl({ date: day, seal: { available: false } })]), day), false, "有一项没取到");
  assert.equal(pageFinal("shortline_facts", page("shortline_facts", [sl({ date: "2026-12-08" })]), day), false);
  assert.equal(pageFinal("shortline_facts", page("shortline_facts", [sl({ date: day }, "partial")]), day), false);
  assert.equal(pageDay({ blockArgs: { a: { date: day }, b: { date: day } }, inject: {} }), day);
  assert.equal(pageDay({ blockArgs: { a: { date: day }, b: { date: "2026-12-08" } }, inject: {} }), undefined, "各块日期不一致:不存");
  assert.equal(pageDay({ blockArgs: { a: {} }, inject: { date: day } }), day, "没给日期用解析出的那天");
});

test("整屏存取:定稿进仓、带定稿标记、上下文换成这一次的;今天没定稿读常备;盘中看今天读常备", () => {
  const ctx = ctxOf();
  const release = holdOwner(ctx);
  try {
    let clock = at("2026-12-09T17:10:00");
    const store = makeReviewPageStore(() => clock);
    const day = "2026-12-09";
    const req = (query: string, extra: Record<string, unknown> = {}) => ({ query, refresh: false, context: { review_date: day, session_phase: "post_close", live: false, reason: "这一次" }, inject: { date: day }, blockArgs: {}, ...extra });
    const limits = page("review_limits", [block("sentiment", { business_date: day })], { review_date: day, session_phase: "post_close", live: false, reason: "当时" });
    assert.equal(store.read(ctx, req("review_limits")), undefined, "还没存:照常取");
    const out = store.write(ctx, req("review_limits"), limits);
    assert.equal(out.archive_final, true, "17:10:涨跌停已定稿、齐了");
    const hit = store.read(ctx, req("review_limits"))!;
    assert.equal(hit.archive_final, true);
    assert.equal(hit.context?.reason, "这一次", "上下文换成这一次现解析的");
    // 盘面资金(含龙虎榜)还没到定稿时刻:不进仓,读常备
    const funds = page("review_funds", [block("dragon", { business_date: day })], limits.context);
    assert.equal(store.write(ctx, req("review_funds"), funds).archive_final, undefined);
    assert.equal(readComplete(ctx, PAGE_ARCHIVE_IDS.review_funds!, { date: day }), undefined);
    assert.equal(store.read(ctx, req("review_funds")), undefined, "常备还没写:照常取");
    writeToday(ctx, PAGE_ARCHIVE_IDS.review_funds!, { date: day }, funds, clock.getTime());
    assert.equal(store.read(ctx, req("review_funds"))?.blocks[0]?.id, "dragon", "读常备");
    assert.equal(store.read(ctx, req("review_funds", { refresh: true })), undefined, "刷新照常取");
    // 盘中看今天
    clock = at("2026-12-09T10:00:00");
    const liveReq = req("review_pulse", { mode: "live", context: { review_date: day, live: true } });
    assert.equal(store.read(ctx, liveReq), undefined);
    writeToday(ctx, PAGE_LIVE_IDS.review_pulse!, { date: day, mode: "live" }, page("review_pulse", [block("sentiment", {})]), clock.getTime());
    assert.equal(store.read(ctx, liveReq)?.query, "review_pulse");
    assert.equal(store.read(ctx, { ...liveReq, context: { review_date: day, live: false } }), undefined, "不是盘中:不读");
    assert.equal(store.write(ctx, liveReq, page("review_pulse", [])).archive_final, undefined, "盘中的不进仓");
    // 不在表里的查询不碰
    assert.equal(store.read(ctx, req("today")), undefined);
  } finally { release(); resetTodayState(); }
});

test("整屏存取接进服务层:往日的情绪复盘块第一次取、齐了进仓,第二次不再取数", async () => {
  const ctx = ctxOf();
  resetTodayState();
  let calls = 0;
  const fetch = (async (): Promise<FetchResult> => {
    calls++;
    return { envelope: { status: "ok", evidence: [{ field: "x", value: 1 }], extra: { result: { date: "2026-12-08" } } }, exit_code: 0, out_dir: "", duration_ms: 1, stderr_tail: "", cached: false, fetched_at: "2026-12-08T16:00:00+08:00" };
  }) as never;
  const req = { query: "shortline_facts", blockArgs: { facts: { date: "2026-12-08" } } };
  const first = await pageQuery(ctx, req, { fetch });
  assert.equal(calls, 1);
  assert.equal(first.archive_final, true);
  const second = await pageQuery(ctx, req, { fetch });
  assert.equal(calls, 1, "读仓,没取数");
  assert.equal(second.archive_final, true);
  assert.equal(second.blocks[0]?.status, "ok");
  await pageQuery(ctx, { ...req, refresh: true }, { fetch });
  assert.equal(calls, 2, "刷新照常取");
  // 没给日期:不知道是哪一天,不存不读
  await pageQuery(ctx, { query: "shortline_facts" }, { fetch });
  await pageQuery(ctx, { query: "shortline_facts" }, { fetch });
  assert.equal(calls, 4);
});

// ---------------------------------------------------------------- 收盘消息复盘

test("收盘消息复盘进仓:齐了 = 那一天、没有任何缺口说明;涨停池定稿(17:00)以前今天的不进仓", async () => {
  const day = "2026-12-09";
  const full = { day, window: { from: "", to: "" }, coverage_from: "2026-12-08 15:01:00", themes: [], matched: 0, notes: [] };
  assert.equal(newsReviewComplete(full, { date: day }), true);
  assert.equal(newsReviewComplete({ ...full, notes: ["存档从 12-08 21:30 起，更早的消息没存到"] }, { date: day }), false);
  assert.equal(newsReviewComplete({ ...full, notes: ["涨停池没取到（盘前、休市日如此），涨停和封板时间这次标不出来"] }, { date: day }), false);
  assert.equal(newsReviewComplete(full, { date: "2026-12-08" }), false);
  const ctx = ctxOf();
  resetTodayState();
  let clock = at("2026-12-09T15:20:00");
  let runs = 0;
  const view = archived("news_review", async () => { runs++; return full; }, { ok: newsReviewComplete }, () => clock);
  await view(ctx, { date: day }, signal);
  assert.equal(readArchive(ctx, "news_review", { date: day }), undefined, "15:20:还没定稿");
  clock = at("2026-12-09T16:30:00");
  await view(ctx, { date: day }, signal);
  assert.equal(readArchive(ctx, "news_review", { date: day }), undefined, "16:30:涨停池还没定稿");
  clock = at("2026-12-09T17:01:00");
  assert.equal((await view(ctx, { date: day }, signal) as { archive_final?: boolean }).archive_final, true);
  await view(ctx, { date: day }, signal);
  assert.equal(runs, 3, "进仓以后直接读");
});

// ---------------------------------------------------------------- 后台常备

test("常备一轮:没定稿的写常备区、定稿齐了的进仓不再写;进了仓的块跳过;逐日取数只按 5 分钟刷新快照", async () => {
  const ctx = ctxOf();
  const day = "2026-12-09";
  const clock = at("2026-12-09T17:10:00");
  const seen: string[] = [];
  const fetchArgs: unknown[] = [];
  // 涨停分档已经进仓
  writeArchive(ctx, "review_tiers", { date: day }, { date: day });
  const deps = {
    now: () => clock,
    page: (async (c: ServiceContext, req: { query: string }) => {
      assert.ok(c.fetchTimeoutFloorMs, "后台放宽时限");
      seen.push(`page:${req.query}`);
      return page(req.query, []);
    }) as never,
    view: (async (_c: ServiceContext, id: string, q: Record<string, string>) => {
      seen.push(`view:${id}`);
      if (id === "shortline_weekly") return { date: q.date, archive_final: true };
      if (id === "review_sentiment_rhythm") throw new Error("源站没给");
      return { date: q.date, id };
    }) as never,
    fetch: (async (_c: ServiceContext, req: { consistency?: unknown }) => { fetchArgs.push(req.consistency); return {}; }) as never,
  };
  const done = await warmTodayRound(ctx, day, signal, deps);
  assert.equal(done, false);
  assert.ok(!seen.includes("view:review_tiers"), "进了仓的跳过");
  assert.ok(seen.includes("view:review_dragon") && seen.includes("page:review_funds") && seen.includes("view:news_review"));
  assert.deepEqual(readTodayFile(ctx, "review_dragon", { date: day })?.result, { date: day, id: "review_dragon" }, "没定稿的写常备区");
  assert.ok(readTodayFile(ctx, PAGE_ARCHIVE_IDS.review_funds!, { date: day }), "整屏也写");
  assert.equal(readTodayFile(ctx, "shortline_weekly", { date: day }), null, "定稿进仓的不再写常备区");
  assert.ok(fetchArgs.length > 0 && fetchArgs.every((c) => JSON.stringify(c) === JSON.stringify({ mode: "prefer_cache", max_age_ms: TODAY_FETCH_REFRESH_MS })));
  // 到了定稿时刻、只存得下尽力版的块:有效期内不再重算
  writeArchive(ctx, "shortline_history", { days: "5", date: day }, { date: day }, clock.getTime() + 20 * 60_000);
  seen.length = 0;
  await warmTodayRound(ctx, day, signal, deps);
  assert.equal(seen.filter((s) => s === "view:shortline_history").length, 4, "days=5 那份尽力版刚存,不重算;其余 4 份照算");
  // 尽力版存了 6 分钟了:再算一次看能不能补齐(页面这期间照样读尽力版)
  writeArchive(ctx, "shortline_history", { days: "5", date: day }, { date: day }, clock.getTime() + 14 * 60_000);
  seen.length = 0;
  await warmTodayRound(ctx, day, signal, deps);
  assert.equal(seen.filter((s) => s === "view:shortline_history").length, 5);
});

test("盘中一轮:只存真在看今天(live)的两屏", async () => {
  const ctx = ctxOf();
  const clock = at("2026-12-09T10:00:00");
  const asked: string[] = [];
  await warmLiveRound(ctx, signal, {
    now: () => clock,
    page: (async (_c: ServiceContext, req: { query: string; mode?: string }) => {
      asked.push(`${req.query}:${req.mode}`);
      return page(req.query, [], { review_date: "2026-12-09", live: req.query === "review_pulse" });
    }) as never,
  });
  assert.deepEqual(asked.sort(), ["market_snapshot:live", "review_pulse:live"]);
  assert.ok(readTodayFile(ctx, PAGE_LIVE_IDS.review_pulse!, { date: "2026-12-09", mode: "live" }));
  assert.equal(readTodayFile(ctx, PAGE_LIVE_IDS.market_snapshot!, { date: "2026-12-09", mode: "live" }), null, "解析出来不是盘中:不存");
});

test("常备节拍:盘中 90 秒、收盘后先 1 分钟后 2 分钟、齐了就停;收盘后干活时往日补数让路;休市日不算", async () => {
  assert.equal(todayPhase("10:00", true), "session");
  assert.equal(todayPhase("12:00", true), "idle");
  assert.equal(todayPhase("15:00", true), "settling");
  assert.equal(todayPhase("19:59", true), "settling");
  assert.equal(todayPhase("20:00", true), "idle");
  assert.equal(todayPhase("16:00", false), "closed_day");
  assert.equal(settlingDelay("15:10"), TODAY_CLOSE_FAST_MS);
  assert.equal(settlingDelay("16:10"), TODAY_CLOSE_MS);

  const ctx = ctxOf();
  resetTodayState();
  let clock = at("2026-12-09T10:00:00");
  let live = 0, rounds = 0, roundDone = false;
  const deps = {
    now: () => clock, tradingDay: async () => true,
    live: async () => { live++; }, round: async () => { rounds++; assert.ok(todayBusy(ctx.dataRoot), "干活时标着忙"); return roundDone; },
  };
  assert.equal(await todayOnce(ctx, signal, deps), TODAY_SESSION_MS);
  assert.equal(live, 1);
  clock = at("2026-12-09T15:05:00");
  assert.equal(await todayOnce(ctx, signal, deps), TODAY_CLOSE_FAST_MS);
  assert.equal(rounds, 1);
  assert.ok(todayBusy(ctx.dataRoot), "没齐:还忙着");
  // 往日补数这时候让路(连交易日历都不去取)
  let prepared = 0;
  await prepareOnce(ctx, signal, { windowOpen: () => true, tradingDates: ["2026-12-08"], now: () => clock,
    page: (async () => { prepared++; return {}; }) as never, fetch: (async () => { prepared++; return {}; }) as never, view: (async () => { prepared++; return {}; }) as never });
  assert.equal(prepared, 0, "今天的常备忙着:往日补数不做");
  roundDone = true;
  clock = at("2026-12-09T17:00:00");
  await todayOnce(ctx, signal, deps);
  assert.equal(todayBusy(ctx.dataRoot), false, "齐了:不再忙");
  // 休市日
  setTodayBusy(ctx.dataRoot, true);
  const closed = await todayOnce(ctx, signal, { ...deps, tradingDay: async () => false });
  assert.ok(closed >= 5 * 60_000);
  assert.equal(todayBusy(ctx.dataRoot), false);
  assert.equal(rounds, 2);
});

test("常备子进程:今天这一轮也在子进程里跑,参数不对就退出、算没齐", async () => {
  const ctx = ctxOf();
  assert.equal(await runDayInChild(ctx, "不是日期", signal, { mode: "today", limitMs: 30_000 }), false);
});

// ---------------------------------------------------------------- 取数快照

test("定稿快照:那天定稿以后取全了的快照不受缓存上限约束;定稿前取的、没取全的、没声明定稿时刻的都不算", () => {
  const snap = (fetched_at: string, status = "ok") => ({ schema: 1, key: "k", endpoint: "e", symbol: "", fetched_at, payload: { envelope: { status } } });
  assert.equal(settledSnapshot(snap("2026-12-08T15:40:00+08:00"), "2026-12-08", "15:30+08:00"), true);
  assert.equal(settledSnapshot(snap("2026-12-08T15:40:00+08:00"), "20261208", "15:30+08:00"), true, "日期认 YYYYMMDD");
  assert.equal(settledSnapshot(snap("2026-12-08T15:20:00+08:00"), "2026-12-08", "15:30+08:00"), false, "定稿前取的");
  assert.equal(settledSnapshot(snap("2026-12-08T15:40:00+08:00", "partial"), "2026-12-08", "15:30+08:00"), false, "没取全");
  assert.equal(settledSnapshot(snap("2026-12-08T15:40:00+08:00"), "2026-12-08", undefined), false, "没声明定稿时刻");
  assert.equal(settledSnapshot(snap("2026-12-08T15:40:00+08:00"), undefined, "15:30+08:00"), false, "不是按日期取的");
});

test("取数层:往日定稿后取全的炸板池快照过了缓存期也直接用,不去源站;定稿前取的照常重取", async () => {
  const { fetchEndpoint, repoRootFromHere } = await import("../src/service.ts");
  const { snapshotKey, resetSnapshotMemory } = await import("../src/snapshot.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-today-snap-"));
  const ctx: ServiceContext = { repoRoot: repoRootFromHere(), dataRoot: root, python: "/nonexistent/python", node: process.execPath };
  const put = (fetched_at: string) => {
    const key = snapshotKey("cn_review_broken_pool", "", { day: "2026-12-08" });
    fs.mkdirSync(path.join(root, "snapshots"), { recursive: true });
    fs.writeFileSync(path.join(root, "snapshots", `${key}.json`), JSON.stringify({ schema: 1, key, endpoint: "cn_review_broken_pool", symbol: "", fetched_at,
      payload: { envelope: { status: "ok", evidence: [{ field: "x", value: 1 }] }, exit_code: 0, out_dir: "", duration_ms: 1, stderr_tail: "", cached: false, fetched_at } }));
    resetSnapshotMemory();
  };
  put("2026-12-08T17:10:00+08:00");
  const r = await fetchEndpoint(ctx, { endpoint: "cn_review_broken_pool", args: { day: "2026-12-08" }, signal });
  assert.equal(r.cached, true, "定稿后取全的:直接用(缓存期 30 分钟早过了)");
  put("2026-12-08T14:00:00+08:00");
  await assert.rejects(fetchEndpoint(ctx, { endpoint: "cn_review_broken_pool", args: { day: "2026-12-08" }, signal }), "盘中取的:重取(这里没有解释器,取不到)");
  put("2026-12-08T16:00:00+08:00");
  await assert.rejects(fetchEndpoint(ctx, { endpoint: "cn_review_broken_pool", args: { day: "2026-12-08" }, signal }), "涨停池定稿(17:00)前取的:收盘后池子还在变,重取");
});

test("往日补数按时刻也让路:今天是交易日、收盘后常备还没收工时不起子进程(后台刚重启、还没标「忙」也一样)", async () => {
  const ctx = ctxOf();
  resetTodayState();
  let work = 0;
  const deps = { windowOpen: () => true, tradingDates: ["2026-12-08", "2026-12-09"],
    page: (async () => { work++; return {}; }) as never, fetch: (async () => { work++; return {}; }) as never, view: (async () => { work++; return {}; }) as never };
  await prepareOnce(ctx, signal, { ...deps, now: () => at("2026-12-09T16:00:00") });
  assert.equal(work, 0, "16:00:今天的常备在干活");
  await prepareOnce(ctx, signal, { ...deps, now: () => at("2026-12-09T20:00:00") });
  assert.ok(work > 0, "20:00 常备收工:补数接着补(今天没齐的也在内)");
});

test("龙虎榜旧仓清理:原来 16:00 就定稿存下的(可能是半张榜)口径版本加一后不再命中,起来时删掉;新的留着", async () => {
  const { archiveFile, purgeStale, ID_VERSIONS } = await import("../src/finance/review_archive.ts");
  const crypto = await import("node:crypto");
  const ctx = ctxOf();
  assert.ok(ID_VERSIONS.review_dragon);
  const q = { date: "2026-12-08" };
  writeArchive(ctx, "review_dragon", q, { date: "2026-12-08", rows: [1] });
  // 旧口径的文件名(没有单块版本)
  const oldSig = crypto.createHash("sha1").update(`2\u0000review_dragon\u0000${JSON.stringify(q)}`).digest("hex").slice(0, 16);
  const oldFile = path.join(ctx.dataRoot, "review-archive", "2026-12-08", `review_dragon-${oldSig}.json`);
  fs.writeFileSync(oldFile, JSON.stringify({ version: 2, id: "review_dragon", query: q, saved_at: "", result: { half: true } }));
  assert.notEqual(oldFile, archiveFile(ctx.dataRoot, "review_dragon", q));
  assert.equal(purgeStale(ctx.dataRoot, "review_dragon"), 1);
  assert.equal(fs.existsSync(oldFile), false);
  assert.ok(readComplete(ctx, "review_dragon", q), "新的留着");
  assert.equal(purgeStale(ctx.dataRoot, "review_dragon"), 0);
});

test("取数层:全市场龙虎榜按 trade_date 认定稿时刻 —— 傍晚以前取的半张榜过了 18:30 不再当那天的数据", async () => {
  const { fetchEndpoint, repoRootFromHere } = await import("../src/service.ts");
  const { snapshotKey, resetSnapshotMemory } = await import("../src/snapshot.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-today-lhb-"));
  const ctx: ServiceContext = { repoRoot: repoRootFromHere(), dataRoot: root, python: "/nonexistent/python", node: process.execPath };
  const put = (fetched_at: string) => {
    const key = snapshotKey("em_daily_dragon_tiger", "", { trade_date: "2026-12-08" });
    fs.mkdirSync(path.join(root, "snapshots"), { recursive: true });
    fs.writeFileSync(path.join(root, "snapshots", `${key}.json`), JSON.stringify({ schema: 1, key, endpoint: "em_daily_dragon_tiger", symbol: "", fetched_at,
      payload: { envelope: { status: "ok", evidence: [{ field: "x", value: 1 }] }, exit_code: 0, out_dir: "", duration_ms: 1, stderr_tail: "", cached: false, fetched_at } }));
    resetSnapshotMemory();
  };
  put("2026-12-08T19:00:00+08:00");
  assert.equal((await fetchEndpoint(ctx, { endpoint: "em_daily_dragon_tiger", args: { trade_date: "2026-12-08" }, signal })).cached, true);
  put("2026-12-08T16:47:00+08:00");
  await assert.rejects(fetchEndpoint(ctx, { endpoint: "em_daily_dragon_tiger", args: { trade_date: "2026-12-08" }, signal }), "16:47 取的:重取");
});
