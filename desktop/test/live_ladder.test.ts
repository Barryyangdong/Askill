import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import {
  LADDER_AXIS_PX, LADDER_CHIP_PX, LADDER_COL_MAX_PX, LADDER_GUTTER_PX, LADDER_PLOT_PAD_PX, boardTag, fitLiveLadder, inferLimit, ladderColPx, ladderGapPct,
  ladderLaneSizes, ladderY, limitPctOf, liveLadderLayout,
} from "../src/verticals/finance/shortline/liveLadder.ts";
import { TODAY_PANELS, todayBoardIssues } from "../src/verticals/finance/shortline/todayBoard.ts";

const DAY = "2026-12-03";
type Row = Parameters<typeof liveLadderLayout>[0][number];
const row = (code: string, boards: number, pct: number | null, extra: Partial<Row> = {}): Row => ({
  code, name: `票${code}`, boards, label: `${boards}板`, sector: "", price: pct == null ? null : 10, pct, amount_yuan: null,
  quote_time: pct == null ? null : "20261203103000", today: pct != null, at_limit: pct == null ? null : false, ...extra,
});

test("板块角标和涨跌停幅度按号段判：创业板 / 科创板 20%，北交所 30%，主板 10%，主板 ST 2026-07-06 前 5%", () => {
  assert.deepEqual(["600519", "000001", "002594", "300750", "301999", "688981", "689009", "920001", "830799", "430047"].map(boardTag),
    ["", "", "", "创", "创", "科", "科", "北", "北", "北"]);
  assert.equal(limitPctOf("600519", "贵州茅台", DAY), 10);
  assert.equal(limitPctOf("300750", "宁德时代", DAY), 20);
  assert.equal(limitPctOf("688981", "中芯国际", DAY), 20);
  assert.equal(limitPctOf("920001", "某北交所", DAY), 30);
  assert.equal(limitPctOf("600001", "*ST某某", "2026-07-03"), 5);
  assert.equal(limitPctOf("600001", "*ST某某", "2026-07-06"), 10);
  assert.equal(limitPctOf("300001", "ST创业", "2026-07-03"), 20, "创业板 ST 仍是 20%");
});

test("涨跌停推算：由现价和涨跌幅还原昨收再比涨跌停价；差一分钱不算；只有涨跌幅时按幅度比", () => {
  const at = (code: string, price: number | null, pct: number | null) => inferLimit({ code, name: "x", price, pct }, DAY);
  assert.equal(at("600001", 11, 10), "up");
  assert.equal(at("600001", 10.99, 9.9), null, "昨收 10.00，涨停价 11.00，10.99 没到");
  assert.equal(at("600001", 2.04, 10.27), "up", "低价股涨停价四舍五入后涨幅超过 10%");
  assert.equal(at("600001", 2.03, 9.73), null);
  assert.equal(at("600001", 9, -10), "down");
  assert.equal(at("300001", 11, 10), null, "创业板 10% 不是涨停");
  assert.equal(at("300001", 12, 20), "up");
  assert.equal(at("920001", 13, 30), "up");
  assert.equal(at("600001", null, 9.98), "up");
  assert.equal(at("600001", null, 9.9), null);
  assert.equal(at("600001", null, -10.01), "down");
  assert.equal(at("600001", 10, null), null);
});

test("分赛道：昨日 N 板进「晋级 N+1 板」，高板在左；赛道太多时最高几档并成一条", () => {
  const rows = [7, 6, 5, 4, 3, 2, 1, 1].map((b, i) => row(`60000${i}`, b, i));
  const all = liveLadderLayout(rows, { date: DAY, maxLanes: 8 });
  assert.deepEqual(all.lanes.map(l => l.title), ["晋级 8 板", "晋级 7 板", "晋级 6 板", "晋级 5 板", "晋级 4 板", "晋级 3 板", "晋级 2 板"]);
  assert.deepEqual(all.lanes.at(-1)!.from, "昨日 1 板");
  const merged = liveLadderLayout(rows, { date: DAY, maxLanes: 4 });
  assert.deepEqual(merged.lanes.map(l => `${l.title}|${l.from}|${l.total}`), ["晋级 5 板以上|昨日 4 板以上|4", "晋级 4 板|昨日 3 板|1", "晋级 3 板|昨日 2 板|1", "晋级 2 板|昨日 1 板|2"]);
  assert.equal(merged.lanes[0]!.merged, true);
  assert.equal(merged.lanes[1]!.merged, false);
});

