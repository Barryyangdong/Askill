/** 重算复盘的某一天:齐了才换旧的;旧档里成交额截早了的不认;两融估值公布后补上;失败留痕。全程不联网。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import type { PageBlockResult, PageResult, ServiceContext } from "../src/service.ts";
import { snapshotFileOf } from "../src/service.ts";
import { addFailure, archived, archivedComplete, FAILURES_MAX, noGaps, noteFailures, readArchive, readComplete, whyIncomplete, writeArchive, writePartial, type BlockFailure } from "../src/finance/review_archive.ts";
import { makeReviewPageStore, pageKey } from "../src/finance/review_page_store.ts";
import { blockName, dayTasks, prepareDay, prepareOnce, PUBLISHED_GAP_MS, refreshPublished } from "../src/finance/review_prepare.ts";
import { blockId, onlyTasks, parseArgs, POOL_BLOCKS, poolTasks, redoDay, redoPlan, tasksAfter, type RedoLine } from "../src/finance/review_redo.ts";
import { FINANCE_PAGE_QUERIES } from "../src/finance/page_queries.ts";
import { endpointsById, loadRegistry } from "../src/registry.ts";
import { TRACED_VIEWS, warmTodayRound } from "../src/finance/review_today_warm.ts";
import { todayStatusFile } from "../src/finance/review_today.ts";

const REPO = path.resolve(import.meta.dirname, "../..");
const signal = new AbortController().signal;
function ctxOf(): ServiceContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-redo-"));
  return { repoRoot: REPO, dataRoot: root, python: "/nonexistent/python", node: process.execPath };
}
/** 北京时间 */
const at = (s: string) => new Date(`${s}+08:00`);
const quiet = async <T>(fn: () => Promise<T> | T): Promise<{ value: T; lines: string[] }> => {
  const was = console.error, lines: string[] = [];
  console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
  try { return { value: await fn(), lines }; } finally { console.error = was; }
};

const DAY = "2026-12-22", PREV = "2026-12-21";
const block = (id: string, over: Partial<PageBlockResult> = {}): PageBlockResult => ({ id, title: id, status: "ok", business_date: DAY, envelope: { status: "ok", evidence: [] }, ...over });
const pageOf = (query: string, blocks: PageBlockResult[], day = DAY) => ({ query, blocks, context: { review_date: day, session_phase: "post_close", live: false }, oldest_fetched_at: null, mixed_ages: false }) as unknown as PageResult;
const trend = (amountTo: string): PageBlockResult => block("trend", { envelope: { status: "ok", evidence: [
  { field: "index_close", period: DAY }, { field: "market_amount_total", period: amountTo, record_key: `amount|${amountTo}` }] } });
const storeReq = (query: string, extra: Record<string, unknown> = {}) => ({ query, refresh: false, context: { review_date: DAY, session_phase: "post_close", live: false }, inject: { date: DAY }, blockArgs: {}, ...extra });

test("存着的盘面各屏:成交额停在前一天的不认,到当天的照常读;别的日子、别的面板不受影响", () => {
  const ctx = ctxOf();
  for (const id of ["page_review_trend", "page_review"]) {
    writeArchive(ctx, id, pageKey(DAY), pageOf(id.slice(5), [trend(PREV)]));
    assert.equal(readComplete(ctx, id, pageKey(DAY)), undefined, `${id}:旧的错档不再读出来`);
    assert.equal(readArchive(ctx, id, pageKey(DAY)), undefined);
    assert.equal(archivedComplete(ctx, id, pageKey(DAY)), false, "后台补数会当没备好、重算");
    writeArchive(ctx, id, pageKey(DAY), pageOf(id.slice(5), [trend(DAY)]));
    assert.ok(readComplete(ctx, id, pageKey(DAY)), `${id}:对的照常`);
  }
  writeArchive(ctx, "page_review_limits", pageKey(DAY), pageOf("review_limits", [block("sentiment")]));
  assert.ok(readComplete(ctx, "page_review_limits", pageKey(DAY)), "没有成交额的屏不受影响");
});

