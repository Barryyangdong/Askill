import assert from "node:assert/strict";
import { promptRef } from "../src/prompt_catalog.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JOURNAL_MAX_TOKENS, ladderStockLines, listMentorJournal, writeMentorJournal, type JournalDeps } from "../src/finance/mentor_journal.ts";
import { personaBrief, readMentorPersona } from "../src/finance/mentor_persona.ts";
import { mentorRoute } from "../src/finance/mentors.ts";
import { mentorToday } from "../src/finance/mentor_market.ts";
import { mentorShortline } from "../src/finance/mentor_shortline.ts";
import type { readMentorViewFrames, ViewFrame } from "../src/finance/mentor_view_frames.ts";
import type { lightChatTurn } from "../src/light_chat.ts";
import type { fetchEndpoint } from "../src/service.ts";
import { ChatError } from "../src/chat.ts";
import { snapshotKey, writeSnapshot } from "../src/snapshot.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const persona = readMentorPersona(repoRoot, "tuixue")!;
const now = new Date("2026-12-01T20:00:00+08:00");
const llm = { provider: "codex", model: "demo" };

function setup(t: test.TestContext) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mentor-journal-"));
  t.after(() => fs.rmSync(dataRoot, { recursive: true, force: true }));
  return { repoRoot, dataRoot, node: process.execPath, python: "python" };
}
const closeFrame = (date: string): ViewFrame => ({
  id: date + "-close-0000000000000000", date, slot: "收盘", asOf: date + "T15:30:00+08:00", kind: "close", candidates: [], gaps: [],
  facts: [{ id: "limit_up_count", label: "市场涨停", text: "市场涨停 226家。", source: "收盘情绪" },
    { id: "broken_rate", label: "收盘炸板率", text: "收盘炸板率 13.1%。", source: "收盘情绪" }],
});
const frames = (list: ViewFrame[]): typeof readMentorViewFrames => async (_ctx, request) => {
  const day = list.filter(f => !request.date || f.date === request.date);
  const selected = request.frameId ? day.find(f => f.id === request.frameId) ?? null : day.at(-1) ?? null;
  return { date: request.date ?? selected?.date ?? "", available: [], frames: selected ? day.slice(0, day.indexOf(selected) + 1) : [], selected, gaps: [] };
};
const stock = (code: string, name: string, boards: number, extra: Record<string, unknown> = {}) => ({
  code, name, boards, label: boards + "板", first_seal: "092500", last_seal: "092500", broken_times: 0,
  seal_fund: 155_000_000, amount: 833_115_296, float_cap: 4_580_000_000, turnover: 8.814, reason: "建筑装饰+机器人", tags: ["建筑装饰", "机器人"], ...extra,
});
const ladderResult = (date: string) => ({
  date, prev_date: PREV, ladder: { available: true, levels: [
    { boards: 5, stocks: [stock("603030", "全筑股份", 5, { label: "8天5板" })], fell: [{ code: "002771", name: "真视通", prev_label: "4板", outcome: "炸板", ret: -3.74 }] },
    { boards: 3, stocks: [stock("603960", "克来机电", 3, { first_seal: "133005", last_seal: "144010", broken_times: 2 })], fell: [] },
    { boards: 2, stocks: [
      stock("000001", "早封弱单", 2, { seal_fund: 10_000_000, amount: 100_000_000 }),
      stock("000002", "早封强单", 2, { seal_fund: 90_000_000, amount: 100_000_000 }),
      stock("000003", "午后才封", 2, { first_seal: "131500" }),
      stock("000004", "开过板的", 2, { broken_times: 1 }),
    ], fell: [{ code: "000009", name: "一进二没成", prev_label: "1板", outcome: "没涨停", ret: 1.2 }] },
    { boards: 1, stocks: [stock("000010", "首板股", 1)], fell: [] },
  ] },
});
/** 前一个交易日的天梯本机已经存着:题材多日演变从它接上 */
const PREV = "2026-11-27";
const savedPrev = (dataRoot: string) => writeSnapshot(dataRoot, snapshotKey("cn_shortline_board_ladder", "", { date: PREV }), { endpoint: "cn_shortline_board_ladder", symbol: "" },
  { cached: true, duration_ms: 0, exit_code: 0, out_dir: "", stderr_tail: "", fetched_at: PREV + "T17:05:00+08:00", envelope: { status: "ok", evidence: [], extra: { date: PREV, settled: true, result: {
    date: PREV, prev_date: "2026-11-26", ladder: { available: true, levels: [{ boards: 1, stocks: [stock("603030", "全筑股份", 4, { tags: ["人形机器人"] }), stock("000020", "别的票", 1, { tags: ["算力"] })] }] } } } } }, () => true);
