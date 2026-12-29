/** 批量视图:题材日线(theme_bars)、某日的个股公告(day_notices)、我的股票公告 / 新闻(stock_feed)。取数用替身计数,不联网。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register_tasks.ts";
import type { DayBar } from "../src/finance/contract/batch.ts";
import { fetchBehind, FAILED_MS, PARALLEL, resetBehind } from "../src/finance/shortline/behind.ts";
import { dayNotices, dayNoticesView, LIVE_MS, MAX_CODES, parseNotices, prepareDayNotices } from "../src/finance/shortline/day_notices.ts";
import { refreshing, resetRefresh } from "../src/finance/shortline/stale_refresh.ts";
import { writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import { barsUntil, BENCHMARK, parseDayBars, prepareDayBars, themeBars, themeBarsView } from "../src/finance/shortline/theme_bars.ts";
import { stockFeed, stockFeedAct } from "../src/finance/stock_feed.ts";
import { snapshotFileOf, type fetchEndpoint, type ServiceContext } from "../src/service.ts";
import { writeSnapshot } from "../src/snapshot.ts";
import { runView } from "../src/views.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const signal = new AbortController().signal;
type Req = Parameters<typeof fetchEndpoint>[1];

function setup(reply: (req: Req) => Record<string, unknown>) {
  resetBehind(); resetRefresh();
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "askill-batch-"));
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot, python: "false", node: process.execPath };
  const calls: Req[] = [];
  const fetch = (async (_ctx: ServiceContext, req: Req) => {
    calls.push(req);
    await new Promise((r) => setTimeout(r, 5));
    return { envelope: reply(req), exit_code: 0, out_dir: "", duration_ms: 1, stderr_tail: "", cached: false, fetched_at: new Date().toISOString() };
  }) as typeof fetchEndpoint;
  return { ctx, calls, fetch };
}
const settle = () => new Promise((r) => setTimeout(r, 80));
/** 2026-12-01 … 2026-12-11 的工作日 */
const DAYS = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
const series = (end: string, close = 10) => DAYS.filter((d) => d <= end).map((date) => ({ date, open: 10, high: 20, low: 9, close }));
const kline = (req: Req, over: Record<string, unknown> = {}) =>
  ({ status: "ok", extra: { code: req.symbol, period: "day", adjust: "none", close_series: series(String(req.args!.end)), ...over } });

test("日线核对:代码、复权、周期或任何一根不对,整份不要;切到所选日,停牌那天是空的", () => {
  const ok = { status: "ok", extra: { code: "sz000001", period: "day", adjust: "none", close_series: series("2026-12-11") } };
  const bars = parseDayBars(ok, "sz000001")!;
  assert.equal(bars.length, DAYS.length);
  for (const patch of [{ code: "sh000001" }, { adjust: "qfq" }, { period: "week" }, { close_series: [...series("2026-12-11"), series("2026-12-01")[0]] }, { close_series: [{ date: "2026-12-01", open: 10, high: 9, low: 8, close: 10 }] }])
    assert.equal(parseDayBars({ status: "ok", extra: { ...ok.extra, ...patch } }, "sz000001"), null);
  assert.equal(barsUntil(bars, "2026-12-08").at(-1)![0], "2026-12-08");
  assert.deepEqual(barsUntil(bars.filter(([d]) => d !== "2026-12-08"), "2026-12-08"), []);
  assert.equal(barsUntil([["2026-10-01", 1, 1, 1, 1], ...bars] as DayBar[], "2026-12-08")[0]![0], "2026-12-01", "只给 60 天");
});

test("题材日线:请求不等上游,缺的后台取;取到以后直接给、换哪天看都不再取;和逐只切出来的一致", async () => {
  const { ctx, calls, fetch } = setup((req) => kline(req));
  const now = () => new Date("2026-12-11T20:00:00+08:00"), codes = [BENCHMARK, "sz000001", "sh600000"];
  const first = themeBars(ctx, "2026-12-11", codes, { fetch, now });
  assert.deepEqual([first.pending, first.stale, first.archive_final, first.bars], [codes, true, undefined, {}], "明说正在取");
  await settle();
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.transient && c.args!.adjust === ""), "不另留带日期参数的快照");
  const ready = themeBars(ctx, "2026-12-11", codes, { fetch, now });
  assert.deepEqual([ready.pending, ready.missing, ready.stale, ready.archive_final], [[], [], undefined, true]);
  for (const c of codes) assert.deepEqual(ready.bars[c], themeBars(ctx, "2026-12-11", [c], { fetch, now }).bars[c]);
  assert.equal(themeBars(ctx, "2026-12-08", codes, { fetch, now }).bars.sz000001!.at(-1)![0], "2026-12-08");
  assert.equal(calls.length, 3, "换一天看也不再取");
});

