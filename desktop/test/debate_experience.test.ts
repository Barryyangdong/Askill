import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { readNdjson } from "../src/verticals/finance/lib/ndjson.ts";

const M = "/src/verticals/finance/lib/debateModel.ts";
/** 网站版的登录用户（虚构） */
const R = "/src/verticals/finance/components/debate/DebateResult.tsx";

/** 一场跑完、带结构化结论的辩论（数字都是编的） */
const audit = (total: number, bound: number, unsourced: string[] = []) => ({ total, bound, derived: 0, loose: unsourced.length, badMath: [], unsourced });
const finished = () => ({
  symbol: "000721", outcome: "completed", gaps: ["em_stock_news:failed"], as_of: "2026-12-11",
  sources: [{ name: "tx_quote", status: "ok" }, { name: "em_stock_news", status: "failed" }],
  evidence: { "ev-pb-1": { script: "tx_quote", field: "pb", value: "52.3倍", period: "2026-12-11", source: "tencent" } },
  stages: [
    { id: "bull", label: "多方立论", status: "done", text: "## 核心论点\n1. **一字板筹码锁定**：换手 2.93%，封单超 73万手", audit: audit(2, 1, ["73万"]), started_at: "2026-12-12T01:00:00Z", finished_at: "2026-12-12T01:00:20Z" },
    { id: "bear", label: "空方立论", status: "done", text: "## 核心论点\n1. **估值脱离基本面**：市净率 52.3 倍 [ev-pb-1]", audit: audit(1, 1), started_at: "2026-12-12T01:00:00Z", finished_at: "2026-12-12T01:00:15Z" },
    { id: "referee", label: "综合判断", status: "done", text: "## 综合判断\n倾向：偏空。估值站在空方一边。", audit: audit(1, 1), started_at: "2026-12-12T01:00:20Z", finished_at: "2026-12-12T01:01:21Z" },
  ],
  verdict: {
    lean: "con", confidence: "medium", headline: "估值透支、前三季度亏损", holds_if: ["开板后放量"], breaks_if: ["继续缩量一字封板"],
    pro: [{ title: "一字板筹码锁定", basis: "换手只有 2.93%", status: "refuted", rebuttal: "低换手推不出方向", ev: [] }],
    con: [{ title: "估值脱离基本面", basis: "市净率 52.3 倍", status: "stands", ev: ["ev-pb-1"] }],
    agreed: [{ text: "前三季度亏损", ev: [] }],
    numbers: [{ value: "52.3倍", label: "市净率", favors: "con", ev: ["ev-pb-1"] }],
    watch: [{ what: "下一交易日能否开板", metric: "换手率", threshold: "高于 2.93%", favors: "con", ev: [] }],
    gaps: [],
  },
  verdict_notes: [],
});

test("结果页：结论区在最前，力量条落在对应档位，被驳倒的论点划掉并写明被什么驳倒", async () => {
  await withRenderer(async r => {
    const { buildDebateView } = await r.load(M);
    const { DebateResult } = await r.load(R);
    const html = r.html(DebateResult, { view: buildDebateView(finished()), name: "西安饮食", depthLabel: "快速对照" });
    const text = textOf(html);
    assert.ok(text.indexOf("空方论据目前更站得住") < text.indexOf("关键数字"), "结论在关键数字前面");
    assert.match(text, /西安饮食/); assert.match(text, /数据截至 12-11/); assert.match(text, /3 个环节，用时 1:21/);
    assert.match(html, /aria-label="多空力量条：偏空，把握中等"/);
    assert.match(html, /<li data-on="true">偏空<\/li>/, "五档刻度里亮的是偏空");
    assert.match(text, /什么情况下成立[\s\S]*开板后放量/); assert.match(text, /什么情况下作废[\s\S]*继续缩量一字封板/);
    assert.match(text, /不构成投资建议/);
    assert.match(html, /<del class="dbt-point-title"[^>]*>一字板筹码锁定<\/del>/, "被驳倒的论点用删除线语义");
    assert.match(text, /被空方驳倒：\s*低换手推不出方向/);
    assert.match(text, /双方都认的[\s\S]*前三季度亏损/);
    assert.match(text, /加进观察条件/);
    assert.doesNotMatch(text, /查看原始正文|tx_quote|em_stock_news/, "页面上不出现接口名，也没有原始正文按钮");
  });
});

