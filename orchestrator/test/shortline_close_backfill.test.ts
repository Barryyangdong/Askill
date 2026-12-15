import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { resetCalendarCache } from "../src/finance/shortline/calendar_cache.ts";
import {
  backfillCandidates, backfillWindowOpen, closeBackfill, kickCloseBackfill, loadBackfillState, missingCloseEndpoints, resetCloseBackfill, warmShortlineHistory,
} from "../src/finance/shortline/close_backfill.ts";
import { CLOSE_FETCH_ENDPOINTS } from "../src/finance/shortline/close_fetch.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import { POOL_FINAL_HM } from "../src/finance/shortline/settle_clock.ts";
import type { ServiceContext } from "../src/service.ts";
import { SNAPSHOT_SCHEMA, resetSnapshotMemory, snapshotKey } from "../src/snapshot.ts";

const ctxOf = (): ServiceContext => ({ repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-backfill-")), python: "python3", node: process.execPath } as ServiceContext);

function writeSnap(dataRoot: string, endpoint: string, day: string, fetchedAt: string) {
  const key = snapshotKey(endpoint, "", { date: day });
  fs.mkdirSync(path.join(dataRoot, "snapshots"), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, "snapshots", `${key}.json`), JSON.stringify({ schema: SNAPSHOT_SCHEMA, key, endpoint, symbol: "", fetched_at: fetchedAt, payload: {} }));
}

/** 假取数:成功就像真 fetchEndpoint 一样写快照(取数时刻 = 现在,晚于那天收盘) */
function fakeFetch(ctx: ServiceContext, fail: Set<string> = new Set()) {
  const calls: string[] = [];
  const fetch = async (_c: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
    const day = String(req.args?.date);
    calls.push(`${req.endpoint}@${day}`);
    if (fail.has(req.endpoint)) throw new Error("上游失败");
    writeSnap(ctx.dataRoot, req.endpoint, day, new Date().toISOString());
    resetSnapshotMemory();
    return { envelope: { status: "ok" } };
  };
  return { fetch, calls };
}

test("候选日:今天之前最近 5 个交易日", () => {
  const dates = ["2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-30"];
  assert.deepEqual(backfillCandidates(dates, "2026-11-30"), ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"]);
  assert.deepEqual(backfillCandidates(dates, "2026-11-30", 2), ["2026-11-26", "2026-11-27"]);
});

test("定稿判定:快照必须是那天涨停池定稿(17:00 北京时间)之后取的", () => {
  const ctx = ctxOf();
  const day = "2026-11-27";
  for (const t of CLOSE_FETCH_ENDPOINTS) writeSnap(ctx.dataRoot, t.endpoint, day, "2026-11-27T09:40:00.000Z");
  writeSnap(ctx.dataRoot, "cn_shortline_daily", day, "2026-11-27T03:00:00.000Z");   // 盘中看过的版本
  resetSnapshotMemory();
  assert.deepEqual(missingCloseEndpoints(ctx.dataRoot, day), ["cn_shortline_daily"]);
});

test("定稿判定:+08:00 写法的快照按真实时刻比较,北京时间 10:30 取的仍算缺", () => {
  const ctx = ctxOf();
  const day = "2026-11-27";
  for (const t of CLOSE_FETCH_ENDPOINTS) writeSnap(ctx.dataRoot, t.endpoint, day, `${day}T10:30:00.000+08:00`);
  writeSnap(ctx.dataRoot, "cn_shortline_daily", day, `${day}T17:06:00.000+08:00`);
  resetSnapshotMemory();
  const missing = missingCloseEndpoints(ctx.dataRoot, day);
  assert.deepEqual(missing, CLOSE_FETCH_ENDPOINTS.map((t) => t.endpoint).filter((e) => e !== "cn_shortline_daily"));
  // 17:00 整点(含)以后算定稿;坏时间串当作没有
  for (const t of CLOSE_FETCH_ENDPOINTS) writeSnap(ctx.dataRoot, t.endpoint, day, `${day}T17:00:00.000+08:00`);
  writeSnap(ctx.dataRoot, "cn_shortline_daily", day, "not-a-time");
  resetSnapshotMemory();
  assert.deepEqual(missingCloseEndpoints(ctx.dataRoot, day), ["cn_shortline_daily"]);
});

test("只补缺的那几项;超出东财保留期的只记缺口;同一天补 3 次仍不全就不再重试", async () => {
  const ctx = ctxOf();
  const today = "2026-11-30";
  // 11-26 已齐;11-27 缺两项;10-20 超出保留期
  for (const t of CLOSE_FETCH_ENDPOINTS) writeSnap(ctx.dataRoot, t.endpoint, "2026-11-26", "2026-11-26T09:30:00.000Z");
  for (const t of CLOSE_FETCH_ENDPOINTS.slice(2)) writeSnap(ctx.dataRoot, t.endpoint, "2026-11-27", "2026-11-27T09:30:00.000Z");
  resetSnapshotMemory();
  const { fetch, calls } = fakeFetch(ctx);
  const r = await closeBackfill(ctx, { today, tradingDates: ["2026-10-20", "2026-11-26", "2026-11-27", today], signal: new AbortController().signal, fetch });
  assert.deepEqual(r.checked, ["2026-10-20", "2026-11-26", "2026-11-27"]);
  assert.deepEqual(calls, CLOSE_FETCH_ENDPOINTS.slice(0, 2).map((t) => `${t.endpoint}@2026-11-27`), "只取缺的,不碰已齐的日子,也不碰今天");
  assert.deepEqual(r.fetched, ["2026-11-27"]);
  assert.deepEqual(r.gaps.map((g) => g.day), ["2026-10-20"]);
  assert.match(loadBackfillState(ctx.dataRoot).gaps["2026-10-20"] ?? "", /保留期/);
  assert.match(r.note, /已补取 2026-11-27/);

  // 上游一直失败:每次都算一次尝试,3 次后记缺口不再打上游
  const ctx2 = ctxOf();
  const failing = fakeFetch(ctx2, new Set(CLOSE_FETCH_ENDPOINTS.map((t) => t.endpoint)));
  for (let i = 0; i < 3; i++) {
    const rr = await closeBackfill(ctx2, { today, tradingDates: ["2026-11-27"], signal: new AbortController().signal, fetch: failing.fetch });
    assert.deepEqual(rr.partial, ["2026-11-27"]);
  }
  const before = failing.calls.length;
  const last = await closeBackfill(ctx2, { today, tradingDates: ["2026-11-27"], signal: new AbortController().signal, fetch: failing.fetch });
  assert.equal(failing.calls.length, before);
  assert.match(last.gaps[0]?.reason ?? "", /已补取 3 次/);
});

test("补取途中进了交易时段(含 09:15 集合竞价):下一个端点之前就停,不算一次尝试", async () => {
  const ctx = ctxOf();
  const { fetch, calls } = fakeFetch(ctx);
  let checks = 0;
  const windowOpen = () => { checks += 1; return checks <= 2; };   // 取完两个端点后到了 09:15 / 13:00
  const r = await closeBackfill(ctx, { today: "2026-11-30", tradingDates: ["2026-11-26", "2026-11-27"], signal: new AbortController().signal, fetch, windowOpen });
  assert.equal(calls.length, 2, "进了交易时段就不再打上游");
  assert.deepEqual(r.fetched, []);
  assert.match(r.note, /交易时段/);
  assert.equal(loadBackfillState(ctx.dataRoot).attempts["2026-11-26"] ?? 0, 0, "被时段打断的不算尝试");
  assert.equal(backfillWindowOpen("09:15"), false, "集合竞价开始就不跑");
  assert.equal(backfillWindowOpen("09:14"), true);
  assert.equal(backfillWindowOpen("13:00"), false);
});

test("没有交易日列表时不补,如实说明", async () => {
  const ctx = ctxOf();
  const r = await closeBackfill(ctx, { today: "2026-11-30", tradingDates: [], signal: new AbortController().signal, fetch: fakeFetch(ctx).fetch });
  assert.equal(r.checked.length, 0);
  assert.match(r.note, /不检查/);
});

test("后台触发:交易时段不做、30 分钟最多一次、同一时刻只有一个;取日历 → 补取", async () => {
  assert.equal(backfillWindowOpen("10:00"), false);
  assert.equal(backfillWindowOpen("14:30"), false);
  assert.equal(backfillWindowOpen("12:00"), true);
  assert.equal(backfillWindowOpen("16:00"), true);
  assert.equal(backfillWindowOpen("08:50"), true);
  resetCloseBackfill(); resetCalendarCache();
  const ctx = ctxOf();
  const now = new Date();
  const today = clockOf(now).day;
  const lastWeekday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000);
  while ([0,6].includes(lastWeekday.getUTCDay())) lastWeekday.setUTCDate(lastWeekday.getUTCDate()-1);
  const prev = lastWeekday.toISOString().slice(0, 10);
  const { fetch: snapFetch, calls } = fakeFetch(ctx);
  const fetch = async (c: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
    if (req.endpoint === "fetch_trade_calendar") {
      calls.push("calendar");
      const ev = (field: string, value: unknown) => ({ field, value, period: today });
      return { envelope: { status: "ok", evidence: [ev("last_trading_day", today), ev("previous_trading_day", prev), ev("is_today_trading_day", true), ev("session_phase", "post_close")],
        extra: { trading_dates: [prev, today] } } };
    }
    return snapFetch(c, req);
  };
  const job = kickCloseBackfill(ctx, { now, force: true, fetch: fetch as never, log: () => {}, windowOpen: () => true });
  assert.ok(job);
  assert.equal(kickCloseBackfill(ctx, { now, force: true, fetch: fetch as never }), null, "同一时刻只有一个");
  const r = await job;
  assert.deepEqual(r?.fetched, [prev]);
  assert.equal(calls[0], "calendar");
  assert.equal(calls.length, 1 + CLOSE_FETCH_ENDPOINTS.length);
  assert.equal(kickCloseBackfill(ctx, { now, fetch: fetch as never }), null, "30 分钟内不再触发");
  assert.equal(kickCloseBackfill(ctx, { now: new Date(now.getTime() - 3 * 86_400_000), force: true, fetch: fetch as never }), null, "模拟时钟不触发");
  resetCloseBackfill(); resetCalendarCache();
});

test("15:00 以后按当天去要收盘数据:盘中取的快照不拿来充当收盘(和交易日条 15:00 切到「收盘·今天」对齐)", async () => {
  const { preSettleSnapshot } = await import("../src/snapshot.ts");
  const { loadRegistry } = await import("../src/registry.ts");
  const snap = (at: string) => ({ schema: SNAPSHOT_SCHEMA, key: "k", endpoint: "e", symbol: "", fetched_at: at, payload: {} });
  const at1510 = Date.parse("2026-11-30T15:10:00+08:00");
  assert.equal(preSettleSnapshot(snap("2026-11-30T14:00:00.000+08:00"), "2026-11-30", "15:00+08:00", at1510), true, "盘中版本:重取");
  assert.equal(preSettleSnapshot(snap("2026-11-30T07:05:00.000Z"), "20261130", "15:00+08:00", at1510), false, "15:05 取的算收盘");
  assert.equal(preSettleSnapshot(snap("2026-11-30T14:00:00.000+08:00"), "2026-11-30", "15:00+08:00", Date.parse("2026-11-30T14:30:00+08:00")), false, "还没收盘:盘中版本照用");
  assert.equal(preSettleSnapshot(snap("2026-11-27T16:00:00.000+08:00"), "2026-11-27", "15:00+08:00", at1510), false);
  assert.equal(preSettleSnapshot(snap("2026-11-30T14:00:00.000+08:00"), null, "15:00+08:00", at1510), false, "没给日期不管");
  // 收盘取数的几个端点都读涨停池:收盘后池子还在变,定稿时刻跟涨停池(POOL_FINAL_HM,见 pool_final.test.ts)
  const reg = loadRegistry(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));
  for (const t of CLOSE_FETCH_ENDPOINTS) {
    const ep = (reg?.endpoints ?? []).find((e: { id?: string }) => e.id === t.endpoint) as { cache_settles_at?: string } | undefined;
    assert.equal(ep?.cache_settles_at, `${POOL_FINAL_HM}+08:00`, t.endpoint);
  }
});

