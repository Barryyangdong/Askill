import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { attitudeOf, mentorLedger, mentorPersonaView, oneStepAway, scriptVerdicts, type BoardDeps } from "../src/finance/mentor_board.ts";
import { defendModes, readMentorPersona } from "../src/finance/mentor_persona.ts";
import { savedDates } from "../src/finance/mentor_journal.ts";
import { mentorRoute } from "../src/finance/mentors.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const persona = readMentorPersona(repoRoot, "tuixue")!;
const now = new Date("2026-12-01T20:00:00+08:00");

function setup(t: test.TestContext) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-board-"));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  return { repoRoot, dataRoot, node: process.execPath, python: "python" };
}
const reading = (fits: string[], extra: Record<string, unknown> = {}) => ({
  stageId: persona.cycle.stages[0].id, stageWhy: "涨停 226 家。", core: "算力是核心。后面还有一句。",
  modes: fits.map((fit, i) => ({ modeId: persona.modes[i % persona.modes.length].id, fit, have: [], lack: [] })),
  watch: [{ stock: "全筑股份", modeId: persona.modes[0].id, why: "5 板。", need: "竞价有量。", drop: "没人接。" }],
  plan: { better: "高标继续封死。", asExpected: "高标震荡。", worse: "高标补跌。" },
  avoid: "后排不碰。", journal: "今天涨停 226 家。", ...extra,
});
function save(ctx: { dataRoot: string }, mentorId: string, date: string, body: ReturnType<typeof reading>) {
  const dir = path.join(ctx.dataRoot, "mentor-journal", mentorId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, date + ".json"), JSON.stringify([{
    id: date, mentorId, date, slot: "收盘", asOf: date + "T07:30:00.000Z", frameId: date + "-close", generatedAt: date + "T08:00:00.000Z",
    reading: body, unverified: [], gaps: [], edition: "persona-1",
  }]));
}
const series = (days: string[], missing: string[] = []): NonNullable<BoardDeps["series"]> => async () => ({
  gaps: [], complete: true,
  series: days.map((d, i) => missing.includes(d)
    ? { date: d, status: "missing" as const, settled: null, note: "还没开盘", cached: false, fetched_at: null, values: { limit_up: null, highest_board: null, broken_rate: null, money_effect: null } }
    : { date: d, status: "ok" as const, settled: true, note: "", cached: true, fetched_at: null, values: { limit_up: 200 + i, highest_board: 5, broken_rate: 0.131, money_effect: 3.456 } }),
});

test("态度由模式适配推出：有条件齐 → 可出手；只有差一步 → 等信号；全不适用 → 不做；没有手记 → 未看盘", () => {
  assert.equal(attitudeOf(reading(["不适用", "差一步", "条件齐"])), "可出手");
  assert.equal(attitudeOf(reading(["不适用", "差一步"])), "等信号");
  assert.equal(attitudeOf(reading(["不适用"])), "不做");
  assert.equal(attitudeOf(undefined), "未看盘");
});

test("防守的打法（止损、减仓、空仓等待）条件齐不算可出手：出手的打法都用不上、用得上的只有防守的 → 在防守", () => {
  // reading() 按顺序把适配贴到档案的打法上：第一张当防守的
  const defend = new Set([persona.modes[0].id]);
  assert.equal(attitudeOf(reading(["条件齐", "不适用", "不适用"]), defend), "在防守", "条件齐的只有防守打法");
  assert.equal(attitudeOf(reading(["差一步", "不适用"]), defend), "不做", "防守的打法还没到条件齐，不算在防守");
  assert.equal(attitudeOf(reading(["条件齐", "差一步"]), defend), "等信号", "出手的打法还差一步");
  assert.equal(attitudeOf(reading(["条件齐", "条件齐"]), defend), "可出手");
  assert.equal(attitudeOf(reading(["不适用", "条件齐"]), defend), "可出手", "防守打法用不上不影响");
  assert.equal(attitudeOf(reading(["不适用", "不适用"]), defend), "不做");
  assert.equal(attitudeOf(reading(["条件齐"])), "可出手", "没说哪些是防守打法时照旧");
});

