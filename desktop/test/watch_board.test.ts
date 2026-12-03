// 盯盘 · 盘中四个面板（涨跌分布与量能、题材涨停、综合排名、昨日风向标）：排版纯函数、面板画出来的内容、注册表登记。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { boardFoot, breadthBars, breadthShares, clockText, sealText, volumeCells, yiText } from "../src/verticals/finance/shortline/watchBoard.ts";
import { TODAY_FEED, TODAY_PANELS, todayBoardIssues, todayPanelsOf } from "../src/verticals/finance/shortline/todayBoard.ts";
import type { BoardBlock, BreadthData, Distribution, VolumeRead, WatchBoardView } from "../src/verticals/finance/shortline/watchTypes.ts";

const DAY = "2026-12-03", PREV = "2026-12-02";
const block = <T,>(data: T | null, extra: Partial<BoardBlock<T>> = {}): BoardBlock<T> => ({ data, reason: null, as_of: "2026-12-03T02:32:05.000Z", stale: false, ...extra });

const BIN_LABELS: [string, string, "up" | "flat" | "down", boolean][] = [
  ["limit_up", "涨停", "up", true], ["up7", "7%以上", "up", false], ["up5", "5~7%", "up", false], ["up2", "2~5%", "up", false], ["up0", "0~2%", "up", false],
  ["flat", "平", "flat", false], ["down0", "-2~0%", "down", false], ["down2", "-5~-2%", "down", false], ["down5", "-7~-5%", "down", false], ["down7", "-7%以下", "down", false], ["limit_down", "跌停", "down", true],
];
const COUNTS = [62, 48, 97, 613, 2204, 171, 1622, 402, 61, 33, 7];
const DIST: Distribution = {
  bins: BIN_LABELS.map(([key, label, side, limit], i) => ({ key, label, side, limit, count: COUNTS[i]! })),
  up: 3024, flat: 171, down: 2125, total: 5320,
};
const VOLUME: VolumeRead = {
  amount_yuan: 6.482e11, bj_amount_yuan: 8.3e9, prev_date: PREV, prev_full_yuan: 1.8183e12,
  progress: 0.372, progress_clock: "10:32", prev_same_time_yuan: 6.764e11, projected_yuan: 1.7425e12, change_pct: -4.2, closed: false, reason: null,
};
const BREADTH: BreadthData = { date: DAY, dist: DIST, dist_reason: null, volume: VOLUME, notes: [] };
const idle = <T,>(reason: string): BoardBlock<T> => ({ data: null, reason, as_of: null, stale: false });

export function boardView(over: Partial<WatchBoardView> = {}): WatchBoardView {
  return {
    date: DAY, clock: "10:32:07", phase: "morning", trading_day: true, quote_day: DAY, session: true, poll_ms: 15000, updating: false,
    breadth: block(BREADTH), themes: idle("还没取"), ranks: idle("还没取"), vane: idle("还没取"), source: "合成", ...over,
  };
}

test("金额、时间的写法：万亿 / 亿分档；首封时间只留时分；缺的写「—」", () => {
  assert.equal(yiText(1.62827031e12), "1.63 万亿");
  assert.equal(yiText(8.432e11), "8,432 亿");
  assert.equal(yiText(1.6732e10), "167.3 亿");
  assert.equal(yiText(5.187e8), "5.19 亿");
  assert.equal(yiText(null), "—");
  assert.equal(yiText(Number.NaN), "—");
  assert.equal(sealText("093050"), "09:30");
  assert.equal(sealText(null), "—");
  assert.equal(clockText("2026-12-03T02:32:05.000Z"), "10:32:05", "按北京时间写");
});

test("涨跌分布：柱高按最多的一档归一，有家数的至少露一点；比例条三段合计 100%", () => {
  const bars = breadthBars(DIST);
  assert.equal(bars.length, 11);
  assert.equal(bars[4]!.height, 1, "家数最多的一档顶到头");
  assert.equal(bars[10]!.height, 0.02, "7 家也要看得见");
  assert.equal(breadthBars({ ...DIST, bins: DIST.bins.map(b => ({ ...b, count: b.key === "flat" ? 0 : b.count })) })[5]!.height, 0, "0 家不画");
  const s = breadthShares(DIST)!;
  assert.ok(Math.abs(s.up + s.flat + s.down - 100) < 0.11);
  assert.ok(s.up > s.down && s.flat > 0);
  assert.equal(breadthShares({ up: 0, flat: 0, down: 0 }), null, "一家都没有就不画比例条");
});

test("量能：盘中四格（此刻、昨日同刻估算、推算全天、昨日全天）；不推算时写原因；收盘后改成全天比全天", () => {
  const live = volumeCells(VOLUME);
  assert.deepEqual(live.map(c => c.label), ["此刻成交额", "昨日同刻（估）", "推算全天", "昨日全天"]);
  assert.deepEqual(live.map(c => c.value), ["6,482 亿", "6,764 亿", "1.74 万亿", "1.82 万亿"]);
  assert.equal(live[1]!.sub, "昨日 10:32 成交了全天的 37.2%");
  assert.equal(live[2]!.sub, "较昨日 -4.2%");
  assert.equal(live[2]!.tone, "down");
  const early = volumeCells({ ...VOLUME, progress: null, progress_clock: null, prev_same_time_yuan: null, projected_yuan: null, change_pct: null, reason: "开盘不到 5% 的进度，推算偏差太大，先不推算" });
  assert.equal(early[2]!.value, "—", "不推算就不给数");
  assert.equal(early[2]!.sub, "开盘不到 5% 的进度，推算偏差太大，先不推算");
  assert.equal(early[2]!.tone, undefined);
  const closed = volumeCells({ ...VOLUME, amount_yuan: 1.6283e12, closed: true, progress: null, prev_same_time_yuan: null, projected_yuan: null, change_pct: -10.4 });
  assert.deepEqual(closed.map(c => c.label), ["全天成交额", "昨日全天", "较昨日"]);
  assert.equal(closed[2]!.value, "-10.4%");
});

