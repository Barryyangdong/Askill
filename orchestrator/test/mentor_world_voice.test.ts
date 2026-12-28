import assert from "node:assert/strict";
import test from "node:test";
import { readMentorPersona, stockSteps } from "../src/finance/mentor_persona.ts";
import { appetiteOf, buildStockPrompt, checkStockTake, limitStreak, lookAtStock, STOCK_TAKE_MAX_TOKENS } from "../src/finance/mentor_stock.ts";
import type { StockFacts } from "../src/finance/mentor_stock_facts.ts";
import { CHAT_MAX_TOKENS, talkToMentor } from "../src/finance/mentor_chat.ts";
import { crossedLine, numberSlips, parseJson, speak, tidyCliches, tidyReply, unverifiedNumbers, voiceFaults } from "../src/finance/mentor_voice.ts";
import type { lightChatTurn } from "../src/light_chat.ts";
import { bars, closeFrame, frames, llm, repoRoot, reply, stockDeps, stockDraft, userCtx } from "./helpers/mentor_world.ts";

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
  for (const bad of ["现在最好就是空仓", "今天应该先减仓", "你还是清仓吧", "这只明天会涨停", "大家这两天还是先减仓", "跌停这么多，还是空仓为好。", "看不懂就还是清仓吧", "还是空仓的好，别硬上。"])
    assert.ok(crossedLine(bad).length > 0, bad);
  for (const fine of ["退潮我就空仓", "冰点空仓是我的规矩", "我这种时候是空着的", "没有好板，今天还是空仓。", "接力没长出来，还是空仓等。", "我自己还是空仓，不接烂板。", "弟这种天还是空仓吧，看戏。", "明天要是昨日涨停继续普遍有肉，人气板这口才算开了。"]) assert.deepEqual(crossedLine(fine), [], fine);
});

test("这票对不对他的路由逐条结果定：不对路、再看看、对路", () => {
  const take = (fits: string[], oks: string[]) => ({ modes: fits.map(fit => ({ modeId: "m", fit })), eyes: oks.map(ok => ({ eye: "e", ok })) }) as unknown as Parameters<typeof appetiteOf>[0];
  assert.equal(appetiteOf(take(["不适用", "不适用"], ["过关", "过关"])), "不对路", "没有一张打法做这类票");
  assert.equal(appetiteOf(take(["条件齐"], ["过关", "不过", "不过"])), "不对路", "两步不过");
  assert.equal(appetiteOf(take(["差一步"], ["存疑", "不过"])), "不对路", "有不过、没有一步过关");
  assert.equal(appetiteOf(take(["条件齐"], ["过关", "不过", "过关"])), "再看看", "有一步不过就到不了对路");
  assert.equal(appetiteOf(take(["差一步"], ["过关", "存疑"])), "再看看", "刚好一半不算过半");
  assert.equal(appetiteOf(take(["差一步"], ["过关", "过关", "存疑"])), "再看看", "步步过关而打法还差一步：没有打法条件齐托底，到不了对路");
  assert.equal(appetiteOf(take(["条件齐"], ["存疑", "存疑"])), "再看看", "打法条件齐而他每一步都拿不准，也到不了对路");
  assert.equal(appetiteOf(take(["不适用", "条件齐"], ["过关", "存疑", "存疑"])), "对路", "有一张打法条件齐、没有一步不过、至少一步过关");
  assert.equal(appetiteOf(take(["条件齐"], ["过关"])), "对路", "只判一步也行：看票只判票自己的那几步");
});

test("看票只判这只票：提示词只给看票自己的步骤，说明看大盘、看自己仓位的步骤不在这里判，并带上他对大盘已经说过的态度", () => {
  const facts: StockFacts = { symbol: "600003", name: "样例股份", date: "2026-12-16", slot: "收盘", asOf: "2026-12-16T08:00:00.000Z", sections: [], bars: bars("2026-12-16"), seats: [], gaps: [] };
  const mine = stockSteps(persona).map(o => o.step), elsewhere = persona.look.order.filter(o => o.scope && o.scope !== "stock").map(o => o.step);
  assert.ok(mine.length > 0 && elsewhere.length > 0, "退学炒股的看票顺序里两种步骤都有");
  const { message } = buildStockPrompt(persona, facts, "", "", { date: "2026-12-16", slot: "收盘", attitude: "在防守", line: "今天不是我出手的盘。" });
  assert.ok(message.includes(mine.join(" → ")), "只列看票自己的步骤");
  for (const step of elsewhere) assert.ok(message.includes(`「${step}」`), step + " 写明不在这里判");
  assert.match(message, /这里都不判/);
  assert.ok(message.includes("今天不是我出手的盘。"), "他对大盘的态度原话带上，免得在每只票上重判一遍");
  assert.doesNotMatch(buildStockPrompt(persona, facts, "", "").message, /对大盘的态度已经在手记里说了/, "他没看过盘就不提");
});

