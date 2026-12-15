import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { attitudeOf, mentorBoard, mentorLedger, mentorPersonaView, scriptVerdicts, type BoardDeps } from "../src/finance/mentor_board.ts";
import { readMentorPersona } from "../src/finance/mentor_persona.ts";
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

test("圆桌只列有档案的人物；不给日期取最新手记那天，没写的人标未看盘", async t => {
  const ctx = setup(t);
  const people = [{ id: "tuixue", name: "退学炒股" }, { id: "tgb-464623", name: "乔帮主" }, { id: "tgb-0", name: "无档案" }];
  assert.deepEqual((await mentorBoard(ctx, people)).mentors.map(m => [m.id, m.attitude]), [["tuixue", "未看盘"], ["tgb-464623", "未看盘"]]);
  save(ctx, "tuixue", "2026-11-27", reading(["不适用"]));
  save(ctx, "tuixue", "2026-11-30", reading(["差一步", "不适用"]));
  const board = await mentorBoard(ctx, people);
  assert.equal(board.date, "2026-11-30");
  const [tuixue, qiao] = board.mentors as Record<string, unknown>[];
  assert.deepEqual([tuixue.attitude, tuixue.stageName, tuixue.core, tuixue.watch, tuixue.near, tuixue.ready],
    ["等信号", persona.cycle.stages[0].name, "算力是核心。", ["全筑股份"], 1, 0]);
  assert.deepEqual([qiao.attitude, qiao.lastDate, qiao.stageName], ["未看盘", null, undefined]);
  assert.equal((await mentorBoard(ctx, people, "2026-11-27")).mentors[0].attitude, "不做");
  await assert.rejects(mentorBoard(ctx, people, "2026-13-40"), /交易日格式/);
});

test("完整档案：没有档案返回 available:false；本机有原帖索引时只把档案用到的编号对成网址", async t => {
  const ctx = setup(t);
  assert.deepEqual(await mentorPersonaView(ctx, "tgb-0"), { available: false });
  const bare = await mentorPersonaView(ctx, "tuixue");
  assert.ok(bare.available && bare.sources === null && bare.refCount > 10);
  assert.equal(bare.persona.modes.length, persona.modes.length);
  const used = persona.principles[0].refs[0];
  fs.mkdirSync(path.join(ctx.dataRoot, "mentor-raw", "tuixue"), { recursive: true });
  fs.writeFileSync(path.join(ctx.dataRoot, "mentor-raw", "tuixue", "index.json"), JSON.stringify([
    { i: used, date: "2017-08-07 19:30", url: "https://m.tgb.cn/a/demo" },
    { i: 99999, date: "2017-08-08 10:00", url: "https://m.tgb.cn/a/unused" },
    { i: persona.principles[0].refs.at(-1), date: "2017-08-09", url: "javascript:alert(1)" },
  ]));
  const linked = await mentorPersonaView(ctx, "tuixue");
  assert.ok(linked.available && linked.sources);
  assert.equal(linked.sources.total, 3);
  assert.deepEqual(linked.sources.links[String(used)], { date: "2017-08-07 19:30", url: "https://m.tgb.cn/a/demo" });
  assert.equal(linked.sources.links["99999"], undefined);
  assert.ok(Object.values(linked.sources.links).every(l => l.url.startsWith("https://")));
});

test("换一个存储：原帖索引和手记从新存储读，原数据目录下不落文件", async t => {
  const { filesUnder, swapStore } = await import("./helpers/swap_store.ts");
  const ctx = setup(t);
  const other = swapStore(t, ctx.dataRoot);
  const used = persona.principles[0].refs[0];
  fs.mkdirSync(path.join(other, "mentor-raw", "tuixue"), { recursive: true });
  fs.writeFileSync(path.join(other, "mentor-raw", "tuixue", "index.json"), JSON.stringify([{ i: used, date: "2017-08-07 19:30", url: "https://m.tgb.cn/a/demo" }]));
  const linked = await mentorPersonaView(ctx, "tuixue");
  assert.ok(linked.available && linked.sources);
  assert.deepEqual(linked.sources.links[String(used)], { date: "2017-08-07 19:30", url: "https://m.tgb.cn/a/demo" });
  save({ dataRoot: other }, "tuixue", "2026-11-30", reading(["可出手"]));
  assert.deepEqual(await savedDates(ctx as never, "tuixue"), ["2026-11-30"]);
  assert.deepEqual(filesUnder(ctx.dataRoot), []);
});

test("剧本判定只认点了名又有结论的分句；含糊或一句里点两条的都留待对账", () => {
  assert.deepEqual(scriptVerdicts(undefined), { better: "待对账", asExpected: "待对账", worse: "待对账" });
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

test("路由：/mentors/board、/mentors/board/<日期>、/mentors/<id>/persona", async t => {
  const ctx = setup(t);
  save(ctx, "tuixue", "2026-11-30", reading(["条件齐"]));
  const call = (parts: string[]) => mentorRoute(ctx, "GET", parts, async () => ({}));
  const board = await call(["board"]) as { date: string; mentors: { id: string; attitude: string }[] };
  assert.equal(board.date, "2026-11-30");
  assert.equal(board.mentors.find(m => m.id === "tuixue")?.attitude, "可出手");
  assert.ok(!board.mentors.some(m => m.id === "tgb-0"));
  const earlier = await call(["board", "2026-11-27"]) as typeof board;
  assert.equal(earlier.mentors.find(m => m.id === "tuixue")?.attitude, "未看盘");
  await assert.rejects(call(["board", "not-a-date"]), /交易日格式/);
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