test("后台没算齐的结果不盖掉已经齐的那份", async () => {
  const ctx = ctxOf(), slow = { ...ctx, fetchTimeoutFloorMs: 1 };
  writeArchive(ctx, "demo", { date: DAY }, { date: DAY, n: 1, gaps: [] });
  assert.equal(writePartial(ctx, "demo", { date: DAY }, { n: 2 }, Date.now() + 60_000), false);
  const view = archived("demo", async (_c, q) => ({ date: q.date, n: 2, gaps: ["源站没给"] }), { ok: noGaps }, () => at("2026-12-24T20:00:00"));
  await view(slow, { date: DAY, refresh: "1" }, signal);
  assert.equal((readComplete(ctx, "demo", { date: DAY }) as { n: number }).n, 1);
  // 整屏也一样
  const store = makeReviewPageStore(() => at("2026-12-24T20:00:00"));
  store.write(slow, storeReq("review_trend") as never, pageOf("review_trend", [trend(DAY)]));
  store.write(slow, storeReq("review_trend", { refresh: true }) as never, pageOf("review_trend", [block("trend", { status: "missing", error: "网络断了" })]));
  assert.ok(readComplete(ctx, "page_review_trend", pageKey(DAY)));
});

test("刷新往日的指标屏:再也取不到那天的估值,存过的那份留下;更近的两融换上", () => {
  const ctx = ctxOf(), store = makeReviewPageStore(() => at("2026-12-24T20:00:00"));
  const val = block("valuation", { status: "partial", business_date: PREV });
  store.write(ctx, storeReq("review_indicators") as never, pageOf("review_indicators", [val, block("margin", { status: "partial", business_date: PREV })]));
  const got = store.write(ctx, storeReq("review_indicators", { refresh: true }) as never, pageOf("review_indicators", [
    block("valuation", { status: "missing", business_date: undefined, error: `该指标包含 ${DAY} 之后的观测，无法核验本次复盘值。` }), block("margin")]));
  assert.deepEqual(got.blocks.map((b) => b.business_date), [PREV, DAY]);
  assert.deepEqual((readComplete(ctx, "page_review_indicators", pageKey(DAY)) as PageResult).blocks.map((b) => b.business_date), [PREV, DAY]);
});

const dates = ["2026-12-18", PREV, DAY, "2026-12-23", "2026-12-24"];
const marginRows = (to: string) => dates.filter((d) => d <= to).map((d) => ({ field: "margin_balance", period: d, record_key: `margin|${d}` }));

test("两融、估值公布以后补成那天的:下一个交易日早上才取;拿到就换进两屏、别的块不动;没公布原样、一天最多三次", async () => {
  const ctx = ctxOf();
  const D = "2026-12-23";
  const lag = (id: string) => block(id, { status: "partial", business_date: DAY });
  for (const q of ["review_indicators", "review"]) writeArchive(ctx, `page_${q}`, pageKey(D), pageOf(q, [block("yzt", { business_date: D }), lag("margin"), lag("valuation")], D));
  let to = DAY, asked: string[] = [];
  const deps = { fetch: (async (_c: ServiceContext, r: { endpoint: string }) => {
    asked.push(r.endpoint);
    const evidence = r.endpoint === "em_market_margin" ? marginRows(to) : [{ field: "pe", period: to }];
    return { envelope: { status: "ok", evidence }, fetched_at: "2026-12-24T01:00:00Z", cached: false, exit_code: 0, out_dir: "", duration_ms: 1, stderr_tail: "" };
  }) as never };
  assert.equal(await refreshPublished(ctx, dates, at("2026-12-23T20:00:00"), signal, deps), 0);
  assert.equal(await refreshPublished(ctx, dates, at("2026-12-24T07:00:00"), signal, deps), 0);
  assert.deepEqual(asked, [], "公布以前不去取");
  // 还没公布:原样
  const t0 = at("2026-12-24T08:40:00");
  assert.equal(await refreshPublished(ctx, dates, t0, signal, deps), 0);
  assert.equal(asked.length, 2);
  assert.equal((readComplete(ctx, "page_review", pageKey(D)) as PageResult).blocks[1]!.business_date, DAY);
  await refreshPublished(ctx, dates, new Date(t0.getTime() + 60_000), signal, deps);
  assert.equal(asked.length, 2, "刚试过:隔一阵再试");
  // 公布了
  to = D;
  assert.equal(await refreshPublished(ctx, dates, new Date(t0.getTime() + PUBLISHED_GAP_MS), signal, deps), 1);
  for (const id of ["page_review_indicators", "page_review"]) {
    const page = readComplete(ctx, id, pageKey(D)) as PageResult;
    assert.deepEqual(page.blocks.map((b) => [b.id, b.status, b.business_date]), [["yzt", "ok", D], ["margin", "ok", D], ["valuation", "ok", D]], id);
  }
  asked = [];
  await refreshPublished(ctx, dates, at("2026-12-24T20:00:00"), signal, deps);
  assert.deepEqual(asked, [], "都齐了:不再取");
  // 一直没公布:一天三次为止
  const c2 = ctxOf(); to = DAY;
  writeArchive(c2, "page_review_indicators", pageKey(D), pageOf("review_indicators", [lag("margin")], D));
  for (let i = 0; i < 6; i++) await refreshPublished(c2, dates, new Date(t0.getTime() + i * PUBLISHED_GAP_MS), signal, deps);
  assert.deepEqual(asked, ["em_market_margin", "em_market_margin", "em_market_margin"]);
});