test("情绪历史预热:只取保留期内还没快照的日子,从近到远,进了交易时段就停", async () => {
  const ctx = ctxOf();
  const dates = ["2026-10-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"];
  writeSnap(ctx.dataRoot, "cn_shortline_daily", "2026-11-26", "2026-11-26T08:00:00.000Z");
  resetSnapshotMemory();
  const { fetch, calls } = fakeFetch(ctx);
  const signal = new AbortController().signal;
  const warmed = await warmShortlineHistory(ctx, { today: "2026-11-30", tradingDates: dates, signal, fetch });
  // 10-20 超出 28 天保留期不取;11-26 已有快照不取
  assert.deepEqual(warmed, ["2026-11-27", "2026-11-25", "2026-11-24", "2026-11-23"]);
  assert.deepEqual(calls, warmed.map((d) => `cn_shortline_daily@${d}`));
  // 再跑一遍:都有快照了,一次也不取
  const again = fakeFetch(ctx);
  assert.deepEqual(await warmShortlineHistory(ctx, { today: "2026-11-30", tradingDates: dates, signal, fetch: again.fetch }), []);
  // 交易时段:一天也不取
  const ctx2 = ctxOf();
  const closed = fakeFetch(ctx2);
  assert.deepEqual(await warmShortlineHistory(ctx2, { today: "2026-11-30", tradingDates: dates, signal, fetch: closed.fetch, windowOpen: () => false }), []);
  assert.equal(closed.calls.length, 0);
  const failed = fakeFetch(ctx2, new Set(["cn_shortline_daily"]));
  for (let i=0;i<6;i++) await warmShortlineHistory(ctx2,{today:"2026-11-30",tradingDates:["2026-11-27","2026-11-28","2026-12-01"],signal,fetch:failed.fetch});
  assert.deepEqual(failed.calls, Array(3).fill("cn_shortline_daily@2026-11-27"), "不重试休市、未来日期，预热失败有上限");
});
