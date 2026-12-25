/**
 * 交易日清单后台常备(index_days.ts):有现成的直接读、不问源站;说不准才取一次、各页共用;
 * 取不到时不回一个漏了几天的窗口;后台什么时候该去取。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { indexDays, indexDaysDeps, indexDaysDue, refreshIndexDays, resetIndexDays } from "../src/finance/shortline/index_days.ts";
import { tradeWindow } from "../src/finance/shortline/history.ts";
import { inTodayRound, probesHold, traceBlock } from "../src/finance/shortline/day_inputs.ts";
import { rememberCalendar, resetCalendarCache } from "../src/finance/shortline/calendar_cache.ts";
import { resetStockCacheMemory, writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import type { ServiceContext } from "../src/service.ts";

const never = new AbortController().signal;
const at = (s: string) => new Date(`${s}:00+08:00`);

/** 假上游:回 rows() 给的日子,记次数 */
async function withFake(fn: (h: { ctx: ServiceContext; calls: unknown[]; set: (days: string[] | null) => void }) => Promise<void>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-idx-"));
  const ctx = { repoRoot: root, dataRoot: root, python: "false", node: process.execPath } as ServiceContext;
  let days: string[] | null = null;
  const calls: unknown[] = [];
  const real = indexDaysDeps.fetch;
  indexDaysDeps.fetch = (async (_c: ServiceContext, req: { args?: unknown }) => {
    calls.push(req.args);
    await new Promise((r) => setTimeout(r, 5));
    if (!days) throw new Error("源站没回");
    fs.mkdirSync(path.join(root, "mcp", "default", "raw"), { recursive: true });
    const ref = `raw/extracted_k_${calls.length}.json`;
    fs.writeFileSync(path.join(root, "mcp", "default", ref), JSON.stringify({ rows: days.map((date) => ({ date, close: 1 })) }));
    return { envelope: { status: "ok", evidence: [{ raw_ref: ref }] }, exit_code: 0, out_dir: "mcp/default", duration_ms: 1, stderr_tail: "", cached: false, fetched_at: "" };
  }) as unknown as typeof real;
  resetIndexDays(); resetStockCacheMemory(); resetCalendarCache();
  try { await fn({ ctx, calls, set: (d) => { days = d; } }); }
  finally { indexDaysDeps.fetch = real; resetIndexDays(); resetStockCacheMemory(); resetCalendarCache(); fs.rmSync(root, { recursive: true, force: true }); }
}
const WEEK = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"];

test("第一次取一次存下,同时来的共用;之后往日窗口都从清单里出,不再问源站", async () => {
  await withFake(async ({ ctx, calls, set }) => {
    set(WEEK);
    const now = at("2026-12-18T16:00");
    const [a, b] = await Promise.all([indexDays(ctx, "2026-12-18", never, now), indexDays(ctx, "2026-12-17", never, now)]);
    assert.deepEqual(a, WEEK);
    assert.deepEqual(b, WEEK);
    assert.equal(calls.length, 1);
    assert.deepEqual(await tradeWindow(ctx, "2026-12-18", 4, never), { window: WEEK.slice(1), gap: null, targetPresent: true });
    assert.equal(calls.length, 1);
  });
});

test("收盘后取的清单,周末、下周一盘前都算数:不问源站;今天还没有就照实说没有", async () => {
  await withFake(async ({ ctx, calls, set }) => {
    set(WEEK);
    await refreshIndexDays(ctx, at("2026-12-18T15:10"));
    for (const t of ["2026-12-19T11:00", "2026-12-20T23:00", "2026-12-21T09:00"]) {
      assert.equal((await indexDays(ctx, t.slice(0, 10), never, at(t))).at(-1), "2026-12-18", t);
    }
    assert.equal(calls.length, 1);
  });
});

test("盘中今天还没出现、清单又旧了:取一次;今天出现以后一整天都不再取", async () => {
  await withFake(async ({ ctx, calls, set }) => {
    set(WEEK);
    await refreshIndexDays(ctx, at("2026-12-18T15:10"));
    set([...WEEK, "2026-12-21"]);
    assert.equal((await indexDays(ctx, "2026-12-21", never, at("2026-12-21T09:31"))).at(-1), "2026-12-21");
    assert.equal(calls.length, 2);
    for (const t of ["2026-12-21T10:30", "2026-12-21T14:59", "2026-12-21T20:00"]) await indexDays(ctx, "2026-12-21", never, at(t));
    assert.equal(calls.length, 2);
  });
});

