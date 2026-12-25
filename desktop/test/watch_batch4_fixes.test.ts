// 盯盘第四批修掉的几个问题，各守一条：
// (a) 连板天梯面板变窄时四个字的股票名被截断；(b) 异动来源一栏露出 watchlist / ladder 这些英文键；
// (d) 接口出错回包是嵌套对象时，页面上写出 [object Object]。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import {
  LADDER_AXIS_PX, LADDER_GUTTER_PX, LADDER_LANES_MIN, fitLiveLadder, ladderColMinPx, ladderColPx, ladderLaneSizes, liveLadderLayout,
} from "../src/verticals/finance/shortline/liveLadder.ts";

const DAY = "2026-12-03";
type Row = Parameters<typeof liveLadderLayout>[0][number];
const NAMES = ["南方精密", "东土科技", "鸣志电器", "绿的谐波", "双环传动", "汇川机电", "华辰精工", "拓维智联"];
const row = (i: number, boards: number, pct: number): Row => ({
  code: String(600100 + i), name: NAMES[i % NAMES.length]!, boards, label: `${boards}板`, sector: "", price: 10, pct, amount_yuan: null,
  quote_time: "20261203103000", today: true, at_limit: false,
});
// 6 档板位、首板 20 只，涨跌幅挤在一起（会出「另有 N 只」）
function rows(): Row[] {
  const out: Row[] = [];
  [[6, 1], [5, 1], [4, 2], [3, 3], [2, 6], [1, 20]].forEach(([boards, n]) => { for (let k = 0; k < n!; k++) out.push(row(out.length, boards!, Math.round(Math.sin(out.length * 1.7) * 30) / 10)); });
  return out;
}

test("(a) 赛道压窄时「另有 N 只」的留白不参与压缩：每列留给标签的宽度不小于写全四个字要的宽度", () => {
  // 以前：(列宽 + 留白) 一起按比例压，标签宽 = 赛道宽 − 留白，压到 80 时只剩 30 多像素，名称成了「南方…」
  const lanes = Array.from({ length: 6 }, (_, i) => ({ count: 9, merged: i === 0, gutter: true }));
  for (const width of [520, 640, 760, 900]) {
    const sizes = ladderLaneSizes(lanes, width);
    sizes.forEach((s, i) => {
      const col = (s.width - s.gutter) / s.cols;
      assert.ok(col >= ladderColMinPx(lanes[i]!.merged), `宽 ${width} 第 ${i} 条：每列 ${col}`);
      assert.equal(s.gutter, LADDER_GUTTER_PX);
      assert.equal(s.compact, col < ladderColPx(lanes[i]!.merged), `宽 ${width} 第 ${i} 条的精简标记`);
    });
  }
  // 够宽时不精简
  assert.ok(ladderLaneSizes(lanes, 1400).every(s => !s.compact));
  // 四个字 12px 的名称 48px，加角标和内边距：最小列宽里放得下
  assert.ok(ladderColMinPx(false) - 8 >= 48 + 12);
  assert.ok(ladderColMinPx(true) - 8 >= 48 + 12 + 24, "并成一条的赛道还要写「N板」");
});

test("(a) 面板窄到每条压到最小也放不下时少分几条赛道，总宽不超面板；再窄才横向滚动，名称仍然写全", () => {
  const data = rows();
  const wide = fitLiveLadder(data, { date: DAY, width: 1100, plotHeight: 320 });
  assert.equal(wide.layout.lanes.length, 6);
  let last = 6;
  for (const width of [760, 620, 520, 430, 360]) {
    const fit = fitLiveLadder(data, { date: DAY, width, plotHeight: 320 });
    const n = fit.layout.lanes.length;
    assert.ok(n <= last && n >= LADDER_LANES_MIN, `宽 ${width}: ${n} 条`);
    if (n > LADDER_LANES_MIN) assert.ok(fit.total <= width, `宽 ${width}: 总宽 ${fit.total}`);
    assert.equal(fit.total, LADDER_AXIS_PX + fit.sizes.reduce((s, x) => s + x.width, 0));
    // 一只不丢
    assert.equal(fit.layout.lanes.reduce((s, l) => s + l.total, 0), data.length);
    fit.sizes.forEach((s, i) => assert.ok((s.width - s.gutter) / s.cols >= ladderColMinPx(fit.layout.lanes[i]!.merged), `宽 ${width} 第 ${i} 条`));
    last = n;
  }
  assert.ok(last < 6, "窄的时候赛道并少了");
});