test("「差一步」要名副其实：只差一样才算还差一步；模型标了差一步、实际差两样以上的算还对不上", () => {
  const mode = (fit: string, lack: string[], i = 1) => ({ modeId: persona.modes[i].id, fit, have: [], lack });
  assert.deepEqual([oneStepAway(mode("差一步", ["竞价要有量"])), oneStepAway(mode("差一步", [])), oneStepAway(mode("差一步", ["a", "b"])), oneStepAway(mode("条件齐", [])), oneStepAway(mode("不适用", ["a"]))], [true, true, false, false, false]);
  const r = (...modes: ReturnType<typeof mode>[]) => ({ ...reading([]), modes });
  assert.equal(attitudeOf(r(mode("差一步", ["竞价要有量"]))), "等信号");
  assert.equal(attitudeOf(r(mode("差一步", ["竞价要有量", "主线要扩散", "高标要回封"]))), "不做", "差三样不是还差一步");
  assert.equal(attitudeOf(r(mode("差一步", ["a", "b"]), mode("差一步", ["c"], 2))), "等信号", "有一张只差一样就算");
  // 出手的差好几样、防守的条件齐：他在防守
  const defend = new Set([persona.modes[0].id]);
  assert.equal(attitudeOf(r(mode("条件齐", [], 0), mode("差一步", ["a", "b", "c"])), defend), "在防守");
});

test("档案里的防守打法：每位至少留一张出手的；对账单把防守打法的编号带给页面，两边按同一条规则算态度", async t => {
  const defend = defendModes(persona);
  assert.ok(defend.size > 0 && defend.size < persona.modes.length);
  for (const id of defend) assert.equal(persona.modes.find(m => m.id === id)?.side, "defend");
  const ctx = setup(t);
  // 只有防守的那张条件齐，出手的都用不上
  const fits = persona.modes.map(m => defend.has(m.id) ? "条件齐" : "不适用");
  save(ctx, "tuixue", "2026-11-27", reading(fits));
  const ledger = await mentorLedger(ctx, "tuixue", { now, series: series(["2026-11-26", "2026-11-27", "2026-11-30"]) });
  assert.ok(ledger.available);
  assert.deepEqual(ledger.persona.defend, [...defend]);
  assert.equal(ledger.days[0].attitude, "在防守");
});

