/**
 * 打板指标逐日读数:强制重取没取全时,原来取全的那份不被盖掉;手动重算时不拿旧的顶替;
 * 涨停池 17:00 定稿以后取全的才算定下来,定稿前取的那份到点要按定稿的池子换。全程不联网。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import { snapshotFileOf, type FetchResult, type ServiceContext } from "../src/service.ts";
import { readSnapshot, resetSnapshotMemory, servingStale, writeSnapshot } from "../src/snapshot.ts";
import { resetHand } from "../src/finance/hand_fetch.ts";
import { resetBehind } from "../src/finance/shortline/behind.ts";
import { recomputing } from "../src/finance/review_archive.ts";
import { boardSeriesComplete, resetBoardMetricMisses, reviewBoardMetrics, type BoardMetricDeps } from "../src/finance/shortline/board_review.ts";

const REPO = path.resolve(import.meta.dirname, "../..");
const signal = new AbortController().signal;
const ENDPOINT = "cn_review_board_metrics";
const ctxOf = (): ServiceContext => ({ repoRoot: REPO, dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-board-")), python: "/nonexistent/python", node: process.execPath });

/** 最近三个工作日(升序),最后一个不晚于北京时间的昨天:日子写死的话过了保留期这份测试就走另一条路了 */
function recentWeekdays(): string[] {
  const out: string[] = [];
  for (let t = Date.now() + 8 * 3600_000 - 86400_000; out.length < 3; t -= 86400_000) {
    const d = new Date(t);
    if (![0, 6].includes(d.getUTCDay())) out.unshift(d.toISOString().slice(0, 10));
  }
  return out;
}
const [EARLIER, PREV, DAY] = recentWeekdays() as [string, string, string];
const ARGS = { day: DAY, prev: PREV, earlier: EARLIER };
const window: BoardMetricDeps["window"] = async () => ({ window: [EARLIER, PREV, DAY], gap: null, targetPresent: true });

const fetched = (premium: number, complete: boolean, day = DAY): FetchResult => ({
  envelope: { status: complete ? "ok" : "partial", evidence: [{}], extra: { date: day, complete, values: { "all:all": { up_premium: { value: premium } } } } },
  exit_code: complete ? 0 : 2, out_dir: "", duration_ms: 1, stderr_tail: "", cached: false, fetched_at: new Date().toISOString(),
});
const premiumOf = (row: { values: Record<string, unknown> | null } | undefined) => ((row?.values?.["all:all"] as { up_premium?: { value?: number } } | undefined)?.up_premium?.value);

function seed(ctx: ServiceContext, result: FetchResult, args: Record<string, unknown> = ARGS): void {
  const at = snapshotFileOf(ctx, { endpoint: ENDPOINT, args });
  assert.ok(writeSnapshot(at.root, at.key, { endpoint: ENDPOINT, symbol: "" }, result, () => true));
}
/** 盘上那份(绕开内存层) */
function onDisk(ctx: ServiceContext, args: Record<string, unknown> = ARGS): { premium: number | undefined; complete: unknown } | null {
  resetSnapshotMemory();
  const at = snapshotFileOf(ctx, { endpoint: ENDPOINT, args });
  const snap = readSnapshot<FetchResult>(at.root, at.key, { remember: false });
  if (!snap) return null;
  const extra = snap.payload.envelope.extra as { complete?: unknown; values: Record<string, unknown> };
  return { premium: premiumOf({ values: extra.values }), complete: extra.complete };
}
/** 假取数:回一份给定的结果(或报错),记下每次请求带没带「这次不写快照」 */
function fakeFetch(next: FetchResult | Error | ((day: string) => FetchResult)) {
  const calls: { transient: boolean; mode: string | undefined; day?: string }[] = [];
  const fetch: NonNullable<BoardMetricDeps["fetch"]> = async (_ctx, req) => {
    const day = String(req.args?.day);
    calls.push(typeof next === "function" ? { transient: req.transient === true, mode: req.consistency?.mode, day } : { transient: req.transient === true, mode: req.consistency?.mode });
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(day) : next;
  };
  return { fetch, calls };
}
const day1 = { date: DAY, days: "1", refresh: "1" };

