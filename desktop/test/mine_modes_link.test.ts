// 「我的」接上模式：守规矩了吗的本周小结和逐笔核对（自动对账）、持仓每只票「按我的模式」、我的票顶部一行、
// 「明天的计划」提醒的跳转。断言用户看得到的内容；隐私模式下金额、价位遮成 ••••。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";
import { weekDiscipline } from "../src/verticals/finance/journal/discipline.ts";
import { modeLine, type ModesHomeLite } from "../src/verticals/finance/lib/myModes.ts";
import { reminderTarget } from "../src/verticals/finance/lib/reminderTarget.ts";
import type { JournalRow, JournalView, ModeCheck } from "../src/verticals/finance/lib/journal.ts";
import type { ModeSellItem } from "../src/verticals/finance/lib/myModes.ts";

type Ready = Extract<JournalView, { available: true }>;
const VIEW = JSON.parse(readFileSync(new URL("./fixtures/journal-view.json", import.meta.url), "utf8")) as Ready;
const noop = () => {};
const MODE = "11111111-2222-4333-8444-555555555555";

const check = (over: Partial<ModeCheck>): ModeCheck => ({
  mode_id: MODE, mode_name: "我的首板", version: 2, verdict: "in", reason: "在规矩内", plan_day: "2026-10-08", replayed: false, buy_day: "2026-10-09",
  amount: 36_250, limit: 40_000, per_stock: 2,
  checks: [{ key: "action", ok: true, text: "2026-10-08 的结论是出手" }, { key: "list", ok: true, text: "在那天符合规矩的票里（第 1 只）" }, { key: "size", ok: true, text: "买入金额没超过每只上限（2 成）" }],
  ...over,
});
const row = (over: Partial<JournalRow>): JournalRow => ({ ...VIEW.rows[0]!, ...over });
const linkedRows = [
  row({ key: "a", symbol: "600519", name: "示例甲", date: "2026-10-09", mode_id: MODE, mode_check: check({}), as_planned: true, realized_pnl: 1234.56, pnl_pct: 3.2 }),
  row({ key: "b", symbol: "000001", name: "示例乙", date: "2026-10-08", mode_id: MODE, as_planned: false, realized_pnl: -800, pnl_pct: -4,
    mode_check: check({ verdict: "out", reason: "休息日出手", checks: [{ key: "action", ok: false, text: "2026-10-07 的结论是休息（行情冰点）" }], amount: null, limit: null }) }),
  row({ key: "c", symbol: "000002", name: "示例丙", date: "2026-10-07", mode_id: MODE, as_planned: null, realized_pnl: null, pnl_pct: null,
    mode_check: check({ verdict: "unknown", reason: "买入前一个交易日（2026-10-06）没有记下的计划", plan_day: null, checks: [{ key: "plan", ok: null, text: "买入前一个交易日（2026-10-06）没有记下的计划" }], amount: 5000, limit: null }) }),
];
const LINKED: Ready = { ...VIEW, rows: linkedRows, my_modes: [{ id: MODE, name: "我的首板", version: 2 }] };

test("本周小结：自动对账的进在规矩内 / 规矩外，没法判单独算，带平均每笔", () => {
  const w = weekDiscipline(linkedRows, "2026-10-10");
  assert.deepEqual(w.planned, { count: 1, net: 1234.56, avg_pct: 3.2 });
  assert.deepEqual(w.unplanned, { count: 1, net: -800, avg_pct: -4 });
  assert.deepEqual(w.unknown, { count: 1, net: null, avg_pct: null });
  assert.equal(w.linked, 3);
});

