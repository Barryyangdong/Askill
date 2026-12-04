// 交易模式第三期遗留项的界面测试：时间按这台电脑的时区显示、资金曲线的最大回撤标注、浮层的定位和键盘、
// 回收区、取消回测。渲染出来断言用户看得到的内容；定位、时间、差值这些规则用纯函数单测。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import type {
  ModeCurvePoint, ModeDrawdown, ModeRunSummary, ModeView, MyTactic, PanelStatus, RunSummary, TacticAst, TacticStats, TacticsView, TrashItem,
} from "../src/verticals/finance/lib/tactics.ts";

const NOW = new Date("2026-12-04T03:00:00.000Z");
const at = (timeZone: string) => ({ timeZone, now: NOW });

// ------------------------------------------------------------------ 第 1 项：时间

test("事件时刻按电脑时区显示：同一时刻在东八区、东九区、纽约、印度各是几点；跨日、跨年、半小时时区、夏令时都对", async () => {
  await withRenderer(async (r) => {
  const { EXCHANGE_TIME_NOTE, fmtWhen, fmtWhenZone, localZone, whenParts, zoneLabel, zoneOffsetMinutes } = await r.load("/src/verticals/finance/lib/tactics.ts");
  // 北京时间 12-03 21:08:31 = UTC 13:08:31
  const iso = "2026-12-03T21:08:31+08:00";
  assert.equal(fmtWhen(iso, at("Asia/Shanghai")), "12-03 21:08");
  assert.equal(fmtWhenZone(iso, at("Asia/Shanghai")), "12-03 21:08（UTC+8）");
  assert.equal(fmtWhenZone(iso, at("Asia/Tokyo")), "12-03 22:08（UTC+9）");
  assert.equal(fmtWhenZone(iso, at("America/New_York")), "12-03 08:08（UTC-5）");
  assert.equal(fmtWhenZone(iso, at("Asia/Kolkata")), "12-03 18:38（UTC+5:30）");
  assert.equal(fmtWhenZone(iso, at("UTC")), "12-03 13:08（UTC）");
  assert.equal(fmtWhenZone(iso, at("America/St_Johns")), "12-03 09:38（UTC-3:30）");
  // 服务端存的是 UTC（…Z）：同一个时刻，写法不同结果一样
  assert.equal(fmtWhenZone("2026-12-03T13:08:31.000Z", at("Asia/Tokyo")), "12-03 22:08（UTC+9）");

  // 跨日：北京时间 23:30 在东京已经是第二天，在纽约还是当天上午；日期跟着时区走
  const late = "2026-12-03T23:30:00+08:00";
  assert.equal(fmtWhen(late, at("Asia/Tokyo")), "12-04 00:30");
  assert.equal(whenParts(late, at("Asia/Tokyo"))!.date, "2026-12-04");
  assert.equal(fmtWhen(late, at("America/New_York")), "12-03 10:30");
  // 北京时间凌晨在纽约是前一天
  assert.equal(fmtWhenZone("2026-12-03T02:15:00+08:00", at("America/New_York")), "12-02 13:15（UTC-5）");
  // 跨年：不是今年的带上年份；「今年」也按那个时区算
  assert.equal(fmtWhen("2025-12-31T23:30:00+08:00", at("Asia/Shanghai")), "2025-12-31 23:30");
  assert.equal(fmtWhen("2025-12-31T23:30:00+08:00", { timeZone: "Asia/Tokyo", now: new Date("2026-01-01T00:10:00+09:00") }), "01-01 00:30");
  assert.equal(fmtWhen("2026-01-01T00:30:00+09:00", { timeZone: "America/New_York", now: new Date("2026-01-01T00:40:00+09:00") }), "12-31 10:30", "纽约还在 2025 年：同年，不带年份");
  // 夏令时：纽约 7 月是 UTC-4，12 月是 UTC-5，按那个时刻算，不按现在算
  assert.equal(fmtWhenZone("2026-07-01T21:00:00+08:00", at("America/New_York")), "07-01 09:00（UTC-4）");
  assert.equal(zoneOffsetMinutes(new Date("2026-07-01T00:00:00Z"), "America/New_York"), -240);
  assert.equal(zoneOffsetMinutes(new Date("2026-12-01T00:00:00Z"), "America/New_York"), -300);
  assert.equal(zoneOffsetMinutes(new Date("2026-12-01T00:00:00Z"), "Asia/Kolkata"), 330);

  // 悬停的完整写法：带秒、带时区、说明是这台电脑的时区
  assert.equal(whenParts(iso, at("Asia/Tokyo"))!.full, "2026-12-03 22:08:31（UTC+9，这台电脑的时区）");
  assert.deepEqual([zoneLabel(0), zoneLabel(480), zoneLabel(540), zoneLabel(-300), zoneLabel(330), zoneLabel(-210), zoneLabel(345)], ["UTC", "UTC+8", "UTC+9", "UTC-5", "UTC+5:30", "UTC-3:30", "UTC+5:45"]);
  assert.equal(localZone(at("Asia/Tokyo")), "UTC+9");
  assert.match(localZone(), /^UTC([+-]\d{1,2}(:\d\d)?)?$/, "不给时区就是这台电脑现在的时区");
  // 没有时间、不是时间：不编一个出来
  assert.equal(fmtWhen(null), "—");
  assert.equal(fmtWhenZone(undefined), "—");
  assert.equal(fmtWhen("不是时间"), "不是时间");
  assert.equal(whenParts("不是时间"), null);
  assert.equal(EXCHANGE_TIME_NOTE, "交易日，北京时间");
  });
});

