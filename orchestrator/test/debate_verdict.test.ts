import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import "../src/finance/register.ts";
import { advanceDebate, getDebate, resetDebates, startDebate, verdictNumberOk, type DebateState } from "../src/debate.ts";
import { parseVerdict, plainTitle, respell, spelledNumbers, splitVerdictBlock } from "../src/debate_verdict.ts";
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

test("数据日那份快照里要一并记下的数:同一条记录、同一个所属期的才记,随归档保存;对不上就不写", async () => {
  resetDebates();
  const D = tmp();
  const price = { id: "ev-price", field: "price", value: 11.2, unit: "元", period: "2026-12-11", source: "tencent", record_key: "sz000721" };
  const cap = { id: "ev-fcap", field: "float_market_cap", value: 86.52, unit: "亿元", period: "2026-12-11", source: "tencent", record_key: "sz000721" };
  const kept = await startDebate({ dataRoot: D, id: "also-kept", symbol: "000721", depth: "1", envelopes: [ENV([price, cap])], gaps: [] });
  assert.deepEqual([kept.as_of, kept.as_of_value, kept.as_of_also], ["2026-12-11", 11.2, { float_market_cap: 86.52 }]);
  assert.match(debateArchiveData(kept), /"as_of_value":11\.2,"as_of_also":\{"float_market_cap":86\.52\}/);
  assert.deepEqual((await getDebate(D, "also-kept"))!.as_of_also, { float_market_cap: 86.52 }, "存在场次文档里");
  // 别的记录、别的所属期的不是同一份快照;不是数的也不记
  const other = await startDebate({ dataRoot: D, id: "also-none", symbol: "000721", depth: "1", gaps: [],
    envelopes: [ENV([price, { ...cap, id: "ev-a", record_key: "sh600000" }, { ...cap, id: "ev-b", period: "2026-12-10" }, { ...cap, id: "ev-c", value: "86.52" }])] });
  assert.equal(other.as_of_also, undefined);
  assert.doesNotMatch(debateArchiveData(other), /as_of_also/);
});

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
  // 数据日那条证据当时的数值一起记下(之后回看拿它认这只之后调过价没有)
  assert.equal(state.as_of_value, 11.2);
  assert.match(debateArchiveData(state), /"as_of":"2026-12-11","as_of_value":11\.2/);
  assert.deepEqual(state.sources!.map((s) => s.status), ["ok", "failed"]);
  // 重新读一遍:结构化结论存在场次文档里
  assert.equal((await getDebate(D, "verdict-live"))!.verdict!.headline, "空方论据更站得住：估值极高而前三季度亏损");
});

test("综合阶段:观察点的条件线、成立和失效条件里的数算「自己设的条件」,不算没出处", async () => {
  resetDebates();
  const D = tmp();
  await startDebate({ dataRoot: D, id: "verdict-conditions", symbol: "000721", depth: "1", envelopes: DOSSIER, gaps: [] });
  const opts = { repoRoot: process.cwd(), dataRoot: D };
  await advanceDebate(opts, { id: "verdict-conditions", stageId: "bull" }, async () => "## 核心论点\n1. **一字板**：换手 2.93% [ev-turn]");
  await advanceDebate(opts, { id: "verdict-conditions", stageId: "bear" }, async () => "## 核心论点\n1. **估值极高**：市净率 52.3 倍 [ev-pb]");
  const json = verdictJson({
    holds_if: ["开板后换手高于 6.5%"], breaks_if: ["继续缩量一字封板"],
    watch: [{ what: "下一交易日的量比", metric: "量比", threshold: "不低于 1.8 倍", favors: "con", ev: ["ev-turn"] }],
  });
  const state: DebateState = await advanceDebate(opts, { id: "verdict-conditions", stageId: "referee" }, async () => reply(json));
  const audit = state.stages.find((s) => s.id === "referee")!.audit!;
  assert.equal(audit.conditions, 2, JSON.stringify(audit));
  assert.deepEqual((audit.thresholds ?? []).map((x) => Number.parseFloat(x)).sort(), [1.8, 6.5]);
  assert.ok(!(audit.unsourced ?? []).some((x) => /6\.5|1\.8/.test(x)), JSON.stringify(audit.unsourced));
});

