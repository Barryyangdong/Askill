// 用合成日志和公开预设检查历史对照，不加载页面或用户数据。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { findings, reportText } from "../src/verticals/finance/journal/profileReport.ts";
import { signalIndex } from "../src/verticals/finance/journal/signalIndex.ts";
import { breakdown, periodRange, tradeProfile, type EntryContext } from "../src/verticals/finance/journal/tradeProfile.ts";
import type { JournalRow, JournalView } from "../src/verticals/finance/lib/journal.ts";

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const { rows } = json("./fixtures/journal-view.json") as Extract<JournalView, { available: true }>;
const win = rows.find(r => r.symbol === "600001")!;
const loss = rows.find(r => r.symbol === "002002")!;
const entry = (r: JournalRow, extra: Partial<EntryContext> = {}): EntryContext => ({
  key: r.key, date: r.date, prev_date: "2026-08-31", prev_mood: "cold", prev_emotion_index: null,
  prev_pct: null, prev_5d_pct: null, prev_lb: 2, prev_zt: true, prev_zb: false, prev_zt_count: null,
  prev_max_lb: null, prev_zb_rate: null, prev_up_ratio: null,
  first_open: 9.6, first_prev_close: 10, first_limit_up: 11, gap: null, ...extra,
});

function fixture() {
  const dates = ["2026-08-31", "2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04",
    "2026-09-07", "2026-09-08", "2026-09-09", "2026-09-10"];
  const meta = { dates, start: dates[0]!, end: dates.at(-1)!, snapshot_id: "a".repeat(64) };
  const archive = { ...meta, presets: {
    one: { name: "预设甲", rules_hash: "b".repeat(64) }, two: { name: "预设乙", rules_hash: "c".repeat(64) },
  } };
  const data = { ...meta, schema: 1, presets: {
    one: { rules_hash: archive.presets.one.rules_hash, picks: {
      "2026-08-31": ["600009", win.symbol], "2026-09-01": [loss.symbol], "2026-09-04": [loss.symbol],
    } },
    two: { rules_hash: archive.presets.two.rules_hash, picks: { "2026-08-31": [win.symbol] } },
  } };
  return { data, archive, signals: signalIndex(data, archive)! };
}

test("战法只取前一交易日的候选，周末不补位，档案外与有名单未重合分开", () => {
  const { signals } = fixture();
  assert.equal(signals.start, win.date);
  assert.equal(signals.end, loss.date);
  for (const date of ["2026-08-31", "2026-09-05", "2026-09-11"]) assert.equal(signals.lookup(date, win.symbol), null);
  assert.deepEqual(signals.lookup(win.date, loss.symbol), { previous: "2026-08-31", hits: [] });
  assert.deepEqual(signals.lookup(loss.date, loss.symbol), { previous: "2026-09-09", hits: [] });
  const monday = signals.lookup("2026-09-07", loss.symbol)!;
  assert.equal(monday.previous, "2026-09-04");
  assert.deepEqual(monday.hits.map(h => [h.id, h.rank]), [["one", 1]]);
});

test("真实候选档案逐条核对规则指纹和排名，快照、交易日历或预设版本不符时拒用", () => {
  const data: Parameters<typeof signalIndex>[0] = json("../src/verticals/finance/journal/presetSignals.json");
  const archive: Parameters<typeof signalIndex>[1] = json("../src/verticals/finance/tactics/tacticHistory.json");
  const index = signalIndex(data, archive)!;
  assert.equal(index.count, Object.keys(archive.presets).length);
  assert.ok(index.count > 0);
  for (const [id, p] of Object.entries(data.presets)) {
    const [date, picks] = Object.entries(p.picks)[0]!;
    const next = data.dates[data.dates.indexOf(date) + 1]!;
    const hit = index.lookup(next, picks.at(-1)!)!.hits.find(h => h.id === id)!;
    assert.deepEqual([hit.name, hit.rank, hit.hash], [archive.presets[id]!.name, picks.length, archive.presets[id]!.rules_hash]);
    assert.match(hit.hash, /^[a-f0-9]{64}$/);
    assert.equal(p.picks[data.dates.at(-1)!], undefined);
  }
  assert.equal(signalIndex({ ...data, snapshot_id: "other" }, archive), null);
  assert.equal(signalIndex({ ...data, dates: data.dates.slice(1) }, archive), null);
  assert.equal(signalIndex({ ...data, presets: {} }, archive), null);
  Object.values(data.presets)[0]!.rules_hash = "stale";
  assert.equal(signalIndex(data, archive), null);
});

