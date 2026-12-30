/**
 * 北交所换代码以前的成交和换代码以后的算同一只股票(finance/bse_codes.ts、ledger_read.ts):
 * 读出来一律是现在的代码,存着的一字不改;沪深和一直用 920 代码的不变。成交、持仓都是编的。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { codeBackThen, currentCode } from "../src/finance/bse_codes.ts";
import { replayTrades, tradeOf, type Trade } from "../src/finance/holdings.ts";
import { holdingsAct, holdingsView, importTrades, previewImport } from "../src/finance/holdings_view.ts";
import { buildEpisodes } from "../src/finance/journal/episodes.ts";
import { DEFAULT_FEES } from "../src/finance/journal/fees.ts";
import { buildJournalView, journalAct, type JournalView } from "../src/finance/journal/view.ts";
import { readFinanceRecord } from "../src/finance/ledger_read.ts";
import { normalizeMarketSymbol } from "../src/finance/market_symbol.ts";
import { evaluateObservations } from "../src/finance/observation_rules.ts";
import { planReviewData, savePlanReview } from "../src/finance/plan_review.ts";
import { listRecords, type LedgerRecord } from "../src/ledger.ts";
import { notifyOverview } from "../src/notify.ts";
import { auditVerify, ledgerInsertMany, ledgerList, ledgerSnapshot, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { runViewAction } from "../src/views.ts";

const REPO = path.resolve(import.meta.dirname, "../..");
const TABLE = JSON.parse(fs.readFileSync(path.join(REPO, "knowledge/market/bse-code-map.json"), "utf8")) as { switched: Record<string, Record<string, string>> };

const signal = new AbortController().signal;

function site(t: TestContext): ServiceContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bse-trades-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { dataRoot: root, repoRoot: REPO, node: process.execPath, python: "no-network-or-process" };
}
/** 存着的原样(不过换算) */
const stored = async (ctx: ServiceContext, kind: string) => (await listRecords(ctx.dataRoot, kind)).map((r) => r.symbol);
const read = async (ctx: ServiceContext, kind: string) => (await ledgerList(ctx, kind))[kind]!;
const journal = async (ctx: ServiceContext) => {
  const v = await buildJournalView(ctx);
  assert.ok(v.available);
  return v as Extract<JournalView, { available: true }>;
};

/** 同一串成交:`codes` 依次是每一笔记的代码 */
const fills = (codes: readonly string[], rows: readonly Record<string, unknown>[]): Trade[] => rows.map((r, i) =>
  tradeOf({ id: `t${i}`, kind: "trade", created_at: `2026-12-01T00:00:0${i}.000Z`, updated_at: "", symbol: codes[i]!, ...r } as LedgerRecord));

test("对照表:换过的 248 家都给现在的代码,换一次和换两次一样;那天用哪个代码按各自换的那天算", () => {
  const pairs = Object.values(TABLE.switched).flatMap((p) => Object.entries(p));
  assert.equal(pairs.length, 248);
  for (const [old, now] of pairs) assert.deepEqual([currentCode(old), currentCode(now)], [now, now]);
  assert.deepEqual(["2025-05-05", "2025-05-06"].map((d) => codeBackThen("920819", d)), ["833819", null], "2025-05-06 先换的");
  assert.deepEqual(["2025-10-08", "2025-10-09"].map((d) => codeBackThen("920932", d)), ["831832", null], "2025-10-09 换的");
  // 沪深、一直用 920 代码的、换代码以前就转板的
  for (const c of ["600519", "000001", "300750", "688981", "510300", "920118", "833994"]) {
    assert.deepEqual([currentCode(c), codeBackThen(c, "2020-01-02"), normalizeMarketSymbol(c)], [c, null, c]);
    const r = { id: "x", kind: "trade", created_at: "", updated_at: "", symbol: c, title: `多空辩论 · ${c}` } as LedgerRecord;
    assert.equal(readFinanceRecord("trade", r), r, "不用换的原样交回同一个对象");
  }
  assert.deepEqual(["831832", "bj831832", "831832.BJ", " 831832 "].map(normalizeMarketSymbol), Array(4).fill("920932"));
});

// [哪一批, 老代码, 新代码, 换代码前最后一个交易日, 换代码那天]
const SWITCHES = [
  ["2025-05-06 先换的一批", "833819", "920819", "2025-04-30", "2025-05-06"],
  ["2025-10-09 换的一批,后三位也变了", "831832", "920932", "2025-09-30", "2025-10-09"],
] as const;