test("时间组件：显示这台电脑时区的时刻，悬停是完整写法；旁边可带时区；口径说明写清两种时间", async () => {
  await withRenderer(async (r) => {
    const { When, TimeNote } = await r.load("/src/verticals/finance/tactics/When.tsx");
    const iso = "2026-12-03T21:08:31+08:00";
    const plain = r.html(When, { iso, timeZone: "Asia/Tokyo", now: NOW });
    assert.match(plain, /<time dateTime="2026-12-03T21:08:31\+08:00" title="2026-12-03 22:08:31（UTC\+9，这台电脑的时区）"[^>]*>12-03 22:08<\/time>/);
    assert.equal(textOf(r.html(When, { iso, zone: true, timeZone: "America/New_York", now: NOW })).replace(/\s+/g, ""), "12-0308:08（UTC-5）");
    assert.equal(textOf(r.html(When, { iso: null })), "—");
    assert.equal(textOf(r.html(TimeNote, { timeZone: "Asia/Kolkata", now: NOW })).replace(/\s+/g, ""), "回测时间按这台电脑的时区（UTC+5:30）显示；数据截止、区间和表里的日期都是交易日，北京时间。");
  });
});

// ------------------------------------------------------------------ 第 2 项：资金曲线上的最大回撤

const point = (date: string, equity: number, over: Partial<ModeCurvePoint> = {}): ModeCurvePoint => ({
  date, equity, cash: equity, market_value: 0, position_pct: 30, holdings: 1, day_pnl: 0, day_return_pct: 0, drawdown_pct: 0, cap: 6, no_new: false, buys: 0, sells: 0, ...over,
});
const CURVE = [point("2026-06-01", 200000), point("2026-06-02", 224000), point("2026-06-03", 210000), point("2026-06-04", 180000), point("2026-06-05", 195000), point("2026-06-08", 230000)];
const DD: ModeDrawdown = { pct: 19.64, amount: 44000, peak_date: "2026-06-02", trough_date: "2026-06-04", recovered_date: "2026-06-08", peak_equity: 224000, trough_equity: 180000, note: null };
const PALETTE = { text: "#888", grid: "#222", axis: "#333", strong: "#eee", primary: "#ddd", benchmark: "#999", rise: "#e33", fall: "#2a6", neutral: "#111", tooltipBg: "#000", tooltipText: "#fff" };

