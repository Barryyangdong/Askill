import assert from "node:assert/strict";
import test from "node:test";
import { writeMentorJournal, type JournalDeps } from "../src/finance/mentor_journal.ts";
import { readMentorPersona } from "../src/finance/mentor_persona.ts";
import { addSharedJournal } from "../src/finance/mentor_shared.ts";
import type { lightChatTurn } from "../src/light_chat.ts";
import type { fetchEndpoint } from "../src/service.ts";
import { closeFrame, frames, intradayFrame, journalDraft, journalEntry, llm, repoRoot, reply, userCtx } from "./helpers/mentor_world.ts";

const persona = readMentorPersona(repoRoot, "tuixue")!;
const stock = (code: string, name: string, boards: number) => ({ code, name, boards, label: boards + "板", first_seal: "092500", last_seal: "092500", broken_times: 0,
  seal_fund: 155_000_000, amount: 833_115_296, float_cap: 4_580_000_000, turnover: 8.8, reason: "机器人" });
const ladder = (name: string) => ({ ladder: { available: true, levels: [{ boards: 4, stocks: [stock("603030", name, 4)], fell: [] }] } });

/** 取数：天梯按请求的日期回；给了 serveDate 就一律回那一天的（模拟来源还停在别的日子） */
function source(calls: string[], opts: { serveDate?: string; settled?: boolean } = {}): typeof fetchEndpoint {
  return (async (_ctx, request) => {
    calls.push(request.endpoint + ":" + JSON.stringify(request.consistency) + ":" + JSON.stringify(request.args));
    const date = opts.serveDate ?? (request.args as { date: string }).date;
    const extra = request.endpoint === "cn_shortline_board_ladder"
      ? { date, settled: opts.settled ?? true, result: ladder(`天梯${date}`) }
      : { date, settled: opts.settled ?? true, text: `· 题材轮动 ${date}` };
    return { envelope: { status: "ok", extra, evidence: [] }, cached: true, fetched_at: date + "T16:00:00+08:00" } as unknown as Awaited<ReturnType<typeof fetchEndpoint>>;
  }) as typeof fetchEndpoint;
}
/** 情绪读数：不管锚在哪天，都把锚点前后各几天一起回（看程序会不会把锚点之后的放进去） */
const series: NonNullable<JournalDeps["series"]> = async () => ({
  gaps: [], complete: true,
  series: ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01"].map((d, i) => ({
    date: d, status: "ok" as const, settled: true, note: "", cached: true, fetched_at: null,
    values: { limit_up: 300 + i, highest_board: 5, broken_rate: 0.1, money_effect: 2, deep_loss: 1, promotion_1to2: 0.3 },
  })),
});
function capture() {
  const seen: { context: string; message: string }[] = [];
  const run: typeof lightChatTurn = async (opts, req) => { seen.push({ context: opts.contextText!, message: req.message }); return reply(journalDraft(persona))(opts, req); };
  return { run, seen };
}

test("历史日期的看盘：只带那天和更早的资料，之后的读数和手记一概不带", async t => {
  const ctx = userCtx(t), date = "2026-11-26", calls: string[] = [];
  // 那天之前、之后各有一篇他自己的手记
  addSharedJournal(ctx, "tuixue", "2026-11-25", journalEntry(persona, "2026-11-25", { reading: { ...journalEntry(persona, "2026-11-25").reading, journal: "二十五号的手记，前一天写的东西写在这里。" + "x".repeat(40) } }));
  addSharedJournal(ctx, "tuixue", "2026-11-30", journalEntry(persona, "2026-11-30", { reading: { ...journalEntry(persona, "2026-11-30").reading, journal: "三十号的手记，这是之后才写的东西不能带。" + "x".repeat(40) } }));
  const { run, seen } = capture();
  const now = new Date("2026-12-01T20:00:00+08:00");
  const out = await writeMentorJournal(ctx, "tuixue", { date, llm }, { run, readFrames: frames([closeFrame(date), closeFrame("2026-11-30")]), fetch: source(calls), series, now });
  assert.equal(out.entry.date, date);
  const { context } = seen[0]!;
  assert.match(context, /二十五号的手记/);
  assert.doesNotMatch(context, /三十号的手记/);
  for (const later of ["2026-11-27", "2026-11-30", "2026-12-01"]) assert.ok(!context.includes(later), "带进了之后的日子：" + later);
  assert.match(context, /天梯2026-11-26/);
  // 天梯和题材轮动都按那一天取
  assert.ok(calls.every(c => c.endsWith(JSON.stringify({ date }))), calls.join("\n"));
});