for (const [what, OLD, NOW, before, after] of SWITCHES) {
  test(`${what}:老代码买、新代码卖配成一轮,盈亏、持有天数、持仓数量都对`, () => {
    const rows = [
      { type: "buy", date: before, shares: 1000, price: 10, fee: 5 },
      { type: "sell", date: after, shares: 400, price: 12, fee: 6 },
      { type: "buy", date: after, shares: 200, price: 11, fee: 5 },
      { type: "sell", date: "2025-10-16", shares: 800, price: 13, fee: 8 },
    ];
    const mixed = [OLD, NOW, NOW, NOW], same = [NOW, NOW, NOW, NOW];
    // 全部卖完
    const { episodes, issues } = buildEpisodes(fills(mixed, rows), DEFAULT_FEES);
    assert.deepEqual(issues, []);
    assert.equal(episodes.length, 1);
    const ep = episodes[0]!;
    // 买入 1000×10+5 + 200×11+5 = 12210,卖出 400×12-6 + 800×13-8 = 15186
    assert.deepEqual([ep.id, ep.symbol, ep.closed, ep.realized_pnl, ep.first_buy], ["t0", NOW, true, 2976, before]);
    assert.deepEqual(episodes, buildEpisodes(fills(same, rows), DEFAULT_FEES).episodes, "和一直用现在的代码记的一模一样");
    // 卖掉一部分:还剩多少股、成本多少
    for (const method of ["average", "fifo"] as const) {
      const part = replayTrades(fills(mixed, rows.slice(0, 3)), method);
      assert.deepEqual(part.issues, []);
      assert.deepEqual(part.holdings.map((h) => [h.symbol, h.shares]), [[NOW, 800]]);
      assert.deepEqual(part, replayTrades(fills(same, rows.slice(0, 3)), method));
      const done = replayTrades(fills(mixed, rows), method);
      assert.deepEqual([done.holdings, done.issues], [[], []]);
      assert.deepEqual(done, replayTrades(fills(same, rows), method));
    }
  });
}

test("换代码隔着国庆:节前最后一天买、节后第一天卖算持有 1 个交易日;同一天买卖照旧认得出来", () => {
  const day = (code: string, sellDay: string) => buildEpisodes(fills(["831832", code], [
    { type: "buy", date: "2025-09-30", shares: 100, price: 10, fee: 0 }, { type: "sell", date: sellDay, shares: 100, price: 11, fee: 0 },
  ]), DEFAULT_FEES).episodes[0]!;
  assert.equal(day("920932", "2025-10-09").hold_days, 1);
  assert.equal(day("831832", "2025-09-30").hold_days, 0);
});

test("卖出超过持有、分账户:照旧按现在的代码说清楚", () => {
  const over = replayTrades(fills(["831832", "920932"], [
    { type: "buy", date: "2025-09-30", shares: 100, price: 10 }, { type: "sell", date: "2025-10-09", shares: 300, price: 11 },
  ]), "average");
  assert.deepEqual(over.issues.map((i) => i.symbol), ["920932"]);
  assert.match(over.issues[0]!.why, /超过当时持有的 100 股/);
  const accounts = replayTrades(fills(["831832", "920932"], [
    { type: "buy", date: "2025-09-30", shares: 100, price: 10, account: "甲" }, { type: "sell", date: "2025-10-09", shares: 100, price: 11, account: "乙" },
  ]), "average");
  assert.match(accounts.issues[0]!.why, /超过当时持有的 0 股/, "两个账户不能混着卖");
});

const row = (symbol: string, over: Record<string, unknown> = {}) => ({ symbol, type: "buy", date: "2025-09-26", shares: 1000, price: 10, fee: 5, ...over });

test("同一笔成交两种代码各导一次只记一笔:先老后新、先新后老、同一张表里各写一行都认得出", async (t) => {
  for (const [first, again] of [["831832", "920932"], ["920932", "831832"]] as const) {
    const ctx = site(t);
    await importTrades(ctx, [row(first)]);
    const p = await previewImport(ctx, [row(again), row(again, { type: "sell", date: "2025-10-10", price: 12, fee: 6 })]);
    assert.deepEqual(p.rows.map((r) => r.duplicate), ["existing", null], `先导 ${first} 再导 ${again}`);
    assert.deepEqual(p.rows.map((r) => [r.problem, r.skip_reason]), [[null, null], [null, null]], "卖出那行有得卖");
    assert.deepEqual(p.existing_issues, []);
  }
  const ctx = site(t);
  const both = await previewImport(ctx, [row("831832"), row("920932"), row("600519"), row("600519"), row("833994"), row("920994")]);
  assert.deepEqual(both.rows.map((r) => [r.duplicate, r.duplicate_of]), [[null, null], ["table", 0], [null, null], ["table", 2], [null, null], [null, null]], "没换过代码的不会被当成同一只");
});

