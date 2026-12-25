/**
 * 点开题材 / 个股不等上游:走势读现成的存货(theme_series.ts),过期的先给着、后台补;一份都没有的回「正在取」;
 * 一次问几个题材(details);后台进程续头部题材和有人在看的(theme_detail_warm.ts)。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import "../src/finance/register.ts";
import type { ServiceContext } from "../src/service.ts";
import { snapshots } from "../src/snapshots.ts";
import { resetSourceStatus } from "../src/finance/shortline/source_fallback.ts";
import { resetRefresh } from "../src/finance/shortline/stale_refresh.ts";
import { resetStockCacheMemory } from "../src/finance/shortline/stock_cache.ts";
import { resetThemeWants, topThemes, wantThemeCharts, warmThemeCharts } from "../src/finance/shortline/theme_detail_warm.ts";
import { FIRST_WAIT_MS, KEPT_GRACE_MS, KLINE_LIVE_MS, resetSeries } from "../src/finance/shortline/theme_series.ts";
import { assembleUniverse, resetUniverse, universeFile, type RankBoardRow, type Universe } from "../src/finance/shortline/theme_universe.ts";
import { DEFAULT_WATCH_CONFIG as CFG } from "../src/finance/shortline/watch_config.ts";
import { resetWatchThemes, watchDetail, watchDetails, type StockDetail, type ThemeDetail, type ThemesDeps, type WatchThemesView } from "../src/finance/shortline/watch_themes.ts";

const signal = new AbortController().signal;
const DAY = "2026-12-09", PREV = "2026-12-08";
const T0 = Date.parse(`${DAY}T10:00:00+08:00`);
const A = "pt02GN0001", B = "pt02GN0002", C = "pt02GN0003", L1 = "pt01801001";
const board = (code: string, name: string, kind: RankBoardRow["kind"]): RankBoardRow =>
  ({ code, name, kind, pct: 1, speed_pct: 0, amount_wan: 5000, float_cap_yi: 100, total_cap_yi: 200, main_net_wan: 0, main_in_wan: 10, main_out_wan: 10, up: 3, members: 5, leader: null });
const MEMBERS: Record<string, string[]> = {
  [L1]: ["sz000001", "sz000002", "sz000003", "sz000004", "sz000005", "sz000006"],
  [A]: ["sz000001", "sz000002", "sz000003", "sz000004"], [B]: ["sz000002", "sz000003", "sz000004", "sz000005"], [C]: ["sz000003", "sz000004", "sz000005", "sz000006"],
};
const universe = (): Universe => assembleUniverse(PREV, `${PREV}T08:00:00.000Z`, [board(L1, "甲行业", "industry1"), board(A, "题材甲", "concept"), board(B, "题材乙", "concept"), board(C, "题材丙", "concept")],
  new Map(Object.entries(MEMBERS).map(([c, xs]) => [c, xs.map((symbol) => ({ symbol, name: symbol, price: 10, pct: 0, float_cap_yi: 10, total_cap_yi: 20, amount_wan: 0 }))])), new Map(), CFG.universe);

interface Call { endpoint: string; codes: string[]; parts: string[]; priority?: string }
/** 假的上游:记下每次请求;gate 给了就等它放行 */
function upstream(o: { gate?: () => Promise<void>; fail?: (endpoint: string) => string | null } = {}) {
  const calls: Call[] = [];
  const fetch = (async (_c: ServiceContext, req: { endpoint: string; args: { codes: string[]; parts: string[] }; priority?: string }) => {
    calls.push({ endpoint: req.endpoint, codes: req.args.codes, parts: req.args.parts, priority: req.priority });
    await o.gate?.();
    const bad = o.fail?.(req.endpoint);
    if (bad) return { envelope: { status: "failed", errors: [{ error: bad }] } };
    const n = calls.length;
    return { envelope: { status: "ok", extra: { result: { boards: req.args.codes.map((code) => ({ code, errors: {},
      minute: { date: DAY, prev_close: 100, points: [{ time: "09:30", price: 100 + n, volume_cum: 1, amount_cum: 10_000 }] }, fund: { date: DAY, points: [{ time: "09:30", main_net_yuan: n, super_net_yuan: 1, big_net_yuan: 1 }] },
      kline: { bars: [{ date: PREV, open: 1, close: 2, high: 3, low: 1, volume: 5 }, { date: DAY, open: 2, close: n, high: 9, low: 1, volume: 5 }] } })) } } } };
  }) as unknown as NonNullable<ThemesDeps["fetch"]>;
  return { calls, fetch };
}
function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-series-"));
  const reset = () => { resetSeries(); resetRefresh(); resetSourceStatus(); resetStockCacheMemory(); resetThemeWants(); resetWatchThemes(); resetUniverse(); };
  reset();
  t.after(() => { reset(); fs.rmSync(root, { recursive: true, force: true }); });
  const ctx: ServiceContext = { repoRoot: process.cwd(), dataRoot: root, python: "/nonexistent/python-for-test", node: process.execPath };
  let now = T0;
  const deps = (fetch: ThemesDeps["fetch"], over: Partial<ThemesDeps> = {}): ThemesDeps => ({ fetch, clock: () => new Date(now), universe, lookup: null, cfg: CFG, ...over });
  return { ctx, root, deps, go: (ms: number) => { now += ms; }, now: () => now };
}
const theme = (code: string) => ({ kind: "theme", code });
const drain = () => new Promise((r) => setTimeout(r, 20));
const price = (d: ThemeDetail) => d.minute?.points[0]?.price;