test("两融晚了几天才补:序列里有那天的就截到那天;估值只有最新一天,不再试", async () => {
  const ctx = ctxOf(), asked: string[] = [];
  writeArchive(ctx, "page_review_indicators", pageKey(DAY), pageOf("review_indicators", [block("margin", { status: "partial", business_date: PREV }), block("valuation", { status: "partial", business_date: PREV })]));
  const deps = { fetch: (async (_c: ServiceContext, r: { endpoint: string }) => {
    asked.push(r.endpoint);
    return { envelope: { status: "ok", evidence: [...marginRows("2026-12-23"), { field: "margin_financing", period: "2026-12-23", record_key: "margin|latest" }] }, fetched_at: "2026-12-24T01:00:00Z", cached: false };
  }) as never };
  assert.equal(await refreshPublished(ctx, dates, at("2026-12-24T09:00:00"), signal, deps), 1);
  assert.deepEqual(asked, ["em_market_margin"]);
  const [margin, valuation] = (readComplete(ctx, "page_review_indicators", pageKey(DAY)) as PageResult).blocks;
  assert.equal(margin!.business_date, DAY);
  const env = margin!.envelope as { evidence: { period: string }[]; missing: { reason: string }[] };
  assert.equal(env.evidence.at(-1)!.period, DAY, "之后的行、最新一天的汇总都不带");
  assert.match(env.missing.at(-1)!.reason, /融资余额、融券余额/);
  assert.equal(valuation!.business_date, PREV);
});

// ---------------------------------------------------------------- 重算

test("重算一天:每块都重取;齐了换掉旧的,没齐、失败的旧的留着,逐块说清楚", async () => {
  const ctx = ctxOf();
  const settled = at("2026-12-24T20:00:00");
  writeArchive(ctx, "good", { date: DAY }, { date: DAY, n: 1, gaps: [] });
  writeArchive(ctx, "gap", { date: DAY }, { date: DAY, n: 1, gaps: [] });
  const views: Record<string, ReturnType<typeof archived>> = {
    good: archived("good", async (_c, q) => ({ date: q.date, n: 2, gaps: [] }), { ok: noGaps }, () => settled),
    gap: archived("gap", async (_c, q) => ({ date: q.date, n: 2, gaps: ["跌停池没取到"] }), { ok: noGaps }, () => settled),
  };
  const asked: Record<string, string>[] = [], fresh: unknown[] = [];
  const deps = {
    view: (async (c: ServiceContext, id: string, q: Record<string, string>, s: AbortSignal) => { asked.push(q); if (!views[id]) throw new Error("源站没给"); return views[id]!(c, q, s); }) as never,
    fetch: (async (_c: ServiceContext, r: { refresh?: boolean }) => { fresh.push(r.refresh); return { envelope: { status: "ok", evidence: [{}] } }; }) as never,
  };
  const tasks = [...["good", "gap", "bad"].map((id) => ({ kind: "view" as const, id, query: {} })), { kind: "fetch" as const, endpoint: "cn_review_abnormal", args: (d: string) => ({ day: d }) }];
  const said: RedoLine[] = [];
  const lines = await redoDay(ctx, DAY, tasks, "redo", signal, deps, (l) => said.push(l));
  assert.deepEqual(lines, [{ block: "good", state: "redone" }, { block: "gap", state: "kept", why: "跌停池没取到" }, { block: "bad", state: "failed", why: "源站没给" }, { block: "cn_review_abnormal", state: "redone" }]);
  assert.deepEqual(said, lines, "做一块说一块");
  assert.ok(asked.every((q) => q.refresh === "1") && fresh[0] === true, "都带刷新");
  assert.equal((readComplete(ctx, "good", { date: DAY }) as { n: number }).n, 2);
  assert.equal((readComplete(ctx, "gap", { date: DAY }) as { n: number }).n, 1, "没齐:旧的留着");
  // 只重算、不重取(之后那些天):不带刷新,也不读存着的旧档
  await redoDay(ctx, DAY, [tasks[0]!], "redo_after", signal, { view: (async (c: ServiceContext, id: string, q: Record<string, string>, s: AbortSignal) => {
    assert.equal(q.refresh, undefined);
    return archived(id, async () => ({ date: DAY, n: 3, gaps: [] }), { ok: noGaps }, () => settled)(c, q, s);
  }) as never });
  assert.equal((readComplete(ctx, "good", { date: DAY }) as { n: number }).n, 3);
  // 进了交易时段:停,没轮到的写明
  let n = 0;
  const cut = await redoDay(ctx, DAY, tasks, "redo", signal, { ...deps, windowOpen: () => ++n < 2 });
  assert.deepEqual(cut.map((l) => l.state), ["redone", "skipped", "skipped", "skipped"]);
});

