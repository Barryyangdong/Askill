/** 龙虎榜:净买卖居前只排单日榜、多日榜单列;较前一交易日给差额,百分比没意义时不给 */
import assert from "node:assert/strict";
import test from "node:test";
import { dailyTrend, dragonChange, netRank, type Daily, type DragonRow, type TrendPoint } from "../src/finance/shortline/dragon_review.ts";

const none = { buy: null, sell: null, net: null, turnover: null };
const row = (name: string, net: number | null, span: number | null = 1): DragonRow => ({
  symbol: "600001", name, board: "SH", pct: 1, span, reason: "上榜原因", total: { ...none, net }, hot: { ...none, seats: [] }, institution: { ...none, seats: [] },
});
const point = (date: string, total: number | null, hot: number | null, institution: number | null, turnover = 2e9, uncounted = 0): TrendPoint => {
  const g = (net: number | null) => ({ turnover, net });
  return { date, uncounted, total: g(total), hot: g(hot), institution: g(institution), northbound: g(3e8), quant: g(1e8), retail: g(1e8) };
};

test("名次只用单日榜的数,多日榜单列并标明累计几天,净额缺的不排", () => {
  const rank = netRank([row("三日大", 9e8, 3), row("单日二", 1e8), row("单日一", 4e8), row("卖", -2e8), row("十日", -10e8, null), row("缺", null)]);
  assert.deepEqual(rank.buy.map((r) => [r.name, r.net, r.span_label]), [["单日一", 4e8, "单日"], ["单日二", 1e8, "单日"]]);
  assert.deepEqual(rank.sell.map((r) => r.name), ["卖"]);
  assert.deepEqual(rank.multi_day.map((r) => [r.name, r.span, r.span_label]), [["十日", null, "多日累计"], ["三日大", 3, "三日累计"]]);
  assert.equal(netRank(Array.from({ length: 12 }, (_, i) => row(`股${i}`, 1e8 + i))).buy.length, 8);
});

test("较前一交易日:差额按亿元;由负转正、基数不到 1 亿的百分比为 null", () => {
  // 2026-12-22 → 12-23 的真实读数:原来写成 +932.48% 和 +208.64%
  const change = dragonChange([point("2026-12-22", 110379106.73, -213770302.14, 81069363.68), point("2026-12-23", 1139639137.9, 232229691.08, 324060362.32, 1.5e9)], "2026-12-23")!;
  assert.equal(change.prev_date, "2026-12-22");
  assert.deepEqual(change.total.net, { diff_yi: 10.29, pct: 932.48 }, "同号、基数 1.10 亿:照给");
  assert.deepEqual(change.hot.net, { diff_yi: 4.46, pct: null }, "由负转正");
  assert.deepEqual(change.institution.net, { diff_yi: 2.43, pct: null }, "基数 0.81 亿");
  assert.deepEqual(change.total.turnover, { diff_yi: -5, pct: -25 });
  const both = dragonChange([point("2026-12-22", -4e8, 1e8, null), point("2026-12-23", -2e8, 0, 1e8)], "2026-12-23")!;
  assert.deepEqual([both.total.net, both.hot.net, both.institution.net], [{ diff_yi: 2, pct: 50 }, { diff_yi: -1, pct: null }, { diff_yi: null, pct: null }]);
  assert.equal(dragonChange([point("2026-12-23", 1, 1, 1)], "2026-12-23"), null, "窗口里没有前一天");
});

// ── 一天的合计:按席位分的几项只加对得上账的单日榜 ──
const sums = (net: number | null, seats = 0) => ({ buy: net === null ? null : Math.max(net, 0), sell: net === null ? null : Math.max(-net, 0), net, turnover: net === null ? null : Math.abs(net),
  seats: Array.from({ length: seats }, (_, i) => ({ name: `席位${i}`, seat: `席位${i}`, buy: 0, sell: 0, net: 0, turnover: 0 })) });
type Nets = Partial<Record<"hot" | "institution" | "northbound" | "quant" | "retail" | "other", number>>;
const listed = (symbol: string, total: number, nets: Nets | null, extra: Partial<DragonRow> = {}): DragonRow => ({
  symbol, name: symbol, board: "SH", pct: 1, span: 1, reason: "日涨幅偏离值达到7%", total: { buy: null, sell: null, net: total, turnover: Math.abs(total) * 2 },
  seat_complete: nets !== null, seat_state: nets !== null ? "ok" : "incomplete",
  ...Object.fromEntries((["hot", "institution", "northbound", "quant", "retail", "other"] as const).map((g) => [g, sums(nets === null ? null : nets[g] ?? 0, nets === null ? 2 : 0)])),
  ...extra,
} as DragonRow);
const dayOf = (rows: DragonRow[], extra: Partial<Daily> = {}): Daily => ({ date: "2026-12-16", rows, gaps: [], ...extra });

