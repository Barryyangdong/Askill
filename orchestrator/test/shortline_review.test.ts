import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { FINANCE_LEDGER_KINDS } from "../src/finance/ledger_kinds.ts";
import {
  MAX_DOSSIER, SOURCES, allot, auditText, cancelReview, citationsOf, evidenceLine, formatOk, mainlineBrief, parseConditions, sectorBook, shapeProblems, tidyText, renderDossier, resetReviews, reviewFinished,
  selectEvidence, shortlineReview, shortlineReviewAct, startReview, reachable, synthEvidence, watchHits, withAmountChange, withDragonReasons, withHighestChange, withIndustryNames, withLadderTiers, withMultiBoards, withNames, withYesterdayByTier, withPositiveCount, withSectorNames, withTopSectors, withTopVersusFlow, withSeriesRank, newsLines, withThemeDragon, withThemeOverlap, withThemeTiers, withTierCounts, withYesterdayBase, withTurnoverTally, withoutFirstBoards, type TurnFn,
} from "../src/finance/shortline/review.ts";
import { ChatError } from "../src/chat.ts";
import { PUBLIC_SECTION_CONTROLS } from "../src/finance/shortline/review.ts";
import { detectPython } from "../src/init.ts";
import { FIELD_LABELS } from "../src/finance/shortline/review_defs.ts";
import { SECTOR_NAMES, sectorName } from "../src/finance/shortline/sector_name.ts";
import { SERIES_FIELDS, partialNote } from "../src/finance/shortline/review.ts";
import { ServiceError, agentTurnFor, fetchEndpoint, ledgerInsertMany, ledgerList, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { validRows, type DataPrint } from "../src/finance/shortline/review_fingerprint.ts";
import { writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import { listViews } from "../src/views.ts";
import { promptRef, renderPrompt } from "../src/prompt_catalog.ts";
import { sectionFrame } from "../src/finance/shortline/review.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const NOW = new Date("2026-10-10T08:00:00Z");
const DATE = "2026-10-09";
const sig = () => new AbortController().signal;
const id = (name: string) => `ev-${crypto.createHash("sha1").update(name).digest("hex").slice(0, 12)}`;
interface Ev { id: string; field: string; value: unknown; unit?: string; period?: string; record_key?: string; note?: string }
const ev = (name: string, field: string, value: unknown, extra: Partial<Ev> = {}): Ev => ({ id: id(name), field, value, period: DATE, ...extra });

afterEach(() => resetReviews());

// ── 资料包:日期过滤 / 截取 / 写法 ──
test("证据过滤:复盘日之后的去掉并说明;全是之后的一条不用;区间按结束日算;没日期的留着", () => {
  const src = SOURCES.margin!;
  const raw = [
    ev("m1", "market_financing_net_buy", 1, { period: "2026-10-08", record_key: "margin|2026-10-08" }),
    ev("m2", "market_financing_net_buy", 2, { period: "2026-10-12", record_key: "margin|2026-10-12" }),
    ev("m3", "market_financing_net_buy", 3, { period: "2026-09-30..2026-10-09" }),
    ev("m4", "market_financing_net_buy", 4, { period: "2026-10-01..2026-10-12" }),
    ev("m5", "x", 5, { period: undefined }),
  ];
  const r = selectEvidence(src, raw, DATE);
  assert.deepEqual(r.kept.map((e) => e.value), [1, 3, 5]);
  assert.equal(r.gaps.length, 1); assert.match(r.gaps[0]!, /去掉了 2 条 2026-10-09 之后/);
  const none = selectEvidence(src, [raw[1]!], DATE);
  assert.deepEqual(none.kept, []); assert.match(none.gaps[0]!, /只有 2026-10-09 之后的数据,不用/);
  assert.deepEqual(selectEvidence(src, [], DATE), { kept: [], gaps: [] }, "本来就没数据:不在这里编缺口(由取数那一层说)");
});

test("证据截取:按记录取前后几条,只截指定字段,不带 key 的汇总数全留;截了要说", () => {
  // 龙虎榜:前 12 后 8
  const dragon = SOURCES.dragon!;
  const rows = Array.from({ length: 35 }, (_, i) => [
    ev(`d${i}a`, "dragon_tiger_market_net_buy", 100 - i, { record_key: `s${i}` }),
    ev(`d${i}b`, "dragon_tiger_market_change_pct", 10, { record_key: `s${i}` }),
  ]).flat();
  const total = ev("dt", "dragon_tiger_market_count", 35);
  const r = selectEvidence(dragon, [total, ...rows], DATE);
  const keys = new Set(r.kept.filter((e) => e.record_key).map((e) => e.record_key));
  assert.equal(keys.size, 20); assert.ok(keys.has("s0") && keys.has("s11") && !keys.has("s12") && !keys.has("s26") && keys.has("s27") && keys.has("s34"));
  assert.ok(r.kept.includes(total), "汇总数不截");
  assert.equal(r.kept.length, 41);
  assert.match(r.gaps[0]!, /共 35 条记录,资料包只放了前 12 条和后 8 条,其余 15 条没放进来/);
  assert.equal(r.listed, "一共 35 条,这里列了前 12 条和后 8 条");
  // 两市成交额:只截 market_amount_total,只留后 10 天;指数那几项不动
  const trend = SOURCES.trend!;
  const amounts = Array.from({ length: 60 }, (_, i) => ev(`a${i}`, "market_amount_total", i, { record_key: `amount|${i}` }));
  const idx = [ev("i1", "index_close", 3000, { record_key: "index|000001" }), ev("i2", "index_change_pct", 0.1, { record_key: "index|000001" })];
  const t = selectEvidence(trend, [...idx, ...amounts], DATE);
  assert.deepEqual(t.kept.filter((e) => e.field === "market_amount_total").map((e) => e.value), [50, 51, 52, 53, 54, 55, 56, 57, 58, 59]);
  assert.equal(t.kept.filter((e) => e.field.startsWith("index_")).length, 2);
  assert.match(t.gaps[0]!, /^主要指数与两市成交额:逐日成交额共 60 条记录,资料包只放了后 10 条,其余 50 条没放进来$/);
  // 只截了一部分的,写明是哪一份名单:天梯每档是谁全列,截的只是没接上的那些
  const fell = Array.from({ length: 41 }, (_, i) => ev(`lf${i}`, "ladder_fell", `票${i}`, { unit: "text", record_key: `${600000 + i}` })), high = ev("lh", "ladder_stock", "甲（000001）｜4板", { unit: "text", record_key: "000001" });
  const l = selectEvidence(SOURCES.board_ladder!, [high, ...fell], DATE);
  assert.equal(l.listed, "昨天涨停、今天没接上的一共 41 条,这里列了前 15 条");
  assert.match(l.gaps[0]!, /:昨天涨停、今天没接上的共 41 条记录,资料包只放了前 15 条,其余 26 条没放进来$/);
  // 没超就不截、不说
  assert.deepEqual(selectEvidence(dragon, rows.slice(0, 40), DATE), { kept: rows.slice(0, 40), gaps: [] });
});

test("资料包写法:当天日期不写、同一字段同一句说明只写一次;「查看依据」用的原行是完整的;超长截断要说", () => {
  const src = SOURCES.themes!;
  const evs = [
    ev("t1", "topic_limit_up", 4, { unit: "只", record_key: "固态电池", note: "按涨停原因串归组" }),
    ev("t2", "topic_limit_up", 3, { unit: "只", record_key: "创新药", note: "按涨停原因串归组" }),
    ev("t3", "topic_broken_rate", 0.2, { unit: "小数", record_key: "创新药", note: "炸板 ÷ (涨停 + 炸板)", period: "2026-10-08" }),
    ev("t4", "topic_members", "华北制药\u0007(600812)2板", { unit: "text", record_key: "创新药" }),
  ];
  const d = renderDossier([{ source: src, evidence: evs, gaps: ["当日题材:x"], settled: true }], DATE);
  const lines = d.text.split("\n");
  assert.equal(lines[0], "### 当日题材");
  assert.equal(lines[1], `- 固态电池 题材涨停只数 = 4只 [${id("t1")}] — 按涨停原因串归组`);
  assert.equal(lines[2], `- 创新药 题材涨停只数 = 3只 [${id("t2")}]`, "同一句说明不再写");
  assert.equal(lines[3], `- 创新药 题材炸板率 = 20% (2026-10-08) [${id("t3")}] — 炸板 ÷ (涨停 + 炸板)`, "不是当天的要写日期");
  assert.equal(lines[4], `- 创新药 题材涨停个股 = 华北制药 (600812)2板 [${id("t4")}]`, "控制字符剥掉、text 单位不写");
  assert.equal(d.lines.get(id("t2")), `创新药 题材涨停只数 = 3只 (2026-10-09) [${id("t2")}] — 按涨停原因串归组`);
  assert.deepEqual([d.count, d.values, d.gaps], [4, [4, 3, 0.2], ["当日题材:x"]]);
  assert.equal(evidenceLine(evs[0]!, { note: false }), `固态电池 题材涨停只数 = 4只 (2026-10-09) [${id("t1")}]`);

  // 比值写成百分数、金额写成亿 / 万亿以内的亿元,模型照抄就行;记录名里的分类前缀不给人看
  assert.equal(evidenceLine(ev("v1", "turnover_amount", 16028123330.46, { unit: "元", record_key: "stock|300750" }), { omitPeriod: DATE }), `300750 成交额 = 160.28亿元 [${id("v1")}]`);
  assert.equal(evidenceLine(ev("v2", "dragon_tiger_market_net_buy", 18861.5, { unit: "万元" }), { omitPeriod: DATE }), `龙虎榜净买额 = 1.89亿元 [${id("v2")}]`);
  assert.match(evidenceLine(ev("v3", "ladder_stock", "广东鸿图（002101）｜3板｜首封 093103｜开板 1 次", { unit: "text" })), /首封 09:31:03｜/);
});

test("给模型的缺口只有真没取到的;放了前几条、没自选、没写验证这些取材说明不给(页面照样列),写法里也说清", () => {
  const src = SOURCES.dragon!, evidence = [ev("d1", "dragon_tiger_market_net_buy", 100, { unit: "万元", record_key: "300821" })];
  const scope = ["龙虎榜(按净买额排):共 82 条记录,资料包只放了前 12 条和后 8 条,其余 62 条没放进来", "两融余额(T 日数据 T+1 才发布):去掉了 6 条 2026-12-21 之后的数据", "昨天写的验证:2026-12-18 晚上没写条件", "自选:还没有自选股",
    "当日题材:今天有涨停的题材线排前 6 条的放进来了,后面的没放", "主要指数与两市成交额:资料包放不下,后 3 条没进这一段", "当前自选共 60 只，仅核对前 30 只", "题材对应的快讯:白酒 没找到对应消息"];
  const missing = ["题材对应的快讯:这段时间的快讯没有存下", "融资:没取到(连不上)"];
  const say = (gaps: string[]) => sectionFrame("今天 2026-10-09", renderDossier([{ source: src, evidence, gaps, settled: true }], DATE), "写这一段", "写法");
  const both = say([...scope, ...missing]);
  assert.match(both, /【没取到或不完整的,就这几项】\n题材对应的快讯:这段时间的快讯没有存下\n融资:没取到\(连不上\)\n/);
  assert.doesNotMatch(both, /只放了|没放进来|去掉了|没写条件|没有自选股|后面的没放|没进这一段|仅核对|没找到对应/);
  assert.doesNotMatch(say(scope), /没取到或不完整/, "一条真缺口都没有:这一栏整个不出现");
  for (const key of ["finance.review.rules", "finance.weekly.rules"]) assert.match(renderPrompt(key, { length_rule: "" }), /只看资料末尾「没取到或不完整的」那一栏:.*那一栏没写的、或没有那一栏,就是都取到了,不要写「资料没给」「没放进来」/);
  assert.match(renderPrompt("finance.review.section-summary", { max_conditions: "4", metric_list: "" }), /存疑:.*资料里有没有某类数据,都不用提/);
});

test("资料包放不下:按来源分额度、各从自己的尾部裁,每个来源都有份;没放进去的不算出处", () => {
  assert.deepEqual(allot([100, 9000, 20000], 20000), [100, 9000, 10900], "小的用多少给多少,省下的让给大的");
  assert.deepEqual(allot([10, 20], 100), [10, 20]);
  const part = (key: string, title: string, n: number) => ({
    source: { ...SOURCES.themes!, title }, gaps: [], settled: null,
    evidence: Array.from({ length: n }, (_, i) => ev(`${key}${i}`, `f_${key}`, 100000 + i, { unit: "只", note: `${key} 第 ${i} 条 ${"说明".repeat(20)}` })),
  });
  const d = renderDossier([part("a", "大来源", 400), part("b", "小来源", 5), part("c", "另一个大来源", 400)], DATE);
  assert.ok(d.text.length <= MAX_DOSSIER, String(d.text.length));
  assert.ok(d.text.length > MAX_DOSSIER * 0.95, "额度没有白白空着");
  assert.match(d.text, /^### 大来源 — 篇幅有限,末尾 \d+ 条没列\n/); assert.ok(d.text.includes("### 小来源\n")); assert.match(d.text, /\n### 另一个大来源 — 篇幅有限,末尾 \d+ 条没列\n/);
  assert.equal([...d.lines.keys()].filter((k) => Array.from({ length: 5 }, (_, i) => id(`b${i}`)).includes(k)).length, 5, "小来源一条不少");
  assert.equal(d.gaps.length, 2); assert.match(d.gaps[0]!, /^大来源:资料包放不下,后 \d+ 条没进这一段$/);
  assert.equal(d.count, d.lines.size);
  // 被裁掉的最后一条:编号不认、数也不算有来源
  assert.ok(!d.lines.has(id("a399")) && !d.byId.has(id("a399")));
  assert.ok(!d.scaled.some((x) => x.v === 100399));
  assert.equal(auditText("涨停 100399 只", d.scaled).loose, 1);
  assert.equal(auditText("涨停 100000 只", d.scaled).loose, 0);
});

test("资金段:指数只留用得到的几项,成交额前十和行业资金流都进得去(按真实条数拼)", () => {
  const note = "上证指数(000001);按收盘价(腾讯日线);N 日 = N 个交易日;最新一根=2026-10-09;=最新收盘 ÷ 20 个交易日前收盘 − 1";
  const fields = ["index_close", "index_change_pct", "index_return_5d", "index_return_20d", "index_return_60d", "index_return_250d", "index_return_ytd", "index_ma20", "index_ma60", "index_ma250", "index_high_250d", "index_low_250d", "index_off_high_250d_pct"];
  const f = (key: string, rows: Ev[]) => { const src = SOURCES[key]!; const { kept, gaps } = selectEvidence(src, validRows<Ev>(rows, src.keep), DATE); return { source: src, evidence: kept, gaps, settled: null }; };
  const trend = f("trend", [
    ...Array.from({ length: 8 }, (_, i) => fields.map((x) => ev(`i${i}${x}`, x, 3000 + i, { unit: "点", record_key: `index|00000${i}`, note }))).flat(),
    ...Array.from({ length: 60 }, (_, i) => ev(`am${i}`, "market_amount_total", 1.6e12 + i, { unit: "元", record_key: `amount|${i}`, note: "沪深两市成交额=上证指数成交额 783613001376 + 深证综指成交额 869744360964(元)" })),
    ev("ma20", "market_amount_ma20", 1.59e12, { unit: "元", record_key: "amount|avg" }),
  ]);
  const margin = f("margin", Array.from({ length: 10 }, (_, i) => ["market_margin_balance", "market_financing_net_buy"].map((x) => ev(`m${i}${x}`, x, 2.2e12, { unit: "元", record_key: `margin|2026-09-${10 + i}`, note: "全市场两融(东财两融历史汇总);T 日数据 T+1 发布" }))).flat());
  const turnover = f("turnover", Array.from({ length: 10 }, (_, i) => ["turnover_amount", "turnover_rank", "close", "change_pct"].map((x) => ev(`t${i}${x}`, x, 1e10, { unit: "元", record_key: `stock|30030${i}`, note: "中际旭创(300308)；2026-12-24 成交额第 1 名（通达信盘后包，有成交的 A 股 5573 只）" }))).flat());
  const flow = f("board_flow", Array.from({ length: 16 }, (_, i) => ev(`b${i}`, "board_net_sw_close", 4.4e9 - i * 6e8, { unit: "元", record_key: `sw|8010${10 + i}`, note: `机械设备${i}` })));
  const d = renderDossier([trend, margin, turnover, flow], DATE);
  assert.ok(d.text.length < MAX_DOSSIER, String(d.text.length));
  assert.ok(!d.gaps.some((g) => /放不下/.test(g)), d.gaps.join("\n"));
  assert.equal((d.text.match(/ 成交额 = /g) ?? []).length, 10);
  assert.equal((d.text.match(/ 行业净额 = /g) ?? []).length, 16);
  assert.match(d.text, /两市成交额近 20 日均值 = 15900亿元/);
  assert.doesNotMatch(d.text, /index_return|index_high/);
});

test("资金段:行业资金写成「行业名 = 净额」;榜单两端露出全貌时把净流入(净流出)一共几个写明", () => {
  const sw = (nets: number[]) => ({ source: SOURCES.board_flow!, gaps: [], settled: null,
    evidence: nets.map((v, i) => ev(`sw${i}`, "board_net_sw_close", v, { unit: "元", record_key: `sw|8010${10 + i}`, note: `行业${i}` })) });
  // 2026-12-25 那种全面流出的日子:最高的 8 个里只有 4 个是正的,其余行业就全是净流出
  const down = withIndustryNames(sw([5.39e8, 1.59e8, 7.762e7, 1.246e7, -1.13e8, -1.14e8, -1.44e8, -1.91e8, -2e8, -3e8, -4e8, -5e8, -6e8, -7e8, -8e8, -9e8]), DATE);
  const text = renderDossier([down], DATE).text;
  assert.match(text, /- 净流入的行业一共 = 4个 \[ev-[0-9a-f]{12}\] — 行业0、行业1、行业2、行业3\n/);
  assert.doesNotMatch(text, /净流出的行业一共/, "最低的 8 个全是负的,净流出一共几个看不出来,不写");
  assert.ok(text.includes(`- 行业0 行业净额 = 5.39亿元 [${id("sw0")}]\n`), "名字放在前面,不露来源的行业代码");
  // 两端都看不出全貌的日子不写;名单不全也不写
  assert.equal(withIndustryNames(sw([8, 7, 6, 5, 4, 3, 2, 1, -1, -2, -3, -4, -5, -6, -7, -8].map((x) => x * 1e8)), DATE).evidence.length, 16);
  assert.equal(withIndustryNames(sw([5e8, -1e8]), DATE).evidence.length, 2);
  // 东财那份带着名次;只要一级行业:三级混在一起的那张榜,同一笔钱会出现几次(2026-12-28 前三名是通信设备、通信、通信线缆及配套)
  const fb = SOURCES.board_flow!.fallback!;
  assert.deepEqual([fb.args!(DATE), /一级行业/.test(fb.title)], [{ board_type: "industry1", top_n: 50 }, true]);
  const em = withIndustryNames({ source: fb, gaps: [], settled: null, evidence: [["通信", 18.4e8, 1], ["电力设备", 14.1e8, 2]]
    .map(([name, v, n]) => ev(`em${n}`, "board_main_net_today", v as number, { unit: "元", record_key: `industry1|BK${n}`, note: `${name} 排名 ${n}` })) }, DATE);
  assert.deepEqual(em.evidence.map((e) => `${e.record_key} ${e.note}`), ["通信 排名 1", "电力设备 排名 2"]);
});

test("资金段:成交额前十涨跌各几只由程序数好放在最前面,有出处可核对;名单里有一只没有涨跌幅就不数", () => {
  const src = SOURCES.turnover!;
  const rows = (pcts: (number | null)[]) => pcts.flatMap((pct, i) => [
    ev(`a${i}`, "turnover_amount", 1e10 - i, { unit: "元", record_key: `stock|30030${i}` }),
    ...(pct === null ? [] : [ev(`p${i}`, "change_pct", pct, { unit: "%", record_key: `stock|30030${i}` })]),
  ]);
  const fetched = (pcts: (number | null)[]) => ({ source: src, evidence: rows(pcts), gaps: [], settled: true as const });
  // 2026-12-21 的真实涨跌:5 涨 5 跌(模型自己数成过 4 涨 6 跌)
  const real = withTurnoverTally(fetched([-1.42, -1.01, -2.13, 1.7, 2.35, -0.54, 3.02, 0.88, -1.9, 4.11]), DATE);
  assert.deepEqual(real.evidence.slice(0, 2).map((e) => [e.field, e.value, e.unit]), [["turnover_top_up", 5, "只"], ["turnover_top_down", 5, "只"]]);
  assert.equal(real.evidence.length, 22, "没有平盘的不多出一条 0");
  assert.equal(real.evidence[0]!.id, synthEvidence(DATE, "turnover_top_up", "", 5, "只").id, "编号按内容算,同一份名单同一个编号");
  const d = renderDossier([real], DATE);
  assert.match(d.text, new RegExp(`- 成交额前十上涨只数 = 5只 \\[${real.evidence[0]!.id}\\] — 程序按下面 10 只的涨跌幅数的`));
  assert.match(d.text, /- 成交额前十下跌只数 = 5只 \[ev-[0-9a-f]{12}\]/);
  assert.ok(d.text.indexOf("成交额前十上涨只数") < d.text.indexOf(" 成交额 = "), "放在逐只前面,资料包放不下时截的是后面");
  // 平盘的单列
  const flat = withTurnoverTally(fetched([1, 0, -1, 0, 2, 3, -4, 5, 6, 7]), DATE);
  assert.deepEqual(flat.evidence.slice(0, 3).map((e) => [e.field, e.value]), [["turnover_top_up", 6], ["turnover_top_down", 2], ["turnover_top_flat", 2]]);
  assert.equal(FIELD_LABELS.turnover_top_flat, "成交额前十平盘只数");
  // 有一只没有涨跌幅、或一只都没有:不数(不拿不全的名单凑数)
  assert.equal(withTurnoverTally(fetched([1, null, -1]), DATE).evidence.some((e) => e.field.startsWith("turnover_top_")), false);
  assert.equal(withTurnoverTally(fetched([]), DATE).evidence.length, 0);
  assert.match(renderPrompt("finance.review.section-capital"), /只数和名单资料里数好了,照抄并标它的编号;资料里没有就不写只数,不要自己数\),是不是集中在一两个行业\(照资料里的「成交额前十各属哪个行业」写,前两个行业都写上;资料里没有就不说行业,不要自己归类、自己数\)/);
  // 哪几只涨、哪几只跌写在说明里(只给只数时,模型把 3 涨 5 跌的八只说成各半);有一只认不出名字就不列
  const named = (names: string[], pcts: number[]) => ({ ...fetched(pcts), evidence: pcts.flatMap((pct, i) => [
    ev(`a${i}`, "turnover_amount", 1e10 - i, { unit: "元", record_key: `30030${i}` }),
    ev(`p${i}`, "change_pct", pct, { unit: "%", record_key: `30030${i}`, note: `${names[i]}2026-10-09 成交额第 ${i + 1} 名` }),
  ]) });
  const who = withTurnoverTally(named(["中际旭创(300308)；", "宁德时代(300750)；", "*ST 某某(002384)；", "平盘票(603893)；"], [-1.42, 1.7, -0.27, 0]), DATE);
  assert.deepEqual(who.evidence.slice(0, 3).map((e) => [e.value, e.note]), [
    [1, "程序按下面 4 只的涨跌幅数的:宁德时代"], [2, "程序按下面 4 只的涨跌幅数的:中际旭创、*ST 某某"], [1, "程序按下面 4 只的涨跌幅数的:平盘票"],
  ]);
  assert.equal(withTurnoverTally(named(["中际旭创(300308)；", "没写名字 "], [-1.42, -1]), DATE).evidence[1]!.note, "程序按下面 2 只的涨跌幅数的");
});

test("资金段:成交额前十各属哪个行业、和行业资金一致还是相反,由程序按申万一级对好;不在两头里的只说比不了", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "review-sectors-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // 2026-12-21 的真实前十和行业净额(亿元)
  const top: [string, string, number, string | null][] = [["300308", "中际旭创", -1.42, "通信"], ["300502", "新易盛", -1.01, "通信"], ["688825", "长鑫科技", -2.13, "电子"], ["300750", "宁德时代", 1.7, "电力设备"],
    ["002268", "电科网安", 7.54, "计算机"], ["688256", "寒武纪", -2.51, "电子"], ["002384", "东山精密", -0.27, "电子"], ["300394", "天孚通信", 1.03, "通信"], ["688795", "摩尔线程", 5.26, "电子"], ["603893", "瑞芯微", 2.78, "电子"]];
  const flows: [string, number][] = [["计算机", 104.12], ["传媒", 33.47], ["汽车", 20.29], ["机械设备", 18.22], ["医药生物", 17.88], ["电力设备", 15.06], ["国防军工", 13.47], ["基础化工", 8.2],
    ["银行", -10.19], ["食品饮料", -7.48], ["公用事业", -5.13], ["有色金属", -3.83], ["社会服务", -2.69], ["农林牧渔", -2.57], ["轻工制造", -2.11], ["石油石化", -1.49]];
  const save = (day: string, rows: typeof top, names = [...flows.map(([n]) => n), "电子", "通信"]) => {
    fs.mkdirSync(path.join(root, "snapshots"), { recursive: true });
    fs.writeFileSync(path.join(root, "snapshots", `theme_universe-${day}.json`), JSON.stringify({ schema: 1, date: day, stocks: {}, themes: [
      ...names.map((name) => ({ code: name, name, kind: "industry1", level: 1, members: rows.filter((r) => r[3] === name).map((r) => `${r[0].startsWith("6") ? "sh" : "sz"}${r[0]}`) })),
      { code: "gn1", name: "算力", kind: "concept", level: 2, members: ["sz300308"] }] }));
  };
  const turnover = (rows = top) => withTurnoverTally({ source: SOURCES.turnover!, gaps: [], settled: true, evidence: rows.flatMap(([code, name, pct], i) => [
    ev(`ta${i}`, "turnover_amount", 1e10 - i, { unit: "元", record_key: code }), ev(`tp${i}`, "change_pct", pct, { unit: "%", record_key: code, note: `${name}(${code})；${DATE} 成交额第 ${i + 1} 名` })]) }, DATE);
  const flow = (rows = flows) => withIndustryNames({ source: SOURCES.board_flow!, gaps: [], settled: true, evidence: rows.map(([name, v], i) => ev(`fl${i}`, "board_net_sw_close", v * 1e8, { unit: "元", record_key: `sw|${i}`, note: name })) }, DATE);
  assert.equal(sectorBook(root, DATE), null, "没存过名单");
  save("2026-10-12", top); assert.equal(sectorBook(root, DATE), null, "只有复盘日之后的名单也不用");
  save(DATE, top); const book = sectorBook(root, DATE)!;
  assert.deepEqual([book.date, book.of("300308"), book.of("000001")], [DATE, "通信", null], "只认一级行业,概念不算");
  const who = withTopSectors(turnover(), book, DATE);
  assert.deepEqual(who.evidence.slice(0, 4).map((e) => e.field), ["turnover_top_up", "turnover_top_down", "turnover_top_sectors", "turnover_amount"]);
  assert.equal(who.evidence[2]!.value, "电子 5 只(长鑫科技、寒武纪、东山精密、摩尔线程、瑞芯微)、通信 3 只(中际旭创、新易盛、天孚通信)、电力设备 1 只(宁德时代)、计算机 1 只(电科网安);前两个行业合起来 8 只");
  assert.equal(who.evidence[2]!.note, `申万一级行业,程序按 ${DATE} 的成分股对的`);
  const versus = (rows = top, f = flow()) => { const got = withTopVersusFlow(f, turnover(rows), book, DATE).evidence[0]!; return got.field === "turnover_vs_flow" ? got.value : null; };
  assert.equal(versus(), "涨跌和行业资金方向一致:电力设备净流入 15.06亿元,宁德时代涨 1.7%;计算机净流入 104.12亿元,电科网安涨 7.54%;其余 8 只所在的通信、电子不在今天净流入、净流出最多的各 8 个行业里,比不了");
  // 有相反的写出是谁;都不在两头里就只说比不了
  const flip = (pct: Record<string, number>) => top.map((r): typeof r => [r[0], r[1], pct[r[1]] ?? r[2], r[3]]);
  assert.match(String(versus(flip({ 宁德时代: -1.7 }))), /^宁德时代和行业资金方向相反,其余 1 只一致:电力设备净流入 15\.06亿元,宁德时代跌 1\.7%;/);
  assert.match(String(versus(flip({ 宁德时代: -1.7, 电科网安: 0 }))), /^涨跌和行业资金方向相反:.*电科网安平盘;/);
  assert.match(String(versus(flip({ 宁德时代: 0, 电科网安: 0 }))), /^电力设备净流入 15\.06亿元,宁德时代平盘;/, "全是平盘:不说一致也不说相反");
  assert.equal(versus(top.filter((r) => r[3] === "电子")), "前十里 5 只所在的电子不在今天净流入、净流出最多的各 8 个行业里,比不了");
  // 2026-12-25 那种全面流出的日子:净流入的一共 4 个,不在两头里的行业也一定是净流出,只是没有净额
  const down = flow([["非银金融", 5.39], ["美容护理", 1.59], ["交通运输", 0.78], ["环保", 0.12], ["综合", -1.13], ["纺织服饰", -1.14], ["社会服务", -1.44], ["石油石化", -1.91],
    ["电子", -123.41], ["机械设备", -59.24], ["通信", -46.92], ["医药生物", -34.02], ["传媒", -30.98], ["汽车", -27.89], ["基础化工", -21.91], ["电力设备", -21.53]]);
  save("2026-10-08", top, ["非银金融", "美容护理", "交通运输", "环保", "综合", "纺织服饰", "社会服务", "石油石化", "电子", "机械设备", "通信", "医药生物", "传媒", "汽车", "基础化工", "电力设备", "计算机"]);
  const fall = flip({ 宁德时代: 0, 天孚通信: -3, 摩尔线程: -1, 瑞芯微: -4 });
  assert.equal(withTopVersusFlow(down, turnover(fall), sectorBook(root, "2026-10-08"), DATE).evidence[0]!.value, "电科网安和行业资金方向相反,其余 8 只一致:通信净流出 46.92亿元,中际旭创跌 1.42%、新易盛跌 1.01%、天孚通信跌 3%;"
    + "电子净流出 123.41亿元,长鑫科技跌 2.13%、寒武纪跌 2.51%、东山精密跌 0.27%、摩尔线程跌 1%、瑞芯微跌 4%;电力设备净流出 21.53亿元,宁德时代平盘;计算机净流出(不在最多的 8 个里),电科网安涨 7.54%");
  // 照着写的数都有出处
  const both = withTopVersusFlow(flow(), turnover(), book, DATE), d = renderDossier([who, both], DATE), at = (f: string) => [...who.evidence, ...both.evidence].find((e) => e.field === f)!.id;
  const a = auditText(`成交额前十里电子 5 只、通信 3 只[${at("turnover_top_sectors")}];计算机净流入 104.12亿元、电科网安涨 7.54%[${at("turnover_vs_flow")}]。`, d.scaled, d.byId);
  assert.deepEqual([a.total, a.bound, a.loose], [4, 4, 0]);
  // 没有名单、东财候补、行业名对不齐、名单不全的都不比;没对上行业的说出来
  const plain = turnover(), sw = flow();
  assert.equal(withTopSectors(plain, null, DATE), plain); assert.equal(withTopVersusFlow(sw, plain, null, DATE), sw);
  assert.equal(versus(top, flow(flows.slice(0, 10))), null); assert.equal(versus(top, flow([["软件开发", 104.12], ...flows.slice(1)])), null);
  save(DATE, top.map((r): typeof r => r[1] === "长鑫科技" ? [r[0], r[1], r[2], null] : r)); fs.utimesSync(path.join(root, "snapshots", `theme_universe-${DATE}.json`), 1, 1);
  assert.match(String(withTopSectors(turnover(), sectorBook(root, DATE), DATE).evidence[2]!.value), /^电子 4 只\(.*、没对上行业的 1 只\(长鑫科技\);前两个行业合起来 7 只$/);
  assert.doesNotMatch(String(withTopSectors(turnover(top.filter((r) => r[3] !== "通信" || r[1] === "中际旭创")), book, DATE).evidence[2]!.value), /合起来/, "排第二的有几个并列:说不清是哪两个,不写");
  assert.equal(FIELD_LABELS.turnover_vs_flow, "成交额前十和行业资金对照");
  assert.match(renderPrompt("finance.review.section-capital"), /照资料里的「成交额前十和行业资金对照」写,只说对得上的那几只,写着比不了的整个不提;资料里没有这一行就不比/);
});

test("资金段:用代码打头的行换成名字打头,代码留在说明里,编号不动;说明里没有名字的原样", () => {
  const rows = [ev("i1", "index_change_pct", 0.12, { unit: "%", record_key: "index|000001", note: "上证指数(000001);按收盘价(腾讯日线)" }), ev("t1", "turnover_amount", 100.79e8, { unit: "元", record_key: "300308", note: "中际旭创(300308)；成交额第 1 名" }),
    ev("a1", "market_amount_total", 13598.87e8, { unit: "元", record_key: `amount|${DATE}`, note: "沪深两市成交额" }), ev("x1", "change_pct", 1, { unit: "%", record_key: "300750", note: "中际旭创(300308)" })];
  const out = withNames({ source: SOURCES.trend!, gaps: [], settled: true, evidence: rows });
  assert.deepEqual(out.evidence.map((e) => e.record_key), ["上证指数", "中际旭创", `amount|${DATE}`, "300750"]);
  assert.deepEqual(out.evidence.map((e) => e.id), rows.map((e) => e.id));
  assert.match(renderDossier([out], DATE).text, /- 上证指数 指数涨跌幅 = 0\.12% \[ev-[0-9a-f]{12}\] — 上证指数\(000001\);/);
});

test("资金段:成交额比前一个交易日、比近 20 日均值差多少由程序减好;今天没有数不写,少一个就少写一个", () => {
  const amount = (v: number, day: string) => ev(`t${day}`, "market_amount_total", v, { unit: "元", period: day, record_key: day });
  const avg = ev("avg", "market_amount_ma20", 1614231e6, { unit: "元", record_key: "avg" });
  const fetched = (evidence: Ev[]) => ({ source: SOURCES.trend!, evidence, gaps: [], settled: null });
  const close = ev("c", "index_close", 3624.26, { unit: "点", record_key: "000001" });
  // 2026-12-21 的真实读数:13598.87 亿,昨天 13466.43 亿,近 20 日均 16142.31 亿
  const f = fetched([close, amount(1351417e6, "2026-10-07"), amount(1346643e6, "2026-10-08"), amount(1359887e6, DATE), avg]);
  const out = withAmountChange(f, DATE);
  const line = out.evidence.find((e) => e.field === "market_amount_change")!;
  assert.equal(line.value, "比前一个交易日 2026-10-08 多 132.44亿元(0.98%),比近 20 日均值少 2543.44亿元(15.76%)");
  assert.equal(out.evidence.indexOf(line), 1, "放在逐天的数前面,资料包放不下时截的是后面");
  assert.deepEqual(out.evidence.filter((e) => e !== line), f.evidence);
  assert.match(renderDossier([out], DATE).text, /- 两市成交额比前一日、比均值 = 比前一个交易日 2026-10-08 多 132\.44亿元\(0\.98%\),比近 20 日均值少 2543\.44亿元\(15\.76%\) \[ev-[0-9a-f]{12}\] — 程序按下面的两市成交额减的/);
  // 照着写的两个差额都对得上出处,不用再写算式
  const d = renderDossier([out], DATE);
  const a = auditText(`今天成交额比昨天多 132.44亿元[${line.id}],比近 20 日均值少 2543.44亿元[${line.id}]。`, d.scaled, d.byId);
  assert.deepEqual([a.total, a.bound, a.loose], [2, 2, 0]);
  assert.equal(withAmountChange(fetched([amount(1346643e6, DATE), avg]), DATE).evidence[0]!.value, "比近 20 日均值少 2675.88亿元(16.58%)");
  assert.equal(withAmountChange(fetched([amount(1346643e6, "2026-10-08"), amount(1346643e6, DATE)]), DATE).evidence[0]!.value, "和前一个交易日 2026-10-08 一样");
  for (const none of [fetched([amount(1346643e6, "2026-10-08"), avg]), fetched([amount(1346643e6, DATE)]), fetched([])]) assert.equal(withAmountChange(none, DATE), none);
});

test("情绪段:昨天涨停的票今天几只在涨由程序换成只数;有没取到涨跌的、换算不成整数的不写", () => {
  const rows = (sample: number, rate: number, covered = 1) => ({ source: SOURCES.emotion!, gaps: [], settled: true as const, evidence: [
    ev("s", "money_effect_sample", sample, { unit: "只" }), ev("r", "money_effect_positive_rate", rate, { unit: "小数" }), ev("c", "money_effect_coverage_rate", covered, { unit: "小数" }),
  ] });
  const out = withPositiveCount(rows(50, 0.74), DATE);
  assert.deepEqual(out.evidence.map((e) => [e.field, e.value]), [["money_effect_sample", 50], ["money_effect_positive_rate", 0.74], ["money_effect_positive_count", 37], ["money_effect_coverage_rate", 1]]);
  assert.match(renderDossier([out], DATE).text, /- 前一日涨停股当天上涨只数 = 37只 \[ev-[0-9a-f]{12}\] — 昨天涨停的 50 只里今天收涨的,程序按上涨比例换算/);
  assert.equal(withPositiveCount(rows(108, 0.5648), DATE).evidence[2]!.value, 61, "比例只留了四位小数也换得回来");
  for (const none of [rows(50, 0.74, 0.98), rows(50, 0.745), rows(0, 0)]) assert.equal(withPositiveCount(none, DATE), none);
  assert.match(renderPrompt("finance.review.section-cycle"), /用资料里的「前一日涨停股当天上涨只数」写成「几只里几只上涨」/);
});

test("主线段:每个题材的梯队由程序按涨停只数、2 板以上只数、最高板推好;推不出的照实写分不出,读数缺项或对不上的不写", () => {
  const src = SOURCES.themes!;
  const theme = (tag: string, up: number | null, multi: number | null, top: number | null) => [
    ...(up === null ? [] : [ev(`u-${tag}`, "topic_limit_up", up, { unit: "只", record_key: tag })]),
    ...(multi === null ? [] : [ev(`c-${tag}`, "topic_consec_boards", multi, { unit: "只", record_key: tag })]),
    ...(top === null ? [] : [ev(`h-${tag}`, "topic_highest", top, { unit: "板", record_key: tag })]),
    ev(`m-${tag}`, "topic_members", "甲（000001）1板", { unit: "text", record_key: tag }),
  ];
  const out = withThemeTiers({ source: src, gaps: [], settled: true, evidence: [
    // 2026-12-21 的数据安全:12 只里 2 板以上 1 只、最高 3 板(模型写成过「梯队是全的」)
    ...theme("数据安全", 12, 1, 3), ...theme("网络安全", 8, 0, 1), ...theme("机器人", 10, 3, 2), ...theme("算力", 9, 4, 5), ...theme("独苗", 1, 1, 5),
    ...theme("缺一项", 5, null, 2), ...theme("对不上", 5, 2, 1), ...theme("比涨停多", 2, 3, 3),
  ] }, DATE);
  const tiers = new Map(out.evidence.filter((e) => e.field === "topic_tiers").map((e) => [e.record_key, e.value]));
  assert.deepEqual([...tiers], [
    ["数据安全", "首板 11 只、2 板 0 只、3 板 1 只,2 板这一档是空的"],
    ["网络安全", "首板 8 只,没有 2 板以上的"],
    ["机器人", "首板 7 只、2 板 3 只,没有更高的板"],
    ["算力", "首板 5 只、2 板以上 4 只(最高 5 板,其中 2 板几只资料里分不出)"],
    ["独苗", "只有 1 只 5 板,首板和 2 板都没有"],
  ]);
  const fields = out.evidence.filter((e) => e.record_key === "数据安全").map((e) => e.field);
  assert.deepEqual(fields, ["topic_limit_up", "topic_consec_boards", "topic_highest", "topic_tiers", "topic_members"], "紧跟在这个题材的最高板后面,还算这个题材的一条记录");
  const d = renderDossier([out], DATE);
  assert.match(d.text, /- 数据安全 题材梯队 = 首板 11 只、2 板 0 只、3 板 1 只,2 板这一档是空的 \[ev-[0-9a-f]{12}\] — 程序按这个题材的涨停只数、2 板以上只数、最高板推的/);
  assert.match(renderPrompt("finance.review.section-mainline"), /照「题材梯队」写,由程序推好了:说最高几板、缺哪一档,不用把每档只数都抄一遍\)。结论要和这里的只数、梯队对得上:有 2 板以上的票,就不能说「只有首板」/);
});

test("主线段:2 板以上不止 1 只时,按天梯逐只数出每一档几只、空了哪一档;天梯和题材的只数对不上时照旧写分不出", () => {
  const theme = (tag: string, up: number, multi: number, top: number) => [ev(`u-${tag}`, "topic_limit_up", up, { unit: "只", record_key: tag }),
    ev(`c-${tag}`, "topic_consec_boards", multi, { unit: "只", record_key: tag }), ev(`h-${tag}`, "topic_highest", top, { unit: "板", record_key: tag })];
  let n = 0;
  const tier = (boards: number, stocks: [string, string][]) => [ev(`t${boards}`, "ladder_tier_count", stocks.length, { unit: "只", record_key: `${boards}板` }),
    ...stocks.map(([label, reason]) => { const code = String(600100 + n++); return ev(`s${code}`, "ladder_stock", `票${code}（${code}）｜${label}｜首封 09:31:00｜开板 0 次｜${reason}`, { unit: "text", record_key: code }); })];
  const ladder = { source: SOURCES.board_ladder!, gaps: [], settled: true as const, evidence: [
    // 4 板那只写的是「10天6板」:按它所在的档算 4 板
    ...tier(4, [["10天6板", "算力"]]), ...tier(3, [["3板", "机器人"], ["3板", "机器人"]]), ...tier(2, [["2板", "算力"]]),
    ...tier(1, [["1板", "机器人"], ["1板", "机器人+算力"], ["1板", "算力"], ["1板", "对不上"], ["1板", "消费"]]), ...tier(5, [["5板", "消费"]]), ...tier(6, [["6板", "消费"]]),
  ] };
  const out = withThemeTiers({ source: SOURCES.themes!, gaps: [], settled: true, evidence: [
    // 2026-12-21 的机器人:2 板以上 2 只都是 3 板,原来写成「其中 2 板几只资料里分不出」
    ...theme("机器人", 4, 2, 3), ...theme("算力", 4, 2, 4), ...theme("消费", 3, 2, 6), ...theme("对不上", 5, 2, 3),
  ] }, DATE, ladder);
  const one = "程序拿这个题材今天涨停的票去连板天梯里一只只对的";
  assert.deepEqual(out.evidence.filter((e) => e.field === "topic_tiers").map((e) => [e.record_key, e.value, e.note]), [
    ["机器人", "首板 2 只、3 板 2 只,2 板这一档是空的", one],
    ["算力", "首板 2 只、2 板 1 只、4 板 1 只,3 板这一档是空的", one],
    ["消费", "首板 1 只、5 板 1 只、6 板 1 只,2 板、3 板、4 板这几档是空的", one],
    ["对不上", "首板 3 只、2 板以上 2 只(最高 3 板,其中 2 板几只资料里分不出)", "程序按这个题材的涨停只数、2 板以上只数、最高板推的"],
  ]);
});

test("资料里的行业写全名:东财的池子只给四个字;涨停原因标签不动;补全表和页面那份一样", async () => {
  const cell = (key: string, field: string, value: string, note?: string) => ev(key, field, value, { unit: "text", record_key: key, ...(note ? { note } : {}) });
  const out = withSectorNames({ source: SOURCES.facts!, gaps: [], settled: true, evidence: [
    ev("a", "theme_limit_up", 5, { unit: "只", record_key: "计算机设" }), ev("b", "theme_limit_up", 8, { unit: "只", record_key: "IT服务Ⅱ" }), ev("c", "theme_limit_up", 12, { unit: "只", record_key: "软件开发" }),
    cell("题材首封|000573", "event", "题材首封｜粤宏远Ａ（000573）｜房地产开 当日最早封板", "房地产开；10cm"),
    cell("605118", "first_board", "力鼎光电（605118）｜1板｜计算机设"), cell("603926", "first_board_reason", "机器人零部件+汽车零部件+电机轴"),
  ] });
  assert.deepEqual(out.evidence.map((e) => [e.record_key, e.value, e.note]), [
    ["计算机设备", 5, undefined], ["IT服务", 8, undefined], ["软件开发", 12, undefined],
    ["题材首封|000573", "题材首封｜粤宏远Ａ（000573）｜房地产开发 当日最早封板", "房地产开发；10cm"],
    ["605118", "力鼎光电（605118）｜1板｜计算机设备", undefined], ["603926", "机器人零部件+汽车零部件+电机轴", undefined],
  ]);
  const page = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../desktop/src/verticals/finance/shortline/sectorName.ts"), "utf8");
  assert.deepEqual([...page.slice(page.indexOf("const FULL = ["), page.indexOf("];")).matchAll(/"([^"]+)"/g)].map((m) => m[1]), SECTOR_NAMES);
  assert.deepEqual(["汽车零部", "化学制药", "电池Ⅱ"].map(sectorName), ["汽车零部件", "化学制药", "电池"]);
});

test("主线段:龙虎榜每条由程序按代码标上这只票今天的涨停原因;没涨停的、原因没取到的不标,编号和数值不动", () => {
  const ladder = { source: SOURCES.board_ladder!, gaps: [], settled: true as const, evidence: [
    ev("l1", "ladder_stock", "拓尔思（300229）｜1板｜首封 10:52:54｜开板 0 次｜数据安全+AI应用+网络安全", { unit: "text", record_key: "300229" }),
    ev("l2", "ladder_stock", "某北交所（920001）｜1板｜首封 —｜开板次数缺｜同花顺不收录北交所", { unit: "text", record_key: "920001" }),
    ev("l3", "ladder_stock", "没原因（600001）｜1板｜首封 09:31:00｜开板 0 次｜原因没取到", { unit: "text", record_key: "600001" }),
  ] };
  const dragon = { source: SOURCES.dragon!, gaps: [], settled: true as const, evidence: [
    ev("d1", "dragon_tiger_market_net_buy", 17200, { unit: "万元", record_key: "300229|日涨幅达到15%的前5只证券", note: "300229 拓尔思:日涨幅达到15%的前5只证券" }),
    ev("d1p", "dragon_tiger_market_change_pct", 20, { unit: "%", record_key: "300229|日涨幅达到15%的前5只证券" }),
    ev("d2", "dragon_tiger_market_net_buy", -15400, { unit: "万元", record_key: "000721|日振幅值达到15%的前5只证券", note: "000721 西安饮食:日振幅值达到15%的前5只证券" }),
    ev("d3", "dragon_tiger_market_net_buy", 100, { unit: "万元", record_key: "920001|x" }), ev("d4", "dragon_tiger_market_net_buy", 100, { unit: "万元", record_key: "600001|x" }),
  ] };
  const out = withDragonReasons(dragon, ladder, DATE);
  assert.equal(out.evidence[0]!.note, "300229 拓尔思:日涨幅达到15%的前5只证券;今天涨停,涨停原因:数据安全+AI应用+网络安全");
  assert.deepEqual(out.evidence.slice(1), dragon.evidence.slice(1), "涨跌幅那条、没涨停的、原因没取到的都原样");
  assert.deepEqual(out.evidence.map((e) => [e.id, e.value]), dragon.evidence.map((e) => [e.id, e.value]));
  // 几日累计的榜写明不是今天一天的数;天梯没取到时也写
  const three = ev("d5", "dragon_tiger_market_net_buy", 50400, { unit: "万元", record_key: "300229|连续三个交易日内，涨幅偏离值累计达到20%的证券", note: "300229 拓尔思:连续三个交易日内，涨幅偏离值累计达到20%的证券" });
  assert.deepEqual([ladder, undefined].map((l) => withDragonReasons({ ...dragon, evidence: [three] }, l, DATE).evidence[0]!.note), [
    `${three.note};这是三日累计的净额,不是今天一天的;今天涨停,涨停原因:数据安全+AI应用+网络安全`, `${three.note};这是三日累计的净额,不是今天一天的`,
  ]);
  assert.match(renderDossier([out], DATE).text, /龙虎榜净买额 = 1\.72亿元 \[ev-[0-9a-f]+\] — 300229 拓尔思:日涨幅达到15%的前5只证券;今天涨停,涨停原因:数据安全\+AI应用\+网络安全/);
  // 连板天梯没取到:只有一天的榜原样
  assert.deepEqual(withDragonReasons(dragon, undefined, DATE), dragon);
});

test("主线段:题材涨停股里哪几只上了龙虎榜、净买还是净卖,由程序按代码对好;只数对不上、有一份没取全就不写", () => {
  const stock = (code: string, name: string, reason: string) => ev(`s${code}`, "ladder_stock", `${name}（${code}）｜1板｜首封 09:31:00｜开板 0 次｜${reason}`, { unit: "text", record_key: code });
  const net = (code: string, value: number, list = "日涨幅达到15%的前5只证券") => ev(`d${code}${list}`, "dragon_tiger_market_net_buy", value, { unit: "万元", record_key: `${code}|${list}` });
  const theme = (tag: string, up: number) => [ev(`u-${tag}`, "topic_limit_up", up, { unit: "只", record_key: tag }), ev(`m-${tag}`, "topic_members", "略", { unit: "text", record_key: tag })];
  const themes = { source: SOURCES.themes!, gaps: [], settled: true as const, evidence: [...theme("数据安全", 3), ...theme("网络安全", 2), ...theme("创新药", 1), ...theme("归不齐", 2)] };
  const ladder = { source: SOURCES.board_ladder!, gaps: [], settled: true as const, evidence: [
    // 2026-12-21:三六零的原因里没有「数据安全」这个标签,模型两遍都把它算进去了;安恒信息净卖,没人提
    stock("300229", "拓尔思", "数据安全+AI应用+网络安全"), stock("688023", "安恒信息", "AI安全+数据安全+托管安全服务"), stock("300465", "高伟达", "数据安全"),
    stock("601360", "三六零", "AI安全+网络安全+纳米AI"), stock("600001", "药企", "创新药"), stock("600002", "单只", "归不齐"),
  ] };
  const rows = [net("601360", 25505.6), net("300229", 17169.1), net("300229", -900, "连续三个交易日内涨幅偏离值累计达到20%的证券"), net("000721", -15400), net("688023", -2257.7)];
  // 资料包只放得下头尾几条:中间那几条在 watchRows 里,照样对得上
  const dragon = { source: SOURCES.dragon!, gaps: ["龙虎榜(按净买额排):共 5 条记录,资料包只放了前 2 条,其余 3 条没放进来"], settled: true as const, evidence: rows.slice(0, 2), watchRows: rows };
  const out = withThemeDragon(themes, ladder, dragon, DATE);
  const got = out.evidence.filter((e) => e.field === "topic_dragon");
  assert.deepEqual(got.map((e) => [e.record_key, e.value]), [
    ["数据安全", "共 2 只,净买 1 只、净卖 1 只:拓尔思（300229）净买 1.72亿元(三日累计净卖 900万元)、安恒信息（688023）净卖 2257.7万元"],
    ["网络安全", "共 2 只,都是净买:三六零（601360）净买 2.55亿元、拓尔思（300229）净买 1.72亿元(三日累计净卖 900万元)"],
    ["创新药", "今天涨停的 1 只都没上龙虎榜"],
  ], "按标签归出来的只数和题材只数对不上的那个不写");
  assert.equal(got[0]!.note, "程序拿这个题材今天涨停的 3 只和当天全部龙虎榜按代码对的;几只净买几只净卖,按每只写在最前面的那个数算;不在这里的票不是这个题材的");
  assert.deepEqual(out.evidence.filter((e) => e.field !== "topic_dragon"), themes.evidence, "原来的证据一条不动");
  assert.match(renderDossier([out], DATE).text, /- 数据安全 题材涨停股里上龙虎榜的 = 共 2 只,净买 1 只、净卖 1 只:拓尔思（300229）净买 1\.72亿元\(三日累计净卖 900万元\)、安恒信息（688023）净卖 2257\.7万元 \[ev-[0-9a-f]{12}\]/);
  assert.match(renderPrompt("finance.review.section-mainline"), /照「题材涨停股里上龙虎榜的」写,由程序按代码对好了:说哪条线就照哪条线那一行,带上题材名;那一行里没有的票不要说成这条线上的,没有那一行就不写龙虎榜/);
  // 一只票上几张榜(2026-12-25):今天那张在前、三日累计写明;两条理由同一张榜的数只说一遍;只上了累计榜的排在后面,不和一天的数比大小
  const spans = withThemeDragon({ ...themes, evidence: theme("AI安全", 5) }, { ...ladder, evidence: ["002212", "603232", "002889", "600003", "600004"].map((c) => stock(c, `票${c}`, "AI安全")) }, { ...dragon, gaps: [], watchRows: [
    net("002212", 25200, "连续三个交易日内，涨幅偏离值累计达到20%的证券"), net("002212", 14500, "日涨幅偏离值达到7%的前5只证券"),
    net("603232", 3157.8, "有价格涨跌幅限制的日收盘价格涨幅偏离值达到7%的前五只证券"), net("603232", 3157.8, "有价格涨跌幅限制的日换手率达到20%的前五只证券"), net("603232", -7320, "非S证券连续三个交易日内收盘价格涨幅偏离值累计达到20%的证"),
    net("002889", 90000, "有价格涨跌幅限制的连续10个交易日内收盘价格涨幅偏离值累计达"), net("600003", 100, "日涨幅偏离值达到7%的前5只证券"), net("600003", -200, "日换手率达到20%的前5只证券"),
  ] }, DATE);
  assert.equal(spans.evidence.find((e) => e.field === "topic_dragon")!.value, "共 4 只,都是净买:票002212（002212）净买 1.45亿元(三日累计净买 2.52亿元)、票603232（603232）净买 3157.8万元(三日累计净卖 7320万元)、"
    + "票600003（600003）净买 100万元(另一张榜净卖 200万元)、票002889（002889）多日累计净买 9亿元");
  // 上榜的多:列净额最大的六只,总数照实写
  const many = Array.from({ length: 8 }, (_, i) => `60010${i}`);
  const big = withThemeDragon({ ...themes, evidence: theme("算力", 8) }, { ...ladder, evidence: many.map((c, i) => stock(c, `票${i}`, "算力")) }, { ...dragon, gaps: [], evidence: many.map((c, i) => net(c, (i - 4) * 1000)), watchRows: undefined }, DATE);
  assert.equal(big.evidence.find((e) => e.field === "topic_dragon")!.value, "共 8 只,净买 4 只、净卖 4 只,净额最大的 6 只:票0（600100）净卖 4000万元、票1（600101）净卖 3000万元、票7（600107）净买 3000万元、票2（600102）净卖 2000万元、票6（600106）净买 2000万元、票3（600103）净卖 1000万元");
  // 龙虎榜没取到、没出齐、没定稿,天梯没取到:分不清「没上榜」和「没取到」,一条都不写
  assert.equal(withThemeDragon(themes, ladder, undefined, DATE), themes);
  assert.equal(withThemeDragon(themes, undefined, dragon, DATE), themes);
  assert.equal(withThemeDragon(themes, ladder, { ...dragon, evidence: [], watchRows: undefined }, DATE), themes);
  assert.equal(withThemeDragon(themes, ladder, { ...dragon, settled: false }, DATE), themes);
  assert.equal(withThemeDragon(themes, ladder, { ...dragon, gaps: [...dragon.gaps, "龙虎榜(按净买额排):不完整"] }, DATE), themes);
});

test("题材对应的快讯:隔了多久写成人话;标题里看不出为什么配上的给出正文那句;首封之后的写明是之后;配不上的合成一句", () => {
  const one = (name: string, first_seal: string | null, lead_min: number | null, news: { time: string; title: string; via?: "题材" | "个股"; quote?: string }[]) => ({
    name, limit_up: 3, first_seal, members: [], earliest: news[0]?.time ?? null, lead_min, news: news.map((n, i) => ({ id: `${name}${i}`, source: "财联社", url: "", via: "题材" as const, ...n })),
  });
  const { evidence, gaps } = newsLines({ day: DATE, window: { from: "", to: "" }, coverage_from: null, matched: 4, notes: [], themes: [
    one("量子科技", "09:25:02", 2425, [
      { time: "2026-10-07 17:00:00", title: "某券商：量子计算加速落地" }, { time: `${DATE} 13:41:00`, title: "某地支持布局量子科技" },
    ]),
    one("网络安全", "09:31:06", 936, [{ time: "2026-10-08 17:55:00", title: "某公司收跌4%", quote: "某机构提醒注意网络安全漏洞" }]),
    one("央企", "09:30:33", 45, [{ time: `${DATE} 08:45:00`, title: `${"长".repeat(70)}`, via: "个股" }]),
    one("白酒", "09:41:43", null, []), one("算力", null, null, [{ time: `${DATE} 08:00:00`, title: "算力" }]), one("黄金", "09:30:00", 0, [{ time: `${DATE} 09:30:00`, title: "黄金" }]),
  ] }, DATE);
  const lead = Object.fromEntries(evidence.filter((e) => e.field === "theme_news_lead").map((e) => [e.record_key, [e.value, e.unit, e.note]]));
  assert.deepEqual(lead, {
    量子科技: ["1 天 16 小时", "text", "最早一条对应快讯 10-07 17:00,首只封板 09:25"], 网络安全: ["15 小时 36 分", "text", "最早一条对应快讯 10-08 17:55,首只封板 09:31"],
    央企: ["45 分钟", "text", `最早一条对应快讯 ${DATE.slice(5)} 08:45,首只封板 09:30`], 黄金: ["同一分钟", "text", `最早一条对应快讯 ${DATE.slice(5)} 09:30,首只封板 09:30`],
  });
  const rows = evidence.filter((e) => e.field === "theme_news").map((e) => e.value);
  assert.deepEqual(rows, [
    "10-07 17:00 某券商：量子计算加速落地", `${DATE.slice(5)} 13:41(在首只封板之后) 某地支持布局量子科技`, "10-08 17:55 某公司收跌4%(正文提到:某机构提醒注意网络安全漏洞)",
    `${DATE.slice(5)} 08:45 ${"长".repeat(60)}…`, `${DATE.slice(5)} 08:00 算力`, `${DATE.slice(5)} 09:30 黄金`,
  ]);
  assert.deepEqual(gaps, ["题材对应的快讯:白酒 没找到对应消息"]);
  assert.match(renderPrompt("finance.review.section-mainline"), /快讯写最早那条讲的是什么、比首只封板早多久\(照「消息到首只封板隔多久」写,不要自己算\);程序只按题材词和股票名配对,讲的不是这条线的事就不写/);
});

test("主线段:涨停最多的两个题材和其他题材重合几只由程序对好,放在它的个股后面;归不齐的题材不写,天梯没取全整条不写", () => {
  const stock = (code: string, reason: string) => ev(`s${code}`, "ladder_stock", `票${code}（${code}）｜1板｜首封 09:31:00｜开板 0 次｜${reason}`, { unit: "text", record_key: code });
  const theme = (tag: string, up: number) => [ev(`u-${tag}`, "topic_limit_up", up, { unit: "只", record_key: tag }), ev(`m-${tag}`, "topic_members", "略", { unit: "text", record_key: tag })];
  const ladder = { source: SOURCES.board_ladder!, gaps: [], settled: true as const, evidence: [
    stock("300229", "数据安全+AI应用+网络安全"), stock("688023", "AI安全+数据安全"), stock("300465", "数据安全"), stock("601360", "AI安全+网络安全+纳米AI"), stock("000573", "人形机器人"), stock("000555", "AI应用"),
  ] };
  // 题材那份没按只数排好也认得出谁最多
  const themes = { source: SOURCES.themes!, gaps: [], settled: true as const, evidence: [...theme("网络安全", 2), ...theme("数据安全", 3), ...theme("AI安全", 2), ...theme("人形机器人", 1)] };
  const out = withThemeOverlap(themes, ladder, DATE);
  const got = out.evidence.filter((e) => e.field === "topic_overlap");
  assert.deepEqual(got.map((e) => [e.record_key, e.value]), [
    ["网络安全", "数据安全 3 只里重合 1 只、AI安全 2 只里重合 1 只;和人形机器人不重合"], ["数据安全", "网络安全 2 只里重合 1 只、AI安全 2 只里重合 1 只;和人形机器人不重合"],
  ]);
  assert.equal(out.evidence[out.evidence.indexOf(got[1]!) - 1]!.id, id("m-数据安全"), "紧跟在数据安全的涨停个股后面");
  assert.match(renderDossier([out], DATE).text, /- 网络安全 和其他题材重合的涨停票 = 数据安全 3 只里重合 1 只、AI安全 2 只里重合 1 只;和人形机器人不重合 \[ev-[0-9a-f]{12}\] — 程序按今天涨停的票对的;一只票可以挂几个题材,各题材的只数不能相加/);
  // 归出来的只数对不上的题材跳过;最多的那个自己就对不上,整条不写
  const off = withThemeOverlap({ ...themes, evidence: [...theme("数据安全", 3), ...theme("网络安全", 2), ...theme("AI应用", 1)] }, ladder, DATE);
  assert.equal(off.evidence.find((e) => e.field === "topic_overlap")!.value, "网络安全 2 只里重合 1 只", "AI应用按标签归出 2 只、题材写 1 只,不提它");
  const wrong = { ...themes, evidence: [...theme("数据安全", 12), ...theme("网络安全", 2)] };
  assert.deepEqual(withThemeOverlap(wrong, ladder, DATE).evidence, wrong.evidence);
  assert.equal(withThemeOverlap(themes, undefined, DATE), themes);
  assert.equal(withThemeOverlap(themes, { ...ladder, settled: false }, DATE), themes);
  assert.match(renderPrompt("finance.review.section-mainline"), /几个题材是不是同一批票,照「和其他题材重合的涨停票」写:重合几只就写几只,只有 1 只也写「只重合 1 只」,不要写成不重合、不共用;一只票会挂几个题材,各题材的只数不要相加/);
});

test("主线段:昨天涨停的那批今天还剩几只由程序写明;只数和比例对不上、轮动没取到的只写明是昨天那批", () => {
  const rate = (tag: string, v: number, day = DATE) => ev(`r-${tag}${day}`, "topic_continuation_rate", v, { unit: "小数", record_key: tag, period: day });
  const up = (tag: string, v: number, day: string) => ev(`u-${tag}${day}`, "rotation_topic_limit_up", v, { unit: "只", record_key: tag, period: day });
  const themes = { source: SOURCES.themes!, gaps: [], settled: true as const, evidence: [
    { ...rate("人形机器人", 0.3333), note: "昨日 = 2026-10-08" }, rate("数据安全", 1), rate("网络安全", 0), rate("对不上", 0.4), rate("轮动没有", 0.5), rate("只有更早一天", 1),
  ] };
  const rotation = { source: SOURCES.rotation!, gaps: [], settled: true as const, evidence: [
    up("人形机器人", 9, "2026-10-07"), up("人形机器人", 3, "2026-10-08"), up("人形机器人", 10, DATE), up("数据安全", 1, "2026-10-08"), up("网络安全", 2, "2026-10-08"), up("对不上", 3, "2026-10-08"),
    up("只有更早一天", 2, "2026-10-07"),
  ] };
  const out = withYesterdayBase(themes, rotation, DATE);
  assert.deepEqual(out.evidence.map((e) => e.note), ["昨天涨停的 3 只里,今天仍涨停 1 只", "昨天涨停的 1 只里,今天仍涨停 1 只", "昨天涨停的 2 只里,今天仍涨停 0 只", ...Array(3).fill("说的是昨天涨停的那批")], "昨天那天的只数缺了,不拿更早一天的顶");
  assert.deepEqual(out.evidence.map((e) => [e.id, e.value]), themes.evidence.map((e) => [e.id, e.value]));
  assert.match(renderDossier([out], DATE).text, /人形机器人 前一日涨停当天仍涨停比例 = 33\.33% \[ev-[0-9a-f]+\] — 昨天涨停的 3 只里,今天仍涨停 1 只/);
  assert.deepEqual(withYesterdayBase(themes, undefined, DATE).evidence.map((e) => e.note), Array(6).fill("说的是昨天涨停的那批"));
});

test("板位结构那条由程序从连板天梯抄上各档几只:「4 板到 1 板各档都有票」这句对得上出处;编号不动,天梯没取到就原样", () => {
  const note = ev("n", "ladder_note", "全市场板位结构连续（注：跨题材，不代表同一题材内部有梯队）", { unit: "text", record_key: "board_structure" });
  const tier = (n: number, count: number, day = DATE) => ev(`c${n}${day}`, "ladder_tier_count", count, { unit: "只", record_key: `${n}板`, period: day });
  const ladder = { source: SOURCES.board_ladder!, gaps: [], settled: true as const, evidence: [tier(1, 77), tier(10, 1), tier(3, 5), tier(2, 9, "2026-10-08")] };
  const emotion = { source: SOURCES.emotion!, gaps: [], settled: true as const, evidence: [tier(10, 1), tier(3, 5), note] };
  const out = withTierCounts(emotion, ladder, DATE);
  assert.equal(out.evidence.at(-1)!.value, "全市场板位结构连续（注：跨题材，不代表同一题材内部有梯队）;各档:10板 1 只、3板 5 只、1板 77 只");
  assert.equal(out.evidence.at(-1)!.id, note.id);
  assert.deepEqual(out.evidence.slice(0, -1), emotion.evidence.slice(0, -1));
  assert.equal(withTierCounts(emotion, undefined, DATE), emotion);
});

test("各段的写法里写明:和近 10 日比的高低照程序排好的写", () => {
  assert.match(renderPrompt("finance.review.rules", { length_rule: "" }), /资料里有「近 10 日位置」的照它写,昨天的数也在那一行里,不要自己排/);
});

test("「不完整」后面写清少的是哪几样;报错原文和源字段名不带出来", () => {
  // 2026-12-25 试写 12-21 那天真实取回来的一份:八个指数少了北证50
  const real = { status: "partial", extra: { fallback_notes: ["沪深两市成交额:东财 RuntimeError,改用腾讯"] }, missing: [{ field: "index_close", period: "", reason: "北证50(899050) 没取到:新浪 ReadTimeout;东财 RuntimeError: push2delay.eastmoney.com HTTP 502" }] };
  assert.equal(partialNote(real), "(北证50 没取到)");
  assert.equal(partialNote({ extra: { degraded: "昨日涨停池样本不全（30/40）" }, missing: [{ reason: "3 只沪深涨停股没有涨停原因（600000、000001、000002）" }] }), "(昨日涨停池样本不全（30/40）;3 只沪深涨停股没有涨停原因（600000、000001、000002）)");
  const four = ["北证50", "科创50", "上证指数", "创业板指"].map((n) => ({ reason: `${n} 没取到:超时` }));
  assert.equal(partialNote({ missing: [...four, four[0]] }), "(北证50 没取到;科创50 没取到;上证指数 没取到;一共 4 处)");
  for (const env of [null, {}, { missing: [{ reason: "源字段 rzjme 缺失" }, null, { reason: 5 }] }]) assert.equal(partialNote(env), "");
});

test("读数量的是什么就写什么:日报和周报都不许把「跌超 5% 的 0 只」写成「亏钱面为 0」", () => {
  // 2026-12-21 的两份稿子都犯过:昨天的首板里还有 13 只没涨,一份写「整体没有亏钱面」,一份写「亏钱面为0」
  for (const kind of ["review", "weekly"] as const) assert.match(renderPrompt(`finance.${kind}.rules`, { length_rule: "" }), /「跌超 5% 的 0 只」不等于没有票亏钱,不写成「亏钱面为 0」/);
});

test("开场白不再要模型写「资料里没有」:有没有取到只看资料末尾那一栏,两句打架时稿子会替资料编缺口", () => {
  for (const kind of ["review", "weekly"] as const) {
    assert.doesNotMatch(renderPrompt(`finance.${kind}.preamble`), /写「资料里没有」/);
    assert.match(renderPrompt(`finance.${kind}.preamble`), /资料里没有的数不写,也不猜/);
    assert.match(renderPrompt(`finance.${kind}.rules`, { length_rule: "" }), /没取到什么,只看资料末尾「没取到或不完整的」那一栏/);
  }
});

test("近 10 日位置由程序排好:第几、比中位高还是低、最高最低;天数太少或今天没有数的不排", () => {
  const days = ["09-23", "09-24", "09-25", "09-28", "09-29", "09-30", "10-01", "10-02", "10-08", "10-09"].map((d) => `2026-${d}`);
  const line = (field: string, unit: string, values: number[], extra: Partial<Ev> = {}, on = days) => values.map((v, i) => ev(`${field}${on[i]}`, field, v, { unit, period: on[i]!, ...extra }));
  const f = { source: SOURCES.series!, gaps: [], settled: true as const, evidence: [
    // 2026-12-21 的六项读数:中位数 1.78% 被写成「高于近 10 日中位水平」,近 10 日中位其实是 1.86%
    ...line("money_effect_median_ret", "%", [3.02, -0.56, 2.29, 1.94, 3.04, -0.74, -1.09, 1.49, 2.32, 1.78]),
    ...line("limit_up_count", "只", [108, 53, 59, 57, 50, 40, 32, 48, 50, 86]),
    ...line("promotion_rate", "小数", [0.22, 0.105, 0.184, 0.239, 0.238, 0.143, 0.118, 0.222, 0.2, 0.075], { record_key: "1进2" }),
    ...line("loss_deep5_count", "只", [0, 9, 2, 3, 0, 8, 7, 1, 7, 0]),
    ...line("broken_rate", "小数", [0.2, 0.3, 0.4], {}, days.slice(-3)),
    ...line("ladder_highest", "板", [4, 5, 4, 5, 4, 3, 3, 3, 3], {}, days.slice(0, 9)),
  ] };
  const out = withSeriesRank(f, DATE);
  const got = out.evidence.filter((e) => e.field === "series_rank");
  assert.deepEqual(got.map((e) => [e.record_key, e.value]), [
    ["前一日涨停股当天涨跌中位数", "今天 1.78%,昨天 2.32%,从高到低第 6(共 10 天),低于近 10 日中位 1.86%;最高 3.04%,最低 -1.09%"],
    ["涨停家数", "今天 86只,昨天 50只,从高到低第 2(共 10 天),高于近 10 日中位 51.5只;最高 108只,最低 32只"],
    ["1进2 晋级率", "今天 7.5%,昨天 20%,从高到低第 10(共 10 天),低于近 10 日中位 19.2%;最高 23.9%,最低 7.5%"],
    ["前一日涨停股当天跌超 5% 只数", "今天 0只,昨天 7只,从高到低并列第 8(共 10 天),低于近 10 日中位 2.5只;最高 9只,最低 0只"],
  ], "只有 3 天的、今天没有数的不排");
  assert.deepEqual(out.evidence.slice(got.length), f.evidence, "放在最前面,逐天的原样");
  assert.match(renderDossier([out], DATE).text, /- 涨停家数 近 10 日位置 = 今天 86只,昨天 50只,从高到低第 2\(共 10 天\),高于近 10 日中位 51\.5只;最高 108只,最低 32只 \[ev-[0-9a-f]{12}\]/);
  // 昨天那天没取到:不写昨天,不拿前天的顶
  const day = (d: string, status: "ok" | "failed"): DataPrint => ({ name: "近 10 日读数", endpoint: "cn_shortline_daily", args: { date: d }, day: d, status, fetched_at: "", n: 0, hash: "", pick: { upto: DATE } });
  const gone = withSeriesRank({ ...f, prints: days.map((d) => day(d, d === "2026-10-08" ? "failed" : "ok")), evidence: f.evidence.filter((e) => e.period !== "2026-10-08") }, DATE);
  assert.equal(gone.evidence.find((e) => e.record_key === "涨停家数")!.value, "今天 86只,从高到低第 2(共 9 天),高于近 9 日中位 53只;最高 108只,最低 32只");
  const few = { ...f, evidence: f.evidence.filter((e) => e.field === "broken_rate") };
  assert.equal(withSeriesRank(few, DATE), few);
});

test("明日验证建议:今天的读数已经到头、这个方向下一个交易日不可能出现的不采用(不为它重写),并写明", () => {
  const text = ["定性:修复", "```json", JSON.stringify([
    { metric: "deep_loss_count", direction: "down", reason: "如果比今天继续下降,说明亏钱面没有扩散,修复得到确认" },
    { metric: "promotion_1to2", direction: "up", reason: "如果比今天回升,说明首板接力恢复,修复得到确认" },
    { metric: "broken_rate", direction: "up", reason: "如果比今天上升,说明分歧加大,今天的分歧得到确认" },
    { metric: "money_effect_median", direction: "down", reason: "如果比今天回落,说明赚钱效应收敛,今天的分歧得到确认" },
  ]), "```"].join("\n");
  // 2026-12-21:昨日涨停股跌超 5% 的 0 家 —— 「下降」要再少 5 家以上,不可能
  const p = parseConditions(text, undefined, { deep_loss_count: 0, promotion_1to2: 0.075, broken_rate: 0.97, money_effect_median: -3 });
  assert.deepEqual(p.conditions.map((c) => `${c.metric}:${c.direction}`), ["promotion_1to2:up", "money_effect_median:down"]);
  assert.equal(p.dropped.impossible, 2);
  assert.match(p.note, /2 条写的方向下一个交易日不可能出现\(今天的读数已经到头\),没采用/);
  // 没给当天读数(周报、旧调用)照旧不拦
  assert.equal(parseConditions(text).conditions.length, 4);
  // 边界:只数要比「变了才算变」的幅度多才降得下去;比率同理不会超过 1;涨跌幅没有边界;读数没取到不拦
  assert.equal(reachable("deep_loss_count", "down", 5), false);
  assert.equal(reachable("deep_loss_count", "down", 6), true);
  assert.equal(reachable("deep_loss_count", "up", 0), true);
  assert.equal(reachable("deep_loss_count", "flat", 0), true);
  assert.equal(reachable("highest_board", "down", 1), true);
  assert.equal(reachable("promotion_1to2", "up", 0.96), false);
  assert.equal(reachable("promotion_1to2", "down", 0.05), false);
  assert.equal(reachable("money_effect_median", "down", -9.9), true);
  assert.equal(reachable("deep_loss_count", "down", null), true);
});

test("龙头段:昨天 2 板以上的票今天几只晋级、几只断板、断板里谁最弱,由程序合成一行;两档或名单对不上的那半不写", () => {
  const rung = (key: string, base: number | null, promoted: number | null) => [
    ...(base === null ? [] : [ev(`e-b-${key}`, "promotion_base", base, { unit: "只", record_key: key })]),
    ...(promoted === null ? [] : [ev(`e-p-${key}`, "promotion_promoted", promoted, { unit: "只", record_key: key })]),
  ];
  const emotion = (rows: Ev[]) => ({ source: SOURCES.emotion!, gaps: [], settled: true as const, evidence: rows });
  const tier = (n: number, count: number, base: number, promoted: number) => [
    ev(`c${n}`, "ladder_tier_count", count, { unit: "只", record_key: `${n}板` }),
    ev(`b${n}`, "ladder_tier_base", base, { unit: "只", record_key: `${n}板` }), ev(`p${n}`, "ladder_tier_promoted", promoted, { unit: "只", record_key: `${n}板` }),
  ];
  const fell = (code: string, name: string, was: string, ret: number | null) => [
    ev(`f${code}`, "ladder_fell", `${name}（${code}）｜昨日 ${was}｜今天没涨停`, { unit: "text", record_key: code }),
    ...(ret === null ? [] : [ev(`r${code}`, "ladder_fell_ret", ret, { unit: "%", record_key: code })]),
  ];
  const ladder = (rows: Ev[]) => ({ source: SOURCES.board_ladder!, gaps: [], settled: true as const, evidence: rows });
  // 2026-12-21:昨天 2 板 8 只晋级 5 只、3 板 2 只晋级 1 只(模型自己加成过 9 只);3 板的汇源通信 +1.78%,2 板的茂硕电源 +0.12% 才是最弱的;首板没接上的不算
  const counts = emotion([...rung("1进2", 40, 3), ...rung("2进3", 8, 5), ...rung("3板以上晋级", 2, 1), ...rung("整体", 50, 9), ev("s", "consec_premium_sample", 10, { unit: "只" })]);
  const real = [
    ...tier(4, 1, 2, 1), ...fell("000586", "汇源通信", "3板", 1.78),
    ...tier(3, 5, 8, 5), ...fell("001317", "三羊马", "2板", 3.07), ...fell("000881", "中广核技", "2板", 2.62), ...fell("002660", "茂硕电源", "2板", 0.12),
    ...tier(2, 3, 40, 3), ...fell("300056", "中创环保", "1板", -6.67),
  ];
  const out = withMultiBoards(ladder(real), counts, DATE);
  assert.deepEqual([out.evidence[0]!.field, out.evidence[0]!.value], ["multi_board_today", "一共 10 只,6 只晋级、4 只断板;断板里今天最弱的是茂硕电源（002660）昨天 2 板,今天涨跌幅 0.12%"]);
  assert.deepEqual(out.evidence.slice(1), real, "原来的证据一条不动");
  // 稿子里这几个数标的是同一个编号,都对得上
  const d = renderDossier([out], DATE), cite = `[${out.evidence[0]!.id}]`;
  assert.match(d.text, /\n- 前一日 2 板以上的票今天 = 一共 10 只,6 只晋级/);
  const a = auditText(`昨天 2 板以上的 10 只里 6 只晋级、4 只断板${cite},断板里最弱的茂硕电源今天涨 0.12%${cite}。`, d.scaled, d.byId);
  assert.deepEqual([a.loose, a.bound > 0], [0, true]);
  const line = (rows: Ev[], e = counts) => { const x = withMultiBoards(ladder(rows), e, DATE).evidence[0]; return x?.field === "multi_board_today" ? x.value : null; };
  // 并列最弱的都写;全部晋级、全部断板照实说
  const three = (promoted: number) => emotion([...rung("2进3", 3, promoted), ...rung("3板以上晋级", 0, 0)]);
  assert.equal(line([...tier(3, 1, 3, 1), ...fell("000001", "甲", "2板", -2), ...fell("000002", "乙", "2板", -2)], three(1)), "一共 3 只,1 只晋级、2 只断板;断板里今天最弱的是甲（000001）昨天 2 板、乙（000002）昨天 2 板,今天涨跌幅 -2%");
  assert.equal(line([...tier(3, 3, 3, 3)], three(3)), "一共 3 只,全部晋级");
  assert.equal(line([...tier(3, 0, 3, 0), ...fell("000001", "甲", "2板", -2), ...fell("000002", "乙", "2板", 1), ...fell("000003", "丙", "2板", 3)], three(0)), "一共 3 只,全部断板;断板里今天最弱的是甲（000001）昨天 2 板,今天涨跌幅 -2%");
  // 有一只没有涨跌幅(停牌)、没接上的只数和「基数 - 晋级」对不上、没有基数、和情绪那份的断板只数对不上:只写只数,不说谁最弱
  const only = "一共 3 只,1 只晋级、2 只断板";
  assert.equal(line([...tier(3, 1, 3, 1), ...fell("000001", "甲", "2板", -2), ...fell("000002", "乙", "2板", null)], three(1)), only);
  assert.equal(line([...tier(3, 1, 4, 1), ...fell("000001", "甲", "2板", -2), ...fell("000002", "乙", "2板", 1)], three(1)), only);
  assert.equal(line([ev("c3", "ladder_tier_count", 1, { unit: "只", record_key: "3板" }), ...fell("000001", "甲", "2板", -2)], three(1)), only);
  assert.equal(line([...tier(3, 1, 2, 1), ...fell("000001", "甲", "2板", -2)], three(1)), only);
  // 两档缺一项、晋级的比基数多、和「前一日 2 板以上只数」对不上:不写只数,名单齐的照说谁最弱
  const weakOnly = "断板 4 只;断板里今天最弱的是茂硕电源（002660）昨天 2 板,今天涨跌幅 0.12%";
  assert.equal(line(real, emotion([...rung("2进3", 8, 5), ...rung("3板以上晋级", null, 1)])), weakOnly);
  assert.equal(line(real, emotion([...rung("2进3", 8, 9), ...rung("3板以上晋级", 2, 1)])), weakOnly);
  assert.equal(line(real, emotion([...rung("2进3", 8, 5), ...rung("3板以上晋级", 2, 1), ev("s", "consec_premium_sample", 11, { unit: "只" })])), weakOnly);
  // 昨天根本没有 2 板以上的,两份都没有:不写
  assert.equal(line([...tier(2, 3, 40, 39), ...fell("300056", "中创环保", "1板", -6.67)], emotion([...rung("2进3", 0, 0), ...rung("3板以上晋级", 0, 0)])), null);
  assert.match(renderPrompt("finance.review.section-leader"), /这几样都在「前一日 2 板以上的票今天」那一行里,程序数好、挑好了,照它写,都标那一行的编号;那一行没写的就不说,不要自己加、自己挑/);
});

test("情绪段:昨天涨停的票按板位看今天由程序合成两行,换掉原来那二十来行;有一档加不回去就原样留着", () => {
  const RESULTS = ["晋级涨停", "收红", "小跌", "跌超5%", "跌停"];
  const rows = (tiers: Record<string, number[]>) => Object.entries(tiers).flatMap(([tier, counts]) => [
    ...counts.map((n, i) => ev(`fb-${tier}-${i}`, "feedback_count", n, { unit: "只", record_key: `${tier}|${RESULTS[i]}` })),
    ev(`ft-${tier}`, "feedback_tier_total", counts.reduce((x, y) => x + y, 0), { unit: "只", record_key: tier }), ev(`fr-${tier}`, "feedback_tier_promotion_rate", 0.1, { unit: "小数", record_key: tier }),
  ]);
  const seal = ev("seal", "seal_total", 86, { unit: "只" }), facts = (evidence: Ev[]) => ({ source: SOURCES.facts!, gaps: [], settled: true as const, evidence });
  const of = (tiers: Record<string, number[]>) => withYesterdayByTier(facts([seal, ...rows(tiers)]), DATE).evidence;
  // 2026-12-21:没收涨的 13 只全是昨天的首板(稿子写成过「亏钱的一头没在昨天涨停这批票上」「其余板位没放进资料包」)
  const real = of({ "2板": [5, 3, 0, 0, 0], 首板: [3, 24, 13, 0, 0], "3板": [1, 1, 0, 0, 0] });
  assert.deepEqual(real.map((e) => [e.field, e.value]), [
    ["feedback_losers", "13 只,全是昨天的首板,没有跌超 5% 的"],
    ["feedback_by_tier", "3 板 2 只里再涨停 1 只、其余收涨 1 只;2 板 8 只里再涨停 5 只、其余收涨 3 只;首板 40 只里再涨停 3 只、其余收涨 24 只、没收涨 13 只"],
    ["seal_total", 86],
  ]);
  assert.match(renderDossier([facts(real)], DATE).text, /^### 盘面事实\n- 前一日涨停的票今天没收涨的 = 13 只,全是昨天的首板,没有跌超 5% 的 \[ev-[0-9a-f]{12}\] — 平盘也算没收涨;.*\n- 前一日涨停的票按昨天板位看今天 = 3 板 2 只里.* — 程序数的,各档都在这里:昨天最高 3 板\n- 涨停总数/);
  // 跌停的算进「跌超 5%」;分在几档的写清每档多少只里多少只,多的在前
  assert.equal(of({ 首板: [2, 10, 5, 2, 1], "5板": [0, 0, 0, 0, 1], "2板": [1, 1, 1, 0, 0] })[0]!.value,
    "10 只:昨天首板的 20 只里 8 只、昨天 5 板的 1 只里 1 只、昨天 2 板的 3 只里 1 只,其中跌超 5% 的 4 只(首板 3 只、5 板 1 只)");
  assert.equal(of({ 首板: [1, 2, 0, 3, 0], "3板": [1, 0, 0, 0, 0] })[0]!.value, "3 只,全是昨天的首板,其中跌超 5% 的 3 只");
  assert.equal(of({ 首板: [1, 2, 0, 0, 0], "3板": [0, 0, 1, 0, 0] })[0]!.value, "1 只,全是昨天的 3 板,没有跌超 5% 的");
  assert.equal(of({ 首板: [3, 4, 0, 0, 0], "2板": [1, 0, 0, 0, 0] })[0]!.value, "一只都没有,昨天涨停的 8 只今天全部收涨");
  // 没用上定稿记录那天多一档「昨日炸板」:不是涨停股,单说
  const live = of({ 首板: [0, 2, 1, 0, 0], 昨日炸板: [1, 2, 3, 1, 0] });
  assert.deepEqual(live.slice(0, 2).map((e) => e.value), ["1 只,全是昨天的首板,没有跌超 5% 的", "首板 3 只里收涨 2 只、没收涨 1 只;另外,昨日炸板 7 只里再涨停 1 只、其余收涨 2 只、没收涨 4 只"]);
  assert.match(String(live[1]!.note), /昨天全是首板$/);
  // 有一档加不回只数、少一种结果、认不出的结果、整组没取到:原样
  const broken = rows({ 首板: [3, 24, 13, 0, 0] });
  for (const list of [[...broken.slice(0, 5), ev("ft", "feedback_tier_total", 41, { unit: "只", record_key: "首板" })], broken.slice(1), [...broken, ev("odd", "feedback_count", 1, { unit: "只", record_key: "首板|停牌" })], []]) {
    const same = facts([seal, ...list]);
    assert.equal(withYesterdayByTier(same, DATE), same);
  }
  assert.match(renderPrompt("finance.review.section-cycle"), /照资料里的「前一日涨停的票今天没收涨的」写/);
});

test("龙头段:连板天梯每只票写明在哪一档(「10天6板」这种写法前面补上连板数);本来就是「N板」的不动,编号不动", () => {
  const stock = (code: string, text: string) => ev(`s${code}`, "ladder_stock", text, { unit: "text", record_key: code });
  const rows = [
    ev("c4", "ladder_tier_count", 1, { unit: "只", record_key: "4板" }), stock("002045", "国光电器（002045）｜10天6板｜首封 09:30:09｜开板 18 次｜AI智能硬件+端侧AI"),
    ev("c3", "ladder_tier_count", 5, { unit: "只", record_key: "3板" }), stock("002368", "太极股份（002368）｜3板｜首封 09:30:18｜开板 0 次｜算力网+数据安全"),
    ev("c2", "ladder_tier_count", 3, { unit: "只", record_key: "2板" }), stock("000888", "峨眉山Ａ（000888）｜9天5板｜首封 09:31:39｜开板 2 次｜综艺+冰雪旅游"),
  ];
  const out = withLadderTiers({ source: SOURCES.board_ladder!, gaps: [], settled: true, evidence: rows, watchRows: rows }, DATE);
  assert.deepEqual(out.evidence.filter((e) => e.field === "ladder_stock").map((e) => String(e.value).split("｜")[1]), ["4板(10天6板)", "3板", "2板(9天5板)"]);
  assert.deepEqual(out.evidence.map((e) => e.id), rows.map((e) => e.id));
  assert.deepEqual(out.watchRows, out.evidence, "给自选对照用的那份一起改");
  assert.match(renderDossier([out], DATE).text, /国光电器（002045）｜4板\(10天6板\)｜首封 09:30:09｜开板 18 次｜AI智能硬件\+端侧AI/);
  // 昨天涨停、今天没接上的:排在 3 板那一档下面的昨天是 2 板,排在 2 板那一档下面的昨天是首板
  const fell = (code: string, name: string, was: string) => ev(`f${code}`, "ladder_fell", `${name}（${code}）｜昨日 ${was}｜今天没涨停`, { unit: "text", record_key: code });
  const gone = [ev("c3", "ladder_tier_count", 0, { unit: "只", record_key: "3板" }), fell("002660", "茂硕电源", "2板"), fell("000001", "某只", "7天4板"),
    ev("c2", "ladder_tier_count", 0, { unit: "只", record_key: "2板" }), fell("000721", "西安饮食", "13天8板"), fell("300056", "中创环保", "1板")];
  assert.deepEqual(withLadderTiers({ source: SOURCES.board_ladder!, gaps: [], settled: true, evidence: gone }, DATE).evidence.filter((e) => e.field === "ladder_fell").map((e) => String(e.value).split("｜")[1]),
    ["昨日 2板", "昨日 2板(7天4板)", "昨日 1板(13天8板)", "昨日 1板"]);
  // 前面没有档位行(资料不全)的原样
  const lone = [stock("002045", "国光电器（002045）｜10天6板｜首封 09:30:09｜开板 18 次｜AI智能硬件")];
  assert.deepEqual(withLadderTiers({ source: SOURCES.board_ladder!, gaps: [], settled: true, evidence: lone }, DATE).evidence, lone);
});

test("龙头段:首板只给只数,不逐只列;全天没有 2 板以上的就留着(最高标在首板里)", () => {
  const stock = (code: string, text: string, period = DATE) => ev(`s${code}`, "ladder_stock", text, { unit: "text", record_key: code, period });
  const tier = (n: number, count: number, note?: string) => ev(`c${n}`, "ladder_tier_count", count, { unit: "只", record_key: `${n}板`, ...(note ? { note } : {}) });
  const high = [tier(2, 1), stock("000888", "峨眉山Ａ（000888）｜2板(9天5板)｜首封 09:31:39｜综艺")];
  const low = [tier(1, 2), stock("603051", "鹿山新材（603051）｜1板(3天2板)｜首封 09:32:12｜人形机器人"), stock("600234", "科新发展（600234）｜1板｜首封 09:30:17｜算力租赁")];
  const f = (evidence: Ev[]) => ({ source: SOURCES.board_ladder!, gaps: [], settled: true as const, evidence });
  const out = withoutFirstBoards(f([...high, ...low]), DATE);
  assert.deepEqual(out.evidence.map((e) => e.record_key), ["2板", "000888", "1板"]);
  const text = renderDossier([out], DATE).text;
  assert.match(text, /- 1板 该档只数 = 2只 \[ev-[0-9a-f]{12}\] — 首板只给只数,没有逐只列/);
  assert.doesNotMatch(text, /鹿山新材|科新发展/);
  const all = f(low); assert.equal(withoutFirstBoards(all, DATE), all, "一只 2 板以上的都没有");
  const none = f([]); assert.equal(withoutFirstBoards(none, DATE), none);
});

test("龙头段:最高连板比前一日高了、平了还是低了由程序比好(前一日最高板从各档基数推);前一日涨停池没取到就不写", () => {
  const tier = (n: number, count: number, base: number | null) => [
    ev(`c${n}`, "ladder_tier_count", count, { unit: "只", record_key: `${n}板` }),
    ...(base === null ? [] : [ev(`b${n}`, "ladder_tier_base", base, { unit: "只", record_key: `${n}板` })]),
  ];
  const ladder = (highest: number | null, rows: ReturnType<typeof ev>[]) => ({
    source: SOURCES.board_ladder!, gaps: [], settled: true as const,
    evidence: [...(highest === null ? [] : [ev("h", "ladder_highest", highest, { unit: "板" })]), ...rows],
  });
  const first = (highest: number | null, rows: ReturnType<typeof ev>[]) => withHighestChange(ladder(highest, rows), DATE).evidence[0]!;
  // 2026-12-21:今天最高 4 板;4 板这一档的基数 2 只 = 前一日 3 板有 2 只,前一日最高 3 板
  const real = [...tier(4, 1, 2), ...tier(3, 5, 8), ...tier(2, 3, 40), ...tier(1, 77, null)];
  const up = first(4, real);
  assert.deepEqual([up.field, up.value, up.note], ["ladder_highest_change", "今天 4 板,前一日 3 板,高 1 板", "程序拿今天的最高连板和前一日涨停池里的最高连板比的"]);
  assert.deepEqual(withHighestChange(ladder(4, real), DATE).evidence.slice(1), ladder(4, real).evidence, "原来的证据一条不动");
  assert.match(renderDossier([withHighestChange(ladder(4, real), DATE)], DATE).text, /- 最高连板较前一日 = 今天 4 板,前一日 3 板,高 1 板 \[ev-[0-9a-f]{12}\]/);
  // 前一日的最高标今天断板:那一档今天 0 只、基数照样在
  assert.equal(first(3, [...tier(6, 0, 1), ...tier(3, 2, 4), ...tier(2, 5, 30)]).value, "今天 3 板,前一日 5 板,低 2 板");
  assert.equal(first(4, [...tier(5, 0, 1), ...tier(4, 1, 3)]).value, "今天 4 板,前一日 4 板,持平");
  const none = (highest: number | null, rows: ReturnType<typeof ev>[]) => withHighestChange(ladder(highest, rows), DATE).evidence.some((e) => e.field === "ladder_highest_change");
  // 前一日涨停池没取到(一档基数都没有)、今天最高板没取到、今天一只涨停都没有:都不写
  assert.equal(none(4, [...tier(4, 1, null), ...tier(3, 5, null)]), false);
  assert.equal(none(null, real), false);
  assert.equal(none(0, real), false);
  assert.match(renderPrompt("finance.review.section-leader"), /资料里的「最高连板较前一日」由程序比好了,照它写并标它的编号;资料里没有就不说空间变没变,不要自己推/);
});

test("今天的主线给龙头段:从题材轮动里挑今天涨停最多的四个,用原编号;没取到要说", () => {
  const rot = (name: string, v: number, day = DATE) => ev(`r${name}${day}`, "rotation_topic_limit_up", v, { unit: "只", record_key: name, period: day });
  const f = { source: SOURCES.rotation!, gaps: [], settled: null, evidence: [rot("甲", 3), rot("乙", 19), rot("丙", 5), rot("丁", 1), rot("戊", 9), rot("己", 30, "2026-10-08"), rot("庚", 0),
    ev("s乙", "rotation_topic_status", "连续 5 天以上", { unit: "text", record_key: "乙", period: `2026-09-30..${DATE}` })] };
  const b = mainlineBrief(f, DATE);
  assert.deepEqual(b.evidence.map((e) => `${e.record_key}${e.value}`), ["乙19", "戊9", "丙5", "甲3", "乙连续 5 天以上"]);
  assert.equal(b.evidence[0]!.id, id(`r乙${DATE}`));
  assert.match(mainlineBrief(undefined, DATE).gaps[0]!, /题材轮动没取到/);
});

test("资料包里写成文字的数也算出处:理由里的阈值、首封时间、标题后面写的条数;日期、编号、模型看不到的取材说明不算", () => {
  const d = renderDossier([{
    source: SOURCES.dragon!,
    evidence: [
      ev("d1", "dragon_tiger_market_net_buy", 18758.2, { unit: "万元", record_key: "300821|日涨幅达到15%的前5只证券", note: "300821 东岳硅材:日涨幅达到15%的前5只证券" }),
      ev("d2", "topic_first_seal", "133925", { unit: "text", record_key: "AI漫剧", note: "该题材第一只涨停的首封时间（HHMMSS）" }),
      ev("d3", "topic_count", "266", { unit: "text", note: "不是时刻的 6 位以内文字照原样" }),
    ],
    gaps: ["龙虎榜(按净买额排):共 82 条记录,资料包只放了前 20 条和后 10 条,其余 52 条没放进来", "行业资金流:这个来源只给当天,复盘 2026-10-09 时没有", "昨日涨停:有 27 家没取到涨跌"],
    listed: "一共 82 条,这里列了前 20 条和后 10 条",
    settled: true,
  }], DATE);
  assert.match(d.text, /^### 龙虎榜\(按净买额排\) — 一共 82 条,这里列了前 20 条和后 10 条\n/);
  assert.equal(d.gaps.length, 3, "两种话都留着给页面");
  assert.ok(!d.values.includes(52), "取材说明不给模型,里面的数也不算出处");
  assert.match(d.text, /AI漫剧 题材首只封板时间 = 13:39:25 \[/, "HHMMSS 写成时刻");
  assert.match(d.lines.get(id("d2"))!, / = 13:39:25 \(2026-10-09\)/, "「查看依据」同一种写法");
  assert.match(d.text, /有涨停的题材数 = 266 \[/);
  for (const n of [18758.2, 15, 39, 25, 82, 27, 266]) assert.ok(d.values.includes(n), `${n} 应在出处里:${JSON.stringify(d.values)}`);
  assert.ok(!d.values.includes(133925), "6 位原样不进出处,正文里不会这么写");
  // 和核对正文同一个取数规则:日期整段不算
  for (const n of [2026, 9, -10, -9]) assert.ok(!d.values.includes(n), `${n} 不该算出处:${JSON.stringify(d.values)}`);
  // 端到端:照着这些写的数不再算「没交代出处」
  const a = auditText("东岳硅材因日涨幅达15%上榜;首封在 13:39:25;龙虎榜一共 82 条", d.values);
  assert.equal(a.loose, 0, JSON.stringify(a));
});

test("自选:按代码从连板天梯、首板、龙虎榜、成交额前十里挑原证据;哪儿都没出现的单列一行;没自选写缺口", () => {
  const src = (key: string) => ({ ...SOURCES.themes!, key });
  const f = (key: string, evidence: Ev[]) => [key, { source: src(key), evidence, gaps: [], settled: true }] as const;
  const ladder = ev("w1", "ladder_member", "格尔软件", { unit: "text", record_key: "3|603232" });
  const dragon = ev("w2", "dragon_tiger_market_net_buy", 1, { unit: "万元", record_key: "603232|x" });
  const other = ev("w3", "ladder_member", "别的", { unit: "text", record_key: "2|000001" });
  const fetched = new Map([f("board_ladder", [ladder, other]), f("dragon", [dragon]), f("themes", [ev("w4", "topic_limit_up", 1, { record_key: "600825" })])]);
  const r = watchHits(["sh603232", "600825 新华传媒", "坏的"], fetched as never, DATE);
  assert.deepEqual(r.evidence.slice(0, 2).map((e) => e.id), [ladder.id, dragon.id], "用原编号,不另起");
  assert.equal(r.evidence.length, 3, "题材里出现的不算(只看个股名单)");
  assert.equal(r.evidence[2]!.field, "watch_unknown");
  assert.match(r.gaps.join(""), /覆盖|未定稿/);
  const rows = Array.from({length: 21}, (_,i) => ev(String(i), "dragon", 1, { record_key: String(600000 + i), period: DATE }));
  const capped = selectEvidence(SOURCES.dragon!, rows, DATE);
  const full = new Map([["dragon", { source: SOURCES.dragon!, watchRows: rows, evidence: capped.kept, gaps: capped.gaps, settled: true }]]);
  assert.equal(watchHits(["600012"], full, DATE).evidence[0]!.id, rows[12]!.id);
  assert.equal(watchHits(["600012"], full, "2000-01-01").evidence[0]!.field, "watch_unknown");
  assert.equal(r.evidence[2]!.record_key, "600825");
  assert.deepEqual(watchHits([], fetched as never, DATE).gaps, ["自选:还没有自选股"]);
  // 程序拼的证据:同样内容同样编号
  assert.equal(synthEvidence(DATE, "a", "b", 1, "只").id, synthEvidence(DATE, "a", "b", 1, "只").id);
  assert.notEqual(synthEvidence(DATE, "a", "b", 1, "只").id, synthEvidence(DATE, "a", "b", 2, "只").id);
  assert.match(synthEvidence(DATE, "a", "b", 1, "只").id, /^ev-[0-9a-f]{12}$/);
});

// ── 正文核对 ──
test("引用:资料包里有的给出原行,编出来的编号单列;同一编号只算一次", () => {
  const lines = new Map([[id("a"), "A 行"], [id("b"), "B 行"]]);
  const c = citationsOf(`x[${id("a")}] y[${id("a")}] z[ev-deadbeef0000] w[${id("b")}]`, lines);
  assert.deepEqual(c.cited, [{ id: id("a"), line: "A 行" }, { id: id("b"), line: "B 行" }]);
  assert.deepEqual(c.unknown, ["ev-deadbeef0000"]);
});

test("明日验证建议:取最后一个 json 块并从正文拿掉;不在清单 / 方向不对 / 重复 / 超 4 条的丢掉并说明;格式坏了不采用", () => {
  const good = parseConditions([
    "汇总正文。", "```json", JSON.stringify([
      { metric: "limit_up_count", direction: "up", reason: "如果涨停继续增加,说明情绪延续" },
      { metric: "凭感觉", direction: "up" },
      { metric: "broken_rate", direction: "sideways" },
      { metric: "limit_up_count", direction: "down" },
      { metric: "broken_rate", direction: "down" },
      { metric: "highest_board", direction: "flat" },
      { metric: "deep_loss_count", direction: "down" },
      { metric: "promotion_1to2", direction: "up" },
    ]), "```",
  ].join("\n"));
  assert.equal(good.body, "汇总正文。");
  assert.deepEqual(good.conditions.map((c) => `${c.metric}:${c.direction}`), ["limit_up_count:up", "broken_rate:down", "highest_board:flat", "deep_loss_count:down"]);
  assert.equal(good.conditions[0]!.reason, "如果涨停继续增加,说明情绪延续");
  assert.match(good.note, /另有 4 条/);
  assert.deepEqual(parseConditions("正文\n```json\n[]\n```"), { body: "正文", conditions: [], note: "", dropped: { against: 0, shape: 0, gate: 0, threshold: 0, unsourced: 0, impossible: 0 } });
  assert.match(parseConditions("正文\n```json\n{oops\n```").note, /格式不对/);
  assert.match(parseConditions("正文\n```json\n{\"metric\":\"limit_up_count\"}\n```").note, /格式不对/);
  assert.deepEqual([parseConditions("只有正文").body, parseConditions("只有正文").note], ["只有正文", "AI 没给明日验证建议"]);
});

test("明日验证建议:写的是推翻今天判断的方向不采用(记下来的话判断对了反而算没成立),写明丢了几条,不为它重写;后半句才提推翻的照收", () => {
  const kept = [
    { metric: "limit_up_count", direction: "up", reason: "如果涨停家数继续上升,说明发酵继续;如果明显回落,说明单日脉冲,定性被推翻。" },
    { metric: "promotion_1to2", direction: "up", reason: "如果比今天回升，说明首板接力修复，支持修复的定性；继续下降则推翻。" },
    { metric: "market_limit_down", direction: "flat", reason: "如果跟今天持平,说明亏钱面没有扩散,修复得到确认" },
  ];
  const against = [
    { metric: "deep_loss_count", direction: "up", reason: "如果跌超5%家数比今天增多，说明亏钱面从零扩散，修复定性被推翻。" },
    { metric: "theme_concentration", direction: "down", reason: "如果头部题材集中度下降,说明双线无接力,主线不成立" },
  ];
  const p = parseConditions(`定性:修复\n\`\`\`json\n${JSON.stringify([against[0], ...kept, against[1]])}\n\`\`\``, undefined, { deep_loss_count: 0 });
  assert.deepEqual(p.conditions.map((c) => c.metric), kept.map((c) => c.metric));
  assert.equal(p.dropped.against, 2);
  assert.match(p.note, /^2 条写的是推翻今天判断的方向\(记下来的话,判断对了反而算没成立\),没采用$/);
  assert.match(renderPrompt("finance.review.section-summary", { max_conditions: "4", metric_list: "" }), /每条都写支持今天定性的那个方向,不写会推翻它的/);
});

test("明日验证建议的理由也过核对:写了门槛、带没来源的数、带建议口吻的只丢那一条;整组写在一行里也不连累别的", () => {
  const list = [
    { metric: "promotion_1to2", direction: "up", reason: "如果 1 进 2 回到 20% 以上,说明修复确认" },
    { metric: "broken_rate", direction: "down", reason: "炸板率从 88% 继续降,说明封板变稳" },
    { metric: "limit_up_count", direction: "up", reason: "明天可以打板,涨停继续增加" },
    { metric: "deep_loss_count", direction: "down", reason: "如果跌超 5% 的只数比今天的 9 只继续减少,说明止损盘在减少[ev-aaaaaaaaaaaa]" },
  ];
  const r = parseConditions(`正文\n\`\`\`json\n${JSON.stringify(list)}\n\`\`\``, [{ v: 9, scale: 1 }]);
  assert.deepEqual(r.conditions, [{ metric: "deep_loss_count", direction: "down", reason: "如果跌超 5% 的只数比今天的 9 只继续减少,说明止损盘在减少" }]);
  assert.deepEqual(r.dropped, { shape: 0, gate: 1, threshold: 1, unsourced: 1, impossible: 0, against: 0 });
  assert.match(r.note, /1 条的理由写了具体门槛/); assert.match(r.note, /1 条的理由里有资料里没有的数/); assert.match(r.note, /1 条的理由带买卖建议口吻/);
});

test("写法检查:标签行、篇幅、证据编号括号、演算过程;括号写错的编号直接改正,不为它重写", () => {
  const S = { tags: ["结论"], max: 100 };
  assert.deepEqual(shapeProblems("结论:修复。\n正文。", S), []);
  assert.deepEqual(shapeProblems("结论：修复。", S), [], "全角冒号也认");
  assert.match(shapeProblems("正文。", S)[0]!, /缺「结论:」/);
  assert.match(shapeProblems("结论:\n正文。", S)[0]!, /缺「结论:」/, "标签后面是空的不算写了");
  assert.match(shapeProblems(`结论:${"长".repeat(120)}`, S)[0]!, /122 字,太长|12\d 字,太长/);
  assert.match(shapeProblems("结论:涨停 3 只 ev-aaaaaaaaaaaa。", S)[0]!, /证据编号没有写成/);
  assert.match(shapeProblems("结论:中位 2.32%?不,是低于昨天。", S)[0]!, /演算过程/);
  assert.match(shapeProblems("定性:修复\n要点:x", { tags: ["定性", "要点", "回看", "存疑"], max: 100 })[0]!, /缺「回看:」「存疑:」/);
  assert.equal(tidyText("**结论:**涨停 3 只[ev-2e7e7b23b140},炸板【ev-2e7e7b23b141】、[ev-2e7e7b23b142, ev-2e7e7b23b143]。"),
    "结论:涨停 3 只[ev-2e7e7b23b140],炸板[ev-2e7e7b23b141]、[ev-2e7e7b23b142, ev-2e7e7b23b143]。");
  // 标签写重的(2026-12-25 三遍里有一遍):不收拾的话页面会把「自选:无」当成一条内容摆出来
  assert.equal(tidyText("定性:修复\n回看:昨天没写验证,资料包也无对账记录,回看:无。\n自选：自选：无。\n存疑:存疑:首板晋级偏冷。\n要点:要点:涨停 3 只"),
    "定性:修复\n回看:无\n自选:无。\n存疑:首板晋级偏冷。\n要点:涨停 3 只");
  // 忘了填编号、照格式留下的占位去掉;空的 [] 是「不提验证建议」,留着
  assert.equal(tidyText("要点:涨停由昨天的 50 只[x]升至 86 只[ev-2e7e7b23b140],炸板[ev-编号]、跌停[ev]、晋级【编号】。\n```json\n[]\n```"), "要点:涨停由昨天的 50 只升至 86 只[ev-2e7e7b23b140],炸板、跌停、晋级。\n```json\n[]\n```");
  const plain = "回看:昨天 2 条成立,空间判断错了。\n自选:无\n存疑:存疑的是晋级率";
  assert.equal(tidyText(plain), plain, "写对的一个字不动");
});

test("汇总里又写一行「明日验证」:建议在页面上有自己的一块,正文里不说两遍", () => {
  const block = "```json\n[{\"metric\":\"limit_up_count\",\"direction\":\"up\",\"reason\":\"如果增加,说明修复延续\"}]\n```";
  const p = parseConditions(`定性:修复\n存疑:无\n明日验证:看涨停家数能否守住高位。\n\n${block}`);
  assert.deepEqual([p.body, p.conditions.length], ["定性:修复\n存疑:无", 1]);
  assert.equal(parseConditions("定性:修复\n明日验证:看涨停家数。").body, "定性:修复\n明日验证:看涨停家数。", "没给建议那一块时,正文照留");
});

test("正文格式:要有中文;编号、网址、代码块不算英文", () => {
  assert.equal(formatOk(""), false);
  assert.equal(formatOk("I will now analyze the dossier and write the section."), false);
  assert.equal(formatOk(`涨停 69 只[${id("x")}],见 https://example.com/aaaaaaaaaaaaaaaaaaaa`), true);
});

// ── 整条链路:假取数器 + 假 AI ──
const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1] if '--endpoint' in a else 'fetch_trade_calendar'
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'args':args})+'\n')
key=args.get('date') or args.get('trade_date') or args.get('end') or '*'
env=cfg.get(ep,{}).get(key) or cfg.get(ep,{}).get('*')
if env is None: print(json.dumps({'status':'failed','reason':'假取数器没这份','evidence':[]})); sys.exit(3)
print(json.dumps(env)); sys.exit(2 if env.get('status')=='partial' else 0)
`;
type Cfg = Record<string, Record<string, unknown>>;
function fakeCtx(): ServiceContext & { setCfg(c: Cfg): void; calls(): { ep: string; args: Record<string, unknown> }[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-review-"));
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), FAKE);
  fs.writeFileSync(path.join(scripts, "fetch_trade_calendar.py"), FAKE);   // 交易日历单独一个脚本
  const dataRoot = path.join(repo, ".local");
  fs.mkdirSync(path.join(dataRoot, "ledger"), { recursive: true });
  return {
    repoRoot: repo, dataRoot, python: PY, node: process.execPath,
    setCfg: (c) => fs.writeFileSync(path.join(repo, "cfg.json"), JSON.stringify(c)),
    calls: () => { try { return fs.readFileSync(path.join(repo, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } },
  };
}
const cleanup = (ctx: ServiceContext) => fs.rmSync(ctx.repoRoot, { recursive: true, force: true });
const ok = (evidence: Ev[], extra: Record<string, unknown> = {}) => ({ status: "ok", extra: { settled: true, ...extra }, evidence });

const E = {
  lu: ev("lu", "limit_up_count", 69, { unit: "只" }),
  br: ev("br", "broken_rate", 0.2, { unit: "小数" }),
  prev: ev("prev", "limit_up_count", 57, { unit: "只", period: "2026-10-08" }),
  cyc: ev("cyc", "cycle_phase", "分歧", { unit: "text" }),
  fact: ev("fact", "event_ret", 3.5, { unit: "%", record_key: "昨日涨停" }),
  theme: ev("theme", "topic_limit_up", 4, { unit: "只", record_key: "固态电池" }),
  first: ev("first", "first_seal", "092500", { unit: "text", record_key: "002058" }),
  ladder: ev("ladder", "ladder_highest", 4, { unit: "板" }),
  turn: ev("turn", "turnover_amount", 16028123330.46, { unit: "元", record_key: "stock|300750" }),
  amt: ev("amt", "market_amount_total", 2077100295691.36, { unit: "元", record_key: `amount|${DATE}` }),
  margin: ev("margin", "market_financing_net_buy", 14187560664, { unit: "元", period: "2026-10-08", record_key: "margin|2026-10-08" }),
  daily: ev("daily", "limit_up_count", 69, { unit: "只", record_key: "daily" }),
  marginLate: ev("marginLate", "market_financing_net_buy", 999, { unit: "元", period: "2026-10-12", record_key: "margin|2026-10-12" }),
};
const CFG: Cfg = {
  cn_shortline_emotion: { [DATE]: ok([E.lu, E.br]) },
  cn_shortline_cycle: { [DATE]: ok([E.cyc, E.prev]) },
  cn_shortline_facts: { [DATE]: ok([E.fact]) },
  cn_shortline_themes: { [DATE]: ok([E.theme]) },
  cn_shortline_firstboard: { [DATE]: ok([E.first]) },
  cn_shortline_board_ladder: { [DATE]: ok([E.ladder]) },
  cn_shortline_daily: { [DATE]: ok([E.daily]) },
  cn_shortline_turnover_top: { [DATE]: ok([E.turn]) },
  em_market_trend: { [DATE]: ok([E.amt]) },
  em_market_margin: { "*": ok([E.margin, E.marginLate]) },
  em_board_fund_flow: { "*": ok([ev("bf", "board_net", 1, { period: "2026-10-10" })]) },
  // 龙虎榜、题材轮动、快讯、昨晚的验证、交易日窗口:假取数器里没有 → 各自记缺口
};

/** 假 AI:按会话名里的分段 id 给正文;记下每次收到的消息 */
function fakeTurn(texts: Partial<Record<string, string | ((n: number) => string)>>): TurnFn & { seen: { session: string; message: string }[] } {
  const seen: { session: string; message: string }[] = [];
  const counts = new Map<string, number>();
  const fn = (async (message: string, session: string) => {
    seen.push({ session, message });
    const sec = Object.keys(texts).find((k) => new RegExp(`-${k}(-format-retry)?$`).test(session));
    if (!sec) throw new Error(`没给 ${session} 准备正文`);
    const n = (counts.get(sec) ?? 0) + 1; counts.set(sec, n);
    const t = texts[sec]!;
    return typeof t === "function" ? t(n) : t;
  }) as TurnFn & { seen: typeof seen };
  fn.seen = seen;
  return fn;
}
const SUMMARY = `定性:发酵,两段说法一致\n要点:今天涨停 69 只[${E.lu.id}],情绪和题材说的是同一件事。\n回看:无\n自选:无\n存疑:无\n\`\`\`json\n${JSON.stringify([
  { metric: "limit_up_count", direction: "up", reason: "如果涨停继续增加,说明情绪延续" }, { metric: "凭感觉", direction: "up" }])}\n\`\`\``;
const TEXTS = {
  cycle: `结论:情绪在升温。\n涨停 69 只[${E.lu.id}],比前一天多 69-57=12 只;炸板率 20%[${E.br.id}]。另见[ev-deadbeef0000]。`,
  mainline: `结论:一条线。\n固态电池涨停 4 只[${E.theme.id}]。`,
  leader: `结论:空间没打开。\n最高标 4 板[${E.ladder.id}],算式 4+1=6。`,
  capital: `结论:成交放大。\n两市成交额 20771 亿元[${E.amt.id}];融资净买入 141.9 亿元[${E.margin.id}],这是前一交易日的数。`,
  summary: SUMMARY,
};

test("视图已登记、带写动作;日期不对不取数", async () => {
  assert.ok(listViews().some((v) => v.id === "shortline_review" && v.label === "AI 复盘"));
  assert.equal(FINANCE_LEDGER_KINDS.shortline_review?.label, "AI 复盘");
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    await assert.rejects(shortlineReview(ctx, { date: "2026-02-31" }, sig()), (e: unknown) => e instanceof ServiceError && e.code === "bad_query");
    for (const date of ["2026-02-31", "2026-10-11", ""]) {
      await assert.rejects(startReview(ctx, { date }, sig(), NOW, fakeTurn({})), (e: unknown) => e instanceof ServiceError && e.code === "bad_request", date);
    }
    await assert.rejects(shortlineReviewAct(ctx, { action: "rerun", date: DATE }, sig()), (e: unknown) => e instanceof ServiceError && e.code === "bad_request");
    const v = await shortlineReview(ctx, { date: DATE }, sig());
    assert.deepEqual(v.sections.map((s) => s.label), ["情绪周期", "主线", "龙头与空间", "资金", "汇总"]);
    assert.deepEqual([v.versions, v.runs, v.dates], [[], [], []]);
    assert.equal(v.metrics.length, 8);
    assert.deepEqual(ctx.calls(), []);
  } finally { cleanup(ctx); }
});

test("没接 AI 不取数;情绪数据没取到不开工、也不调 AI", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    await assert.rejects(shortlineReviewAct(ctx, { action: "start", date: DATE, executionMode: "direct" }, sig()),
      (e: unknown) => e instanceof ServiceError && e.code === "agent_required");
    assert.deepEqual(ctx.calls(), []);
    ctx.setCfg({ ...CFG, cn_shortline_emotion: {} });
    const turn = fakeTurn(TEXTS);
    await assert.rejects(startReview(ctx, { date: DATE }, sig(), NOW, turn), (e: unknown) => e instanceof ServiceError && e.code === "no_data" && /假取数器没这份/.test(e.message));
    assert.deepEqual(turn.seen, []);
  } finally { cleanup(ctx); }
});