test("(a) 窄面板里的天梯图：标签不写涨幅（悬停里有），四个字的名称完整写出", async () => {
  await withRenderer(async r => {
    const { LiveLadderChart } = await r.load("/src/verticals/finance/shortline/LiveLadderPanel.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const view = { date: DAY, clock: "10:30:00", phase: "morning", phase_label: "上午连续竞价", trading_day: true, detecting: true, poll_ms: 3000, quote_day: DAY,
      holdings: [], watchlist: [], turnover: null, bigcap: null, alerts: [], notes: [], rules: { surge_pct: 1.5, window_min: 3, cooldown_min: 5 }, source: "",
      ladder: { sample_date: "2026-12-02", quote_date: DAY, highest: 6, rows: rows() } };
    const render = (box: { width: number; plot: number }) => r.html(() => createElement(MemoryRouter, null, createElement(LiveLadderChart, { v: view, box })), {});
    const narrow = render({ width: 520, plot: 320 });
    const chips = narrow.match(/<span class="live-ladder-chip"[^>]*>.*?<\/span><\/span>|<span class="live-ladder-chip"[^>]*>/g) ?? [];
    assert.ok(chips.length > 5);
    assert.ok(chips.every(c => /data-compact="true"/.test(c)), "图上的标签都是精简的");
    assert.doesNotMatch(narrow, /live-ladder-pct/, "精简标签里不写涨幅");
    assert.match(narrow, /title="南方精密 600100 [+-]?\d/, "涨幅在悬停文字里");
    assert.match(textOf(narrow), /南方精密/);
    assert.match(textOf(narrow), /绿的谐波/);
    assert.doesNotMatch(textOf(narrow), /南方…|南方\.\.\./);
    // 宽的时候照旧写涨幅
    const wide = render({ width: 1200, plot: 320 });
    assert.match(wide, /live-ladder-pct/);
    assert.doesNotMatch(wide, /data-compact/);
  });
});

test("(b) 异动来源一栏：英文键换成中文，认不出的原样，重复的合并；「持仓与自选」的筛选也认英文键", async () => {
  await withRenderer(async r => {
    const { alertSourceText, AlertTile } = await r.load("/src/verticals/finance/shortline/LiveTab.tsx");
    assert.equal(alertSourceText(["watchlist", "ladder"]), "自选 · 昨日梯队");
    assert.equal(alertSourceText(["holdings", "turnover", "bigcap"]), "持仓 · 昨日成交额前十 · 大票");
    assert.equal(alertSourceText(["自选", "watchlist", "昨日2板"]), "自选 · 昨日2板");
    assert.equal(alertSourceText(["以后才有的名单"]), "以后才有的名单");
    assert.equal(alertSourceText(null), "");
    const { MemoryRouter } = await r.load("react-router-dom");
    const alert = (ts: string, code: string, name: string, sources: string[]) => ({ ts, code, name, kind: "封板", change_pct: null, price: 10, pct: 10, msg: `${name} 封板`, sources });
    const v = { date: DAY, clock: "10:30:00", phase: "morning", phase_label: "上午连续竞价", trading_day: true, detecting: true, poll_ms: 3000, quote_day: DAY,
      holdings: [], watchlist: [], ladder: null, turnover: null, bigcap: null, notes: [], rules: { surge_pct: 1.5, window_min: 3, cooldown_min: 5 }, source: "",
      alerts: [alert("10:29:41", "600001", "甲股份", ["watchlist"]), alert("10:28:10", "600002", "乙股份", ["ladder"]), alert("10:27:00", "600003", "丙股份", ["holdings", "bigcap"])] };
    const poll = { data: v, error: null, live: true, receivedAt: null, refresh: () => {} };
    const text = textOf(r.html(() => createElement(MemoryRouter, null, createElement(AlertTile, { poll })), {}));
    assert.match(text, /甲股份.*自选/);
    assert.match(text, /乙股份.*昨日梯队/);
    assert.match(text, /丙股份.*持仓 · 大票/);
    assert.doesNotMatch(text, /watchlist|ladder|holdings|bigcap|turnover/);
  });
});

test("行情池：名单空着时，刚启动、还在路上的写正在取，取过没成的才写没取到", async () => {
  await withRenderer(async r => {
    const { PoolTile } = await r.load("/src/verticals/finance/shortline/LiveTab.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const pool = (extra: object) => {
      const data = { date: DAY, clock: "21:30:00", phase: "after", phase_label: "收盘后", trading_day: true, detecting: false, poll_ms: 15_000, quote_day: DAY,
        holdings: [], watchlist: [], ladder: null, turnover: null, bigcap: null, alerts: [], notes: [], rules: { surge_pct: 1.5, window_min: 3, cooldown_min: 5 }, source: "", ...extra };
      const poll = { data, error: null, live: true, receivedAt: null, refresh: () => {} };
      return textOf(r.html(() => createElement(MemoryRouter, null, createElement(PoolTile, { poll })), {}));
    };
    const LISTS = ["昨日梯队", "大票名单", "昨日成交额前十"];
    const starting = pool({ preparing: true });
    for (const list of LISTS) assert.ok(starting.includes(`${list}正在取。`) && !starting.includes(`${list}这次没取到`), list);
    const partly = pool({ notes: ["昨日成交额前十正在取"] });
    assert.match(partly, /昨日成交额前十正在取。/);
    assert.match(partly, /昨日梯队这次没取到，看「数据」里的说明。/);
    assert.match(partly, /大票名单这次没取到。/);
  });
});

test("(d) 出错回包是嵌套对象（{ error: { code, message } }）时落成文字，页面上不出现 [object Object]", async () => {
  await withRenderer(async r => {
    const { errorBodyOf } = await r.load("/src/verticals/finance/lib/backend.ts");
    // 本机服务的形状
    assert.deepEqual(errorBodyOf({ error: "bad_query", message: "date 要写成 YYYY-MM-DD" }, 400), { code: "bad_query", message: "date 要写成 YYYY-MM-DD" });
    assert.deepEqual(errorBodyOf({ error: "conflict" }, 409), { code: "conflict", message: "conflict" });
    // 嵌套的（代理、别的服务、合成环境）：以前 message 成了对象，页面上是 [object Object]
    assert.deepEqual(errorBodyOf({ error: { code: "not_found", message: "没有这个接口" } }, 404), { code: "not_found", message: "没有这个接口" });
    assert.deepEqual(errorBodyOf({ error: { code: "x" } }, 500), { code: "x", message: "x" });
    assert.deepEqual(errorBodyOf({ error: {} }, 502), { code: "502", message: "HTTP 502" });
    assert.deepEqual(errorBodyOf(null, 500), { code: "500", message: "HTTP 500" });
    assert.deepEqual(errorBodyOf(["乱七八糟"], 500), { code: "500", message: "HTTP 500" });
    for (const body of [{ error: { code: "a", message: "b" } }, { error: {} }, { message: { x: 1 } }, null, "文字"]) {
      const out = errorBodyOf(body, 500);
      assert.equal(typeof out.message, "string");
      assert.doesNotMatch(`${out.code}${out.message}`, /object Object/);
    }

    // 展示层兜底：错误不是文字也不写 [object Object]
    const { DataState } = await r.load("/src/verticals/finance/components/ui/DataState.tsx");
    const shown = (error: unknown) => textOf(r.html(DataState, { error, errorTitle: "昨日读数没取到" }));
    assert.match(shown({ code: "not_found", message: "合成环境没有这个接口" }), /昨日读数没取到.*合成环境没有这个接口/);
    assert.match(shown({ code: "not_found" }), /昨日读数没取到.*原因不明/);
    const odd = new Error("x"); (odd as { message: unknown }).message = { code: "not_found", message: "嵌在 Error 里的" };
    assert.match(shown(odd), /嵌在 Error 里的/);
    for (const e of [{ a: 1 }, { message: { b: 2 } }, odd, [1, 2]]) assert.doesNotMatch(shown(e), /object Object/);
  });
});

test("(d) 昨日复盘：情绪历史没取到时写原因，不写 [object Object]", async () => {
  await withRenderer(async r => {
    const { YesterdaySummary } = await r.load("/src/verticals/finance/shortline/TodayDesk.tsx");
    const { shortlineViewQuery } = await r.load("/src/verticals/finance/shortline/useView.ts");
    const { ApiError, errorBodyOf } = await r.load("/src/verticals/finance/lib/backend.ts");
    const { MemoryRouter } = await r.load("react-router-dom");
    const client = r.queryClient() as unknown as { getQueryCache(): { build(c: unknown, o: unknown): { setState(s: unknown): void } } };
    // 把「近 5 日」那份查询置成出错：错误照 callBackend 的做法由回包拼出来
    const { code, message } = errorBodyOf({ error: { code: "not_found", message: "合成环境没有这个接口" } }, 404);
    for (const days of [5, 20, 60]) {
      const options = shortlineViewQuery.options({ id: "shortline_history", day: "2026-12-02", days });
      client.getQueryCache().build(client, options).setState({ status: "error", fetchStatus: "idle", error: new ApiError(message, 404, code), data: undefined, errorUpdateCount: 1, errorUpdatedAt: Date.now(), fetchFailureCount: 1 });
    }
    const text = textOf(r.html(() => createElement(MemoryRouter, null, createElement(YesterdaySummary, { day: "2026-12-02" })), {}, { client: client as never }));
    assert.match(text, /昨日复盘/);
    assert.doesNotMatch(text, /object Object/);
    if (/没取到/.test(text)) assert.match(text, /昨日读数没取到.*合成环境没有这个接口/);
  });
});