test("综合阶段:正文没写编号、结构化结论里引用了真编号,不算没有引用;写串前缀的编号先改回再核对", async () => {
  resetDebates();
  const D = tmp();
  await startDebate({ dataRoot: D, id: "verdict-cited-in-block", symbol: "000721", depth: "1", envelopes: DOSSIER, gaps: [] });
  const opts = { repoRoot: process.cwd(), dataRoot: D };
  await advanceDebate(opts, { id: "verdict-cited-in-block", stageId: "bull" }, async () => "## 核心论点\n1. **一字板**：换手 2.93% [ev-turn]");
  await advanceDebate(opts, { id: "verdict-cited-in-block", stageId: "bear" }, async () => "## 核心论点\n1. **估值极高**：市净率 52.3 倍 [ev-pb]");
  let calls = 0;
  // 正文两百多字、一个编号都没有;代码块里的 ev-sl-700f2e0cf426 是把 ev-doc- 写串了前缀
  const prose = `## 综合判断\n倾向：偏空。${"空方的估值与减值论据经过质询后仍然成立，多方的筹码论据被驳倒。".repeat(8)}`;
  const json = verdictJson({ agreed: [{ text: "公司发过减值公告", ev: ["ev-sl-700f2e0cf426"] }] });
  const state: DebateState = await advanceDebate(opts, { id: "verdict-cited-in-block", stageId: "referee" }, async () => { calls++; return `${prose}\n\n\`\`\`verdict\n${json}\n\`\`\``; });
  assert.equal(calls, 1, "结论的依据写在结构化部分里,不该为正文没编号重写一遍");
  const ref = state.stages.find((s) => s.id === "referee")!;
  assert.equal(ref.status, "done");
  assert.equal(state.verdict!.lean, "con");
  assert.deepEqual(state.verdict!.agreed, [{ text: "公司发过减值公告", ev: ["ev-doc-700f2e0cf426"] }]);
  assert.deepEqual(ref.citations, { repaired: 1, dropped: 0 });
  assert.equal(state.outcome, "completed");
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
  // 没有数据日的场次不带那条数值
  assert.ok(!("as_of_value" in parsed) && !("as_of" in parsed));
  const body = `## 综合判断\n这一次的判断\n### 数字复核\n数字 1 个\n\n---\n\n${line}\n<!-- run:x -->`;
  await upsertRecord(D, "note", { category: "debate", title: "多空辩论 · 000721", body });
  const prev = await latestArchivedComparison({ dataRoot: D } as ServiceContext, currentPlugin().debate!, "000721");
  assert.equal(prev!.text, "这一次的判断");
});

test("把读数写成汉字:带「点」的小数、汉字数字加量词都认出来;普通说法不误伤", () => {
  assert.deepEqual(spelledNumbers("一字封单三点七二亿"), ["三点七二亿"]);
  assert.deepEqual(spelledNumbers("三日榜净买零点七三亿"), ["零点七三亿"]);
  assert.deepEqual(spelledNumbers("全市场最高五板", ["板", "连板"]), ["五板"]);
  assert.deepEqual(spelledNumbers("题材只剩两家", []), ["两家"]);
  assert.deepEqual(spelledNumbers("三连板晋级", ["板", "连板"]), ["三连板"]);
  for (const ok of ["一字板封死", "一家独大", "三日榜净买入", "一进二成功", "首板换手", "十字星", "5 板为全市场最高连板"]) assert.deepEqual(spelledNumbers(ok, ["板", "连板"]), [], ok);
});

test("标题把数字写成汉字:换成依据的头一句;依据太长就去掉那段;一句话结论整句不用", () => {
  assert.equal(plainTitle("全市场最高五板", "5 板为全市场最高连板，两个归因题材内按板数与首封时间均排第 1 [ev-x]", ["板"]), "5 板为全市场最高连板");
  assert.equal(plainTitle("一字封单三点七二亿", "首封末封同为 09:25、开板 0 次，收盘封单 3.72 亿元，封成比 2.71 倍"), "一字封单");
  assert.equal(plainTitle("三日榜净买零点七三亿", "12-11 三日榜买卖席位合计净额 +0.73 亿元，机构席位 +0.23 亿元"), "三日榜净买");
  assert.equal(plainTitle("五板", "", ["板"]), "");
  const json = verdictJson({
    headline: "多方论据略占优，封单三点七二亿",
    pro: [
      { title: "一字封单三点七二亿", basis: "换手只有 2.93%，首封末封同为 09:25、开板 0 次", status: "stands", ev: ["ev-turn"] },
      { title: "全市场最高五板", basis: "市净率 52.3 倍", status: "stands", ev: ["ev-pb"] },
    ],
  });
  const r = parseVerdict(reply(json), { ...check, spelledUnits: ["板"] });
  assert.equal(r.verdict?.headline, "");
  assert.deepEqual(r.verdict?.pro.map((p) => p.title), ["换手只有 2.93%", "市净率 52.3 倍"]);
  assert.ok(r.notes.some((n) => /3 处把数字写成了汉字/.test(n)), r.notes.join("\n"));
});