test("同一轮命中两套预设仍只算一轮，保留本人打法和计划标注", () => {
  const { signals } = fixture();
  const before = structuredClone(win);
  const p = tradeProfile(rows, [entry(win)], signals, "all");
  assert.deepEqual([p.count, p.covered, p.matched, p.recognized], [2, 2, 1, 1]);
  const one = p.items.find(i => i.row.key === win.key)!;
  assert.deepEqual(one.signal!.hits.map(h => [h.id, h.rank]), [["one", 2], ["two", 1]]);
  assert.equal(one.pattern, "连板次日");
  assert.deepEqual([one.row.playbook, one.row.as_planned], ["打板", true]);
  assert.deepEqual(win, before);
  assert.deepEqual(breakdown(p.items, "playbook").map(g => g.label).sort(), ["低吸", "打板"].sort());
  assert.deepEqual(Object.fromEntries(breakdown(p.items, "tactic").map(g => [g.label, g.count])),
    { 预设甲: 1, 预设乙: 1, 未重合: 1 });
  const text = reportText(p, signals);
  for (const hit of one.signal!.hits) assert.ok(text.includes(hit.hash));
  assert.match(text, /候选重合不代表按该战法执行/);
});

test("错误日期、当日晚间和未来行情不用于入场分类，前日冲突不计战法覆盖", () => {
  for (const extra of [{ date: "2026-09-02" }, { prev_date: win.date }, { prev_date: "2026-09-02" }]) {
    const p = tradeProfile([win], [entry(win, extra)], null, "all");
    assert.deepEqual([p.recognized, p.withMood, p.covered, p.items[0]!.relative], [0, 0, 0, null]);
    assert.equal(breakdown(p.items, "tactic")[0]!.label, "对照缺失");
  }
  const p = tradeProfile([win], [entry(win, { prev_date: "2026-08-28" })], fixture().signals, "all");
  assert.deepEqual([p.conflict, p.covered, p.matched], [true, 0, 0]);
});

test("首日多笔成交以股数加权，后续涨停加仓不改首次入场位置", () => {
  const r = structuredClone(win);
  const ep = r.episode!;
  const [buy, sell] = ep.fills;
  ep.fills = [
    { ...buy!, price: 9, shares: 100 }, { ...buy!, trade_id: "second", price: 10.6, shares: 300 },
    { ...buy!, trade_id: "later", date: "2026-09-02", price: 11, shares: 600 }, sell!,
  ];
  ep.trade_ids = ep.fills.map(f => f.trade_id);
  const classify = () => tradeProfile([r], [entry(r)], null, "all").items[0]!;
  const i = classify();
  assert.deepEqual([i.initial, i.relative, i.fromOpen, i.behavior], [2, 2, 6.25, "跨日再买"]);
  assert.deepEqual([i.pattern, i.price], ["连板次日", "前收上方买入"]);
  ep.fills[1]!.price = 11;
  assert.equal(classify().pattern, "涨停价有成交");
});

test("跨年平仓按首次入场归年，近一年以最近买入轮为终点并兼容闰日", () => {
  const r = structuredClone(win);
  r.date = r.episode!.first_buy = r.episode!.fills[0]!.date = "2025-12-31";
  r.episode!.last_sell = r.episode!.fills[1]!.date = "2026-01-05";
  const sample = [r, loss];
  assert.deepEqual(periodRange(sample, "year"), { start: "2025-09-11", end: "2026-09-10", years: ["2026", "2025"] });
  assert.equal(tradeProfile(sample, [], null, "2025").net, 984.29);
  assert.equal(tradeProfile(sample, [], null, "2026").net, -3040);
  assert.equal(periodRange([{ ...r, date: "2024-02-29" }], "year").start, "2023-03-01");
});

test("批次只认完整买卖，剔除跨批次和未清仓，缺失流水只计一次", () => {
  const open = rows.find(r => r.symbol === "300003")!;
  const batch = [win.episode!.fills[1]!.trade_id, ...loss.episode!.trade_ids, ...open.episode!.trade_ids, "lost", "lost"];
  const p = tradeProfile(rows, [], null, "batch", batch);
  assert.deepEqual([p.count, p.net, p.allFees, p.review.estimated], [1, -3040, 40, 0]);
  assert.deepEqual([p.review.excluded.跨批次, p.review.excluded.未清仓, p.review.unmatched], [1, 1, 1]);
  assert.equal(tradeProfile(rows, [], null, "all").count, 2);
});

test("按类型与情绪交叉比较需要每组至少十轮，未知情绪不补足样本", () => {
  const sample = Array.from({ length: 20 }, (_, n) => {
    const r = structuredClone(n < 10 ? win : loss);
    r.key = "round-" + n;
    r.episode!.trade_ids = r.episode!.fills.map((f, i) => f.trade_id = r.key + "-" + i);
    return r;
  });
  const markets = sample.map((r, n) => entry(r, n < 10 ? { prev_mood: "ice" }
    : { prev_date: "2026-09-09", prev_mood: "hot", first_limit_up: 22, first_prev_close: 20 }));
  const short = tradeProfile(sample, markets.slice(0, 19), null, "all");
  assert.equal(short.withMood, 19);
  assert.equal(findings(short, false).some(f => f.dimension === "pairing"), false);
  const full = tradeProfile(sample, markets, null, "all");
  const comparison = findings(full, false).find(f => f.dimension === "pairing")!;
  assert.match(comparison.body, /冰点.*10 轮.*\+9\.84%/);
  assert.match(comparison.body, /高潮.*10 轮.*-7\.60%/);
});

