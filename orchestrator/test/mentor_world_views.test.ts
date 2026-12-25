import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { DailyBar } from "../src/finance/contract/stock.ts";
import { leanOf, mentorViewDeps } from "../src/finance/mentor_views.ts";
import { defendModes, readMentorPersona, type MentorPersona } from "../src/finance/mentor_persona.ts";
import { addSharedJournal, addSharedTake } from "../src/finance/mentor_shared.ts";
import { afterOf, type StockTakeEntry } from "../src/finance/mentor_stock.ts";
import { runView } from "../src/views.ts";
import { journalDraft, journalEntry, repoRoot, stockDraft, userCtx, bars } from "./helpers/mentor_world.ts";

// 「看票之后」要用那只票最新的日 K：测试里一律给假的，不联网
let dayBars: DailyBar[] = [];
mentorViewDeps.bars = async () => dayBars;
/** 一篇看盘，各张打法的适配由 fit 定 */
const reads = (p: MentorPersona, date: string, fit: (modeId: string, i: number) => string) => journalEntry(p, date, {
  reading: { ...journalDraft(p), modes: p.modes.map((m, i) => ({ modeId: m.id, fit: fit(m.id, i), have: ["有高标"], lack: fit(m.id, i) === "差一步" ? ["明天竞价要有量"] : [] })) } as never,
});
/** 这位人物那天的看盘，盯着这几只票（票名 → 代码） */
const watching = (ctx: ReturnType<typeof userCtx>, id: string, date: string, stocks: Record<string, string>) => {
  const p = readMentorPersona(repoRoot, id)!;
  addSharedJournal(ctx, id, date, journalEntry(p, date, {
    reading: { ...journalEntry(p, date).reading, watch: Object.keys(stocks).map(stock => ({ stock, modeId: "x", why: "x", need: "x", drop: "x" })) },
    watchCodes: stocks,
  }));
};

const ids = fs.readdirSync(path.join(repoRoot, "knowledge", "mentors", "personas")).filter(n => n.endsWith(".json")).map(n => n.slice(0, -5));
const view = (ctx: ReturnType<typeof userCtx>, id: string, query: Record<string, string> = {}) => runView(ctx, id, query, AbortSignal.timeout(10_000)) as Promise<Record<string, any>>;
const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);

function take(mentorId: string, symbol: string, date: string): StockTakeEntry {
  const persona = readMentorPersona(repoRoot, mentorId)!;
  return {
    id: `${mentorId}-${symbol}-${date}`, mentorId, symbol, name: "样例股份", date, slot: "收盘", generatedAt: date + "T09:30:00.000Z",
    appetite: "再看看", take: { ...stockDraft(persona), marks: [] } as StockTakeEntry["take"], unverified: [], gaps: [], bars: bars(date, 3),
    edition: persona.edition, promptRefs: [],
  };
}

test("大厅：列出全部档案人物，当红的在前；看过盘的带当天态度，没看过的放本人说过的话", async t => {
  const ctx = userCtx(t);
  const tuixue = readMentorPersona(repoRoot, "tuixue")!;
  addSharedJournal(ctx, "tuixue", "2026-11-30", journalEntry(tuixue, "2026-11-30"));
  const hall = await view(ctx, "mentor_hall");
  assert.deepEqual(hall.mentors.map((m: { id: string }) => m.id).sort(), [...ids].sort());
  const tiers = hall.mentors.map((m: { card: { tier: string } }) => m.card.tier);
  assert.ok(tiers.includes("hot") && tiers.includes("classic"));
  assert.equal(tiers.indexOf("classic"), tiers.lastIndexOf("hot") + 1, "当红的都排在老一辈前面");
  assert.equal(hall.date, "2026-11-30");
  const mine = hall.mentors.find((m: { id: string }) => m.id === "tuixue");
  assert.deepEqual([mine.today.attitude, mine.today.line, mine.today.stageName], ["等信号", "高标还封得住，这个盘我还敢看。", tuixue.cycle.stages[0]!.name]);
  const other = hall.mentors.find((m: { id: string }) => m.id !== "tuixue");
  assert.equal(other.today, null);
  assert.ok(Array.isArray(other.said));
  // 给模型看的仿写样例、常用词不往大厅放
  assert.doesNotMatch(JSON.stringify(hall), /"samples"|"never"|"words"|holdoutFrom/);
  assert.deepEqual(hall.table, []);
  await assert.rejects(view(ctx, "mentor_hall", { x: "1" }), /有不认识的参数/);
});

