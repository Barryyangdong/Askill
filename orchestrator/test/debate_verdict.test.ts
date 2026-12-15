import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import "../src/finance/register.ts";
import { advanceDebate, getDebate, resetDebates, startDebate, type DebateState } from "../src/debate.ts";
import { parseVerdict, splitVerdictBlock } from "../src/debate_verdict.ts";
import { upsertRecord } from "../src/ledger.ts";
import { debateArchiveData, latestArchivedComparison, type ServiceContext } from "../src/service.ts";
import { currentPlugin } from "../src/plugin.ts";

const made: string[] = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "vra-verdict-")); made.push(d); return d; };

const IDS = ["ev-pb", "ev-np", "ev-turn", "ev-doc-700f2e0cf426"];
const numberOk = (v: string) => /52\.3|5,581\.52|2\.93/.test(v);
const check = { ids: IDS, numberOk };

const verdictJson = (over: Record<string, unknown> = {}) => JSON.stringify({
  lean: "con", confidence: "medium", headline: "空方论据更站得住：估值极高而前三季度亏损",
  holds_if: ["开板后放量、封单递减"], breaks_if: ["继续缩量一字封板"],
  pro: [{ title: "一字板筹码锁定", basis: "换手只有 2.93%", status: "refuted", rebuttal: "低换手推不出方向", ev: ["ev-turn"] }],
  con: [{ title: "估值脱离基本面", basis: "市净率 52.3 倍", status: "stands", ev: ["ev-pb"] }],
  agreed: [{ text: "前三季度归母净利为负", ev: ["ev-np"] }],
  numbers: [
    { value: "52.3倍", label: "市净率", favors: "con", ev: ["ev-pb"] },
    { value: "-5,581.52万元", label: "前三季度净利", favors: "con", ev: ["ev-np"] },
    { value: "73万手", label: "封单", favors: "pro", ev: ["ev-turn"] },
  ],
  watch: [{ what: "下一交易日开板后的换手", metric: "换手率", threshold: "高于 2.93%", favors: "con", ev: ["ev-turn"] }],
  gaps: ["个股新闻没取到"],
  ...over,
}, null, 0).replace(/\[\{/g, "[\n{").replace(/\},\{/g, "},\n{").replace(/\}\]/g, "}\n]");

const reply = (json: string) => `## 综合判断\n倾向：偏空。空方论据更站得住 [ev-pb]。\n\n\`\`\`verdict\n${json}\n\`\`\``;

test("结构化结论:正文和代码块分开,字段齐全时原样保留", () => {
  const r = parseVerdict(reply(verdictJson()), check);
  assert.equal(r.prose, "## 综合判断\n倾向：偏空。空方论据更站得住 [ev-pb]。");
  assert.ok(r.verdict);
  assert.equal(r.verdict!.lean, "con");
  assert.equal(r.verdict!.pro[0]!.status, "refuted");
  assert.equal(r.verdict!.pro[0]!.rebuttal, "低换手推不出方向");
  assert.equal(r.verdict!.con[0]!.status, "stands");
  assert.equal(r.verdict!.watch[0]!.threshold, "高于 2.93%");
  assert.ok(r.texts.includes("换手只有 2.93%"));
});

test("关键数字:核不上出处的不进数字格,并写进可信度说明", () => {
  const r = parseVerdict(reply(verdictJson()), check);
  assert.deepEqual(r.verdict!.numbers.map((n) => n.value), ["52.3倍", "-5,581.52万元"]);
  assert.ok(r.notes.some((n) => /找不到出处.*封单 73万手/.test(n)), r.notes.join("|"));
});

test("编了不存在的证据编号:只丢那一条,其余照常", () => {
  const r = parseVerdict(reply(verdictJson({ con: [
    { title: "估值脱离基本面", basis: "市净率 52.3 倍", status: "stands", ev: ["ev-pb"] },
    { title: "减值拖累", basis: "计提金额重大 [ev-made-up]", status: "stands", ev: ["ev-np"] },
    { title: "股权转让", basis: "处置收益存疑", status: "stands", ev: ["ev-fake"] },
  ] })), check);
  assert.deepEqual(r.verdict!.con.map((p) => p.title), ["估值脱离基本面"]);
  assert.ok(r.notes.some((n) => /2 条结论引用了本场资料里没有的证据编号/.test(n)), r.notes.join("|"));
});