test("完整档案：没有档案返回 available:false；出处来自随仓库发布的 sources 文件，只有日期和网址", async t => {
  const ctx = setup(t);
  assert.deepEqual(await mentorPersonaView(ctx, "tgb-0"), { available: false });
  const view = await mentorPersonaView(ctx, "tuixue");
  assert.ok(view.available && view.sources && view.refCount > 10);
  assert.equal(view.persona.modes.length, persona.modes.length);
  const used = persona.principles[0].refs[0];
  assert.match(view.sources.links[String(used)]?.url ?? "", /^https?:\/\//);
  assert.ok(Object.values(view.sources.links).every(l => /^https?:\/\//.test(l.url) && !("text" in l)));
});

test("换一个存储：手记从新存储读，原数据目录下不落文件", async t => {
  const { filesUnder, swapStore } = await import("./helpers/swap_store.ts");
  const ctx = setup(t);
  const other = swapStore(t, ctx.dataRoot);
  save({ dataRoot: other }, "tuixue", "2026-11-30", reading(["可出手"]));
  assert.deepEqual(await savedDates(ctx as never, "tuixue"), ["2026-11-30"]);
  assert.deepEqual(filesUnder(ctx.dataRoot), []);
});

test("剧本判定只认点了名又有结论的分句；含糊或一句里点两条的都留待对账", () => {
  assert.deepEqual(scriptVerdicts(undefined), { better: "待对账", asExpected: "待对账", worse: "待对账" });
  // 手记自己交代了走的是哪一套就照它：那一套应验，另两套只是没走到；三套都没对上才是落空。没有对账文字（或盘面没定稿）时不认
  assert.deepEqual(scriptVerdicts("符合那一档兑现：高度没上去，资金换到低位。", "asExpected"), { better: "没走这套", asExpected: "应验", worse: "没走这套" });
  assert.deepEqual(scriptVerdicts("三条都没走成。", "none"), { better: "落空", asExpected: "落空", worse: "落空" });
  assert.deepEqual(scriptVerdicts(undefined, "worse"), { better: "待对账", asExpected: "待对账", worse: "待对账" });
  assert.deepEqual(scriptVerdicts("符合那一档兑现：高度没上去，资金换到低位。"), { better: "待对账", asExpected: "待对账", worse: "待对账" }, "早先的手记没有这一项，说法对不上固定句式就还是待对账");
  assert.deepEqual(scriptVerdicts("昨天写的比预期强那套兑现了，证通电子开板被接回去。"), { better: "应验", asExpected: "待对账", worse: "待对账" });
  assert.deepEqual(scriptVerdicts("比预期弱的预案落空，没有成片跌停；和预期一样这条还在走。"), { better: "待对账", asExpected: "还在走", worse: "落空" });
  assert.deepEqual(scriptVerdicts("上周五等的高标封死，兑现了。"), { better: "待对账", asExpected: "待对账", worse: "待对账" });
  assert.deepEqual(scriptVerdicts("不是比预期强，是和预期一样，兑现了。"), { better: "待对账", asExpected: "待对账", worse: "待对账" });
});

test("对账：下一交易日按交易日序列定；有下一日手记就带上它的对账和判定，读数换成页面单位", async t => {
  const ctx = setup(t);
  save(ctx, "tuixue", "2026-11-27", reading(["差一步"]));
  save(ctx, "tuixue", "2026-11-30", reading(["条件齐"], { review: "比预期强的那套兑现了。" }));
  const ledger = await mentorLedger(ctx, "tuixue", { now, series: series(["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01"], ["2026-12-01"]) });
  assert.ok(ledger.available);
  assert.deepEqual(ledger.days.map(d => d.date), ["2026-11-30", "2026-11-27"]);
  const [latest, older] = ledger.days;
  assert.equal(latest.next, null);
  assert.match(latest.nextWhy ?? "", /下一个交易日还没有盘面/);
  assert.equal(older.next?.date, "2026-11-30");
  assert.equal(older.next?.verdicts.better, "应验");
  assert.equal(older.next?.journal?.review, "比预期强的那套兑现了。");
  assert.deepEqual(older.next?.readings.map(c => [c.label, c.value, c.prev, c.unit]),
    [["涨停家数", 202, 201, "家"], ["最高板", 5, 5, "板"], ["炸板率", 13.1, 13.1, "%"], ["昨日涨停溢价", 3.46, 3.46, "%"]]);
  assert.equal(older.attitude, "等信号");
  assert.deepEqual(older.plan, { better: "高标继续封死。", asExpected: "高标震荡。", worse: "高标补跌。" });
});

test("对账：盘面读数取不到、超出窗口、下一日没写手记都写明，不编判定", async t => {
  const ctx = setup(t);
  save(ctx, "tuixue", "2026-10-20", reading(["差一步"]));
  save(ctx, "tuixue", "2026-11-27", reading(["差一步"]));
  const ledger = await mentorLedger(ctx, "tuixue", { now, series: series(["2026-11-27", "2026-11-30"]) });
  assert.ok(ledger.available);
  const [recent, old] = ledger.days;
  assert.equal(recent.next?.journal, null);
  assert.deepEqual(recent.next?.verdicts, { better: "待对账", asExpected: "待对账", worse: "待对账" });
  assert.match(old.nextWhy ?? "", /超出最近 15 个交易日/);
  const failed = await mentorLedger(ctx, "tuixue", { now, series: async () => { throw new Error("上游超时"); } });
  assert.ok(failed.available);
  assert.match(failed.marketGap ?? "", /盘面读数没取到（上游超时）/);
  assert.ok(failed.days.every(d => d.next === null && /上游超时/.test(d.nextWhy ?? "")));
  assert.deepEqual(await mentorLedger(ctx, "tgb-0", { now }), { available: false });
});

test("路由：/mentors/<id>/persona；圆桌 /mentors/board 已删", async t => {
  const ctx = setup(t);
  const call = (parts: string[]) => mentorRoute(ctx, "GET", parts, async () => ({}));
  await assert.rejects(call(["board"]), /没有找到该人物资料包/);
  // 所有在册人物都已有档案；不在册的编号在路由层直接拒绝
  await assert.rejects(call(["tgb-0", "persona"]), /没有找到该人物资料包/);
  const view = await call(["tuixue", "persona"]) as { available: boolean; persona: { name: string } };
  assert.equal(view.persona.name, "退学炒股");
});

test("定稿盲练先遮后验，重交不能覆盖初答，只看对照单列，缺日不连",async t=>{
  const {trainingWindow}=await import("../src/finance/mentor_training.ts");
  const ctx=setup(t),method=persona.modes[0]!.id;
  const frame=await trainingWindow(ctx,"tuixue",method,{now,series:series(["2026-11-23","2026-11-24","2026-11-25","2026-11-26","2026-11-27","2026-11-30"],["2026-11-25"])});
  const rows:import("../src/finance/mentor_training.ts").TrainingAnswer[]=[];
  const question=frame.view(rows).scene!;
  assert.ok(question.holdout);
  assert.equal("actual" in question,false);
  assert.equal("next" in question,false);
  const answer={id:question.id,expectation:"负溢价",reason:"昨日样本弱",condition:"溢价转正"};
  assert.throws(()=>frame.answer(rows,{...answer,condition:""}),/失效条件/);
  const first=frame.answer(rows,answer);
  assert.equal(first.matched,false);
  assert.equal(frame.answer(rows,{...answer,expectation:"正溢价"}),first);
  const next=frame.view(rows);
  assert.equal(next.similar,1);
  assert.equal(next.scene?.date,"2026-11-23");
  assert.equal(frame.answer(rows,{id:next.scene!.id,expectation:"只看对照"}).matched,null);
  assert.equal(frame.view(rows).scene,null);
  assert.equal(rows.length,2);
});

test("对账绑定原稿，后补新版不能改变对照。未定稿与迟疑语句不认应验",async t=>{
  const ctx=setup(t),days=["2026-11-27","2026-11-30"];
  const file=(d:string)=>path.join(ctx.dataRoot,"mentor-journal","tuixue",d+".json");
  save(ctx,"tuixue",days[0],reading(["差一步"]));
  save(ctx,"tuixue",days[1],reading(["条件齐"],{review:"比预期强的那套兑现了。"}));
  const orig=JSON.parse(fs.readFileSync(file(days[0]),"utf8"))[0];
  const follow=JSON.parse(fs.readFileSync(file(days[1]),"utf8"))[0];
  fs.writeFileSync(file(days[0]),JSON.stringify([orig,{...orig,id:"new",reading:reading(["条件齐"])}]));
  fs.writeFileSync(file(days[1]),JSON.stringify([{...follow,reviewOf:{date:orig.date,id:orig.id}}]));
  const ledger=await mentorLedger(ctx,"tuixue",{now,series:series(days)});
  assert.ok(ledger.available);
  assert.equal(ledger.days[1].entryId,orig.id);
  assert.equal(ledger.days[1].next?.eligible,true);
  assert.equal(scriptVerdicts("比预期强是否兑现还要看。").better,"还在走");
  follow.generatedAt="2026-12-01T00:00:00Z";
  fs.writeFileSync(file(days[1]),JSON.stringify([{...follow,reviewOf:{date:orig.date,id:orig.id}}]));
  const late=await mentorLedger(ctx,"tuixue",{now,series:series(days)});
  assert.ok(late.available);
  assert.equal(late.days[1].next?.eligible,false);
});

test("人物子路由按版本读本人原稿，不串账号，训练子路由限定已知打法",async t=>{
  const ctx=setup(t),other=setup(t),day="2026-11-27";
  save(ctx,"tuixue",day,reading(["差一步"]));
  const path=["tuixue","journal",day,day];
  const read=(ctx:ReturnType<typeof setup>,parts:string[])=>mentorRoute(ctx,"GET",parts,async()=>({}));
  assert.equal((await read(ctx,path) as {id:string}).id,day);
  await assert.rejects(read(other,path),/暂不可用/);
  await assert.rejects(read(ctx,["tuixue","training","unknown-mode"]),/找不到档案/);
});