test("脚注：交易时段写取到的时间和刷新间隔；收盘、休市、午休写明下面是什么时候的读数；最近一次没取到要说", () => {
  const v = boardView();
  assert.equal(boardFoot(v, v.breadth, 30), "10:32:05 取到 · 交易时段约每 30 秒刷新");
  assert.match(boardFoot({ ...v, session: false, phase: "closed" }, v.breadth, 30), /已收盘：下面是今天收盘时的读数，只在交易时段刷新/);
  assert.match(boardFoot({ ...v, session: false, phase: "weekend", trading_day: false, quote_day: PREV }, v.breadth, 30), /今天休市：下面是 2026-12-02 收盘时的读数/);
  assert.match(boardFoot({ ...v, session: false, phase: "lunch" }, v.breadth, 30), /午间休市/);
  assert.match(boardFoot(v, { ...v.breadth, stale: true, reason: "东财超时" }, 30), /最近一次没取到（东财超时），下面是 10:32:05 取到的/);
  assert.equal(boardFoot(v, idle("x"), 30), "", "没有数据就没有脚注");
});

async function panels<T>(fn: (h: { text: (node: ReactNode) => string; html: (node: ReactNode) => string; load: (p: string) => Promise<Record<string, any>> }) => Promise<T>): Promise<T> {
  return withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (node: ReactNode) => r.html(() => createElement(MemoryRouter, {}, node), {});
    return fn({ html, text: node => textOf(html(node)), load: r.load });
  });
}

test("涨跌分布与量能面板：11 档家数、三段比例、量能四格和口径都画出来；没取到的写原因，不写成 0", async () => {
  await panels(async ({ text, html, load }) => {
    const { BreadthPanel } = await load("/src/verticals/finance/shortline/BreadthPanel.tsx");
    const view = boardView();
    const out = text(createElement(BreadthPanel, { board: { view, error: null } }));
    assert.match(out, /涨跌分布与量能/);
    assert.match(out, /上涨 3024 · 平 171 · 下跌 2125/);
    for (const [, label] of BIN_LABELS) assert.ok(out.includes(label), `缺少档位 ${label}`);
    assert.match(out, /2204/);
    assert.match(out, /此刻成交额\s*6,482 亿/);
    assert.match(out, /昨日同刻（估）\s*6,764 亿/);
    assert.match(out, /推算全天\s*1\.74 万亿\s*较昨日 -4\.2%/);
    assert.match(out, /北交所另有 83\.00 亿/);
    assert.match(out, /昨日同刻是估算/, "口径在 ⓘ 里");
    assert.match(out, /10:32:05 取到 · 交易时段约每 30 秒刷新/);
    assert.equal((html(createElement(BreadthPanel, { board: { view, error: null } })).match(/data-side="(up|down)" data-limit="true"/g) ?? []).length, 2, "涨停、跌停两档单独标出");

    const noDist = text(createElement(BreadthPanel, { board: { view: boardView({ breadth: block({ ...BREADTH, dist: null, dist_reason: "涨跌分布档位不全，这次不画" }) }), error: null } }));
    assert.match(noDist, /涨跌分布档位不全，这次不画/);
    assert.match(noDist, /此刻成交额/, "分布没有，量能照画");

    const pre = text(createElement(BreadthPanel, { board: { view: boardView({ session: false, phase: "pre_open", breadth: idle("09:15 集合竞价开始后才有今天的涨跌分布") }), error: null } }));
    assert.match(pre, /09:15 集合竞价开始后才有今天的涨跌分布/);
    assert.doesNotMatch(pre, /上涨 0|0 家/);

    const closed = text(createElement(BreadthPanel, { board: { view: boardView({ session: false, phase: "closed",
      breadth: block({ ...BREADTH, volume: { ...VOLUME, closed: true, progress: null, prev_same_time_yuan: null, projected_yuan: null, change_pct: -10.4 } }) }), error: null } }));
    assert.match(closed, /全天成交额/);
    assert.match(closed, /已收盘：下面是今天收盘时的读数，只在交易时段刷新/);
    assert.doesNotMatch(closed, /推算全天\s*[\d—]/, "收盘后没有推算那一格");

    assert.match(text(createElement(BreadthPanel, { board: { view: null, error: "本机服务没连上" } })), /涨跌分布没取到/);
  });
});

test("注册表：涨跌分布并在「盘中读数」一章指标带下面（收盘后在「收盘定稿」），看板在盘中读数场景；自检通过", () => {
  assert.deepEqual(todayBoardIssues(), []);
  assert.deepEqual(todayPanelsOf("live", "band").map(p => p.id), ["band", "breadth"]);
  assert.deepEqual(todayPanelsOf("closed", "close").map(p => p.id), ["close", "band", "breadth"]);
  const meta = TODAY_PANELS.find(p => p.id === "breadth")!;
  assert.equal(meta.scene, 2);
  assert.equal(meta.live, true);
  assert.ok(TODAY_FEED.live.includes("band"));
});