test("大厅：焦点票取最新那天各人看盘里点名多的，只摆当天有人看过的，带走势和各人一句话", async t => {
  const ctx = userCtx(t);
  watching(ctx, "tuixue", "2026-11-30", { "样例股份": "600000", "没人看过": "600009" });
  watching(ctx, "ghzw", "2026-11-30", { "样例股份": "600000" });
  addSharedTake(ctx, "600000", "tuixue", take("tuixue", "600000", "2026-11-30"));
  addSharedTake(ctx, "600000", "ghzw", take("ghzw", "600000", "2026-11-27"));
  const { table } = await view(ctx, "mentor_hall");
  assert.equal(table.length, 1);
  assert.equal(table[0].symbol, "600000");
  assert.equal(table[0].name, "样例股份");
  assert.deepEqual(table[0].takes.map((x: { mentorId: string }) => x.mentorId), ["tuixue"], "不是当天看的不算");
  assert.equal(table[0].trend.length, 3);
  assert.equal(typeof table[0].change, "number");
});

test("房间：给打法和近期看盘，不给仿写样例、常用词和留出期这类内部内容", async t => {
  const ctx = userCtx(t);
  const tuixue = readMentorPersona(repoRoot, "tuixue")!;
  addSharedJournal(ctx, "tuixue", "2026-11-27", journalEntry(tuixue, "2026-11-27"));
  addSharedJournal(ctx, "tuixue", "2026-11-30", journalEntry(tuixue, "2026-11-30"));
  const room = await view(ctx, "mentor_room", { mentor: "tuixue" });
  const text = JSON.stringify(room);
  for (const hidden of ["samples", "holdoutFrom", "holdout", "\"words\"", "\"never\""]) assert.ok(!text.includes(hidden), hidden);
  assert.ok(tuixue.basis.holdoutFrom, "档案本身是有留出期的");
  assert.deepEqual(room.persona.basis, { quotes: tuixue.basis.quotes, from: tuixue.basis.from, to: tuixue.basis.to });
  assert.deepEqual(room.persona.voice, { traits: tuixue.voice.traits, lines: tuixue.voice.lines });
  assert.equal(room.persona.modes.length, tuixue.modes.length);
  assert.ok(room.refCount > 10 && room.sources);
  assert.deepEqual(room.dates, ["2026-11-30", "2026-11-27"]);
  assert.equal(room.entry.date, "2026-11-30");
  assert.equal((await view(ctx, "mentor_room", { mentor: "tuixue", date: "2026-11-27" })).entry.date, "2026-11-27");
  assert.equal((await view(ctx, "mentor_room", { mentor: "tuixue", date: "2026-11-20" })).entry, null);
});

