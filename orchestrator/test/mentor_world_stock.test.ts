// 看票：结论只看这只票；他对大盘的态度取自最近一篇看盘、由程序带上；看票之后这票怎么走的由程序算；资料不新鲜就不写。
import assert from "node:assert/strict";
import test from "node:test";
import type { StockDossier } from "../src/finance/contract/stock.ts";
import { defendModes, readMentorPersona } from "../src/finance/mentor_persona.ts";
import { addSharedJournal, sharedTakes } from "../src/finance/mentor_shared.ts";
import { afterOf, lookAtStock, readTake, type StockTakeEntry } from "../src/finance/mentor_stock.ts";
import { gatherStockFacts, staleDossier, type StockFactsDeps } from "../src/finance/mentor_stock_facts.ts";
import { journalDraft, journalEntry, llm, repoRoot, reply, stockDeps, stockDraft, userCtx } from "./helpers/mentor_world.ts";

const persona = readMentorPersona(repoRoot, "tuixue")!;
const bar = (date: string, open: number, high: number, low: number, close: number) => ({ date, open, high, low, close, volume: 1 });

test("看票之后：下一个交易日的开盘和收盘、到最新一天的累计，都相对看票那天的收盘；收在涨停、跌停标出来", () => {
  const list = [bar("2026-12-14", 9.8, 10.1, 9.7, 10), bar("2026-12-15", 10.2, 11, 10.1, 11), bar("2026-12-16", 11.3, 11.6, 10.4, 10.5)];
  assert.deepEqual(afterOf(list, "2026-12-14", "600003"), { nextDate: "2026-12-15", open: 2, close: 10, limit: "up", days: 2, lastDate: "2026-12-16", total: 5 });
  assert.deepEqual(afterOf(list, "2026-12-15", "600003"), { nextDate: "2026-12-16", open: 2.73, close: -4.55, limit: null, days: 1, lastDate: "2026-12-16", total: -4.55 });
  assert.equal(afterOf(list, "2026-12-16", "600003"), null, "看票那天就是最新一天：还没有之后");
  assert.equal(afterOf(list, "2026-12-12", "600003"), null, "日 K 里没有看票那天");
  assert.equal(afterOf(list.slice(0, 2), "2026-12-14", "300003")?.limit, null, "20% 涨跌幅的票涨 10% 不是涨停");
  assert.equal(afterOf([bar("2026-12-14", 10, 10, 10, 10), bar("2026-12-15", 9.5, 9.6, 9, 9)], "2026-12-14", "600003")?.limit, "down");
  assert.equal(afterOf([bar("2026-12-14", 10, 10, 10, 10), bar("2026-12-15", 10.5, 11, 10.4, 10.9)], "2026-12-14", "600003")?.limit, null, "摸过涨停没封住不算");
});

test("改版前存下的看票读出来换成现在的叫法：对胃口 → 对路，不碰 → 不对路", () => {
  const old = (appetite: string) => ({ appetite, take: stockDraft(persona), symbol: "600003" }) as unknown as StockTakeEntry;
  assert.deepEqual(["对胃口", "再看看", "不碰", "对路"].map(a => readTake(old(a)).appetite), ["对路", "再看看", "不对路", "对路"]);
});

test("看票：结论只看票；他对大盘的态度从最近一篇看盘带上（程序带，不由模型写），没看过盘就不带", async t => {
  const ctx = userCtx(t), defend = defendModes(persona);
  const bare = await lookAtStock(ctx, "tuixue", { symbol: "600004", llm }, { ...stockDeps("2026-12-16"), run: reply(stockDraft(persona)) });
  assert.equal(bare.stance, undefined);
  // 他那天的看盘：出手的打法都用不上，只有防守的条件齐
  const modes = persona.modes.map(m => ({ modeId: m.id, fit: defend.has(m.id) ? "条件齐" : "不适用", have: [], lack: [] }));
  addSharedJournal(ctx, "tuixue", "2026-12-16", journalEntry(persona, "2026-12-16", { reading: { ...journalDraft(persona), modes } as never }));
  const seen: string[] = [];
  const take = await lookAtStock(ctx, "tuixue", { symbol: "600003", llm }, { ...stockDeps("2026-12-16"), run: async (opts, req) => { seen.push(req.message); return reply(stockDraft(persona))(opts, req); } });
  assert.deepEqual(take.stance, { date: "2026-12-16", slot: "收盘", attitude: "在防守", line: "高标还封得住，这个盘我还敢看。" });
  assert.equal(take.appetite, "再看看", "大盘上他在防守，不把这只票判成不对路");
  assert.equal(take.take.role, "跟风的后排");
  assert.match(seen[0]!, /对大盘的态度已经在手记里说了：「高标还封得住，这个盘我还敢看。」/);
  assert.equal(sharedTakes<StockTakeEntry>(ctx, "600003", "tuixue").at(-1)?.stance?.attitude, "在防守", "存在公开那份里的也带着");
});