test("题材日线:盘中先回旧、后台补;收盘以后盘中那份不拿来顶", async () => {
  const { ctx, calls, fetch } = setup((req) => kline(req, { close_series: series(String(req.args!.end), 15) }));
  const at = (t: string) => Date.parse(`2026-12-11T${t}:00+08:00`);
  writeStockCache(ctx, "daybars", "sz000001", series("2026-12-11", 11).map((r) => [r.date, r.open, r.high, r.low, r.close]), at("10:00"));
  const view = (t: string) => themeBars(ctx, "2026-12-11", ["sz000001"], { fetch, now: () => new Date(at(t)) });
  assert.equal(view("10:03").stale, undefined);
  assert.equal(calls.length, 0, "几分钟内的直接用");
  const old = view("10:30");
  assert.deepEqual([old.stale, old.pending, old.bars.sz000001!.at(-1)![4], old.fetched_at], [true, [], 11, new Date(at("10:00")).toISOString()], "先回旧的,带它取到的时刻");
  await settle();
  assert.equal(view("10:31").bars.sz000001!.at(-1)![4], 15, "补好的那份");
  resetRefresh();
  const closed = view("16:00");
  assert.deepEqual([closed.pending, closed.bars], [["sz000001"], {}], "盘中的价不冒充收盘价");
  await settle();
  assert.equal(view("16:01").archive_final, true);
});

test("题材日线:没取到的写进 missing、一分钟内不反复取;盘后预算备好的直接用", async () => {
  const { ctx, calls, fetch } = setup((req) => (req.symbol === "sz000001" ? { status: "failed" } : kline(req)));
  const now = () => new Date("2026-12-11T20:00:00+08:00");
  assert.equal(await prepareDayBars(ctx, "2026-12-11", ["sh600000"], signal, { fetch, now }), 2, "上证和给定的");
  assert.equal(themeBars(ctx, "2026-12-11", [BENCHMARK, "sh600000"], { fetch, now }).archive_final, true);
  assert.equal(calls.length, 2);
  assert.equal(await prepareDayBars(ctx, "2026-12-11", ["sh600000"], signal, { fetch, now }), 2);
  assert.equal(calls.length, 2, "已经是定稿的跳过");
  themeBars(ctx, "2026-12-11", ["sz000001"], { fetch, now: () => new Date() });
  await settle();
  const again = themeBars(ctx, "2026-12-11", ["sz000001"], { fetch, now: () => new Date() });
  assert.deepEqual([again.missing, again.pending, again.stale], [["sz000001"], [], undefined]);
  assert.equal(calls.length, 3);
});

test("题材日线:收盘后今天那根还没拿到的不存成定稿(那就成了「那天停牌」);补上了、真停牌的照存", async () => {
  let state = "unknown";
  const { ctx, calls, fetch } = setup((req) => kline(req, { close_series: series(state === "filled" ? "2026-12-11" : "2026-12-10"), today_bar: state }));
  const now = () => new Date("2026-12-11T16:00:00+08:00");
  const load = async () => { resetBehind(); resetRefresh(); themeBars(ctx, "2026-12-11", ["sz000001"], { fetch, now }); await settle(); return themeBars(ctx, "2026-12-11", ["sz000001"], { fetch, now }); };
  const first = await load();
  assert.deepEqual([first.missing, first.bars, first.archive_final], [["sz000001"], {}, undefined]);
  state = "filled";
  const again = await load();
  assert.deepEqual([calls.length, again.bars.sz000001!.at(-1)![0], again.archive_final], [2, "2026-12-11", true]);
  state = "halted";
  const off = setup((req) => kline(req, { close_series: series("2026-12-10"), today_bar: state }));
  themeBars(off.ctx, "2026-12-11", ["sz000001"], { fetch: off.fetch, now });
  await settle();
  const halted = themeBars(off.ctx, "2026-12-11", ["sz000001"], { fetch: off.fetch, now });
  assert.deepEqual([halted.bars, halted.archive_final], [{ sz000001: [] }, true], "停牌是真没有,不反复取");
});