test("高度按涨跌幅：+10% 在顶、0 在中间、-10% 在底；20cm 的票超出刻度时夹在边上并保留真实涨幅", () => {
  assert.deepEqual([10, 0, -10, 4, 25, -30].map(ladderY), [0, 0.5, 1, 0.3, 0, 1]);
  const lane = liveLadderLayout([row("300001", 1, 15.3, { price: 11.53 }), row("300002", 1, -12.5, { price: 8.75 }), row("600001", 1, 4)], { date: DAY }).lanes[0]!;
  const by = Object.fromEntries(lane.chips.map(c => [c.code, c]));
  assert.deepEqual([by["300001"]!.y, by["300001"]!.clamped, by["300001"]!.pct], [0, true, 15.3]);
  assert.deepEqual([by["300002"]!.y, by["300002"]!.clamped, by["300002"]!.pct], [1, true, -12.5]);
  assert.deepEqual([by["600001"]!.y, by["600001"]!.clamped], [0.3, false]);
  assert.equal(lane.sealed.length + lane.down.length, 0, "创业板 15% / -12.5% 既没涨停也没跌停");
});

test("后端判了在不在涨跌停价就照它的，不再按幅度推算；集合竞价、休市也一样", () => {
  const rows = [
    row("600001", 2, 10, { price: 11, at_limit: null, limit: "up" }),
    row("600002", 2, -10, { price: 9, at_limit: null, limit: "down" }),
    row("000590", 2, -10.04, { price: 7.26, at_limit: null, limit: null }),   // 收在跌停价、没封死：不在跌停名单里
  ];
  for (const frozen of [false, true]) {
    const got = liveLadderLayout(rows, { date: DAY, frozen });
    assert.deepEqual([got.sealed, got.down, got.sealedBy, got.lanes[0]!.chips.map(x => x.code)], [1, 1, "price", ["000590"]]);
  }
  assert.equal(liveLadderLayout([...rows, row("600003", 2, 1, { at_limit: null })], { date: DAY }).sealedBy, "mixed", "早先的回放没有存");
});

test("已封板优先用后端字段；后端不判（null）时按幅度推算；跌停一律推算；缺价不上图也不当 0%", () => {
  const rows = [
    row("600001", 2, 10, { price: 11, at_limit: true }),
    row("600002", 2, 10, { price: 11, at_limit: false }),   // 后端说没封住（比如刚开板报价还在涨停价），听后端的
    row("600003", 2, -10, { price: 9 }),
    row("600004", 2, null),
    row("600005", 2, 3, { today: false }),                  // 行情不是今天的
    row("600006", 2, 1.2),
  ];
  const known = liveLadderLayout(rows, { date: DAY });
  const lane = known.lanes[0]!;
  assert.deepEqual(lane.sealed.map(x => x.code), ["600001"]);
  assert.deepEqual(lane.down.map(x => x.code), ["600003"]);
  assert.deepEqual(lane.chips.map(x => x.code), ["600002", "600006"]);
  assert.equal(lane.missing, 2);
  assert.deepEqual([known.total, known.priced, known.sealed, known.down, known.missing, known.sealedBy], [6, 4, 1, 1, 2, "field"]);
  // 集合竞价 / 午休：at_limit 全是 null
  const guess = liveLadderLayout(rows.map(r => ({ ...r, at_limit: null })), { date: DAY });
  assert.deepEqual(guess.lanes[0]!.sealed.map(x => x.code), ["600001", "600002"]);
  assert.equal(guess.sealedBy, "inferred");
  assert.equal(liveLadderLayout([rows[0]!, { ...rows[5]!, at_limit: null }], { date: DAY }).sealedBy, "mixed");
  assert.equal(liveLadderLayout([rows[3]!], { date: DAY }).sealedBy, null);
});

