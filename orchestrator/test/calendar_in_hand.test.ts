/**
 * 事件日历在页面请求里不等上游:有现成的不取数;旧的先用、后台补;缺的写「正在取」;
 * 点「重新取数」只认那一刻以后取的;刚加自选就开始补;只写只数,不带出哪几只是持仓。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { fillLater, lastFailure, resetCalendarSources } from "../src/finance/calendar_sources.ts";
import { eventCalendar, type CalendarEvent, type CalendarResult } from "../src/finance/events.ts";
import { beijingMs } from "../src/finance/shortline/settle_clock.ts";
import { resetDossierDays } from "../src/finance/shortline/dossier_days.ts";
import { resetIndexDays } from "../src/finance/shortline/index_days.ts";
import { resetRefresh } from "../src/finance/shortline/stale_refresh.ts";
import { resetStockCacheMemory, writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import { writeArchive } from "../src/finance/review_archive.ts";
import { ServiceError, ledgerUpsert } from "../src/service.ts";
import { runViewAction } from "../src/views.ts";
import "../src/finance/watchlist.ts";
import { fakeUpstream, until, type FakeCtx } from "./helpers/fake_upstream.ts";

const DAY = 86_400_000;
const none = new AbortController().signal;
const iso = (t: number) => new Date(t).toISOString();
const dayOf = (t: number) => iso(t + 8 * 3_600_000).slice(0, 10);
const TODAY = dayOf(Date.now());
const day = (n: number) => dayOf(Date.now() + n * DAY);

const disclosure = (date: string) => ({ status: "ok", evidence: [{ field: "next_report_appoint_date", value: date, period: "2026-12-31", fetched_at: iso(Date.now()) }] });
const lockup = (date: string) => ({ status: "ok", evidence: [{ field: "lockup_able_shares", value: 100, period: date, note: "待解禁:定增", fetched_at: iso(Date.now()) }] });
const dividend = { status: "ok", evidence: [{ field: "other", value: 1 }] };
const REPLY = { next_disclosure: disclosure(day(5)), em_lockup_expiry: lockup(day(6)), em_dividend_history: dividend };
const macro = (date: string): CalendarEvent => ({ date, kind: "macro", symbol: null, name: "中国", title: "光伏产业大会", detail: [], source: "华尔街见闻", fetched_at: null, themes: [], major: false });

function reset() { resetRefresh(); resetCalendarSources(); resetDossierDays(); resetIndexDays(); resetStockCacheMemory(); }
async function run(fn: (ctx: FakeCtx, ask: (q?: Record<string, string>) => Promise<CalendarResult>) => Promise<void>) {
  const ctx = fakeUpstream({ reply: REPLY });
  reset();
  try { await fn(ctx, (q = {}) => eventCalendar(ctx, q, none)); }
  finally { await new Promise((r) => setTimeout(r, 50)); reset(); ctx.close(); }
}
const settled = async (ask: () => Promise<CalendarResult>) => {
  let r = await ask();
  await until(async () => !(r = await ask()).stale, "日历补齐");
  return r;
};
const kinds = (r: CalendarResult) => r.events.map((e) => e.kind).sort();

test("第一次:马上回来写「正在取」,补齐后有事件;再打开不再取数", async () => {
  await run(async (ctx, ask) => {
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "300308", name: "中际旭创", shares: 1, cost: 1 } });
    const q = { macro: "0" };
    const first = await ask(q);
    assert.equal(first.stale, true);
    assert.deepEqual(first.events, []);
    assert.deepEqual(first.gaps, ["还有 1 只股票的预约披露、解禁、分红正在取,取到就补上"]);
    assert.ok(!first.gaps.join().includes("300308"), "这句会给 AI,不带出哪只是持仓");
    const full = await settled(() => ask(q));
    assert.deepEqual(kinds(full), ["disclosure", "lockup"]);
    assert.deepEqual(full.gaps, []);
    const calls = ctx.calls().length;
    assert.equal(calls, 3, "每张表只取一次");
    assert.equal((await ask(q)).stale, undefined);
    assert.equal(ctx.calls().length, calls);
  });
});

test("过期的先用、后台补;旧表不拿来说「过了预约日还没披露」", async () => {
  await run(async (ctx, ask) => {
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "300308", name: "中际旭创", shares: 1, cost: 1 } });
    // 预约日是昨天、今天取的表:够新时算逾期
    ctx.set({ reply: { ...REPLY, next_disclosure: disclosure(day(-1)) } });
    assert.equal((await settled(() => ask({ macro: "0" }))).overdue.length, 1);
    const calls = ctx.calls().length;
    // 七小时以后看
    resetRefresh();
    const later = await eventCalendar(ctx, { macro: "0" }, none, new Date(Date.now() + 7 * 3_600_000));
    assert.equal(later.stale, true);
    assert.deepEqual(kinds(later), ["lockup"], "旧的照用");
    assert.deepEqual(later.overdue, []);
    assert.deepEqual(later.gaps, []);
    assert.equal(ctx.calls().length, calls, "回来的时候还没有新的取数完成");
  });
});

test("点「重新取数」:马上回手上的;带 since 接着要,全部重取完才算新", async () => {
  await run(async (ctx, ask) => {
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "300308", name: "中际旭创", shares: 1, cost: 1 } });
    await settled(() => ask({ macro: "0" }));
    resetRefresh();
    ctx.set({ reply: { ...REPLY, em_lockup_expiry: lockup(day(9)) } });
    const calls = ctx.calls().length;
    const r = await ask({ macro: "0", refresh: "1" });
    assert.equal(r.stale, true);
    assert.deepEqual(kinds(r), ["disclosure", "lockup"], "先摆着原来的");
    const after = await settled(() => ask({ macro: "0", since: r.generated_at }));
    assert.equal(after.events.find((e) => e.kind === "lockup")!.date, day(9));
    assert.equal(ctx.calls().length, calls + 3);
    await assert.rejects(ask({ since: "昨天" }), /since/);
  });
});

test("取不到:试过以后写原因,几分钟内不再追着问;手上有旧的就用旧的", async () => {
  await run(async (ctx, ask) => {
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "300308", name: "中际旭创", shares: 1, cost: 1 } });
    ctx.set({ reply: {} });
    const r = await settled(() => ask({ macro: "0" }));
    assert.deepEqual(r.gaps, ["中际旭创 300308 分红送转:没取到(源站没回)", "中际旭创 300308 限售解禁:没取到(源站没回)", "中际旭创 300308 预约披露:没取到(源站没回)"]);
    const calls = ctx.calls().length;
    resetRefresh();
    await ask({ macro: "0" });
    await new Promise((s) => setTimeout(s, 100));
    assert.equal(ctx.calls().length, calls);
  });
});

test("后台补取到了时限(刚装好那几分钟排不到):写等了多久没取完,不照抄内部的「取数已取消」", async () => {
  reset();
  try {
    assert.equal(fillLater("时限", async () => { throw new ServiceError("cancelled", "取数已取消"); }), true);
    await until(async () => lastFailure("时限") !== "", "记下原因");
    assert.equal(lastFailure("时限"), "等了 3 分钟没取完");
  } finally { reset(); }
});

test("宏观:旧的先用、后台补未来 90 天;题材的涨停只数读数据仓里的名单,几种写法并在一起数,不现取", async () => {
  await run(async (ctx, ask) => {
    const prev = day(-1);
    writeStockCache(ctx, null, "index-days", [day(-3), day(-2), prev, TODAY], Date.now());
    const ladder = (d: string, tags: string[]) => ({ status: "ok", evidence: [], extra: { result: { date: d, ladder: { available: true, total_limit_up: tags.length, reason_available: true, reason_missing: [], prev_available: true,
      levels: [{ boards: 1, stocks: tags.map((t, i) => ({ code: `60000${i}`, name: `票${i}`, boards: 1, first_seal: "093000", tags: [t] })), fell: [] }] } } } });
    // 今天「光伏」2 只、「光伏玻璃」1 只、「股份回购」1 只:日历上的「光伏」说的是整条线的 3 只
    for (const [d, tags] of [[day(-3), ["光伏"]], [day(-2), ["光伏"]], [prev, ["光伏"]], [TODAY, ["光伏", "光伏", "光伏玻璃", "股份回购"]]] as const) {
      writeArchive(ctx, "page_shortline_ladder", { date: d }, { blocks: [{ id: "ladder", envelope: ladder(d, [...tags]) }] });
    }
    writeStockCache(ctx, null, "macro", { from: prev, to: day(20), events: [macro(prev), macro(day(3))] }, beijingMs(prev, "10:00") - 2 * DAY);
    const r = await ask({ days: "30" });
    assert.equal(r.stale, true);
    assert.deepEqual(r.events.map((e) => [e.date, e.themes]), [[day(3), [{ name: "光伏", limit_up: 3 }]]]);
    assert.equal(r.catalyst_date, TODAY);
    assert.deepEqual(r.gaps, [`宏观日历:${day(20)} 以后的正在取,取到就补上`]);
    await until(() => ctx.calls().some((c) => c.ep === "macro_calendar"));
    assert.equal(ctx.calls().find((c) => c.ep === "macro_calendar")!.args.end, day(90));
  });
});

test("加自选(整批、单条)时后台就开始取它的公告,打开日历已经有了;不因此变慢", async () => {
  await run(async (ctx, ask) => {
    await runViewAction(ctx, "watchlist", { action: "add", symbols: ["300308"] }, none);
    await until(() => ctx.calls().length === 3, "加自选后的取数");
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "600519", name: "贵州茅台" } });
    await until(() => ctx.calls().filter((c) => c.sym === "600519").length === 3, "单条加自选后的取数");
    writeStockCache(ctx, null, "names", { "300308": "中际旭创" });
    const calls = ctx.calls().length;
    const r = await settled(() => ask({ macro: "0" }));   // 电脑忙时最后一份可能还没存好,等它一下
    assert.equal(ctx.calls().length, calls, "加自选那时取的就够了,打开日历不再取");
    assert.equal(r.events.length, 4);
  });
});