test("重算时没取全的逐日快照不顶掉原来的定稿", async () => {
  const ctx = ctxOf();
  const where = snapshotFileOf(ctx, { endpoint: "cn_review_broken_pool", args: { day: DAY } });
  const snap = (status: string, n: number) => JSON.stringify({ schema: 1, key: where.key, endpoint: "cn_review_broken_pool", symbol: "", fetched_at: "2026-12-22T12:00:00.000Z", payload: { envelope: { status, evidence: [{ n }] } } });
  fs.mkdirSync(path.dirname(where.file), { recursive: true });
  fs.writeFileSync(where.file, snap("ok", 1));
  const task = { kind: "fetch" as const, endpoint: "cn_review_broken_pool", args: (d: string) => ({ day: d }) };
  const run = (status: string, n: number) => redoDay(ctx, DAY, [task], "redo", signal, { fetch: (async () => {
    fs.writeFileSync(where.file, snap(status, n));
    return { envelope: { status, evidence: [{ n }], missing: [{ reason: "少 3 只" }] } };
  }) as never });
  assert.deepEqual(await run("partial", 2), [{ block: "cn_review_broken_pool", state: "kept", why: "cn_review_broken_pool:少 3 只" }]);
  assert.equal(JSON.parse(fs.readFileSync(where.file, "utf8")).payload.envelope.evidence[0].n, 1, "放回原来的");
  assert.equal((await run("ok", 3))[0]!.state, "redone");
  assert.equal(JSON.parse(fs.readFileSync(where.file, "utf8")).payload.envelope.evidence[0].n, 3);
});

test("重算哪些天:未来、休市、没定稿、交易时段都拒绝并写明;--also-after 只带之后已定稿的交易日", () => {
  const plan = (day: string, after: boolean, now: string, list = dates) => redoPlan(day, after, list, at(now));
  assert.deepEqual(plan(DAY, true, "2026-12-24T20:00:00"), { day: DAY, after: ["2026-12-23", "2026-12-24"] });
  assert.deepEqual(plan(DAY, true, "2026-12-24T17:00:00"), { day: DAY, after: ["2026-12-23"] }, "今天还没定稿:不带");
  assert.deepEqual(plan(DAY, false, "2026-12-24T20:00:00"), { day: DAY, after: [] });
  const why = (r: ReturnType<typeof plan>) => ("error" in r ? r.error : "");
  assert.match(why(plan("2026-12-25", false, "2026-12-24T20:00:00")), /还没到/);
  assert.match(why(plan("2026-12-20", false, "2026-12-24T20:00:00")), /不是交易日/);
  assert.match(why(plan("2026-12-24", false, "2026-12-24T17:00:00")), /还没定稿/);
  assert.match(why(plan(DAY, false, "2026-12-24T10:00:00")), /交易时段不重算/);
  assert.match(why(plan(DAY, false, "2026-12-24T20:00:00", [])), /日历没取到/);
  assert.match(why(plan("2026-02-30", false, "2026-12-24T20:00:00")), /YYYY-MM-DD/);
  const names = tasksAfter().map(blockName);
  for (const id of TRACED_VIEWS) assert.ok(names.some((n) => n.startsWith(id)), id);
  assert.ok(names.includes("page_shortline_cycle") && !names.includes("page_review"));
});