test("已有用户的老记录不用动手:持仓、交易日志、标注、复核、自选读出来都是现在的代码,存着的不改,登记簿核对没问题", async (t) => {
  const ctx = site(t);
  const [buy] = await ledgerInsertMany(ctx, { kind: "trade", records: [row("831832", { name: "科达自控" })] });
  const [sell] = await ledgerInsertMany(ctx, { kind: "trade", records: [row("920932", { type: "sell", date: "2025-10-10", price: 12, fee: 6 })] });
  const tag = await ledgerUpsert(ctx, { kind: "journal_tag", record: { symbol: "831832", trade_id: buy!.id, playbook: "低吸", note: "831832 当时这么想", as_planned: true } });
  await ledgerUpsert(ctx, { kind: "closed_position", record: { symbol: "831832", closed_at: "2025-10-10", price: 12, shares: 1000, cost: 10 } });
  await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "831832", name: "科达自控" } });
  const criterion = await ledgerUpsert(ctx, { kind: "criterion", record: { symbol: "831832", type: "decision_point", statement: "831832 站上 10 元", status: "met" } });
  const debate = await ledgerUpsert(ctx, { kind: "note", record: { symbol: "831832", title: "多空辩论 · 831832", body: "正文写着 831832", category: "review" } });
  await ledgerUpsert(ctx, { kind: "thesis", record: { symbol: "831832", title: "831832 的论点", statement: "看它能不能走出来", status: "active" } });
  await ledgerUpsert(ctx, { kind: "action", record: { symbol: "831832", title: "复核 831832", status: "open" } });

  // 交易日志:一轮,标注跟着
  const v = await journal(ctx);
  assert.deepEqual([v.issues, v.orphans, v.conflicts], [[], [], []]);
  assert.deepEqual(v.rows.map((r) => [r.key, r.symbol, r.realized_pnl, r.pnl_pct, r.playbook, r.tag_id]), [[buy!.id, "920932", 1989, 19.89, "低吸", tag.id]]);
  assert.deepEqual(v.rows[0]!.episode!.trade_ids, [buy!.id, sell!.id]);
  // 持仓:卖完了,没有算不了的
  const h = await holdingsView(ctx, {});
  assert.deepEqual([h.holdings, h.issues, h.trades.map((x) => x.symbol)], [[], [], ["920932", "920932"]]);

  // 计划复核:老代码写的条件关联新代码的成交,别的股票照旧不行
  const review = await savePlanReview(ctx, { criterion_id: criterion.id, outcome: "as_planned", reason: "按明细复核", trade_ids: [buy!.id, sell!.id] });
  const other = await ledgerUpsert(ctx, { kind: "trade", record: row("600519") });
  await assert.rejects(savePlanReview(ctx, { criterion_id: criterion.id, outcome: "as_planned", reason: "按明细复核", trade_ids: [other.id] }), /同一股票/);
  const plan = await planReviewData(ctx);
  assert.deepEqual([plan.criteria[0]!.symbol, plan.reviews.map((r) => r.id), plan.counts.as_planned, plan.counts.stale], ["920932", [review.id], 1, 0], "条件没改过,不算「条件变了」");

  // 逐种读:代码是现在的,用户写的字一个不动;辩论存档按「多空辩论 · 代码」找,标题跟着换
  for (const kind of ["journal_tag", "closed_position", "watch", "criterion", "note", "thesis", "action"]) assert.deepEqual((await read(ctx, kind)).map((r) => r.symbol), ["920932"], kind);
  assert.deepEqual([(await read(ctx, "journal_tag"))[0]!.note, (await read(ctx, "criterion"))[0]!.statement, (await read(ctx, "thesis"))[0]!.title, (await read(ctx, "action"))[0]!.title],
    ["831832 当时这么想", "831832 站上 10 元", "831832 的论点", "复核 831832"]);
  const note = (await read(ctx, "note"))[0]!;
  assert.deepEqual([note.id, note.title, note.body], [debate.id, "多空辩论 · 920932", "正文写着 831832"]);
  const snap = await ledgerSnapshot(ctx);
  assert.ok(Object.values(snap.records).flat().every((r) => r.symbol !== "831832"));

  // 存着的一字不改,登记簿按原样核对(计划复核自己直接写存储,本来就不登记)
  assert.deepEqual([await stored(ctx, "trade"), await stored(ctx, "journal_tag"), await stored(ctx, "closed_position"), await stored(ctx, "watch"), await stored(ctx, "criterion")],
    [["831832", "920932", "600519"], ["831832"], ["831832"], ["831832"], ["831832"]]);
  assert.deepEqual((await auditVerify(ctx)).issues.filter((i) => !i.ref.startsWith("plan_review/")), []);
});

