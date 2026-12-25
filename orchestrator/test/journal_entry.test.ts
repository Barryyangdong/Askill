import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { journalEntry } from "../src/finance/journal/entry.ts";
import { checkRecord } from "../src/ledger.ts";
import { ledgerInsertMany, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { runView } from "../src/views.ts";

const signal = new AbortController().signal;
const dates = ["2025-03-03", "2025-03-04", "2025-03-05", "2025-03-06", "2025-03-07", "2025-03-10"];
const buy = (symbol: string, date = dates[5], price = 8.02) => ({ symbol, date, type: "buy", price, shares: 100, fee: 0 });
const columns = ["code", "o", "pc", "c", "halt", "nolimit", "up", "zt", "zb", "lb", "ld", "ld_approx"];

/** 每个数据目录各放一份同样的战法面板（本机的面板就在数据目录的 tactics/panel 下）。 */
function fixture(t: TestContext, names = ["a"]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "journal-entry-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contexts = new Map<string, ServiceContext>();
  const panels: string[] = [];
  for (const name of names) {
    const dataRoot = path.join(root, name);
    fs.mkdirSync(path.join(dataRoot, "ledger"), { recursive: true });
    const panel = path.join(dataRoot, "tactics", "panel");
    fs.mkdirSync(path.join(panel, "2025"), { recursive: true });
    panels.push(panel);
    contexts.set(name, { dataRoot, repoRoot: root, node: process.execPath, python: "no-network-or-process" });
  }
  const user = (name: string): ServiceContext => contexts.get(name)!;
  const info: Record<string, { sha256: string }> = {};
  const meta = (patch = {}) => { for (const panel of panels) fs.writeFileSync(path.join(panel, "meta.json"), JSON.stringify({ day_info: info, ...patch })); };
  const files = (i: number) => panels.map(panel => path.join(panel, "2025", dates[i] + ".json.gz"));
  const file = (i: number) => files(i)[0]!;
  const write = (i: number, patch = {}) => {
    // 首日 +5%，除权当日使用 5 元参考价，后两日各 +10%。入场日再次除权，参考价为 8 元。
    const [pc, close, up] = [[10, 10.5, 11], [10.5, 10.5, 11.55], [5, 5, 5.5], [5, 5.5, 5.5], [5.5, 6.05, 6.05], [8, 8.8, 8.8]][i];
    const m = i === 4 ? { market_mood: "warm", emotion_index: 73.7, zt_count: 68, max_lb: 4, zb_rate: 18, up_ratio: 68.3 }
      : { market_mood: "ice", emotion_index: 12, zt_count: 4, max_lb: 1, zb_rate: 80, up_ratio: 12 };
    const data = {
      date: dates[i], prev_date: dates[i - 1] ?? null, chain_index: i, derived: true, market: m,
      cols: columns, rows: [
        ["000001", i === 5 ? 8.0123 : pc, pc, close, false, false, up, close === up, false, i < 3 ? 0 : i - 2, 200, true],
        ["600000", 10, 10, 9.8, false, false, 11, false, true, 0, 150, false],
      ], ...patch,
    };
    const bytes = gzipSync(JSON.stringify(data));
    for (const f of files(i)) fs.writeFileSync(f, bytes);
    info[dates[i]] = { sha256: createHash("sha256").update(bytes).digest("hex") };
    meta();
  };
  for (let i = 0; i < dates.length; i++) write(i);
  return { user, write, file, meta };
}

test("各数据目录逐轮匹配、忽略请求参数，前日跨过周末，五日按各日除权参考价复算，入场日收盘与情绪不进入特征", async t => {
  const { user, write } = fixture(t, ["a", "b"]), a = user("a"), b = user("b");
  const [first] = await ledgerInsertMany(a, { kind: "trade", records: [buy("000001"), { ...buy("000001", "2025-03-11", 9), type: "sell" }] });
  const [other] = await ledgerInsertMany(b, { kind: "trade", records: [buy("600000", dates[5], 10)] });
  const [one, two] = await Promise.all([journalEntry(a, { user: "b", symbol: "600000" }, signal), journalEntry(b, {}, signal)]);
  assert.ok(one.available && two.available);
  assert.equal(one.rows.length, 1);
  assert.deepEqual(one.rows[0], {
    key: first.id, date: dates[5], prev_date: dates[4], prev_mood: "warm", prev_emotion_index: 73.7,
    prev_pct: 10, prev_5d_pct: 27.05, prev_lb: 2, prev_zt: true, prev_zb: false, prev_zt_count: 68, prev_max_lb: 4,
    prev_zb_rate: 18, prev_up_ratio: 68.3, first_open: 8.0123, first_prev_close: 8, first_limit_up: 8.8, gap: null,
  });
  assert.match(one.note, /前一交易日收盘/);
  const q = two.rows[0];
  assert.deepEqual([q.key, q.prev_pct, q.prev_lb, q.prev_zt, q.prev_zb], [other.id, -2, 0, false, true]);
  write(5, { market: { market_mood: "hot", emotion_index: 98 }, rows: [["000001", 8.0123, 8, 7.2, false, false, 8.8, false, false, 0]] });
  assert.deepEqual(await runView(a, "journal_entry", { user: "b" }, signal), one);
});

test("个股停牌、无涨跌幅、前日情绪冲突、缺档与重算均不猜数，不越过交易日断点", async t => {
  const { user, write, file, meta } = fixture(t), ctx = user("a");
  await ledgerInsertMany(ctx, { kind: "trade", records: [buy("000001")] });
  const get = async () => (await journalEntry(ctx, {}, signal)).rows[0];
  write(2, { rows: [["000001", 0, 5, 5, true, false, 5.5, false, false, 0]] });
  const partial = await get();
  assert.deepEqual([partial.prev_pct, partial.prev_5d_pct, partial.prev_mood], [10, null, "warm"]);
  assert.match(partial.gap!, /五个连续/);
  write(4, { rows: [["000001", 0, 5, 5, true, false, 5.5, false, false, 0]] });
  const halted = await get();
  assert.deepEqual([halted.prev_mood, halted.prev_pct, halted.prev_zt, halted.prev_lb], ["warm", null, null, null]);
  write(4, { rows: [["000001", 5, 5, 5, false, false, 5.5, false, false, 2]] });
  const wrongBoard = await get();
  assert.deepEqual([wrongBoard.prev_pct, wrongBoard.prev_zt, wrongBoard.prev_zb, wrongBoard.prev_lb], [0, null, null, null]);
  write(4, { market: { market_mood: "hot", emotion_index: 13, zt_count: 0, zb_rate: null } });
  write(5, { rows: [["000001", 8.2, 8, 12, false, true, null, false, false, 0]] });
  const dubious = await get();
  assert.deepEqual([dubious.prev_mood, dubious.prev_emotion_index, dubious.prev_zt_count, dubious.prev_zb_rate], [null, null, 0, null]);
  assert.deepEqual([dubious.first_prev_close, dubious.first_open, dubious.first_limit_up], [8, 8.2, null]);
  write(5, { gap_before: true });
  assert.equal((await get()).prev_date, null);
  write(5, { prev_date: dates[3] });
  assert.equal((await get()).prev_date, null);
  write(5);
  fs.writeFileSync(file(4), fs.readFileSync(file(3)));
  const stale = await get();
  assert.deepEqual([stale.prev_date, stale.prev_pct, stale.first_open], [null, null, 8.0123]);
  meta({ deriving: { since: dates[5] } });
  assert.equal((await get()).first_open, null);
});

test("成交记的是北交所老代码，面板里一律是现在的代码，照样对得上那一行；两种代码记的算同一轮", async t => {
  const { user, write } = fixture(t), ctx = user("a");
  write(4, { rows: [["920932", 10, 10, 13, false, false, 13, true, false, 1, 900, true]] });
  write(5, { rows: [["920932", 13.5, 13, 14, false, false, 16.9, false, false, 0, 901, true]] });
  await ledgerInsertMany(ctx, { kind: "trade", records: [buy("831832", dates[5], 13.6), buy("920932", dates[5], 13.7)] });
  const { rows } = await journalEntry(ctx, {}, signal);
  assert.deepEqual(rows.map(r => [r.prev_pct, r.prev_lb, r.prev_zt, r.first_open, r.first_prev_close, r.first_limit_up]), [[30, 1, true, 13.5, 13, 16.9]]);
});

test("首日任一买入分笔与涨停价冲突时，仍保留开盘与前收，但不误标涨停价成交", async t => {
  const { user } = fixture(t), ctx = user("a");
  await ledgerInsertMany(ctx, { kind: "trade", records: [buy("000001", dates[5], 8.8), buy("000001", dates[5], 8.82)] });
  const one = (await journalEntry(ctx, {}, signal)).rows[0];
  assert.deepEqual([one.first_limit_up, one.first_prev_close, one.first_open], [null, 8, 8.0123]);
  assert.match(one.gap!, /无可靠涨停价/);
});

test("仅真实买入有入场日。期初、补记及未来的成交不匹配，面板不可用给原因，取消后停止", async t => {
  const { user } = fixture(t), ctx = user("a");
  await ledgerInsertMany(ctx, { kind: "trade", records: [{ ...buy("000001"), type: "opening" }, buy("600000", "2099-01-05")] });
  await ledgerUpsert(ctx, { kind: "journal_tag", record: { symbol: "000002", date: dates[5], pnl_pct: 3 } });
  const none = await journalEntry(ctx, {}, signal);
  assert.ok(!none.available && /期初持仓和补记/.test(none.reason));
  await ledgerInsertMany(ctx, { kind: "trade", records: [buy("600036")] });
  fs.rmSync(path.join(ctx.dataRoot, "tactics"), { recursive: true });
  const missing = await journalEntry(ctx, {}, signal);
  assert.ok(!missing.available && /日线暂未就绪/.test(missing.reason));
  await assert.rejects(journalEntry(ctx, {}, AbortSignal.abort()), { name: "AbortError" });
});

test("同一天超过 500 轮也一起匹配，不从中间截断某个入场日", async t => {
  const { user } = fixture(t), ctx = user("a");
  const records = Array.from({ length: 501 }, (_, i) => buy(String(600000 + i)));
  await ledgerInsertMany(ctx, { kind: "trade", records });
  const result = await journalEntry(ctx, {}, signal);
  assert.equal(result.rows.length, records.length);
  assert.equal(new Set(result.rows.map(r => r.key)).size, records.length);
  assert.ok(result.rows.every(r => r.prev_date === dates[4]));
});

test("撤回模式重做后，2.23.0 写过 mode_id 的交易标注照样合契约（读得进、改得了），乱写的编号照样拒", () => {
  const tag = { symbol: "600000", date: "2025-03-10", playbook: undefined, mode_id: "a1b2c3d4-0000-8000-a000-000000000000" };
  delete (tag as { playbook?: unknown }).playbook;
  assert.equal(checkRecord("journal_tag", tag), null);
  assert.match(checkRecord("journal_tag", { ...tag, mode_id: "不是编号" }) ?? "", /\S/);
});
