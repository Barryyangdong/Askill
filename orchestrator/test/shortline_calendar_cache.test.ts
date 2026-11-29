import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import { cachedCalendar, rememberCalendar, resetCalendarCache, sessionPhaseAt, tradingDatesOf } from "../src/finance/shortline/calendar_cache.ts";
import { clockOf, fetchTodayCalendar } from "../src/finance/shortline/intraday.ts";
import type { ServiceContext } from "../src/service.ts";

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

test("没取到不缓存;非今天的查询(测试 / 回放)不进缓存", async () => {
  resetCalendarCache();
  const ctx = ctxOf();
  const today = clockOf(new Date()).day;
  let calls = 0;
  const bad = async () => { calls++; return { envelope: { status: "failed", evidence: [] } }; };
  assert.equal(await fetchTodayCalendar(ctx, today, bad, new AbortController().signal), null);
  assert.equal(await fetchTodayCalendar(ctx, today, bad, new AbortController().signal), null);
  assert.equal(calls, 2);
  calls = 0;
  const past = async () => { calls++; return { envelope: envelope("2026-01-05", "trading") }; };
  assert.equal((await fetchTodayCalendar(ctx, "2026-01-05", past, new AbortController().signal))?.session_phase, "trading");
  await fetchTodayCalendar(ctx, "2026-01-05", past, new AbortController().signal);
  assert.equal(calls, 2);
  resetCalendarCache();
});

test("交易日列表:只收合法日期并升序", () => {
  assert.deepEqual(tradingDatesOf({ extra: { trading_dates: ["2026-01-03", "x", 5, "2026-01-02"] } }), ["2026-01-02", "2026-01-03"]);
  assert.deepEqual(tradingDatesOf({}), []);
  rememberCalendar("/r", "2026-01-02", { last_trading_day: "2026-01-02", previous_trading_day: "2026-01-01", is_today_trading_day: false, session_phase: "non_trading_day" }, []);
  assert.equal(cachedCalendar("/r", "2026-01-02", "10:00")?.facts.session_phase, "non_trading_day");
  resetCalendarCache();
});