test("同高度横向错开，列用完了收成「另有 N 只」；隔得够开的回到第一列", () => {
  const rows = [3.0, 2.9, 2.8, 2.7, 2.6, 0.5, -4].map((pct, i) => row(`60001${i}`, 1, pct));
  const lane = liveLadderLayout(rows, { date: DAY, colsOf: () => 2, gapPct: 1.3 }).lanes[0]!;
  assert.deepEqual(lane.chips.map(c => `${c.pct}@${c.col}`), ["3@0", "2.9@1", "0.5@0", "-4@0"]);
  assert.equal(lane.more.length, 1);
  assert.deepEqual(lane.more[0]!.items.map(x => x.pct), [2.8, 2.7, 2.6]);
  assert.equal(lane.more[0]!.y, ladderY(2.8));
  // 每一列里相邻两个标签至少隔 gapPct
  for (const col of [0, 1]) {
    const ys = lane.chips.filter(c => c.col === col).map(c => c.pct);
    for (let i = 1; i < ys.length; i++) assert.ok(ys[i - 1]! - ys[i]! >= 1.3, `${col}: ${ys}`);
  }
  // 默认列数按只数：≤3 只 1 列、≤10 只 2 列、≤24 只 3 列、其余 4 列
  const colsFor = (n: number) => liveLadderLayout(Array.from({ length: n }, (_, i) => row(String(600100 + i), 1, i % 5)), { date: DAY }).lanes[0]!.cols;
  assert.deepEqual([1, 3, 4, 10, 11, 24, 25, 60].map(colsFor), [1, 1, 2, 2, 3, 3, 4, 4]);
});

test("翻绿超过阈值就折叠，只留跌得最深的几只；点开（expanded）后全部画出来", () => {
  const rows = [2, -1, -2, -3, -4, -5, -6, -7, -8].map((pct, i) => row(`60002${i}`, 1, pct));
  const folded = liveLadderLayout(rows, { date: DAY, greenFold: 3, colsOf: () => 4 }).lanes[0]!;
  assert.deepEqual(folded.greens.map(x => x.pct), [-1, -2, -3, -4, -5]);
  assert.deepEqual(folded.chips.map(x => x.pct), [2, -6, -7, -8]);
  const open = liveLadderLayout(rows, { date: DAY, greenFold: 3, colsOf: () => 4, expanded: ["1"] }).lanes[0]!;
  assert.equal(open.greens.length, 0);
  assert.equal(open.chips.length + open.more.reduce((n, m) => n + m.items.length, 0), 9);
  assert.equal(liveLadderLayout(rows.slice(0, 4), { date: DAY, greenFold: 3 }).lanes[0]!.greens.length, 0, "刚好 3 只翻绿不折");
});

// 一份接近真实的梯队：7 档板位、首板 37 只，涨跌幅挤在一起（用固定的伪随机数）
function crowd(): Row[] {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out: Row[] = [];
  const add = (boards: number, n: number, base: number) => { for (let i = 0; i < n; i++) out.push(row(String(base + out.length), boards, Math.round((rnd() * 18 - 9) * 100) / 100)); };
  add(7, 1, 600000); add(6, 1, 600000); add(5, 2, 600000); add(4, 2, 300000); add(3, 4, 600000); add(2, 9, 600000); add(1, 37, 600000);
  return out;
}

test("天梯变高后显示更多翻绿样本，手动指定折叠数仍优先", () => {
  const rows = Array.from({ length: 9 }, (_, i) => row(String(600100 + i), 1, -i - 1));
  const lane = (plotHeight: number, greenFold?: number) =>
    fitLiveLadder(rows, { date: DAY, width: 900, plotHeight, greenFold }).layout.lanes[0]!;
  assert.equal(lane(320).greens.length, 3);
  assert.equal(lane(520).chips.length, 9);
  assert.equal(lane(520, 4).greens.length, 5);
});

