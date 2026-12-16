/**
 * AI 复盘 / 周报的数据指纹(src/finance/shortline/review_fingerprint.ts):生成时记下每个取数单元用到的证据摘要,
 * 查看时只拿现在的快照比。快照用 writeSnapshot 写(取到的时刻是现在),指纹的时刻按快照的时刻往前后挪。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { dataChanges, printOf, type DataPrint, type EvidencePick, type PrintStatus, type Row } from "../src/finance/shortline/review_fingerprint.ts";
import { snapshotKey, writeSnapshot } from "../src/snapshot.ts";

const DATE = "2026-10-09";
const D8 = "2026-10-08";
const MIN = 60_000;
const DAY = 86_400_000;
const roots: string[] = [];
const root = () => { const r = fs.mkdtempSync(path.join(os.tmpdir(), "va-fp-")); roots.push(r); return r; };
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });

interface Ev extends Row { id: string; note?: string; fetched_at?: string; raw_ref?: string }
let seq = 0;
const ev = (field: string, value: unknown, extra: Partial<Ev> = {}): Ev => ({ id: `ev-${(seq++).toString(16).padStart(12, "0")}`, field, value, period: DATE, ...extra });

interface Unit { name: string; endpoint: string; args: Record<string, unknown>; day?: string; unit?: string; pick?: Partial<EvidencePick> }
const EMOTION: Unit = { name: "情绪四项", endpoint: "cn_shortline_emotion", args: { date: DATE } };
const LADDER: Unit = { name: "连板天梯", endpoint: "cn_shortline_board_ladder", args: { date: DATE }, pick: { cap: { fields: ["ladder_fell", "ladder_fell_ret"], head: 15 } } };
const DRAGON: Unit = { name: "龙虎榜", endpoint: "em_daily_dragon_tiger", args: { trade_date: DATE }, unit: "条", pick: { cap: { head: 12, tail: 8 } } };
const MARGIN: Unit = { name: "两融余额", endpoint: "em_market_margin", args: { days: 10 } };
const SERIES = (d: string): Unit => ({ name: "近 10 个交易日的情绪读数", endpoint: "cn_shortline_daily", args: { date: d }, day: d, pick: { keep: ["limit_up_count", "broken_rate"], fill: d } });
const DAILY = (d: string): Unit => ({ name: "每日情绪读数", endpoint: "cn_shortline_daily", args: { date: d }, day: d, pick: { upto: d } });
const THEMES = (d: string): Unit => ({ name: "题材", endpoint: "cn_shortline_themes", args: { date: d }, day: d, unit: "个题材", pick: { upto: d, cap: { head: 6, tail: 2 } } });

/** 写一份这个单元现在的快照,返回它取到的时刻 */
function snap(dataRoot: string, u: Unit, status: PrintStatus, evidence: Ev[]): number {
  const s = writeSnapshot(dataRoot, snapshotKey(u.endpoint, "", u.args), { endpoint: u.endpoint, symbol: "" },
    { envelope: { status, evidence }, exit_code: status === "partial" ? 2 : 0, fetched_at: "" }, () => true);
  return Date.parse(s!.fetched_at);
}
/** 生成时记下的指纹:at 是那时用的那份数据取到的时刻 */
const print = (u: Unit, status: PrintStatus, at: number, rows: Ev[]): DataPrint => printOf(
  { name: u.name, endpoint: u.endpoint, args: u.args, day: u.day ?? DATE, status, fetched_at: new Date(at).toISOString(), ...(u.unit ? { unit: u.unit } : {}) },
  rows, { upto: u.day ?? DATE, ...u.pick },
);
const DAILY_OPTS = { date: DATE, dayed: false };
const records = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ev("dragon_tiger_market_net_buy", 100 - from - i, { unit: "万元", record_key: `6000${from + i}|x` }));