test("偏守—偏攻：只有出手的打法往偏攻那头推；在防守的人排在最守的一头；同一档里按够到几成散开", () => {
  const m = (modeId: string, fit: string) => ({ modeId, fit }), defend = new Set(["stop"]);
  const none = leanOf([m("stop", "不适用"), m("a", "不适用")], defend);
  const defending = leanOf([m("stop", "条件齐"), m("a", "不适用"), m("b", "不适用")], defend);
  const near = leanOf([m("stop", "条件齐"), m("a", "差一步"), m("b", "不适用")], defend);
  const ready = leanOf([m("stop", "不适用"), m("a", "条件齐"), m("b", "不适用")], defend);
  assert.ok(defending <= none && none < near && near < ready, [defending, none, near, ready].join(" < "));
  assert.ok(defending < 0.3, "只有止损、空仓等待用得上的人不该排到偏攻那头");
  assert.equal(leanOf([m("stop", "条件齐")]), leanOf([m("a", "条件齐")], defend), "没说哪些是防守打法时照旧");
  // 标了「差一步」实际差好几样的：排在只差一样的左边，差得越少、够到的打法越多越靠右；一边还开着防守打法的再往守那头收
  const far = (n: number, id = "a", have = 0) => ({ modeId: id, fit: "差一步", have: Array.from({ length: have }, (_, i) => "有" + i), lack: Array.from({ length: n }, (_, i) => "条件" + i) });
  const lean = (...modes: { modeId: string; fit: string }[]) => leanOf(modes, defend);
  assert.ok(none < lean(far(4)) && lean(far(4)) < lean(far(2)) && lean(far(2)) < near, "差四样 < 差两样 < 只差一样");
  assert.ok(lean(far(3)) < lean(far(3, "a", 3)), "同样差三样，已经有三样的更近");
  assert.ok(lean(far(2)) < lean(far(2), far(2, "b")) && lean(far(2), far(2, "b")) < lean(far(2), far(2, "b"), far(2, "c")), "沾边的打法越多越靠右：十几位都对不上时不会叠在同一处");
  assert.ok(lean(far(2), far(2, "b"), far(2, "c"), far(2, "d", 4), far(2, "e", 4)) < near, "再多也排在只差一样的人左边");
  assert.ok(lean(m("stop", "条件齐"), far(2)) < lean(far(2)), "同样差两样，开着防守打法的更靠守");
  assert.ok(defending <= lean(m("stop", "条件齐"), far(2)));
  assert.ok(lean(m("a", "条件齐")) < lean(m("a", "条件齐"), far(2, "b")) && lean(m("a", "条件齐"), far(2, "b")) < lean(m("a", "条件齐"), m("b", "条件齐")), "对上的越多越靠右");
});

test("大厅：数出几位对上了、几位还差一步、几位在防守；和各自上一篇比，谁更敢出手、谁收了手；态度后面带上对上的、在等的、在用的", async t => {
  const ctx = userCtx(t);
  const p = (id: string) => readMentorPersona(repoRoot, id)!, tuixue = p("tuixue"), ghzw = p("ghzw"), kebi = p("kebi92"), defend = defendModes(tuixue);
  // 退学炒股：上一篇还差一步，这一篇只有防守的打法用得上 → 收手
  addSharedJournal(ctx, "tuixue", "2026-11-27", reads(tuixue, "2026-11-27", () => "差一步"));
  addSharedJournal(ctx, "tuixue", "2026-11-30", reads(tuixue, "2026-11-30", id => defend.has(id) ? "条件齐" : "不适用"));
  // 股海贼王：上一篇还差一步，这一篇有一张对上了 → 更敢出手
  addSharedJournal(ctx, "ghzw", "2026-11-27", reads(ghzw, "2026-11-27", () => "差一步"));
  addSharedJournal(ctx, "ghzw", "2026-11-30", reads(ghzw, "2026-11-30", (_id, i) => i === 0 ? "条件齐" : "不适用"));
  // 92科比：只有这一篇；陈小群：只有上一篇，不算今天看过盘
  addSharedJournal(ctx, "kebi92", "2026-11-30", reads(kebi, "2026-11-30", () => "差一步"));
  addSharedJournal(ctx, "chenxiaoqun", "2026-11-27", reads(p("chenxiaoqun"), "2026-11-27", () => "差一步"));
  const hall = await view(ctx, "mentor_hall");
  assert.equal(hall.date, "2026-11-30");
  assert.deepEqual({ ...hall.mood, moved: [...hall.mood.moved].sort((a, b) => a.id.localeCompare(b.id)) }, {
    date: "2026-11-30", seen: 3, counts: { 可出手: 1, 等信号: 1, 在防守: 1, 不做: 0 }, prevDate: "2026-11-27",
    moved: [{ id: "ghzw", name: ghzw.name, from: "等信号", to: "可出手", dir: "攻" }, { id: "tuixue", name: tuixue.name, from: "等信号", to: "在防守", dir: "守" }],
  });
  const today = (id: string) => hall.mentors.find((m: { id: string }) => m.id === id).today;
  assert.deepEqual([today("tuixue").attitude, today("tuixue").ready, today("tuixue").waiting, today("tuixue").using], ["在防守", [], null, tuixue.modes.filter(m => defend.has(m.id)).map(m => m.title)]);
  assert.deepEqual([today("ghzw").attitude, today("ghzw").ready, today("ghzw").using], ["可出手", [ghzw.modes[0]!.title], []]);
  assert.deepEqual([today("kebi92").attitude, today("kebi92").waiting, today("kebi92").closest], ["等信号", { mode: kebi.modes[0]!.title, lack: "明天竞价要有量" }, null]);
  // 模型标了「差一步」、实际差三样的：态度是对不上，带上离得最近的那张还差几样
  const chen = p("chenxiaoqun"), lacks = (n: number) => Array.from({ length: n }, (_, i) => "条件" + i);
  const farCtx = userCtx(t);
  addSharedJournal(farCtx, "chenxiaoqun", "2026-11-30", journalEntry(chen, "2026-11-30", { reading: { ...journalDraft(chen), modes: chen.modes.map((m, i) => ({ modeId: m.id, fit: i < 2 ? "差一步" : "不适用", have: [], lack: lacks(i === 0 ? 4 : 3) })) } as never }));
  // 退学炒股：上一篇在防守，这一篇一张都不沾边。两头都是没在出手，不算更敢出手也不算收了手
  addSharedJournal(farCtx, "tuixue", "2026-11-27", reads(tuixue, "2026-11-27", id => defend.has(id) ? "条件齐" : "不适用"));
  addSharedJournal(farCtx, "tuixue", "2026-11-30", reads(tuixue, "2026-11-30", () => "不适用"));
  const farHall = await view(farCtx, "mentor_hall"), far = farHall.mentors.find((m: { id: string }) => m.id === "chenxiaoqun").today;
  assert.deepEqual([far.attitude, far.ready, far.waiting, far.closest], ["不做", [], null, { mode: chen.modes[1]!.title, lacks: 3 }]);
  assert.deepEqual([farHall.mood.counts, farHall.mood.moved], [{ 可出手: 0, 等信号: 0, 在防守: 0, 不做: 2 }, []]);
  assert.ok(today("tuixue").lean < today("kebi92").lean && today("kebi92").lean < today("ghzw").lean, "轴上从守到攻：在防守 < 还差一步 < 对上了");
  assert.equal((await view(userCtx(t), "mentor_hall")).mood, null, "还没人看过盘就没有汇总");
});