test("按容器宽度分赛道：1280 / 1440 / 1920 屏的内容区宽度下总宽都不超；只数多的赛道列数多，放不下的进「另有 N 只」", () => {
  const rows = crowd();
  let lastCols = 0;
  for (const width of [820, 1008, 1168, 1650]) {
    const fit = fitLiveLadder(rows, { date: DAY, width, plotHeight: 320 });
    assert.ok(fit.total <= width, `${width}: 总宽 ${fit.total}`);
    assert.equal(fit.total, LADDER_AXIS_PX + fit.sizes.reduce((n, x) => n + x.width, 0));
    fit.layout.lanes.forEach((lane, i) => {
      const size = fit.sizes[i]!;
      assert.equal(lane.cols, size.cols);
      // 每列至少放得下一个完整的标签；有「另有 N 只」的赛道留了位置
      if (width >= 1008) assert.ok(size.width >= size.cols * ladderColPx(lane.merged) + size.gutter, `${width} ${lane.title}`);
      assert.ok(size.width <= size.cols * LADDER_COL_MAX_PX + size.gutter, `${width} ${lane.title} 每列有上限`);
      if (lane.more.length) assert.equal(size.gutter, LADDER_GUTTER_PX, `${width} ${lane.title}`);
      // 一只不丢：图上 + 另有 N 只 + 折叠的翻绿 + 封板 + 跌停 + 缺价 = 这条赛道的只数
      assert.equal(lane.chips.length + lane.more.reduce((n, m) => n + m.items.length, 0) + lane.greens.length + lane.sealed.length + lane.down.length + lane.missing, lane.total);
    });
    const cols = fit.sizes.map(x => x.cols);
    assert.ok(cols.at(-1)! >= Math.max(...cols.slice(0, -1)), `${width}: 首板赛道列数最多 ${cols}`);
    assert.ok(cols.at(-1)! <= 4, "列数有上限");
    const sum = cols.reduce((n, c) => n + c, 0);
    assert.ok(sum >= lastCols, `越宽列越多：${width} ${cols}`);
    lastCols = sum;
  }
  assert.deepEqual(fitLiveLadder(rows, { date: DAY, width: 1650, plotHeight: 320 }).sizes.map(x => x.cols), [1, 1, 1, 2, 2, 4], "够宽时回到按只数想要的列数");
  assert.ok(fitLiveLadder(rows, { date: DAY, width: 1008, plotHeight: 320 }).sizes.map(x => x.cols).reduce((n, c) => n + c, 0) < 11, "窄的时候少排几列");
  // 分列的规则本身：先各 1 列，余下的给每列只数最多的
  const sizes = ladderLaneSizes([{ count: 2, merged: true, gutter: false }, { count: 9, merged: false, gutter: true }, { count: 40, merged: false, gutter: true }], LADDER_AXIS_PX + 144 + 116 * 4 + 2 * LADDER_GUTTER_PX);
  assert.deepEqual(sizes.map(x => [x.cols, x.width, x.gutter]), [[1, 144, 0], [1, 116 + 44, 44], [3, 116 * 3 + 44, 44]]);
  // 每条 1 列都放不下：按比例压窄（总宽仍不超）；压到每条 80 为止，再窄才横向滚动
  const tight = ladderLaneSizes(Array.from({ length: 6 }, () => ({ count: 9, merged: false, gutter: true })), 900);
  assert.deepEqual(tight.map(x => [x.cols, x.width]), Array.from({ length: 6 }, () => [1, 142]));
  assert.ok(LADDER_AXIS_PX + tight.reduce((n, x) => n + x.width, 0) <= 900);
  assert.deepEqual(ladderLaneSizes([{ count: 9, merged: false, gutter: false }, { count: 40, merged: false, gutter: false }], 100).map(x => [x.cols, x.width]), [[1, 80], [1, 80]]);
});

