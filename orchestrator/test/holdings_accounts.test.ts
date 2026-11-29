/**
 * 多账户:交易日志和持仓重放按(账户, 代码)分组(审查 D #3)。
 * 反例:A 账户 03-02 买 1000 @10;B 账户 03-05 买 1000 @20、03-06 卖 1000 @21。
 * 以前合在一起算:均价 15、这一轮没结束、已实现 5990(39.93%)。真实:B 账户这一轮 +约 980,已结束。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { LedgerRecord } from "../src/ledger.ts";
import { replayTrades, tradeOf, type Trade } from "../src/finance/holdings.ts";
import { buildEpisodes } from "../src/finance/journal/episodes.ts";
import { DEFAULT_FEES } from "../src/finance/journal/fees.ts";

let n = 0;
const tr = (fields: Record<string, unknown>): Trade => {
  n += 1;
  const at = new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
  return tradeOf({ id: `t${String(n).padStart(4, "0")}`, kind: "trade", created_at: at, updated_at: at, symbol: "600519", ...fields } as LedgerRecord);
};
const trades = () => [
  tr({ account: "A", type: "buy", date: "2026-03-02", shares: 1000, price: 10, fee: 5 }),
  tr({ account: "B", type: "buy", date: "2026-03-05", shares: 1000, price: 20, fee: 5 }),
  tr({ account: "B", type: "sell", date: "2026-03-06", shares: 1000, price: 21, fee: 15 }),
];

test("交易日志:两个账户同一只票各算各的一轮", () => {
  const { episodes, issues } = buildEpisodes(trades(), DEFAULT_FEES);
  assert.deepEqual(issues, []);
  assert.equal(episodes.length, 2);
  const b = episodes.find((e) => e.first_buy === "2026-03-05")!;
  assert.equal(b.closed, true);
  assert.equal(b.avg_cost, 20);
  assert.equal(b.realized_pnl, 980);
  assert.equal(b.realized_pct, 4.9);
  const a = episodes.find((e) => e.first_buy === "2026-03-02")!;
  assert.equal(a.closed, false);
  assert.equal(a.avg_cost, 10);
  assert.equal(a.open_shares, 1000);
});

test("持仓:按账户分别重放后再合计;另一个账户的已实现盈亏单独结转", () => {
  for (const method of ["average", "fifo"] as const) {
    const r = replayTrades(trades(), method);
    assert.deepEqual(r.issues, []);
    assert.equal(r.holdings.length, 1, "页面按代码合并展示");
    const h = r.holdings[0]!;
    assert.equal(h.shares, 1000);
    assert.equal(h.cost_total, 10005);
    assert.equal(h.realized_pnl, 21000 - 15 - 20005, method);
    assert.equal(r.realized.length, 1);
    assert.equal(r.realized[0]!.cost, 20005, `${method}:按 B 账户的成本结转`);
  }
});

test("账户 A 的股不能拿去在账户 B 卖:卖超要报出来", () => {
  const r = replayTrades([
    tr({ account: "A", type: "buy", date: "2026-03-02", shares: 1000, price: 10 }),
    tr({ account: "B", type: "sell", date: "2026-03-03", shares: 500, price: 11 }),
  ], "average");
  assert.equal(r.issues.length, 1);
  assert.match(r.issues[0]!.why, /超过当时持有/);
});

test("没写账户的流水照旧合在一起算;没写账户的送转对各账户都生效", () => {
  const r = replayTrades([
    tr({ type: "buy", date: "2026-03-02", shares: 1000, price: 10 }),
    tr({ type: "sell", date: "2026-03-03", shares: 500, price: 11 }),
  ], "average");
  assert.deepEqual(r.issues, []);
  assert.equal(r.holdings[0]!.shares, 500);
  const s = replayTrades([
    tr({ account: "A", type: "buy", date: "2026-03-02", shares: 100, price: 10 }),
    tr({ account: "B", type: "buy", date: "2026-03-02", shares: 200, price: 10 }),
    tr({ type: "split", date: "2026-03-05", ratio: 2 }),
    tr({ account: "B", type: "sell", date: "2026-03-06", shares: 400, price: 6 }),
  ], "average");
  assert.deepEqual(s.issues, []);
  assert.equal(s.holdings[0]!.shares, 200);
  assert.equal(s.holdings[0]!.cost_total, 1000);
});

// /tmp/rv/h.mts 的场景:期初持仓带了账户(旧持有记录迁移过来),页面录的卖出没有账户
const migratedThenSell = () => [
  tr({ account: "华泰", type: "opening", date: "2026-03-02", shares: 1000, price: 10 }),
  tr({ type: "sell", date: "2026-03-03", shares: 1000, price: 11, fee: 0 }),
];

test("没写账户的卖出:只有一个账户拿着这只票就记到它名下,不报卖超、不留幽灵仓", () => {
  for (const method of ["average", "fifo"] as const) {
    const r = replayTrades(migratedThenSell(), method);
    assert.deepEqual(r.issues, [], method);
    assert.deepEqual(r.holdings, [], `${method}:卖光了`);
    assert.equal(r.closed.length, 1);
    assert.equal(r.closed[0]!.realized_pnl, 1000, method);
  }
  const { episodes, issues } = buildEpisodes(migratedThenSell(), DEFAULT_FEES);
  assert.deepEqual(issues, []);
  assert.equal(episodes.length, 1);
  assert.equal(episodes[0]!.closed, true);
  assert.equal(episodes[0]!.open_shares, 0);
});

test("期初带账户 + 页面上补仓(无账户)+ 一次卖光:和按代码合并重放的旧版本结果一致", () => {
  const seq = () => [
    tr({ account: "华泰", type: "opening", date: "2026-03-02", shares: 1000, price: 10 }),
    tr({ type: "sell", date: "2026-03-03", shares: 400, price: 11, fee: 0 }),
    tr({ type: "buy", date: "2026-03-04", shares: 100, price: 9, fee: 0 }),
    tr({ type: "sell", date: "2026-03-05", shares: 700, price: 12, fee: 0 }),
  ];
  // 旧版本(45f793e,按代码合并)两种成本法都是:清仓,已实现 1900
  for (const method of ["average", "fifo"] as const) {
    const r = replayTrades(seq(), method);
    assert.deepEqual(r.issues, [], method);
    assert.deepEqual(r.holdings, []);
    assert.equal(r.closed[0]!.realized_pnl, 1900, method);
  }
  const ep = buildEpisodes(seq(), DEFAULT_FEES);
  assert.deepEqual(ep.issues, []);
  assert.equal(ep.episodes.length, 1);
  assert.equal(ep.episodes[0]!.closed, true);
  // 全在页面上录(都没有账户):照旧
  const plain = replayTrades([
    tr({ type: "buy", date: "2026-03-02", shares: 1000, price: 10 }),
    tr({ type: "sell", date: "2026-03-03", shares: 300, price: 11 }),
  ], "fifo");
  assert.deepEqual(plain.issues, []);
  assert.equal(plain.holdings[0]!.shares, 700);
});

test("没写账户的卖出:多个账户都拿着这只票时报出来,要用户写明账户", () => {
  const two = () => [
    tr({ account: "A", type: "buy", date: "2026-03-02", shares: 1000, price: 10 }),
    tr({ account: "B", type: "buy", date: "2026-03-02", shares: 1000, price: 12 }),
    tr({ type: "sell", date: "2026-03-03", shares: 500, price: 11 }),
  ];
  for (const method of ["average", "fifo"] as const) {
    const r = replayTrades(two(), method);
    assert.equal(r.issues.length, 1, method);
    assert.match(r.issues[0]!.why, /没写账户.*A、B.*写明账户/);
    assert.equal(r.holdings[0]!.shares, 2000, "这笔卖出不算");
  }
  const ep = buildEpisodes(two(), DEFAULT_FEES);
  assert.equal(ep.issues.length, 1);
  assert.equal(ep.episodes.every((e) => !e.closed && e.open_shares === 1000), true);
});