test("可信度默认收起只给一句人话，展开后列出没找到出处的数字；证据是上标序号", async () => {
  await withRenderer(async r => {
    const { buildDebateView } = await r.load(M);
    const { DebateResult } = await r.load(R);
    const view = buildDebateView(finished());
    const html = r.html(DebateResult, { view });
    const cred = html.slice(html.indexOf("这场辩论的可信度") - 200);
    assert.match(cred, /^[\s\S]*?<details class="dbt-fold">/, "可信度默认收起");
    assert.match(textOf(html), /用了 2 类资料，其中 1 类没取全 · 4 个数字里 3 个和资料对得上，1 个没找到出处/);
    assert.match(textOf(html), /73万 · 出现在「多方立论」/);
    assert.match(html, /class="dbt-nosrc"[^>]*>73万</, "正文里没出处的数字就地标出");
    assert.match(html, /<sup class="dbt-cite"><button[^>]*aria-label="引用 1：市净率 52.3倍"[^>]*>1<\/button>/, "证据编号换成上标序号，同一条证据同一个号");
    assert.doesNotMatch(textOf(html), /ev-pb-1/);
    const open = r.html(DebateResult, { view, credibilityOpen: true });
    assert.match(open, /<details class="dbt-fold" open="">/);
  });
});

test("老归档没有结构化结论：一句话取综合判断里说到实质的那句，交锋退化成双方立场原文", async () => {
  await withRenderer(async r => {
    const { buildDebateView, snapshotFromArchive, archiveSummary } = await r.load(M);
    const { DebateResult } = await r.load(R);
    const body = ["# 多空辩论 · 000721", "", "状态：已完成", "em_stock_news:failed", "",
      "## 综合判断", "", "## 综合判断", "倾向：偏空，仅适用于未来几个交易日的条件性判断。核心矛盾是股价与估值已大幅偏离亏损基本面，成立条件是开板后放量，失效条件是继续缩量一字封板。", "",
      "### 数字复核", "数字 2 个 · 来源吻合 1 · 自算通过 0 · 待核对 1", "- 待核对的数字：73万", "", "---", "",
      "## 多方立论", "", "短线情绪偏强【ev-483a02742d28】。", "", "---", "", "## 空方立论", "", "市净率52.3倍。", "", "---", "", "<!-- run:dold -->"].join("\n");
    const summary = archiveSummary(body);
    assert.equal(summary.lean, "con");
    assert.equal(summary.headline, "股价与估值已大幅偏离亏损基本面");
    const view = buildDebateView(snapshotFromArchive("000721", body));
    const text = textOf(r.html(DebateResult, { view }));
    assert.match(text, /空方论据目前更站得住/);
    assert.match(text, /什么情况下成立[\s\S]*开板后放量/);
    assert.match(text, /什么情况下作废[\s\S]*继续缩量一字封板/);
    assert.match(text, /这份记录没有逐条的论点清单/);
    assert.match(text, /短线情绪偏强/); assert.match(text, /市净率52.3倍/);
    assert.match(text, /个股新闻没取到/);
  });
});

test("新归档的数据行能还原出结构化结论；格式坏了也照样能打开", async () => {
  await withRenderer(async r => {
    const { snapshotFromArchive, archiveSummary } = await r.load(M);
    const s = finished();
    const data = { version: 1, outcome: "completed", as_of: s.as_of, sources: s.sources, verdict: s.verdict, verdict_notes: [], evidence: s.evidence, stages: [] };
    const body = `# 多空辩论 · 000721\n\n## 综合判断\n\n倾向：偏空。\n\n---\n\n<!-- debate-data:${JSON.stringify(data).replace(/>/g, "\\u003e")} -->`;
    assert.equal(snapshotFromArchive("000721", body).verdict?.headline, "估值透支、前三季度亏损");
    assert.deepEqual(archiveSummary(body), { lean: "con", headline: "估值透支、前三季度亏损" });
    const broken = body.replace("debate-data:{", "debate-data:{oops");
    assert.equal(snapshotFromArchive("000721", broken).verdict, undefined);
    assert.equal(archiveSummary(broken).lean, "con", "数据行坏了退回读正文");
  });
});

