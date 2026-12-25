/**
 * AI 复盘的严格数字核对(审查 D #1):短线复盘不能用 numberBound 的七种倍率乱试。
 * 万↔亿、正负号翻转、全角化都必须判「对不上」;只改空格照样对得上。
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import "../src/finance/register.ts";
import { auditText, renderDossier, SOURCES, shortlineClaims } from "../src/finance/shortline/review.ts";
import { auditClaims, scaledOfEvidence } from "../src/finance/shortline/review_numbers.ts";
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

test("🔴 标了证据编号的数只和那一条比:数在资料别处有、但不在标的那条里,记依据对不上(评审第 2 条)", () => {
  const up = ev("limit_up_count", 69, "只"), br = ev("broken_pool_count", 26, "只"), rate = ev("broken_rate", 0.274, "小数");
  const d = dossier([up, br, rate]);
  const run = (t: string) => auditText(t, d.scaled, d.byId);
  assert.ok(ok(run(`涨停 69 只[${up.id}],炸板 26 只[${br.id}]`)));
  const wrong = run(`涨停 26 只[${up.id}]。炸板率 27.4%[${rate.id}]`);
  assert.deepEqual([wrong.bound, wrong.loose], [1, 1]);
  assert.deepEqual(wrong.loose_items, [{ raw: "26只", near: "涨停 26 只", miscited: true }]);
  assert.equal(run("涨停 69 只[ev-deadbeef0000]").loose_items![0]!.miscited, true, "编出来的编号里当然没有这个数");
  // 几条依据写在一起:两种写法都认,最近的几个数里每个对得上其中一条就行
  assert.ok(ok(run(`涨停 69 只、炸板 26 只[${up.id}][${br.id}]`)));
  assert.ok(ok(run(`涨停 69 只、炸板 26 只[${up.id}, ${br.id}]`)));
  // 编号只管紧挨着的那个数;同一句里前面没标编号的数,照旧和整份资料比
  assert.ok(ok(run(`涨停 69 只里炸过 26 只[${br.id}]`)));
  assert.equal(auditText(`涨停 26 只[${up.id}]`, d.scaled).loose, 0, "不给每条证据的数时照旧");
});

test("🔴 算式的运算数也要有来源:凭空写的两个数相减,等号对也不算;自己算出来的结果后面可以接着用", () => {
  const a = ev("limit_up_count", 62, "只"), b = ev("limit_up_count", 32, "只"), amt = ev("market_amount_total", 1.93e12, "元"), amt2 = ev("market_amount_ma20", 1.59e12, "元");
  const d = dossier([a, b, amt, amt2]);
  const fake = auditText("封板多了 88-51=37 只", d.scaled, d.byId);
  assert.equal(fake.derived, 0); assert.equal(fake.loose, fake.total); assert.equal(fake.bad_math.length, 0);
  assert.equal(auditText("多了 62-51=11 只", d.scaled, d.byId).derived, 0, "一个运算数没来源也不行");
  const good = auditText(`比昨天多 62[${a.id}]-32[${b.id}]=30 只`, d.scaled, d.byId);
  assert.deepEqual([good.derived, good.loose], [1, 0], JSON.stringify(good));
  assert.equal(auditText("多了 62-32=30 只。\n这 30 只里大多是首板", d.scaled, d.byId).loose, 0);
  assert.equal(auditText("成交额比均值多 1.93-1.59=0.34 万亿元", d.scaled, d.byId).loose, 0, "单位只写在结果后面");
  assert.equal(auditText("占比 32÷62=51.61%", d.scaled, d.byId).loose, 0);
  assert.equal(auditText("62-32=29 只", d.scaled, d.byId).bad_math.length, 1);
});

test("验证建议的理由:写门槛、写没来源的数都挑出来;读数名字里自带的数不算", async () => {
  const { reasonProblem } = await import("../src/finance/shortline/review_numbers.ts");
  const pool = [{ v: 20, scale: "pct" as const }, { v: 9, scale: 1 }];
  for (const t of ["如果 1进2 回到 20% 以上,说明修复", "涨停超过 60 家", "最高板升到 5 板", "炸板率 30% 以下"]) assert.equal(reasonProblem(t, pool), "threshold", t);
  for (const t of ["从 88% 继续上升", "比今天的 12 只继续减少"]) assert.equal(reasonProblem(t, pool), "unsourced", t);
  for (const t of ["如果 1 进 2 比今天继续上升,说明接力回来了", "跌超 5% 的只数比今天的 9 只减少", "晋级率高于今天,说明修复确认", "2 板以上的票继续增加"]) assert.equal(reasonProblem(t, pool), null, t);
});

test("「净卖 3.43 亿」对的是 -3.43 亿:写反方向照样算没来源", () => {
  const pool = [scaledOfEvidence(-343_000_000, "元")];
  assert.equal(auditClaims("斯菱智驱净卖 3.43 亿元,主力净流出3.43亿元。", pool).audit.loose, 0);
  assert.equal(auditClaims("斯菱智驱净买 3.43 亿元。", pool).audit.loose, 1);
});

test("「晋级 0 只」标着「晋级率 0%」算对得上;没标依据、或标的那条不是 0,照样挑出来", () => {
  const byId = new Map([["ev-aaaaaaaaaaaa", [scaledOfEvidence(0, "%")]], ["ev-bbbbbbbbbbbb", [scaledOfEvidence(25, "%")]]]);
  const pool = [...byId.values()].flat();
  assert.equal(auditClaims("高位晋级 0 只[ev-aaaaaaaaaaaa]。", pool, byId).audit.bound, 1);
  assert.equal(auditClaims("首板晋级 0 只[ev-bbbbbbbbbbbb]。", pool, byId).audit.loose, 1);
  assert.equal(auditClaims("跌停 0 家。", pool, byId).audit.loose, 1, "别处的 0% 不能拿来凑");
  assert.equal(auditClaims("首板晋级 1 只[ev-bbbbbbbbbbbb]。", pool, byId).audit.loose, 1);
});