test("按图的实际高度算防重叠间隔：160 / 292 / 600 高的图上，同一列相邻标签都不压住", () => {
  assert.equal(ladderGapPct(400), 1);
  assert.equal(ladderGapPct(200), 2);
  const rows = crowd();
  let lastDrawn = -1;
  for (const plotHeight of [160, 320, 620]) {
    const inner = plotHeight - 2 * LADDER_PLOT_PAD_PX;
    const fit = fitLiveLadder(rows, { date: DAY, width: 1168, plotHeight });
    assert.equal(fit.gapPct, ladderGapPct(inner));
    let drawn = 0;
    for (const lane of fit.layout.lanes) {
      drawn += lane.chips.length;
      for (let col = 0; col < lane.cols; col++) {
        const ys = lane.chips.filter(c => c.col === col).map(c => c.y * inner).sort((a, b) => a - b);
        for (let i = 1; i < ys.length; i++) assert.ok(ys[i]! - ys[i - 1]! >= LADDER_CHIP_PX - 1e-6, `高 ${plotHeight} ${lane.title} 第 ${col} 列：${ys[i - 1]} 和 ${ys[i]}`);
      }
      const marks = lane.more.map(m => m.y * inner);
      for (let i = 1; i < marks.length; i++) assert.ok(marks[i]! - marks[i - 1]! >= LADDER_CHIP_PX - 1e-6, `高 ${plotHeight} ${lane.title} 的「另有 N 只」`);
    }
    assert.ok(drawn >= lastDrawn, `图越高画得下的越多：${plotHeight} ${drawn}`);
    lastDrawn = drawn;
  }
});

test("注册表：实时连板天梯登记在行情池之前；格子不重叠", () => {
  assert.deepEqual(todayBoardIssues(), []);
  const ids = TODAY_PANELS.map(p => p.id);
  assert.ok(ids.indexOf("liveLadder") >= 0 && ids.indexOf("liveLadder") < ids.indexOf("pool"));
});

const VIEW = {
  date: DAY, clock: "10:30:00", phase: "morning", phase_label: "上午连续竞价", trading_day: true, detecting: true, poll_ms: 3000, quote_day: DAY,
  holdings: [], watchlist: [], turnover: null, bigcap: null, alerts: [], notes: [], rules: { surge_pct: 1.5, window_min: 3, cooldown_min: 5 }, source: "",
  ladder: { sample_date: "2026-12-02", quote_date: DAY, highest: 3, rows: [
    row("600001", 3, 10, { name: "高标甲", price: 11, at_limit: true }),
    row("300002", 2, 15.37, { name: "创板乙", price: 11.54 }),
    row("688003", 2, -3.21, { name: "科板丙" }),
    row("600004", 1, null, { name: "缺价丁" }),
    row("600005", 1, -10, { name: "跌停戊", price: 9 }),
    ...[-1, -1.5, -3, -4.5, -6, -7.5, -8.5, -9.5].map((pct, i) => row(`00010${i}`, 1, pct, { name: `绿${i}` })),
  ] },
} as any;