test("大厅、看票视图：带上看票之后这只票怎么走的；改版前写的看票不再公开摆", async t => {
  const ctx = userCtx(t);
  watching(ctx, "tuixue", "2026-11-30", { "样例股份": "600000" });
  addSharedTake(ctx, "600000", "tuixue", take("tuixue", "600000", "2026-11-30"));
  addSharedTake(ctx, "600000", "ghzw", { ...take("ghzw", "600000", "2026-11-30"), edition: "persona-2", appetite: "不碰" as never });
  dayBars = bars("2026-12-02");
  t.after(() => { dayBars = []; });
  const { table } = await view(ctx, "mentor_hall");
  assert.deepEqual(table[0].takes.map((x: { mentorId: string }) => x.mentorId), ["tuixue"], "改版前那份把大盘的判断混在结论里，不摆");
  assert.deepEqual([table[0].takes[0].role, table[0].takes[0].appetite], ["跟风的后排", "再看看"]);
  assert.deepEqual(table[0].after, afterOf(dayBars, "2026-11-30", "600000"));
  assert.deepEqual([table[0].after.nextDate, table[0].after.days, table[0].after.lastDate], ["2026-12-01", 2, "2026-12-02"]);
  // 看票视图：每份各带各的「之后」；当天看的还没有之后
  dayBars = bars(day(0));
  const seen = dayBars.at(-3)!.date, latest = dayBars.at(-1)!.date;
  addSharedTake(ctx, "600001", "tuixue", take("tuixue", "600001", seen));
  addSharedTake(ctx, "600001", "kebi92", take("kebi92", "600001", latest));
  addSharedTake(ctx, "600001", "ghzw", { ...take("ghzw", "600001", seen), edition: "persona-2" });
  const out = await view(ctx, "mentor_stock", { symbol: "600001" });
  const by = (id: string) => out.takes.find((x: StockTakeEntry) => x.mentorId === id);
  assert.deepEqual(out.takes.map((x: StockTakeEntry) => x.mentorId).sort(), ["kebi92", "tuixue"]);
  assert.deepEqual(by("tuixue").after, afterOf(dayBars, seen, "600001"));
  assert.equal(by("tuixue").after.days, 2);
  assert.equal(by("kebi92").after, undefined);
  // 日 K 一时取不到：不带「之后」，整页照出
  mentorViewDeps.bars = async () => { throw new Error("行情源没回"); };
  t.after(() => { mentorViewDeps.bars = async () => dayBars; });
  assert.equal((await view(ctx, "mentor_stock", { symbol: "600001" })).takes.length, 2);
  assert.equal((await view(ctx, "mentor_hall")).table[0].after, null);
});

