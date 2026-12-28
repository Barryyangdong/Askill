import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { ServiceContext } from "../src/service.ts";
import { archived, daySettled, LAST_SETTLE_HM, noGaps, purgeArchived, readArchive, seriesFilledSince, writeArchive } from "../src/finance/review_archive.ts";
import { PAGE_ARCHIVE_IDS } from "../src/finance/review_page_store.ts";
import { prepareDayInChild, prepareWindowOpen, dayArchived, dayTasks, daysToPrepare, MAX_DAY_ATTEMPTS, prepareDay, prepareOnce, PREPARE_DAYS, PREPARE_TIMEOUT_FLOOR_MS } from "../src/finance/review_prepare.ts";

const signal = new AbortController().signal;
function ctxOf(): ServiceContext {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-archive-"));
  return { repoRoot: root, dataRoot: root, python: "/nonexistent/python", node: process.execPath };
}
/** 北京时间 */
const at = (s: string) => new Date(`${s}+08:00`);

test("数据仓:定稿的日子第一次现算、齐了就存,之后直接读;刷新照常现算;不齐不存", async () => {
  const ctx = ctxOf();
  let runs = 0, gaps: string[] = ["龙虎榜还没公布"];
  const view = archived("demo", async (_c, q) => { runs++; return { date: q.date, n: runs, gaps }; }, { ok: noGaps }, () => at("2026-12-09T10:00:00"));
  const q = { date: "2026-12-08" };
  assert.deepEqual(await view(ctx, q, signal), { date: "2026-12-08", n: 1, gaps });
  assert.equal(readArchive(ctx, "demo", q), undefined, "有缺口:不存");
  gaps = [];
  await view(ctx, q, signal);
  assert.equal(runs, 2);
  assert.deepEqual(await view(ctx, q, signal), { date: "2026-12-08", n: 2, gaps: [], archive_final: true }, "齐了:之后读仓,带定稿标记");
  assert.equal(runs, 2, "没再现算");
  assert.equal((await view(ctx, { ...q, refresh: "1" }, signal) as { n: number }).n, 3, "刷新:现算并覆盖");
  assert.equal((await view(ctx, q, signal) as { n: number }).n, 3);
  // 参数不同各存各的
  assert.equal((await view(ctx, { ...q, days: "20" }, signal) as { n: number }).n, 4);
  assert.equal((await view(ctx, { days: "20", date: "2026-12-08" }, signal) as { n: number }).n, 4, "参数顺序不同是同一份");
});

test("数据仓:缺着最后一天却按齐了存下的近 5 天不认,重算一次、对了再存;尽力版照旧读", async () => {
  const ctx = ctxOf(), q = { date: "2026-12-28" };
  const week = (last: string, gaps: string[] = []) => ({ date: q.date, gaps, lineage: [{ code: "000573", series: [{ date: "2026-12-22" }, { date: last }], series_warning: "" }] });
  let runs = 0;
  const view = archived("shortline_weekly", async () => { runs++; return week(q.date); }, { ok: noGaps }, () => at("2026-12-29T08:00:00"));
  writeArchive(ctx, "shortline_weekly", q, week("2026-12-25"), at("2026-12-30T08:00:00").getTime());
  assert.deepEqual([await view(ctx, q, signal), runs], [week("2026-12-25"), 0], "没齐的尽力版:本来就会到期重算");
  writeArchive(ctx, "shortline_weekly", q, week("2026-12-25"));
  assert.equal(readArchive(ctx, "shortline_weekly", q), undefined);
  assert.deepEqual([await view(ctx, q, signal), runs], [{ ...week(q.date), archive_final: true }, 1]);
  await view(ctx, q, signal);
  assert.equal(runs, 1, "重算好的那份照常读");
});

test("定稿标记:只有齐了、进了仓的那份才带;不齐的、盘中的、尽力版都不带", async () => {
  const ctx = ctxOf();
  let gaps: string[] = ["龙虎榜还没公布"];
  const view = archived("demo", async (_c, q) => ({ date: q.date, gaps }), { ok: noGaps }, () => at("2026-12-09T10:00:00"));
  assert.equal((await view(ctx, { date: "2026-12-08" }, signal) as Record<string, unknown>).archive_final, undefined, "不齐");
  assert.equal((await view(ctx, { date: "2026-12-09" }, signal) as Record<string, unknown>).archive_final, undefined, "盘中");
  writeArchive(ctx, "demo", { date: "2026-12-05" }, { date: "2026-12-05", gaps }, Date.now() + 60_000);
  assert.equal((await view(ctx, { date: "2026-12-05" }, signal) as Record<string, unknown>).archive_final, undefined, "尽力版");
  gaps = [];
  assert.equal((await view(ctx, { date: "2026-12-08" }, signal) as Record<string, unknown>).archive_final, true, "第一次算齐就带");
  assert.equal(JSON.stringify(readArchive(ctx, "demo", { date: "2026-12-08" })).includes("archive_final"), false, "标记不写进仓文件");
});