test("历史日期：来源回的不是那一天的定稿（停在别的日子、或还没定稿）就不用，写进缺口", async t => {
  const ctx = userCtx(t), date = "2026-11-26";
  const now = new Date("2026-12-01T20:00:00+08:00");
  for (const opts of [{ serveDate: "2026-11-30" }, { settled: false }]) {
    const { run, seen } = capture();
    const out = await writeMentorJournal(ctx, "tuixue", { date, llm, again: true }, { run, readFrames: frames([closeFrame(date)]), fetch: source([], opts), series, now });
    assert.doesNotMatch(seen[0]!.context, /天梯2026-11-30|当日个股明细/);
    assert.ok(out.entry.gaps.some(g => /连板天梯没取到（还不是这个交易日的收盘定稿）/.test(g)), JSON.stringify(opts));
  }
});

test("往日的盘中时点：不补连板名单（补了就带进截面之后的事），也不取收盘资料", async t => {
  const ctx = userCtx(t), date = "2026-11-30", calls: string[] = [];
  const { run, seen } = capture();
  const frame = intradayFrame(date, "10:00");
  const out = await writeMentorJournal(ctx, "tuixue", { date, frameId: frame.id, llm },
    { run, readFrames: frames([frame]), fetch: source(calls), series, now: new Date("2026-12-01T10:30:00+08:00") });
  assert.deepEqual(calls, []);
  assert.doesNotMatch(seen[0]!.context, /当日个股明细|题材多日演变|还没收盘/);
  assert.ok(out.entry.gaps.includes("往日的盘中时点没有当时的连板名单，这篇不落到个股。"));
  assert.equal(out.entry.slot, "10:00");
});

test("当天盘中：现取此刻的连板名单，标明还没收盘、会变；取到的不是今天的就不用", async t => {
  const ctx = userCtx(t), date = "2026-12-01", calls: string[] = [];
  const now = new Date("2026-12-01T10:30:00+08:00");
  const frame = intradayFrame(date, "10:00");
  const { run, seen } = capture();
  const out = await writeMentorJournal(ctx, "tuixue", { date, frameId: frame.id, llm }, { run, readFrames: frames([frame]), fetch: source(calls, { settled: false }), series, now });
  assert.deepEqual(calls, ['cn_shortline_board_ladder:{"mode":"fresh"}:{"date":"2026-12-01"}'], "只取天梯、直接现取，不取收盘才有的题材轮动");
  assert.match(seen[0]!.context, /以下是 10:30 的连板名单，还没收盘，会变/);
  assert.match(seen[0]!.context, /天梯2026-12-01 603030｜4板/);
  assert.ok(!out.entry.gaps.some(g => /连板名单/.test(g)));
  // 来源还停在昨天：不拿昨天的名单冒充今天的
  const stale = capture();
  const again = await writeMentorJournal(ctx, "tuixue", { date, frameId: frame.id, llm, again: true }, { run: stale.run, readFrames: frames([frame]), fetch: source([], { serveDate: "2026-11-30" }), series, now });
  assert.doesNotMatch(stale.seen[0]!.context, /连板名单|天梯2026-11-30/);
  assert.ok(again.entry.gaps.includes("盘中的连板名单没取到，这篇不落到个股。"));
});
