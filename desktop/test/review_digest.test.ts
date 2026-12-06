// AI 复盘一段正文的「先结论、后依据」拆法:新格式按标签行拆,旧格式从第一句取结论;大额金额换算只改显示
import assert from "node:assert/strict";
import test from "node:test";
import { digestStage, leadSentence, prettyAmounts, stripCites } from "../src/verticals/finance/shortline/reviewDigest.ts";

test("新格式:定性 / 要点 / 存疑 / 看点按行拆出来,其余是正文", () => {
  const d = digestStage([
    "定性:退潮:高标断板、亏钱效应扩散",
    "要点:昨日涨停股中位收益 -5.9%[ev-bb3a54724599]。",
    "要点 2：最高板从 6 板降到 3 板。",
    "**存疑**:资金段说成交高于均值,和情绪段的弱反馈方向不同。",
    "看点:如果晋级率回升,说明负反馈缓和。",
    "多出来的一句正文。",
  ].join("\n"));
  assert.equal(d.headline, "退潮:高标断板、亏钱效应扩散");
  assert.deepEqual(d.points, ["昨日涨停股中位收益 -5.9%[ev-bb3a54724599]。", "最高板从 6 板降到 3 板。"]);
  assert.equal(d.doubt, "资金段说成交高于均值,和情绪段的弱反馈方向不同。");
  assert.deepEqual(d.watch, ["如果晋级率回升,说明负反馈缓和。"]);
  assert.equal(d.body, "多出来的一句正文。");
  assert.equal(d.derived, false);
  assert.equal(digestStage("定性:修复\n存疑:无").doubt, "", "存疑写「无」不显示");
  const daily = digestStage("定性:分歧\n要点:a\n回看:昨晚 2 条对了 1 条\n**自选**:600825 没出现\n存疑:无");
  assert.deepEqual([daily.recap, daily.mine, daily.body], ["昨晚 2 条对了 1 条", "600825 没出现", ""], "日报汇总的回看 / 自选单独拆出来");
});

test("分项新格式:第一行「结论:」,正文去掉这一行;结论开头的日期去掉", () => {
  const d = digestStage("结论:2026-12-04 赚钱效应弱于昨天,中位收益 -5.9%[ev-bb3a54724599]\n\n昨日涨停 89 只[ev-256fea483a1a]……\n反证:首板晋级 7 只。");
  assert.equal(d.headline, "赚钱效应弱于昨天,中位收益 -5.9%[ev-bb3a54724599]");
  assert.equal(d.body, "昨日涨停 89 只[ev-256fea483a1a]……\n反证:首板晋级 7 只。");
});

test("旧格式:从第一句取结论,早早出现的冒号取冒号前;正文原样保留", () => {
  const old = "2026-12-04赚钱效应弱：2026-12-03涨停股样本89只[ev-256fea483a1a]，平均收益-3.22%[ev-430ec56ff666]。\n封板质量偏弱。";
  const d = digestStage(old);
  assert.equal(d.headline, "赚钱效应弱");
  assert.equal(d.derived, true);
  assert.equal(d.body, old);
  assert.equal(leadSentence("两市成交额2023260682391.95元[ev-ca67352d021d]，比昨天多。"), "两市成交额2.02万亿元，比昨天多", "金额先换算再截,不截断在数字中间");
  assert.ok(leadSentence("很长".repeat(40)).endsWith("…"));
});

test("金额换算:元 ≥ 1 亿换成亿 / 万亿,万元同理;小数额和非金额不动", () => {
  assert.equal(prettyAmounts("成交额2023260682391.95元"), "成交额2.02万亿元");
  assert.equal(prettyAmounts("净买额53267.5万元,净卖额-33339.3万元"), "净买额5.33亿元,净卖额-3.33亿元");
  assert.equal(prettyAmounts("两融余额2238100809936元"), "两融余额2.24万亿元");
  assert.equal(prettyAmounts("融资净买入5210098593元"), "融资净买入52.10亿元");
  assert.equal(prettyAmounts("成交 3500万元、股价 12.5 元、代码 600198"), "成交 3500万元、股价 12.5 元、代码 600198");
  assert.equal(stripCites("如果中位数低于-5.9%[ev-bb3a54724599] ,仍属弱反馈"), "如果中位数低于-5.9%,仍属弱反馈");
});