test("清旧仓文件:只删这个面板的,别的面板、别的日子不动", () => {
  const ctx = ctxOf();
  writeArchive(ctx, "shortline_structure", { date: "2026-12-08" }, { date: "2026-12-08" });
  writeArchive(ctx, "shortline_structure", { date: "2026-12-05", days: "30" }, { date: "2026-12-05" });
  writeArchive(ctx, "shortline_structure_market", { date: "2026-12-08" }, { date: "2026-12-08" });
  assert.equal(purgeArchived(ctx.dataRoot, "shortline_structure"), 2);
  assert.equal(readArchive(ctx, "shortline_structure", { date: "2026-12-08" }), undefined);
  assert.ok(readArchive(ctx, "shortline_structure_market", { date: "2026-12-08" }));
});

test("数据仓:今天要到 16:00 以后才存,盘中的读数不进仓", async () => {
  const ctx = ctxOf();
  let clock = at("2026-12-09T14:30:00");
  let runs = 0;
  const view = archived("demo", async (_c, q) => ({ date: q.date, n: ++runs, gaps: [] }), { ok: noGaps }, () => clock);
  await view(ctx, { date: "2026-12-09" }, signal);
  await view(ctx, { date: "2026-12-09" }, signal);
  assert.equal(runs, 2, "盘中:每次现算");
  assert.equal(readArchive(ctx, "demo", { date: "2026-12-09" }), undefined);
  clock = at("2026-12-09T16:05:00");
  await view(ctx, { date: "2026-12-09" }, signal);
  await view(ctx, { date: "2026-12-09" }, signal);
  assert.equal(runs, 3, "定稿后:存了就读");
  assert.equal(daySettled("2026-12-10", clock), false, "未来的日子不算定稿");
});

test("齐不齐:源站早已不给的日子允许空着,近处的必须有数", () => {
  const r = { series: [{ date: "2026-11-01", score: null }, { date: "2026-12-01", score: 61 }] };
  assert.equal(seriesFilledSince(r, ["score"], "2026-11-11"), true);
  assert.equal(seriesFilledSince({ series: [{ date: "2026-12-01", score: null }] }, ["score"], "2026-11-11"), false);
  assert.equal(seriesFilledSince({ series: [] }, ["score"], "2026-11-11"), false, "一行都没有不算齐");
  assert.equal(noGaps({ gap: "上证日 K 没取到" }), false);
});

test("补数:新的日子先备;一天里每块都试,某块失败不挡别的;齐了就跳过;交易时段不做", async () => {
  const ctx = ctxOf();
  const views = dayTasks().filter((t) => t.kind === "view");
  const seen: string[] = [];
  let floor = 0;
  const deps = {
    // 整屏查询进仓由服务层的存取钩子做;这里假装它做了
    page: (async (c: ServiceContext, req: { query: string; day?: string; blockArgs?: Record<string, { date: string }> }) => {
      floor = c.fetchTimeoutFloorMs ?? 0; seen.push(`page:${req.query}`);
      const day = req.day ?? Object.values(req.blockArgs ?? {})[0]!.date;
      writeArchive(c, PAGE_ARCHIVE_IDS[req.query]!, { date: day }, { query: req.query });
      return {};
    }) as never,
    fetch: (async (_c: ServiceContext, req: { endpoint: string }) => { seen.push(`fetch:${req.endpoint}`); throw new Error("源站没给"); }) as never,
    view: (async (c: ServiceContext, id: string, q: Record<string, string>) => { seen.push(`view:${id}`); writeArchive(c, id, q, { date: q.date }); return {}; }) as never,
    windowOpen: () => true,
    now: () => at("2026-12-09T20:00:00"),
    tradingDates: ["2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09"],
  };
  await prepareOnce(ctx, signal, deps);
  assert.equal(floor, PREPARE_TIMEOUT_FLOOR_MS, "后台取数放宽时限");
  assert.equal(seen.filter((s) => s.startsWith("view:")).length, views.length, "逐日取数失败也接着做");
  assert.ok(dayArchived(ctx, "2026-12-09"), "先备最新的(今天过了最晚那块的定稿时刻)");
  assert.equal(dayArchived(ctx, "2026-12-08"), false);
  seen.length = 0;
  await prepareOnce(ctx, signal, deps);
  assert.ok(dayArchived(ctx, "2026-12-08"), "下一轮备前一天");
  // 交易时段
  seen.length = 0;
  await prepareOnce(ctx, signal, { ...deps, windowOpen: () => false });
  assert.equal(seen.length, 0);
  assert.deepEqual(daysToPrepare(["2026-12-08", "2026-12-09", "2026-12-10"], at("2026-12-09T15:00:00")), ["2026-12-08"], "今天没到定稿、明天都不算");
  assert.deepEqual(daysToPrepare(["2026-12-08", "2026-12-09"], at("2026-12-09T17:00:00")), ["2026-12-08"], "龙虎榜那一档还没定稿:今天归今天的常备");
  assert.deepEqual(daysToPrepare(["2026-12-08", "2026-12-09"], at(`2026-12-09T${LAST_SETTLE_HM}:00`)), ["2026-12-09", "2026-12-08"]);
  assert.equal(daysToPrepare(Array.from({ length: 40 }, (_, i) => `2026-10-${String(i % 30 + 1).padStart(2, "0")}`), at("2026-12-09T20:00:00")).length <= PREPARE_DAYS, true);
});

