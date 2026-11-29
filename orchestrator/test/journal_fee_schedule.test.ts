/**
 * 交易日志估费按成交日期取印花税 / 过户费(审查 D #2)。规则表在 datasources/cn_equity_fees.json,和回测共用。
 * 用户在设置里自己填过费率的,一律按用户填的。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { DEFAULT_FEES, estimateFee, statutoryRatesOn } from "../src/finance/journal/fees.ts";
import { journalAct, journalView, type JournalView } from "../src/finance/journal/view.ts";
import { ledgerUpsert, type ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const close = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ""} ${a} ≠ ${b}`);
const dated = { ...DEFAULT_FEES, by_date: true };

test("规则表:2023-08-28 印花税减半,2022-04-29 过户费下调;读的是和回测同一份 JSON", () => {
  close(statutoryRatesOn("2023-08-25").stamp_tax_sell, 0.001);
  close(statutoryRatesOn("2023-08-28").stamp_tax_sell, 0.0005);
  close(statutoryRatesOn("2022-04-28").transfer_fee, 0.00002);
  close(statutoryRatesOn("2022-04-29").transfer_fee, 0.00001);
  close(statutoryRatesOn("2008-09-18").stamp_tax_buy, 0.001);
  close(statutoryRatesOn("2008-09-19").stamp_tax_buy, 0);
  const table = JSON.parse(fs.readFileSync(path.join(REPO, "datasources", "cn_equity_fees.json"), "utf8"));
  assert.equal(DEFAULT_FEES.stamp_tax_rate, table.stamp_tax.schedule.at(-1).sell, "初值就是表里最新一条");
  assert.equal(DEFAULT_FEES.transfer_fee_rate, table.transfer_fee.schedule.at(-1).sell);
});

test("按日期估费:2023-08-25 和 08-28 各卖一笔费用不同;审查反例 2023-01-05 卖 1 万股 @10 = 126 元", () => {
  const a = estimateFee("sell", 10, 10000, dated, "2023-08-25");
  const b = estimateFee("sell", 10, 10000, dated, "2023-08-28");
  close(a - b, 100000 * 0.0005);
  close(estimateFee("sell", 10, 10000, dated, "2023-01-05"), 25 + 1 + 100);
  // 没给日期、或用户自己填的费率:照旧按费率
  close(estimateFee("sell", 10, 10000, DEFAULT_FEES, "2023-01-05"), 25 + 1 + 50);
});

function withRoot(fn: (ctx: ServiceContext) => Promise<void>) {
  return async () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-journal-fee-"));
    try { await fn({ repoRoot: REPO, dataRoot, python: "false", node: process.execPath }); } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
  };
}
const NOW = new Date("2026-10-09T06:00:00Z");
const sig = new AbortController().signal;
type Avail = Extract<JournalView, { available: true }>;

test("视图:没改过费率时按成交日期估;用户填过费率的优先", withRoot(async (ctx) => {
  ledgerUpsert(ctx, { kind: "trade", record: { symbol: "600519", type: "buy", date: "2023-01-04", shares: 10000, price: 10 } });
  ledgerUpsert(ctx, { kind: "trade", record: { symbol: "600519", type: "sell", date: "2023-01-05", shares: 10000, price: 10 } });
  let v = (await journalView(ctx, {}, sig, NOW)) as Avail;
  assert.equal(v.settings.fees_default, true);
  assert.deepEqual(v.settings.fees, DEFAULT_FEES, "给页面的设置不变");
  const sell = v.episodes[0]!.fills.find((f) => f.type === "sell")!;
  close(sell.fee, 126);
  const fees = { commission_rate: 0.00025, commission_min: 5, stamp_tax_rate: 0.0005, transfer_fee_rate: 0.00001 };
  await journalAct(ctx, { action: "settings", fees }, sig, NOW);
  v = (await journalView(ctx, {}, sig, NOW)) as Avail;
  close(v.episodes[0]!.fills.find((f) => f.type === "sell")!.fee, 76, "用户填的费率优先");
}));