test("天梯图渲染：赛道表头、封板栏、跌停栏、缺价计数、角标、超出刻度标真实涨幅、翻绿折叠", async () => {
  await withRenderer(async r => {
    const { LiveLadder, LiveLadderChart } = await r.load("/src/verticals/finance/shortline/LiveLadderPanel.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const render = (component: unknown, props: object) => r.html(() => createElement(MemoryRouter, null, createElement(component as never, props)), {});
    const html = render(LiveLadder, { v: VIEW });
    const text = textOf(html);
    assert.match(text, /实时连板天梯/);
    assert.match(textOf(render(LiveLadder, { v: { ...VIEW, ladder: null } })), /没取到/);
    assert.doesNotMatch(textOf(render(LiveLadder, { v: { ...VIEW, ladder: null, preparing: true } })), /没取到/, "刚启动、后台还在取第一份：画骨架");
    assert.match(text, /2026-12-02 涨停 13 只 · 已封板 1 · 跌停 1/);
    assert.match(text, /1 只暂无有效涨跌幅，未计入涨跌停统计/);
    assert.match(text, /晋级 4 板 昨日 3 板 · 1 只 · 已封板 1/);
    assert.match(text, /晋级 3 板 昨日 2 板 · 2 只 · 已封板 0/);
    assert.match(text, /晋级 2 板 昨日 1 板 · 10 只 · 已封板 0 · 1 只暂无涨跌幅/);
    assert.match(text, /创板乙 创 \+15\.4 /, "20cm 超出刻度，标真实涨幅");
    assert.match(text, /科板丙 科 -3\.2 /);
    assert.match(text, /另有 2 只翻绿/, "8 只翻绿，留最深的 6 只");
    assert.doesNotMatch(text, /缺价丁/, "缺价的票不画");
    assert.doesNotMatch(text, /绿0|绿1/);
    assert.match(text, /绿2 -3\.0 /);
    assert.match(text, /绿7 -9\.5 /);
    assert.match(text, /\+10% \+8%.*0%.*-10%/);
    // 高标甲在封板栏、跌停戊在跌停栏（各带涨跌色的 data-tone）
    assert.match(html, /aria-label="晋级 4 板 已封板"[^>]*>\s*<li class="live-ladder-chip" data-tone="up"/);
    assert.match(html, /aria-label="晋级 2 板 跌停"[^>]*>\s*<li class="live-ladder-chip" data-tone="down"/);
    assert.match(html, /data-stock-link="300002"/, "标签是全站的个股链接（点开个股抽屉）");
    // 创板乙贴在刻度顶
    assert.match(html, /data-tone="up" title="创板乙 300002 \+15\.37%（超出刻度，贴在边上）" style="top:0%/);
    // 展开翻绿后全部画出来
    const open = textOf(render(LiveLadderChart, { v: VIEW, initialExpanded: ["1"] }));
    assert.match(open, /绿0/);
    assert.match(open, /收起翻绿/);

    // 竞价：后端不判封板 → 标题和表头写「涨停价」「推算」
    const auction = { ...VIEW, phase: "auction", phase_label: "集合竞价", ladder: { ...VIEW.ladder, rows: VIEW.ladder.rows.map((x: Row) => ({ ...x, at_limit: null })) } };
    const guess = textOf(render(LiveLadder, { v: auction }));
    assert.match(guess, /涨停价 1（推算）/);
    assert.match(guess, /晋级 4 板 昨日 3 板 · 1 只 · 涨停价 1/);
    assert.match(guess, /集合竞价）按涨跌停幅度推算是否达到涨停价/);

    // 今天一只都没取到：不画图，不写 0%
    const none = { ...VIEW, ladder: { ...VIEW.ladder, rows: VIEW.ladder.rows.map((x: Row) => ({ ...x, pct: null, price: null, today: false })) } };
    const empty = textOf(render(LiveLadder, { v: none }));
    assert.match(empty, /13 只暂无有效涨跌幅，暂不绘制天梯/);
    assert.doesNotMatch(empty, /已封板 0/);
    assert.match(textOf(render(LiveLadder, { v: { ...VIEW, ladder: null } })), /昨日梯队这次没取到/);
  });
});

test("盘前展示上一交易日涨停分布，竞价首笔之前不把上日价拿来排名，筛空和无样本分开提示", async () => {
  await withRenderer(async r => {
    const { LiveLadder } = await r.load("/src/verticals/finance/shortline/LiveLadderPanel.tsx");
    const { MarketDeck } = await r.load("/src/verticals/finance/shortline/watch/MarketDeck.tsx");
    const { EMPTY_WATCH } = await r.load("/src/verticals/finance/shortline/watch/WatchData.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const render = (v: object) => textOf(r.html(() => createElement(MemoryRouter, null,
      createElement(LiveLadder, { v }), createElement(MarketDeck, { data: { ...EMPTY_WATCH, poll: { data: v } } })), {}));
    const rows = Array.from({ length: 32 }, (_, i) => row(String(600000 + i), i < 3 ? 2 : 1, 10, {
      today: false, quote_time: "20261202150000", price: 11, name: `昨日股${i}`,
    }));
    const v = { ...VIEW, phase: "pre_open", clock: "08:30:00", ladder: { ...VIEW.ladder, highest: 2, rows } };
    for (const data of [v, { ...v, phase: "auction", clock: "09:15:00" }]) {
      const text = render(data);
      assert.match(text, /2026-12-03 等待当日报价/);
      assert.match(text, /上一交易日样本 · 2026-12-02 涨停 32 只/);
      assert.match(text, /2 板 3 只 首板 29 只/);
      assert.doesNotMatch(text, /缺价|暂无有效涨跌幅|昨日股|已封板|跌停|0%|昨板反馈|昨板分化/);
    }
    assert.doesNotMatch(render({ ...VIEW, phase: "pre_open" }), /高标甲|昨板反馈|昨板分化/, "盘前不采用即使标为当日的预填行情");
    const morning = render({ ...v, phase: "morning", clock: "10:00:00" });
    assert.match(morning, /32 只暂无有效涨跌幅/);
    assert.doesNotMatch(morning, /等待当日报价|昨日股|昨板反馈|昨板分化/);
    assert.match(render({ ...v, ladder: { ...v.ladder, rows: [] } }), /清除联动可查看全部样本/);
    assert.match(render({ ...v, ladder: { ...v.ladder, rows: [], highest: 0 } }), /上一交易日暂无可用涨停样本/);
  });
});

