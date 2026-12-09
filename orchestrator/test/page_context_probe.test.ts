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

test("复盘页看往日:早于默认复盘日的日期照用;更晚的、盘中看今天都不改默认;日期写法不对直接拒", async () => {
  const env = { status: "ok", evidence: Object.entries({ last_trading_day: "2026-12-09", previous_trading_day: "2026-12-08", is_today_trading_day: true, session_phase: "post_close" }).map(([field, value]) => ({ field, value })) };
  const past = FINANCE_PAGE_CONTEXT.resolve(env, undefined, "2026-11-20")!;
  assert.equal(past.values.review_date, "2026-11-20");
  assert.deepEqual(past.inject, { date: "2026-11-20", date_compact: "20261120" });
  assert.equal(FINANCE_PAGE_CONTEXT.resolve(env, undefined, "2026-12-10")!.values.review_date, "2026-12-09", "未来的日子不当复盘");
  assert.equal(FINANCE_PAGE_CONTEXT.resolve(env, undefined)!.values.review_date, "2026-12-09");
  const { pageQuery, ServiceError } = await import("../src/service.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-probe-"));
  await assert.rejects(pageQuery({ repoRoot: root, dataRoot: root, python: "/nonexistent/python", node: process.execPath }, { query: "review_limits", day: "20261120" }),
    (e: unknown) => e instanceof ServiceError && e.code === "bad_day");
});