const sources = (date: string, calls: string[] = []): typeof fetchEndpoint => async (_ctx, request) => {
  calls.push(request.endpoint + ":" + JSON.stringify(request.consistency));
  const extra = request.endpoint === "cn_shortline_board_ladder"
    ? { date, settled: true, result: ladderResult(date) } : { date, settled: true };
  return { envelope: { status: "ok", extra, evidence: [] }, cached: true, fetched_at: date + "T16:00:00+08:00" } as unknown as Awaited<ReturnType<typeof fetchEndpoint>>;
};
const series = (days: string[]): NonNullable<JournalDeps["series"]> => async (_ctx, date) => ({
  gaps: [], complete: true,
  series: [...days, date].map(d => ({ date: d, status: "ok" as const, settled: true, note: "", cached: true, fetched_at: null,
    values: { limit_up: 417, highest_board: 6, broken_rate: 0.092, money_effect: 6.27, deep_loss: 2, promotion_1to2: 0.43 } })),
});
const draft = (journalTail = "") => ({
  line: "高标还封得住，这个盘我还敢看。",
  stageId: persona.cycle.stages[0].id, stageWhy: "涨停 226 家，高标还在。", core: "全筑股份 5 板，是眼下最高的。",
  modes: persona.modes.map(m => ({ modeId: m.id, fit: "差一步", have: ["有 5 板的高标"], lack: ["明天竞价要有量"] })),
  watch: [{ stock: "全筑股份", modeId: persona.modes[0].id, why: "5 板，09:25 就封死。", need: "明天竞价有量。", drop: "开盘没人接。" }],
  plan: { better: "高标继续封死，打板这张卡生效。", asExpected: "高标震荡，只看不动。", worse: "高标补跌，等着。" },
  avoid: "后排跟风的板不碰。",
  journal: "今天涨停 226 家，炸板率只有 13.1%，说明封得住。人形机器人连着好几天有涨停，这种有持续性的方向才值得看。高标封得死就跟，封不死就走，别的不用多想。" + journalTail,
});
const answer = (body: unknown): typeof lightChatTurn => async () => ({ reply: JSON.stringify(body), redacted: 0, duration_ms: 1, session: "unit" });

test("没接上的跌得很深、又不在跌停名单里：写明没跌停，免得他当成跌停说", () => {
  const fell = (name: string, outcome: string, ret: number) => ({ code: "000001", name, prev_label: "2板", outcome, ret });
  const levels = [{ boards: 3, stocks: [], fell: [fell("甲", "没涨停", -10.04), fell("乙", "跌停", -9.98), fell("丙", "炸板", -3.2)] }];
  assert.deepEqual(ladderStockLines({ ladder: { available: true, levels } }).lines,
    ["甲 000001｜昨日 2板，今日没涨停，涨幅 -10.04%（没跌停）", "乙 000001｜昨日 2板，今日跌停，涨幅 -9.98%", "丙 000001｜昨日 2板，今日炸板，涨幅 -3.20%"]);
});