test("有新鲜的存货直接回、不碰上游;过期了先回上一份(带取到的时刻)、后台补,补的那次插队,日 K 不跟着分时重取", async (t) => {
  const s = setup(t), up = upstream(), d = s.deps(up.fetch);
  const first = await watchDetail(s.ctx, theme(A), signal, d) as ThemeDetail;
  assert.deepEqual([price(first), first.updating, up.calls.length], [101, false, 1]);
  assert.equal(up.calls[0]!.priority, "interactive");
  s.go(20_000);
  const again = await watchDetail(s.ctx, theme(A), signal, d) as ThemeDetail;
  assert.deepEqual([price(again), again.updating, up.calls.length], [101, false, 1], "30 秒内:读存货");
  s.go(20_000);
  const old = await watchDetail(s.ctx, theme(A), signal, d) as ThemeDetail;
  assert.deepEqual([price(old), old.updating, old.minute!.fetched_at], [101, true, new Date(T0).toISOString()], "过期:先回上一份,写明是几点取的");
  await drain();
  assert.deepEqual(up.calls[1]!.parts, ["fund", "minute"], "日 K 不跟着重取");
  assert.equal(up.calls[1]!.priority, "interactive");
  const fresh = await watchDetail(s.ctx, theme(A), signal, d) as ThemeDetail;
  assert.deepEqual([price(fresh), fresh.updating, fresh.kline!.fetched_at, up.calls.length], [102, false, new Date(T0).toISOString(), 2]);
  s.go(KLINE_LIVE_MS);
  await watchDetail(s.ctx, theme(A), signal, d);
  await drain();
  assert.deepEqual(up.calls[2]!.parts, ["fund", "minute", "kline"], "日 K 自己到点了才取");
});

test("隔天打开:昨天的分时不冒充今天的,昨天的日 K 先顶上;收盘定稿后取到的夜里一直算新", async (t) => {
  const s = setup(t), up = upstream(), d = s.deps(up.fetch);
  s.go(5.5 * 3_600_000); // 15:30
  await watchDetail(s.ctx, theme(A), signal, d);
  s.go(8 * 3_600_000); // 23:30
  const night = await watchDetail(s.ctx, theme(A), signal, d) as ThemeDetail;
  assert.deepEqual([night.updating, up.calls.length], [false, 1]);
  s.go(10.5 * 3_600_000); // 第二天 10:00
  const never = upstream({ gate: () => new Promise<void>(() => {}) });
  const next = await watchDetail(s.ctx, theme(A), signal, s.deps(never.fetch)) as ThemeDetail;
  assert.deepEqual([next.minute, next.minute_reason, next.kline!.bars.length, next.updating], [null, "正在取", 2, true]);
});

test("一份存货都没有、上游又慢:很快就回「正在取」,成分股那部分照给;取到以后再问就有;同时问两次只取一次", async (t) => {
  const s = setup(t);
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const up = upstream({ gate: () => gate }), d = s.deps(up.fetch);
  const from = performance.now();
  const [x, y] = await Promise.all([watchDetail(s.ctx, theme(A), signal, d), watchDetail(s.ctx, theme(A), signal, d)]) as [ThemeDetail, ThemeDetail];
  assert.ok(performance.now() - from < FIRST_WAIT_MS + 1_500, "没有等上游");
  assert.deepEqual([x.name, x.minute, x.minute_reason, x.kline_reason, x.updating, y.updating], ["题材甲", null, "正在取", "正在取", true, true]);
  assert.equal(up.calls.length, 1);
  open();
  await drain();
  const done = await watchDetail(s.ctx, theme(A), signal, d) as ThemeDetail;
  assert.deepEqual([price(done), done.updating, up.calls.length], [101, false, 1]);
  const st = await watchDetail(s.ctx, { kind: "stock", code: "000001" }, signal, d) as StockDetail;
  assert.deepEqual([st.minute!.points[0]!.price, st.updating], [102, false], "个股同一套");
});

