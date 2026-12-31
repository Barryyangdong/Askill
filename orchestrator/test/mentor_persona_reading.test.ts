import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readMentorPersona } from "../src/finance/mentor_persona.ts";
import { buildPersonaReadingPrompt, checkPersonaReading, type PersonaReadingInput } from "../src/finance/mentor_persona_reading.ts";
import { datedWords } from "../src/finance/mentor_day_words.ts";
import { aheadOf } from "../src/finance/mentor_slot.ts";
import { unverifiedNumbers } from "../src/finance/mentor_voice.ts";

const persona = readMentorPersona(fileURLToPath(new URL("../../", import.meta.url)), "tuixue")!;
const input: PersonaReadingInput = {
  persona, date: "2026-11-30", slot: "收盘",
  facts: ["市场涨停 226 家。", "收盘炸板率 13.1%。", "最高标 全筑股份 5 板。"],
  themeRotation: "· 人形机器人［连续 5 天以上］12 1 2 37 38",
  recentDays: [{ date: "2026-11-27", text: "涨停 417 家" }],
};
const good = () => ({
  line: "高标还封得住，这个盘我还敢看。",
  stageId: persona.cycle.stages[0].id, stageWhy: "涨停从 417 家回到 226 家，龙头还在。", core: "全筑股份 5 板，是眼下最高的。",
  modes: [{ modeId: persona.modes[0].id, fit: "差一步", have: ["有 5 板的高标"], lack: ["明天竞价要有量"] }],
  plan: { better: "高标继续封死，打板这张卡生效。", asExpected: "高标震荡，只看不动。", worse: "高标补跌，空仓。" },
  avoid: "后排跟风的板不碰。",
  journal: "今天涨停 226 家，比上个交易日的 417 家少了快一半，但炸板率只有 13.1%，说明封得住。人形机器人已经连着好几天有涨停，这种有持续性的方向才值得看。我的做法很简单，高标封得死就跟，封不死就走。",
});

test("提示词里同时有人格、当天盘面、题材多日演变和近期读数；没有旧手记时不要求对账", () => {
  const { context, message } = buildPersonaReadingPrompt(input);
  for (const part of ["人格档案", "【模式】", "交割单里的实际做法", "市场涨停 226 家", "题材多日演变", "近期每日情绪读数"]) assert.ok(context.includes(part), part);
  assert.doesNotMatch(context, /前几天的手记/);
  assert.match(message, /第一人称/);
  assert.match(message, /不写具体价位/);
  assert.match(message, /模拟视角，没有账户/);
  assert.match(message, /第一篇手记/);
  assert.ok(message.includes(persona.modes[0].id));
});

test("有前几天的手记时，手记和预案进提示词，并要求先对账", () => {
  const { context, message } = buildPersonaReadingPrompt({ ...input, earlier: [{ date: "2026-11-27", journal: "高潮日我不追。", plan: good().plan }] });
  assert.match(context, /2026-11-27：高潮日我不追。｜当时的预案：超预期/);
  assert.match(message, /先对账/);
  assert.match(message, /再用 reviewHit 交代带着预案的那一篇里，今天收盘实际走的是三套里的哪一套/);
  assert.match(message, /对不上就写 none，不为了显得准硬挑一套/);
  assert.match(message, /、review、reviewHit。$/);
  assert.doesNotMatch(buildPersonaReadingPrompt(input).message, /reviewHit/, "第一篇没有旧预案，不要这一项");
  const noon = buildPersonaReadingPrompt({ ...input, slot: "11:30", earlier: [{ date: "2026-11-27", journal: "高潮日我不追。", plan: good().plan }] }).message;
  assert.match(noon, /先对账/);
  assert.doesNotMatch(noon, /reviewHit/, "盘中那篇今天还没走完，不问走的是哪一套");
  assert.match(noon, /、review。$/);
});