test("有档案的人物生成手记并落盘；再生成一次追加新版，旧版不动", async t => {
  const ctx = setup(t), date = "2026-11-30", calls: string[] = [];
  savedPrev(ctx.dataRoot);
  const prompts: string[] = [];
  const run: typeof lightChatTurn = async (opts, req) => {
    prompts.push(opts.contextText!);
    assert.equal(req.session, "mentor-journal");
    assert.equal(opts.numberGate, false);
    assert.ok(opts.outputSchema);
    return answer(draft())(opts, req);
  };
  const deps: JournalDeps = { run, readFrames: frames([closeFrame(date)]), fetch: sources(date, calls), series: series(["2026-11-26", "2026-11-27"]), now };
  const first = await writeMentorJournal(ctx, "tuixue", { date, llm }, deps);
  assert.equal(first.versions, 1);
  assert.equal(first.entry.slot, "收盘");
  assert.equal(first.entry.edition, persona.edition);
  assert.ok(first.entry.promptRefs?.includes(promptRef("finance.persona.reading")), "每一版手记记下提示词版本");
  assert.deepEqual(first.entry.unverified, []);
  assert.equal(first.entry.reading.watch[0].stock, "全筑股份");
  for (const part of ["市场涨停 226家", "当日个股明细", "全筑股份 603030", "题材多日演变", "近期每日情绪读数", "2026-11-27：涨停家数 417家"]) assert.ok(prompts[0].includes(part), part);
  assert.doesNotMatch(prompts[0], new RegExp(date + "：涨停家数"), "所选交易日自己的读数不放进「近期」");
  // 题材多日演变按题材线数：和复盘、题材页同一条线，昨天写「人形机器人」的也在里面
  assert.match(prompts[0], /题材轮动 2026-11-27～2026-11-30（2 个交易日）/);
  assert.match(prompts[0], /· 2026-11-30 涨停 \d+ 只，前三：.*机器人 \d/);
  assert.match(prompts[0], /· 机器人［连续 2 天以上］1 \d；2 天里 2 天有涨停/);
  assert.match(prompts[0], /· 算力［今天没有涨停］1 0；2 天里 1 天有涨停/);
  // 先读缓存，没有才现取；题材从同一份天梯里数，不再另取
  assert.deepEqual(calls, ['cn_shortline_board_ladder:{"mode":"cache_only"}']);

  // 同一份盘面写过了就直接给那一篇，不再调模型；带 again 才重写一版
  const same = await writeMentorJournal(ctx, "tuixue", { date, llm }, { ...deps, run: async () => assert.fail("写过的不再调模型") });
  assert.equal(same.entry.id, first.entry.id);
  const second = await writeMentorJournal(ctx, "tuixue", { date, llm, again: true }, deps);
  assert.equal(second.versions, 2);
  assert.notEqual(second.entry.id, first.entry.id);
  // 只用公开行情写成，存在数据目录下的 mentor-public
  const saved = JSON.parse(fs.readFileSync(path.join(ctx.dataRoot, "mentor-public", "journal", "tuixue", date + ".json"), "utf8"));
  assert.deepEqual(saved.map((v: { id: string }) => v.id), [first.entry.id, second.entry.id]);

  const listed = await listMentorJournal(ctx, "tuixue");
  assert.ok(listed.available);
  assert.equal(listed.days[0].versions, 2);
  assert.equal(listed.days[0].latest.id, second.entry.id);
  assert.equal(listed.persona.stages[0].name, persona.cycle.stages[0].name);
  assert.equal(listed.persona.modes[0].title, persona.modes[0].title);
});

test("同一人物同一截面的并发请求只生成一次", async t => {
  const ctx = setup(t), date = "2026-11-30";
  let calls = 0;
  const run: typeof lightChatTurn = async (opts, req) => { calls++; await new Promise(r => setTimeout(r, 20)); return answer(draft())(opts, req); };
  const deps: JournalDeps = { run, readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series([]), now };
  const [a, b] = await Promise.all([writeMentorJournal(ctx, "tuixue", { date, llm }, deps), writeMentorJournal(ctx, "tuixue", { date, llm }, deps)]);
  assert.equal(calls, 1);
  assert.equal(a.entry.id, b.entry.id);
  assert.equal((await listMentorJournal(ctx, "tuixue")).days?.[0].versions, 1);
});

