import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import { BACKGROUND_PROCESS_ENV } from "../src/background_services.ts";
import { CALENDAR_RETRY_MS, cachedCalendar, calendarPublishedElsewhere, markCalendarPublisher, rememberCalendar, resetCalendarCache, sessionPhaseAt, tradingDatesOf } from "../src/finance/shortline/calendar_cache.ts";
import { clockOf, fetchTodayCalendar } from "../src/finance/shortline/intraday.ts";
import { startTradeCalendar, tradeCalendarView } from "../src/finance/trade_calendar.ts";
import { fetchEndpoint, type ServiceContext } from "../src/service.ts";

const ctxOf = (): ServiceContext => ({ repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-cal-")), python: "python3", node: process.execPath } as ServiceContext);

function envelope(day: string, phase: string, trading = true) {
  const ev = (field: string, value: unknown) => ({ field, value, period: day });
  return { status: "ok", evidence: [ev("last_trading_day", day), ev("previous_trading_day", "2026-01-01"), ev("is_today_trading_day", trading), ev("session_phase", phase)],
    extra: { trading_dates: ["2026-01-01", day] } };
}

test("交易时段按北京时间现算,与取数器同一规则", () => {
  assert.equal(sessionPhaseAt(false, "10:00"), "non_trading_day");
  assert.equal(sessionPhaseAt(true, "09:29"), "pre_open");
  assert.equal(sessionPhaseAt(true, "09:30"), "trading");
  assert.equal(sessionPhaseAt(true, "14:59"), "trading");
  assert.equal(sessionPhaseAt(true, "15:00"), "post_close");
});

test("今天的日历取到一次就按天缓存:后续调用不再起取数进程,session_phase 按此刻现算", async () => {
  resetCalendarCache();
  const ctx = ctxOf();
  const today = clockOf(new Date()).day;
  let calls = 0;
  const fetch = async () => { calls++; return { envelope: envelope(today, "pre_open") }; };
  const first = await fetchTodayCalendar(ctx, today, fetch, new AbortController().signal);
  assert.equal(first?.last_trading_day, today);
  for (let i = 0; i < 5; i++) {
    const again = await fetchTodayCalendar(ctx, today, fetch, new AbortController().signal);
    assert.equal(again?.last_trading_day, today);
    assert.equal(again?.session_phase, sessionPhaseAt(true, clockOf(new Date()).hm), "时段按此刻算,不沿用取数那一刻");
  }
  assert.equal(calls, 1);
  assert.deepEqual(cachedCalendar(ctx.dataRoot, today, "10:00")?.tradingDates, ["2026-01-01", today]);
  assert.equal(cachedCalendar(ctx.dataRoot, "1999-01-01", "10:00"), null, "跨日失效");
  resetCalendarCache();
});

test("没取到:一起来的只取一次,冷却期内不再取,过了冷却再取;非今天的查询(测试 / 回放)不进共用的那份", async (t) => {
  resetCalendarCache();
  const ctx = ctxOf();
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T10:00:00+08:00") });
  const today = "2026-12-24", signal = new AbortController().signal;
  let calls = 0, up = false;
  const fetch = async () => { calls++; if (!up) throw new Error("源站断了"); return { envelope: envelope(today, "trading") }; };
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => fetchTodayCalendar(ctx, today, fetch, signal))), [null, null, null]);
  assert.equal(calls, 1, "同时来的一起等一次");
  up = true;
  t.mock.timers.tick(CALENDAR_RETRY_MS - 1_000);
  assert.equal(await fetchTodayCalendar(ctx, today, fetch, signal), null);
  assert.equal(calls, 1, "冷却期内不再取");
  t.mock.timers.tick(1_000);
  assert.equal((await fetchTodayCalendar(ctx, today, fetch, signal))?.last_trading_day, today);
  assert.equal(calls, 2);

  calls = 0;
  const past = async () => { calls++; return { envelope: envelope("2026-01-05", "trading") }; };
  assert.equal((await fetchTodayCalendar(ctx, "2026-01-05", past, signal))?.session_phase, "trading");
  await fetchTodayCalendar(ctx, "2026-01-05", past, signal);
  assert.equal(calls, 2);
  assert.equal(cachedCalendar(ctx.dataRoot, today, "10:00")?.day, today, "今天那份没被冲掉");
  resetCalendarCache();
});

test("取消只是这一次不等了,那次照样取完给别处用", async () => {
  resetCalendarCache();
  const ctx = ctxOf(), today = clockOf(new Date()).day;
  let done = () => {};
  const fetch = async () => { await new Promise<void>((r) => { done = r; }); return { envelope: envelope(today, "pre_open") }; };
  const left = new AbortController();
  const first = fetchTodayCalendar(ctx, today, fetch, left.signal);
  const second = fetchTodayCalendar(ctx, today, fetch, new AbortController().signal);
  left.abort();
  await assert.rejects(first, { name: "AbortError" });
  done();
  assert.equal((await second)?.last_trading_day, today);
  resetCalendarCache();
});