test("连不上的源进冷却:第二个题材不再去试东财;没取到的写原因,一会儿内不重复取", async (t) => {
  const s = setup(t), up = upstream({ fail: (e) => (e === "tx_board_series" ? "DataNotAvailable: 没有这个板块" : "HTTP 502") });
  const uni = universe();
  // 东财同名板块的映射:有映射才会去问东财
  const d = s.deps(up.fetch, { universe: () => ({ ...uni, themes: uni.themes.map((x) => (x.code === A || x.code === B ? { ...x, code: x.code === A ? "BK0001" : "BK0002", origin: "eastmoney" as const } : x)) }) });
  const a = await watchDetail(s.ctx, theme("BK0001"), signal, d) as ThemeDetail;
  assert.match(a.minute_reason!, /拒绝访问（HTTP 502）/);
  assert.deepEqual(up.calls.map((c) => c.endpoint), ["em_board_series"]);
  const b = await watchDetail(s.ctx, theme("BK0002"), signal, d) as ThemeDetail;
  assert.match(b.minute_reason!, /在冷却/);
  assert.equal(up.calls.length, 1, "冷却中:一次都没再打");
  assert.equal(b.updating, false);
  s.go(5_000);
  const c = await watchDetail(s.ctx, theme("BK0001"), signal, d) as ThemeDetail;
  assert.deepEqual([c.minute_reason, c.updating], [a.minute_reason, false]);
});

test("一次问几个题材:和逐个问的一样;只要成分股的不碰上游;名单里没有的写原因、不拖累别的", async (t) => {
  const s = setup(t), up = upstream(), d = s.deps(up.fetch);
  const plain = await watchDetails(s.ctx, { codes: [A, B, C] }, signal, d);
  assert.equal(up.calls.length, 0, "只要成分股:一次上游都不碰");
  assert.deepEqual(plain.details.map((x) => [x.name, x.minute, x.minute_reason, x.updating]), [["题材甲", null, null, false], ["题材乙", null, null, false], ["题材丙", null, null, false]]);
  const got = await watchDetails(s.ctx, { codes: [A, B, "pt02GN9999"], charts: [A, B] }, signal, d);
  assert.deepEqual(up.calls.map((c) => [c.codes, c.parts]), [[[A, B], ["minute", "kline"]]], "几个题材合成一次取数");
  assert.deepEqual(Object.entries(got.errors), [["pt02GN9999", "题材名单里没有 pt02GN9999"]]);
  for (const one of got.details) {
    const alone = await watchDetail(s.ctx, theme(one.code), signal, d) as ThemeDetail;
    // 逐分钟资金只有单个问才带
    const strip = ({ fund: _f, fund_reason: _r, tried, ...rest }: ThemeDetail) => ({ ...rest, tried: { minute: tried!.minute, kline: tried!.kline } });
    assert.deepEqual(strip(alone), strip(one));
    assert.ok(alone.fund);
  }
  await assert.rejects(watchDetails(s.ctx, { codes: [] }, signal, d), /1–12 个题材代码/);
  await assert.rejects(watchDetails(s.ctx, { codes: Array.from({ length: 13 }, (_, i) => `pt02GN${1000 + i}`) }, signal, d), /1–12 个题材代码/);
});

test("后台续存货:涨停最多的几个加上有人在看的;没过期不取;API 进程读现成的,后台没跟上才自己补;登记文件里只有题材代码", async (t) => {
  const s = setup(t), up = upstream(), api = upstream();
  const uf = universeFile(s.root, PREV);
  fs.mkdirSync(path.dirname(uf), { recursive: true });
  fs.writeFileSync(uf, JSON.stringify(universe()));
  const view = { themes: { data: { level2: [{ code: B, limit_up: 0, pct: 5 }, { code: A, limit_up: 4, pct: 1 }] } } } as unknown as WatchThemesView;
  assert.deepEqual(topThemes(view), [A], "没有涨停的不备");
  const warm = () => warmThemeCharts(s.ctx, view, { fetch: up.fetch, now: new Date(s.now()) });
  await warm();
  assert.deepEqual(up.calls.map((c) => [c.codes, c.parts, c.priority]), [[[A], ["minute", "kline"], "background"]]);
  await warm();
  assert.equal(up.calls.length, 1, "没过期:不取");
  // 有人看题材丙的走势
  const asked: string[][] = [];
  const d = s.deps(api.fetch, { kept: (codes) => { asked.push(codes); } });
  const a = await watchDetails(s.ctx, { codes: [A], charts: [A] }, signal, d);
  assert.deepEqual([price(a.details[0]!), api.calls.length, asked], [101, 0, [[A]]], "头部题材读后台备好的");
  await wantThemeCharts(s.root, [C], s.now());
  s.go(35_000);
  const b = await watchDetails(s.ctx, { codes: [A], charts: [A] }, signal, d);
  assert.deepEqual([b.details[0]!.updating, api.calls.length], [false, 0], "刚过期:留给后台续,不两边各取一遍");
  await warm();
  assert.deepEqual(up.calls.slice(1).flatMap((c) => c.codes).sort(), [A, C]);
  s.go(KEPT_GRACE_MS + 40_000);
  const late = await watchDetails(s.ctx, { codes: [A], charts: [A] }, signal, d);
  assert.equal(late.details[0]!.updating, true, "后台没跟上:先回旧的、自己补");
  await drain();
  assert.equal(api.calls.length, 1);
  const body = (await snapshots(s.root).read("watch/theme-wants"))!.body;
  assert.deepEqual(Object.keys(JSON.parse(body) as object), [C]);
});
