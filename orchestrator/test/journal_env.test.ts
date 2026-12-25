/**
 * 交易日志:入场那天的情绪和板位(environment.ts)。读造出来的战法日线面板,不联网;期望值全部手算。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { boardOf, journalEnvironment } from "../src/finance/journal/environment.ts";
import type { ZtStock } from "../src/finance/review_tiers.ts";
import { ledgerInsertMany, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { listViews } from "../src/views.ts";

const sig = new AbortController().signal;
const NONE = { boards: null, first_seal: null, broken_times: null, industry: null };
const COLS = ["code", "o", "pc", "c", "halt", "nolimit", "up", "zt", "zb", "lb", "ld", "ld_approx"];
/** 参考价 10、涨停价 11 的一行 */
const stock = (code: string, kind: "zt" | "zb" | "none" | "halt", lb: number | null = 0) =>
  [code, 10, 10, kind === "zt" ? 11 : 10.2, kind === "halt", false, 11, kind === "zt", kind === "zb", lb, 200, true];

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "journal-env-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const panel = path.join(root, "tactics", "panel"), pools = path.join(root, "shortline", "day-pools");
  fs.mkdirSync(path.join(root, "ledger"), { recursive: true });
  const ctx: ServiceContext = { dataRoot: root, repoRoot: root, node: process.execPath, python: "no-network-or-process" };
  const info: Record<string, { sha256: string }> = {};
  let last: string | null = null;
  const meta = (patch = {}) => fs.writeFileSync(path.join(panel, "meta.json"), JSON.stringify({ day_info: info, ...patch }));
  const write = (date: string, m: Record<string, unknown>, rows: unknown[]) => {
    fs.mkdirSync(path.join(panel, date.slice(0, 4)), { recursive: true });
    const bytes = gzipSync(JSON.stringify({ date, prev_date: last, chain_index: Object.keys(info).length, derived: true, market: m, cols: COLS, rows }));
    fs.writeFileSync(path.join(panel, date.slice(0, 4), `${date}.json.gz`), bytes);
    info[date] = { sha256: createHash("sha256").update(bytes).digest("hex") };
    last = date;
    meta();
  };
  const pool = (date: string, endpoint: string, rows: unknown[], patch = {}) => {
    const d8 = date.replaceAll("-", "");
    fs.mkdirSync(path.join(pools, d8.slice(0, 4)), { recursive: true });
    fs.writeFileSync(path.join(pools, d8.slice(0, 4), `${d8}-${endpoint}.json`), JSON.stringify({ version: 2, endpoint, date: d8, source: "em_push2ex", pool: rows, ...patch }));
  };
  return { ctx, write, meta, pool };
}
const round = (symbol: string, buy: string, sell: string | null, bp: number, sp: number) => [
  { symbol, type: "buy", date: buy, shares: 100, price: bp, fee: 0 },
  ...(sell ? [{ symbol, type: "sell", date: sell, shares: 100, price: sp, fee: 0 }] : []),
];

test("当时板位:封着的按连板数,碰过没封住是炸板,都没有是没碰涨停;停牌、连板数不全的说不清,不当没碰涨停", () => {
  const q = (zt: boolean | null, zb: boolean | null, lb: number | null) => ({ o: 10, pc: 10, up: 11, c: 11, zt, zb, lb });
  const d = (extra: Partial<ZtStock>): ZtStock => ({ symbol: "600519", name: "", industry: "白酒", boards: 9, first_seal: "09:30:00", broken_times: 1, ...extra });
  assert.deepEqual(boardOf(q(true, false, 1), d({})), { board: "首板", boards: 1, first_seal: "09:30:00", broken_times: 1, industry: "白酒" });
  // 板数以收盘数据为准,名单只补首封、炸板次数、行业;没存过名单就不写
  assert.deepEqual(boardOf(q(true, false, 2)), { board: "2板", ...NONE, boards: 2 });
  assert.deepEqual(boardOf(q(true, false, 5), d({ industry: "未分类" })), { board: "3板及以上", boards: 5, first_seal: "09:30:00", broken_times: 1, industry: null });
  assert.deepEqual(boardOf(q(false, true, 0), d({ broken_times: 3 })), { board: "炸板", ...NONE, broken_times: 3, industry: "白酒" });
  assert.deepEqual(boardOf(q(false, false, 0), d({})), { board: "没碰涨停", ...NONE });
  for (const x of [null, q(null, null, null), q(false, null, 0), q(true, false, null)]) assert.deepEqual(boardOf(x, d({})), { board: "没取到", ...NONE });
});

