/**
 * AI 复盘的严格数字核对(审查 D #1):短线复盘不能用 numberBound 的七种倍率乱试。
 * 万↔亿、正负号翻转、全角化都必须判「对不上」;只改空格照样对得上。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import "../src/finance/register.ts";
import { auditText, renderDossier, SOURCES, shortlineClaims } from "../src/finance/shortline/review.ts";
import { numberBound } from "../src/number_fidelity.ts";

const DATE = "2026-10-09";
let n = 0;
const ev = (field: string, value: unknown, unit?: string) => ({ id: `ev-${(++n).toString(16).padStart(12, "0")}`, field, value, unit, period: DATE });
const dossier = (evs: ReturnType<typeof ev>[]) => renderDossier([{ source: SOURCES.emotion!, evidence: evs, gaps: [], settled: true }], DATE);
const ok = (a: ReturnType<typeof auditText>) => a.total > 0 && a.bound === a.total;

test("≤20 的板数 / 家数 / 只数也要核", () => {
  const d = dossier([ev("highest_board", 6, "板"), ev("limit_down_count", 3, "只")]);
  const bad = auditText("最高板 9 板，跌停 13 家，1进2 晋级 7 只", d.scaled);
  assert.equal(bad.total, 3, JSON.stringify(bad));
  assert.equal(bad.bound, 0);
  const good = auditText("最高板 6 板，跌停 3 家", d.scaled);
  assert.ok(ok(good), JSON.stringify(good));
});

test("计数必须整数相等:51 家不能靠容差绑到 50.9", () => {
  assert.equal(auditText("涨停 51 家", [{ v: 50.9, scale: 1 }]).bound, 0);
});

test("万和亿不能互相换算通过", () => {
  const d = dossier([ev("amount", 1.2345e12, "元"), ev("north", 0.62, "亿元")]);
  assert.ok(ok(auditText("两市成交 12345 亿元", d.scaled)));
  assert.equal(auditText("两市成交 12345 万元", d.scaled).bound, 0, "差一万倍");
  assert.equal(auditText("北向净流入 62 亿", d.scaled).bound, 0, "差一亿倍");
  assert.ok(ok(auditText("北向净流入 0.62 亿", d.scaled)));
});

test("正负号:Unicode 负号、全角负号、方向词写反都判失败", () => {
  const d = dossier([ev("yest_zt_ret", 3.2, "%")]);
  assert.ok(ok(auditText("昨日涨停今日均涨 3.2%", d.scaled)));
  for (const t of ["昨日涨停今日均涨 −3.2%", "均涨 －3.2%", "均涨 -3.2%", "平均下跌 3.2%"]) {
    assert.equal(auditText(t, d.scaled).bound, 0, t);
  }
  const neg = dossier([ev("yest_zt_ret", -3.2, "%")]);
  for (const t of ["均涨 −3.2%", "均涨 －3.2%", "平均下跌 3.2%"]) assert.ok(ok(auditText(t, neg.scaled)), t);
  assert.equal(auditText("均涨 3.2%", neg.scaled).bound, 0);
});

test("全角数字归一化后照样核", () => {
  const d = dossier([ev("amount", 1234, "亿元")]);
  const a = auditText("成交额１２３４亿元", d.scaled);
  assert.equal(a.total, 1);
  assert.equal(a.bound, 1);
  assert.equal(auditText("成交额１２３４万元", d.scaled).bound, 0);
});

test("中文数字:百分之七十二、三成、两板", () => {
  assert.deepEqual(shortlineClaims("封板率百分之七十二").map((c) => [c.n, c.kind]), [[72, "pct"]]);
  assert.deepEqual(shortlineClaims("晋级率约三成").map((c) => [c.n, c.kind]), [[30, "pct"]]);
  assert.deepEqual(shortlineClaims("最高两板").map((c) => [c.n, c.kind]), [[2, "count"]]);
  const d = dossier([ev("seal_rate", 0.72, "小数"), ev("highest_board", 2, "板")]);
  assert.ok(ok(auditText("封板率百分之七十二，最高两板", d.scaled)));
  assert.equal(auditText("封板率百分之六十二，最高三板", d.scaled).bound, 0);
});

test("比值和百分数:72% 对 0.72(小数),0.72% 不行", () => {
  const d = dossier([ev("seal_rate", 0.72, "小数")]);
  assert.ok(ok(auditText("封板率 72%", d.scaled)));
  assert.ok(ok(auditText("封板率 0.72", d.scaled)));
  assert.equal(auditText("封板率 0.72%", d.scaled).bound, 0);
});

test("变形测试:万↔亿、符号翻转、全角化必须失败;只改空格必须通过", () => {
  const d = dossier([ev("amount", 1.2345e12, "元"), ev("ret", 3.2, "%"), ev("dn", 13, "只"), ev("hb", 6, "板")]);
  const base = "两市成交 12345 亿元，昨日涨停均涨 3.2%，跌停 13 家，最高 6 板";
  assert.ok(ok(auditText(base, d.scaled)), JSON.stringify(auditText(base, d.scaled)));
  const mutants: [string, string][] = [
    ["万↔亿", base.replace("亿元", "万元")],
    ["符号翻转", base.replace("3.2%", "-3.2%")],
    ["Unicode 负号", base.replace("3.2%", "−3.2%")],
    ["全角负号", base.replace("3.2%", "－3.2%")],
    ["方向词", base.replace("均涨 3.2%", "均跌 3.2%")],
    ["计数改动", base.replace("13 家", "14 家")],
  ];
  for (const [name, t] of mutants) {
    const a = auditText(t, d.scaled);
    assert.ok(a.bound < a.total, `${name} 应判失败:${t} ${JSON.stringify(a)}`);
  }
  for (const t of [base.replace(/ /g, ""), base.replace(/ /g, "  "), base.replace("13 家", "13家")]) {
    assert.ok(ok(auditText(t, d.scaled)), `只改空格应通过:${t}`);
  }
});

test("「N 个百分点」按百分数差值核,不当计数;小数也行", () => {
  assert.deepEqual(shortlineClaims("封板率较昨日提升 3 个百分点").map((c) => [c.n, c.kind]), [[3, "pct"]]);
  assert.deepEqual(shortlineClaims("较昨日降 0.8 个百分点").map((c) => [c.n, c.kind]), [[-0.8, "pct"]]);
  const d = dossier([ev("seal_delta", 3, "百分点"), ev("seal_delta2", 3.5, "百分点"), ev("ratio_delta", 0.012, "小数"), ev("med", -0.8, "%")]);
  assert.ok(ok(auditText("封板率较昨日提升 3 个百分点", d.scaled)));
  assert.ok(ok(auditText("封板率较昨日提升 3.5 个百分点", d.scaled)));
  assert.ok(ok(auditText("晋级率提高 1.2 个百分点", d.scaled)), "证据是比值差时按 ×100");
  assert.ok(ok(auditText("赚钱效应较昨日降 0.8 个百分点", d.scaled)));
  assert.equal(auditText("封板率较昨日提升 4 个百分点", d.scaled).bound, 0, "数不对仍判失败");
  assert.equal(auditText("赚钱效应较昨日升 0.8 个百分点", d.scaled).bound, 0, "百分点的方向词照常核符号");
  // 普通的「个」仍是计数
  assert.deepEqual(shortlineClaims("共 12 个题材").map((c) => [c.n, c.kind]), [[12, "count"]]);
});

test("计数:方向词不改家数的符号;数字前的负号照严格规则核", () => {
  const d = dossier([ev("up", 2100, "家"), ev("down", 2800, "家"), ev("dn", 120, "只"), ev("zt", 60, "家"), ev("delta", 12, "家")]);
  for (const t of ["今天上涨 2100 家，下跌 2800 家。", "两市下跌2800家", "下跌 120 只", "涨停 60 家，较昨日减少 12 家", "涨停 60 家（较昨日减少 12 家）"]) {
    assert.ok(ok(auditText(t, d.scaled)), `${t} ${JSON.stringify(shortlineClaims(t))}`);
  }
  assert.deepEqual(shortlineClaims("两市下跌2800家").map((c) => c.n), [2800]);
  // 证据把差值记成负数时,「较 / 比 … 减少」的差值语境也认
  const negDelta = dossier([ev("zt", 60, "家"), ev("delta", -12, "家")]);
  assert.ok(ok(auditText("涨停 60 家，较昨日减少 12 家", negDelta.scaled)));
  assert.equal(auditText("下跌 12 家", negDelta.scaled).bound, 0, "没有差值语境不拿负数证据凑");
  // 数字前写了负号:仍按严格规则,只认负数证据
  assert.equal(auditText("净增 -12 家", d.scaled).bound, 0, "写了负号不能绑到正的 12");
  assert.ok(ok(auditText("净增 -12 家", negDelta.scaled)));
  // 变形:数改了一样判失败
  const base = "上涨 2100 家，下跌 2800 家，下跌 120 只";
  assert.ok(ok(auditText(base, d.scaled)));
  for (const [name, t] of [["家数改动", base.replace("2800", "2801")], ["只数改动", base.replace("120", "121")], ["加负号", base.replace("下跌 2800", "下跌 -2800")]] as const) {
    const a = auditText(t, d.scaled);
    assert.ok(a.bound < a.total, `${name} 应判失败:${t} ${JSON.stringify(a)}`);
  }
});

test("研究报告等其他调用方的 numberBound 行为不变", () => {
  assert.ok(numberBound(12345, [1.2345e12]), "numberBound 仍试七种倍率");
  assert.ok(numberBound(62, [0.62]));
});