test("题材日线视图:代码、日期不对直接拒绝", async () => {
  const { ctx } = setup(() => ({}));
  for (const q of [{ date: "2026-12-11" }, { date: "2026-12-11", codes: "../x" }, { date: "2026-12-11", codes: "sh000001,sh510300" }, { date: "bad", codes: "sh000001" }, { date: "2099-01-01", codes: "sh000001" }, { date: "2026-12-11", codes: Array.from({ length: 202 }, (_, i) => `sz${String(i).padStart(6, "0")}`).join(",") }])
    await assert.rejects(themeBarsView(ctx, q as Record<string, string>), /请指定有效/);
});

test("后台去取:同一份只取一次、最多几份同时;失败过的一分钟内直接说原因,过了再试", async () => {
  resetBehind(); resetRefresh();
  let live = 0, most = 0, runs = 0;
  const work = async () => { runs++; most = Math.max(most, ++live); await new Promise((r) => setTimeout(r, 5)); live--; };
  for (let i = 0; i < 12; i++) { assert.equal(fetchBehind(`t:${i}`, work).pending, true); assert.equal(fetchBehind(`t:${i}`, work).pending, true); }
  await settle();
  assert.deepEqual([runs, most], [12, PARALLEL]);
  fetchBehind("t:bad", async () => { throw new Error("源站超时"); });
  await refreshing("t:bad");
  assert.deepEqual(fetchBehind("t:bad", work), { pending: false, reason: "源站超时" });
  assert.equal(fetchBehind("t:bad", work, Date.now() + FAILED_MS + 1).pending, true);
  await settle();
});

const notice = (day: string, title: string, over: Record<string, unknown> = {}) =>
  ({ field: "announcement_title", value: title, period: day, note: "type=临时公告;url=https://static.cninfo.com.cn/finalpage/a.PDF", ...over });
/** 那天的公告:有就给几条,没有时源站明说 0 条(取数层给 ok、空证据) */
const filed = (day: string, titles: string[]) => ({ status: "ok", evidence: titles.map((t) => notice(day, t)), extra: titles.length ? { count: titles.length } : { date: day, count: 0 } });

test("某日公告:认标题和原文地址;源站明说 0 条才算没有,认不出的、没取到的都不当成没有", () => {
  const day = "2026-12-28";
  assert.deepEqual(parseNotices(filed(day, ["<em>异动</em>公告", "回购进展"]), day), [
    { title: "异动公告", url: "https://static.cninfo.com.cn/finalpage/a.PDF" }, { title: "回购进展", url: "https://static.cninfo.com.cn/finalpage/a.PDF" }]);
  assert.deepEqual(parseNotices(filed(day, []), day), []);
  for (const bad of [
    { status: "failed", evidence: [] }, { status: "partial", evidence: [notice(day, "只有一半")] },
    { status: "ok", evidence: [] }, { status: "ok", evidence: [], extra: { date: "2026-12-25", count: 0 } },
    { status: "ok", evidence: [notice("2026-12-25", "别的日子")], extra: { count: 1 } },
    { status: "ok", evidence: [notice(day, "地址不是巨潮", { note: "url=https://example.com/a.pdf" })], extra: { count: 1 } },
  ]) assert.equal(parseNotices(bad, day), null, JSON.stringify(bad));
});

test("某日公告:请求不等巨潮;「那天没有」也存下,过完的日子取过一次就不再取", async () => {
  const day = "2026-12-28";
  const { ctx, calls, fetch } = setup((req) => filed(day, req.symbol === "600519" ? ["分红公告"] : []));
  const now = () => new Date("2026-12-29T09:30:00+08:00"), codes = ["600519", "000001", "603986"];
  const first = dayNotices(ctx, day, codes, false, { fetch, now });
  assert.deepEqual([first.items, first.pending, first.missing, first.stale, first.archive_final], [{}, codes, [], true, undefined], "明说正在取");
  await settle();
  const ready = dayNotices(ctx, day, codes, false, { fetch, now });
  assert.deepEqual(ready, { day, items: { 600519: [{ title: "分红公告", url: "https://static.cninfo.com.cn/finalpage/a.PDF" }], "000001": [], 603986: [] }, pending: [], missing: [], archive_final: true });
  dayNotices(ctx, day, codes, true, { fetch, now });
  await settle();
  assert.equal(calls.length, 3, "没有公告的两只也不再问,点「重试」同样");
  assert.ok(calls.every((c) => c.transient && c.args!.day === day), "不另留带日期参数的快照");
});