test("旧手记里的今天、昨天、明天换成日期再给他看：不会把那天的「昨天」抄成今天的；预案和读数的名字不动", () => {
  // 12-25 是周五：昨天 12-24，明天是下个交易日 12-28；12-28 是周一：昨天是 12-25
  const cases: [string, string, string][] = [
    ["2026-12-25", "人形机器人昨天19只首板今天0只续上，明天先看竞价。", "人形机器人12月24日19只首板12月25日0只续上，12月28日先看竞价。"],
    ["2026-12-28", "昨天4只今天只续1只，前天那批没了，今晚想清楚，明早再说。", "12月25日4只12月28日只续1只，12月24日那批没了，12月28日晚上想清楚，12月29日早上再说。"],
    ["2026-12-25", "昨日涨停中位数-2.1%，昨天涨停的票没肉；昨日10天6板的国光电器跌停。", "昨日涨停中位数-2.1%，昨天涨停的票没肉；12月24日10天6板的国光电器跌停。"],
    ["2026-12-25", "下周一看天融信。说明天融信最硬，目前天梯断了，如今天融信独活，今天国际没动，今天天融信开板。", "12月28日看天融信。说明天融信最硬，目前天梯断了，如今天融信独活，今天国际没动，12月25日天融信开板。"],
    ["2026-12-31", "明天不看，今日收工。", "1月4日不看，12月31日收工。"],
  ];
  for (const [day, text, want] of cases) assert.equal(datedWords(text, day), want);
  const plan = { ...good().plan, worse: "昨天的板成片杀，今天那批跟着走" };
  const { context } = buildPersonaReadingPrompt({ ...input, date: "2026-12-28", earlier: [{ date: "2026-12-25", journal: "人形机器人昨天19只首板。", plan }] });
  assert.match(context, /2026-12-25：人形机器人12月24日19只首板。｜当时的预案：[^\n]*不及 昨天的板成片杀，今天那批跟着走/);
});

test("收盘后写的那篇往后看下一个交易日：第二天开市写明天，周五和节前写下周一，长假前写下个交易日", () => {
  const cases: [string, string][] = [["2026-12-28", "明天"], ["2026-12-25", "下周一"], ["2026-12-31", "下周一"], ["2027-02-04", "下个交易日"], ["2027-09-14", "下个交易日"], ["2029-03-02", "下周一"]];
  for (const [day, want] of cases) for (const slot of ["收盘", "补采收盘", "15:00"]) assert.equal(aheadOf(slot, day), want, `${day} ${slot}`);
  assert.deepEqual(["09:25", "10:00", "11:30", "14:00"].map(slot => aheadOf(slot, "2026-12-25")), ["今天接下来", "今天接下来", "下午", "尾盘"], "盘中那篇不看是周几");
  const friday = buildPersonaReadingPrompt({ ...input, date: "2026-12-25", stocks: ["全筑股份 603030｜5 板"] }).message;
  assert.match(friday, /明天不开市，往后看的是下周一[\s\S]*给下周一写三种剧本/);
  assert.equal(friday.replace("明天不开市", "").replace("不写明天", "").includes("明天"), false, "除了叮嘱那一句，不再出现「明天」");
  assert.doesNotMatch(buildPersonaReadingPrompt(input).message, /不开市/, "第二天照常开市的不多这一句");
});

test("盘中写的那篇往后看的是今天剩下的：午间说下午，不说明天；收盘那篇才给明天写", () => {
  const say = (slot: string) => buildPersonaReadingPrompt({ ...input, slot, stocks: ["全筑股份 603030｜5 板"] }).message;
  const noon = say("11:30");
  for (const want of [/现在是午休，今天只走完了上午/, /差的条件要写成下午盘中看得见的具体现象/, /给下午写三种剧本/, /下午盘中要看到什么现象才算数/, /need、drop 是下午看到什么算对/, /他午休时脱口而出的一句话，10 到 45 字，说上午这个盘/]) assert.match(noon, want);
  assert.equal(noon.replaceAll("不写明天", "").includes("明天"), false, "除了叮嘱那一句，不再出现「明天」");
  assert.match(say("14:00"), /现在是盘中 14:00，今天还没走完[\s\S]*给尾盘写三种剧本/);
  assert.match(say("10:00"), /给今天接下来写三种剧本/);
  for (const close of ["收盘", "补采收盘", "15:00"]) {
    assert.match(say(close), /他收盘后脱口而出的一句话，10 到 45 字，说今天这个盘/);
    assert.match(say(close), /给明天写三种剧本[\s\S]*need、drop 是明天看到什么算对/);
    assert.doesNotMatch(say(close), /现在是|下午/);
  }
});

