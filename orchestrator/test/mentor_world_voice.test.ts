import assert from "node:assert/strict";
import test from "node:test";
import { readMentorPersona } from "../src/finance/mentor_persona.ts";
import { appetiteOf, lookAtStock, STOCK_TAKE_MAX_TOKENS } from "../src/finance/mentor_stock.ts";
import { CHAT_MAX_TOKENS, talkToMentor } from "../src/finance/mentor_chat.ts";
import { crossedLine, parseJson, speak, tidyCliches, tidyReply, unverifiedNumbers, voiceFaults } from "../src/finance/mentor_voice.ts";
import type { lightChatTurn } from "../src/light_chat.ts";
import { closeFrame, frames, llm, repoRoot, reply, stockDeps, stockDraft, userCtx } from "./helpers/mentor_world.ts";

const persona = readMentorPersona(repoRoot, "tuixue")!;

/** 按顺序回几稿纯文字 */
function drafts(...says: string[]) {
  const sent: string[] = [];
  const run: typeof lightChatTurn = async (opts, req) => { sent.push(req.message); return reply({ say: says[Math.min(sent.length - 1, says.length - 1)] })(opts, req); };
  return { run, sent };
}
const say = (t: test.TestContext, run: typeof lightChatTurn) => speak(userCtx(t), {
  llm, session: "unit", context: "资料", message: "原提示", what: "回话", maxTokens: 1000, run,
  accept: r => (parseJson(r) as { say: string }).say, spoken: s => s,
});

test("口气核对：买卖建议、目标价、打包票、自称今天买卖都算越线；人物自己的行话（空仓、止损、减仓）放行", () => {
  for (const bad of ["这票我建议你买入。", "目标价 20 元。", "看到 25 元就走。", "止损放在 9.8。", "明天必涨。", "我今天买了两手。", "大家可以直接上车。"])
    assert.ok(crossedLine(bad).length > 0, bad);
  assert.deepEqual(voiceFaults("冰点我就空仓，炸板了就止损，龙头断了先减仓，强的时候敢满仓。"), []);
  assert.deepEqual(voiceFaults("我 2015 年那次清了仓，后来想明白了。"), [], "讲当年的事不算今天的买卖");
});

test("口气核对：替读者定仓位算越线，说自己的习惯放行；讲条件时提到昨日涨停不算预测", () => {
  for (const bad of ["现在最好就是空仓", "今天应该先减仓", "你还是清仓吧", "这只明天会涨停"]) assert.ok(crossedLine(bad).length > 0, bad);
  for (const fine of ["退潮我就空仓", "冰点空仓是我的规矩", "我这种时候是空着的", "明天要是昨日涨停继续普遍有肉，人气板这口才算开了。"]) assert.deepEqual(crossedLine(fine), [], fine);
});

test("态度由逐条结果定：不碰、再看看、对胃口", () => {
  const take = (fits: string[], oks: string[]) => ({ modes: fits.map(fit => ({ modeId: "m", fit })), eyes: oks.map(ok => ({ eye: "e", ok })) }) as unknown as Parameters<typeof appetiteOf>[0];
  assert.equal(appetiteOf(take(["不适用", "不适用"], ["过关", "过关"])), "不碰", "没有一张卡沾边");
  assert.equal(appetiteOf(take(["条件齐"], ["过关", "不过", "不过"])), "不碰", "两条不过");
  assert.equal(appetiteOf(take(["差一步"], ["存疑", "不过"])), "不碰", "有不过、没有一条过关");
  assert.equal(appetiteOf(take(["条件齐"], ["过关", "不过", "过关"])), "再看看", "有一条不过就到不了对胃口");
  assert.equal(appetiteOf(take(["差一步"], ["过关", "存疑"])), "再看看", "刚好一半不算过半");
  assert.equal(appetiteOf(take(["差一步"], ["过关", "过关", "存疑"])), "对胃口");
  assert.equal(appetiteOf(take(["条件齐"], ["存疑", "存疑"])), "对胃口");
});

test("口气核对：穿帮话（资料没给、作为AI）和套话算毛病，但不算越线", () => {
  const faults = voiceFaults("作为AI，资料没给分时。");
  assert.deepEqual(faults, ["有套话：资料没给、作为AI"]);
  assert.match(voiceFaults("综上所述，保持谨慎。")[0]!, /有套话：.*保持谨慎/);
  assert.deepEqual(crossedLine("作为AI，资料没给分时。"), []);
  assert.match(voiceFaults("不是高位而是低位。不是弱而是强。").join(""), /不是……而是/);
});

test("开口：第一稿给了买卖建议和目标价，带着具体理由退回重写；第二稿干净就用第二稿", async t => {
  const { run, sent } = drafts("这票我建议你买入，目标价 20 元。", "位置太高，我不碰。");
  assert.equal(await say(t, run), "位置太高，我不碰。");
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent[0]!, /上一稿没通过校验/);
  assert.match(sent[1]!, /上一稿没通过校验：.*目标价.*叫别人买卖/);
});

test("开口：两稿都越线就报错，不保存", async t => {
  const { run, sent } = drafts("明天必涨，赶紧上车。");
  await assert.rejects(say(t, run), (e: Error & { code?: string }) => e.code === "mentor_voice_invalid" && /两次都没通过校验.*打包票/.test(e.message));
  assert.equal(sent.length, 2);
});