test("链路:各段只看自己的证据;之后的数不进;只给当天的来源不取;核对算式和编号;汇总拆出建议;存一版", async () => {
  const ctx = fakeCtx();
  try {
    // 主线的几份资料(题材、首板、轮动、龙虎榜、快讯)都没取到 → 这一段跳过
    ctx.setCfg({ ...CFG, cn_shortline_themes: {}, cn_shortline_firstboard: {} });
    const turn = fakeTurn(TEXTS);
    const started = await startReview(ctx, { date: DATE, ai: "Claude 订阅\u0007" }, sig(), NOW, turn);
    assert.equal(started.done, false);
    assert.equal(started.stages.find((s) => s.id === "mainline")!.status, "skipped");
    await assert.rejects(startReview(ctx, { date: DATE }, sig(), NOW, turn), (e: unknown) => e instanceof ServiceError && e.code === "review_busy");
    const r = await reviewFinished(started.id);

    assert.equal(r.outcome, "completed");
    assert.deepEqual(r.stages.map((s) => `${s.id}:${s.status}`), ["cycle:done", "mainline:skipped", "leader:done", "capital:done", "summary:done"]);
    assert.match(r.stages[1]!.error!, /资料都没取到.*假取数器没这份/);
    // 行业资金和复盘页读同一份、按日期取;没取到时东财那份只给当天,复盘 10-09 不拿它顶,缺口也只说一条
    assert.ok(ctx.calls().some((c) => c.ep === "cn_review_industry_close") && !ctx.calls().some((c) => c.ep === "em_board_fund_flow" || c.ep === "sina_board_flow"));
    assert.equal(r.gaps.filter((g) => g.startsWith("行业资金流")).length, 1);
    assert.match(r.gaps.find((g) => g.startsWith("行业资金流"))!, /^行业资金流\(申万一级.*没取到\(假取数器没这份/);
    assert.ok(r.gaps.some((g) => /两融余额.*去掉了 1 条 2026-10-09 之后/.test(g)));

    const msg = (sec: string) => turn.seen.find((x) => x.session.endsWith(`-${sec}`))!.message;
    assert.ok(msg("cycle").includes(E.lu.id) && msg("cycle").includes(E.cyc.id) && msg("cycle").includes(E.daily.id) && !msg("cycle").includes(E.amt.id), "情绪周期只看情绪和近几日读数");
    assert.ok(msg("capital").includes(E.margin.id) && !msg("capital").includes(E.marginLate.id), "复盘日之后的两融不进资料包");
    assert.ok(!msg("capital").includes(E.lu.id));
    assert.ok(msg("leader").includes(E.ladder.id) && msg("leader").includes(E.lu.id));
    assert.match(msg("cycle"), /复盘日:2026-10-09/);
    assert.doesNotMatch(msg("cycle"), /还没收盘/);
    const sum = msg("summary");
    assert.ok(sum.includes(TEXTS.cycle) && sum.includes(TEXTS.leader), "汇总看到各段正文");
    assert.match(sum, /这些分项跳过了,原因如下;别当它们不存在,也别说成没写成】\n- 主线:资料都没取到,这一段不写/, "跳过的写原因,不说成没写成");
    assert.doesNotMatch(sum, /没写成,别当它们不存在】/, "没有真没写成的段");
    assert.match(sum, /每段只看到自己那几块数据/);
    assert.ok(sum.includes("【资料包") && sum.includes(E.daily.id) && !sum.includes(E.turn.id), "汇总有自己的小资料包:近几日读数、昨晚验证、自选");
    // 没自选、昨天没写验证是取材说明:页面照样列,不给模型(写法里说了没有就写「无」)
    assert.ok(r.gaps.includes("自选:还没有自选股"));
    assert.doesNotMatch(sum, /还没有自选股/);
    // 先结论后依据:分项第一行「结论:」;汇总按「定性 / 要点 / 存疑」逐行写(页面拿这几行做层级),金额换成亿 / 万亿
    assert.match(msg("cycle"), /第一行写「结论:」/);
    assert.doesNotMatch(msg("cycle"), /定性:/);
    assert.match(sum, /\n定性:.*\n要点:[\s\S]*\n回看:[\s\S]*\n自选:[\s\S]*\n存疑:/);
    assert.match(sum, /理由里不写任何数字和门槛/);
    assert.equal(new Set(turn.seen.map((x) => x.session)).size, turn.seen.length, "每段一个新会话");

    const s = Object.fromEntries(r.stages.map((x) => [x.id, x]));
    assert.deepEqual(s.cycle!.unknown_cites, ["ev-deadbeef0000"]);
    assert.deepEqual(s.cycle!.cited!.map((c) => c.id), [E.lu.id, E.br.id]);
    assert.match(s.cycle!.cited![0]!.line, /涨停家数 = 69只 \(2026-10-09\)/);
    assert.equal(s.cycle!.audit!.bad_math.length, 0);
    assert.deepEqual(s.leader!.audit!.bad_math.map((b) => [b.stated, b.recomputed]), [[6, 5]], "4+1=6 要标出来");
    assert.equal(s.capital!.audit!.loose, 0, "亿元换算对得上元");
    assert.deepEqual(s.summary!.cited!.map((c) => c.id), [E.lu.id], "汇总的编号对照前面各段的资料包");
    assert.doesNotMatch(s.summary!.text, /```/);
    assert.deepEqual(r.conditions, [{ metric: "limit_up_count", direction: "up", reason: "如果涨停继续增加,说明情绪延续" }]);
    assert.match(r.conditions_note, /另有 1 条/);

    assert.ok(r.saved_id); assert.equal(r.save_error, null);
    const saved = (await ledgerList(ctx, "shortline_review")).shortline_review!;
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.ai, "Claude 订阅");
    assert.equal(saved[0]!.settled, true);
    // 溯源:记下这次用到的提示词版本(注入的 turn 没有大脑标识,就不写 model)
    assert.ok((saved[0]!.prompt_refs as string[]).includes(promptRef("finance.review.section-summary")));
    assert.ok(!("model" in saved[0]!));
    const v = await shortlineReview(ctx, { date: DATE }, sig());
    assert.equal(v.versions.length, 1);
    assert.equal(v.versions[0]!.sections.find((x) => x.id === "cycle")!.text, TEXTS.cycle);
    assert.deepEqual(v.versions[0]!.conditions, r.conditions);
    assert.deepEqual(v.dates, [{ date: DATE, count: 1 }]);
    assert.equal(v.runs[0]!.id, r.id);
    assert.deepEqual((await shortlineReview(ctx, { date: "2026-10-08" }, sig())).versions, []);

    // 再写一版:不覆盖,新的在前
    const r2 = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, fakeTurn(TEXTS))).id);
    const v2 = await shortlineReview(ctx, { date: DATE }, sig());
    assert.deepEqual(v2.versions.map((x) => x.id), [r2.saved_id, r.saved_id]);
  } finally { cleanup(ctx); }
});

test("周五写的复盘:正文和验证建议里的「明天」存下来是「下周一」;周四写的照旧", async () => {
  const say = async (day: string, now: Date) => {
    const ctx = fakeCtx();
    try {
      ctx.setCfg(Object.fromEntries(Object.entries(CFG).map(([k, v]) => [k, v[DATE] ? { [day]: ok((v[DATE] as { evidence: Ev[] }).evidence.map((e) => ({ ...e, period: day }))) } : v])));
      const r = await reviewFinished((await startReview(ctx, { date: day }, sig(), now, fakeTurn({
        ...TEXTS, cycle: `结论:情绪在升温。\n涨停 69 只[${E.lu.id}],如果明天继续增加,说明还在升温。`, summary: SUMMARY.replace("如果涨停继续增加", "如果明天涨停继续增加"),
      }))).id);
      const saved = (await shortlineReview(ctx, { date: day }, sig())).versions[0]!;
      return [saved.sections.find((x) => x.id === "cycle")!.text.split("\n")[1]!.replace(/\[.*?\]/, ""), r.conditions[0]!.reason];
    } finally { cleanup(ctx); }
  };
  assert.deepEqual(await say(DATE, NOW), ["涨停 69 只,如果下周一继续增加,说明还在升温。", "如果下周一涨停继续增加,说明情绪延续"], "2026-10-09 是周五");
  assert.deepEqual(await say("2026-10-08", new Date("2026-10-08T12:00:00Z")), ["涨停 69 只,如果明天继续增加,说明还在升温。", "如果明天涨停继续增加,说明情绪延续"]);
});

test("主线、龙头两段看到的题材按题材线数,和复盘页说的是同一条;前几天的天梯列不出来就照旧按单个标签,并写明", async () => {
  const real = JSON.parse(fs.readFileSync(path.join(REPO, "desktop/test/fixtures/theme-lines-2026-12.json"), "utf8")) as { days: { date: string; total: number; stocks: [string, string, number, string | null, string][] }[] };
  const day = "2026-12-24", now = new Date("2026-12-24T12:00:00Z"), on = (e: Ev, d = day): Ev => ({ ...e, period: d });
  const ladder = (d: (typeof real.days)[number]) => ok([on(E.ladder, d.date), ...d.stocks.map(([code, name, boards, , tags]) => on(ev(`l${d.date}${code}`, "ladder_stock", `${name}（${code}）｜${boards}板｜首封 093000｜开板 0 次｜${tags}`, { unit: "text", record_key: code }), d.date))],
    { result: { date: d.date, ladder: { available: true, total_limit_up: d.total, levels: [{ boards: 1, stocks: d.stocks.map(([code, name, boards, first, tags]) => ({ code, name, boards, first_seal: first, tags: tags.split("+") })) }] } } });
  const byTag = on(ev("robot", "topic_limit_up", 19, { unit: "只", record_key: "人形机器人" }));
  const cfg: Cfg = { ...Object.fromEntries(Object.entries(CFG).map(([k, v]) => [k, v[DATE] ? { [day]: ok((v[DATE] as { evidence: Ev[] }).evidence.map((e) => on(e))) } : v])),
    cn_shortline_themes: { [day]: ok([byTag]) }, cn_shortline_theme_rotation: { [day]: ok([on(ev("rot", "rotation_topic_limit_up", 19, { unit: "只", record_key: "人形机器人" }))]) },
    cn_shortline_board_ladder: Object.fromEntries(real.days.map((d) => [d.date, ladder(d)])) };
  const run = async (listed: boolean) => {
    const ctx = fakeCtx();
    try {
      ctx.setCfg(cfg);
      if (listed) writeStockCache(ctx, null, "index-days", real.days.map((d) => d.date), now.getTime());
      const turn = fakeTurn({ ...TEXTS, mainline: "结论:一条线。" });
      const r = await reviewFinished((await startReview(ctx, { date: day }, sig(), now, turn)).id);
      return { gaps: r.gaps, msg: (sec: string) => turn.seen.find((x) => x.session.endsWith(`-${sec}`))!.message };
    } finally { cleanup(ctx); }
  };
  const got = await run(true);
  assert.match(got.msg("mainline"), /### 当日题材\(按题材线\)[\s\S]*- 机器人 题材涨停只数 = 36只/);
  assert.match(got.msg("mainline"), /- 机器人 题材当天涨停只数 = 4只 \(2026-12-23\)/);
  assert.match(got.msg("mainline"), /- 机器人 并了哪些写法 = 人形机器人 19 只/);
  assert.ok(!got.msg("mainline").includes(byTag.id), "按单个标签数的那条不再给模型");
  assert.match(got.msg("leader"), /- 最高标在哪条线 = 广东鸿图 3 板,在「机器人」这条线里/);
  assert.match(got.msg("leader"), /- 机器人 题材当天涨停只数 = 36只/);
  assert.ok(!got.gaps.some((g) => g.startsWith("题材线:")));
  const bare = await run(false);
  assert.ok(bare.msg("mainline").includes(byTag.id));
  assert.ok(bare.gaps.some((g) => /^题材线:没排出来\(.+\),下面的题材按单个涨停原因标签数,同一条线可能被拆成几个$/.test(g)), bare.gaps.join(" | "));
  assert.doesNotMatch(bare.msg("leader"), /最高标在哪条线 =/);
});

test("自选那几行带得上连板数、几日累计和涨停原因;首板不逐只列也照样对得上", async () => {
  const ctx = fakeCtx();
  try {
    const stock = (code: string, text: string) => ev(`s${code}`, "ladder_stock", text, { unit: "text", record_key: code });
    const tier = (n: number, count: number) => ev(`c${n}`, "ladder_tier_count", count, { unit: "只", record_key: `${n}板` });
    ctx.setCfg({ ...CFG,
      cn_shortline_board_ladder: { [DATE]: ok([E.ladder, tier(4, 1), stock("002045", "国光电器（002045）｜10天6板｜首封 09:30:09｜开板 18 次｜AI智能硬件"), tier(1, 1), stock("002212", "天融信（002212）｜1板｜首封 09:31:00｜开板 0 次｜AI安全")]) },
      em_daily_dragon_tiger: { [DATE]: ok([ev("dt", "dragon_tiger_market_net_buy", 2.52e8, { unit: "元", record_key: "002212|连续三个交易日内，涨幅偏离值累计达到20%的证券" })]) } });
    for (const [symbol, name] of [["002045", "国光电器"], ["002212", "天融信"]]) await ledgerUpsert(ctx, { kind: "watch", record: { symbol, name } });
    const turn = fakeTurn(TEXTS);
    await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, turn)).id);
    const msg = (sec: string) => turn.seen.find((x) => x.session.endsWith(`-${sec}`))!.message;
    assert.match(msg("summary"), /国光电器（002045）｜4板\(10天6板\)｜/);
    assert.match(msg("summary"), /天融信（002212）｜1板｜/);
    assert.match(msg("summary"), /2\.52亿元 .*这是三日累计的净额,不是今天一天的;今天涨停,涨停原因:AI安全/);
    assert.doesNotMatch(msg("leader"), /天融信/);
  } finally { cleanup(ctx); }
});

test("同时点开工:取资料那几秒里也占名额;同一天只开一份、合计不超上限;没开成的放回名额", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    const turn = fakeTurn(TEXTS);
    const isCode = (code: string) => (r: PromiseSettledResult<unknown>) => r.status === "rejected" && r.reason instanceof ServiceError && r.reason.code === code;
    // 同一天两次几乎同时:只有一份开得成
    const same = await Promise.allSettled([startReview(ctx, { date: DATE }, sig(), NOW, turn), startReview(ctx, { date: DATE }, sig(), NOW, turn)]);
    assert.equal(same.filter((r) => r.status === "fulfilled").length, 1);
    assert.ok(same.some(isCode("review_busy")));
    const first = same.find((r) => r.status === "fulfilled")! as PromiseFulfilledResult<Awaited<ReturnType<typeof startReview>>>;
    // 已有一份在写,再同时点两天:第二天还在取资料时第三天就满了
    const more = await Promise.allSettled([startReview(ctx, { date: "2026-10-08" }, sig(), NOW, turn), startReview(ctx, { date: "2026-10-07" }, sig(), NOW, turn)]);
    assert.ok(isCode("no_data")(more[0]!), "10-08 没情绪数据,取完资料后不开");
    assert.ok(isCode("capacity_full")(more[1]!), "10-08 取资料时占着名额");
    // 10-08 没开成,名额放回:再开 10-07 走到取资料那一步(没数据),不是名额满
    await assert.rejects(startReview(ctx, { date: "2026-10-07" }, sig(), NOW, turn), (e: unknown) => e instanceof ServiceError && e.code === "no_data");
    await reviewFinished(first.value.id);
  } finally { cleanup(ctx); }
});

test("还没收盘:提示 AI 并存成未收盘版;申万那份收盘后才有,当天先用东财的并说明", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({
      ...CFG,
      cn_shortline_emotion: { "2026-10-12": { status: "partial", extra: { settled: false, degraded: "这一天还没收盘" }, evidence: [{ ...E.lu, period: "2026-10-12" }] } },
      em_board_fund_flow: { "*": ok([ev("emflow", "board_main_net_today", 4937162754.74, { unit: "元", period: "2026-10-12", record_key: "industry|BK0473", note: "非银金融 排名 1" })]) },
    });
    const turn = fakeTurn(TEXTS);
    const now = new Date("2026-10-12T06:00:00Z");
    const r = await reviewFinished((await startReview(ctx, { date: "2026-10-12" }, sig(), now, turn)).id);
    assert.equal(r.settled, false);
    assert.match(turn.seen[0]!.message, /这一天还没收盘/);
    assert.ok(r.gaps.some((g) => /情绪四项:不完整\(这一天还没收盘\)/.test(g)));
    assert.ok(r.gaps.some((g) => /改用行业资金流\(一级行业,东财主力净额,正数净流入、负数净流出\)/.test(g)), r.gaps.join("\n"));
    assert.ok(turn.seen.find((x) => x.session.endsWith("-capital"))!.message.includes(`- 非银金融 行业主力净额 = 49.37亿元 [${id("emflow")}] — 排名 1`));
    const saved = (await ledgerList(ctx, "shortline_review")).shortline_review![0]!;
    assert.equal(saved.settled, false);
    // 数据指纹:改用了候补,申万那份带全名记成没取到(出来以后能说「现在取到了」),东财那份单独记
    const fp = (saved.data_fingerprint as DataPrint[]).filter((p) => ["cn_shortline_emotion", "cn_review_industry_close", "em_board_fund_flow"].includes(p.endpoint));
    assert.deepEqual(fp.map((p) => [p.endpoint, p.name, p.status, p.day]), [
      ["cn_shortline_emotion", "情绪四项", "partial", "2026-10-12"],
      ["cn_review_industry_close", "行业资金流（申万一级,收盘净额最高和最低各 8 个,正数净流入、负数净流出）", "failed", "2026-10-12"],
      ["em_board_fund_flow", "行业资金流（东财主力净额）", "ok", "2026-10-12"],
    ]);
  } finally { cleanup(ctx); }
});

test("数据指纹:每一版记下各数据源用到的证据摘要;之后补全、更新过才提示,没新快照的跳过;旧版没指纹不提示;查看不取数", async () => {
  const ctx = fakeCtx();
  try {
    const dragon = (n: number) => ok(Array.from({ length: n }, (_, i) => ev(`dt${i}`, "dragon_tiger_market_net_buy", 100 - i, { unit: "万元", record_key: `60000${i}|日涨幅偏离值达7%` })));
    // 生成时:东财涨停池少给了 3 只(情绪四项不完整,这种不存快照);龙虎榜只出了 5 条
    const partial = { status: "partial", extra: { settled: true, degraded: "东财涨停池少给了 3 只" }, evidence: [{ ...E.lu, value: 66 }, E.br] };
    ctx.setCfg({ ...CFG, cn_shortline_emotion: { [DATE]: partial }, em_daily_dragon_tiger: { [DATE]: dragon(5) } });
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "688981", name: "中芯国际" } });
    const r = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, fakeTurn(TEXTS))).id);
    assert.ok(r.saved_id);
    const rec = (await ledgerList(ctx, "shortline_review")).shortline_review![0]!;
    const fp = rec.data_fingerprint as DataPrint[];
    // 资料包里每个取数单元一项(按各段用到的顺序);题材快讯、昨晚对账、自选是程序拼的,都不记
    assert.deepEqual(fp.map((p) => `${p.endpoint} ${p.name}`), [
      "cn_shortline_emotion 情绪四项", "cn_shortline_daily 近 10 个交易日的情绪读数", "cn_shortline_cycle 情绪周期", "cn_shortline_facts 盘面事实",
      "cn_shortline_theme_rotation 题材轮动", "cn_shortline_themes 当日题材", "em_daily_dragon_tiger 龙虎榜", "cn_shortline_firstboard 首板名单",
      "cn_shortline_board_ladder 连板天梯", "em_market_trend 主要指数与两市成交额", "em_market_margin 两融余额", "cn_shortline_turnover_top 成交额前十",
      "cn_review_industry_close 行业资金流",
    ]);
    const of = (endpoint: string) => fp.find((p) => p.endpoint === endpoint)!;
    assert.deepEqual([of("cn_shortline_emotion").status, of("cn_shortline_emotion").n, of("cn_shortline_emotion").lu, of("cn_shortline_emotion").args], ["partial", 2, 66, { date: DATE }]);
    assert.deepEqual([of("em_daily_dragon_tiger").n, of("em_daily_dragon_tiger").items, of("em_daily_dragon_tiger").unit], [5, 5, "条"]);
    assert.equal(of("em_market_margin").n, 1, "复盘日之后的两融不算用到");
    assert.deepEqual([of("cn_shortline_theme_rotation").status, of("cn_shortline_theme_rotation").n], ["failed", 0], "没取到的也记:以后取到了能说");
    for (const p of fp) {
      assert.match(p.hash, /^[0-9a-f]{16}$/);
      assert.ok(Number.isFinite(Date.parse(p.fetched_at)), p.endpoint);
    }
    // 🔴 只记全市场取数:自选、持仓、成交都不进指纹
    assert.ok(!JSON.stringify(fp).includes("688981"));

    // 数据没变:不提示(情绪四项生成时不完整,但还没有更新的快照,跳过)
    let v = await shortlineReview(ctx, { date: DATE }, sig());
    assert.deepEqual(v.versions[0]!.data_changes, []);

    // 之后:涨停池补全(66 → 69)、龙虎榜多出 2 条。有人取过一遍,快照就是新的
    ctx.setCfg({ ...CFG, em_daily_dragon_tiger: { [DATE]: dragon(7) } });
    await fetchEndpoint(ctx, { endpoint: "cn_shortline_emotion", args: { date: DATE }, refresh: true });
    await fetchEndpoint(ctx, { endpoint: "em_daily_dragon_tiger", args: { trade_date: DATE }, refresh: true });
    // 这次改动以前存的版本没有指纹
    await ledgerInsertMany(ctx, { kind: "shortline_review", records: [{
      date: DATE, settled: true, ai: "旧版", started_at: "2026-10-10T07:00:00.000Z", finished_at: "2026-10-10T07:05:00.000Z", sections: rec.sections, gaps: [], conditions: [], conditions_note: "",
    }] });
    const calls = ctx.calls().length;
    v = await shortlineReview(ctx, { date: DATE }, sig());
    assert.equal(ctx.calls().length, calls, "查看时只读快照,不取数");
    assert.deepEqual(v.versions.map((x) => [x.ai, x.data_changes]), [
      ["", [{ name: "涨停池", what: "filled", more: 3, unit: "只" }, { name: "龙虎榜", what: "updated", more: 2, unit: "条" }]],
      ["旧版", []],
    ]);
  } finally { cleanup(ctx); }
});

test("格式不对重试一次;再不对这段算失败,其余照写;一段都没写成不存、不汇总", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    const turn = fakeTurn({
      ...TEXTS,
      cycle: (n) => (n === 1 ? "Let me think about the dossier first." : TEXTS.cycle),
      capital: "I cannot answer.",
    });
    const r = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, turn)).id);
    assert.equal(r.outcome, "completed_with_errors");
    assert.equal(r.stages[0]!.status, "done");
    assert.ok(turn.seen.some((x) => x.session.endsWith("-cycle-format-retry")));
    assert.equal(r.stages[3]!.status, "failed"); assert.match(r.stages[3]!.error!, /^bad_output_format/);
    assert.ok(r.saved_id);

    const ctx2 = fakeCtx();
    try {
      ctx2.setCfg(CFG);
      const boom = (async () => { throw new Error("AI 掉线"); }) as TurnFn;
      const f = await reviewFinished((await startReview(ctx2, { date: DATE }, sig(), NOW, boom)).id);
      assert.equal(f.outcome, "failed");
      assert.deepEqual(f.stages.map((s) => s.status), ["failed", "failed", "failed", "failed", "skipped"]);
      assert.match(f.stages[4]!.error!, /前面几段都没写成/);
      assert.equal(f.saved_id, null);
      assert.deepEqual((await ledgerList(ctx2, "shortline_review")).shortline_review ?? [], []);
    } finally { cleanup(ctx2); }
  } finally { cleanup(ctx); }
});

test("四个公开段先想一步再写、上限放宽,汇总段不开;想得太长把上限占满了,这一段改成直接写,不让整段没了", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    const seen: [string, unknown][] = [];
    const turn: TurnFn = async (_m, session, _signal, own) => {
      const step = session.replace(/^review-[^-]+-/, "");
      seen.push([step, own]);
      if (step === "leader") throw new ChatError("reply_truncated", "回答被截断");
      return TEXTS[step.replace("-direct", "") as keyof typeof TEXTS];
    };
    const r = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, turn)).id);
    const think = PUBLIC_SECTION_CONTROLS;
    assert.deepEqual(think.apiDefaults, { thinkingEnabled: true, reasoningEffort: "low" }, "只对模型 API 生效,本机 Agent 照自己的设置");
    assert.ok(think.maxTokens! >= 6000, "想的和写的共用上限:3000 时正文会被挤没");
    assert.deepEqual(seen, [["cycle", think], ["mainline", think], ["leader", think], ["leader-direct", undefined], ["capital", think], ["summary", undefined]]);
    assert.deepEqual(r.stages.map((s) => s.status), ["done", "done", "done", "done", "done"]);

    // 直接写还是写不完:照旧算这一段没写成;汇总段本来就不想,写不完也不多要一轮
    seen.length = 0;
    const cut: TurnFn = async (m, session, signal, own) => {
      if (/-(leader-direct|summary)$/.test(session)) { seen.push([session.replace(/^review-[^-]+-/, ""), own]); throw new ChatError("reply_truncated", "回答被截断"); }
      return turn(m, session, signal, own);
    };
    const bad = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, cut)).id);
    assert.deepEqual(bad.stages.map((s) => s.status), ["done", "done", "failed", "done", "failed"]);
    assert.deepEqual(seen.map(([step]) => step), ["cycle", "mainline", "leader", "leader-direct", "capital", "summary"]);
  } finally { cleanup(ctx); }
});

test("🔴 开工后 AI 来源换了:这一轮不调 AI 直接停,后面几段也不再调;已写好的照存(审计 2026-10-11 Codex 范围 2 第 6 条)", async () => {
  const ctx = fakeCtx();
  const saved = process.env.VRA_PROVIDER;
  delete process.env.VRA_PROVIDER;
  try {
    // 没指定 llm = 用后台默认;开工时是 Claude 订阅,中途被改成 Codex 订阅
    const cfg = (profile: string) => fs.writeFileSync(path.join(ctx.dataRoot, "config.json"), JSON.stringify({ provider: { profile } }));
    cfg("cli-claude");
    const agent = await agentTurnFor(ctx, { executionMode: "agent" });
    cfg("cli-codex");
    await assert.rejects(agent.turn("写一段", "s1"), (e: unknown) => e instanceof ServiceError && e.code === "ai_source_changed");

    ctx.setCfg(CFG);
    const seen: string[] = [];
    const turn: TurnFn = async (_m, session) => {
      seen.push(session);
      if (session.endsWith("-cycle")) return TEXTS.cycle;
      throw new ServiceError("ai_source_changed", "开工以后 AI 来源改了");
    };
    const r = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, turn)).id);
    assert.deepEqual(r.stages.map((x) => x.status), ["done", "failed", "failed", "failed", "failed"]);
    assert.equal(seen.length, 2, "换了来源以后一次都不再调");
    assert.match(r.stages[2]!.error!, /ai_source_changed/);
    assert.ok(r.saved_id, "换之前写好的那段照存");
  } finally {
    if (saved === undefined) delete process.env.VRA_PROVIDER; else process.env.VRA_PROVIDER = saved;
    cleanup(ctx);
  }
});

test("中途停:已写好的留着并存成一版,正在写的和后面的都标已停止;停了以后不再调 AI", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    let entered!: () => void;
    const inTurn = new Promise<void>((r) => { entered = r; });
    // 情绪周期先写完,停在主线段
    const turn: TurnFn = async (_m, session, signal) => {
      if (session.endsWith("-cycle")) return TEXTS.cycle;
      return new Promise((_, reject) => {
        entered();
        signal!.addEventListener("abort", () => reject(new Error("aborted")));
      });
    };
    const s = await startReview(ctx, { date: DATE }, sig(), NOW, turn);
    await inTurn;
    const c = await cancelReview(ctx, s.id);
    assert.equal(c.done, false);
    const r = await reviewFinished(s.id);
    assert.equal(r.outcome, "cancelled");
    assert.deepEqual(r.stages.map((x) => x.status), ["done", "cancelled", "cancelled", "cancelled", "cancelled"]);
    assert.ok(r.saved_id); assert.equal(r.save_error, null);
    const v = (await shortlineReview(ctx, { date: DATE }, sig())).versions[0]!;
    assert.deepEqual(v.sections.map((x) => x.status), ["done", "cancelled", "cancelled", "cancelled", "cancelled"]);
    assert.equal(v.sections[0]!.text, TEXTS.cycle);
    assert.deepEqual(v.conditions, []);
    // 第一段都没写成就停:没东西可存
    const held = new Promise<void>((r) => { entered = r; });
    const s2 = await startReview(ctx, { date: DATE }, sig(), NOW, async (_m, _s, signal) => new Promise((_, reject) => { entered(); signal!.addEventListener("abort", () => reject(new Error("aborted"))); }));
    await held;
    await cancelReview(ctx, s2.id);
    assert.equal((await reviewFinished(s2.id)).saved_id, null);
    assert.equal((await ledgerList(ctx, "shortline_review")).shortline_review!.length, 1);
    await assert.rejects(cancelReview(ctx, "nope"), (e: unknown) => e instanceof ServiceError && e.code === "not_found");
  } finally { cleanup(ctx); }
});

test("两个使用者(数据目录)同一天的复盘互不相见:看不到对方在写的稿、停不掉对方的、同一天各写各的", async () => {
  const a = fakeCtx(), b = fakeCtx();
  try {
    a.setCfg(CFG); b.setCfg(CFG);
    let entered!: () => void;
    const inTurn = new Promise<void>((r) => { entered = r; });
    const hold: TurnFn = async (_m, _session, signal) => new Promise((_, reject) => {
      entered();
      signal!.addEventListener("abort", () => reject(new Error("aborted")));
    });
    const mine = await startReview(a, { date: DATE }, sig(), NOW, hold);
    await inTurn;
    assert.deepEqual((await shortlineReview(a, { date: DATE }, sig())).runs.map((r) => r.id), [mine.id]);
    assert.deepEqual((await shortlineReview(b, { date: DATE }, sig())).runs, [], "别人在写的稿看不到");
    await assert.rejects(cancelReview(b, mine.id), (e: unknown) => e instanceof ServiceError && e.code === "not_found", "拿到编号也停不掉别人的");
    const theirs = await startReview(b, { date: DATE }, sig(), NOW, fakeTurn(TEXTS));
    assert.equal((await reviewFinished(theirs.id)).outcome, "completed", "同一天另一个人照样能写");
    assert.deepEqual((await shortlineReview(a, { date: DATE }, sig())).runs.map((r) => r.id), [mine.id]);
    assert.equal((await cancelReview(a, mine.id)).done, false);
    assert.equal((await reviewFinished(mine.id)).outcome, "cancelled");
  } finally { cleanup(a); cleanup(b); }
});

test("两个进程:一处开写,另一处查得到进度、停得掉(标记);同一天再开被占位挡住", async () => {
  const { forgetLocalReviews, reviewLimits } = await import("../src/finance/shortline/review.ts");
  const ctx = fakeCtx();
  const saved = reviewLimits.cancelCheckMs;
  reviewLimits.cancelCheckMs = 10;
  const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 400 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(await ok(), "等太久"); };
  try {
    ctx.setCfg(CFG);
    let entered!: () => void;
    const inTurn = new Promise<void>((r) => { entered = r; });
    const turn: TurnFn = async (_m, session, signal) => {
      if (session.endsWith("-cycle")) return TEXTS.cycle;
      return new Promise((_, reject) => { entered(); signal!.addEventListener("abort", () => reject(new Error("aborted"))); });
    };
    const s = await startReview(ctx, { date: DATE }, sig(), NOW, turn);
    await inTurn;
    forgetLocalReviews();
    const runs = async () => (await shortlineReview(ctx, { date: DATE }, sig())).runs;
    await until(async () => (await runs())[0]?.stages[0]?.status === "done");
    assert.equal((await runs())[0]!.id, s.id);
    assert.equal((await runs())[0]!.done, false);
    await assert.rejects(startReview(ctx, { date: DATE }, sig(), NOW, turn), (e: unknown) => e instanceof ServiceError && e.code === "review_busy");
    assert.equal((await cancelReview(ctx, s.id)).done, false);
    await until(async () => (await runs())[0]?.done === true);
    const r = (await runs())[0]!;
    assert.equal(r.outcome, "cancelled");
    assert.deepEqual(r.stages.map((x) => x.status), ["done", "cancelled", "cancelled", "cancelled", "cancelled"]);
    await assert.rejects(cancelReview(ctx, "nope"), (e: unknown) => e instanceof ServiceError && e.code === "not_found");
  } finally { reviewLimits.cancelCheckMs = saved; cleanup(ctx); }
});

test("公开段复用:同一天同一份资料包、同一个模型,再写一版时公开段直接用上次写好的(照样核对);汇总段、换了模型、换了数据都重写", async () => {
  const { SHARED_DIR, pruneShared } = await import("../src/finance/shortline/review_shared.ts");
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    const first = fakeTurn(TEXTS);
    const ra = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, { turn: first, brain: "DeepSeek · deepseek-chat" })).id);
    assert.equal(ra.outcome, "completed");
    assert.equal(first.seen.length, 5);
    // 引了不存在的编号的情绪段、算式 4+1=6 算错的龙头段不存:有毛病的话不让下一版照搬
    const files = fs.readdirSync(path.join(ctx.dataRoot, SHARED_DIR, "shortline_review", DATE)).map((f) => f.split("-")[0]).sort();
    assert.deepEqual(files, ["capital", "mainline"]);

    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "688981", name: "中芯国际" } });
    const second = fakeTurn({ ...TEXTS, mainline: "结论:不该再写", capital: "结论:不该再写" });
    const rb = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, { turn: second, brain: "DeepSeek · deepseek-chat" })).id);
    assert.deepEqual(second.seen.map((x) => x.session.split("-").at(-1)), ["cycle", "leader", "summary"], "主线、资金用上次写好的;其余重写");
    assert.ok(second.seen.find((x) => x.session.endsWith("-summary"))!.message.includes("688981"), "汇总段带着自选,每次重写");
    const mainline = rb.stages.find((x) => x.id === "mainline")!;
    assert.equal(mainline.text, ra.stages.find((x) => x.id === "mainline")!.text);
    assert.ok(mainline.audit && mainline.audit.total > 0 && mainline.cited!.length === 1, "用上次写好的也照样核对、给出依据");
    assert.ok(rb.saved_id, "照样存成新的一版");
    assert.notEqual(rb.saved_id, ra.saved_id);

    const other = fakeTurn(TEXTS);
    await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, { turn: other, brain: "另一个模型" })).id);
    assert.equal(other.seen.length, 5, "换了模型不复用");
    // 资料包变了(固态电池涨停 4 → 5):主线那段的提示词对不上,重写;资金那段没变,照样复用
    ctx.setCfg({ ...CFG, cn_shortline_themes: { [DATE]: ok([{ ...E.theme, value: 5 }]) } });
    await fetchEndpoint(ctx, { endpoint: "cn_shortline_themes", args: { date: DATE }, refresh: true });
    const changed = fakeTurn(TEXTS);
    await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, { turn: changed, brain: "DeepSeek · deepseek-chat" })).id);
    assert.deepEqual(changed.seen.map((x) => x.session.split("-").at(-1)), ["cycle", "mainline", "leader", "summary"]);

    // 只留近几天写进来的
    pruneShared(ctx.dataRoot, Date.now() + 11 * 86_400_000);
    assert.deepEqual(fs.readdirSync(path.join(ctx.dataRoot, SHARED_DIR, "shortline_review")), []);
  } finally { cleanup(ctx); }
});

test("复盘、周报各段:走模型 API 时不要思考、最多写 3000;本机 CLI 的思考设置不动", async () => {
  const { REVIEW_CONTROLS } = await import("../src/finance/shortline/review.ts");
  assert.deepEqual(REVIEW_CONTROLS, { apiDefaults: { thinkingEnabled: false }, maxTokens: 3000 });
  assert.equal("thinkingEnabled" in REVIEW_CONTROLS, false, "不直接给 thinkingEnabled:那会改掉本机 CLI 的行为");
});

const oneStage = (over: Partial<typeof TEXTS> | Record<string, string | ((n: number) => string)>) => fakeTurn({ ...TEXTS, ...over });

test("不合格的段用现有那一次重写机会:毛病都写进重写要求,重写好了用新稿,只重写一次", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    const bad = `涨停 69 只[${E.lu.id}]。\n今天可以打板。`;
    const turn = oneStage({ cycle: (n) => (n === 1 ? bad : TEXTS.cycle) });
    const r = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, turn)).id);
    const retry = turn.seen.filter((x) => /-cycle/.test(x.session));
    assert.equal(retry.length, 2);
    assert.ok(retry[1]!.message.startsWith(retry[0]!.message), "原提示词原样在前,接着吃前缀缓存");
    const added = retry[1]!.message.slice(retry[0]!.message.length);
    assert.match(added, /缺「结论:」开头的行/); assert.match(added, /1 行带买卖建议口吻/);
    assert.equal(r.stages[0]!.text, TEXTS.cycle);
    assert.ok(!r.gaps.some((g) => /重写过一次/.test(g)));
    // 重写还是不合格:照用(是中文正文),说明里写清
    const stuck = oneStage({ cycle: bad });
    const r2 = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, stuck)).id);
    assert.equal(stuck.seen.filter((x) => /-cycle/.test(x.session)).length, 2);
    assert.equal(r2.stages[0]!.status, "done");
    assert.match(r2.stages[0]!.text, /触发产出红线,已移除/); assert.doesNotMatch(r2.stages[0]!.text, /打板/);
    assert.ok(r2.gaps.some((g) => /「情绪周期」重写过一次仍有毛病/.test(g)));
    // 重写那次掉线:第一稿能看就用第一稿
    const drop = fakeTurn(TEXTS);
    const r3 = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, (async (m, s, x) => {
      if (s.endsWith("-cycle")) return bad;
      if (s.endsWith("-cycle-format-retry")) throw new Error("掉线");
      return drop(m, s, x);
    }) as TurnFn)).id);
    assert.equal(r3.stages[0]!.status, "done");
  } finally { cleanup(ctx); }
});

test("被红线删过行的段不存下来复用;换了专用开场也不用旧稿", async () => {
  const { SHARED_DIR, readShared } = await import("../src/finance/shortline/review_shared.ts");
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    const turn = oneStage({ mainline: `${TEXTS.mainline}\n明天可以低吸。` });
    await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, { turn, brain: "m" })).id);
    assert.deepEqual(fs.readdirSync(path.join(ctx.dataRoot, SHARED_DIR, "shortline_review", DATE)).map((f) => f.split("-")[0]), ["capital"]);
    const msg = turn.seen.find((x) => x.session.endsWith("-capital"))!.message;
    const place = { root: ctx.dataRoot, kind: "shortline_review", model: "m", sections: ["capital"] };
    assert.equal(readShared(place, DATE, "capital", msg), null, "只有提示词正文对得上不算");
    assert.ok(readShared(place, DATE, "capital", `${renderPrompt("finance.review.preamble")}\n${msg}`));
  } finally { cleanup(ctx); }
});

test("核对结果存得进台账:没给来源、依据对不上的是哪几处一起存;超长的先截好;没有这一项的旧记录照样能存能读", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg(CFG);
    const many = Array.from({ length: 30 }, (_, i) => `${"前文".repeat(80)}涨停 ${1000 + i} 只`).join("\n");
    const r = await reviewFinished((await startReview(ctx, { date: DATE }, sig(), NOW, oneStage({
      leader: `结论:空间没打开。\n涨停 4 只[${E.lu.id}]。\n${many}`, capital: `结论:成交放大。\n涨停 77 只。`,
    }))).id);
    assert.ok(r.saved_id); assert.equal(r.save_error, null);
    const v = (await shortlineReview(ctx, { date: DATE }, sig())).versions[0]!;
    const leader = v.sections.find((x) => x.id === "leader")!.audit!;
    assert.equal(leader.loose, 31); assert.equal(leader.loose_items!.length, 20);
    assert.deepEqual(leader.loose_items![0], { raw: "4只", near: "涨停 4 只", miscited: true });
    assert.ok(leader.loose_items!.every((x) => x.near.length <= 120 && x.raw.length <= 40));
    assert.deepEqual(v.sections.find((x) => x.id === "capital")!.audit!.loose_items, [{ raw: "77只", near: "涨停 77 只" }]);

    // 旧记录:没有 loose_items、依据行是英文字段名 → 存得进,读出来换成中文名
    await ledgerInsertMany(ctx, { kind: "shortline_review", records: [{
      date: DATE, ai: "旧版", started_at: "2026-10-10T07:00:00.000Z", finished_at: "2026-10-10T07:05:00.000Z", gaps: [], conditions: [], conditions_note: "",
      sections: [{ id: "cycle", label: "情绪周期", status: "done", text: "涨停 69 只", audit: { total: 1, bound: 1, derived: 0, loose: 0, bad_math: [] }, cited: [{ id: E.lu.id, line: `limit_up_count = 69只 (${DATE}) [${E.lu.id}]` }, { id: E.br.id, line: `某行业 made_up_field = 1 [${E.br.id}]` }] }],
    }] });
    const old = (await shortlineReview(ctx, { date: DATE }, sig())).versions.find((x) => x.ai === "旧版")!;
    assert.deepEqual(old.sections[0]!.cited!.map((c) => c.line), [`涨停家数 = 69只 (${DATE}) [${E.lu.id}]`, `某行业 made_up_field = 1 [${E.br.id}]`]);
  } finally { cleanup(ctx); }
});

test("休市日直接拒绝并说清楚:不取资料、不调 AI;今天开不开市问日历,日历没取到照常往下走", async () => {
  const ctx = fakeCtx();
  try {
    const calendar = (open: boolean) => ({ fetch_trade_calendar: { "*": ok([["is_today_trading_day", open], ["last_trading_day", "2026-10-08"], ["previous_trading_day", "2026-09-30"], ["session_phase", "closed"]].map(([f, v]) => ({ ...ev(String(f), String(f), v), period: DATE }))) } });
    const turn = fakeTurn(TEXTS);
    ctx.setCfg(CFG);
    await assert.rejects(startReview(ctx, { date: "2026-10-04" }, sig(), NOW, turn), (e: unknown) => e instanceof ServiceError && e.code === "bad_request" && /2026-10-04 休市,没有新的复盘/.test(e.message));
    assert.deepEqual(ctx.calls(), []);
    const noon = new Date(`${DATE}T09:00:00Z`);
    ctx.setCfg({ ...CFG, ...calendar(false) } as Cfg);
    await assert.rejects(startReview(ctx, { date: DATE }, sig(), noon, turn), (e: unknown) => e instanceof ServiceError && /^今天休市,没有新的复盘$/.test(e.message));
    assert.ok(ctx.calls().every((c) => c.ep === "fetch_trade_calendar"));
    assert.deepEqual(turn.seen, []);
  } finally { cleanup(ctx); }
});

test("日报、周报放进资料包的读数都有中文名:模型看不到英文键,点开依据也看得懂", () => {
  const kept = Object.values(SOURCES).flatMap((x) => [...(x.keep ?? []), ...(x.fallback?.keep ?? [])]);
  // 没列 keep 的来源整份进包;周报最高标的三项也在这里
  const whole = ["seal_total", "seal_reopened", "feedback_tier_promotion_rate", "cycle_day_score", "ladder_stock", "ladder_fell", "leader_name", "leader_boards", "leader_sector", "topic_count", "event"];
  for (const f of [...kept, ...SERIES_FIELDS, ...whole]) assert.match(FIELD_LABELS[f] ?? "", /[\u4e00-\u9fff]/, f);
});