// ---------------------------------------------------------------- 留痕

test("只重算一块(--only):同一块的几个窗口都算;块名写错列出能写的;之后那些天只带多日块", () => {
  assert.deepEqual(parseArgs(["2026-12-14", "--only", "review_board_metrics", "--also-after"]), { day: "2026-12-14", alsoAfter: true, only: "review_board_metrics" });
  assert.deepEqual(parseArgs(["--only=review_dragon", "2026-12-22"]), { day: "2026-12-22", alsoAfter: false, only: "review_dragon" });
  assert.deepEqual(parseArgs(["2026-12-22"]), { day: "2026-12-22", alsoAfter: false });
  for (const bad of [[], ["--only", "review_dragon"], ["2026-12-22", "--only"], ["2026-12-22", "--only", "--also-after"], ["2026-12-22", "--fast"], ["2026-12-22", "2026-12-23"]])
    assert.match((parseArgs(bad) as { error: string }).error, /^用法/, bad.join(" "));
  const wrong = parseArgs(["2026-12-22", "--only", "board_metrics"]) as { error: string };
  assert.match(wrong.error, /没有叫 board_metrics 的块/);
  assert.match(wrong.error, /review_board_metrics/, "列出能写的块名");

  const picked = onlyTasks(dayTasks(), "review_board_metrics");
  assert.deepEqual(picked.map(blockName), ["review_board_metrics(1 天)", "review_board_metrics(15 天)"]);
  assert.ok(picked.every((t) => blockId(t) === "review_board_metrics"));
  assert.equal(onlyTasks(dayTasks()).length, dayTasks().length, "不给就是全部");
  assert.deepEqual(onlyTasks(tasksAfter(), "review_board_metrics").map(blockName), ["review_board_metrics(1 天)", "review_board_metrics(15 天)"]);
  assert.deepEqual(onlyTasks(tasksAfter(), "cn_review_broken_pool"), [], "只管当天的块,之后那些天不用跟着重算");
});

test("没算出来的原因:同一天同一块同一句只留一条、加次数;只留最近若干条;新的才打日志", async () => {
  const list: BlockFailure[] = [];
  assert.equal(addFailure(list, DAY, "a", "超时"), true);
  assert.equal(addFailure(list, DAY, "a", "超时"), false);
  assert.equal(list[0]!.times, 2);
  for (let i = 0; i < FAILURES_MAX + 5; i++) addFailure(list, DAY, `b${i}`, "超时");
  assert.equal(list.length, FAILURES_MAX);
  assert.equal(list.at(-1)!.block, `b${FAILURES_MAX + 4}`);
  assert.equal(whyIncomplete({ blocks: [{ title: "指数", status: "ok" }, { title: "趋势", status: "partial", error: "成交额截到 12-21" }] }), "趋势:成交额截到 12-21");
  // 取数层把哪里不全写在 extra 里:整句的 degraded,或按块记的 gaps
  const partial = (extra: object) => ({ blocks: [{ title: "当日题材", status: "partial", envelope: { status: "partial", missing: [], extra } }] });
  assert.equal(whyIncomplete(partial({ degraded: "昨日题材串没取到" })), "当日题材:昨日题材串没取到");
  assert.equal(whyIncomplete(partial({ gaps: { near: "接近度名单没有存下" } })), "当日题材:接近度名单没有存下");
  assert.equal(whyIncomplete(partial({})), "当日题材:没取全");
  assert.equal(whyIncomplete({ gaps: ["跌停池没取到"] }), "跌停池没取到");
  assert.equal(whyIncomplete({ gap: null, series: [{ date: PREV, score: null }, { date: DAY, complete: false }, { date: "2026-12-23", complete: true }] }), `2 天的读数没取全,最近的是 ${DAY}`);
  const file = path.join(ctxOf().dataRoot, "x", "status.json");
  const first = await quiet(() => noteFailures(file, DAY, [{ block: "a", why: "超时" }], "t"));
  assert.deepEqual(first.lines, [`[t] ${DAY} a 没算出来:超时`]);
  assert.deepEqual((await quiet(() => noteFailures(file, DAY, [{ block: "a", why: "超时" }], "t"))).lines, []);
});

