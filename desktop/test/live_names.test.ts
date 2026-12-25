// 盯盘指标带：炸板、跌停、最高板点开看是哪几只。
import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";

const { nowReading } = await import("../src/verticals/finance/shortline/todayReadings.ts");
const { sectorName } = await import("../src/verticals/finance/shortline/sectorName.ts");

const row = (code: string, name: string, over: Record<string, unknown> = {}) => ({ code, name, ret: -10.01, sector: "化学制药", boards: null, times: null, ...over });
const NAMES = {
  broken: { total: 2, prev_limit: 1, sectors: [], rows: [row("600010", "包钢股份", { ret: 7.2, sector: "钢铁", boards: 2, times: 3 }), row("600012", "皖通高速", { ret: -1.5, sector: "铁路公路", times: 1 })] },
  limit_down: { total: 130, prev_limit: 2, sectors: [{ name: "房地产开", count: 41 }, { name: "电池", count: 9 }],
    rows: [row("600020", "中原高速", { sector: "房地产开", boards: 4, times: 1 }), row("600021", "上海电力", { boards: 1, times: 2 }), row("600022", "山东钢铁")] },
  consec: { total: 3, prev_limit: null, sectors: [], rows: [row("600030", "中信证券", { ret: 10, boards: 4 }), row("600031", "三一重工", { ret: 10, boards: 4 }), row("600033", "福建高速", { ret: 10.02, boards: 2 })] },
};
const COUNTS = { limit_up: 22, broken: 2, limit_down: 130, highest_board: 4, consec_count: 3, seal_rate: 0.9, broken_rate: 0.08, promotion_1to2: 0.2, promotion_all: 0.3 };
const view = (live_now: unknown): any => ({
  date: "2026-10-12", clock: "10:32:20", phase: "morning", trading_day: true, holdings: [], watchlist: [], alerts: [], ladder: null, live_now,
});
const LIVE = { counts: COUNTS, names: NAMES, at: "2026-10-12T02:32:05.000Z" };
const labels = (html: string) => [...html.matchAll(/aria-label="([^"]*看是哪几只)"/g)].map(m => m[1]);

test("名单只跟「此刻」那份走：用的是时点快照，就不拿另一个时刻的名单来配", () => {
  assert.equal(nowReading(view(LIVE), null).names, NAMES);
  assert.equal(nowReading(view(LIVE), null).at, "10:32");
  const snap = { captured_at: "2026-10-12T02:40:00.000Z", slot: "10:00", live: { ...COUNTS, limit_down: 99 }, cohort: null };
  const got = nowReading(view(LIVE), { slots: [{ slot: "10:00", state: "saved", snapshot: snap }] } as any);
  assert.deepEqual([got.live?.limit_down, got.names, got.at], [99, null, null]);
  assert.equal(nowReading(view({ counts: COUNTS, at: LIVE.at }), null).names, null, "旧数据没带名单");
});

test("指标带：三格能点开；最高板写出是谁，跌停写出里头有几只是昨天涨停的", async () => {
  await withRenderer(async r => {
    const { LiveBand } = await r.load("/src/verticals/finance/shortline/TodayDesk.tsx");
    const html = r.html(LiveBand, { v: view(LIVE), r: null });
    assert.deepEqual(labels(html), ["炸板，看是哪几只", "跌停，看是哪几只", "最高板，看是哪几只"]);
    const text = textOf(html);
    assert.match(text, /跌停 130 昨涨停 2 只/);
    assert.match(text, /最高板 4 板 中信证券等 2 只 · 连板 3 只/);
    assert.doesNotMatch(html, /role="dialog"/, "没点就不出名单");

    // 名单没取到、一只都没有、旧数据没带：照样出家数，不给点
    const none = (names: unknown) => r.html(LiveBand, { v: view({ ...LIVE, names }), r: null });
    assert.deepEqual(labels(none({ ...NAMES, broken: null, limit_down: { total: 0, prev_limit: 0, sectors: [], rows: [] } })), ["最高板，看是哪几只"]);
    const old = none(undefined);
    assert.deepEqual(labels(old), []);
    assert.match(textOf(old), /跌停 130 最高板 4 板 连板 3 只/);
    const one = none({ ...NAMES, consec: { ...NAMES.consec, rows: NAMES.consec.rows.slice(1) } });
    assert.match(textOf(one), /最高板 4 板 三一重工 · 连板 3 只/);
  });
});

test("1进2 是不是还会变：盘中写暂算，收盘后到 17:00 写还没定稿，定稿以后和休市日写收盘", async () => {
  await withRenderer(async r => {
    const { LiveBand } = await r.load("/src/verticals/finance/shortline/TodayDesk.tsx");
    const note = (over: Record<string, unknown>) => /1进2 20% (\S+(?: \S+)?) 昨涨停/.exec(textOf(r.html(LiveBand, { v: { ...view(LIVE), ...over }, r: null })))?.[1];
    assert.equal(note({}), "盘中暂算");
    assert.equal(note({ phase: "closing_auction", clock: "14:58:00" }), "盘中暂算");
    assert.equal(note({ phase: "closed", clock: "15:04:47" }), "17:00 才定稿");
    assert.equal(note({ phase: "closed", clock: "17:00:10" }), "收盘");
    assert.equal(note({ phase: "morning", clock: "10:00:00", trading_day: false }), "收盘");
  });
});

