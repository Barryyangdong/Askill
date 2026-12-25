// 盯盘「昨日涨停 · 分板位反馈」：复盘那张格子的实时版（liveFeedback.ts 算、LiveFeedbackPanel.tsx 画），今日速览竞价首屏也用它
import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import { FEEDBACK_LABELS, feedbackTotals, groupOf, liveFeedback, tierOf } from "../src/verticals/finance/shortline/liveFeedback.ts";
import { TODAY_PANELS, todayBoardIssues, todayPanelMeta } from "../src/verticals/finance/shortline/todayBoard.ts";
import { DEFAULT_PLACES } from "../src/verticals/finance/shortline/watch/templates.ts";
import { auctionNow } from "../src/verticals/finance/lib/glance.ts";
import type { LadderWatchRow, WatchView } from "../src/verticals/finance/shortline/watchTypes.ts";

const DAY = "2026-12-21";
const STAMP = "20261221092200";
const row = (code: string, boards: number, pct: number | null, extra: Partial<LadderWatchRow> = {}): LadderWatchRow => ({
  code, name: `票${code}`, boards, label: boards === 1 ? "首板" : `${boards}连板`, sector: "电池",
  price: pct == null ? null : 10, pct, amount_yuan: null, quote_time: pct == null ? null : STAMP, today: pct != null, at_limit: null, limit: null, ...extra,
});
const view = (rows: LadderWatchRow[], extra: Partial<WatchView> = {}): WatchView => ({
  date: DAY, clock: "09:22:10", phase: "auction", phase_label: "集合竞价", trading_day: true, detecting: true, poll_ms: 3000, quote_day: DAY,
  holdings: [], watchlist: [], ladder: { sample_date: "2026-12-18", quote_date: DAY, highest: Math.max(...rows.map(r => r.boards)), rows },
  turnover: null, bigcap: null, alerts: [], notes: [], rules: { surge_pct: 1.5, window_min: 3, cooldown_min: 5 }, source: "test", ...extra,
});
// 首板 5 只（1 只竞价涨停、2 只高开、1 只平开、1 只还没竞价报价），2 板 3 只（低开 6%、跌停、高开），3 板 1 只
const ROWS = [
  row("600001", 1, 10.02, { limit: "up" }), row("600002", 1, 3.1), row("600003", 1, 0.4), row("600004", 1, 0),
  row("600005", 1, null), row("600006", 2, -6.2), row("600007", 2, -10, { limit: "down" }), row("600008", 2, 1.5), row("300009", 3, -1.2),
];

test("分档和复盘取数层同一顺序：涨停 → 跌停 → 跌超 5% → 红 / 不红；平盘算小跌", () => {
  assert.equal(groupOf(9.99, "up"), "晋级涨停");
  assert.equal(groupOf(-9.98, "down"), "跌停");
  assert.equal(groupOf(-5, null), "跌超5%");
  assert.equal(groupOf(-4.99, null), "小跌");
  assert.equal(groupOf(0, null), "小跌");
  assert.equal(groupOf(0.01, null), "收红");
  assert.deepEqual([1, 2, 7].map(tierOf), ["首板", "2板", "7板"]);
});

test("竞价：按竞价价位分档，板位从低到高，最后一列是高开率（含竞价涨停）；没有竞价报价的单独计数、不当 0%", () => {
  const f = liveFeedback(view(ROWS))!;
  assert.equal(f.stage, "auction");
  assert.deepEqual(f.tiers, ["首板", "2板", "3板"]);
  assert.deepEqual(f.totals, { 首板: 5, "2板": 3, "3板": 1 });
  assert.deepEqual(f.matrix["首板"], { 晋级涨停: 1, 收红: 2, 小跌: 1, "跌超5%": 0, 跌停: 0, 合计: 4, 晋级率: 0.75 });
  assert.deepEqual(f.matrix["2板"], { 晋级涨停: 0, 收红: 1, 小跌: 0, "跌超5%": 1, 跌停: 1, 合计: 3, 晋级率: 0.333 });
  assert.equal(f.missing, 1);
  assert.equal(f.priced, 8);
  assert.deepEqual(f.details.map(d => d.code).slice(0, 3), ["600007", "600006", "300009"], "明细涨幅从低到高");
  assert.equal(feedbackTotals(f).晋级率, 0.5, "全体高开率：竞价涨停 1 + 高开 3，共 8 只有报价");
  assert.deepEqual(FEEDBACK_LABELS.auction.cols, { 晋级涨停: "涨停", 收红: "高开", 小跌: "平低开", "跌超5%": "低开超5%", 跌停: "跌停" });
});

test("盘中晋级率只数此刻在涨停价的；收盘后同一套分档换成「晋级 / 收红」", () => {
  const live = liveFeedback(view(ROWS, { phase: "morning", clock: "10:31:00" }))!;
  assert.equal(live.stage, "live");
  assert.equal(live.matrix["首板"]!.晋级率, 0.25);
  assert.equal(FEEDBACK_LABELS.live.rate, "晋级率");
  const closed = liveFeedback(view(ROWS, { phase: "closed", clock: "15:20:00" }))!;
  assert.equal(closed.stage, "closed");
  assert.equal(FEEDBACK_LABELS.closed.cols.晋级涨停, "晋级");
});

test("盘前不拿上一场报价冒充：只给各板位只数，格子全空", () => {
  const f = liveFeedback(view(ROWS.map(r => ({ ...r, today: false, quote_time: "20261218150000" })), { phase: "pre_open", clock: "08:40:00" }))!;
  assert.equal(f.stage, "pre");
  assert.equal(f.priced, 0);
  assert.deepEqual(f.totals, { 首板: 5, "2板": 3, "3板": 1 });
});

