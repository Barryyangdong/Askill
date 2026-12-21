/**
 * 「我的」接上模式：自动对账（在规矩内 / 规矩外 / 没法判）、挂模式的写动作、真实持仓按模式的卖法。
 * 全部是程序计算，不调用模型。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register_tasks.ts";
import { ServiceError, ledgerList, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { judgeBuy, planBefore, type PlanAt } from "../src/finance/journal/mode_check.ts";
import { sellReading, sellRulesOf, modeSellDeps, modeHoldingsView } from "../src/finance/journal/mode_sell.ts";
import { journalAct, journalView, type JournalView } from "../src/finance/journal/view.ts";
import { appendRecords, type ModeRecord } from "../src/finance/mode_records.ts";
import { mutateModes, type StoredMode } from "../src/finance/tactic_modes.ts";
import type { DailyBar } from "../src/finance/contract/stock.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const sig = new AbortController().signal;
const MODE = "11111111-2222-4333-8444-555555555555";
const plan = (day: string, body: Record<string, unknown>, version = 1): PlanAt => ({ day, plan: body, version, replayed: false });
const base = { mode_id: MODE, mode_name: "我的首板", version: 1, per_stock: 2, buy_day: "2026-12-16", code: "600519", amount: 30_000, equity_base: 200_000 };
const rec = (seq: number, kind: ModeRecord["kind"], day: string, body: Record<string, unknown>): ModeRecord => ({ seq, kind, day, version: 1, at: `${day}T10:00:00.000Z`, body, prev: null, hash: "" });

test("对账：在符合规矩的票里、那天出手、金额没超 = 在规矩内", () => {
  const c = judgeBuy({ ...base, plan: plan("2026-12-15", { open: true, candidates: [{ code: "600519", order: 2 }, { code: "000001", order: 1 }] }) });
  assert.equal(c.verdict, "in");
  assert.equal(c.plan_day, "2026-12-15");
  assert.equal(c.limit, 40_000);
  assert.deepEqual(c.checks.map((x) => [x.key, x.ok]), [["action", true], ["list", true], ["size", true]]);
  assert.match(c.checks[1]!.text, /第 2 只/);
});

test("对账：不在名单里 / 那天休息 / 超过每只上限 = 规矩外，写明哪一条", () => {
  const notListed = judgeBuy({ ...base, plan: plan("2026-12-15", { open: true, candidates: [{ code: "000001" }] }) });
  assert.equal(notListed.verdict, "out");
  assert.equal(notListed.reason, "不在符合规矩的票里");
  assert.equal(notListed.checks.at(-1)!.key, "list");

  const rest = judgeBuy({ ...base, plan: plan("2026-12-15", { open: false, open_reason: "仓位上限 0 成", candidates: [] }) });
  assert.equal(rest.verdict, "out");
  assert.equal(rest.reason, "休息日出手");
  assert.match(rest.checks[0]!.text, /休息（仓位上限 0 成）/);

  const over = judgeBuy({ ...base, amount: 50_000, plan: plan("2026-12-15", { open: true, candidates: [{ code: "sh600519" }] }) });
  assert.equal(over.verdict, "out");
  assert.equal(over.reason, "超过每只上限");
  assert.equal(over.limit, 40_000);
  // 文字里不带金额（金额在单独的字段里，页面隐私模式遮）
  const said = over.checks.map((x) => x.text).join("") + over.reason;
  assert.ok(!said.includes("50000") && !said.includes("40000") && !said.includes("元"));
});

test("对账：没填账户规模时每只上限不核对，照实写，不算规矩外", () => {
  const c = judgeBuy({ ...base, equity_base: null, plan: plan("2026-12-15", { open: true, candidates: [{ code: "600519" }] }) });
  assert.equal(c.verdict, "in");
  assert.equal(c.checks.at(-1)!.ok, null);
  assert.match(c.checks.at(-1)!.text, /没填账户规模/);
});

test("对账：计划缺失、模式删了时不判定并写原因", () => {
  const missing = judgeBuy({ ...base, plan: { reason: "买入前一个交易日（2026-12-15）没有记下的计划" } });
  assert.equal(missing.verdict, "unknown");
  assert.match(missing.reason, /2026-12-15/);
  const gone = judgeBuy({ ...base, mode_name: null, version: null, plan: null });
  assert.equal(gone.verdict, "unknown");
  assert.equal(gone.reason, "挂的模式已经不在了");
});

test("找买入前一个交易日的计划：按时记下的优先，账本没算到的工作日算缺失", () => {
  const records = [rec(1, "plan", "2026-12-11", { plan: { open: true, candidates: [] } }), rec(2, "plan", "2026-12-14", { plan: { open: false } })];
  const book = { days: { "2026-12-15": { plan: { open: true, candidates: [{ code: "600519" }] } } }, calendar: ["2026-12-11", "2026-12-14", "2026-12-15"], as_of: "2026-12-15" };
  const p = planBefore("2026-12-15", records, book);
  assert.ok("day" in p && p.day === "2026-12-14" && !p.replayed);
  // 12-15 没有按时记下的，用账本按规矩重算的
  const q = planBefore("2026-12-16", records, book);
  assert.ok("day" in q && q.day === "2026-12-15" && q.replayed);
  // 账本只算到 12-15，12-17 买入时 12-16 那天的计划还没有
  const r = planBefore("2026-12-17", records, book);
  assert.ok("reason" in r && /2026-12-16/.test(r.reason));
  // 模式开始记之前买的
  assert.ok("reason" in planBefore("2026-12-01", records, book));
});

/* ---------------- 卖法 ---------------- */