test("走的是哪一套：有带预案的旧手记才留；只能是三套之一或都没对上", () => {
  const withPlan = { ...input, earlier: [{ date: "2026-11-27", journal: "高潮日我不追。", plan: good().plan }] };
  assert.equal(checkPersonaReading({ ...good(), review: "符合那套兑现了。", reviewHit: "asExpected" }, withPlan).reading.reviewHit, "asExpected");
  assert.equal(checkPersonaReading({ ...good(), review: "三套都没走成。", reviewHit: "none" }, withPlan).reading.reviewHit, "none");
  assert.equal(checkPersonaReading({ ...good(), review: "符合那套兑现了。" }, withPlan).reading.reviewHit, undefined, "没写就没有，页面照旧按文字判");
  assert.equal(checkPersonaReading({ ...good(), reviewHit: "asExpected" }, input).reading.reviewHit, undefined, "没有旧预案，多写了也不留");
  assert.equal(checkPersonaReading({ ...good(), reviewHit: "worse" }, { ...input, earlier: [{ date: "2026-11-27", journal: "高潮日我不追。" }] }).reading.reviewHit, undefined, "旧手记不带预案也不留");
  assert.equal(checkPersonaReading({ ...good(), review: "符合那套兑现了。", reviewHit: "asExpected" }, { ...withPlan, slot: "11:30" }).reading.reviewHit, undefined, "盘中那篇多写了也不留");
  assert.equal(checkPersonaReading({ ...good(), review: "符合那套兑现了。", reviewHit: "符合那套" }, withPlan).reading.reviewHit, "asExpected", "照提示词里的中文说法写的认下来");
  assert.equal(checkPersonaReading({ ...good(), review: "不及那套走出来了。", reviewHit: "不及" }, withPlan).reading.reviewHit, "worse");
  assert.equal(checkPersonaReading({ ...good(), review: "符合那套兑现了。", reviewHit: "都对" }, withPlan).reading.reviewHit, undefined, "别的写法当没写，不为这一项退回整篇");
});

test("成稿里的数字逐个核对：资料里有的放行，没有的列出来，不作废整稿", () => {
  assert.deepEqual(checkPersonaReading(good(), input).unverified, []);
  const draft = good();
  draft.journal += "昨日涨停的票今天中位数涨了 9.11%，一共 8731 只封板。";
  const checked = checkPersonaReading(draft, input);
  assert.deepEqual(checked.unverified.sort(), ["8731", "9.11"]);
  assert.ok(checked.reading.journal.includes("8731 只"));
  assert.deepEqual(unverifiedNumbers("就两三只能看，13.10% 的炸板率", "炸板率 13.1%"), []);
  // 资料里带小数的，少写几位算对上：四舍五入、直接去掉后面几位都行；写错一位、剩不到三位的照旧列出来
  const source = "成交额 11346.11 亿元，20 日均值 14954.97 亿元，昨日连板 8.3444%，炸板率 26.7%";
  assert.deepEqual(unverifiedNumbers("量能 11346 亿元对均量 14954 亿元、约 14955 亿元，连板 8.34%", source), []);
  assert.deepEqual(unverifiedNumbers("均值 14994.97 亿元，26 日铺到 8 只", source).sort(), ["14994.97", "26", "8"]);
});

test("档案里没有的周期阶段拒绝；对不上档案的模式卡由程序丢掉，一张都不剩才拒绝", () => {
  assert.throws(() => checkPersonaReading({ ...good(), stageId: "made-up" }, input), /周期阶段不在档案里/);
  const draft = good();
  draft.modes = [{ ...draft.modes[0], modeId: "made-up" }, draft.modes[0]];
  const fixed = checkPersonaReading(draft, input);
  assert.deepEqual(fixed.reading.modes.map(m => m.modeId), [persona.modes[0].id]);
  assert.ok(fixed.reading.modes.every(m => m.modeId !== "made-up"));
  assert.deepEqual(fixed.dropped, ["模式不在档案里：made-up"]);
  const none = good();
  for (const m of none.modes) m.modeId = "made-up";
  assert.throws(() => checkPersonaReading(none, input), /模式卡一张都对不上档案/);
});