test("竞价里有一只报价还是上一场的：不进格子", () => {
  const f = liveFeedback(view([row("600001", 1, 5), row("600002", 1, 9.9, { today: false, quote_time: "20261218150000" })]))!;
  assert.equal(f.priced, 1);
  assert.equal(f.missing, 1);
});

test("休市：读数是上一个交易日收盘的，按收盘说法写；梯队和行情日对不上时不画", () => {
  const fri = "2026-12-18";
  const rows = ROWS.map(r => ({ ...r, today: false, quote_time: r.quote_time && "20261218150000" }));
  const f = liveFeedback(view(rows, { date: "2026-12-20", phase: "weekend", trading_day: false, quote_day: fri,
    ladder: { sample_date: "2026-12-17", quote_date: fri, highest: 3, rows } }))!;
  assert.equal(f.stage, "closed");
  assert.equal(f.frozen, true);
  assert.equal(f.date, fri);
  assert.equal(f.priced, 8);
  assert.equal(liveFeedback(view(ROWS, { quote_day: "2026-12-18" })), null);
  assert.equal(liveFeedback(view(ROWS, { ladder: null })), null);
});

test("旧数据没有 limit 时按幅度推算涨跌停，并记下推算了几只", () => {
  const rows = [row("600001", 1, 10, { price: 11 }), row("600002", 1, -10, { price: 9 }), row("600003", 1, 2)].map(({ limit: _drop, ...r }) => r as LadderWatchRow);
  const f = liveFeedback(view(rows, { phase: "afternoon", clock: "14:00:00" }))!;
  assert.equal(f.matrix["首板"]!.晋级涨停, 1);
  assert.equal(f.matrix["首板"]!.跌停, 1);
  assert.equal(f.inferred, 2);
});

test("登记进盯盘：竞价场景里有一格、默认版面有位置、内置看板排在实时连板天梯旁边，注册表自检干净", () => {
  const meta = todayPanelMeta("boardFeedback")!;
  assert.equal(meta.title, "昨日涨停 · 分板位反馈");
  assert.equal(meta.scene, 1);
  assert.deepEqual(meta.needs, ["poll"]);
  assert.ok(DEFAULT_PLACES.some(p => p[0] === "boardFeedback"));
  assert.deepEqual(todayBoardIssues(), []);
  assert.equal(TODAY_PANELS.filter(p => p.id === "boardFeedback").length, 1);
});

test("面板：竞价时列名是高开 / 平低开、最后一列高开率；09:20 前写明还能撤单；缺报价的写只数", async () => {
  await withRenderer(async r => {
    const { LiveFeedbackPanel } = await r.load("/src/verticals/finance/shortline/LiveFeedbackPanel.tsx");
    const text = textOf(r.html(LiveFeedbackPanel, { v: view(ROWS, { clock: "09:17:40" }) }));
    assert.match(text, /2026-12-18 涨停 9 只 · 集合竞价/);
    assert.match(text, /按竞价价位 · 09:20 前还能撤单，价位会变 · 1 只还没有竞价报价，没进格子/);
    assert.match(text, /昨板 涨停 高开 平低开 低开超5% 跌停 高开率/);
    assert.match(text, /首板 5 1 2 1 0 0 75%/);
    assert.match(text, /个股明细 8 只 · 涨幅升序/);
    const later = textOf(r.html(LiveFeedbackPanel, { v: view(ROWS, { clock: "09:24:30" }) }));
    assert.match(later, /按竞价价位 · 1 只还没有竞价报价/, "09:20 以后不再写还能撤单（口径说明里那句不算）");
    const live = textOf(r.html(LiveFeedbackPanel, { v: view(ROWS, { phase: "afternoon", clock: "13:40:00" }) }));
    assert.match(live, /昨板 涨停 红盘 小跌 跌超5% 跌停 晋级率/);
    assert.match(live, /按此刻价位 · 收盘前会变/);
    const pre = textOf(r.html(LiveFeedbackPanel, { v: view(ROWS.map(x => ({ ...x, today: false })), { phase: "pre_open", clock: "08:50:00" }) }));
    assert.match(pre, /09:15 集合竞价开始后，按竞价价位分档。 首板 5 只 2板 3 只 3板 1 只/);
    assert.match(textOf(r.html(LiveFeedbackPanel, { v: view(ROWS, { ladder: null }) })), /昨日梯队这次没取到/);
    // 刚启动、后台还在取第一份：画骨架，不说成没取到
    assert.doesNotMatch(textOf(r.html(LiveFeedbackPanel, { v: view(ROWS, { ladder: null, preparing: true }) })), /没取到/);
  });
});

test("今日速览：09:25 那张还没存时，竞价首屏用此刻的竞价报价现算，并写明定格前会变", () => {
  const hero = auctionNow(view(ROWS))!;
  assert.equal(hero.sentence, "竞价 09:22：昨日涨停股中位 +0.20%，高开 50%（取到 8/9 只，09:25 定格前会变）");
  assert.deepEqual(hero.cells.map(c => `${c.label} ${c.text}`), ["竞价中位 +0.20%", "高开占比 50%", "低开超 5% 2 只", "最高标 票300009 -1.20%"]);
  assert.equal(auctionNow(view(ROWS, { phase: "morning" })), null, "不是竞价时段不用它");
});