const bar = (date: string, o: number, h: number, l: number, c: number): DailyBar => ({ date, open: o, high: h, low: l, close: c, volume: 1 });
const RULES = sellRulesOf({ exits: [{ type: "stop_loss", pct: 7 }, { type: "board_break", when: "observe" }, { type: "theme_fade" }], default_hold: 3, expire_at: "close" });

test("卖法：止损价按成本算，已拿几天按买入后的交易日数", () => {
  // 12-15 买入（涨停 11.00），12-16 涨停，12-17 还在涨停
  const bars = [bar("2026-12-14", 9.8, 10, 9.7, 10), bar("2026-12-15", 10.5, 11, 10.4, 11), bar("2026-12-16", 12, 12.1, 11.9, 12.1), bar("2026-12-17", 13, 13.31, 12.8, 13.31)];
  const r = sellReading({ code: "600519", name: "测试", cost: 10.5, buy_day: "2026-12-15", bars, rules: RULES });
  assert.equal(r.stop_price, 9.76, "10.5 × 0.93 = 9.765，跌到 9.77 不触发，9.76 才触发");
  assert.equal(r.hold_days, 2);
  assert.equal(r.max_hold, 3);
  assert.deepEqual(r.fired, []);
  assert.equal(r.state, "没到卖点");
  assert.equal(r.as_of, "2026-12-17");
  assert.deepEqual(r.unchecked, ["题材退潮卖（要题材数据，这里不核对）"]);
});

test("卖法：断板、止损、到期触发", () => {
  const bars = [bar("2026-12-14", 9.8, 10, 9.7, 10), bar("2026-12-15", 10.5, 11, 10.4, 11), bar("2026-12-16", 11.5, 12.1, 11.4, 11.6)];
  const broke = sellReading({ code: "600519", name: "测试", cost: 10.5, buy_day: "2026-12-15", bars, rules: RULES });
  assert.deepEqual(broke.fired, ["断板：12-16 收盘没封住涨停，按规矩下一个交易日开盘卖"]);

  const down = [...bars.slice(0, 2), bar("2026-12-16", 10.6, 10.7, 9.6, 9.9)];
  const stop = sellReading({ code: "600519", name: "测试", cost: 10.5, buy_day: "2026-12-15", bars: down, rules: RULES });
  assert.ok(stop.fired.includes("亏 7% 卖：12-16 最低价跌到止损价"));

  const long = [bar("2026-12-11", 9, 9.1, 8.9, 9), bar("2026-12-14", 9.9, 9.9, 9.9, 9.9), bar("2026-12-15", 10.89, 10.89, 10.89, 10.89), bar("2026-12-16", 11.98, 11.98, 11.98, 11.98)];
  const expire = sellReading({ code: "600519", name: "测试", cost: 9, buy_day: "2026-12-11", bars: long, rules: RULES });
  assert.equal(expire.hold_days, 3);
  assert.deepEqual(expire.fired, ["到期：12-16 拿满 3 天，按收盘价卖"]);
});

