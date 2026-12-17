import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { writeMentorJournal, type JournalDeps } from "../src/finance/mentor_journal.ts";
import { readMentorPersona } from "../src/finance/mentor_persona.ts";
import { sharedJournals, sharedTakes } from "../src/finance/mentor_shared.ts";
import { listStockTakes, lookAtStock, type StockTakeEntry } from "../src/finance/mentor_stock.ts";
import type { lightChatTurn } from "../src/light_chat.ts";
import { closeFrame, frames, journalDraft, llm, repoRoot, reply, stockDeps, stockDraft, userCtx } from "./helpers/mentor_world.ts";

const persona = readMentorPersona(repoRoot, "tuixue")!;

function counted(body: unknown) {
  const sent: string[] = [];
  const run: typeof lightChatTurn = async (opts, req) => { sent.push(req.message); return reply(body)(opts, req); };
  return { run, sent };
}

test("看票：同一只票再看一次不再调模型，直接用已经写好的那一份；again 才重看", async t => {
  const a = userCtx(t);
  const { run, sent } = counted(stockDraft(persona));
  const first = await lookAtStock(a, "tuixue", { symbol: "600000", llm }, { ...stockDeps("2026-12-16"), run });
  assert.equal(sent.length, 1);
  assert.equal(first.appetite, "再看看");
  assert.equal(first.edition, persona.edition);
  assert.ok(first.gaps.length > 0, "取不到的几路写进缺口");
  const second = await lookAtStock(a, "tuixue", { symbol: "600000", llm }, { ...stockDeps("2026-12-16"), run: async () => assert.fail("有新鲜的就不调模型") });
  assert.equal(second.id, first.id);
  assert.equal(sharedTakes<StockTakeEntry>(a, "600000", "tuixue").length, 1);
  // 「看过的票」里只记一次
  assert.deepEqual((await listStockTakes(a, "tuixue")).takes.map(x => x.id), [first.id]);
  // 带 again 重看：重新调模型，多一版
  await lookAtStock(a, "tuixue", { symbol: "600000", llm, again: true }, { ...stockDeps("2026-12-16"), run });
  assert.equal(sent.length, 2);
  assert.equal(sharedTakes<StockTakeEntry>(a, "600000", "tuixue").length, 2);
});

test("看票：带了提问的只记在「看过的票」里，不进按公开行情写的那一份；再问一样的话还是重新生成", async t => {
  const a = userCtx(t);
  const { run, sent } = counted(stockDraft(persona));
  const asked = await lookAtStock(a, "tuixue", { symbol: "600001", llm, question: "能不能接？" }, { ...stockDeps("2026-12-16"), run });
  assert.equal(asked.question, "能不能接？");
  assert.match(sent[0]!, /能不能接？/);
  assert.deepEqual(sharedTakes(a, "600001", "tuixue"), []);
  assert.equal(fs.existsSync(path.join(a.dataRoot, "mentor-public", "stock", "600001")), false);
  assert.deepEqual((await listStockTakes(a, "tuixue")).takes.map(x => x.id), [asked.id]);
  await lookAtStock(a, "tuixue", { symbol: "600001", llm, question: "能不能接？" }, { ...stockDeps("2026-12-16"), run });
  assert.equal(sent.length, 2);
  // 提问之后再看一眼不带提问的：没有现成的，要生成
  await lookAtStock(a, "tuixue", { symbol: "600001", llm }, { ...stockDeps("2026-12-16"), run });
  assert.equal(sent.length, 3);
  assert.equal(sharedTakes(a, "600001", "tuixue").length, 1);
});

test("看票：写好的那份过了新鲜期（过了下一个工作日 09:25）就重新写", async t => {
  const a = userCtx(t);
  const { run, sent } = counted(stockDraft(persona));
  await lookAtStock(a, "tuixue", { symbol: "600002", llm }, { ...stockDeps("2026-12-16"), run });
  const later = new Date(Date.now() + 16 * 60_000);
  // 资料是收盘稿还是盘中稿取决于此刻；把「现在」挪到一个工作日之后，两种都已过期
  await lookAtStock(a, "tuixue", { symbol: "600002", llm }, { ...stockDeps("2026-12-16", new Date(later.getTime() + 4 * 86_400_000)), run });
  assert.equal(sent.length, 2);
});

test("手记：同一份盘面写过就直接返回，again:true 才重写一版", async t => {
  const a = userCtx(t), date = "2026-11-30";
  const { run, sent } = counted(journalDraft(persona));
  const now = new Date("2026-12-01T20:00:00+08:00");
  const none = async () => { throw new Error("测试不取"); };
  const deps: JournalDeps = { run, readFrames: frames([closeFrame(date)]), fetch: none, series: none, now };
  const first = await writeMentorJournal(a, "tuixue", { date, llm }, deps);
  assert.equal(sent.length, 1);
  const again = await writeMentorJournal(a, "tuixue", { date, llm }, { ...deps, run: async () => assert.fail("同一份盘面不重写") });
  assert.equal(again.entry.id, first.entry.id);
  const rewritten = await writeMentorJournal(a, "tuixue", { date, llm, again: true }, deps);
  assert.equal(sent.length, 2);
  assert.notEqual(rewritten.entry.id, first.entry.id);
  assert.equal(rewritten.versions, 2);
  assert.equal(sharedJournals(a, "tuixue", date).length, 2);
  // 盘面没取到的几路照实写进缺口
  assert.ok(first.entry.gaps.some(g => /连板天梯没取到/.test(g)));
});