test("开始之前：说明、流程、深度并排可选，标出耗时；港美股按钮是灰的", async () => {
  await withRenderer(async r => {
    const { DebateIntro } = await r.load("/src/verticals/finance/components/debate/DebateIntro.tsx");
    const html = r.html(DebateIntro, { name: "西安饮食", symbol: "000721", rounds: 2, onRounds() {}, onStart() {}, canStart: true });
    const text = textOf(html);
    assert.match(text, /让多方和空方就「西安饮食」当面对质/);
    assert.match(text, /各自立论[\s\S]*互相质询[\s\S]*回应修正[\s\S]*给出倾向/);
    assert.match(text, /快速对照[\s\S]*约 40 秒/);
    assert.doesNotMatch(text, /额度/, "本机版不计次数");
    assert.match(text, /完整辩论[\s\S]*推荐[\s\S]*约 1 分半/);
    assert.match(html, /role="radio" aria-checked="true" class="dbt-depth"><span class="dbt-depth-top"><strong>完整辩论/);
    assert.match(html, /<button(?![^>]*disabled)[^>]*>[\s\S]*?开始辩论<\/button>/);
    assert.match(r.html(DebateIntro, { symbol: "AAPL", rounds: 2, onRounds() {}, onStart() {}, canStart: false }), /<button[^>]*disabled[^>]*>[\s\S]*?开始辩论<\/button>/);
  });
});

test("进行中：阶段线标出走到哪，立论一出来就摆出双方要点，质询指名对方第几条", async () => {
  await withRenderer(async r => {
    const { DebateLive } = await r.load("/src/verticals/finance/components/debate/DebateLive.tsx");
    const S = (id: string, status: string, text = "") => ({ id, label: id, status, text });
    const bull = "## 核心论点\n1. **一字板筹码锁定**：换手 2.93% [ev-a]\n2. **资产处置有收益**：股权转让";
    const bear = "## 核心论点\n1. **估值脱离基本面**：市净率 52.3 倍";
    const props = (stages: unknown[], sec: number) => ({ name: "西安饮食", symbol: "000721", stages, dossierReady: true, dossier: [], startedAt: 0, now: sec * 1000, onStop() {} });
    const pending = ["bull_rebut", "bear_rebut", "bull_reply", "bear_reply", "referee"].map(id => S(id, "pending"));
    const preparing = textOf(r.html(DebateLive, { ...props([S("bull", "pending"), S("bear", "pending"), ...pending], 3), dossierReady: false, dossier: [{ title: "实时行情", ok: true }] }));
    assert.match(preparing, /准备资料/); assert.match(preparing, /0:03/);
    const opening = r.html(DebateLive, props([S("bull", "running", bull), S("bear", "running", ""), ...pending], 14));
    assert.match(opening, /data-state="running"[^>]*>[\s\S]*?立论/);
    assert.match(textOf(opening), /一字板筹码锁定[\s\S]*换手 2.93%/);
    assert.doesNotMatch(textOf(opening), /ev-a/);
    const rebut = textOf(r.html(DebateLive, props([S("bull", "done", bull), S("bear", "done", bear), S("bull_rebut", "running"), S("bear_rebut", "done", "## 关键质询\n针对对方第 1 条「一字板筹码锁定」：低换手推不出方向"), ...pending.slice(2)], 33)));
    assert.match(rebut, /空方质疑了多方的第 1 条「一字板筹码锁定」/);
    assert.match(rebut, /空方质疑了这一条/);
    const judging = textOf(r.html(DebateLive, props([S("bull", "done", bull), S("bear", "done", bear), ...pending.slice(0, 4).map(s => ({ ...s, status: "done" })), S("referee", "running")], 62)));
    assert.match(judging, /综合判断/);
    assert.match(judging, /1:02/);
  });
});

test("恢复辩论只认 1 或 2 轮", async () => {
  await withRenderer(async r => {
    const { restoredDebateRounds } = await r.load("/src/verticals/finance/pages/Debate.tsx");
    assert.equal(restoredDebateRounds(1, 2), 1);
    assert.equal(restoredDebateRounds("1", 2), 2);
  });
});

test("实时消息跨 UTF-8 字节分包仍保持完整，不吞掉连接错误", async () => {
  const bytes = new TextEncoder().encode('{"type":"preview","text":"正式结论"}\n{"type":"done"}\n');
  const body = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(new Uint8Array([byte])); controller.close(); } });
  const events: any[] = [];
  await readNdjson(new Response(body), event => events.push(event));
  assert.equal(events[0].text, "正式结论"); assert.equal(events[1].type, "done");
  await assert.rejects(readNdjson(new Response('{broken}\n'), () => {}));
});

test("任务中心里的老报告：证据编号变成紧凑引用，中文字段易读，不再有原始正文按钮", async () => {
  await withRenderer(async r => {
    const { DebateReport, readableDebate } = await r.load("/src/verticals/finance/components/DebateReport.tsx");
    const original = "收盘 ind_close 13.11元 [ev-abc123, 2026-11-13]；再次引用 [ev-abc123, 2026-11-13]。";
    const parsed = readableDebate(original);
    assert.deepEqual(parsed.references, ["ev-abc123, 2026-11-13"]);
    assert.doesNotMatch(parsed.body, /ev-abc123|ind_close/);
    const html = r.html(DebateReport, { content: original });
    assert.match(textOf(html), /收盘价 13.11元/);
    assert.match(textOf(html), /引用依据（1）/);
    assert.doesNotMatch(textOf(html), /查看原始正文/);
  });
});