test("补数:一天连着 3 次没备齐就先放下,第二天再试", async () => {
  const ctx = ctxOf();
  let viewRuns = 0;
  const deps = {
    page: (async () => ({})) as never, fetch: (async () => ({})) as never,
    view: (async () => { viewRuns++; return {}; }) as never,   // 永远不齐(不进仓)
    windowOpen: () => true, tradingDates: ["2026-12-08"],
    now: () => at("2026-12-09T20:00:00"),
  };
  for (let i = 0; i < MAX_DAY_ATTEMPTS + 2; i++) await prepareOnce(ctx, signal, deps);
  const perRound = dayTasks().filter((t) => t.kind === "view").length;
  assert.equal(viewRuns, perRound * MAX_DAY_ATTEMPTS);
  await prepareOnce(ctx, signal, { ...deps, now: () => at("2026-12-10T20:00:00") });
  assert.equal(viewRuns, perRound * (MAX_DAY_ATTEMPTS + 1), "换了一天重新计数");
  // 进了交易时段就停在半路
  let n = 0;
  await prepareDay(ctx, "2026-12-08", signal, { ...deps, windowOpen: () => ++n < 3 });
  assert.ok(n <= 3);
});

test("尽力版:后台补数算出的不齐结果先存一阵(往日 3 天),页面直接读;到期重算;后台补数自己不读尽力版", async () => {
  const ctx = ctxOf();
  const slow = { ...ctx, fetchTimeoutFloorMs: 120_000 };
  let clock = at("2026-12-09T20:00:00");
  let runs = 0;
  const view = archived("demo", async (_c, q) => ({ date: q.date, n: ++runs, gaps: ["更早的日子源站不给了"] }), { ok: noGaps }, () => clock);
  const q = { date: "2026-12-08" };
  await view(ctx, q, signal);
  assert.equal(readArchive(ctx, "demo", q), undefined, "页面请求现算的不齐结果:不存");
  await view(slow, q, signal);
  assert.equal(runs, 2);
  assert.equal((await view(ctx, q, signal) as { n: number }).n, 2, "页面读尽力版");
  assert.equal((await view(slow, q, signal) as { n: number }).n, 3, "后台补数不读尽力版,重算");
  clock = at("2026-12-11T21:00:00");
  assert.equal((await view(ctx, q, signal) as { n: number }).n, 3, "两天后还读尽力版");
  clock = at("2026-12-12T21:00:00");
  assert.equal((await view(ctx, q, signal) as { n: number }).n, 4, "过了 3 天:重算");
});

test("补数:尽力版还有效的日子算备过了,不反复重做", async () => {
  const ctx = ctxOf();
  let viewRuns = 0;
  const deps = {
    page: (async (c: ServiceContext, req: { query: string; day?: string; blockArgs?: Record<string, { date: string }> }) => {
      writeArchive(c, PAGE_ARCHIVE_IDS[req.query]!, { date: req.day ?? Object.values(req.blockArgs ?? {})[0]!.date }, {}, Date.now() + 3 * 24 * 3600_000); return {};
    }) as never,
    fetch: (async () => ({})) as never,
    view: (async (c: ServiceContext, id: string, q: Record<string, string>) => { viewRuns++; writeArchive(c, id, q, { date: q.date }, Date.now() + 3 * 24 * 3600_000); return {}; }) as never,
    windowOpen: () => true, tradingDates: ["2026-12-08"], now: () => at("2026-12-09T20:00:00"),
  };
  await prepareOnce(ctx, signal, deps);
  const perRound = dayTasks().filter((t) => t.kind === "view").length;
  assert.equal(viewRuns, perRound);
  await prepareOnce(ctx, signal, deps);
  assert.equal(viewRuns, perRound, "尽力版有效期内不再做");
  assert.equal(dayArchived(ctx, "2026-12-08"), false, "但不算齐");
});

test("补数时段:盘中、午休前后和收盘那一阵(15:00–15:45)都不补,收盘取数忙完再来", () => {
  for (const hm of ["10:00", "13:30", "15:00", "15:30", "15:44"]) assert.equal(prepareWindowOpen(hm), false, hm);
  for (const hm of ["08:00", "15:45", "20:00", "23:30"]) assert.equal(prepareWindowOpen(hm), true, hm);
});

test("补数子进程:真拉起来跑完退出;叫停就停", async () => {
  const ctx = ctxOf();
  // 参数不对:子进程自己退出(1),算没备齐
  assert.equal(await prepareDayInChild(ctx, "不是日期", signal), false);
  const ac = new AbortController();
  const run = prepareDayInChild(ctx, "2026-12-08", ac.signal);
  ac.abort();
  assert.equal(await run, false, "叫停:子进程被终止,算没备齐");
});
