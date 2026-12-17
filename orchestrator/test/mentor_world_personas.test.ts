import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { clearMentorChat, readMentorChat, talkToMentor } from "../src/finance/mentor_chat.ts";
import { listMentorJournal, writeMentorJournal } from "../src/finance/mentor_journal.ts";
import { personaSchema, readMentorPersona } from "../src/finance/mentor_persona.ts";
import { collectRefs, readMentorSources } from "../src/finance/mentor_sources.ts";
import { lookAtStock } from "../src/finance/mentor_stock.ts";
import { mentorRoute } from "../src/finance/mentors.ts";
import type { lightChatTurn } from "../src/light_chat.ts";
import { closeFrame, frames, journalDraft, llm, repoRoot, reply, stockDeps, stockDraft, userCtx } from "./helpers/mentor_world.ts";

const dir = path.join(repoRoot, "knowledge", "mentors");
const personaIds = fs.readdirSync(path.join(dir, "personas")).filter(n => n.endsWith(".json")).map(n => n.slice(0, -5));
/** 只有人格档案、没有原帖资料包的人物 */
const bare = personaIds.filter(id => !fs.existsSync(path.join(dir, id + ".json")));

test("每份人格档案都过 personaSchema，文件名就是编号，档案里用到的编号都能在 sources 里对上出处", () => {
  assert.ok(personaIds.length >= 2);
  for (const id of personaIds) {
    const parsed = personaSchema.safeParse(JSON.parse(fs.readFileSync(path.join(dir, "personas", id + ".json"), "utf8")));
    assert.ok(parsed.success, `${id}：${parsed.success ? "" : parsed.error.issues.slice(0, 3).map(i => i.path.join(".") + " " + i.message).join("；")}`);
    assert.equal(parsed.data.id, id);
    const sources = readMentorSources(repoRoot, id);
    assert.ok(sources, id + " 缺 sources 文件或格式不对");
    const missing = [...collectRefs(parsed.data)].filter(n => !sources.links[String(n)]);
    assert.deepEqual(missing, [], id + " 有编号在 sources 里找不到出处");
    // 出处只有日期、标题和网址，不带原帖正文
    assert.ok(Object.values(sources.links).every(l => Object.keys(l).every(k => ["date", "title", "url"].includes(k))), id);
  }
});

test("档案和出处都是完整的 UTF-8：断了半个字会在页面上显示成乱码", () => {
  for (const sub of ["personas", "sources"]) for (const name of fs.readdirSync(path.join(dir, sub)))
    assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(path.join(dir, sub, name))), `${sub}/${name}`);
});

test("识别色：每位的色相互不相同，按色相排开后相邻两位至少差 4（首尾也算相邻）", () => {
  const hues = personaIds.map(id => ({ id, hue: readMentorPersona(repoRoot, id)!.card.hue })).sort((a, b) => a.hue - b.hue);
  assert.equal(new Set(hues.map(h => h.hue)).size, hues.length, "色相有重复");
  const close: string[] = [];
  hues.forEach((h, i) => {
    const next = hues[(i + 1) % hues.length]!, gap = (next.hue - h.hue + 360) % 360;
    if (gap < 4) close.push(`${h.id}(${h.hue}) 和 ${next.id}(${next.hue}) 只差 ${gap}`);
  });
  assert.deepEqual(close, []);
});

test("只有人格档案、没有原帖包的人物：列表里有，档案、手记、聊天记录各接口能打开", async t => {
  assert.ok(bare.length > 0, "现在就有只有人格档案的人物");
  const ctx = userCtx(t);
  const call = (method: string, parts: string[], body: Record<string, unknown> = {}) => mentorRoute(ctx, method, parts, async () => body);
  const listed = await call("GET", []) as { mentors: { id: string; name: string; persona?: boolean }[] };
  for (const id of bare) {
    const persona = readMentorPersona(repoRoot, id)!;
    const card = listed.mentors.find(m => m.id === id);
    assert.ok(card, id + " 没进列表");
    assert.equal(card.name, persona.name);
    assert.equal(card.persona, true);
    const view = await call("GET", [id, "persona"]) as { available: boolean; persona: { name: string } };
    assert.ok(view.available, id);
    assert.equal(view.persona.name, persona.name);
    assert.deepEqual(await call("GET", [id, "journal"]), await listMentorJournal(ctx, id));
    assert.deepEqual(await call("GET", [id, "talk"]), { lines: [] });
    assert.deepEqual(await call("GET", [id, "stocks"]), { takes: [] });
  }
});

test("只有人格档案的人物能看盘、看票、聊天", async t => {
  const id = bare[0]!, persona = readMentorPersona(repoRoot, id)!;
  const ctx = userCtx(t), date = "2026-11-30";
  const none = async () => { throw new Error("测试不取"); };
  const journal = await writeMentorJournal(ctx, id, { date, llm },
    { run: reply(journalDraft(persona)), readFrames: frames([closeFrame(date)]), fetch: none, series: none, now: new Date("2026-12-01T20:00:00+08:00") });
  assert.equal(journal.entry.mentorId, id);
  assert.equal(journal.entry.edition, persona.edition);

  const take = await lookAtStock(ctx, id, { symbol: "600000", llm }, { ...stockDeps("2026-12-16"), run: reply(stockDraft(persona)) });
  assert.equal(take.mentorId, id);

  let context = "";
  const run: typeof lightChatTurn = async (opts, req) => { context = opts.contextText!; return reply({ say: "这盘我看着还行，高标封得住。" })(opts, req); };
  const talk = await talkToMentor(ctx, id, { message: "今天怎么看？", llm }, { run, readFrames: frames([closeFrame(date)]), now: new Date("2026-12-01T20:00:00+08:00") });
  assert.equal(talk.reply.text, "这盘我看着还行，高标封得住。");
  assert.ok(context.includes(persona.name) && context.includes("市场涨停 226家"));
  assert.match(context, new RegExp(`你 ${date} 的手记`), "带上他最近写的手记");
  assert.equal((await readMentorChat(ctx, id)).lines.length, 2);
  await clearMentorChat(ctx, id);
  assert.deepEqual((await readMentorChat(ctx, id)).lines, []);
});