test("前几个交易日的手记和预案带进提示词并要求对账；当天和更晚的不带", async t => {
  const ctx = setup(t);
  const days = ["2026-11-26", "2026-11-27"];
  const base = (date: string, run: typeof lightChatTurn): JournalDeps =>
    ({ run, readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series(days.filter(d => d < date)), now });
  await writeMentorJournal(ctx, "tuixue", { date: "2026-11-27", llm }, base("2026-11-27", answer(draft("这是二十七号写的。"))));
  await writeMentorJournal(ctx, "tuixue", { date: "2026-12-01", llm }, base("2026-12-01", answer(draft("这是十二月一号写的。"))));
  let context = "", message = "";
  const run: typeof lightChatTurn = async (opts, req) => { context = opts.contextText!; message = req.message; return answer({ ...draft(), review: "二十七号等的高标封死兑现了。" })(opts, req); };
  const out = await writeMentorJournal(ctx, "tuixue", { date: "2026-11-30", llm }, base("2026-11-30", run));
  assert.match(context, /你前几天的手记/);
  assert.match(context, /2026-11-27：.*这是二十七号写的。｜当时的预案：超预期 高标继续封死/);
  assert.doesNotMatch(context, /十二月一号写的/);
  assert.match(message, /先对账/);
  assert.equal(out.entry.reading.review, "二十七号等的高标封死兑现了。");
});

test("个股明细一只一行；3 板以上全收连同掉队的；2 板不多就全收、太多才只收早盘封死的；首板按首封早晚取前一批", () => {
  const { lines } = ladderStockLines(ladderResult(PREV));
  assert.deepEqual(lines, [
    "全筑股份 603030｜5板（8天5板）｜首封 09:25，末封 09:25｜开板 0 次｜封单 1.55 亿｜成交 8.33 亿｜流通 45.80 亿｜换手 8.8%｜建筑装饰+机器人",
    "真视通 002771｜昨日 4板，今日炸板，涨幅 -3.74%",
    "克来机电 603960｜3板｜首封 13:30，末封 14:40｜开板 2 次｜封单 1.55 亿｜成交 8.33 亿｜流通 45.80 亿｜换手 8.8%｜建筑装饰+机器人",
    "早封强单 000002｜2板｜首封 09:25，末封 09:25｜开板 0 次｜封单 0.90 亿｜成交 1.00 亿｜流通 45.80 亿｜换手 8.8%｜建筑装饰+机器人",
    "开过板的 000004｜2板｜首封 09:25，末封 09:25｜开板 1 次｜封单 1.55 亿｜成交 8.33 亿｜流通 45.80 亿｜换手 8.8%｜建筑装饰+机器人",
    "早封弱单 000001｜2板｜首封 09:25，末封 09:25｜开板 0 次｜封单 0.10 亿｜成交 1.00 亿｜流通 45.80 亿｜换手 8.8%｜建筑装饰+机器人",
    "午后才封 000003｜2板｜首封 13:15，末封 09:25｜开板 0 次｜封单 1.55 亿｜成交 8.33 亿｜流通 45.80 亿｜换手 8.8%｜建筑装饰+机器人",
    "首板股 000010｜1板｜首封 09:25，末封 09:25｜开板 0 次｜封单 1.55 亿｜成交 8.33 亿｜流通 45.80 亿｜换手 8.8%｜建筑装饰+机器人",
  ], "换手的 2 板、午后才封的 2 板和首板都在：做换手板、做首板的人有自己那一类票可盯");
  // 首板一多只取封得早的一批，并写明是一部分
  const firsts = { ladder: { available: true, levels: [{ boards: 1, stocks: Array.from({ length: 40 }, (_, i) => stock(String(200000 + i), "首" + i, 1, { first_seal: String(93000 + (39 - i) * 100).padStart(6, "0"), label: i === 39 ? "4天2板" : "1板" })) }] } };
  const some = ladderStockLines(firsts).lines;
  assert.equal(some.length, 17);
  assert.equal(some[0], "以下是首板共 40 只里的一部分：按首封从早到晚取前 16 只");
  assert.match(some[1]!, /^首39 200039｜1板（4天2板）｜首封 09:30/, "封得最早的排最前，几天几板照写");
  assert.match(some[16]!, /^首24 /);
  const many = { ladder: { available: true, levels: [{ boards: 2, stocks: Array.from({ length: 30 }, (_, i) => stock(String(100000 + i), "票" + i, 2, { seal_fund: (i + 1) * 1e6 })) }] } };
  const capped = ladderStockLines(many).lines;
  assert.equal(capped.length, 21);
  assert.match(capped[0], /2 板共 30 只.*取前 20 只/);
  assert.match(capped[1], /^票29 /);
  assert.deepEqual(ladderStockLines({ ladder: { available: false, reason: "涨停池没取到" } }), { lines: [], reason: "涨停池没取到" });
  assert.deepEqual(ladderStockLines({ ladder: { available: true, levels: [{ boards: 2, stocks: [] }] } }), { lines: [], reason: "当天的连板天梯里没有个股" });
});