test("资金曲线的配置：最大回撤用区域标注铺出峰到谷，峰值谷值各一个标注点，初始资金一条虚线；没有回撤就都不标", async () => {
  await withRenderer(async (r) => {
    const { equityOption, drawdownSpan } = await r.load("/src/verticals/finance/tactics/ModeCharts.tsx");
    const opt = equityOption(CURVE, DD, 200000, 280, PALETTE);
    const line = opt.series[0];
    // 只有总资产和仓位两个系列：回撤不是靠再叠一条绿线画的
    assert.deepEqual(opt.series.map((s: any) => [s.type, s.name]), [["line", "总资产"], ["bar", "仓位"]]);
    assert.deepEqual(line.markArea.data, [[{ xAxis: "2026-06-02" }, { xAxis: "2026-06-04" }]]);
    assert.equal(line.markArea.itemStyle.color, PALETTE.fall);
    assert.ok(line.markArea.itemStyle.opacity > 0 && line.markArea.itemStyle.opacity <= 0.2, "底色要淡，不盖住曲线");
    assert.deepEqual(line.markPoint.data.map((d: any) => [d.name, d.coord, d.label.formatter]), [["峰", ["2026-06-02", 224000], "峰 22.4 万"], ["谷", ["2026-06-04", 180000], "谷 18 万"]]);
    assert.equal(line.markPoint.data[1].itemStyle.color, PALETTE.fall);
    assert.deepEqual(line.markLine.data, [{ yAxis: 200000 }]);
    assert.equal(line.markLine.lineStyle.type, "dashed");

    // 没有回撤、峰谷日期不在曲线里、谷不在峰之后：都不标
    for (const dd of [null, { ...DD, pct: 0 }, { ...DD, peak_date: "2026-05-01" }, { ...DD, trough_date: "2026-06-02" }, { ...DD, peak_date: null }]) {
      assert.equal(drawdownSpan(CURVE, dd), null);
      const o = equityOption(CURVE, dd, null, 280, PALETTE);
      assert.equal(o.series[0].markArea, undefined);
      assert.equal(o.series[0].markPoint, undefined);
      assert.equal(o.series[0].markLine, undefined);
    }
    assert.deepEqual([drawdownSpan(CURVE, DD).from, drawdownSpan(CURVE, DD).to], [1, 3]);
  });
});

test("资金曲线真的画得出回撤区间：用页面那份按需注册的 ECharts 渲染，区域、峰谷标注和虚线都在图里", async () => {
  await withRenderer(async (r) => {
    // 先加载 EChart.tsx：标注组件是它登记的；没登记的标注 ECharts 不报错、只是不画
    await r.load("/src/verticals/finance/components/ui/EChart.tsx");
    const { equityOption } = await r.load("/src/verticals/finance/tactics/ModeCharts.tsx");
    // 页面服务把 echarts 当外部依赖直接交给 Node 加载，这里原生 import 拿到的就是 EChart.tsx 登记过组件的那一份
    const echarts: any = await import("echarts/core");
    const { SVGRenderer } = await import("echarts/renderers");
    echarts.use([SVGRenderer]);
    const draw = (option: unknown): string => {
      const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 900, height: 280 });
      chart.setOption(option);
      const svg: string = chart.renderToSVGString();
      chart.dispose();
      return svg;
    };
    const fill = "#2a6";   // 调色板里的跌色
    const withDd = draw(equityOption(CURVE, DD, 200000, 280, PALETTE));
    const without = draw(equityOption(CURVE, null, 200000, 280, PALETTE));
    // 区域标注：一块跌色、半透明的底
    const area = /<(?:polygon|path|rect)[^>]*fill="#2a6"[^>]*fill-opacity="0\.12"/;
    assert.match(withDd, area, "最大回撤区间画出来了");
    assert.doesNotMatch(without, area, "没有回撤就没有这块底");
    // 峰谷两个标注点的文字
    assert.match(withDd, />峰 22\.4 万</);
    assert.match(withDd, />谷 18 万</);
    assert.doesNotMatch(without, />峰 |>谷 /);
    assert.ok(withDd.includes(fill));
    // 初始资金的虚线两张图都有
    for (const svg of [withDd, without]) assert.match(svg, /stroke-dasharray/);
  });
});

test("资金曲线的图例写在图上方：回撤区间起止和幅度、峰值、谷值、初始资金、仓位；没有回撤照实说", async () => {
  await withRenderer(async (r) => {
    const { EquityLegend, EquityCurve } = await r.load("/src/verticals/finance/tactics/ModeCharts.tsx");
    const t = textOf(r.html(EquityLegend, { curve: CURVE, drawdown: DD, initial: 200000 }));
    assert.match(t, /总资产 最大回撤区间 2026-06-02 至 2026-06-04 ，回撤 19\.64% 峰值 224,000 谷值 180,000 初始资金 200,000 下方每天的仓位/);
    assert.match(textOf(r.html(EquityLegend, { curve: CURVE, drawdown: null, initial: null })), /区间里总资产没有回撤过，没有回撤区间可标/);
    assert.match(textOf(r.html(EquityCurve, { curve: CURVE.slice(0, 1), drawdown: DD, initial: 200000 })), /交易日不到两天，画不出资金曲线/);
    assert.match(r.html(EquityCurve, { curve: CURVE, drawdown: DD, initial: 200000 }), /aria-label="图例"/);
  });
});