test("看票校验：模型把看大盘、看自己仓位的步骤也判了，由程序丢掉；一步不剩、或步骤名对不上档案才退回", () => {
  const facts = { bars: bars("2026-12-16") } as unknown as StockFacts, base = stockDraft(persona);
  const mine = stockSteps(persona).map(o => o.step), market = persona.look.order.find(o => o.scope === "market")!.step;
  const eye = (step: string, ok = "不过") => ({ step, see: "大盘跌了一天。", say: "今天不该动。", ok });
  const mixed = checkStockTake({ ...base, marks: [], eyes: [eye(market), ...base.eyes] }, persona, facts, "");
  assert.deepEqual(mixed.take.eyes.map(e => e.step), mine.slice(0, 2), "看大盘的那一步不进结论");
  assert.ok(mixed.dropped.some(d => d.includes(market)));
  assert.equal(appetiteOf(mixed.take), "再看看", "大盘那一步的「不过」不再把票判成不对路");
  assert.throws(() => checkStockTake({ ...base, marks: [], eyes: [eye(market)] }, persona, facts, ""), /只判这只票自己的那几步/);
  assert.throws(() => checkStockTake({ ...base, marks: [], eyes: [eye("编的一步")] }, persona, facts, ""), /不是他的看票步骤/);
  assert.throws(() => checkStockTake({ ...base, marks: [], role: undefined }, persona, facts, ""), "它在他眼里是什么票必须写");
});

test("看票校验：连着两天以上收在涨停价的票，身份写成「首板」的退回", () => {
  const day = (date: string, prev: number, pct: number) => { const close = Number((prev * (1 + pct / 100)).toFixed(2)); return { date, open: prev, high: close, low: prev, close, volume: 1000, amount: 1e7 }; };
  const run = (...pcts: number[]) => { const out = [{ date: "2026-12-10", open: 10, high: 10, low: 10, close: 10, volume: 1000, amount: 1e7 }]; pcts.forEach((p, i) => out.push(day(`2026-12-${11 + i}`, out.at(-1)!.close, p))); return out as never; };
  assert.equal(limitStreak(run(1, 10, 10), "600003"), 2);
  assert.equal(limitStreak(run(10, 10, 3), "600003"), 0, "最后一天没涨停就是 0");
  assert.equal(limitStreak(run(1, 2, 10), "600003"), 1);
  assert.equal(limitStreak(run(10, 10), "300003"), 0, "创业板 10% 不是涨停");
  assert.equal(limitStreak(run(20, 20), "300003"), 2);
  const base = { ...stockDraft(persona), marks: [] }, facts = (bars: never) => ({ symbol: "600003", date: "2026-12-13", bars }) as unknown as StockFacts;
  assert.throws(() => checkStockTake({ ...base, role: "首板" }, persona, facts(run(1, 10, 10)), ""), /连着 2 天收在涨停价，不是首板/);
  assert.equal(checkStockTake({ ...base, role: "首板" }, persona, facts(run(1, 2, 10)), "").take.role, "首板", "真是首板就照收");
  assert.equal(checkStockTake({ ...base, role: "二板前排" }, persona, facts(run(1, 10, 10)), "").take.role, "二板前排");
  for (const role of ["首板后的二连板", "首板次日加速", "2连板（首板放量）"]) assert.equal(checkStockTake({ ...base, role }, persona, facts(run(1, 10, 10)), "").take.role, role, "提到首板、说的是连板的不退回");
});

test("数字方向：「A 比 B 还大」而 A 更小、「从 X 掉到 Y」而 Y 更大这类说反的抓出来，退回重写；单位不同、没说反的不抓", () => {
  for (const wrong of ["炸板 32 家比涨停 41 家还多。", "涨停 38 家比昨天的 52 家还多，情绪在回暖。", "炸板率从 21.5% 降到 32.1%，封得住了。", "涨停从 52 家升到 38 家。"]) {
    assert.equal(numberSlips(wrong).length, 1, wrong);
    assert.match(voiceFaults(wrong).join(""), /说反了/, wrong);
  }
  for (const fine of ["涨停 52 家比昨天的 38 家还多。", "炸板率从 32.1% 降到 21.5%。", "涨停从 38 家升到 52 家。", "涨停 41 家，比 5 板还高的没有。", "从 9:30 到 10:00 一直在封板。", "他从 2 板做到 5 板。", "成交从 1.2 万亿缩到 9800 亿。", "成交 9800 多亿，比昨天 1.2 万亿还少。"]) {
    assert.deepEqual(numberSlips(fine), [], fine);
  }
  assert.equal(numberSlips("成交从 9800 亿缩到 1.2 万亿。").length, 1, "「万亿」和「亿」换算了比");
  // 重写后还说反的，那两个数标出来给读者看
  assert.deepEqual(unverifiedNumbers("炸板 32 家比涨停 41 家还多。", "涨停 41 家。炸板 32 家。").sort(), ["32", "41"]);
});

test("内部编号：整理档案时的「图 151」这类编号出现在成稿里算毛病，退回重写", () => {
  assert.match(voiceFaults("图151 那天我就是这么做的。").join(""), /读者看不懂的编号（「图151」）/);
  assert.match(voiceFaults("像图 22 那一笔。").join(""), /图 22/);
  assert.match(voiceFaults("都是盯着最强那个追的，图151显示那天就上了。").join(""), /（「图151」）/);
  assert.match(voiceFaults("那一笔〔287〕我记得。").join(""), /（「〔287〕」）/);
  assert.deepEqual(voiceFaults("这张图我看了三遍。"), []);
  // 名字或词以「图」结尾、后面跟着数字的不是编号：真模型小测里「广东鸿图3板」被当成「图3」，白白重写了一稿
  for (const ok of ["广东鸿图3板接过来，全市场最高。", "中科星图 2 板，航天宏图1板。", "持仓截图 868 个交易日里没见过。"]) assert.deepEqual(voiceFaults(ok), [], ok);
  assert.deepEqual(crossedLine("图151 那天我就是这么做的。"), [], "不算越线");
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