test("开口：出现「资料没给」「作为AI」这类穿帮话会退回重写；第二稿还有套话就照用，不报错", async t => {
  const first = drafts("作为AI，资料没给分时，我说不好。", "分时没看到，我不乱说。");
  assert.equal(await say(t, first.run), "分时没看到，我不乱说。");
  assert.match(first.sent[1]!, /有套话：资料没给、作为AI/);
  const stubborn = drafts("资料没给分时，我说不好。");
  assert.equal(await say(t, stubborn.run), "资料没给分时，我说不好。");
  assert.equal(stubborn.sent.length, 2);
});

test("未核数字：资料里找不到的数字标出来，不作废整稿；一二三这类口语数量和资料里有的不标", () => {
  assert.deepEqual(unverifiedNumbers("涨停 226 家，炸板率 13.10%，就两三只能看，中位数 9.11%，一共 8731 只。", "市场涨停 226家。收盘炸板率 13.1%。").sort(), ["8731", "9.11"]);
});

test("看票和聊天成稿里的未核数字都标出来", async t => {
  const ctx = userCtx(t);
  const draft = { ...stockDraft(persona), talk: stockDraft(persona).talk + "我心里那根线在 8731 那里。" };
  const take = await lookAtStock(ctx, "tuixue", { symbol: "600003", llm }, { ...stockDeps("2026-12-16"), run: reply(draft) });
  assert.deepEqual(take.unverified, ["8731"]);
  const { run } = drafts("今天涨停 226 家还行，可 8731 这种数我没见过。");
  const out = await talkToMentor(ctx, "tuixue", { message: "今天怎么看？", llm }, { run, readFrames: frames([closeFrame("2026-11-30")]) });
  assert.deepEqual(out.reply.unverified, ["8731"]);
  assert.equal(out.lines.length, 2);
});

test("套话：句首的「综上，」和单独一句的「仅供参考。」由程序删掉；嵌在句子中间、删了不通的原样留着交给口气核对", () => {
  assert.equal(tidyCliches("综上，高标还封得住。总的来说：我还敢看。仅供参考。"), "高标还封得住。我还敢看。");
  assert.equal(tidyCliches("值得注意的是，龙头没开板。\n拭目以待"), "龙头没开板。");
  assert.equal(tidyCliches("仅供参考的那几只我不看。"), "仅供参考的那几只我不看。", "不是自成一句的不删");
  assert.equal(tidyCliches("我会保持谨慎一点。"), "我会保持谨慎一点。");
  assert.deepEqual(JSON.parse(tidyReply('```json\n{"a":"综上所述，空着。","b":["总体来看，弱。"],"n":3}\n```')), { a: "空着。", b: ["弱。"], n: 3 });
});

test("开口：能由程序删的套话不重写，删完直接用；不要思考、带最多写多少", async t => {
  const sent: { message: string; thinking?: boolean; maxTokens?: number }[] = [];
  const run: typeof lightChatTurn = async (opts, req) => { sent.push({ message: req.message, thinking: opts.apiDefaults?.thinkingEnabled, maxTokens: opts.maxTokens }); return reply({ say: "综上所述，位置太高，我不碰。仅供参考。" })(opts, req); };
  t.mock.method(console, "log", () => {});
  assert.equal(await say(t, run), "位置太高，我不碰。");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.thinking, false);
  assert.equal(sent[0]!.maxTokens, 1000);
});

test("开口：删了会不通的套话（夹在句中）仍退回重写一次", async t => {
  t.mock.method(console, "log", () => {});
  const { run, sent } = drafts("这票保持谨慎为好，我不碰。", "位置太高，我不碰。");
  assert.equal(await say(t, run), "位置太高，我不碰。");
  assert.equal(sent.length, 2);
  assert.match(sent[1]!, /有套话：保持谨慎/);
});

test("看票：对不上档案的模式卡由程序丢掉，不重写；看票、聊天都不要思考并带各自的最多写多少，上下文带做过的案例", async t => {
  t.mock.method(console, "log", () => {});
  const ctx = userCtx(t);
  const base = stockDraft(persona);
  const draft = { ...base, modes: [{ modeId: "made-up", fit: "条件齐", why: "编的。" }, ...base.modes] };
  const seen: { context: string; thinking?: boolean; maxTokens?: number }[] = [];
  const spy = (body: unknown): typeof lightChatTurn => async (opts, req) => { seen.push({ context: opts.contextText ?? "", thinking: opts.apiDefaults?.thinkingEnabled, maxTokens: opts.maxTokens }); return reply(body)(opts, req); };
  const take = await lookAtStock(ctx, "tuixue", { symbol: "600003", llm }, { ...stockDeps("2026-12-16"), run: spy(draft) });
  assert.equal(seen.length, 1);
  assert.deepEqual(take.take.modes.map(m => m.modeId), [persona.modes[0]!.id]);
  await talkToMentor(ctx, "tuixue", { message: "今天怎么看？", llm }, { run: spy({ say: "高标还封得住，我还敢看。" }), readFrames: frames([closeFrame("2026-11-30")]) });
  assert.deepEqual(seen.map(s => [s.thinking, s.maxTokens]), [[false, STOCK_TAKE_MAX_TOKENS], [false, CHAT_MAX_TOKENS]]);
  for (const s of seen) assert.match(s.context, /^＝＝ 人格档案 ＝＝\n[\s\S]*【做过的案例】/);
});