test("卖法：买入当天不能卖，当天断板写下一个交易日开盘卖；日线没取到写原因", () => {
  const bars = [bar("2026-12-14", 9.8, 10, 9.7, 10), bar("2026-12-15", 10.5, 10.9, 9.0, 9.1)];
  const day0 = sellReading({ code: "600519", name: "测试", cost: 10.5, buy_day: "2026-12-15", bars, rules: RULES });
  assert.equal(day0.hold_days, 0);
  assert.deepEqual(day0.fired, ["断板：12-15 收盘没封住涨停，按规矩下一个交易日开盘卖"]);
  const none = sellReading({ code: "600519", name: "测试", cost: 10.5, buy_day: "2026-12-15", bars: [], rules: RULES });
  assert.equal(none.hold_days, null);
  assert.match(none.state, /日线没取到/);
});

/* ---------------- 交易日志：挂模式、自动对账、持仓卖法视图 ---------------- */

const TACTIC = { name: "首板", exits: [{ type: "stop_loss", pct: 7 }, { type: "board_break", when: "observe" }], default_hold: 3, hold_days: [3], expire_at: "close" };
function withRoot(fn: (ctx: ServiceContext) => Promise<void>) {
  return async () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-journal-mode-"));
    const origTactic = modeSellDeps.tactic, origBars = modeSellDeps.bars;
    modeSellDeps.tactic = async () => ({ name: "首板", tactic: TACTIC });
    modeSellDeps.bars = async () => [bar("2026-12-14", 9.8, 10, 9.7, 10), bar("2026-12-15", 10.5, 11, 10.4, 11), bar("2026-12-16", 11.5, 12.1, 11.4, 11.6)];
    try { await fn({ repoRoot: REPO, dataRoot, python: "false", node: process.execPath }); }
    finally { modeSellDeps.tactic = origTactic; modeSellDeps.bars = origBars; fs.rmSync(dataRoot, { recursive: true, force: true }); }
  };
}
const NOW = new Date("2026-12-16T08:00:00Z");
type Avail = Extract<JournalView, { available: true }>;
const view = async (ctx: ServiceContext) => (await journalView(ctx, {}, sig, NOW)) as Avail;
const act = (ctx: ServiceContext, body: Record<string, unknown>) => journalAct(ctx, body, sig, NOW);

async function seedMode(ctx: ServiceContext) {
  const mode: StoredMode = { id: MODE, origin: "wizard", versions: [{ version: 1, created_at: "2026-12-01T00:00:00Z", name: "我的首板", rules_text: [], rules: [],
    spec: { name: "我的首板", max_per_stock: 2, max_holdings: 3, strategies: [{ ref: { kind: "tactic", id: "t1", version: 1 }, enabled: true }] } }] };
  await mutateModes(ctx, (s) => { s.modes.push(mode); });
  await appendRecords(ctx, MODE, [
    { kind: "plan", day: "2026-12-14", version: 1, body: { plan: { open: false, open_reason: "行情冰点" } } },
    { kind: "plan", day: "2026-12-15", version: 1, body: { plan: { open: true, candidates: [{ code: "600519", order: 1, strategy: 0 }] } } },
  ]);
}