test("指纹只记摘要和条数:不存证据原文;按挑法算用到几条;能数记录的记记录数;涨停只数只认那一天、不带 key 的", () => {
  const rows = [
    ev("limit_up_count", 69, { unit: "只" }),
    ev("limit_up_count", 57, { unit: "只", period: D8 }),
    ev("limit_up_count", 3, { record_key: "固态电池" }),
    ev("broken_rate", 0.2, { note: "炸板 ÷ (涨停 + 炸板)" }),
    ev("broken_rate", 0.1, { period: "2026-10-12" }),
  ];
  const p = print(EMOTION, "ok", Date.parse("2026-10-09T09:30:00Z"), rows);
  assert.deepEqual(Object.keys(p).sort(), ["args", "day", "endpoint", "fetched_at", "hash", "lu", "n", "name", "pick", "status"]);
  assert.deepEqual([p.n, p.lu, p.status, p.day, p.fetched_at], [4, 69, "ok", DATE, "2026-10-09T09:30:00.000Z"], "复盘日之后的那条不算用到");
  assert.match(p.hash, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(p).includes("固态电池") && !JSON.stringify(p).includes("炸板"), "不存证据原文");
  // 证据编号、取到的时刻、原始文件名、说明文字变了不算变;值变了才变
  const same = rows.map((e, i) => ({ ...e, id: `ev-${"f".repeat(11)}${i}`, fetched_at: "2026-10-10T00:00:00+08:00", raw_ref: "raw/y.json", note: "换了说法" }));
  assert.equal(print(EMOTION, "ok", 0, same).hash, p.hash);
  assert.notEqual(print(EMOTION, "ok", 0, rows.map((e) => (e.field === "broken_rate" ? { ...e, value: 0.21 } : e))).hash, p.hash);
  // 截取:龙虎榜 25 条只用前 12 后 8,记录数记截取前的
  const d = print(DRAGON, "ok", 0, [ev("dragon_tiger_market_count", 25), ...records(25)]);
  assert.deepEqual([d.n, d.items, d.unit, d.lu], [21, 25, "条", undefined]);
  assert.deepEqual(d.pick, { cap: { head: 12, tail: 8 }, upto: DATE });
  assert.equal(print(DRAGON, "failed", 0, []).n, 0);
});

test("没变不提示;没快照的跳过;旧版没指纹不提示", () => {
  const r = root();
  const rows = [ev("limit_up_count", 69, { unit: "只" }), ev("broken_rate", 0.2)];
  // 新快照里编号、取到的时刻变了,值没变
  const at = snap(r, EMOTION, "ok", rows.map((e) => ({ ...e, id: `${e.id.slice(0, -1)}f`, fetched_at: "x" })));
  const p = print(EMOTION, "ok", at - MIN, rows);
  assert.deepEqual(dataChanges(r, [p], DAILY_OPTS), []);
  assert.deepEqual(dataChanges(r, [p, print(DRAGON, "partial", at - MIN, records(3))], DAILY_OPTS), [], "龙虎榜生成时不完整,但还没有新快照:跳过,不算变了");
  for (const old of [undefined, null, [], "坏的", [{ name: "x" }]]) assert.deepEqual(dataChanges(r, old, DAILY_OPTS), [], JSON.stringify(old));
});

test("证据值变了:更新过,能数记录的说多了几条;快照不比生成时用的那份新的不算", () => {
  const r = root();
  const at = snap(r, DRAGON, "ok", records(23));
  assert.deepEqual(dataChanges(r, [print(DRAGON, "ok", at - MIN, records(20))], DAILY_OPTS), [{ name: "龙虎榜", what: "updated", more: 3, unit: "条" }]);
  assert.deepEqual(dataChanges(r, [print(DRAGON, "ok", at - MIN, records(25))], DAILY_OPTS), [{ name: "龙虎榜", what: "updated", more: -2, unit: "条" }]);
  assert.deepEqual(dataChanges(r, [print(DRAGON, "ok", at, records(20))], DAILY_OPTS), [], "就是生成时用的那份");
  assert.deepEqual(dataChanges(r, [print(DRAGON, "ok", at + MIN, records(20))], DAILY_OPTS), [], "生成时现取、没存成快照:磁盘上更早的那份不算后来更新");
  // 记录数没变、只是值变了:说更新过,不说条数
  const r2 = root();
  const at2 = snap(r2, DRAGON, "ok", records(5).map((e, i) => (i === 0 ? { ...e, value: 1 } : e)));
  assert.deepEqual(dataChanges(r2, [print(DRAGON, "ok", at2 - MIN, records(5))], DAILY_OPTS), [{ name: "龙虎榜", what: "updated" }]);
});

test("生成时不完整、现在完整:补全了;生成时没取到、现在有了:现在取到了;现在反倒不完整或挑不出证据:不提示", () => {
  const rows = [ev("dragon_tiger_market_count", 35)];
  const r = root();
  const at = snap(r, DRAGON, "ok", rows);
  assert.deepEqual(dataChanges(r, [print(DRAGON, "partial", at - MIN, rows)], DAILY_OPTS), [{ name: "龙虎榜", what: "filled" }], "值一样也算:当时标着不完整");
  assert.deepEqual(dataChanges(r, [print(DRAGON, "failed", at - MIN, [])], DAILY_OPTS), [{ name: "龙虎榜", what: "appeared" }]);
  const r2 = root();
  const at2 = snap(r2, DRAGON, "partial", [ev("dragon_tiger_market_count", 30)]);
  assert.deepEqual(dataChanges(r2, [print(DRAGON, "ok", at2 - MIN, rows)], DAILY_OPTS), [], "当时完整、现在反倒不完整");
  const r3 = root();
  const at3 = snap(r3, DRAGON, "ok", [ev("dragon_tiger_market_count", 30, { period: "2026-10-12" })]);
  assert.deepEqual(dataChanges(r3, [print(DRAGON, "ok", at3 - MIN, rows)], DAILY_OPTS), [], "现在的快照里挑不出复盘日以前的证据");
  const r4 = root();
  const at4 = snap(r4, DRAGON, "failed", rows);
  assert.deepEqual(dataChanges(r4, [print(DRAGON, "partial", at4 - MIN, rows)], DAILY_OPTS), []);
});

