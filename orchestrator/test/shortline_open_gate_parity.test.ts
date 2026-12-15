/**
 * 开仓管理读数：盯盘这边（open_gate.ts 的 gateRead）和回测那边（backtest/tactics/gate.py 的 evaluate）是同一套口径。
 * 两边各读同一份夹具 backtest/tests/fixtures/open_gate_parity.json：同一组读数必须算出同样的情绪指数、五档、多空日、开仓打分、风险档和每条绝对规则命没命中。
 * 回测那边的对应测试是 backtest/tests/test_open_gate_parity.py。改公式或默认值要两边一起改。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GATE_STATEMENT, READING_LABELS, gateRead, round1, ruleText, type GateReadings } from "../src/finance/shortline/open_gate.ts";
import { DEFAULT_WATCH_CONFIG } from "../src/finance/shortline/watch_config.ts";

interface Expect {
  emotion_index: number | null; tier: string | null; tier_label: string | null; emotion_items: [string, number | null][];
  day: string | null; day_label: string | null; met: number; unknown: number; criteria: [string, boolean | null][];
  open_score: number | null; score_items: [string, number | null][]; rules: [string, boolean | null][]; blocked: boolean; risk: string | null; risk_label: string | null;
}
interface Item { ind: string; lo: number; hi: number; weight: number }
interface Rule { ind: string; op: string; value: number | boolean }
interface Doc {
  tiers: string[]; statement: string;
  default: { emotion: { items: Item[]; tiers: number[] }; long_short: { criteria: Rule[]; long_min: number; short_max: number }; score: { items: Item[] }; rules: Rule[]; risk: { low_min: number; high_max: number } };
  cases: { name: string; readings: GateReadings; expect: Expect }[];
}
const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../backtest/tests/fixtures/open_gate_parity.json");
const DOC = JSON.parse(fs.readFileSync(FIXTURE, "utf8")) as Doc;
const CFG = DEFAULT_WATCH_CONFIG.gate;
const GATE_PY = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../backtest/tactics/gate.py"), "utf8");
/** 从 gate.py 源码里读出 `NAME = { "k": "v", ... }` 这样的字典字面量（只含字符串键值） */
function pyDict(name: string): Record<string, string> {
  const m = GATE_PY.match(new RegExp(`^${name} = \\{([\\s\\S]*?)^\\}`, "m"));
  assert.ok(m, `gate.py 里没找到 ${name}`);
  return Object.fromEntries([...m[1]!.matchAll(/"([a-z0-9_]+)":\s*"([^"]*)"/g)].map((x) => [x[1]!, x[2]!]));
}
/** 照 gate.py 的 _rule_text 拼规则文字（% 和空单位紧跟数字，其余隔空格；is 规则写「：是 / 否」） */
function pyRuleText(r: Rule, labels: Record<string, string>, units: Record<string, string>): string {
  const label = labels[r.ind] ?? r.ind;
  if (r.op === "is") return `${label}：${r.value ? "是" : "否"}`;
  const unit = units[r.ind] ?? "";
  return `${label} ${({ ">=": "≥", "<=": "≤" } as Record<string, string>)[r.op] ?? r.op} ${r.value}${unit === "%" || unit === "" ? unit : ` ${unit}`}`;
}

test("开仓读数的默认配置和回测那边逐项相同：打分项、锚点、权重、五档、多空判据、绝对规则、风险档", () => {
  const items = (rec: Record<string, { weight: number; lo: number; hi: number }>) => Object.entries(rec).map(([ind, d]) => ({ ind, lo: d.lo, hi: d.hi, weight: d.weight }));
  const rules = (list: Rule[]) => list.map((r) => ({ ind: r.ind, op: r.op, value: typeof r.value === "boolean" ? (r.value ? 1 : 0) : r.value }));
  assert.deepEqual(items(CFG.items), DOC.default.emotion.items);
  assert.deepEqual(CFG.bands, DOC.default.emotion.tiers);
  assert.deepEqual(CFG.criteria, rules(DOC.default.long_short.criteria));
  assert.deepEqual([CFG.long_min, CFG.short_max], [DOC.default.long_short.long_min, DOC.default.long_short.short_max]);
  assert.deepEqual(items(CFG.score_items), DOC.default.score.items);
  assert.deepEqual(CFG.rules, rules(DOC.default.rules));
  assert.deepEqual([CFG.risk_low_min, CFG.risk_high_max], [DOC.default.risk.low_min, DOC.default.risk.high_max]);
  assert.equal(GATE_STATEMENT, DOC.statement);
  assert.equal(DOC.tiers.length, CFG.band_labels.length);
});

test("读数名称、单位和规则文字和回测那边逐字相同：每个读数、多空判据、绝对规则都带单位", () => {
  const labels = pyDict("LABELS"), units = pyDict("UNITS");
  assert.deepEqual(Object.keys(units).sort(), Object.keys(labels).sort(), "gate.py 的 LABELS 和 UNITS 要一一对应");
  assert.deepEqual(Object.fromEntries(Object.entries(READING_LABELS).map(([k, [l]]) => [k, l])), labels, "读数名称");
  assert.deepEqual(Object.fromEntries(Object.entries(READING_LABELS).map(([k, [, u]]) => [k, u])), units, "读数单位");
  const bool = (r: Rule) => ({ ind: r.ind, op: r.op, value: typeof r.value === "boolean" ? (r.value ? 1 : 0) : r.value });
  for (const r of [...DOC.default.long_short.criteria, ...DOC.default.rules]) assert.equal(ruleText(bool(r)), pyRuleText(r, labels, units), `${r.ind} 的规则文字`);
  // 盯盘读数里每条判据、规则、打分项都带单位，规则文字就是上面那份
  const read = gateRead({ zt_count: 40, zb_rate: 30, promote_rate: 20, zt_premium: 1, up_ratio: 55, dt_count: 3, sh_index_pct: 0.4, main_zt_count: 5, main_dt_count: 2, leader_dt_count: 0, prev_top_dt: false, sh_ma20_dist: 1 }, CFG);
  assert.deepEqual(read.day.criteria.map((c) => [c.id, c.unit, c.label]), DOC.default.long_short.criteria.map((r) => [r.ind, units[r.ind], pyRuleText(r, labels, units)]));
  assert.deepEqual(read.rules.map((c) => [c.id, c.unit, c.label]), DOC.default.rules.map((r) => [r.ind, units[r.ind], pyRuleText(r, labels, units)]));
  assert.deepEqual([...read.items, ...read.open.items].map((i) => i.unit), [...DOC.default.emotion.items, ...DOC.default.score.items].map((i) => units[i.ind]));
  assert.deepEqual(read.rules.map((r) => r.label), ["主线题材跌停家数 ≥ 2 家", "龙头跌停只数 ≥ 2 只", "昨日最高板今日跌停：是"]);
  assert.ok(read.day.criteria.some((c) => c.label === "炸板率 ≤ 35%"));
  assert.equal(read.blocked_text, "绝对规则触发：主线题材跌停家数 ≥ 2 家");
});

test("同一组读数，盯盘和回测算出同样的情绪指数、五档、多空日、开仓打分、风险档和绝对规则", () => {
  assert.ok(DOC.cases.length >= 12);
  for (const c of DOC.cases) {
    const r = gateRead(c.readings, CFG), w = c.expect;
    assert.equal(r.score, w.emotion_index, `${c.name}：情绪指数`);
    assert.deepEqual([r.band === null ? null : DOC.tiers[r.band - 1], r.band_label], [w.tier, w.tier_label], `${c.name}：五档`);
    assert.deepEqual(r.items.map((i) => [i.id, i.score]), w.emotion_items, `${c.name}：情绪指数打分明细`);
    assert.deepEqual([r.day.verdict, r.day.label, r.day.met, r.day.unknown], [w.day, w.day_label, w.met, w.unknown], `${c.name}：多空日`);
    assert.deepEqual(r.day.criteria.map((x) => [x.id, x.met]), w.criteria, `${c.name}：多空判据`);
    assert.equal(r.open.score, w.open_score, `${c.name}：开仓打分`);
    assert.deepEqual(r.open.items.map((i) => [i.id, i.score]), w.score_items, `${c.name}：开仓打分明细`);
    assert.deepEqual(r.rules.map((x) => [x.id, x.hit]), w.rules, `${c.name}：绝对规则`);
    assert.deepEqual([r.blocked, r.open.risk, r.open.risk_label], [w.blocked, w.risk, w.risk_label], `${c.name}：是否触发与风险档`);
    assert.equal(r.verdict, w.blocked ? "blocked" : r.rules.some(rule=>rule.hit===null) ? null : w.day, `${c.name}：缺少绝对规则读数时不判定`);
  }
});

test("取一位小数的规则和回测那边一样：恰好落在 .x5 上取偶数，其余四舍五入", () => {
  assert.deepEqual([round1(0.25), round1(0.75), round1(2.5 / 10 + 60), round1(52.125), round1(52.15), round1(-0.25), round1(77.24999), round1(100)], [0.2, 0.8, 60.2, 52.1, 52.1, -0.2, 77.2, 100]);
});