test("补数、今天常备各记各的状态文件:哪一块、为什么", async () => {
  const ctx = ctxOf();
  const boom = { page: (async () => ({ blocks: [{ title: "趋势", status: "partial", error: "成交额还没取到" }] })) as never,
    fetch: (async () => ({ envelope: { status: "failed", reason: "源站超时" } })) as never, view: (async () => { throw new Error("接口变了"); }) as never };
  const { lines } = await quiet(() => prepareOnce(ctx, signal, { ...boom, windowOpen: () => true, tradingDates: [DAY], now: () => at("2026-12-24T20:00:00") }));
  const state = JSON.parse(fs.readFileSync(path.join(ctx.dataRoot, "review-archive", "prepare.json"), "utf8"));
  assert.equal(state.attempts[DAY].n, 1, "次数和失败原因在同一个文件里,互不盖掉");
  assert.match(state.last_note, /没备齐/);
  const of = (name: string) => state.failures.find((f: BlockFailure) => f.block === name)?.why;
  assert.equal(of("page_review_trend"), "趋势:成交额还没取到");
  assert.equal(of("cn_review_abnormal"), "源站超时");
  assert.equal(of("review_tiers"), "接口变了");
  assert.equal(lines.length, dayTasks().length, "每块一行");
  assert.equal((await quiet(() => prepareDay(ctx, DAY, signal, boom))).lines.length, 0, "同样的原因不重复刷");

  const today = "2026-12-24";
  await quiet(() => warmTodayRound(ctx, today, signal, { ...boom, now: () => at("2026-12-24T15:10:00") }));
  let s = JSON.parse(fs.readFileSync(todayStatusFile(ctx.dataRoot), "utf8")).failures as BlockFailure[];
  assert.ok(s.every((f) => f.why === "接口变了"), "没到定稿时刻:没齐不算失败,只记出错的");
  await quiet(() => warmTodayRound(ctx, today, signal, { ...boom, now: () => at("2026-12-24T19:00:00") }));
  s = JSON.parse(fs.readFileSync(todayStatusFile(ctx.dataRoot), "utf8")).failures;
  assert.equal(s.find((f) => f.block === "page_review_trend")?.why, "趋势:成交额还没取到");
});

test("涨停名单换过的日子只重取读它的块:按注册表核对,不漏读名单的、也不带上不相干的", () => {
  const eps = endpointsById(loadRegistry(REPO)!), picked = new Set(poolTasks().map(blockName));
  // 读涨停类名单的端点,定稿时刻都跟着名单(17:00)
  const readsPools = (id: string) => String((eps[id] as { cache_settles_at?: string }).cache_settles_at ?? "").startsWith("17:00");
  for (const t of dayTasks()) {
    if (t.kind === "view") continue;
    const used = t.kind === "fetch" ? [t.endpoint] : FINANCE_PAGE_QUERIES[t.query]!.blocks.map((b) => b.endpoint);
    assert.equal(picked.has(blockName(t)), used.some(readsPools), blockName(t));
    if (t.kind === "dayPage") for (const b of FINANCE_PAGE_QUERIES[t.query]!.blocks) assert.equal(POOL_BLOCKS.has(b.id), readsPools(b.endpoint), `${t.query}.${b.id}`);
  }
  const left = dayTasks().filter((t) => t.kind === "view").map(blockName).filter((n) => !picked.has(n));
  assert.deepEqual(left, ["review_dragon", "review_dragon_trend"], "整理结果里只有龙虎榜两块不读名单");

  // 反过来:读名单的端点一个都不能漏 —— 快照定稿后一直用,漏了的那个就停在换之前(2026-12-25:盯盘「昨日梯队」64 只、复盘 62 只)
  const byPages = poolTasks().flatMap((t) => t.kind === "fetch" ? [t.endpoint] : t.kind === "view" ? [] : FINANCE_PAGE_QUERIES[t.query]!.blocks.map((b) => b.endpoint));
  const byViews = ["cn_shortline_daily", "cn_shortline_settled", "cn_shortline_structure"];   // 情绪历史、样本、涨停结构这些整理结果里取的
  const byRecheck = ["em_zt_pool", "em_zb_pool", "em_dt_pool", "em_yzt_pool"];                // 四张名单本身,pool_recheck.ts 逐张重取
  const covered = new Set([...byPages, ...byViews, ...byRecheck]);
  assert.deepEqual(Object.keys(eps).filter((id) => readsPools(id) && !covered.has(id)), []);
});