const dossierOf = (over: Partial<StockDossier> = {}): StockDossier => ({
  symbol: "600003", name: "", date: "2026-12-16", window: ["2026-12-16"], days: [], limit_up_count: 0, last_limit_up: null, streak: null, themes: [], theme_date: "2026-12-16",
  dragon: [], alerts: [], sentence: "近 20 个交易日没有涨停。", gaps: [], generated_at: "2026-12-16T09:00:00.000Z", ...over,
});
function quickRetry(t: test.TestContext) { const was = staleDossier.gapMs; staleDossier.gapMs = 1; t.after(() => { staleDossier.gapMs = was; }); }

test("看票资料：涨停档案只有今天早些时候的一份，就等后台补完再要；等不到当这一路没取到，不拿旧的写", async t => {
  quickRetry(t);
  const ctx = userCtx(t);
  let calls = 0;
  const later: StockFactsDeps["dossier"] = async () => dossierOf(++calls < 3 ? { stale: true } : {});
  const facts = await gatherStockFacts(ctx, "600003", { ...stockDeps("2026-12-16"), dossier: later });
  assert.equal(calls, 3, "旧的两次，第三次是新的");
  assert.ok(facts.sections.some(s => s.title.startsWith("涨停、题材和龙虎榜")));
  calls = 0;
  const never: StockFactsDeps["dossier"] = async () => { calls++; return dossierOf({ stale: true }); };
  const without = await gatherStockFacts(ctx, "600003", { ...stockDeps("2026-12-16"), dossier: never });
  assert.equal(calls, 1 + staleDossier.tries);
  assert.ok(!without.sections.some(s => s.title.startsWith("涨停、题材和龙虎榜")));
  assert.ok(without.gaps.some(g => /^涨停和龙虎榜记录没取到（只有今天早些时候的一份/.test(g)), without.gaps.join("；"));
});

test("看票资料：日 K、分时只要此刻的（不收今天早些时候存下的那份）", async t => {
  const ctx = userCtx(t), asked: Record<string, unknown> = {};
  const deps = stockDeps("2026-12-16");
  await gatherStockFacts(ctx, "600003", {
    ...deps,
    daily: async (c, q, s, now, opts) => { asked.daily = opts; return deps.daily!(c, q, s, now, opts); },
    minute: async (_c, _q, _s, _now, _fetch, opts) => { asked.minute = opts; throw new Error("测试不取"); },
  });
  assert.deepEqual(asked, { daily: { wait: true }, minute: { wait: true } });
});

test("看票资料：报价已经是新一天、当天有成交，日 K 还停在前一天，就不写；停牌（没有成交）照旧日 K 写", async t => {
  const ctx = userCtx(t);
  const quote = (period: string, amount: number): StockFactsDeps["fetch"] => (async (_ctx: unknown, req: { endpoint: string }) => {
    if (req.endpoint !== "tx_quote") throw new Error("测试不取");
    return { envelope: { status: "ok", evidence: [{ field: "price", value: 12.3, period }, { field: "turnover_amount", value: amount, period }, { field: "security_name", value: "样例股份", period }] } };
  }) as never;
  const now = new Date("2026-12-17T17:20:00+08:00");
  await assert.rejects(gatherStockFacts(ctx, "600003", { ...stockDeps("2026-12-16", now), fetch: quote("2026-12-17", 5000) }),
    (e: Error & { code?: string }) => e.code === "mentor_stock_no_data" && /今天的日 K 还没更新出来/.test(e.message));
  const same = await gatherStockFacts(ctx, "600003", { ...stockDeps("2026-12-17", now), fetch: quote("2026-12-17", 5000) });
  assert.deepEqual([same.date, same.name], ["2026-12-17", "样例股份"]);
  const halted = await gatherStockFacts(ctx, "600003", { ...stockDeps("2026-12-16", now), fetch: quote("2026-12-17", 0) });
  assert.equal(halted.date, "2026-12-16");
});

test("看票资料：报价和档案都没给名字时用调用方手上的名字，再没有才用代码", async t => {
  const ctx = userCtx(t);
  assert.equal((await gatherStockFacts(ctx, "600003", { ...stockDeps("2026-12-16"), nameOf: () => "样例股份" })).name, "样例股份");
  assert.equal((await gatherStockFacts(ctx, "600003", stockDeps("2026-12-16"))).name, "600003");
});

test("日 K 资料：连着两天以上收在涨停价的，末尾明说连了几天、不是首板；只涨停一天或没涨停的不写", async () => {
  const { barLines } = await import("../src/finance/mentor_stock_facts.ts");
  const day = (date: string, prev: number, pct: number) => { const close = Number((prev * (1 + pct / 100)).toFixed(2)); return { date, open: prev, high: close, low: prev, close, volume: 1000, amount: 1e7 }; };
  const run = (...pcts: number[]) => { const out = [{ date: "2026-12-10", open: 10, high: 10, low: 10, close: 10, volume: 1000, amount: 1e7 }]; pcts.forEach((p, i) => out.push(day(`2026-12-${11 + i}`, out.at(-1)!.close, p))); return out as never; };
  assert.equal(barLines(run(1, 10, 10), "600003").at(-1), "连板：到 2026-12-13 已经连着 2 天收在涨停价，不是首板");
  assert.doesNotMatch(barLines(run(1, 2, 10), "600003").join("\n"), /连板：/);
  assert.doesNotMatch(barLines(run(10, 10, 3), "600003").join("\n"), /连板：/);
});