/**
 * 每笔 100 股、费用 0:
 *   03-04 高潮 85 分  A 600519 首板 +10% / +100 · B 000001 炸板 −5% / −50
 *   03-05 冰点 12.5   C 300750 3 板 −5% / −100 · H 601318 从期初持仓记起
 *   03-06 中性 48.5   D 600000 2 板 +8% / +80
 *   03-07 档位和分数对不上 → 情绪没取到   E 600036 没碰涨停 +3% / +30
 *   03-10 面板缺这天  I 000002 补记 −2% ；03-03 早于面板起点 F 600900 +5% / +50 ；03-12 面板还没到 G 601012 没卖
 */
test("按入场那天分组:情绪五档、板位;面板以前、缺档、还没更新、期初持仓各自说清", async (t) => {
  assert.ok(listViews().some((v) => v.id === "journal_env"));
  const { ctx, write, meta, pool } = fixture(t);
  write("2025-03-04", { market_mood: "hot", emotion_index: 85, zt_premium: 3.2 }, [stock("600519", "zt", 1), stock("000001", "zb")]);
  write("2025-03-05", { market_mood: "ice", emotion_index: 12.5, zt_premium: -2.4 }, [stock("300750", "zt", 3), stock("601318", "none")]);
  write("2025-03-06", { market_mood: "neutral", emotion_index: 48.5, zt_premium: 0 }, [stock("600000", "zt", 2)]);
  write("2025-03-07", { market_mood: "hot", emotion_index: 13, zt_premium: null }, [stock("600036", "none")]);
  write("2025-03-11", { market_mood: "warm", emotion_index: 70 }, [stock("600036", "none")]);
  pool("2025-03-04", "getTopicZTPool", [{ c: "600519", n: "甲", lbc: 1, fbt: 93000, zbc: 1, hybk: "白酒" }]);
  pool("2025-03-04", "getTopicZBPool", [{ c: "000001", n: "乙", zbc: 3, hybk: "银行" }]);
  // 文件里写的日期和文件名对不上:不用
  pool("2025-03-05", "getTopicZTPool", [{ c: "300750", n: "丙", lbc: 3, fbt: 93000, zbc: 0, hybk: "电池" }], { date: "20250306" });
  await ledgerInsertMany(ctx, { kind: "trade", records: [
    ...round("600519", "2025-03-04", "2025-03-05", 10, 11), ...round("000001", "2025-03-04", "2025-03-05", 10, 9.5),
    ...round("300750", "2025-03-05", "2025-03-06", 20, 19), ...round("600000", "2025-03-06", "2025-03-07", 10, 10.8),
    ...round("600036", "2025-03-07", "2025-03-10", 10, 10.3), ...round("600900", "2025-03-03", "2025-03-04", 10, 10.5),
    ...round("601012", "2025-03-12", null, 10, 0),
    { symbol: "601318", type: "opening", date: "2025-03-05", shares: 100, price: 10, fee: 0 }, { symbol: "601318", type: "sell", date: "2025-03-06", shares: 100, price: 12, fee: 0 },
  ] });
  await ledgerUpsert(ctx, { kind: "journal_tag", record: { symbol: "000002", date: "2025-03-10", pnl_pct: -2 } });

  const r = await journalEnvironment(ctx, {}, sig);
  assert.ok(r.available, JSON.stringify(r));
  const pick = (g: { key: string; count: number; scored: number; money_scored: number; net_pnl: number | null; win_rate: number | null; avg: number | null; best: number | null; worst: number | null }) =>
    [g.key, g.count, g.scored, g.money_scored, g.net_pnl, g.win_rate, g.avg, g.best, g.worst];
  assert.deepEqual(r.by_mood.map(pick), [
    ["高潮", 2, 2, 2, 50, 0.5, 2.5, 10, -5],
    ["中性", 1, 1, 1, 80, 1, 8, 8, 8],
    ["冰点", 1, 1, 1, -100, 0, -5, -5, -5],
    ["没取到", 3, 3, 2, 80, 0.667, 2, 5, -2],
  ]);
  assert.deepEqual(r.by_board.map(pick), [
    ["首板", 1, 1, 1, 100, 1, 10, 10, 10],
    ["2板", 1, 1, 1, 80, 1, 8, 8, 8],
    ["3板及以上", 1, 1, 1, -100, 0, -5, -5, -5],
    ["炸板", 1, 1, 1, -50, 0, -5, -5, -5],
    ["没碰涨停", 1, 1, 1, 30, 1, 3, 3, 3],
    ["没取到", 2, 2, 1, 50, 0.5, 1.5, 5, -2],
  ]);
  assert.equal(new Set(r.rows.map((x) => x.key)).size, 9);
  const at = (date: string, i = 0) => { const { key: _, ...rest } = r.rows.filter((x) => x.date === date)[i]!; return rest; };
  const both = [at("2025-03-04"), at("2025-03-04", 1)];
  assert.deepEqual(both.find((x) => x.board === "首板"), { date: "2025-03-04", mood: "高潮", score: 85, money_effect: 3.2, board: "首板", boards: 1, first_seal: "09:30:00", broken_times: 1, industry: "白酒", why: null });
  assert.deepEqual(both.find((x) => x.board === "炸板"), { date: "2025-03-04", mood: "高潮", score: 85, money_effect: 3.2, board: "炸板", boards: null, first_seal: null, broken_times: 3, industry: "银行", why: null });
  // 没存过(或对不上)那天的名单:板数照给,首封和行业不写
  const held = [at("2025-03-05"), at("2025-03-05", 1)];
  assert.deepEqual(held.find((x) => x.why === null), { date: "2025-03-05", mood: "冰点", score: 12.5, money_effect: -2.4, board: "3板及以上", ...NONE, boards: 3, why: null });
  assert.deepEqual(held.find((x) => x.why === "opening"), { date: "2025-03-05", mood: null, score: null, money_effect: null, board: null, ...NONE, why: "opening" });
  assert.deepEqual(at("2025-03-06").money_effect, 0, "正好是 0 照写,不当缺数");
  assert.deepEqual(at("2025-03-07"), { date: "2025-03-07", mood: "没取到", score: null, money_effect: null, board: "没碰涨停", ...NONE, why: null });
  assert.deepEqual(at("2025-03-12"), { date: "2025-03-12", mood: null, score: null, money_effect: null, board: null, ...NONE, why: "pending" });
  assert.deepEqual(r.gaps, [
    "1 笔的入场日还没有收盘数据（每个交易日 17:30 更新），更新后自动补上",
    "1 笔从期初持仓记起，不知道真实买入日，不分情绪和板位",
    "1 笔在 2025-03-04 之前买入，全市场收盘数据从那天才有，更早的分不出来",
    "1 天没有收盘数据（不是交易日，或那天的数据缺了）：2025-03-10",
    "1 天的情绪没算出来，只分了板位：2025-03-07",
  ]);

  // 面板从 03-06 起正在重算:那以后的先不分,不拿旧口径凑
  meta({ deriving: { since: "2025-03-06" } });
  const redo = await journalEnvironment(ctx, {}, sig);
  assert.ok(redo.available);
  assert.deepEqual(redo.rows.filter((x) => x.why === "pending").map((x) => x.date), ["2025-03-12", "2025-03-10", "2025-03-07", "2025-03-06"]);
  await assert.rejects(journalEnvironment(ctx, {}, AbortSignal.abort()), { name: "AbortError" });
});

test("没有交易记录、收盘数据还没准备好:不可用并说明", async (t) => {
  const { ctx, write } = fixture(t);
  assert.deepEqual(await journalEnvironment(ctx, {}, sig), { available: false, reason: "还没有交易记录" });
  await ledgerInsertMany(ctx, { kind: "trade", records: round("600519", "2025-03-04", null, 10, 0) });
  assert.deepEqual(await journalEnvironment(ctx, {}, sig), { available: false, reason: "全市场收盘数据还没准备好，情绪和板位暂时分不出来" });
  write("2025-03-04", { market_mood: "cold", emotion_index: 20 }, [stock("600519", "halt")]);
  const r = await journalEnvironment(ctx, {}, sig);
  assert.ok(r.available);
  assert.deepEqual([r.rows[0]!.mood, r.rows[0]!.board], ["低迷", "没取到"], "那天停牌:情绪照给,板位说不清");
});