test("天梯、题材轮动和近期读数取不到时不传、记缺口，提示词不要求落到个股", async t => {
  const ctx = setup(t), date = "2026-11-30";
  let context = "", message = "";
  const run: typeof lightChatTurn = async (opts, req) => { context = opts.contextText!; message = req.message; return answer({ ...draft(), watch: [] })(opts, req); };
  const down: typeof fetchEndpoint = async () => { throw new Error("上游连不上"); };
  const out = await writeMentorJournal(ctx, "tuixue", { date, llm },
    { run, readFrames: frames([closeFrame(date)]), fetch: down, series: async () => { throw new Error("日 K 没取到"); }, now });
  assert.doesNotMatch(context, /当日个股明细|题材多日演变|近期每日情绪读数/);
  assert.doesNotMatch(message, /watch/);
  assert.equal(out.entry.gaps.length, 2);
  assert.match(out.entry.gaps[0], /连板天梯没取到（上游连不上），这篇不落到个股，也缺题材多日演变/);
  assert.match(out.entry.gaps[1], /情绪读数没取到（日 K 没取到）/);
  assert.deepEqual(out.entry.reading.watch, []);
});

test("往日的盘中截面不带收盘定稿的天梯和题材轮动，也不补连板名单", async t => {
  const ctx = setup(t), date = "2026-11-30";
  const intraday: ViewFrame = { ...closeFrame(date), id: date + "-intraday-0000000000000000", kind: "intraday", slot: "10:00", asOf: date + "T10:00:30+08:00" };
  const calls: string[] = [];
  let context = "";
  const run: typeof lightChatTurn = async (opts, req) => { context = opts.contextText!; return answer({ ...draft(), watch: [] })(opts, req); };
  const out = await writeMentorJournal(ctx, "tuixue", { date, frameId: intraday.id, llm },
    { run, readFrames: frames([intraday]), fetch: sources(date, calls), series: series([]), now });
  assert.deepEqual(calls, []);
  assert.doesNotMatch(context, /当日个股明细|题材多日演变/);
  assert.equal(out.entry.slot, "10:00");
  assert.match(out.entry.gaps[0], /往日的盘中时点没有当时的连板名单/);
});

test("没有人格档案的人物：读取返回 available:false，生成直接拒绝", async t => {
  const ctx = setup(t);
  assert.deepEqual(await listMentorJournal(ctx, "tgb-0"), { available: false });
  const never: typeof lightChatTurn = async () => assert.fail("没有档案时不应调用模型");
  await assert.rejects(writeMentorJournal(ctx, "tgb-0", { date: "2026-11-30", llm }, { run: never, now }), /没有人格档案/);
  const call = (method: string, parts: string[], fields: Record<string, unknown> = {}) =>
    mentorRoute(ctx, method, parts, async () => fields, { today: mentorToday, shortline: mentorShortline, coach: never });
  await assert.rejects(call("GET", ["tgb-0", "journal"]), /没有找到该人物资料包/);
  assert.deepEqual(await call("GET", ["tuixue", "journal"]), { ...(await listMentorJournal(ctx, "tuixue")) });
  await assert.rejects(call("POST", ["tgb-0", "journal"], { date: "2026-11-30", llm }), /没有找到该人物资料包/);
  const list = await call("GET", []) as { mentors: { id: string; persona?: boolean }[] };
  assert.equal(list.mentors.find(m => m.id === "tuixue")?.persona, true);
  assert.ok(list.mentors.every(m => m.persona === true), "在册人物都已有人格档案");
});