test("产出红线对结构化字段同样生效:命中的那条去掉,一句话命中就留空", () => {
  const r = parseVerdict(reply(verdictJson({
    headline: "建议买入，等开板再加仓",
    watch: [
      { what: "跌破 10 元离场", metric: "价格", threshold: "10 元", favors: "con", ev: ["ev-pb"] },
      { what: "开板后的换手", metric: "换手率", threshold: "高于 2.93%", favors: "con", ev: ["ev-turn"] },
    ],
  })), check);
  assert.equal(r.verdict!.headline, "");
  assert.deepEqual(r.verdict!.watch.map((w) => w.what), ["开板后的换手"]);
  assert.ok(r.notes.some((n) => /触发产出红线/.test(n)));
  assert.ok(!JSON.stringify(r.verdict).includes("买入"));
});

test("渠道上逐行删掉的红线行:修回能读的 JSON,其余条目保留", () => {
  const json = verdictJson().replace(/\{"title":"一字板筹码锁定"[^\n]*\n/, "〔该行触发产出红线,已移除〕\n");
  const r = parseVerdict(reply(json), check);
  assert.ok(r.verdict, r.notes.join("|"));
  assert.equal(r.verdict!.pro.length, 0);
  assert.equal(r.verdict!.con.length, 1);
  assert.ok(r.notes.some((n) => /触发产出红线/.test(n)));
});

test("坏 JSON、没给代码块、缺倾向:结构化结果为空,说明退回原文,不抛错", () => {
  const broken = parseVerdict(reply('{"lean":"con", "headline": '), check);
  assert.equal(broken.verdict, null);
  assert.match(broken.notes[0]!, /格式有误/);
  assert.equal(broken.prose, "## 综合判断\n倾向：偏空。空方论据更站得住 [ev-pb]。");
  const none = parseVerdict("## 综合判断\n倾向：偏空。", check);
  assert.equal(none.verdict, null);
  assert.match(none.notes[0]!, /没有交结构化结果/);
  const noLean = parseVerdict(reply(verdictJson({ lean: "看涨" })), check);
  assert.equal(noLean.verdict, null);
  assert.match(noLean.notes[0]!, /倾向/);
  // 缺的列表字段当空列表,不报错
  const thin = parseVerdict(reply('{"lean":"split"}'), check);
  assert.deepEqual(thin.verdict!.pro, []);
  assert.equal(thin.verdict!.confidence, "medium");
});

test("没收尾的代码块(输出被截断)也能把正文切出来", () => {
  const s = splitVerdictBlock("正文第一句。\n```verdict\n{\"lean\":\"pro\"");
  assert.equal(s.prose, "正文第一句。");
  assert.equal(s.block, "{\"lean\":\"pro\"");
});

const ENV = (evidence: Record<string, unknown>[]) => ({ script: "tx_quote", evidence });
const DOSSIER = [ENV([
  { id: "ev-pb", field: "pb", value: 52.3, unit: "倍", period: "2026-12-11", source: "tencent", as_of: "2026-12-12T01:00:00" },
  { id: "ev-np", field: "net_profit", value: -55815200, unit: "元", period: "2026-09-30", source: "eastmoney" },
  { id: "ev-turn", field: "turnover_rate", value: 2.93, unit: "%", period: "2026-12-11", source: "tencent" },
  { id: "ev-price", field: "price", value: 11.2, unit: "元", period: "2026-12-11", source: "tencent" },
  { id: "ev-doc-700f2e0cf426", field: "document_excerpt", value: "关于计提资产减值准备的公告摘录", period: "2026-12-12", source: "cninfo" },
])];

test("综合阶段:结构化结论随状态下发,正文不带代码块;编号错只丢那条,不触发重写", async () => {
  resetDebates();
  const D = tmp();
  await startDebate({ dataRoot: D, id: "verdict-live", symbol: "000721", depth: "1", envelopes: DOSSIER, gaps: ["em_stock_news:failed"],
    sources: [{ name: "tx_quote", status: "ok" }, { name: "em_stock_news", status: "failed" }] });
  const opts = { repoRoot: process.cwd(), dataRoot: D };
  await advanceDebate(opts, { id: "verdict-live", stageId: "bull" }, async () => "## 核心论点\n1. **一字板**：换手 2.93% [ev-turn]");
  await advanceDebate(opts, { id: "verdict-live", stageId: "bear" }, async () => "## 核心论点\n1. **估值极高**：市净率 52.3 倍 [ev-pb]，减值公告 [ev-doc-700f2e0cf426]");
  let calls = 0;
  const json = verdictJson({ agreed: [{ text: "有一条编造的事实", ev: ["ev-nope"] }] });
  const state: DebateState = await advanceDebate(opts, { id: "verdict-live", stageId: "referee" }, async () => { calls++; return reply(json); });
  assert.equal(calls, 1, "结构化部分的编号错误不该让整段重写");
  const ref = state.stages.find((s) => s.id === "referee")!;
  assert.equal(ref.status, "done");
  assert.doesNotMatch(ref.text, /```|"lean"/);
  assert.equal(state.verdict!.lean, "con");
  assert.deepEqual(state.verdict!.agreed, []);
  assert.ok(state.verdict_notes!.some((n) => /证据编号/.test(n)));
  // 数字复核:结构化结论里的数字也算进去;证据编号里的 700、2e0 不再被当成数字
  assert.ok(ref.audit!.total >= 3);
  const bear = state.stages.find((s) => s.id === "bear")!;
  assert.ok(!(bear.audit!.unsourced ?? []).some((x) => /700|2e0/.test(x)), JSON.stringify(bear.audit));
  // 引用出处只给用到的那几条
  assert.equal(state.evidence!["ev-pb"]!.field, "pb");
  assert.equal(state.evidence!["ev-pb"]!.value, "52.3倍");
  assert.equal(state.evidence!["ev-price"], undefined);
  assert.equal(state.as_of, "2026-12-11");
  assert.deepEqual(state.sources!.map((s) => s.status), ["ok", "failed"]);
  // 重新读一遍:结构化结论存在场次文档里
  assert.equal((await getDebate(D, "verdict-live"))!.verdict!.headline, "空方论据更站得住：估值极高而前三季度亏损");
});

test("综合阶段没给结构化结果:整场照常完成,状态里写明退回原文", async () => {
  resetDebates();
  const D = tmp();
  await startDebate({ dataRoot: D, id: "verdict-missing", symbol: "000721", depth: "1", envelopes: DOSSIER, gaps: [] });
  const opts = { repoRoot: process.cwd(), dataRoot: D };
  for (const stageId of ["bull", "bear", "referee"]) await advanceDebate(opts, { id: "verdict-missing", stageId }, async () => "## 综合判断\n倾向：分歧。双方各有依据 [ev-pb]。");
  const state = (await getDebate(D, "verdict-missing"))!;
  assert.equal(state.outcome, "completed");
  assert.equal(state.verdict, null);
  assert.match(state.verdict_notes![0]!, /按原文整理/);
});

test("归档数据行:藏在注释里,不打断比较基线的读取", async () => {
  const D = tmp();
  const state = { id: "x", symbol: "000721", evidence_count: 5, gaps: [], done: true, outcome: "completed" as const,
    stages: [{ id: "referee", label: "综合判断", status: "done" as const, text: "t", started_at: "2026-12-12T01:00:00Z", finished_at: "2026-12-12T01:00:15Z" }],
    verdict: parseVerdict(reply(verdictJson({ headline: "带 --> 的一句话" })), check).verdict, verdict_notes: [], evidence: { "ev-pb": { field: "pb", value: "52.3倍" } } };
  const line = debateArchiveData(state);
  assert.match(line, /^<!-- debate-data:\{.*\} -->$/);
  assert.equal(line.indexOf("-->"), line.length - 3, "数据里不能提前出现注释结束符");
  const parsed = JSON.parse(line.slice("<!-- debate-data:".length, -" -->".length));
  assert.equal(parsed.verdict.headline, "带 --> 的一句话");
  assert.equal(parsed.stages[0].id, "referee");
  const body = `## 综合判断\n这一次的判断\n### 数字复核\n数字 1 个\n\n---\n\n${line}\n<!-- run:x -->`;
  await upsertRecord(D, "note", { category: "debate", title: "多空辩论 · 000721", body });
  const prev = await latestArchivedComparison({ dataRoot: D } as ServiceContext, currentPlugin().debate!, "000721");
  assert.equal(prev!.text, "这一次的判断");
});
