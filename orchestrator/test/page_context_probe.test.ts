import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FINANCE_PAGE_CONTEXT } from "../src/finance/page_queries.ts";
import { rememberCalendar, resetCalendarCache } from "../src/finance/shortline/calendar_cache.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import { calendarFromEnvelope } from "../src/finance/session.ts";

test("复盘页的上下文:当天日历取过一次就不再现取,此刻的时段本地现算", async () => {
  resetCalendarCache();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-probe-"));
  const ctx = { repoRoot: root, dataRoot: root, python: "/nonexistent/python", node: process.execPath };
  const clock = clockOf(new Date());
  rememberCalendar(root, clock.day, { last_trading_day: clock.day, previous_trading_day: "2026-01-02", is_today_trading_day: true, session_phase: "pre_open" }, []);
  const t = Date.now();
  const env = await FINANCE_PAGE_CONTEXT.probe!(ctx, undefined);
  assert.ok(Date.now() - t < 500, "没去取数");
  const facts = calendarFromEnvelope(env as never)!;
  assert.equal(facts.last_trading_day, clock.day);
  const want = clock.hm < "09:30" ? "pre_open" : clock.hm < "15:00" ? "trading" : "post_close";
  assert.equal(facts.session_phase, want, "时段按此刻现算,不是缓存时的那个");
  assert.ok(FINANCE_PAGE_CONTEXT.resolve(env, undefined), "解析得出业务日");
  resetCalendarCache();
});

test("复盘页看往日:早于默认复盘日的日期照用;更晚的不改默认;日期写法不对直接拒", async () => {
  const env = { status: "ok", evidence: Object.entries({ last_trading_day: "2026-12-09", previous_trading_day: "2026-12-08", is_today_trading_day: true, session_phase: "post_close" }).map(([field, value]) => ({ field, value })) };
  const past = FINANCE_PAGE_CONTEXT.resolve(env, undefined, "2026-11-20")!;
  assert.equal(past.values.review_date, "2026-11-20");
  assert.deepEqual(past.inject, { date: "2026-11-20", date_compact: "20261120" });
  assert.equal(FINANCE_PAGE_CONTEXT.resolve(env, undefined, "2026-12-10")!.values.review_date, "2026-12-09", "今天还没收盘:照旧看上一个交易日");
  assert.equal(FINANCE_PAGE_CONTEXT.resolve(env, undefined)!.values.review_date, "2026-12-09");
  const { pageQuery, ServiceError } = await import("../src/service.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-probe-"));
  await assert.rejects(pageQuery({ repoRoot: root, dataRoot: root, python: "/nonexistent/python", node: process.execPath }, { query: "review_limits", day: "20261120" }),
    (e: unknown) => e instanceof ServiceError && e.code === "bad_day");
});

test("整屏查询:还没到的、不是交易日的直接拒绝并写明;交易日、日历窗口以外的工作日、没指定日期的放行", async () => {
  resetCalendarCache();
  const { ServiceError } = await import("../src/service.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-probe-"));
  const ctx = { repoRoot: root, dataRoot: root, python: "/nonexistent/python", node: process.execPath };
  const today = clockOf(new Date()).day;
  const back = (n: number) => new Date(Date.parse(today) - n * 86_400_000).toISOString().slice(0, 10);
  const weekday = (d: string) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
  const ask = async (requestedDay?: string, mode?: string) => FINANCE_PAGE_CONTEXT.guard!(ctx, { query: "review_limits", requestedDay, mode, refresh: false, context: {}, inject: {}, blockArgs: {} } as never);
  const refused = (why: RegExp) => (e: unknown) => e instanceof ServiceError && e.code === "bad_query" && why.test(e.message);
  const work = Array.from({ length: 30 }, (_, i) => back(i + 1)).filter(weekday).sort();
  const holiday = work.at(-3)!, saturday = Array.from({ length: 90 }, (_, i) => back(i + 60)).find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 6)!;
  // 日历没取到:只拦确定不行的
  await assert.rejects(ask(back(-1)), refused(/还没到/));
  await assert.rejects(ask(saturday), refused(/不是交易日/));
  await ask(holiday);
  // 取到了:按日历
  rememberCalendar(root, today, { last_trading_day: work.at(-1)!, previous_trading_day: work.at(-2)!, is_today_trading_day: false, session_phase: "non_trading_day" }, work.filter((d) => d !== holiday));
  await assert.rejects(ask(holiday), refused(/不是交易日/));
  await ask(work.at(-2));
  await ask(Array.from({ length: 10 }, (_, i) => back(i + 100)).find(weekday));
  await ask(undefined);
  await ask(back(-1), "live");
  resetCalendarCache();
});