test("挂模式：自动对账替代手标，没挂的保留手标；挂的模式要是自己的", withRoot(async (ctx) => {
  await seedMode(ctx);
  await ledgerUpsert(ctx, { kind: "journal_settings", record: { equity_base: 200_000 } });
  const a = await ledgerUpsert(ctx, { kind: "trade", record: { symbol: "600519", type: "buy", date: "2026-12-16", shares: 1000, price: 11 } });
  const b = await ledgerUpsert(ctx, { kind: "trade", record: { symbol: "000001", type: "buy", date: "2026-12-15", shares: 1000, price: 10 } });
  const c = await ledgerUpsert(ctx, { kind: "trade", record: { symbol: "000002", type: "buy", date: "2026-12-16", shares: 100, price: 10 } });
  // 没挂的先手标「按规矩」
  await act(ctx, { action: "tag", trade_id: c.id, as_planned: true, note: "手标" });
  await assert.rejects(act(ctx, { action: "mode_tag", trade_ids: [a.id], mode_id: "99999999-2222-4333-8444-555555555555" }), (e: unknown) => e instanceof ServiceError && /不在了/.test(e.message));
  const r = (await act(ctx, { action: "mode_tag", trade_ids: [a.id, b.id], mode_id: MODE })).result as { tagged: number };
  assert.equal(r.tagged, 2);
  const v = await view(ctx);
  assert.deepEqual(v.my_modes, [{ id: MODE, name: "我的首板", version: 1 }]);
  const row = (s: string) => v.rows.find((x) => x.symbol === s)!;
  assert.equal(row("600519").mode_check!.verdict, "in");
  assert.equal(row("600519").as_planned, true);
  assert.equal(row("600519").mode_check!.amount, 11_000);
  // 12-15 买的，前一天 12-14 记下的是休息
  assert.equal(row("000001").mode_check!.verdict, "out");
  assert.equal(row("000001").mode_check!.reason, "休息日出手");
  assert.equal(row("000001").as_planned, false);
  assert.equal(row("000002").mode_check ?? null, null);
  assert.equal(row("000002").as_planned, true);
  // 改备注不丢挂的模式；手标的「按规矩」对挂了模式的那笔不存
  await act(ctx, { action: "tag", trade_id: a.id, note: "改备注", as_planned: false });
  const tags = (await ledgerList(ctx, "journal_tag")).journal_tag!;
  const ta = tags.find((t) => t.trade_id === a.id)!;
  assert.equal(ta.mode_id, MODE);
  assert.equal(ta.as_planned, undefined);
  assert.equal((await view(ctx)).rows.find((x) => x.symbol === "600519")!.as_planned, true);
  // 取消挂：回到没对账
  await act(ctx, { action: "mode_tag", trade_ids: [a.id], mode_id: null });
  assert.equal((await view(ctx)).rows.find((x) => x.symbol === "600519")!.mode_check ?? null, null);
}));

test("持仓按我的模式的卖法：只对挂了模式还拿着的那几只", withRoot(async (ctx) => {
  await seedMode(ctx);
  const a = await ledgerUpsert(ctx, { kind: "trade", record: { symbol: "600519", type: "buy", date: "2026-12-15", shares: 100, price: 10.5 } });
  await ledgerUpsert(ctx, { kind: "trade", record: { symbol: "000002", type: "buy", date: "2026-12-15", shares: 100, price: 10 } });
  await act(ctx, { action: "mode_tag", trade_ids: [a.id], mode_id: MODE });
  const v = await modeHoldingsView(ctx, {}, sig);
  assert.equal(v.items.length, 1);
  const it = v.items[0]!;
  assert.equal(it.symbol, "600519");
  assert.equal(it.mode_name, "我的首板");
  assert.equal(it.version, 1);
  assert.ok(it.stop_price !== null && Math.abs(it.stop_price - 9.76) < 0.02);
  assert.equal(it.hold_days, 1);
  assert.equal(it.max_hold, 3);
  assert.match(it.fired[0] ?? "", /^断板：12-1\d 收盘没封住涨停，按规矩下一个交易日开盘卖$/);
  assert.match(v.statement, /不构成投资建议/);
}));

test("卖法：「打首板」真实规则（首板预设，断板 same_day）严格成交下断板是下一个交易日开盘卖，不是当天收盘卖", () => {
  const presets = JSON.parse(readFileSync(new URL("../../backtest/tactics/presets.json", import.meta.url), "utf8")) as { presets: { id: string; tactic: Record<string, unknown> }[] };
  const tactic = presets.presets.find((p) => p.id === "first_board")!.tactic;
  assert.deepEqual((tactic.exits as { type: string; when?: string }[]).find((e) => e.type === "board_break"), { type: "board_break", when: "same_day" });
  const rules = sellRulesOf(tactic);
  assert.equal(rules.max_hold, 5);
  // 12-17 买入，12-18 涨停，12-21 收盘没封住
  const bars = [bar("2026-12-16", 10, 10, 9.8, 10), bar("2026-12-17", 10.5, 11, 10.4, 11), bar("2026-12-18", 11.5, 12.1, 11.4, 12.1), bar("2026-12-21", 12.5, 12.9, 12, 12.2)];
  const r = sellReading({ code: "002467", name: "二六三", cost: 10.5, buy_day: "2026-12-17", bars, rules, now: new Date("2026-12-21T16:00:00+08:00") });
  assert.deepEqual(r.fired, ["断板：12-21 收盘没封住涨停，按规矩下一个交易日开盘卖"]);
  assert.equal(r.hold_days, 2);
  assert.equal(r.as_of, "2026-12-21");
});