// ------------------------------------------------------------------ 第 10 项：浮层

test("浮层放哪：默认在按钮下面；下面放不下而上面更宽裕就向上展开；高度压在能用的空间里；左右不出视口", async () => {
  await withRenderer(async (r) => {
    const { placeFloating, nextOption } = await r.load("/src/verticals/finance/tactics/Floating.tsx");
    const vp = { width: 1280, height: 800 };
    const size = { width: 352, height: 320 };
    // 按钮在上半屏：向下，紧贴按钮下沿
    const down = placeFloating({ top: 100, bottom: 128, left: 200, right: 300 }, size, vp);
    assert.deepEqual([down.side, down.top, down.bottom, down.left], ["bottom", 132, null, 200]);
    assert.equal(down.maxHeight, 800 - 128 - 4 - 8);
    // 按钮贴近底部：下面只剩 60，上面有 700 多 → 向上展开，底边贴按钮上沿
    const up = placeFloating({ top: 712, bottom: 740, left: 200, right: 300 }, size, vp, { maxHeight: 320 });
    assert.deepEqual([up.side, up.top, up.bottom], ["top", null, 800 - 712 + 4]);
    assert.equal(up.maxHeight, 320, "上面够高就按自己要的高度");
    // 上下都不够：选宽裕的一边，高度压进去（里面自己滚）
    const squeezed = placeFloating({ top: 150, bottom: 178, left: 0, right: 80 }, { width: 352, height: 600 }, { width: 400, height: 400 });
    assert.equal(squeezed.side, "bottom");
    assert.equal(squeezed.maxHeight, 400 - 178 - 4 - 8);
    const squeezedUp = placeFloating({ top: 300, bottom: 328, left: 0, right: 80 }, { width: 352, height: 600 }, { width: 400, height: 400 });
    assert.deepEqual([squeezedUp.side, squeezedUp.maxHeight], ["top", 300 - 4 - 8]);
    // 下面刚好放得下就不翻
    assert.equal(placeFloating({ top: 440, bottom: 468, left: 0, right: 80 }, size, vp).side, "bottom");
    // 右边要出视口：往里收；左边不小于边距；右对齐时右沿对按钮右沿
    assert.equal(placeFloating({ top: 100, bottom: 128, left: 1100, right: 1200 }, size, vp).left, 1280 - 352 - 8);
    assert.equal(placeFloating({ top: 100, bottom: 128, left: -40, right: 60 }, size, vp).left, 8);
    assert.equal(placeFloating({ top: 100, bottom: 128, left: 900, right: 1000 }, size, vp, { align: "right" }).left, 1000 - 352);
    // 空间再小也留 80 的高度，不缩成一条线
    assert.equal(placeFloating({ top: 30, bottom: 58, left: 0, right: 80 }, size, { width: 400, height: 100 }).maxHeight, 80);

    // 键盘：↓ 从搜索框进第一项，一路到底不绕回；↑ 从第一项回搜索框（-1）；Home / End；别的键不管
    assert.deepEqual([nextOption(-1, 5, "ArrowDown"), nextOption(0, 5, "ArrowDown"), nextOption(4, 5, "ArrowDown")], [0, 1, 4]);
    assert.deepEqual([nextOption(3, 5, "ArrowUp"), nextOption(0, 5, "ArrowUp"), nextOption(-1, 5, "ArrowUp")], [2, -1, -1]);
    assert.deepEqual([nextOption(2, 5, "Home"), nextOption(2, 5, "End")], [0, 4]);
    assert.deepEqual([nextOption(2, 5, "a"), nextOption(2, 5, "Enter"), nextOption(0, 0, "ArrowDown")], [null, null, null]);
  });
});