test("名单换过的盘面各屏:只重取读名单的那几块,资金、龙虎榜这些留着存下的;原来就没齐的换成新算的", async () => {
  const ctx = ctxOf(), key = pageKey(DAY), asked: [string, unknown][] = [];
  const old = (id: string, over: Partial<PageBlockResult> = {}) => block(id, { envelope: { status: "ok", evidence: [{ n: 1 }] }, ...over });
  const deps = { fetch: (async (_c: ServiceContext, r: { endpoint: string; args: unknown; consistency: unknown }) => {
    asked.push([r.endpoint, r.args]);
    assert.deepEqual(r.consistency, { mode: "fresh" });
    return { envelope: { status: "ok", evidence: [{ n: 2, period: DAY }] }, fetched_at: "2026-12-25T13:00:00Z", cached: false, exit_code: 0, out_dir: "", duration_ms: 1, stderr_tail: "" };
  }) as never, page: (async () => { throw new Error("不该整屏重取"); }) as never };
  const tasks = poolTasks().filter((t) => t.kind === "dayPage");
  const n = (id: string) => ((readArchive(ctx, id, key) as PageResult).blocks).map((b) => [b.id, (b.envelope as { evidence: { n: number }[] }).evidence[0]!.n]);
  writeArchive(ctx, "page_review_limits", key, pageOf("review_limits", [old("sentiment"), old("zt_pool")]));
  writeArchive(ctx, "page_review_indicators", key, pageOf("review_indicators", [old("yzt"), old("margin")]));
  // 整屏版原来就没齐(行业资金源站不给了)
  writePartial(ctx, "page_review", key, pageOf("review", [old("sentiment"), old("board_flow", { status: "partial" }), old("dragon")]), Date.now() + 60_000);
  const lines = await redoDay(ctx, DAY, tasks, "redo_pools", signal, deps);
  assert.deepEqual(lines.map((l) => [l.block, l.state]), [["page_review_limits", "redone"], ["page_review_indicators", "redone"], ["page_review", "partial"]]);
  assert.deepEqual(asked, [["em_limit_up_sentiment", { date: "20261222" }], ["em_zt_pool", { date: "20261222" }], ["em_yzt_pool", { date: "20261222" }], ["em_limit_up_sentiment", { date: "20261222" }]]);
  assert.deepEqual([n("page_review_limits"), n("page_review_indicators"), n("page_review")],
    [[["sentiment", 2], ["zt_pool", 2]], [["yzt", 2], ["margin", 1]], [["sentiment", 2], ["board_flow", 1], ["dragon", 1]]]);
  assert.deepEqual([archivedComplete(ctx, "page_review_limits", key), archivedComplete(ctx, "page_review", key)], [true, false]);

  // 名单没取全:原来齐的那份留着
  const short = { ...deps, fetch: (async () => ({ envelope: { status: "partial", evidence: [{ n: 3 }] }, fetched_at: "", cached: false })) as never };
  assert.deepEqual((await redoDay(ctx, DAY, [tasks[0]!], "redo_pools", signal, short)).map((l) => l.state), ["kept"]);
  assert.deepEqual(n("page_review_limits"), [["sentiment", 2], ["zt_pool", 2]]);
  // 没存过的:照常整屏取
  const other = ctxOf(), pages: unknown[] = [];
  await redoDay(other, DAY, [tasks[0]!], "redo_pools", signal, { page: (async (_c: ServiceContext, q: unknown) => { pages.push(q); return { blocks: [], archive_final: true }; }) as never });
  assert.equal((pages[0] as { query: string }).query, "review_limits");
});