test("页面上强制重取、这次没取全:回原来取全的那份,盘上那份不被半份盖掉", async () => {
  resetBoardMetricMisses();
  const ctx = ctxOf();
  seed(ctx, fetched(-1.6, true));
  const { fetch, calls } = fakeFetch(fetched(9.9, false));
  const r = await reviewBoardMetrics(ctx, day1, signal, { fetch, window });
  assert.deepEqual(calls, [{ transient: true, mode: "fresh" }], "手里有取全的:重取的结果先不落盘");
  assert.equal(premiumOf(r.series[0]), -1.6);
  assert.equal(r.series[0]!.complete, true);
  assert.deepEqual(onDisk(ctx), { premium: -1.6, complete: true });
});

test("强制重取取全了:换成新的,盘上那份也换", async () => {
  resetBoardMetricMisses();
  const ctx = ctxOf();
  seed(ctx, fetched(-1.6, true));
  const { fetch } = fakeFetch(fetched(-0.44, true));
  const r = await reviewBoardMetrics(ctx, day1, signal, { fetch, window });
  assert.equal(premiumOf(r.series[0]), -0.44);
  assert.deepEqual(onDisk(ctx), { premium: -0.44, complete: true });
});

test("手动重算、这次没取全:这一行如实是没取全的,不拿原来那份顶;盘上原来那份还在", async () => {
  resetBoardMetricMisses();
  const ctx = ctxOf();
  seed(ctx, fetched(-1.6, true));
  const { fetch } = fakeFetch(fetched(9.9, false));
  const r = await recomputing(() => reviewBoardMetrics(ctx, day1, signal, { fetch, window }));
  assert.equal(r.series[0]!.complete, false, "没取全就判不齐,旧存档留着,不会报成「重算了」");
  assert.deepEqual(onDisk(ctx), { premium: -1.6, complete: true });
});

test("手动重算、取数报错:这一行是空的,不回头读原来那份", async () => {
  resetBoardMetricMisses();
  const ctx = ctxOf();
  seed(ctx, fetched(-1.6, true));
  const { fetch, calls } = fakeFetch(new Error("源站不通"));
  const r = await recomputing(() => reviewBoardMetrics(ctx, day1, signal, { fetch, window }));
  assert.equal(calls.length, 1);
  assert.equal(r.series[0]!.values, null);
  assert.deepEqual(onDisk(ctx), { premium: -1.6, complete: true });
});

test("手里没有取全的那份:照常取、照常落盘(不带「这次不写快照」)", async () => {
  resetBoardMetricMisses();
  const ctx = ctxOf();
  const none = fakeFetch(fetched(1.2, true));
  await reviewBoardMetrics(ctx, day1, signal, { fetch: none.fetch, window });
  assert.deepEqual(none.calls, [{ transient: false, mode: "fresh" }]);
  resetBoardMetricMisses();
  const half = ctxOf();
  seed(half, fetched(3.3, false));
  const again = fakeFetch(fetched(1.2, true));
  const r = await reviewBoardMetrics(half, { date: DAY, days: "1" }, signal, { fetch: again.fetch, window });
  assert.deepEqual(again.calls, [{ transient: false, mode: "prefer_cache" }], "手里是半份:不用强制也会再取");
  assert.equal(premiumOf(r.series[0]), 1.2);
});