test("导出按轮等权，净额不重复扣费，估算与缺费分开，隐藏金额时不输出单轮盈亏", () => {
  const p = tradeProfile(rows, [], null, "all");
  assert.deepEqual([p.net, p.avg, p.rate, p.allFees, p.review.estimated], [-2055.71, 1.12, 0.5, 55.71, 1]);
  const report = reportText(p, null);
  assert.match(report, /2 轮完整清仓，1 胜、1 负、0 平。胜率 50%，净盈亏 -2,055\.71 元，平均每轮 \+1\.12%/);
  assert.match(report, /费用合计 55\.71 元，1 轮含费用估算/);
  assert.match(report, /打板\t1\t100%\t\+9\.84%\t\+984\.29/);
  assert.doesNotMatch(JSON.stringify(findings(p, true)), /3,040|984\.29|示例乙/);
  const missing = structuredClone(win);
  missing.episode!.fees = null;
  assert.equal(tradeProfile([missing, loss], [], null, "all").allFees, null);
  const flat = { ...win, realized_pnl: 0, pnl_pct: 0 };
  assert.equal(tradeProfile([flat, loss], [], null, "all").rate, 0);
  assert.equal(tradeProfile([flat], [], null, "all").rate, null);
});

test("同一类型取最近一盈一亏，报告只附上对应日期已核验的 AI 市场档案", async () => {
  const { reviewPair, contrast } = await import("../src/verticals/finance/journal/profileReport.ts");
  const old = { ...win, key: "old", date: "2026-08-28", pnl_pct: 88 };
  const market = [entry(win), entry(loss, { prev_date: "2026-09-09", prev_mood: "hot" }), entry(old, { prev_date: "2026-08-27" })];
  const p = tradeProfile([old, win, loss], market, null, "all");
  assert.match(contrast(reviewPair(p)), /低迷.*高潮.*低 100\.00 个百分点/);
  assert.deepEqual(reviewPair(p).map(i => i.row.key), [win.key, loss.key]);
  assert.deepEqual(reviewPair(tradeProfile(rows, [market[0]!], null, "all")), []);
  const excerpt = { state: "ready" as const, generated: "2026-09-02 10:00:00",
    paragraphs: [{ title: "主线", headline: "模拟市场摘要", sources: [{ id: "ev-0123456789", line: "模拟依据" }] }] };
  assert.doesNotMatch(reportText(p, null), /模拟市场摘要|生成于北京时间/);
  const text = reportText(p, null, new Map([
    ["2026-08-31", excerpt], ["2026-08-27", { ...excerpt, generated: "不可用日期" }],
  ]));
  assert.match(text, /前一交易日 2026-08-31 的 AI 市场复盘.*2026-09-02 10:00:00/);
  assert.match(text, /模拟市场摘要\n\[ev-0123456789\] 模拟依据/);
  assert.doesNotMatch(text, /不可用日期/);
});

test("报告无需标注即可看模式与个股走势。隐私模式隐藏费用、金额、单轮影响和下载按钮", async () => {
  const { textOf, withRenderer } = await import("./helpers/render.ts");
  const p = tradeProfile(rows.map(r => ({ ...r, playbook: null, as_planned: null })), [
    entry(win, { prev_5d_pct: 14.2 }), entry(loss, { prev_date: "2026-09-09", prev_mood: "hot", prev_5d_pct: -9 }),
  ], null, "all");
  await withRenderer(async r => {
    const { ProfileBody } = await r.load("/src/verticals/finance/journal/PersonalReport.tsx");
    const view = (hide: boolean, pending = false) => textOf(r.html(ProfileBody, { profile: p, hide, pending, index: null }));
    assert.match(view(false), /个人交易分析报告.*下载报告.*已纳入 2 轮未标打法/);
    assert.match(view(false), /-2,055\.71.*55\.71.*单轮影响有多大/);
    assert.match(view(true), /同一类型的两次入场.*对照 AI 市场复盘.*最近盈利.*14\.20%.*最近亏损.*-9\.00%/);
    assert.match(view(true), /前五日走势.*核对交易/);
    assert.doesNotMatch(view(true), /2,055|984\.29|3,040|55\.71|单轮影响有多大|下载报告/);
    assert.match(view(true), /••••/);
    assert.match(view(false, true), /正在核对交易日历/);
    const empty = textOf(r.html(ProfileBody, { profile: tradeProfile([], [], null, "all"), hide: false, pending: false, index: null }));
    assert.match(empty, /这个时段没有完整清仓的交易/);
    assert.doesNotMatch(empty, /0%|下载报告/);
  });
});