test("以前配不成对、两头各标注过一条:现在是一轮,只认最后改的那条,另一条列出来不丢", async (t) => {
  const ctx = site(t);
  const [buy] = await ledgerInsertMany(ctx, { kind: "trade", records: [row("831832")] });
  const [again] = await ledgerInsertMany(ctx, { kind: "trade", records: [row("920932", { date: "2025-10-09" })] });
  await ledgerUpsert(ctx, { kind: "journal_tag", record: { symbol: "831832", trade_id: buy!.id, playbook: "低吸" } });
  await new Promise((ok) => setTimeout(ok, 5));
  const last = await ledgerUpsert(ctx, { kind: "journal_tag", record: { symbol: "920932", trade_id: again!.id, playbook: "打板" } });
  const v = await journal(ctx);
  assert.deepEqual(v.rows.map((r) => [r.symbol, r.tag_id, r.playbook]), [["920932", last.id, "打板"]]);
  assert.deepEqual(v.conflicts.map((c) => c.why), ["同一笔交易有多条标注，只认最后修改的那条"]);
});

test("旧持有记录是老代码:转成期初持仓后能接着用新代码卖;已经有新代码的流水就交给用户定,不加成两份", async (t) => {
  const pos = { symbol: "831832", name: "科达自控", shares: 1000, cost: 10, opened_at: "2025-09-26" };
  const a = site(t);
  await ledgerUpsert(a, { kind: "position", record: pos });
  assert.deepEqual((await holdingsView(a, {})).legacy.map((l) => [l.symbol, l.state]), [["920932", "pending"]]);
  await holdingsAct(a, { action: "migrate" });
  await ledgerInsertMany(a, { kind: "trade", records: [row("920932", { type: "sell", date: "2025-10-10", shares: 400, price: 12 })] });
  const h = await holdingsView(a, {});
  assert.deepEqual([h.holdings.map((x) => [x.symbol, x.shares]), h.issues, h.legacy], [[["920932", 600]], [], []]);

  const b = site(t);
  await ledgerInsertMany(b, { kind: "trade", records: [row("920932", { date: "2025-10-09" })] });
  await ledgerUpsert(b, { kind: "position", record: pos });
  const both = await holdingsView(b, {});
  assert.deepEqual([both.legacy.map((l) => l.state), both.holdings.map((x) => x.shares)], [["conflict"], [1000]]);
});

test("手记一笔、补记写的是老代码:按现在的代码记", async (t) => {
  const ctx = site(t);
  await journalAct(ctx, { action: "record", symbol: "831832", name: "科达自控", fills: [{ type: "buy", date: "2025-09-26", shares: 1000, price: 10, fee: 5 }, { type: "sell", date: "2025-10-10", shares: 1000, price: 12, fee: 6 }] });
  await journalAct(ctx, { action: "manual", symbol: "831832", date: "2025-09-20", pnl_pct: 3 });
  assert.deepEqual([...new Set(await stored(ctx, "trade")), ...await stored(ctx, "journal_tag")], ["920932", "920932"]);
  assert.deepEqual((await journal(ctx)).rows.map((r) => [r.symbol, r.pnl_pct]), [["920932", 19.89], ["920932", 3]]);
});

test("自选里存着老代码:再加新代码不会变成两只,按哪个代码去掉都去得掉", async (t) => {
  for (const code of ["920932", "831832"]) {
    const ctx = site(t);
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "831832", note: "老早加的" } });
    await runViewAction(ctx, "watchlist", { action: "add", symbols: [code] }, signal);
    assert.deepEqual((await read(ctx, "watch")).map((r) => [r.symbol, r.note]), [["920932", "老早加的"]]);
    await runViewAction(ctx, "watchlist", { action: "remove", symbols: [code] }, signal);
    assert.deepEqual(await read(ctx, "watch"), []);
  }
});

test("观察条件写的是老代码:拿现在的代码去问报价,命中照常记下", async (t) => {
  const ctx = site(t);
  const c = await ledgerUpsert(ctx, { kind: "criterion", record: { symbol: "831832", type: "decision_point", statement: "站上 10 元", status: "pending", rule: { metric: "price", operator: "gte", value: 10 } } });
  const asked: string[][] = [];
  const now = new Date();
  const quote_time = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(now.getTime() + 2000)).replace(/\D/g, "");
  await evaluateObservations(ctx, signal, async (_c, codes) => {
    asked.push(codes);
    return new Map([["920932", { name: "科达自控", price: 12, pct: 0, amount_yuan: 1, limit_up: null, limit_down: null, quote_time }]]);
  });
  assert.deepEqual(asked, [["920932"]]);
  assert.deepEqual((await read(ctx, "criterion")).map((r) => [r.id, r.symbol, r.status]), [[c.id, "920932", "met"]]);
  assert.deepEqual((await notifyOverview(ctx, { def: null })).inbox.items.map((x) => x.title), ["科达自控 920932 · 条件命中"], "提醒里写得出是哪只");
});