test("周末打开：顶上那一排是上一个交易日收盘的，不留一排「—」", async () => {
  await withRenderer(async r => {
    const { LiveBand } = await r.load("/src/verticals/finance/shortline/TodayDesk.tsx");
    const ladder = (over: Record<string, unknown> = {}) => ({ sample_date: "2026-10-11", quote_date: "2026-10-12", highest: 2, rows: [["600040", 10, "up"], ["600041", 3, null], ["600042", -4, null]].map(([code, pct, limit]) =>
      ({ code, name: "样本", boards: 1, label: "首板", sector: "", price: 10, pct, amount_wan: 1, quote_time: "20261012150003", today: false, at_limit: null, limit, ...over })) });
    const v = { ...view({ ...LIVE, at: "2026-10-12T07:00:00.000Z" }), date: "2026-10-17", clock: "09:20:00", phase: "weekend", trading_day: false, quote_day: "2026-10-12", ladder: ladder() };
    const html = r.html(LiveBand, { v, r: null });
    assert.match(textOf(html), /^涨停 22 10-12 收盘 炸板 2 .*昨涨停 · 中位 \+3\.00% 红盘 67% 昨涨停 · 收盘 2 \/ 1 涨停价 1 · 取到 3\/3$/);
    assert.deepEqual(labels(html), ["炸板，看是哪几只", "跌停，看是哪几只", "最高板，看是哪几只"], "名单照样点得开");
    // 那天的报价一只都没取到：写没取到，不写成 0
    assert.match(textOf(r.html(LiveBand, { v: { ...v, ladder: ladder({ pct: null }) }, r: null })), /昨涨停 · 收盘 — .*取到 0\/3$/);
  });
});

test("名单里写清昨天几板、开过几次、连着跌停几天，太多时说明只列了前几只", async () => {
  await withRenderer(async r => {
    const { LiveNamesList } = await r.load("/src/verticals/finance/shortline/LiveNames.tsx");
    const text = (kind: "broken" | "limit_down" | "consec") => textOf(r.html(LiveNamesList, { kind, names: NAMES[kind], at: "10:32" }));
    assert.equal(text("limit_down"), "跌停 130 只 10:32 的名单 昨天涨停的 2 只 · 行业最多：房地产开发 41、电池 9 "
      + "中原高速 昨 4 板 房地产开发 -10.01% 上海电力 昨 1 板 · 连着 2 天跌停 化学制药 -10.01% 山东钢铁 化学制药 -10.01% 共 130 只，这里列前 3 只");
    assert.equal(text("broken"), "炸板 2 只 10:32 的名单 昨天涨停的 1 只 包钢股份 昨 2 板 · 开板 3 次 钢铁 +7.20% 皖通高速 铁路公路 -1.50%");
    assert.equal(text("consec"), "连板 3 只 10:32 的名单 中信证券 4 板 化学制药 +10.00% 三一重工 4 板 化学制药 +10.00% 福建高速 2 板 化学制药 +10.02%");
  });
});

test("行业名：数据源只给四个字的补成全名，本来就完整的不动", () => {
  assert.deepEqual(["房地产开", "汽车零部", "炼化及贸", "IT服务Ⅱ", "化学制药", "电池", "", null].map(sectorName), ["房地产开发", "汽车零部件", "炼化及贸易", "IT服务", "化学制药", "电池", "", ""]);
});

test("今日速览：第一句写出最高板是谁，跌停那格点开是同一份名单", async () => {
  await withRenderer(async r => {
    const { HeroView } = await r.load("/src/verticals/finance/pages/Companion.tsx");
    const { glanceHero } = await r.load("/src/verticals/finance/lib/glance.ts");
    const { createElement } = await import("react");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (live_now: unknown) => r.html(() => createElement(MemoryRouter, null,
      createElement(HeroView, { hero: glanceHero({ stage: "live", v: view(live_now), r: null, gate: null, gateDay: null, settled: null, prevDay: null }), stage: "live", clock: "10:32:20" })), {});
    const now = html(LIVE);
    assert.match(textOf(now), /盘中 10:32 · 涨停 22，跌停 130，最高 4 板（中信证券等 2 只）/);
    assert.deepEqual(labels(now), ["跌停，看是哪几只"]);
    const old = html({ counts: COUNTS, at: LIVE.at });
    assert.match(textOf(old), /最高 4 板 ·/);
    assert.deepEqual(labels(old), []);
  });
});