test("把代码写进了票名：只留名字，代码另存，页面上正文提到它才点得开", async t => {
  const ctx = setup(t), date = "2026-11-30";
  for (const stock of ["全筑股份 603030", "603030"]) {
    const run = answer({ ...draft(), watch: [{ ...draft().watch[0], stock }] });
    const { entry } = await writeMentorJournal(ctx, "tuixue", { date, llm, again: true }, { run, readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series([]), now });
    assert.deepEqual(entry.reading.watch.map(w => w.stock), ["全筑股份"], stock);
    assert.deepEqual(entry.watchCodes, { 全筑股份: "603030" }, stock);
  }
});

test("点了明细外的股票：程序丢掉那一只，不为它重写；写稿记录打一行日志，记下丢了什么", async t => {
  const ctx = setup(t), date = "2026-11-30";
  const messages: string[] = [];
  const stranger = { ...draft(), watch: [{ ...draft().watch[0], stock: "某某科技" }, draft().watch[0]] };
  const run: typeof lightChatTurn = async (opts, req) => { messages.push(req.message); return answer(stranger)(opts, req); };
  const deps: JournalDeps = { run, readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series([]), now };
  const logged = t.mock.method(console, "log", () => {});
  const ok = await writeMentorJournal(ctx, "tuixue", { date, llm }, deps);
  assert.equal(messages.length, 1);
  assert.deepEqual(ok.entry.reading.watch.map(w => w.stock), [draft().watch[0].stock]);
  const row = logged.mock.calls.map(c => JSON.parse(String(c.arguments[0]))).find(r => r.event === "mentor_voice");
  assert.deepEqual(row, { event: "mentor_voice", what: "手记", session: "mentor-journal", ok: true, drafts: 1, rewrites: [], repaired: ["盯的票不在当日个股明细里：某某科技"], tidied: false });
});

test("越线才退回重写：带着具体理由重写一次，仍越线就报错且不落盘；重写记进日志", async t => {
  const ctx = setup(t), date = "2026-11-30";
  const messages: string[] = [];
  const crossed = { ...draft(), avoid: "这票我建议你买入，目标价 20 元。" };
  const run: typeof lightChatTurn = async (opts, req) => { messages.push(req.message); return answer(crossed)(opts, req); };
  const deps: JournalDeps = { run, readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series([]), now };
  const logged = t.mock.method(console, "log", () => {});
  await assert.rejects(writeMentorJournal(ctx, "tuixue", { date, llm }, deps),
    (e: Error & { code?: string }) => e.code === "mentor_voice_invalid" && /目标价/.test(e.message));
  assert.equal(messages.length, 2);
  assert.match(messages[1], /上一稿没通过校验：.*目标价/);
  assert.equal(fs.existsSync(path.join(ctx.dataRoot, "mentor-public", "journal", "tuixue", date + ".json")), false);
  const row = logged.mock.calls.map(c => JSON.parse(String(c.arguments[0]))).find(r => r.event === "mentor_voice");
  assert.equal(row.ok, false);
  assert.equal(row.drafts, 2);
  assert.equal(row.rewrites.length, 2);
});

test("成稿里资料中没有的数字列出来，不作废整稿", async t => {
  const ctx = setup(t), date = "2026-11-30";
  const out = await writeMentorJournal(ctx, "tuixue", { date, llm },
    { run: answer(draft("另外有 8731 只封板。")), readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series([]), now });
  assert.deepEqual(out.entry.unverified, ["8731"]);
  assert.match(out.entry.reading.journal, /8731 只封板/);
});