// ---------------------------------------------------------------- 定稿时刻
// 这几天都在真实的「此刻」之后:现在存下的快照对它们来说就是「定稿前取的」,再把此刻拨到那天的某个时刻去看。
function comingWeekdays(): string[] {
  const out: string[] = [];
  for (let t = Date.now() + 8 * 3600_000 + 2 * 86400_000; out.length < 3; t += 86400_000) {
    const d = new Date(t);
    if (![0, 6].includes(d.getUTCDay())) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}
const [F_EARLIER, F_PREV, F_DAY] = comingWeekdays() as [string, string, string];
const F_ARGS = { day: F_DAY, prev: F_PREV, earlier: F_EARLIER };
const F_PREV_ARGS = { day: F_PREV, prev: F_EARLIER, earlier: null };
const fWindow: BoardMetricDeps["window"] = async () => ({ window: [F_EARLIER, F_PREV, F_DAY], gap: null, targetPresent: true });
const beijing = (day: string, hm: string) => new Date(`${day}T${hm}:00+08:00`);
const today1 = { date: F_DAY, days: "1" };

test("今天 17:00 以前:收盘后取全的那份照常用,不再取", async () => {
  resetBoardMetricMisses();
  const ctx = ctxOf();
  seed(ctx, fetched(2.2, true, F_DAY), F_ARGS);
  const { fetch, calls } = fakeFetch(fetched(9.9, true, F_DAY));
  const r = await reviewBoardMetrics(ctx, today1, signal, { fetch, window: fWindow, now: beijing(F_DAY, "16:30") });
  assert.equal(calls.length, 0);
  assert.equal(premiumOf(r.series[0]), 2.2);
  assert.equal(r.series[0]!.settled, undefined);
  assert.equal(boardSeriesComplete(r, "2000-01-01"), true);
});

test("今天过了 17:00:定稿前取的那份要按定稿的池子再取一遍,取全了就换掉(页面请求也去取)", async () => {
  resetBoardMetricMisses();
  const ctx = ctxOf();
  seed(ctx, fetched(2.2, true, F_DAY), F_ARGS);
  const { fetch, calls } = fakeFetch(fetched(2.5, true, F_DAY));
  const r = await reviewBoardMetrics(ctx, today1, signal, { fetch, window: fWindow, now: beijing(F_DAY, "17:01") });
  assert.deepEqual(calls, [{ transient: true, mode: "fresh" }]);
  assert.equal(premiumOf(r.series[0]), 2.5);
  assert.equal(r.series[0]!.settled, undefined);
  assert.deepEqual(onDisk(ctx, F_ARGS), { premium: 2.5, complete: true });
});

test("今天过了 17:00、再取没取全:先给定稿前那份,但标明没换过 —— 不算齐,不会当定稿存进数据仓", async () => {
  resetBoardMetricMisses();
  const ctx = ctxOf();
  seed(ctx, fetched(2.2, true, F_DAY), F_ARGS);
  const { fetch } = fakeFetch(fetched(9.9, false, F_DAY));
  const at = beijing(F_DAY, "17:01");
  const r = await reviewBoardMetrics(ctx, today1, signal, { fetch, window: fWindow, now: at });
  assert.equal(premiumOf(r.series[0]), 2.2);
  assert.equal(r.series[0]!.complete, true);
  assert.equal(r.series[0]!.settled, false);
  assert.equal(boardSeriesComplete(r, "2000-01-01"), false);
  assert.deepEqual(onDisk(ctx, F_ARGS), { premium: 2.2, complete: true }, "半份不落盘");
  // 刚没取到:十分钟内页面请求不再去等,给的还是标明没换过的那份
  const again = fakeFetch(fetched(2.5, true, F_DAY));
  const r2 = await reviewBoardMetrics(ctx, today1, signal, { fetch: again.fetch, window: fWindow, now: at });
  assert.equal(again.calls.length, 0);
  assert.equal(r2.series[0]!.settled, false);
});

test("今天过了 17:00、页面在等:先给定稿前那份、标明没换过,说正在补;后台按定稿的池子换好以后才算齐", async () => {
  resetBoardMetricMisses(); resetHand(); resetBehind();
  const ctx = ctxOf();
  // 几分钟前刚取的,没过有效期 —— 也不能因为「还新」就当定稿给
  seed(ctx, fetched(2.2, true, F_DAY), F_ARGS);
  const now = beijing(F_DAY, "17:01");
  // 后台取回来的那份取在定稿以后
  const { fetch, calls } = fakeFetch({ ...fetched(2.5, true, F_DAY), fetched_at: beijing(F_DAY, "17:02").toISOString() });
  const ask = () => servingStale(() => reviewBoardMetrics(ctx, today1, signal, { fetch, window: fWindow, now }));
  const first = await ask();
  assert.equal(first.stale, true);
  assert.equal(premiumOf(first.value.series[0]), 2.2);
  assert.equal(first.value.series[0]!.settled, false);
  assert.equal(boardSeriesComplete(first.value, "2000-01-01"), false, "不会当定稿存进数据仓");
  assert.match(first.value.gap ?? "", /打板指标正在/);
  for (let i = 0; i < 50 && onDisk(ctx, F_ARGS)?.premium !== 2.5; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls, [{ transient: true, mode: "fresh" }]);
  const { value: done } = await ask();
  assert.equal(premiumOf(done.series[0]), 2.5);
  assert.equal(done.series[0]!.settled, undefined);
  assert.equal(boardSeriesComplete(done, "2000-01-01"), true);
});

test("往日定稿前取的那份:页面请求照常用、不去等;后台去换,取全了才换", async () => {
  resetBoardMetricMisses();
  const ctx = ctxOf();
  seed(ctx, fetched(1.1, true, F_PREV), F_PREV_ARGS);
  seed(ctx, fetched(2.2, true, F_DAY), F_ARGS);
  const now = beijing(F_DAY, "16:30");          // 今天还没到定稿时刻;昨天的早过了
  const window: BoardMetricDeps["window"] = async () => ({ window: [F_EARLIER, F_PREV, F_DAY], gap: null, targetPresent: true });
  const page = fakeFetch((day) => fetched(7.7, true, day));
  // 15 天窗口只有这两天有数:最早那天没有快照,会去取
  const r = await reviewBoardMetrics(ctx, { date: F_DAY, days: "15" }, signal, { fetch: page.fetch, window, now });
  assert.deepEqual(page.calls.map((c) => c.day), [F_EARLIER], "页面请求只取没有的那天,不为换定稿版去等");
  const byDay = new Map(r.series.map((row) => [row.date, row]));
  assert.equal(premiumOf(byDay.get(F_PREV)), 1.1);
  assert.equal(byDay.get(F_PREV)!.settled, undefined, "往日的不标:照常算齐");
  // 后台(放宽了取数时限):往日那份去换;这次没取全,旧的留着
  resetBoardMetricMisses();
  const slow = { ...ctx, fetchTimeoutFloorMs: 1 };
  const half = fakeFetch((day) => fetched(9.9, day !== F_PREV, day));
  const r2 = await reviewBoardMetrics(slow, { date: F_DAY, days: "15" }, signal, { fetch: half.fetch, window, now });
  assert.ok(half.calls.some((c) => c.day === F_PREV && c.transient && c.mode === "fresh"));
  assert.equal(premiumOf(new Map(r2.series.map((row) => [row.date, row])).get(F_PREV)), 1.1);
  assert.deepEqual(onDisk(ctx, F_PREV_ARGS), { premium: 1.1, complete: true });
  // 取全了:换掉
  resetBoardMetricMisses();
  const full = fakeFetch((day) => fetched(1.3, true, day));
  const r3 = await reviewBoardMetrics(slow, { date: F_DAY, days: "15" }, signal, { fetch: full.fetch, window, now });
  assert.equal(premiumOf(new Map(r3.series.map((row) => [row.date, row])).get(F_PREV)), 1.3);
  assert.deepEqual(onDisk(ctx, F_PREV_ARGS), { premium: 1.3, complete: true });
});