test("卖法：止损价是真正会触发的价位（向下取到分），和引擎拿原值比一致", () => {
  const rules = sellRulesOf({ exits: [{ type: "stop_loss", pct: 6 }, { type: "take_profit", pct: 12 }], default_hold: 5 });
  const at = (low: number, high = 7) => sellReading({ code: "002467", name: "二六三", cost: 6.91, buy_day: "2026-12-17",
    bars: [bar("2026-12-17", 6.9, 6.95, 6.85, 6.91), bar("2026-12-18", 6.8, high, low, 6.8)], rules, now: new Date("2026-12-19T10:00:00+08:00") });
  // 6.91 × 0.94 = 6.4954：最低 6.50 不触发，6.49 触发
  assert.equal(at(6.6).stop_price, 6.49);
  assert.deepEqual(at(6.5).fired, []);
  assert.deepEqual(at(6.49).fired, ["亏 6% 卖：12-18 最低价跌到止损价"]);
  // 6.91 × 1.12 = 7.7392：止盈价向上取到 7.74
  assert.equal(at(6.6).target_price, 7.74);
  assert.deepEqual(at(6.6, 7.73).fired, []);
});

test("卖法：交易时段里当天的日线没走完不用它，按上一个已收盘交易日算；收盘后才用当天的", () => {
  const bars = [bar("2026-12-16", 10, 10, 9.8, 10), bar("2026-12-17", 10.5, 11, 10.4, 11), bar("2026-12-18", 11.5, 12.1, 11.4, 12.1), bar("2026-12-21", 12.5, 12.9, 11, 11.2)];
  const read = (iso: string) => sellReading({ code: "600519", name: "测试", cost: 10.5, buy_day: "2026-12-17", bars, rules: RULES, now: new Date(iso) });
  const mid = read("2026-12-21T10:30:00+08:00");
  assert.equal(mid.as_of, "2026-12-18", "盘中拿到的半根 12-21 日线不算");
  assert.equal(mid.hold_days, 1);
  assert.deepEqual(mid.fired, []);
  const pre = read("2026-12-21T09:20:00+08:00");
  assert.equal(pre.as_of, "2026-12-18");
  const after = read("2026-12-21T15:01:00+08:00");
  assert.equal(after.as_of, "2026-12-21");
  assert.deepEqual(after.fired, ["断板：12-21 收盘没封住涨停，按规矩下一个交易日开盘卖"]);
  // 买入当天盘中：还没有收盘的日线
  const buyDay = sellReading({ code: "600519", name: "测试", cost: 10.5, buy_day: "2026-12-21", bars, rules: RULES, now: new Date("2026-12-21T10:00:00+08:00") });
  assert.equal(buyDay.hold_days, 0);
  assert.match(buyDay.state, /买入那天还没收盘/);
});

test("卖法：断板观察型（watch）和炸板也是下一个交易日开盘卖，带日期", () => {
  const watch = sellRulesOf({ exits: [{ type: "board_break", when: "watch", days: 1 }, { type: "limit_broken" }], default_hold: 10 });
  const bars = [bar("2026-12-14", 9.8, 10, 9.7, 10), bar("2026-12-15", 10.5, 11, 10.4, 11), bar("2026-12-16", 11.5, 12.1, 11.4, 11.6), bar("2026-12-17", 11.6, 11.8, 11.2, 11.3)];
  const now = new Date("2026-12-20T10:00:00+08:00");
  // 12-16 断板（碰到涨停没封住 → 炸板），12-17 仍没涨停 → 观察期满
  const d16 = sellReading({ code: "600519", name: "测试", cost: 10.5, buy_day: "2026-12-15", bars: bars.slice(0, 3), rules: watch, now });
  assert.deepEqual(d16.fired, ["炸板：12-16 碰到涨停没封住，按规矩下一个交易日开盘卖"]);
  const d17 = sellReading({ code: "600519", name: "测试", cost: 10.5, buy_day: "2026-12-15", bars, rules: watch, now });
  assert.deepEqual(d17.fired, ["断板：之后连续 1 个交易日没重新涨停（到 12-17），按规矩下一个交易日开盘卖"]);
});