test("休市天梯和速览只用行情日一致的报价，按行情日推算，切回交易日或回放不沿用旧价", async () => {
  await withRenderer(async r => {
    const { LiveLadder } = await r.load("/src/verticals/finance/shortline/LiveLadderPanel.tsx");
    const { MarketDeck } = await r.load("/src/verticals/finance/shortline/watch/MarketDeck.tsx");
    const { EMPTY_WATCH } = await r.load("/src/verticals/finance/shortline/watch/WatchData.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const render = (v: object) => textOf(r.html(() => createElement(MemoryRouter, null,
      createElement(LiveLadder, { v }), createElement(MarketDeck, { data: { ...EMPTY_WATCH, poll: { data: v } } })), {}));
    const rows = [
      row("600001", 2, 10, { name: "行情日甲", price: 11, today: false, quote_time: "20261203150002" }),
      row("600002", 1, 8, { name: "错日乙", quote_time: "20261202150000" }),
      row("600003", 1, 7, { name: "缺时丙", quote_time: null }),
      row("600004", 1, 6, { name: "错时丁", quote_time: "20261203300000" }),
      row("600005", 1, null, { name: "无涨幅戊", price: 10, quote_time: "20261203150000" }),
    ];
    const v = { ...VIEW, date: "2026-12-05", phase: "weekend", phase_label: "周末休市", trading_day: false, ladder: { ...VIEW.ladder, highest: 2, rows } };
    for (const holiday of [v, { ...v, phase: "pre_open", phase_label: "今天休市" }]) {
      const text = render(holiday);
      assert.match(text, /休市 · 2026-12-03 行情 · 涨停价 1（推算）/);
      assert.match(text, /4 只暂无有效涨跌幅/);
      const judged = render({ ...holiday, ladder: { ...v.ladder, rows: rows.map((x, i) => ({ ...x, limit: i ? null : "up" })) } });
      assert.match(judged, /休市 · 2026-12-03 行情 · 涨停 1 · 跌停 0/);
      assert.doesNotMatch(judged, /（推算）/);
      assert.match(text, /行情日甲.*昨板分化.*行情日甲.*昨板反馈.*行情日甲/);
      assert.doesNotMatch(text, /错日乙|缺时丙|错时丁|无涨幅戊|等待当日报价/);
    }
    assert.equal(rows[0]!.today, false, "不修改全局行情的 today");
    for (const bad of [{ ...v, quote_day: null }, { ...v, quote_day: "2026-12-04" }, { ...v, trading_day: true, phase: "morning" }]) {
      const text = render(bad);
      assert.match(text, /无法核对梯队与行情日期/);
      assert.doesNotMatch(text, /行情日甲|昨板反馈|昨板分化/);
    }
    const replay = render({ ...VIEW, phase_label: "回放", ladder: { ...v.ladder, rows: [{ ...rows[0], today: true, at_limit: true }, rows[1]] } });
    assert.match(replay, /已封板 1/);
    assert.doesNotMatch(replay, /休市|错日乙/);
  });
});