test("历史列表：每行有倾向色标、一句话和日期，展开是同一套结果页", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { DebateHistoryRow } = await r.load("/src/verticals/finance/components/debate/DebateHistory.tsx");
    const body = "# 多空辩论 · 600519\n\n## 综合判断\n\n倾向：偏多。预收款和毛利率都在改善。\n\n---\n";
    const note = { id: "n1", kind: "多空辩论", title: "多空辩论 · 600519", content: body, ts: Date.parse("2026-12-10T07:40:00Z"), symbol: "600519" };
    const row = (open: boolean) => r.html(() => createElement(MemoryRouter, null, createElement(DebateHistoryRow, { note, open, onToggle() {}, names: { "600519": "贵州茅台" } })), {});
    const closed = row(false);
    assert.match(closed, /class="dbt-lean-chip" data-side="pro">偏多</);
    assert.match(textOf(closed), /贵州茅台[\s\S]*预收款和毛利率都在改善[\s\S]*2026-12-10 15:40/);
    assert.doesNotMatch(closed, /dbt-hero/);
    assert.match(textOf(row(true)), /多方论据目前更站得住/);
  });
});

test("力量条：五档等距，标记落在当前档位正上方，从正中向该方填色；证据不足整条灰", async () => {
  await withRenderer(async r => {
    const { forceGeometry, ForceBar } = await r.load(R);
    assert.deepEqual(forceGeometry("strong_pro"), { mark: 10, fill: { from: 10, to: 50, side: "pro" } });
    assert.deepEqual(forceGeometry("pro"), { mark: 30, fill: { from: 30, to: 50, side: "pro" } });
    assert.deepEqual(forceGeometry("split"), { mark: 50, fill: null });
    assert.deepEqual(forceGeometry("con"), { mark: 70, fill: { from: 50, to: 70, side: "con" } });
    assert.deepEqual(forceGeometry("strong_con"), { mark: 90, fill: { from: 50, to: 90, side: "con" } });
    assert.deepEqual(forceGeometry("insufficient"), { mark: null, fill: null });
    const con = r.html(ForceBar, { lean: "con" });
    assert.match(con, /class="dbt-force-fill" data-side="con" style="left:50%;width:20%"/);
    assert.match(con, /class="dbt-force-mark" data-side="con" style="left:70%"/);
    // 刻度五格等分，亮的那格（第 4 格，中心 70%）正好在标记下面
    const ticks = [...con.matchAll(/<li( data-on="true")?>([^<]+)<\/li>/g)];
    assert.equal(ticks.length, 5);
    assert.equal(ticks.findIndex(t => t[1]), 3);
    const pro = r.html(ForceBar, { lean: "strong_pro" });
    assert.match(pro, /class="dbt-force-fill" data-side="pro" style="left:10%;width:40%"/);
    assert.doesNotMatch(r.html(ForceBar, { lean: "split" }), /dbt-force-fill/);
    const none = r.html(ForceBar, { lean: "insufficient" });
    assert.match(none, /data-lean="insufficient"/);
    assert.doesNotMatch(none, /dbt-force-(fill|mark)/);
  });
});