test("跨天换新:过了零点昨天那份不作数,重新取当天的", async (t) => {
  resetCalendarCache();
  const ctx = ctxOf(), signal = new AbortController().signal;
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T23:59:00+08:00") });
  const asked: string[] = [];
  const fetch = async () => { const day = clockOf(new Date()).day; asked.push(day); return { envelope: envelope(day, "pre_open") }; };
  await fetchTodayCalendar(ctx, "2026-12-24", fetch, signal);
  t.mock.timers.tick(2 * 60_000);
  assert.equal(cachedCalendar(ctx.dataRoot, "2026-12-25", "00:01"), null);
  assert.equal((await fetchTodayCalendar(ctx, "2026-12-25", fetch, signal))?.last_trading_day, "2026-12-25");
  assert.deepEqual(asked, ["2026-12-24", "2026-12-25"]);
  resetCalendarCache();
});

test("后台在别的进程:API 进程从不取数,只读后台存好的那份;重启后读文件,不重新取", async (t) => {
  resetCalendarCache();
  const ctx = ctxOf(), today = clockOf(new Date()).day, signal = new AbortController().signal;
  const saved = process.env[BACKGROUND_PROCESS_ENV];
  process.env[BACKGROUND_PROCESS_ENV] = "separate";
  t.after(() => { if (saved === undefined) delete process.env[BACKGROUND_PROCESS_ENV]; else process.env[BACKGROUND_PROCESS_ENV] = saved; resetCalendarCache(); });
  let calls = 0;
  const fetch = async () => { calls++; return { envelope: envelope(today, "pre_open") }; };
  assert.equal(await fetchTodayCalendar(ctx, today, fetch, signal), null);
  await assert.rejects(tradeCalendarView(ctx, signal), /交易日历暂未核对/);
  assert.equal(calls, 0);
  // 后台进程:负责取的那个
  markCalendarPublisher(ctx.dataRoot, true);
  assert.equal((await fetchTodayCalendar(ctx, today, fetch, signal))?.last_trading_day, today);
  assert.equal(calls, 1);
  assert.equal(fs.statSync(path.join(ctx.dataRoot, "trade-calendar", "today.json")).mode & 0o777, 0o600);
  // 换一个进程(内存是空的、不负责取):读到同一份
  resetCalendarCache();
  const facts = await fetchTodayCalendar(ctx, today, fetch, signal);
  assert.equal(facts?.session_phase, sessionPhaseAt(true, clockOf(new Date()).hm), "时段按此刻算");
  assert.deepEqual((await tradeCalendarView(ctx, signal)).trading_dates, ["2026-01-01", today]);
  // 取数层要这个端点的也回这份,时段换成此刻的
  const r = await fetchEndpoint(ctx, { endpoint: "fetch_trade_calendar", symbol: "300308", consistency: { mode: "fresh" } });
  assert.equal(r.cached, true);
  assert.equal((r.envelope as { evidence: { field: string; value: unknown }[] }).evidence.find((e) => e.field === "session_phase")?.value, facts?.session_phase);
  assert.equal(calls, 1);
});

test("后台服务:起来就把今天那份取好存成文件,停了就不再是负责取的", async (t) => {
  resetCalendarCache();
  const ctx = ctxOf(), today = clockOf(new Date()).day;
  rememberCalendar(ctx.dataRoot, today, { last_trading_day: today, previous_trading_day: "2026-01-01", is_today_trading_day: true, session_phase: "unknown" }, ["2026-01-01", today]);
  const env = { [BACKGROUND_PROCESS_ENV]: "separate" } as NodeJS.ProcessEnv;
  const stop = startTradeCalendar(ctx, 5);
  t.after(() => { stop(); resetCalendarCache(); });
  assert.equal(calendarPublishedElsewhere(ctx.dataRoot, env), false);
  const file = path.join(ctx.dataRoot, "trade-calendar", "today.json");
  for (let i = 0; i < 100 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal((JSON.parse(fs.readFileSync(file, "utf8")) as { day: string }).day, today);
  stop();
  assert.equal(calendarPublishedElsewhere(ctx.dataRoot, env), true);
});

test("交易日列表:只收合法日期并升序", () => {
  assert.deepEqual(tradingDatesOf({ extra: { trading_dates: ["2026-01-03", "x", 5, "2026-01-02"] } }), ["2026-01-02", "2026-01-03"]);
  assert.deepEqual(tradingDatesOf({}), []);
  rememberCalendar("/r", "2026-01-02", { last_trading_day: "2026-01-02", previous_trading_day: "2026-01-01", is_today_trading_day: false, session_phase: "non_trading_day" }, []);
  assert.equal(cachedCalendar("/r", "2026-01-02", "10:00")?.facts.session_phase, "non_trading_day");
  resetCalendarCache();
});
