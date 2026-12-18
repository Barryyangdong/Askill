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
  MAX_DOSSIER, SOURCES, auditText, cancelReview, citationsOf, evidenceLine, formatOk, parseConditions, renderDossier, resetReviews, reviewFinished,
  selectEvidence, shortlineReview, shortlineReviewAct, startReview, synthEvidence, watchHits, type TurnFn,
} from "../src/finance/shortline/review.ts";
import { detectPython } from "../src/init.ts";
import { ServiceError, agentTurnFor, fetchEndpoint, ledgerInsertMany, ledgerList, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import type { DataPrint } from "../src/finance/shortline/review_fingerprint.ts";
import { listViews } from "../src/views.ts";
import { promptRef } from "../src/prompt_catalog.ts";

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
  // 两市成交额:只截 market_amount_total,只留后 10 天;指数那几项不动
  const trend = SOURCES.trend!;
  const amounts = Array.from({ length: 60 }, (_, i) => ev(`a${i}`, "market_amount_total", i, { record_key: `amount|${i}` }));
  const idx = [ev("i1", "index_close", 3000, { record_key: "index|000001" }), ev("i2", "index_change_pct", 0.1, { record_key: "index|000001" })];
  const t = selectEvidence(trend, [...idx, ...amounts], DATE);
  assert.deepEqual(t.kept.filter((e) => e.field === "market_amount_total").map((e) => e.value), [50, 51, 52, 53, 54, 55, 56, 57, 58, 59]);
  assert.equal(t.kept.filter((e) => e.field.startsWith("index_")).length, 2);
  assert.match(t.gaps[0]!, /共 60 条记录,资料包只放了后 10 条,其余 50 条没放进来/);
  // 没超就不截、不说
  assert.deepEqual(selectEvidence(dragon, rows.slice(0, 40), DATE).gaps, []);
});

test("资料包写法:当天日期不写、同一字段同一句说明只写一次;「查看依据」用的原行是完整的;超长截断要说", () => {
  const src = SOURCES.themes!;
  const evs = [
    ev("t1", "topic_limit_up", 4, { unit: "只", record_key: "固态电池", note: "按涨停原因串归组" }),
    ev("t2", "topic_limit_up", 3, { unit: "只", record_key: "创新药", note: "按涨停原因串归组" }),
    ev("t3", "topic_broken_rate", 0.2, { unit: "小数", record_key: "创新药", note: "炸板 ÷ (涨停 + 炸板)", period: "2026-10-08" }),
    ev("t4", "topic_members", "华北制药\u0007(600812)2板", { unit: "text", record_key: "创新药" }),
  ];
  const d = renderDossier([{ source: src, evidence: evs, gaps: ["题材事件树:x"], settled: true }], DATE);
  const lines = d.text.split("\n");
  assert.equal(lines[0], "### 题材事件树");
  assert.equal(lines[1], `- 固态电池 topic_limit_up = 4只 [${id("t1")}] — 按涨停原因串归组`);
  assert.equal(lines[2], `- 创新药 topic_limit_up = 3只 [${id("t2")}]`, "同一句说明不再写");
  assert.equal(lines[3], `- 创新药 topic_broken_rate = 0.2(小数) (2026-10-08) [${id("t3")}] — 炸板 ÷ (涨停 + 炸板)`, "不是当天的要写日期");
  assert.equal(lines[4], `- 创新药 topic_members = 华北制药 (600812)2板 [${id("t4")}]`, "控制字符剥掉、text 单位不写");
  assert.equal(d.lines.get(id("t2")), `创新药 topic_limit_up = 3只 (2026-10-09) [${id("t2")}] — 按涨停原因串归组`);
  assert.deepEqual([d.count, d.values, d.gaps], [4, [4, 3, 0.2], ["题材事件树:x"]]);
  assert.equal(evidenceLine(evs[0]!, { note: false }), `固态电池 topic_limit_up = 4只 (2026-10-09) [${id("t1")}]`);

  const many = Array.from({ length: 400 }, (_, i) => ev(`big${i}`, `f${i}`, i, { note: "说明".repeat(20) }));
  const big = renderDossier([{ source: src, evidence: many, gaps: [], settled: null }], DATE);
  assert.ok(big.text.length <= MAX_DOSSIER + 40);
  assert.match(big.text, /资料包过长已截断/);
  assert.match(big.gaps.at(-1)!, new RegExp(`超过 ${MAX_DOSSIER} 字已截断`));
});