test("某日公告:当天取的半小时内直接用,过了先回、后台补;过了零点再取一次才算定稿", async () => {
  const day = "2026-12-28";
  let titles = ["收盘前就有的"];
  const { ctx, calls, fetch } = setup(() => filed(day, titles));
  const view = (at: string) => dayNotices(ctx, day, ["600519"], false, { fetch, now: () => new Date(`${at}+08:00`) });
  view("2026-12-28T15:30:00");
  await settle();
  assert.deepEqual([view("2026-12-28T15:50:00").stale, view("2026-12-28T15:50:00").archive_final, calls.length], [undefined, undefined, 1], "半小时内不再取,也不说是定稿");
  titles = ["收盘前就有的", "晚上又出的"];
  resetRefresh();
  const evening = view("2026-12-28T21:00:00");
  assert.deepEqual([evening.stale, evening.pending, evening.items["600519"]!.length], [true, [], 1], "先回手上的,不写成「正在取」");
  await settle();
  assert.equal(view("2026-12-28T21:01:00").items["600519"]!.length, 2);
  resetRefresh();
  assert.deepEqual([view("2026-12-29T08:00:00").stale, calls.length], [true, 2], "昨天晚上取的不是定稿,再取一次");
  await settle();
  assert.deepEqual([view("2026-12-29T08:01:00").archive_final, calls.length], [true, 3]);
  resetRefresh();
  assert.equal(view("2027-01-20T08:00:00").archive_final, true);
  assert.equal(calls.length, 3, "以后不再取");
  assert.equal(LIVE_MS, 30 * 60_000);
});

test("某日公告:没取到的写进 missing;一分钟内不反复取,点「重试」的马上再取;认不出的代码不连累别的", async () => {
  const day = "2026-12-28";
  let ok = false;
  const { ctx, calls, fetch } = setup((req) => (req.symbol === "600519" && !ok ? { status: "failed", evidence: [] } : filed(day, [])));
  const base = Date.now();
  const view = (retry: boolean, after: number) => dayNotices(ctx, day, ["600519", "000001", "510300"], retry, { fetch, now: () => new Date(base + after) });
  assert.deepEqual([view(false, 0).pending, view(false, 0).missing], [["600519", "000001"], ["510300"]], "基金没有逐股公告,不去问");
  await settle();
  const lost = view(false, 20_000);
  assert.deepEqual([lost.items, lost.pending, lost.missing, lost.stale, lost.archive_final], [{ "000001": [] }, [], ["600519", "510300"], undefined, undefined]);
  assert.equal(calls.length, 2);
  ok = true;
  assert.deepEqual(view(true, 20_000).pending, ["600519"]);
  await settle();
  assert.deepEqual([view(false, 21_000).items["600519"], calls.length], [[], 3]);
});

test("某日公告:盘后给当天涨停的备好,半小时内备过的不重备;代码、日期不对直接拒绝", async () => {
  const day = "2026-12-28";
  const { ctx, calls, fetch } = setup((req) => (req.symbol === "000002" ? { status: "failed" } : filed(day, [])));
  const at = (t: string) => ({ fetch, now: () => new Date(`${day}T${t}:00+08:00`) });
  assert.equal(await prepareDayNotices(ctx, day, ["600519", "000002", "510300", "000001"], signal, at("18:10")), 2, "没取到的不算");
  assert.equal(calls.length, 3);
  assert.equal(await prepareDayNotices(ctx, day, ["600519", "000001"], signal, at("18:20")), 2);
  assert.equal(calls.length, 3);
  assert.deepEqual(dayNotices(ctx, day, ["600519"], false, at("18:30")).items, { 600519: [] }, "打开就有");
  for (const q of [{ date: day }, { date: day, codes: "../x" }, { date: day, codes: "sh600519" }, { date: "bad", codes: "600519" }, { date: "2099-01-01", codes: "600519" },
    { date: day, codes: Array.from({ length: MAX_CODES + 1 }, (_, i) => `60${String(i).padStart(4, "0")}`).join(",") }])
    await assert.rejects(dayNoticesView(ctx, q as Record<string, string>), /请指定有效/);
});