test("源站取不到:只差今天就用手上的,一分钟内不再问;可能漏了往日的当没取到,不回残缺的窗口", async () => {
  await withFake(async ({ ctx, calls, set }) => {
    set(WEEK);
    await refreshIndexDays(ctx, at("2026-12-18T15:10"));
    set(null);
    const mon = at("2026-12-21T09:40");
    assert.deepEqual(await indexDays(ctx, "2026-12-21", never, mon), WEEK);
    assert.deepEqual(await indexDays(ctx, "2026-12-21", never, new Date(mon.getTime() + 30_000)), WEEK);
    assert.equal(calls.length, 2, "刚失败过,不再问");
    // 后台停了一整天:周二看,清单里没有周一
    assert.deepEqual(await indexDays(ctx, "2026-12-22", never, at("2026-12-22T09:00")), []);
    assert.deepEqual(await indexDays(ctx, "2026-12-17", never, at("2026-12-22T09:00")), WEEK, "看清单以内的日子照样说得准");
  });
});

test("源站回得比手上的旧:不盖掉", async () => {
  await withFake(async ({ ctx, set }) => {
    set(WEEK);
    await refreshIndexDays(ctx, at("2026-12-18T15:10"));
    set(WEEK.slice(0, -1));
    assert.equal(await refreshIndexDays(ctx, at("2026-12-18T16:10")), false);
    assert.deepEqual(await indexDays(ctx, "2026-12-18", never, at("2026-12-18T16:11")), WEEK);
  });
});

test("请求取消:只是这一次不等,那次取数照样做完存下", async () => {
  await withFake(async ({ ctx, calls, set }) => {
    set(WEEK);
    const ac = new AbortController();
    const p = indexDays(ctx, "2026-12-18", ac.signal, at("2026-12-18T16:00"));
    ac.abort(new Error("走了"));
    await assert.rejects(p, /走了/);
    await refreshIndexDays(ctx, at("2026-12-18T16:00"));
    assert.equal(calls.length, 1);
  });
});

test("后台节拍:没有清单马上取;盘前不取;盘中等今天出现;出现后停;收盘后再取一次;休市日不追着问", async () => {
  await withFake(async ({ ctx }) => {
    const due = (t: string) => indexDaysDue(ctx, at(t)).due;
    assert.equal(due("2026-12-21T08:00"), true);
    writeStockCache(ctx, null, "index-days", WEEK, at("2026-12-18T15:10").getTime());
    assert.equal(due("2026-12-21T08:00"), false);
    assert.ok(indexDaysDue(ctx, at("2026-12-21T09:13")).nextMs <= 121_000, "09:15 要醒过来");
    assert.equal(due("2026-12-21T09:20"), true);
    writeStockCache(ctx, null, "index-days", [...WEEK, "2026-12-21"], at("2026-12-21T09:31").getTime());
    assert.equal(due("2026-12-21T11:00"), false);
    assert.equal(due("2026-12-21T15:06"), true);
    writeStockCache(ctx, null, "index-days", [...WEEK, "2026-12-21"], at("2026-12-21T15:06").getTime());
    assert.equal(due("2026-12-21T22:00"), false);
    rememberCalendar(ctx.dataRoot, "2026-12-22", { is_today_trading_day: false } as never, [...WEEK, "2026-12-21"]);
    assert.equal(due("2026-12-22T10:00"), false, "日历说今天休市");
  });
});

test("复盘常备核对输入:清单没变不重算,多了今天就要重算", async () => {
  await withFake(async ({ ctx, set }) => {
    set(WEEK);
    await refreshIndexDays(ctx, new Date());
    const { probes } = await inTodayRound("2026-12-18", () => traceBlock(() => tradeWindow(ctx, "2026-12-18", 3, never)));
    assert.equal(await inTodayRound("2026-12-18", () => probesHold(ctx, probes, "16:00", never)), true);
    writeStockCache(ctx, null, "index-days", [...WEEK, "2026-12-21"]);
    assert.equal(await inTodayRound("2026-12-18", () => probesHold(ctx, probes, "16:00", never)), false);
  });
});