test("资料包里写成文字的数也算出处:理由里的阈值、首封时间、缺口里的条数;日期、编号不算", () => {
  const d = renderDossier([{
    source: SOURCES.dragon!,
    evidence: [
      ev("d1", "dragon_tiger_market_net_buy", 18758.2, { unit: "万元", record_key: "300821|日涨幅达到15%的前5只证券", note: "300821 东岳硅材:日涨幅达到15%的前5只证券" }),
      ev("d2", "topic_first_seal", "133925", { unit: "text", record_key: "AI漫剧", note: "该题材第一只涨停的首封时间（HHMMSS）" }),
      ev("d3", "topic_count", "266", { unit: "text", note: "不是时刻的 6 位以内文字照原样" }),
    ],
    gaps: ["龙虎榜(按净买额排):共 82 条记录,资料包只放了前 20 条和后 10 条,其余 52 条没放进来", "行业资金流:这个来源只给当天,复盘 2026-10-09 时没有"],
    settled: true,
  }], DATE);
  assert.match(d.text, /AI漫剧 topic_first_seal = 13:39:25 \[/, "HHMMSS 写成时刻");
  assert.match(d.lines.get(id("d2"))!, / = 13:39:25 \(2026-10-09\)/, "「查看依据」同一种写法");
  assert.match(d.text, /topic_count = 266 \[/);
  for (const n of [18758.2, 15, 39, 25, 82, 52, 266]) assert.ok(d.values.includes(n), `${n} 应在出处里:${JSON.stringify(d.values)}`);
  assert.ok(!d.values.includes(133925), "6 位原样不进出处,正文里不会这么写");
  // 和核对正文同一个取数规则:日期整段不算
  for (const n of [2026, 10, 9, -10, -9]) assert.ok(!d.values.includes(n), `${n} 不该算出处:${JSON.stringify(d.values)}`);
  // 端到端:照着这些写的数不再算「没交代出处」
  const a = auditText("东岳硅材因日涨幅达15%上榜;首封在 13:39:25;其余 52 条资料包里没有", d.values);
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
  assert.deepEqual(parseConditions("正文\n```json\n[]\n```"), { body: "正文", conditions: [], note: "" });
  assert.match(parseConditions("正文\n```json\n{oops\n```").note, /格式不对/);
  assert.match(parseConditions("正文\n```json\n{\"metric\":\"limit_up_count\"}\n```").note, /格式不对/);
  assert.deepEqual(parseConditions("只有正文"), { body: "只有正文", conditions: [], note: "AI 没给明日验证建议" });
});

test("正文格式:要有中文;编号、网址、代码块不算英文", () => {
  assert.equal(formatOk(""), false);
  assert.equal(formatOk("I will now analyze the dossier and write the section."), false);
  assert.equal(formatOk(`涨停 69 只[${id("x")}],见 https://example.com/aaaaaaaaaaaaaaaaaaaa`), true);
});

// ── 整条链路:假取数器 + 假 AI ──
const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]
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
  cn_shortline_cycle: { [DATE]: ok([E.cyc]) },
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
const SUMMARY = `今天涨停 69 只[${E.lu.id}],情绪和题材两段说法一致。\n\`\`\`json\n${JSON.stringify([
  { metric: "limit_up_count", direction: "up", reason: "如果涨停继续增加,说明情绪延续" }, { metric: "凭感觉", direction: "up" }])}\n\`\`\``;
const TEXTS = {
  cycle: `涨停 69 只[${E.lu.id}],比前一天多 69-57=12 只;炸板率 0.2[${E.br.id}]。另见[ev-deadbeef0000]。`,
  mainline: `固态电池涨停 4 只[${E.theme.id}]。`,
  leader: `最高标 4 板[${E.ladder.id}],算式 4+1=6。`,
  capital: `两市成交额 20771 亿元[${E.amt.id}];融资净买入 141.9 亿元[${E.margin.id}],这是前一交易日的数。`,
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
    // 只给当天的行业资金流:复盘 10-09 时不取
    assert.ok(!ctx.calls().some((c) => c.ep === "em_board_fund_flow" || c.ep === "sina_board_flow"));
    assert.ok(r.gaps.some((g) => /只给当天,复盘 2026-10-09 时没有/.test(g)));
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
    assert.match(sum, /自选:还没有自选股/);
    assert.match(sum, /昨晚的明日验证:/);
    // 先结论后依据:分项第一行「结论:」;汇总按「定性 / 要点 / 存疑」逐行写(页面拿这几行做层级),金额换成亿 / 万亿
    assert.match(msg("cycle"), /第一行写「结论:」/);
    assert.doesNotMatch(msg("cycle"), /定性:/);
    assert.match(sum, /\n定性:.*\n要点:[\s\S]*\n回看:[\s\S]*\n自选:[\s\S]*\n存疑:/);
    assert.match(sum, /金额换成亿元或万亿元/);
    assert.equal(new Set(turn.seen.map((x) => x.session)).size, turn.seen.length, "每段一个新会话");

    const s = Object.fromEntries(r.stages.map((x) => [x.id, x]));
    assert.deepEqual(s.cycle!.unknown_cites, ["ev-deadbeef0000"]);
    assert.deepEqual(s.cycle!.cited!.map((c) => c.id), [E.lu.id, E.br.id]);
    assert.match(s.cycle!.cited![0]!.line, /limit_up_count = 69只 \(2026-10-09\)/);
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

test("还没收盘:提示 AI 并存成未收盘版;当天的行业资金流东财没取到改用新浪并说明", async () => {
  const ctx = fakeCtx();
  try {
    ctx.setCfg({
      ...CFG,
      cn_shortline_emotion: { "2026-10-12": { status: "partial", extra: { settled: false, degraded: "这一天还没收盘" }, evidence: [{ ...E.lu, period: "2026-10-12" }] } },
      em_board_fund_flow: {},
      sina_board_flow: { "*": ok([ev("sina", "board_net_sina", 4937162754.74, { unit: "元", period: "2026-10-12", record_key: "industry|x" })]) },
    });
    const turn = fakeTurn(TEXTS);
    const now = new Date("2026-10-12T06:00:00Z");
    const r = await reviewFinished((await startReview(ctx, { date: "2026-10-12" }, sig(), now, turn)).id);
    assert.equal(r.settled, false);
    assert.match(turn.seen[0]!.message, /这一天还没收盘/);
    assert.ok(r.gaps.some((g) => /情绪四项:不完整\(这一天还没收盘\)/.test(g)));
    assert.ok(r.gaps.some((g) => /改用行业资金流\(新浪口径/.test(g)));
    assert.ok(turn.seen.find((x) => x.session.endsWith("-capital"))!.message.includes(id("sina")));
    const saved = (await ledgerList(ctx, "shortline_review")).shortline_review![0]!;
    assert.equal(saved.settled, false);
    // 数据指纹:改用了候补,东财那份带全名记成没取到(东财恢复后能说「现在取到了」),新浪那份单独记
    const fp = (saved.data_fingerprint as DataPrint[]).filter((p) => ["cn_shortline_emotion", "em_board_fund_flow", "sina_board_flow"].includes(p.endpoint));
    assert.deepEqual(fp.map((p) => [p.endpoint, p.name, p.status, p.day]), [
      ["cn_shortline_emotion", "情绪四项", "partial", "2026-10-12"],
      ["em_board_fund_flow", "行业资金流（东财主力净额）", "failed", "2026-10-12"],
      ["sina_board_flow", "行业资金流（新浪口径）", "ok", "2026-10-12"],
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
    // 资料包里每个取数单元一项(按各段用到的顺序);只给当天的行业资金流没取,题材快讯、昨晚对账、自选是程序拼的,都不记
    assert.deepEqual(fp.map((p) => `${p.endpoint} ${p.name}`), [
      "cn_shortline_emotion 情绪四项", "cn_shortline_daily 近 10 个交易日的情绪读数", "cn_shortline_cycle 情绪周期", "cn_shortline_facts 盘面事实",
      "cn_shortline_theme_rotation 题材轮动", "cn_shortline_themes 题材事件树", "em_daily_dragon_tiger 龙虎榜", "cn_shortline_firstboard 首板名单",
      "cn_shortline_board_ladder 连板天梯", "em_market_trend 主要指数与两市成交额", "em_market_margin 两融余额", "cn_shortline_turnover_top 成交额前十",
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

test("中途停:已写好的留着,正在写的和后面的都标已停止;整次不存", async () => {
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
    assert.equal(r.saved_id, null);
    assert.deepEqual((await ledgerList(ctx, "shortline_review")).shortline_review ?? [], []);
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
    const second = fakeTurn({ ...TEXTS, mainline: "不该再写", capital: "不该再写" });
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