test("涨停只数变了的几份并成一句「涨停池」,说多了几只;不是复盘日那天的照名字说", () => {
  const r = root();
  const emo = (lu: number, br: number) => [ev("limit_up_count", lu, { unit: "只" }), ev("limit_up_count", 57, { unit: "只", period: D8 }), ev("broken_rate", br)];
  const ladder = (lu: number) => [ev("limit_up_count", lu, { unit: "只" }), ev("ladder_highest", 4, { unit: "板" })];
  // 近 10 日读数逐天一份,证据不写日期(按那天算)
  const series = (lu: number) => [ev("limit_up_count", lu, { unit: "只", period: undefined })];
  const t1 = snap(r, EMOTION, "ok", emo(69, 0.18));
  const t2 = snap(r, LADDER, "ok", ladder(69));
  const t3 = snap(r, SERIES(D8), "ok", series(58));
  const t4 = snap(r, SERIES(DATE), "ok", series(69));
  const prints = [
    print(EMOTION, "partial", t1 - MIN, emo(66, 0.2)), print(SERIES(D8), "ok", t3 - MIN, series(57)), print(SERIES(DATE), "ok", t4 - MIN, series(66)),
    print(LADDER, "ok", t2 - MIN, ladder(66)),
  ];
  assert.equal(prints[1]!.lu, 57, "没写日期的按那天算");
  assert.deepEqual(dataChanges(r, prints, DAILY_OPTS), [
    { name: "涨停池", what: "filled", more: 3, unit: "只" },
    { name: "近 10 个交易日的情绪读数", what: "updated" },
  ]);
  // 涨停反倒少了:说更新过、少了几只
  const r2 = root();
  const at = snap(r2, EMOTION, "ok", emo(64, 0.2));
  assert.deepEqual(dataChanges(r2, [print(EMOTION, "ok", at - MIN, emo(66, 0.2))], DAILY_OPTS), [{ name: "涨停池", what: "updated", more: -2, unit: "只" }]);
});

test("不按日期取的查询(近 10 天两融):换了一天的快照是另一段数据,只和同一天取的比", () => {
  const r = root();
  const before = [ev("market_financing_net_buy", 1, { period: D8, record_key: `margin|${D8}` })];
  const after = [ev("market_financing_net_buy", 2, { period: DATE, record_key: `margin|${DATE}` }), ...before];
  const at = snap(r, MARGIN, "ok", after);
  assert.deepEqual(dataChanges(r, [print(MARGIN, "ok", at - 2 * DAY, before)], DAILY_OPTS), []);
  assert.deepEqual(dataChanges(r, [print(MARGIN, "ok", at - 1, before)], DAILY_OPTS), [{ name: "两融余额", what: "updated" }]);
  // 带日期的查询隔天比照样算
  const r2 = root();
  const at2 = snap(r2, DRAGON, "ok", records(4));
  assert.deepEqual(dataChanges(r2, [print(DRAGON, "ok", at2 - 2 * DAY, records(3))], DAILY_OPTS), [{ name: "龙虎榜", what: "updated", more: 1, unit: "条" }]);
});

test("周报:涨停池按天说;同名的几天并成一句、写明是哪几天,条数加起来", () => {
  const r = root();
  const daily = (d: string, lu: number) => [ev("limit_up_count", lu, { unit: "只", period: d }), ev("broken_rate", 0.3, { period: d })];
  const themes = (d: string, n: number) => Array.from({ length: n }, (_, i) => ev("topic_limit_up", n - i, { unit: "只", period: d, record_key: `题材${i}` }));
  const t1 = snap(r, DAILY(DATE), "ok", daily(DATE, 83));
  const t2 = snap(r, DAILY(D8), "ok", daily(D8, 50));
  const t3 = snap(r, THEMES(D8), "ok", themes(D8, 10));
  const t4 = snap(r, THEMES(DATE), "ok", themes(DATE, 5));
  const prints = [
    print(DAILY(D8), "ok", t2 - MIN, daily(D8, 50)), print(DAILY(DATE), "partial", t1 - MIN, daily(DATE, 80)),
    print(THEMES(D8), "ok", t3 - MIN, themes(D8, 9)), print(THEMES(DATE), "ok", t4 - MIN, themes(DATE, 3)),
  ];
  assert.deepEqual(dataChanges(r, prints, { date: DATE, dayed: true }), [
    { name: "10-09 的涨停池", what: "filled", more: 3, unit: "只" },
    { name: "10-08、10-09 的题材", what: "updated", more: 3, unit: "个题材" },
  ]);
});