test("守规矩了吗：没有交易时本周小结只一句话和一个记一笔，不显示 0；逐笔核对只一句话", async () => {
  await withRenderer(async (r) => {
    const { PlanTab } = await r.load("/src/verticals/finance/journal/PlanTab.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const empty: Ready = { ...VIEW, rows: [], my_modes: [] };
    const text = textOf(r.html(() => createElement(MemoryRouter, null, createElement(PlanTab, { v: empty, hide: false, act: noop })), {}));
    const week = text.split("我的底线")[0]!;
    assert.match(week, /本周还没有买入。记一笔或导入成交单后，这里会告诉你几笔在规矩内。/);
    assert.match(week, /记一笔/);
    assert.doesNotMatch(week, /0 笔/);
    const rows = text.split("逐笔核对").at(-1)!;
    assert.match(rows, /还没有买入记录。/);
    assert.doesNotMatch(rows, /待复核|条件已变更|条件未发生|发生但未执行|执行偏差|证据不足/, "旧的七格状态不再单独占一排");
  });
});

test("守规矩了吗：挂了模式的买入逐笔写结论和依据（哪个模式第几版、哪天的计划、哪一条），隐私模式遮金额", async () => {
  await withRenderer(async (r) => {
    const { PlanTab } = await r.load("/src/verticals/finance/journal/PlanTab.tsx");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const { MemoryRouter } = await r.load("react-router-dom");
    const client = r.queryClient();
    // 以前手动写过的复核：只在关联到这一笔时作为小字
    client.setQueryData(queryKeys.own.any("plan-review"), { criteria: [], trades: [], counts: {}, reviews: [{ id: "r1", kind: "plan_review", outcome: "deviation", trade_ids: [VIEW.rows[0]!.episode!.trade_ids[0]], created_at: "2026-10-09T08:00:00Z", updated_at: "" }] });
    const page = (hide: boolean) => textOf(r.html(() => createElement(MemoryRouter, null, createElement(PlanTab, { v: LINKED, hide, act: noop })), {}, { client }));
    const shown = page(false);
    const week = shown.split("全部记录")[0]!;
    assert.match(week, /在规矩内 1 笔 合计 \+1,234\.56 元 · 平均每笔 \+3\.20%/);
    assert.match(week, /规矩外 1 笔 合计 -800 元 · 平均每笔 -4\.00%/);
    assert.match(week, /没法判 1 笔/);
    assert.doesNotMatch(week, /没标/, "没有的组不出格子");
    const table = shown.split("逐笔核对").at(-1)!;
    assert.match(table, /2026-10-09 示例甲 600519 在规矩内 我的首板 第 2 版 · 10-08 收盘后记下的计划/);
    assert.match(table, /在那天符合规矩的票里（第 1 只）/);
    assert.match(table, /买入 36,250 元，每只上限 40,000 元/);
    assert.match(table, /示例乙 000001 规矩外 休息日出手/);
    assert.match(table, /结论是休息（行情冰点）/);
    assert.match(table, /示例丙 000002 没法判 买入前一个交易日（2026-10-06）没有记下的计划/);
    assert.match(table, /以前的复核：执行偏差（10-09）/);
    assert.match(table, /不经过 AI。历史统计不代表未来收益，不构成投资建议/);

    const hidden = page(true);
    assert.doesNotMatch(hidden, /1,234\.56|36,250|40,000/);
    assert.match(hidden.split("逐笔核对").at(-1)!, /买入 •••• 元，每只上限 •••• 元/);
  });
});

const SELL: ModeSellItem = {
  key: "a", symbol: "600519", name: "示例甲", buy_day: "2026-10-08", mode_id: MODE, mode_name: "我的首板", version: 2, strategy: "首板", note: null,
  stop_price: 9.77, target_price: null, trail_price: null, hold_days: 1, max_hold: 3, fired: [], state: "没到卖点", unchecked: [], as_of: "2026-10-09",
};

test("持仓「按我的模式」：止损价、已拿几天 / 最多几天、今天触发了哪条；隐私模式遮价位", async () => {
  await withRenderer(async (r) => {
    const { ModeSellLine } = await r.load("/src/verticals/finance/components/ModeSellLine.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const line = (item: ModeSellItem, hide: boolean) => textOf(r.html(() => createElement(MemoryRouter, null, createElement(ModeSellLine, { item, hide })), {}));
    const calm = line(SELL, false);
    assert.match(calm, /按我的模式 我的首板 第 2 版 止损 9\.77 已拿 1 天 \/ 最多 3 天 没到卖点/);
    assert.match(calm, /按 2026-10-09 日线/);
    const fired = line({ ...SELL, fired: ["断板：10-09 收盘没封住涨停，按规矩下一个交易日开盘卖"], state: "断板：10-09 收盘没封住涨停，按规矩下一个交易日开盘卖" }, false);
    assert.match(fired, /断板：10-09 收盘没封住涨停，按规矩下一个交易日开盘卖/);
    assert.doesNotMatch(fired, /没到卖点/);
    const hidden = line(SELL, true);
    assert.match(hidden, /止损 ••••/);
    assert.doesNotMatch(hidden, /9\.77/);
  });
});

const home = (over: Partial<ModesHomeLite> = {}): ModesHomeLite => ({
  locked: false,
  mine: [{ id: MODE, name: "我的首板", version: 2, today: { day: "2026-12-18", for_day: "2026-12-21", action: "rest", text: "休息" }, today_note: null }],
  ...over,
} as ModesHomeLite);

test("我的票顶部一行：有生效日写「12-21（周一）的计划」，没有写「哪天收盘后记下」，不写今天 / 明天，不拼括号", () => {
  assert.equal(modeLine(home()).text, "12-21（周一）的计划：休息");
  const old = home({ mine: [{ ...home().mine[0]!, today: { day: "2026-12-18", action: "trade", text: "可以出手，3 只符合" } }] });
  assert.equal(modeLine(old).text, "12-18 收盘后记下：可以出手，3 只符合");
  for (const t of [modeLine(home()).text, modeLine(old).text]) assert.doesNotMatch(t, /今天|明天|[（(]仓位/);
  const none = modeLine(home({ mine: [] }));
  assert.equal(none.text, "把你的做法定成模式");
  assert.equal(none.to, "/modes");
  assert.equal(modeLine(home()).to, `/modes?m=${MODE}`);
});

test("我的票顶部一行渲染：点进模式页；没有我的模式时一句轻引导", async () => {
  await withRenderer(async (r) => {
    const { MyModeLineView } = await r.load("/src/verticals/finance/components/MyModeLine.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (h: ModesHomeLite) => r.html(() => createElement(MemoryRouter, null, createElement(MyModeLineView, { home: h })), {});
    const one = html(home());
    assert.match(textOf(one), /^我的模式 我的首板 12-21（周一）的计划：休息$/);
    assert.match(one, new RegExp(`href="/modes\\?m=${MODE}"`));
    const two = textOf(html(home({ mine: [...home().mine, { ...home().mine[0]!, id: "x", name: "第二个" }] })));
    assert.match(two, /另有 1 个/);
    const none = html(home({ mine: [] }));
    assert.match(textOf(none), /把你的做法定成模式/);
    assert.match(none, /href="\/modes"/);
  });
});

test("「明天的计划」提醒：收到的里能打开模式页", () => {
  const t = reminderTarget({ id: `mode-plan-${MODE}-2026-12-22`, job: "mode_plan_notice", title: "明天的计划：可以出手，3 只符合", lines: ["我的首板 v2 · 2026-12-22 收盘后记下"], link: `/modes?m=${MODE}` });
  assert.equal(t.link, `/modes?m=${MODE}`);
  assert.equal(t.note, "");
});

test("本周小结：本周没有买入、以前有，显示最近有买入的那一周，下面小字「本周还没有买入」", async () => {
  await withRenderer(async (r) => {
    const { PlanTab } = await r.load("/src/verticals/finance/journal/PlanTab.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const last = (today: string) => textOf(r.html(() => createElement(MemoryRouter, null,
      createElement(PlanTab, { v: { ...LINKED, today }, hide: false, act: noop })), {})).split("全部记录")[0]!;
    // 10-05 那一周有三笔（10-07、10-08、10-09）；10-14 在下一周
    const lastWeek = last("2026-10-14");
    assert.match(lastWeek, /上周（10-05 至 10-09）买入 3 笔：1 笔在规矩内，1 笔规矩外，1 笔没法判 本周还没有买入/);
    assert.doesNotMatch(lastWeek, /记一笔或导入成交单后/);
    assert.match(last("2026-10-21"), /10-05 至 10-09 那一周买入 3 笔/);
  });
});

test("名字：只输了代码的股票补上名字，显示「名字 代码」；查不到只显示代码，取不到不报错", async () => {
  const { fillStockNames, resetStockNames, stockLabel } = await import("../src/verticals/finance/lib/stockNames.ts");
  resetStockNames();
  const view = { rows: [{ symbol: "600036", name: "" }, { symbol: "000001", name: "平安银行" }, { symbol: "300750", name: "300750" }], risk: { list: [{ code: "600036", name: "" }] } };
  const asked: string[][] = [];
  await fillStockNames(view, async (codes) => { asked.push(codes); return new Map([["600036", "招商银行"]]); });
  assert.deepEqual(asked, [["600036", "300750"]]);
  assert.equal(view.rows[0]!.name, "招商银行");
  assert.equal(view.risk.list[0]!.name, "招商银行");
  assert.equal(view.rows[2]!.name, "300750");
  // 取过的记住，不再取；取不到不报错
  const again = { rows: [{ symbol: "600036", name: "" }] };
  await fillStockNames(again, async () => { throw new Error("断网"); });
  assert.equal(again.rows[0]!.name, "招商银行");
  assert.equal(stockLabel("招商银行", "600036"), "招商银行 600036");
  assert.equal(stockLabel("", "600036"), "600036");
});

test("逐笔核对：名字 + 代码；没填账户规模那句后面有「去填账户规模」；我的底线的日期不重复", async () => {
  await withRenderer(async (r) => {
    const { PlanTab } = await r.load("/src/verticals/finance/journal/PlanTab.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const noEquity = check({ checks: [{ key: "size", ok: null, text: "没填账户规模，每只最多 2 成这条没核对" }], amount: null, limit: null });
    const rows = [row({ key: "a", symbol: "600036", name: "招商银行", date: "2026-10-09", mode_id: MODE, mode_check: noEquity, as_planned: true })];
    const violations = { ...VIEW.risk.violations, available: true as const, violations: [{ date: "2026-10-09", rule: "max_unplanned_ratio" as const, label: "规矩外交易占比上限", limit: 0.2, actual: 0.5, detail: "2026-10-09 规矩外 1/2 笔" }] };
    const v = { ...LINKED, rows, risk: { ...VIEW.risk, violations } } as Ready;
    const text = textOf(r.html(() => createElement(MemoryRouter, null, createElement(PlanTab, { v, hide: false, act: noop, onSettings: noop })), {}));
    assert.match(text.split("逐笔核对").at(-1)!, /2026-10-09 招商银行 600036 在规矩内/);
    assert.match(text, /没填账户规模，每只最多 2 成这条没核对 去填账户规模/);
    assert.match(text, /2026-10-09 规矩外交易占比上限 规矩外 1\/2 笔/);
    assert.doesNotMatch(text, /2026-10-09 规矩外交易占比上限 2026-10-09/);
  });
});

test("记一笔 / 导入：两个分页只画当前那个；「记一笔」只有手工表单，截图识别在「导入成交单」里、用次要按钮", async () => {
  await withRenderer(async (r) => {
    const { TradeEntry } = await r.load("/src/verticals/finance/components/TradeEntry.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const html = (pane: string) => r.html(() => createElement(MemoryRouter, null, createElement(TradeEntry, {
      open: true, pane, onPane: noop, onClose: noop, method: "average", hide: false, existingCodes: [], onImported: noop })), {});
    const primary = (h: string) => h.match(/bg-accent text-white/g)?.length ?? 0;
    const record = html("record");
    assert.match(textOf(record), /流水类型|记录/);
    assert.doesNotMatch(textOf(record), /从截图或表格导入/);
    assert.equal(primary(record), 1, "一屏只有「记录」一个实底按钮");
    const impHtml = html("import");
    const imp = textOf(impHtml);
    assert.match(imp, /从截图或表格导入/);
    assert.doesNotMatch(imp, /名称（选填）/, "导入分页不带手工表单");
    assert.ok(primary(impHtml) <= 1);
    assert.doesNotMatch(impHtml.split("从截图或表格导入")[1]!, /bg-accent text-white/, "截图识别用次要按钮");
  });
});
