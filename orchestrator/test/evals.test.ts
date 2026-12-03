/** 离线评测脚手架(scripts/run-evals.mts):只用确定性检查打分;成对评审在测试里只用假的评审函数,不发任何请求 */
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { judgeConfigFromEnv, judgePair, loadPair, runCases, type Complete } from "../../scripts/run-evals.mts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("evals/cases 下的示例用例全部按预期判定(正例通过,反例被拦下)", () => {
  const results = runCases(path.join(REPO, "evals", "cases"));
  assert.ok(results.length >= 3);
  for (const r of results) assert.ok(r.pass, `${r.id}:${r.error ?? r.asserts.filter((a) => !a.pass).map((a) => a.detail).join(";")}`);
  const broken = results.find((r) => r.id === "review.sentiment.broken")!;
  assert.equal(broken.expect, "fail");
  // 反例里的四类问题,每一类都要被对应的检查抓到
  assert.deepEqual(broken.asserts.map((a) => [a.type, a.pass]),
    [["no_bad_math", false], ["no_unknown_cites", false], ["compliance_clean", false], ["must_not_match", false]]);
});

test("成对评审:没给评审模型就不跑;交换先后各评一次,两次一致才算赢", async () => {
  assert.equal(judgeConfigFromEnv({}), null);
  assert.equal(judgeConfigFromEnv({ EVAL_JUDGE_BASE_URL: "https://x.invalid/v1", EVAL_JUDGE_MODEL: "m" }), null, "缺 key 不算配置好");
  const { pair, rubric } = loadPair(path.join(REPO, "evals", "pairs", "review-sentiment-example.json"));
  assert.match(rubric, /评分标准/);
  const cfg = { baseURL: "https://judge.invalid/v1", apiKey: "test-only", model: "fake-judge" };
  const fake = (pick: (first: string) => string): Complete => async (req) => {
    const user = String(req.messages[1]!.content);
    const first = user.slice(user.indexOf("【第一份】"), user.indexOf("【第二份】"));
    return { message: { role: "assistant", content: JSON.stringify({ winner: pick(first), reason: "测试" }) }, finishReason: "stop", usage: null, durationMs: 0 };
  };
  // 评审总是偏向更长的那份:换了位置照样选它 → A 赢
  const longer = await judgePair(pair, rubric, cfg, fake((first) => first.includes("多了 69-43=26") ? "first" : "second"));
  assert.deepEqual(longer.votes, ["a", "a"]);
  assert.equal(longer.score_a, 1);
  // 评审总选第一份(位置偏好):两次结论相反 → 记平,不让位置决定胜负
  const biased = await judgePair(pair, rubric, cfg, fake(() => "first"));
  assert.deepEqual(biased.votes, ["a", "b"]);
  assert.equal(biased.score_a, 0.5);
  // 回答不是 JSON:记平
  const junk = await judgePair(pair, rubric, cfg, async () => ({ message: { role: "assistant", content: "不知道" }, finishReason: "stop", usage: null, durationMs: 0 }));
  assert.equal(junk.score_a, 0.5);
});