test("房间：他最近看过的票（7 天内动过的、按现在这版档案写的），看票那一栏一点就能看", async t => {
  const ctx = userCtx(t);
  addSharedTake(ctx, "600000", "tuixue", take("tuixue", "600000", day(1)));
  addSharedTake(ctx, "600001", "tuixue", take("tuixue", "600001", day(2)));
  addSharedTake(ctx, "600002", "tuixue", take("tuixue", "600002", day(10)));
  addSharedTake(ctx, "600003", "tuixue", { ...take("tuixue", "600003", day(1)), edition: "persona-2" });
  addSharedTake(ctx, "600004", "ghzw", take("ghzw", "600004", day(1)));
  // 600002 那份是十天前写的：文件也是十天前的
  const old = new Date(Date.now() - 10 * 86_400_000);
  fs.utimesSync(path.join(ctx.dataRoot, "mentor-public", "stock", "600002", "tuixue.json"), old, old);
  const room = await view(ctx, "mentor_room", { mentor: "tuixue" });
  assert.deepEqual(room.looked.map((x: { symbol: string }) => x.symbol).sort(), ["600000", "600001"]);
  assert.deepEqual(Object.keys(room.looked[0]).sort(), ["appetite", "date", "generatedAt", "id", "line", "mentorId", "name", "role", "slot", "symbol"], "只给摘要，不给整份看法");
});

test("房间、看票：未知人物、坏日期、坏代码、多余参数都报得体的错", async t => {
  const ctx = userCtx(t);
  await assert.rejects(view(ctx, "mentor_room", { mentor: "nope" }), (e: Error & { code?: string }) => e.code === "not_found" && e.message === "找不到这位游资");
  await assert.rejects(view(ctx, "mentor_room", {}), (e: Error & { code?: string }) => e.code === "not_found");
  await assert.rejects(view(ctx, "mentor_room", { mentor: "../tuixue" }), /找不到这位游资/);
  await assert.rejects(view(ctx, "mentor_room", { mentor: "tuixue", date: "2026-1-1" }), (e: Error & { code?: string }) => e.code === "bad_request" && /日期格式无效/.test(e.message));
  await assert.rejects(view(ctx, "mentor_room", { mentor: "tuixue", x: "1" }), /有不认识的参数/);
  for (const symbol of ["", "60000", "60000a", "6000001"]) await assert.rejects(view(ctx, "mentor_stock", { symbol }), (e: Error & { code?: string }) => e.code === "bad_request" && /6 位/.test(e.message), symbol);
  await assert.rejects(view(ctx, "mentor_stock", { symbol: "600000", mentor: "tuixue" }), /有不认识的参数/);
});

test("看票视图：只给 7 天内的，只给档案里的人物，新的在前", async t => {
  const ctx = userCtx(t);
  addSharedTake(ctx, "600000", "tuixue", take("tuixue", "600000", day(1)));
  addSharedTake(ctx, "600000", "ghzw", take("ghzw", "600000", day(10)));
  addSharedTake(ctx, "600000", "kebi92", take("kebi92", "600000", day(2)));
  addSharedTake(ctx, "600000", "nobody", { ...take("tuixue", "600000", day(1)), mentorId: "nobody" });
  const out = await view(ctx, "mentor_stock", { symbol: "600000" });
  assert.equal(out.symbol, "600000");
  assert.deepEqual(out.takes.map((x: StockTakeEntry) => x.mentorId), ["tuixue", "kebi92"]);
  assert.deepEqual((await view(ctx, "mentor_stock", { symbol: "600001" })).takes, []);
});
