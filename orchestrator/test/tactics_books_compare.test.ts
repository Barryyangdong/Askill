import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import { tacticsAction } from "../src/finance/tactics.ts";
import { compareBooks } from "../src/finance/tactic_book_compare.ts";
import "../src/finance/tactic_modes.ts";
import type { BookFile } from "../src/finance/tactic_modes.ts";
import type { ServiceContext } from "../src/service.ts";
import { userStore } from "../src/user_store.ts";

const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
const dates = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
const [one, two, three, four] = dates;
function demo(id: string): BookFile {
  const left = id === a;
  const book: BookFile = {
    schema: 2, mode_id: id, mode_version: left ? 2 : 1, engine: "current", snapshot: "market", fingerprint: "rules",
    capital: 10000, start: one, commission_bps: 2, slippage_pct: 0.1, state: { schema: 3, marker: "private-state" },
    calendar: dates, days: {}, steps: {}, originals: {}, as_of: four, updated_at: four,
  };
  const code = "000001";
  for (const [i, date] of dates.entries()) {
    const equity = left ? [11000, 9900, 10800, 12000][i] : 10000;
    const step = {
      date, equity, day_pnl: left ? [1000, -1100, 900, 1200][i] : 0, drawdown_pct: 99,
      buys_list: date === four && left ? [{ code, name: "样例甲", strategy: 0, event_date: three, shares: 100, price: 5, at: "开盘" }] : [],
      sells_list: [], skipped_list: date === four && !left ? [{ code, name: "样例甲", strategy: 0, event_date: three, reason: "名额已满" }] : [],
    };
    const plan = { based_on: date, open_reason: "上限六成", candidates: [
      { code, name: "样例甲", strategy: 0, event_date: date, order: 1, strategy_name: "甲战法", strategy_version: 3 },
      ...(date >= two ? [{ code: left ? "000002" : "000003", strategy: 0, event_date: date, order: 2 }] : []),
    ] };
    book.steps[date] = step;
    book.days[date] = { as_of: date, plan };
    book.originals![date] = { plan, version: book.mode_version, fingerprint: book.fingerprint, engine: book.engine,
      recorded_at: null, source: date < four ? "replay" : "latest" };
  }
  return book;
}

test("同一候选同顺位，额度为零与可分配金额不同也要定位到当天", () => {
  const left = demo(a), right = demo(b);
  for (const book of [left, right]) {
    const plan = book.days[one].plan as { candidates: Record<string, unknown>[] };
    plan.candidates[0].planned_amount = book === left ? 0 : 2525.5;
  }
  const data = compareBooks(left, right, undefined, 20);
  assert.equal(data.first?.date, one);
  assert.match(data.first!.row.left!, /计划 0\.00 元/);
  assert.match(data.first!.row.right!, /计划 2525\.50 元/);
});

test("共同区间重算回撤，区分当日流水和次日候选，能查到最早可核对的不同点", () => {
  const left = demo(a), right = demo(b);
  const data = compareBooks(left, right, undefined, 20);
  assert.equal(data.date, four);
  assert.equal(data.count, 4);
  assert.equal(data.left.metrics?.drawdown, 10);
  assert.equal(Math.round(data.left.metrics!.gain), 20);
  assert.equal(data.right.metrics?.gain, 0);
  assert.equal(data.first?.date, two);
  assert.deepEqual(data.changes, [
    { date: two, trades: 0, candidates: 2 }, { date: three, trades: 0, candidates: 2 },
    { date: four, trades: 1, candidates: 2 },
  ]);
  assert.equal(data.first?.scope, "收盘后候选");
  assert.equal(data.candidates?.length, 3);
  assert.equal(data.candidates?.[1].right, null);
  assert.equal(data.candidates?.[2].left, null);
  assert.match(data.trades![0].right!, /名额已满/);
  assert.match(data.trades![0].left!, /买入.*100 股/);
  assert.match(data.warnings.join(""), /3 天.*回放/);
  const earlier = compareBooks(left, right, one, 20);
  assert.equal(earlier.first, null);
  assert.equal(earlier.left.metrics?.drawdown, 0);
  assert.deepEqual(earlier.trades, []);
  assert.match(earlier.left.source, /事后回放/);
  assert.throws(() => compareBooks(left, right, "2027-01-01", 20), /共同交易日/);
});