test("关键数字:「5板」「2家」这类小整数带量词,对照它引用的证据值核对", () => {
  const meta = { "ev-top": { field: "最高连板", value: "5板" }, "ev-n": { field: "题材当日涨停家数", value: "2家" }, "ev-other": { field: "当日连板数", value: "4板" } };
  const known = [5, 2, 4, 3.72];
  assert.equal(verdictNumberOk("5板", ["ev-top"], known, meta), true);
  assert.equal(verdictNumberOk("2家", ["ev-n"], known, meta), true);
  assert.equal(verdictNumberOk("5板", ["ev-other"], known, meta), false);
  assert.equal(verdictNumberOk("5板", [], known, meta), false);
  assert.equal(verdictNumberOk("五板", ["ev-top"], known, meta), false);
  // 大一些的数照旧走和正文同一套核对
  assert.equal(verdictNumberOk("3.72亿元", ["ev-other"], known, meta), true);
  assert.equal(verdictNumberOk("3.75亿元", ["ev-other"], known, meta), false);
});

test("真实一场(000721,脱敏)回放:「最高连板 5板」「题材涨停家数 2家」核得上;汉字写的数字标题换掉;关键数字不超过 6 个", () => {
  const fx = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "..", "desktop", "test", "fixtures", "debate-real-000721.json"), "utf8")) as {
    state: { evidence: Record<string, { field: string; value: string }>; verdict: Record<string, unknown> & { numbers: unknown[] } };
  };
  const ev = fx.state.evidence;
  const known = Object.values(ev).flatMap((e) => [...String(e.value).matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0])));
  const v = { ...fx.state.verdict, numbers: [
    ...fx.state.verdict.numbers,
    { value: "5板", label: "最高连板", favors: "pro", ev: ["ev-sl-de1ecebe6f87"] },
    { value: "2家", label: "题材涨停家数", favors: "con", ev: ["ev-sl-fcd29faf0577"] },
  ] };
  const r = parseVerdict(reply(JSON.stringify(v)), { ids: Object.keys(ev), numberOk: (x, e) => verdictNumberOk(x, e, known, ev), spelledUnits: ["板", "连板"] });
  const labels = r.verdict!.numbers.map((n) => n.label);
  assert.ok(labels.includes("最高连板") && labels.includes("题材涨停家数"), labels.join("、"));
  assert.ok(r.verdict!.numbers.length <= 6);
  assert.ok(!r.notes.some((n) => /找不到出处/.test(n)), r.notes.join("\n"));
  const titles = r.verdict!.pro.map((p) => p.title);
  assert.ok(titles.every((t) => !spelledNumbers(t, ["板", "连板"]).length), titles.join("、"));
  // 换回阿拉伯数字后和这条引用的证据核得上:用换后的
  assert.deepEqual(titles, ["全市场最高 5 板", "一字封单 3.72 亿", "三日榜净买 0.73 亿"]);
  assert.ok(r.notes.some((n) => /3 处把数字写成了汉字/.test(n)));
});

test("汉字读数换回阿拉伯数字", () => {
  assert.equal(respell("一字封单三点七二亿"), "一字封单 3.72 亿");
  assert.equal(respell("三日榜净买零点七三亿"), "三日榜净买 0.73 亿");
  assert.equal(respell("全市场最高五板", ["板"]), "全市场最高 5 板");
  assert.equal(respell("题材涨停十二家"), "题材涨停 12 家");
  assert.equal(respell("一百零五名"), "105 名");
  assert.equal(respell("两家"), "2 家");
  assert.equal(respell("一字板封死", ["板"]), "一字板封死");
});

test("观察方向缺失或无效时待确认，不自动归多方",()=>{
  const out=parseVerdict(reply(verdictJson({watch:[{what:"等待披露",metric:"资料",threshold:"有更新",ev:[]},{what:"等待核实",favors:"bad",ev:[]}]})),check);
  assert.deepEqual(out.verdict?.watch.map(w=>w.favors),["neutral","neutral"]);
});
test("复辩只比较上次同场分歧的核验状态，排除备注、其他场次和股票",async()=>{
  const root=tmp(),symbol="600825";
  const point={what:"上次原文",metric:"资料",threshold:"有更新",favors:"con",ev:[]};
  const meta=JSON.stringify({verdict:{watch:[point]}});
  await upsertRecord(root,"note",{category:"debate",title:`多空辩论 · ${symbol}`,body:`## 综合判断\n判断\n### 数字复核\n<!-- debate-data:${meta} -->\n<!-- run:d2 -->`});
  for(const [code,session,status] of [[symbol,"d2","broken"],[symbol,"d1","met"],["000001","d2","met"]] as const){
    await upsertRecord(root,"criterion",{symbol:code,type:"decision_point",status,statement:"私人记录",verdict_note:"私人说明",debate_source:{...point,session,point:0}});
  }
  const prior=await latestArchivedComparison({dataRoot:root} as ServiceContext,currentPlugin().debate!,symbol);
  assert.match(prior!.text,/上次原文.*v1.*con.*broken/);
  assert.doesNotMatch(prior!.text,/私人|met|v2/);
});