test("浮层组件：关着什么都不画；开着是带名字的对话框或列表框，里面的内容照样在（没有页面时原地画）", async () => {
  await withRenderer(async (r) => {
    const { Floating } = await r.load("/src/verticals/finance/tactics/Floating.tsx");
    const props = { anchor: { current: null }, onClose() {}, label: "选指标", role: "listbox" as const };
    assert.equal(r.html(Floating, { ...props, open: false, children: createElement("button", { role: "option" }, "涨停家数") }), "");
    const open = r.html(Floating, { ...props, open: true, children: createElement("button", { role: "option" }, "涨停家数") });
    assert.match(open, /role="listbox"/);
    assert.match(open, /aria-label="选指标"/);
    assert.match(textOf(open), /涨停家数/);
    assert.match(r.html(Floating, { ...props, role: undefined, label: "回测设置", open: true, children: "表单" }), /role="dialog"[^>]*aria-label="回测设置"|aria-label="回测设置"[^>]*role="dialog"/);
  });
});

// ------------------------------------------------------------------ 第 11 项：回收区

const trashItem = (over: Partial<TrashItem> = {}): TrashItem => ({ id: "t9", name: "删掉的首板", version: 3, deleted_at: "2026-12-01T10:00:00+08:00", purge_at: "2026-12-31T10:00:00+08:00", run_count: 4, ...over });

test("回收区：写明留几天、到期连回测一起清理；每条写哪天删的、还剩几天、几次回测；能恢复，能彻底删除", async () => {
  await withRenderer(async (r) => {
    const { TrashList, daysLeft, leftText } = await r.load("/src/verticals/finance/tactics/Trash.tsx");
    const noop = () => undefined;
    const base = { days: 30, onRestore: noop, onPurge: noop, now: NOW, timeZone: "Asia/Shanghai", defaultOpen: true };
    const html = r.html(TrashList, { ...base, kind: "战法", items: [trashItem(), trashItem({ id: "t8", name: "快到期的", version: 1, purge_at: "2026-12-04T12:00:00+08:00", run_count: 0 })] });
    const t = textOf(html);
    assert.match(t, /回收区 2 删掉的战法留 30 天，到期连回测记录一起清理/);
    assert.match(t, /删掉的首板 v3 12-01 10:00 （UTC\+8） 删除 还剩 27 天 · 4 次回测/);
    assert.match(t, /快到期的 v1 .* 删除 还剩 1 天 · 0 次回测/);
    assert.match(html, /<button[^>]*title="恢复这个战法，回测记录跟着回来"[^>]*>[\s\S]*?恢复/);
    assert.match(html, /aria-label="彻底删除 删掉的首板"/);
    assert.match(html, /<details[^>]*open=""/);
    // 模式：连账本一起；删之前在记账的写出来
    const modes = textOf(r.html(TrashList, { ...base, kind: "模式", items: [trashItem({ name: "首板 + 二板", booking: true })] }));
    assert.match(modes, /删掉的模式留 30 天，到期连回测记录和账本一起清理/);
    assert.match(modes, /首板 \+ 二板 v3 .* 4 次回测 · 删之前在记账/);
    // 空的不画
    assert.equal(r.html(TrashList, { ...base, kind: "战法", items: [] }), "");
    // 默认收着（不抢地方）
    assert.doesNotMatch(r.html(TrashList, { ...base, defaultOpen: false, kind: "战法", items: [trashItem()] }), /<details[^>]*open/);

    assert.equal(daysLeft("2026-12-31T10:00:00+08:00", NOW), 27, "差 26 天 23 小时：向上取整");
    assert.equal(daysLeft("2026-12-04T11:00:01+08:00", NOW), 1, "不满一天向上取整");
    assert.equal(daysLeft("2026-12-04T11:00:00+08:00", NOW), 0);
    assert.equal(daysLeft("2026-12-01T00:00:00+08:00", NOW), 0, "过期了是 0，不是负数");
    assert.equal(daysLeft("不是时间", NOW), null);
    assert.deepEqual([leftText("2026-12-31T10:00:00+08:00", NOW), leftText("2026-12-04T10:00:00+08:00", NOW), leftText("x", NOW)], ["还剩 27 天", "今天清理", "清理时间不明"]);
  });
});