const evidence = (code: string) => [{ id: "ev-1", field: "announcement_title", value: `${code} 公告`, period: "2026-12-08", record_key: "1", note: "type=业绩", raw_ref: "raw/secret.json", source: "cninfo" }];

test("我的票:有的直接回、过期的先回旧、没有的后台取;失败的单列原因;名单不落盘", async () => {
  const { ctx, calls } = setup(() => ({}));
  const save = (code: string, ageMs: number) => {
    const at = snapshotFileOf(ctx, { endpoint: "cninfo_announcements", symbol: code });
    writeSnapshot(at.root, at.key, { endpoint: "cninfo_announcements", symbol: code }, { envelope: { status: "ok", evidence: evidence(code) } }, () => true);
    const snap = JSON.parse(fs.readFileSync(at.file, "utf8"));
    fs.writeFileSync(at.file, JSON.stringify({ ...snap, fetched_at: new Date(Date.now() - ageMs).toISOString() }));
  };
  save("600000", 60_000); save("600001", 3 * 3_600_000);
  const fetch = (async (_c: ServiceContext, req: Req) => {
    calls.push(req);
    await new Promise((r) => setTimeout(r, 5));
    if (req.symbol === "600003") return { envelope: { status: "failed", errors: [{ error: "超时" }] } };
    save(req.symbol!, 0);
    return { envelope: { status: "ok", evidence: evidence(req.symbol!) } };
  }) as unknown as typeof fetchEndpoint;
  const codes = ["600000", "600001", "600002", "600003", "hk00700"];
  const first = stockFeed(ctx, "filings", codes, false, { fetch });
  assert.deepEqual(Object.keys(first.items), ["600000", "600001"]);
  assert.deepEqual(first.items["600000"]!.evidence, [{ field: "announcement_title", value: "600000 公告", period: "2026-12-08", record_key: "1", note: "type=业绩" }], "不带原始文件路径");
  assert.deepEqual([first.pending, first.failed.map((x) => x.code), first.stale], [["600002", "600003"], ["hk00700"], true]);
  await settle();
  assert.deepEqual(calls.map((c) => c.symbol).sort(), ["600001", "600002", "600003"], "新鲜的那只不取");
  const next = stockFeed(ctx, "filings", codes, false, { fetch });
  assert.deepEqual([Object.keys(next.items).sort(), next.pending, next.stale], [["600000", "600001", "600002"], [], undefined]);
  assert.deepEqual(next.failed.map((x) => x.code), ["600003", "hk00700"]);
  assert.equal(calls.length, 3);
  // 逐个问和一起问一致
  for (const c of ["600000", "600001", "600002"]) assert.deepEqual(stockFeed(ctx, "filings", [c], false, { fetch }).items[c], next.items[c]);
  const files = (fs.readdirSync(ctx.dataRoot, { recursive: true }) as string[]).map((f) => path.join(ctx.dataRoot, f)).filter((f) => fs.statSync(f).isFile());
  for (const f of files) assert.ok(codes.filter((c) => fs.readFileSync(f, "utf8").includes(c)).length <= 1, `名单没有写进文件:${f}`);
  resetRefresh();
  assert.equal(stockFeed(ctx, "filings", ["600000"], true, { fetch }).stale, true, "刷新:先给手上的,后台重取");
  assert.equal(stockFeed(ctx, "filings", ["600000"], false, { fetch }).stale, true, "还在重取,页面接着等新的");
  await settle();
  assert.equal(stockFeed(ctx, "filings", ["600000"], false, { fetch }).stale, undefined);
  assert.equal(calls.length, 4);
});

test("我的票:名单只收请求体里的,形状不对拒绝", async () => {
  const { ctx } = setup(() => ({}));
  await assert.rejects(runView(ctx, "stock_feed", { codes: "600000" }, signal), /POST/);
  for (const body of [{}, { kind: "other", codes: [] }, { kind: "news", codes: "600000" }, { kind: "news", codes: ["../../x"] }, { kind: "news", codes: Array(501).fill("600000") }]) assert.throws(() => stockFeedAct(ctx, body));
});