test("一只票的席位对不上账,只跳过它、数进 uncounted,不把整天的游资和机构清空", () => {
  // 2026-11-30、12-16 原来就是这样整天为空的:各有一只票交易所只披露了不满五家(那两只现在对得上账;这里用真对不上的)
  const got = dailyTrend(dayOf([
    listed("600001", 5e8, { hot: 2e8, institution: -1e8, northbound: 3e8, quant: 4e7, retail: 6e7 }),
    listed("600002", -2e8, { hot: -5e7, institution: 1e8 }),
    listed("600003", 9e8, null),
  ]));
  assert.equal(got.uncounted, 1);
  assert.deepEqual([got.total.net, got.hot.net, got.institution.net, got.northbound.net, got.quant.net, got.retail.net], [12e8, 1.5e8, 0, 3e8, 4e7, 6e7], "总榜照用汇总,三只都算");
  assert.equal(got.hot.turnover, 2.5e8);
});

test("按投资者类别披露的、多日榜不算漏;全都没有明细时各项为空", () => {
  const rows = [
    listed("600001", 5e8, { hot: 2e8 }),
    listed("600002", 1e8, null, { seat_state: "by_investor" }),                      // 单日榜里按投资者类别披露的:没有营业部,不算漏
    listed("600003", 7e8, null, { span: 3 }),                                        // 多日榜:不进任何合计
  ];
  const got = dailyTrend(dayOf(rows));
  assert.deepEqual([got.uncounted, got.total.net, got.hot.net], [0, 6e8, 2e8]);
  // 东财没取到、用交易所原文的那天:一只对得上的都没有,按席位分的几项没有数(不写成 0)
  const backup = dailyTrend(dayOf([listed("600001", 5e8, null, { seat_state: "none" }), listed("600002", 1e8, null, { seat_state: "none" })], { via: "exchange" }));
  assert.deepEqual([backup.uncounted, backup.hot.net, backup.institution.net, backup.northbound.net, backup.quant.turnover], [2, null, null, null, null]);
  // 手上只有旧分类的那天:总榜照算,其余不算,也不说「有几只没计入」
  const stale = dailyTrend(dayOf([listed("600001", 5e8, { hot: 2e8 })], { stale_labels: true }));
  assert.deepEqual([stale.uncounted, stale.total.net, stale.hot.net, stale.retail.net], [0, 5e8, null, null]);
  // 没有单日榜的日子
  const none = dailyTrend(dayOf([listed("600003", 7e8, { hot: 1e8 }, { span: 3 })]));
  assert.deepEqual([none.total.net, none.hot.net, none.uncounted], [null, null, 0]);
});

test("较前一交易日:哪一天有没计入的股票,按席位分的几项就不比(范围不一样);总榜照比;北向也给", () => {
  const full = dragonChange([point("2026-12-15", 4e8, 2e8, 1e8), point("2026-12-16", 6e8, 3e8, 2e8)], "2026-12-16")!;
  assert.deepEqual([full.hot.net.diff_yi, full.institution.net.diff_yi, full.northbound.net.diff_yi, full.total.net.diff_yi], [1, 1, 0, 2]);
  assert.deepEqual(Object.keys(full).sort(), ["hot", "institution", "northbound", "prev_date", "total"]);
  for (const series of [
    [point("2026-12-15", 4e8, 2e8, 1e8, 2e9, 1), point("2026-12-16", 6e8, 3e8, 2e8)],
    [point("2026-12-15", 4e8, 2e8, 1e8), point("2026-12-16", 6e8, 3e8, 2e8, 2e9, 2)],
  ]) {
    const change = dragonChange(series, "2026-12-16")!;
    assert.deepEqual([change.hot.net, change.institution.turnover, change.northbound.net], [{ diff_yi: null, pct: null }, { diff_yi: null, pct: null }, { diff_yi: null, pct: null }]);
    assert.equal(change.total.net.diff_yi, 2);
  }
});
