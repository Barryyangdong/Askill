import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";

const S = await import("../src/verticals/finance/shortline/watch/lastLook.ts");

const alert = (ts: string, code: string, name: string, kind: string, sources: string[]) => ({ ts, code, name, kind, sources, change_pct: 0, price: 10, pct: 1, msg: "" });
const view = (clock: string, counts: Record<string, number | null>, more: Record<string, unknown> = {}): any => ({
  date: "2026-10-12", clock, phase: "morning", trading_day: true, holdings: [], watchlist: [], alerts: [], ladder: null,
  live_now: { counts, at: "2026-10-12T02:32:00.000Z" }, ...more,
});
const COUNTS = { limit_up: 18, broken: 6, limit_down: 9, highest_board: 3 };

test("上次看到：开盘前、竞价、休市日、涨停家数没到时不记", () => {
  assert.equal(S.lookOf(null, null), null);
  for (const phase of ["pre_open", "auction", "weekend"]) assert.equal(S.lookOf(view("09:20:00", COUNTS, { phase }), null), null, phase);
  assert.equal(S.lookOf(view("10:32:05", COUNTS, { trading_day: false }), null), null);
  assert.equal(S.lookOf(view("10:32:05", { ...COUNTS, limit_up: null }), null), null);
  assert.equal(S.lookOf(view("10:45:00", COUNTS), null), null, "停在 10:32 没更新上：不能当成「到现在」，也不记成下次对比的起点");
  assert.deepEqual(S.lookOf(view("10:32:05", COUNTS), null), { day: "2026-10-12", clock: "10:32:05", up: 18, broken: 6, down: 9, top: 3, median: null });
});

test("上次看到：隔了多久按交易分钟算，午休不算，换了一天不算", () => {
  const at = (clock: string, day = "2026-10-12") => ({ day, clock, up: 1, broken: 0, down: 0, top: 1, median: null });
  assert.equal(S.awayMinutes(null, at("10:00:00")), 0);
  assert.equal(S.awayMinutes(at("10:32:00"), at("11:05:00")), 33);
  assert.ok(S.awayMinutes(at("11:28:00"), at("13:03:00")) < S.AWAY_MINUTES, "午休一个半小时不当成离开过");
  assert.equal(S.awayMinutes(at("10:32:00", "2026-10-09"), at("11:05:00")), 0);
});

test("上次看到：只写变了的数，点出自己票的异动；隐私模式不点只在持仓里的票；什么都没变就没有这一行", () => {
  const prev = { day: "2026-10-12", clock: "10:32:05", up: 18, broken: 6, down: 9, top: 3, median: -0.42 };
  const now = { ...prev, clock: "11:05:10", up: 24, broken: 12, median: -1.31 };
  const alerts: any = [
    alert("10:58:00", "300750", "宁德时代", "急跌", ["自选"]), alert("10:50:00", "000001", "平安银行", "急拉", ["持仓"]),
    alert("10:41:00", "300750", "宁德时代", "急拉", ["自选"]), alert("10:20:00", "002594", "比亚迪", "急拉", ["自选"]), alert("10:55:00", "600825", "新华传媒", "开板", ["昨日梯队"]),
  ];
  const a = S.sinceAway(prev, now, alerts, false)!;
  assert.deepEqual([a.from, a.to], ["10:32", "11:05"]);
  assert.deepEqual(a.items.map((i: any) => `${i.label} ${i.from}>${i.to}`), ["涨停 18>24", "炸板 6>12", "昨涨停中位 -0.42%>-1.31%"], "跌停、最高板没变，不写");
  assert.deepEqual(a.stocks.map((s: any) => [s.name, s.kind, s.n]), [["宁德时代", "急跌", 2], ["平安银行", "急拉", 1]], "看过之前的、不是自己的票都不算");
  assert.deepEqual(S.sinceAway(prev, now, alerts, true)!.stocks.map((s: any) => s.name), ["宁德时代"]);
  assert.equal(S.sinceAway(prev, { ...prev, clock: "11:05:10" }, [], false), null);
});

test("上次看到：页面上一行写清从几点到现在、变了什么，可以收起", async () => {
  await withRenderer(async r => {
    const m = await r.load("/src/verticals/finance/shortline/watch/SinceAway.tsx");
    const html = r.html(m.SinceLine, { onClose: () => {}, away: { from: "10:32", to: "11:05", more: 2,
      items: [{ label: "涨停", from: "18", to: "24", tone: "up" }, { label: "跌停", from: "9", to: "21", tone: "down" }],
      stocks: [{ code: "300750", name: "宁德时代", kind: "急跌", n: 2 }] } });
    const text = textOf(html);
    assert.match(text, /上次看到\s*10:32\s*，到现在/);
    assert.match(text, /涨停\s*18\s*→\s*24/);
    assert.match(text, /宁德时代\s*急跌（2 次异动）/);
    assert.match(text, /另有 2 只有异动/);
    assert.match(html, /aria-label="收起"/);
  });
});
