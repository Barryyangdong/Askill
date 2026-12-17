import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import "../src/finance/mentor_views.ts";
import { readMentorPersona } from "../src/finance/mentor_persona.ts";
import { addSharedJournal, addSharedTake } from "../src/finance/mentor_shared.ts";
import type { StockTakeEntry } from "../src/finance/mentor_stock.ts";
import { runView } from "../src/views.ts";
import { journalEntry, repoRoot, stockDraft, userCtx, bars } from "./helpers/mentor_world.ts";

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
  const watching = (id: string, stocks: Record<string, string>) => {
    const p = readMentorPersona(repoRoot, id)!;
    addSharedJournal(ctx, id, "2026-11-30", journalEntry(p, "2026-11-30", {
      reading: { ...journalEntry(p, "2026-11-30").reading, watch: Object.keys(stocks).map(stock => ({ stock, modeId: "x", why: "x", need: "x", drop: "x" })) },
      watchCodes: stocks,
    }));
  };
  watching("tuixue", { "样例股份": "600000", "没人看过": "600009" });
  watching("ghzw", { "样例股份": "600000" });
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