test("未来日期、周末、没有盘面的日子和没接入 AI 都直接拒绝，不调用模型", async t => {
  const ctx = setup(t);
  const never: typeof lightChatTurn = async () => assert.fail("不应调用模型");
  const deps: JournalDeps = { run: never, readFrames: frames([]), fetch: sources("2026-11-30"), series: series([]), now };
  await assert.rejects(writeMentorJournal(ctx, "tuixue", { date: "2026-12-02", llm }, deps), /还没到/);
  await assert.rejects(writeMentorJournal(ctx, "tuixue", { date: "2026-11-29", llm }, deps), /周末，不是交易日/);
  await assert.rejects(writeMentorJournal(ctx, "tuixue", { date: "2026-11-30", llm }, deps), /没有可核验的盘面/);
  await assert.rejects(writeMentorJournal(ctx, "tuixue", { date: "2026-11-30" }, { ...deps, readFrames: frames([closeFrame("2026-11-30")]) }), /接入 AI/);
  await assert.rejects(writeMentorJournal(ctx, "tuixue", { date: "2026/11/30", llm }, deps), /交易日格式不正确/);
});

test("AI 那边明确报了原因（比如没授权）：照实告诉用户，不说笼统的没答上来", async t => {
  const ctx = setup(t), date = "2026-11-30";
  const deps: JournalDeps = { readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series([]), now,
    run: async () => { throw new ChatError("agent_not_ready", "当前 AI 登录已失效或尚未完成。请先到「接入 AI」重新连接。"); } };
  await assert.rejects(writeMentorJournal(ctx, "tuixue", { date, llm }, deps),
    (e: Error & { code?: string }) => e.code === "agent_not_ready" && /手记没生成：当前 AI 登录已失效/.test(e.message) && !/没答上来/.test(e.message));
  const other: JournalDeps = { ...deps, run: async () => { throw new Error("stderr 里的原始内容"); } };
  await assert.rejects(writeMentorJournal(ctx, "tuixue", { date, llm }, other),
    (e: Error & { code?: string }) => e.code === "mentor_voice_unavailable" && !/stderr/.test(e.message), "未受控的异常正文不外露");
});

test("换一个存储：手记写进数据目录下的 mentor-public，不进个人存储；旧的个人手记照常读出来", async t => {
  const { filesUnder, swapStore } = await import("./helpers/swap_store.ts");
  const ctx = setup(t), market = ctx.dataRoot, date = "2026-11-30";
  const other = swapStore(t, ctx.dataRoot);
  const deps: JournalDeps = { run: answer(draft()), readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series([]), now };
  const first = await writeMentorJournal(ctx, "tuixue", { date, llm }, deps);
  const second = await writeMentorJournal(ctx, "tuixue", { date, llm, again: true }, deps);
  assert.equal(second.versions, 2);
  const saved = JSON.parse(fs.readFileSync(path.join(market, "mentor-public", "journal", "tuixue", date + ".json"), "utf8"));
  assert.deepEqual(saved.map((v: { id: string }) => v.id), [first.entry.id, second.entry.id]);
  assert.deepEqual(filesUnder(ctx.dataRoot).filter(f => f.startsWith("mentor-") && !f.startsWith("mentor-public")), []);
  assert.equal(fs.existsSync(path.join(other, "mentor-journal")), false);
  // 以前按用户存的手记（种类 mentor-journal）一并列出来
  const legacy = { ...first.entry, id: "legacy", generatedAt: "2026-11-30T08:00:00.000Z" };
  fs.mkdirSync(path.join(other, "mentor-journal", "tuixue"), { recursive: true });
  fs.writeFileSync(path.join(other, "mentor-journal", "tuixue", date + ".json"), JSON.stringify([legacy]));
  const listed = await listMentorJournal(ctx, "tuixue");
  assert.ok(listed.available);
  assert.equal(listed.days[0].versions, 3);
  assert.equal(listed.days[0].latest.id, second.entry.id);
});