test("资料缺口的人话：短线档案原样上屏、按页读取写出页码、新闻改用备用来源写明是哪家", async () => {
  await withRenderer(async r => {
    const { humanGap, SOURCE_NAMES } = await r.load(M);
    assert.equal(humanGap("短线档案：龙虎榜有 4 天没核验（11-19、11-25）"), "短线档案：龙虎榜有 4 天没核验（11-19、11-25）");
    assert.equal(humanGap("短线档案：异常波动接近度没算出来（fetch failed）"), "短线档案：异常波动接近度没算出来", "夹英文报错的原因不上屏");
    assert.equal(humanGap("2026年半年度报告：正文只读了第 1 页到第 6 页（全文 125 页，文件超过 8MB，只取了前面几页），不代表全文核查"), "「2026年半年度报告」只读了第 1–6 页（全文 125 页）");
    assert.equal(humanGap("评估报告：正文未读到（文档超过 8MB，按页读取也没成（文档不支持按区间读取（HTTP 200）））"), "「评估报告」文件太大，没读正文");
    assert.equal(humanGap("西安饮食股份有限公司拟股权转让事宜涉及的西安泰晤士酒店管理有限公司股东全部权益资产评估报告（中铭评报字［2026］第19152号）：正文未读到（文档超过 8MB（约 88MB），按页读取也没成（HTTP 403））"),
      "「拟股权转让事宜…资产评估报告」文件太大（约 88MB），没读正文", "去掉公司全称和文号，留下报告类别");
    assert.equal(humanGap("em_stock_news:failed — 主来源和备用来源都没取到"), "个股新闻没取到");
    assert.equal(humanGap("indicators_cn:取数失败 — 取数器未输出合法 JSON"), "技术指标没取到");
    const raw = "短线档案：2026-12-11 情绪指数与档位没有（本机还没有算好的面板）";
    assert.equal(humanGap(raw), raw, "本机版原文");
    assert.equal(humanGap("em_stock_news：主来源未完成，本轮改用备用来源 sina_stock_news；不等于事实核实"), "个股新闻的主来源没取到，改用新浪个股新闻补上（媒体标题，不等于核实过的事实）");
    assert.equal(humanGap("2026年三季度报告：正文仅提取部分页面或片段，不代表全文核查"), "「2026年三季度报告」只读了部分页面", "老归档照旧认");
    assert.equal(SOURCE_NAMES.shortline_market, "短线档案·大环境");
  });
});

test("把握低时大字语气放轻；一句话只留理由，不重复大字", async () => {
  await withRenderer(async r => {
    const { leanSentence, headlineReason } = await r.load(M);
    assert.equal(leanSentence("pro", "low"), "多方论据略占优");
    assert.equal(leanSentence("strong_con", "low"), "空方论据略占优");
    assert.notEqual(leanSentence("pro", "medium"), "多方论据略占优");
    assert.equal(headlineReason("多方论据略占优，一字封单 3.72 亿元且开板 0 次"), "一字封单 3.72 亿元且开板 0 次");
    assert.equal(headlineReason("空方论据更站得住，题材涨停家数降到 2 家"), "题材涨停家数降到 2 家");
    assert.equal(headlineReason("双方各有立住的论点，封板强但偏离已近异常标准"), "封板强但偏离已近异常标准");
    assert.equal(headlineReason("估值透支、前三季度亏损"), "估值透支、前三季度亏损", "没按句式写的原样");
  });
});

test("真实一场回放（000721，脱敏）：缺口全是人话，换了备用来源取到的新闻不算缺口，大字和力量条随把握变轻", async () => {
  const fs = await import("node:fs");
  const fx = JSON.parse(fs.readFileSync(new URL("./fixtures/debate-real-000721.json", import.meta.url), "utf8"));
  await withRenderer(async r => {
    const { buildDebateView } = await r.load(M);
    const { DebateResult } = await r.load(R);
    const view = buildDebateView(fx.state);
    const html = r.html(DebateResult, { view, name: "西安饮食", depthLabel: "完整辩论" });
    // 「看完整过程」之后是模型原文（老场次里照抄过资料里的原话），这里只查页面自己写的部分
    const text = textOf(html).split("看完整过程")[0]!;
    assert.match(text, /多方论据略占优/);
    assert.match(html, /data-confidence="low"/);
    for (const bad of [/[a-z]+_[a-z_]+/i, /HTTP/, /failed|partial/, /中铭评报字/]) assert.doesNotMatch(text, bad, String(bad));
    assert.doesNotMatch(text, /个股新闻[^。]{0,12}没取到/, "新闻改用新浪取到了，不算缺口");
    assert.match(text, /技术指标没取到/);
    assert.match(text, /文件太大，没读正文/);
    assert.ok((text.match(/多方论据略占优/g) ?? []).length === 1, "大字不重复");
  });
});

test("交锋按真实论点状态分布，交叉引用只列两方都有且有出处的证据", async () => {
  await withRenderer(async r => {
    const { buildDebateView } = await r.load(M);
    const { DebateResult } = await r.load(R);
    const view = buildDebateView(finished());
    view.pro[0].ev = ["ev-pb-1", "ev-no-meta"];
    view.con[0].ev.push("ev-no-meta");
    const html = r.html(DebateResult, { view });
    assert.match(html, /全部论点 · 多方 1 条 · 空方 1 条/);
    assert.match(html, /被驳倒 · 多方 1 条 · 空方 0 条/);
    assert.match(html, /立住 · 多方 0 条 · 空方 1 条/);
    assert.match(textOf(html), /双方共同引用.*市净率/);
    const shared = html.match(/class="dbt-shared"[\s\S]*?<\/div>/)?.[0] ?? "";
    assert.equal(shared.match(/<button/g)?.length, 1);
  });
});