test("只连接上一交易日共同入选的股票，不用其他信号或补算后的候选倒填结果", () => {
  const left = demo(a), right = demo(b);
  const read = () => compareBooks(left, right, four, 20).prior;
  assert.match(read().note, /2026-12-03.*事后回放/);
  assert.equal(read().rows?.length, 1);
  assert.match(read().rows![0].left!, /已模拟成交.*开盘/);
  assert.match(read().rows![0].right!, /未成交.*名额已满/);
  right.steps[four].skipped_list = [{ code: "000001", event_date: one, strategy: 0, reason: "其他信号" }];
  assert.match(read().rows![0].right!, /待核实/);
  right.originals![three].plan = { based_on: three, candidates: [] };
  assert.equal(read().rows, null);
  // 右边那天的计划和次日流水都是当时留下的一对：账本后来重算、原计划对不上了，也照样按当时的核对
  const then = { version: 1, fingerprint: "old rules", engine: "old", recorded_at: four, snapshot: "market" };
  right.originals![three] = { ...right.originals![three], ...then, source: "latest", plan: { based_on: three, candidates: [{ code: "000001", name: "样例甲", strategy: 0, event_date: three }] } };
  right.kept = { [four]: { ...then, step: { date: four, buys_list: [{ code: "000001", strategy: 0, event_date: three, at: "收盘" }], skipped_list: [] } } };
  assert.match(read().rows![0].right!, /已模拟成交.*收盘/);
  // 不是同一套规则记的，不凑成一对
  right.kept[four]!.fingerprint = "new rules";
  assert.equal(read().rows, null);
  left.calendar = [one, two, four];
  assert.match(read().note, /日历不一致/);
});

test("缺失、停更、改版和快照不同有提示，不把历史峰值或缺失日算成零", () => {
  const left = demo(a), right = demo(b);
  delete left.days[two];
  delete left.steps[two];
  right.snapshot = "other";
  right.capital = 30000;
  right.as_of = three;
  left.originals![three].version = 1;
  const data = compareBooks(left, right, undefined, 20);
  assert.equal(data.date, three);
  assert.equal(data.left.metrics, null);
  assert.equal(data.comparedTrades, 2);
  assert.equal(data.comparedPlans, 2);
  assert.equal(data.right.metrics?.gain, 0);
  assert.match(data.left.source, /v1.*重算/);
  assert.match(data.warnings.join(""), /初始资金、行情快照不同.*进度不同.*缺少.*流水明细不全.*未同时留存/);
  delete left.days[three];
  assert.equal(compareBooks(left, right, three, 20).candidates, null);
  right.start = four;
  assert.throws(() => compareBooks(left, right, undefined, 20), /没有共同交易日/);
});

test("只读本机已记账的两套个人模式，拒绝非法参数和旧账本，不改原账", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-book-compare-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const docs = userStore(root).docs;
  const books = [demo(a), demo(b)];
  const conf = books.map(({ mode_id, mode_version, capital, start, snapshot, engine, as_of, commission_bps, slippage_pct }) =>
    [mode_id, { mode_version, capital, start, snapshot, engine, as_of, commission_bps, slippage_pct, enabled: mode_id === a }]);
  await docs.put("tactic-modes", "modes", JSON.stringify({ schema: 1, modes: [{ id: a }, { id: b }], books: Object.fromEntries(conf) }));
  for (const book of books) await docs.put("tactic-book", book.mode_id, JSON.stringify(book));
  const read = async (fields = {}, dataRoot = root) =>
    tacticsAction({ dataRoot, repoRoot: root } as ServiceContext, { action: "mode_books_compare", left: a, right: b, ...fields }, new AbortController().signal);
  await assert.rejects(read({}, path.join(root, "other")), /自己已记账/);
  await assert.rejects(read({ right: a }), /不同/);
  await assert.rejects(read({ limit: -1 }), /区间无效/);
  await assert.rejects(read({ date: 42 }), /日期无效/);
  const res = await read();
  assert.deepEqual(res, compareBooks(books[0], books[1], undefined, 20));
  assert.doesNotMatch(JSON.stringify(res), /private-state|fingerprint/);
  assert.equal((await docs.get("tactic-book", b))?.body, JSON.stringify(books[1]));
  await docs.put("tactic-book", b, JSON.stringify({ ...books[1], schema: 1 }));
  await assert.rejects(read(), /旧账本/);
});