const AST: TacticAst = {
  name: "首板", scope: "stock", pool_exclude: [], timing: { mode: "all", items: [] }, theme: { mode: "all", items: [] },
  stock: { mode: "all", items: [{ ind: "zt", op: "is", value: true }] }, rank: { by: "amount", dir: "desc", top: 5, skip_prev_selected: true },
  fill: { at: "open", skip_limit_open: true, defer_days: 0 }, exits: [], hold_days: [1, 5], default_hold: 5, expire_at: "close", defer_on_limit_down: true,
};
const stats = (over: Partial<TacticStats> = {}): TacticStats => ({
  n: 289, win_rate: 39.79, profit_loss_ratio: 1.29, avg_return: -0.44, avg_return_ci90: [-1.29, 0.41], median_return: -1.25, avg_excess: -0.3,
  max_gain: 60.05, max_loss: -25.16, max_consecutive_losses: 16, covered_days: 58, total_days: 60, low_sample: false, low_sample_reason: null, ...over,
});
const run = (over: Partial<RunSummary> = {}): RunSummary => ({
  run_id: "20261203-190211-a1b2c3", owner: { kind: "tactic", id: "t1", version: 1 }, name: "首板", status: "done",
  started_at: "2026-12-03T10:02:11.000Z", finished_at: "2026-12-03T10:02:13.000Z",
  settings: { range: { months: 3 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 },
  stats: stats(), default_hold: 5, range: { start: "2026-09-03", end: "2026-12-03" }, trading_days: 60, data_as_of: "2026-12-03", refused: null, error: null, ...over,
});
const mine = (over: Partial<MyTactic> = {}): MyTactic => ({
  id: "t1", enabled: true, from_preset: null, version: 1, name: "我的首板",
  versions: [{ version: 1, created_at: "2026-12-01T01:00:00.000Z", name: "我的首板", tactic: AST, rules_text: ["【择股】（全部满足）收盘涨停：是"], rules: [{ section: "择股", text: "（全部满足）收盘涨停：是" }] }],
  last_run: run(), run_count: 3, ...over,
});
const PANEL: PanelStatus = {
  empty: false, first: "2026-04-03", last: "2026-12-03", days: 164, no_package: [], failed: {}, gaps: [], pool_days: [],
  columns: {}, built_at: null, source_first_day: "2022-01-04", note: "", updating: null, update_error: null, update_last_at: null,
};
const view = (over: Partial<TacticsView> = {}): TacticsView => ({ indicators: [], not_in_phase1: [], presets_note: "", errors: [], running: [], panel: PANEL, presets: [], tactics: [mine()], ...over });
const noop = () => undefined;
const router = async (r: any, el: any) => { const { MemoryRouter } = await r.load("react-router-dom"); return r.html(() => createElement(MemoryRouter, { initialEntries: ["/modes"] }, el), {}); };

test("战法库里的回收区：在「我的」下面；我的战法删光了回收区也还在；预设那一段不放", async () => {
  await withRenderer(async (r) => {
    const { TacticLibrary } = await r.load("/src/verticals/finance/tactics/Library.tsx");
    const trash = { days: 30, tactics: [trashItem()], modes: [] };
    const props = { selected: null, onTab: noop, onSelect: noop, onNew: noop, onMove: noop, onToggle: noop, onDelete: noop, onRestore: noop, onPurge: noop };
    const withTrash = textOf(r.html(TacticLibrary, { ...props, view: view({ trash }), tab: "mine" }));
    assert.match(withTrash, /我的首板 v1 .* 回收区 1 删掉的战法留 30 天，到期连回测记录一起清理/);
    assert.match(textOf(r.html(TacticLibrary, { ...props, view: view({ trash, tactics: [] }), tab: "mine" })), /还没有自己的战法。.*回收区 1/);
    assert.doesNotMatch(textOf(r.html(TacticLibrary, { ...props, view: view({ trash }), tab: "preset" })), /回收区/);
    assert.doesNotMatch(textOf(r.html(TacticLibrary, { ...props, view: view({ trash: { days: 30, tactics: [], modes: [] } }), tab: "mine" })), /回收区/);
    // 老服务端没有回收区字段：不画，也不报错
    assert.doesNotMatch(textOf(r.html(TacticLibrary, { ...props, view: view(), tab: "mine" })), /回收区/);
    // 删除按钮写明是移进回收区
    assert.match(r.html(TacticLibrary, { ...props, view: view({ trash }), tab: "mine" }), /title="删除（移进回收区，可恢复）"/);
  });
});

// ------------------------------------------------------------------ 第 9 项：取消回测

test("战法详情：回测中旁边有「取消」，不在跑就没有；已取消的写「已取消」，不写成没跑成；历史回测的时间列写明时区", async () => {
  await withRenderer(async (r) => {
    const { TacticDetail, detailCells } = await r.load("/src/verticals/finance/tactics/Detail.tsx");
    const { runBrief } = await r.load("/src/verticals/finance/lib/tactics.ts");
    const settings = { range: { months: 3 as const }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 };
    const base = { view: view(), settings, onSettings: noop, onRun: noop, onEdit: noop, onClone: noop, onToggle: noop, onHistory: noop, onPanelUpdate: noop, onCancel: noop };
    const running = await router(r, createElement(TacticDetail, { ...base, running: true, target: { kind: "mine", tactic: mine({ last_run: run({ status: "running", stats: null, finished_at: null }) }) } }));
    assert.match(textOf(running), /回测中 取消/);
    assert.match(running, /<button[^>]*title="停掉这次回测；不留半截的统计"[^>]*>/);
    assert.match(textOf(running), /笔数 回测中 胜率 回测中/);
    const idle = await router(r, createElement(TacticDetail, { ...base, target: { kind: "mine", tactic: mine() } }));
    assert.doesNotMatch(idle, /停掉这次回测/);
    // 正在取消：按钮不能再点
    const cancelling = await router(r, createElement(TacticDetail, { ...base, running: true, cancelling: true, target: { kind: "mine", tactic: mine({ last_run: run({ status: "running", stats: null }) }) } }));
    assert.match(cancelling, /<button[^>]*disabled=""[^>]*title="停掉这次回测；不留半截的统计"|<button[^>]*title="停掉这次回测；不留半截的统计"[^>]*disabled=""/);

    const cancelledRun = run({ status: "cancelled", stats: null });
    assert.ok(detailCells(cancelledRun).every((c: any) => c.value === "已取消" && c.muted));
    const cancelled = textOf(await router(r, createElement(TacticDetail, { ...base, target: { kind: "mine", tactic: mine({ last_run: cancelledRun }) } })));
    assert.match(cancelled, /笔数 已取消 胜率 已取消/);
    assert.match(cancelled, /上次回测取消了，没有统计。点「回测」重新跑一次。/);
    assert.doesNotMatch(cancelled, /没跑成|出错/);
    assert.deepEqual([runBrief(cancelledRun).text, runBrief(cancelledRun).tone], ["上次已取消", "none"]);

    // 历史回测：时间列的表头带这台电脑的时区；区间写明是交易日；已取消的一行照实写
    const hist = await router(r, createElement(TacticDetail, { ...base, target: { kind: "mine", tactic: mine() }, history: [run(), cancelledRun] }));
    const ht = textOf(hist);
    assert.match(ht, /时间（ UTC[+-]?[\d:]* ） 版本 区间（交易日） 笔数 胜率 平均收益/);
    assert.match(ht, /已取消，没有统计 报告/);
    assert.match(hist, /<time dateTime="2026-12-03T10:02:11\.000Z" title="2026-12-0\d \d\d:02:11（UTC[^，]*，这台电脑的时区）"/);
    // 最近一次回测和规则保存时间旁边带时区
    assert.match(ht, /（UTC[+-]?[\d:]*） 回测 · v1 · 2026-09-03 至 2026-12-03/);
    assert.match(ht, /v1 · \d\d-\d\d \d\d:\d\d （UTC[+-]?[\d:]*） 保存/);
  });
});

const modeRun = (over: Partial<ModeRunSummary> = {}): ModeRunSummary => ({
  run_id: "20261203-213323-a1b2c3", mode_id: "m1", mode_version: 1, name: "首板 + 二板", status: "done", started_at: "2026-12-03T12:33:23.000Z", finished_at: "2026-12-03T12:33:27.000Z",
  settings: { range: { months: 6 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 },
  stats: stats(), capital: { initial: 200000, final: 115209.58, total_return_pct: -42.4, max_drawdown_pct: 49.37 },
  range: { start: "2026-06-03", end: "2026-12-03" }, trading_days: 125, data_as_of: "2026-12-03", refused: null, error: null, notes: [], ...over,
});
const mode = (over: Partial<ModeView> = {}): ModeView => ({
  id: "m1", version: 1, name: "首板 + 二板", versions: [], problems: [], last_run: modeRun(), run_count: 2, running: false, book: null,
  refs: [{ index: 0, kind: "tactic", id: "t1", version: 1, name: "我的首板", latest_version: 1, state: "ok", enabled: true }], ...over,
});

test("模式概览：回测中旁边有「取消」；已取消的九格写「已取消」；引用的战法在回收区时写明恢复它才能跑", async () => {
  await withRenderer(async (r) => {
    const { ModeOverview } = await r.load("/src/verticals/finance/tactics/ModeOverview.tsx");
    const m = await r.load("/src/verticals/finance/tactics/modeModel.ts");
    const settings = { range: { months: 6 as const }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 };
    const base = { panel: PANEL, settings, record: null, onSettings: noop, onRun: noop, onEdit: noop, onDelete: noop, onHistory: noop, onBook: noop, onCancel: noop };
    const running = await router(r, createElement(ModeOverview, { ...base, mode: mode({ running: true, last_run: modeRun({ status: "running", stats: null, capital: null }) }) }));
    assert.match(textOf(running), /回测中 取消/);
    assert.match(running, /title="停掉这次回测；不留半截的统计"/);
    assert.doesNotMatch(await router(r, createElement(ModeOverview, { ...base, mode: mode() })), /停掉这次回测/);

    const cancelledRun = modeRun({ status: "cancelled", stats: null, capital: null });
    assert.ok(m.modeCells(cancelledRun).every((c: any) => c.value === "已取消" && c.muted));
    assert.equal(m.modeBrief({ last_run: cancelledRun, running: false }).text, "上次已取消");
    const cancelled = textOf(await router(r, createElement(ModeOverview, { ...base, mode: mode({ last_run: cancelledRun }), history: [modeRun(), cancelledRun] })));
    assert.match(cancelled, /胜率 已取消 盈亏比 已取消/);
    assert.match(cancelled, /上次回测取消了，没有统计。点「回测」重新跑一次。/);
    assert.match(cancelled, /上次回测取消了，没有资金曲线。/);
    assert.match(cancelled, /时间（ UTC[+-]?[\d:]* ） 版本 区间（交易日）/);
    assert.match(cancelled, /已取消，没有统计 报告/);

    assert.deepEqual(m.refStateText({ index: 0, kind: "tactic", id: "t1", version: 1, name: "x", latest_version: null, state: "deleted", enabled: true, in_trash: true }), { text: "战法在回收区，恢复它才能跑", warn: true });
    assert.deepEqual(m.refStateText({ index: 0, kind: "tactic", id: "t1", version: 1, name: "x", latest_version: null, state: "deleted", enabled: true }), { text: "战法已删除，模式跑不了", warn: true });
  });
});

test("当日账本：记到哪天写明是交易日（北京时间），几点更新的按这台电脑的时区并写出时区", async () => {
  await withRenderer(async (r) => {
    const { ModeBook } = await r.load("/src/verticals/finance/tactics/ModeBook.tsx");
    const book = {
      enabled: true, start: "2026-11-03", capital: 200000, commission_bps: 2.5, slippage_pct: 0.1, enabled_at: "2026-12-01T01:00:00.000Z", mode_version: 1, as_of: "2026-12-03", days: 23,
      equity: 201000, day_pnl: 100, total_pnl: 1000, total_pnl_pct: 0.5, position_pct: 30, holdings: 1, updated_at: "2026-12-03T09:00:12.000Z", error: null, pending: null, notes: [],
      reset: { at: "2026-12-02T09:00:00.000Z", reason: "规则改到 v2，账本从开始记账日重算。" }, updating: false,
    };
    const html = await router(r, createElement(ModeBook, { book, day: null, onDate: noop, onRefresh: noop }));
    const t = textOf(html);
    assert.match(t, /账本记到 2026-12-03 （交易日，北京时间） · \d\d-\d\d \d\d:\d\d （UTC[+-]?[\d:]*） 更新（这台电脑的时区）/);
    assert.match(t, /规则改到 v2，账本从开始记账日重算。 \d\d-\d\d \d\d:\d\d （UTC[+-]?[\d:]*）/);
    assert.match(html, /<time dateTime="2026-12-03T09:00:12\.000Z" title="[^"]*这台电脑的时区）"/);
  });
});