test("两个进程：别的进程在写同一篇时不重复调 AI，等它写完读它那篇；它没写成就自己写", async t => {
  const ctx = setup(t), date = "2026-11-30";
  const { setCoordinationBackend } = await import("../src/coordination.ts");
  const { aiOnceLimits } = await import("../src/finance/mentor_once.ts");
  const savedPoll = aiOnceLimits.pollMs;
  aiOnceLimits.pollMs = 5;
  // 「别的进程」占着同一篇手记的占位
  let otherBusy = true;
  const mine = (name: string) => name.startsWith("mentor/journal/");
  // 显式交接:aiOnce 占位被拒(已经开始等别的进程)时通知测试,测试再让「别的进程」写完、放开占位
  let refused: () => void = () => {};
  const nextRefusal = () => new Promise<void>(r => { refused = r; });
  setCoordinationBackend(() => ({
    tryHold: async (name) => {
      if (!(mine(name) && otherBusy)) return async () => {};
      refused();
      return null;
    },
    held: async (name) => mine(name) && otherBusy,
    heldAmong: async (names) => new Set(names.filter((n) => mine(n) && otherBusy)),
    setFlag: async () => {}, setFlagIfAbsent: async () => true, getFlag: async () => null, clearFlag: async () => {},
  }));
  t.after(() => { setCoordinationBackend(null); aiOnceLimits.pollMs = savedPoll; });
  let calls = 0;
  const run: typeof lightChatTurn = async (opts, req) => { calls++; return answer(draft())(opts, req); };
  const deps: JournalDeps = { run, readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series([]), now };

  let entered = nextRefusal();
  const waiting = writeMentorJournal(ctx, "tuixue", { date, llm }, deps);
  await entered;
  const file = path.join(ctx.dataRoot, "mentor-journal", "tuixue", date + ".json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const theirs = { id: "other-process", mentorId: "tuixue", date, slot: "收盘", asOf: closeFrame(date).asOf, frameId: closeFrame(date).id,
    generatedAt: new Date().toISOString(), reading: draft(), unverified: [], gaps: [], edition: "persona-1" };
  fs.writeFileSync(file, JSON.stringify([theirs]));
  otherBusy = false;
  const got = await waiting;
  assert.equal(calls, 0, "别的进程写成了就不再调 AI");
  assert.equal(got.entry.id, "other-process");
  assert.equal(got.versions, 1);

  // 第二次开始等的时刻要晚于上一篇的写成时刻,免得同一毫秒里把上一篇当成「别的进程刚写成的」
  while (Date.now() <= Date.parse(theirs.generatedAt)) await new Promise(r => setImmediate(r));
  otherBusy = true;
  entered = nextRefusal();
  const again = writeMentorJournal(ctx, "tuixue", { date, llm }, deps);
  await entered;
  otherBusy = false;
  const own = await again;
  assert.equal(calls, 1, "别的进程没写成:自己写");
  assert.equal(own.versions, 2);
});

test("手记请求：不要思考、带最多写多少；人格档案在最前且不带做过的案例（和看票、聊天共用同一段开头）", async t => {
  const ctx = setup(t), date = "2026-11-30";
  let seen: { context: string; thinking?: boolean; maxTokens?: number } | undefined;
  const run: typeof lightChatTurn = async (opts, req) => { seen = { context: opts.contextText ?? "", thinking: opts.apiDefaults?.thinkingEnabled, maxTokens: opts.maxTokens }; return answer({ ...draft(), watch: [] })(opts, req); };
  t.mock.method(console, "log", () => {});
  await writeMentorJournal(ctx, "tuixue", { date, llm }, { run, readFrames: frames([closeFrame(date)]), fetch: sources(date), series: series([]), now });
  assert.equal(seen!.thinking, false);
  assert.equal(seen!.maxTokens, JOURNAL_MAX_TOKENS);
  assert.ok(seen!.context.startsWith("＝＝ 人格档案 ＝＝\n" + personaBrief(persona, { cases: false }) + "\n"));
  assert.doesNotMatch(seen!.context, /【做过的案例】/);
});