test("打法和周期的编号写进了句子：换成档案里的名字，编号那两栏不动", () => {
  const draft = good(), [mode, stage] = [persona.modes[0], persona.cycle.stages[0]];
  draft.plan.better = `高标封死，这时候${mode.id}才认它。`;
  draft.modes[0].lack = [`还在 ${stage.id} 里`];
  const { reading } = checkPersonaReading(draft, input);
  assert.equal(reading.plan.better, `高标封死，这时候「${mode.title.split(/[（(：:]/)[0]}」才认它。`);
  assert.deepEqual(reading.modes[0].lack, [`还在 「${stage.name.split(/[（(：:]/)[0]}」 里`]);
  assert.deepEqual([reading.modes[0].modeId, reading.stageId], [mode.id, stage.id]);
});

test("第二天不开市：他照习惯写的「明天」换成下周一；「明天不开市」、对账里讲前几天的不动；第二天开市的一个字不改", () => {
  const draft = { ...good(), journal: good().journal + "今天散完明天没人接。明天不开市，急什么。", review: "12月30日那篇说明天看承接，落空了。" };
  const eve = checkPersonaReading(draft, { ...input, date: "2026-12-31" }).reading;
  assert.match(eve.journal, /今天散完下周一没人接。明天不开市，急什么。$/);
  assert.deepEqual(eve.modes[0].lack, ["下周一竞价要有量"]);
  assert.equal(eve.review, draft.review);
  const usual = checkPersonaReading(draft, input).reading;
  assert.deepEqual([usual.journal, usual.modes[0].lack], [draft.journal, ["明天竞价要有量"]]);
});

test("条件写成一整句而不是数组时也收下，当成一条", () => {
  const draft = good() as Record<string, any>;
  draft.modes[0].have = "有 5 板的高标";
  draft.modes[0].lack = "";
  const { reading } = checkPersonaReading(draft, input);
  assert.deepEqual(reading.modes[0].have, ["有 5 板的高标"]);
  assert.deepEqual(reading.modes[0].lack, []);
});

test("给了个股明细才要求落到个股；点到的票必须在明细里，条件里的数字一样要核对", () => {
  assert.doesNotMatch(buildPersonaReadingPrompt(input).message, /watch/);
  const withStocks = { ...input, stocks: ["全筑股份 603030｜5板｜首封 09:25｜开板 0 次｜封单 1.55 亿｜流通 45.8 亿"] };
  const { context, message } = buildPersonaReadingPrompt(withStocks);
  assert.match(context, /当日个股明细/);
  assert.match(message, /最多 4 只/);
  assert.match(message, /只挑落在你自己打法里的那一类/, "各盯各的那一类，不是谁最高盯谁");
  assert.match(message, /一只都看不上就给空数组/, "可以一只都不盯");
  assert.match(message, /不写价位，不写买卖指令/);
  const pick = { stock: "全筑股份", modeId: persona.modes[0].id, why: "5 板，09:25 就封死，开板 0 次。", need: "明天竞价有量、开盘强于大盘。", drop: "竞价被抢高、开盘没人接。" };
  const ok = checkPersonaReading({ ...good(), watch: [pick] }, withStocks);
  assert.equal(ok.reading.watch[0].stock, "全筑股份");
  assert.deepEqual(ok.unverified, []);
  assert.deepEqual(checkPersonaReading({ ...good(), watch: [{ ...pick, why: "封单 9.9 亿。" }] }, withStocks).unverified, ["9.9"]);
  const stranger = checkPersonaReading({ ...good(), watch: [{ ...pick, stock: "某某科技" }, pick] }, withStocks);
  assert.deepEqual(stranger.reading.watch.map(w => w.stock), ["全筑股份"], "明细外的票丢掉，其余照留");
  assert.deepEqual(stranger.dropped, ["盯的票不在当日个股明细里：某某科技"]);
  const offCard = checkPersonaReading({ ...good(), watch: [{ ...pick, modeId: "made-up" }] }, withStocks);
  assert.deepEqual(offCard.reading.watch, []);
  assert.match(offCard.dropped.join(""), /模式不在档案里/);
  assert.deepEqual(checkPersonaReading(good(), withStocks).reading.watch, []);
});
