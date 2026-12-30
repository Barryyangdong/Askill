import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register_tasks.ts";
import { calMaxAge, CAL_MAX_AGE_MS, eventCalendar, macroFromCache, type CalendarEvent } from "../src/finance/events.ts";
import { failureReason, followedCodes, prepareInChild, prepareStocks, stockPrepareOnce, stockSet, targetDay, MAX_ATTEMPTS } from "../src/finance/stock_prepare.ts";
import { inSession, lastSettle, settledMaxAge, freshEnough } from "../src/finance/shortline/settle_clock.ts";
import { readPrepareState, readStockCache, resetStockCacheMemory, writePrepareState, writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import { dossierKey, dossierUsable, resetDossierCache, stockMinute, stockShortline, withOwnAlerts } from "../src/finance/shortline/stock_dossier.ts";
import type { StockDossier, StockMinute } from "../src/finance/contract/stock.ts";
import { ledgerUpsert, type FetchResult, type ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const signal = new AbortController().signal;
/** 北京时间 → Date */
const bj = (s: string) => new Date(`${s}+08:00`);

function roots() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vra-stockprep-"));
  // 本机只有一个数据根:台账和个股缓存都在里面
  const market = path.join(base, "data"), user = market;
  fs.mkdirSync(market, { recursive: true });
  // python 指向 false:任何真取数都失败、不联网 —— 读到数就说明是从缓存来的
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot: market, python: "false", node: process.execPath };
  const shared = ctx;
  return { base, market, user, ctx, shared, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}

/** 某个目录下所有文件的文字(查隐私用) */
function sharedText(dir: string): string {
  let out = "";
  const walk = (d: string) => { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (n === "users") continue; if (fs.statSync(p).isDirectory()) walk(p); else out += `${p}\n${fs.readFileSync(p, "utf8")}\n`; } };
  walk(dir);
  return out;
}

test("收盘时钟:盘中只认很新的;盘后认最近一次收盘(15:05)之后取到的;周末认周五收盘后", () => {
  assert.equal(inSession(bj("2026-12-09T10:00:00")), true);
  assert.equal(inSession(bj("2026-12-09T15:06:00")), false);
  assert.equal(inSession(bj("2026-12-09T09:00:00")), false);
  assert.equal(inSession(bj("2026-12-12T10:00:00")), false, "周六");
  assert.equal(lastSettle(bj("2026-12-09T20:00:00")), bj("2026-12-09T15:05:00").getTime());
  assert.equal(lastSettle(bj("2026-12-10T08:00:00")), bj("2026-12-09T15:05:00").getTime(), "第二天开盘前");
  assert.equal(lastSettle(bj("2026-12-13T12:00:00")), bj("2026-12-11T15:05:00").getTime(), "周日认周五");
  assert.equal(settledMaxAge(bj("2026-12-09T10:00:00"), 60_000), 60_000);
  assert.equal(settledMaxAge(bj("2026-12-09T20:00:00"), 60_000), (5 * 60 - 5) * 60_000);
  assert.equal(freshEnough(bj("2026-12-09T15:30:00").getTime(), bj("2026-12-10T08:30:00"), 60_000), true);
  assert.equal(freshEnough(bj("2026-12-09T14:30:00").getTime(), bj("2026-12-10T08:30:00"), 60_000), false, "盘中取的到了盘后就旧了");
});

// ---------------------------------------------------------------- 档案、分时:缓存一份,自己的异动请求时并进去

const dossier = (over: Partial<StockDossier> = {}): StockDossier => ({
  symbol: "300308", name: "中际旭创", date: "2026-12-08", window: ["2026-12-08"], days: [], limit_up_count: 0, last_limit_up: null, streak: null,
  themes: [], theme_date: "2026-12-08", dragon: [], alerts: [{ date: "2026-12-08", ts: "10:00:00", kind: "封板", msg: "全市场", pct: 10 }],
  gaps: [], generated_at: "2026-12-08T10:00:00Z", sentence: "近 1 个交易日没有涨停", ...over,
});

test("dossierUsable:齐了且是那天涨停池定稿后算的一直能用;不齐的盘中 1 分钟、其余 10 分钟", () => {
  const d = { date: "2026-12-08" };
  const after = bj("2026-12-08T19:00:00").getTime();
  assert.equal(dossierUsable({ at: after, complete: true, value: d }, "2026-12-12", bj("2026-12-12T10:00:00"), "/x"), true);
  assert.equal(dossierUsable({ at: bj("2026-12-08T14:00:00").getTime(), complete: true, value: d }, "2026-12-09", bj("2026-12-09T20:00:00"), "/x"), false, "盘中算的不算定稿");
  // 收盘后、17:00 定稿前算的也不冻住:这段时间涨停池还会变,只按 10 分钟用
  const preFinal = bj("2026-12-08T15:30:00").getTime();
  assert.equal(dossierUsable({ at: preFinal, complete: true, value: d }, "2026-12-08", bj("2026-12-08T15:39:00"), "/x"), true);
  assert.equal(dossierUsable({ at: preFinal, complete: true, value: d }, "2026-12-09", bj("2026-12-09T10:00:00"), "/x"), false, "定稿前算的到第二天要重拼");
  assert.equal(dossierUsable({ at: bj("2026-12-08T17:03:00").getTime(), complete: true, value: d }, "2026-12-09", bj("2026-12-09T10:00:00"), "/x"), true);
  // 哪一天的涨停名单后来换过:一份档案带着近 20 天的涨停,换之前算的都要重拼
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-usable-")), redone = path.join(root, "shortline", "day-pools", "redone");
  const usable = () => dossierUsable({ at: after, complete: true, value: d }, "2026-12-12", bj("2026-12-12T10:00:00"), root);
  assert.equal(usable(), true);
  fs.mkdirSync(redone, { recursive: true });
  fs.writeFileSync(path.join(redone, "20261201"), "2026-12-11T12:00:00.000Z");
  assert.equal(usable(), false);
  fs.rmSync(root, { recursive: true, force: true });
  assert.equal(dossierUsable({ at: after, complete: false, value: d }, "2026-12-08", bj("2026-12-08T19:09:00"), "/x"), true);
  assert.equal(dossierUsable({ at: after, complete: false, value: d }, "2026-12-08", bj("2026-12-08T19:11:00"), "/x"), false);
  const today = { date: "2026-12-09" };
  assert.equal(dossierUsable({ at: bj("2026-12-09T10:00:00").getTime(), complete: true, value: today }, "2026-12-09", bj("2026-12-09T10:00:50"), "/x"), true);
  assert.equal(dossierUsable({ at: bj("2026-12-09T10:00:00").getTime(), complete: true, value: today }, "2026-12-09", bj("2026-12-09T10:01:10"), "/x"), false);
});

test("withOwnAlerts:并上自己的盯盘异动(只因持仓的不收),去重,新的在前;不动别的", () => {
  const pub = dossier();
  const out = withOwnAlerts(pub, [{ date: "2026-12-08", rows: [
    { ts: "10:00:00", code: "300308", kind: "封板", msg: "重复", sources: ["自选"] },
    { ts: "13:00:00", code: "300308", kind: "急拉", msg: "自选", sources: ["自选"] },
    { ts: "14:00:00", code: "300308", kind: "急跌", msg: "只因持仓", sources: ["持仓"] },
  ] }]);
  assert.deepEqual(out.alerts.map((a) => [a.ts, a.msg]), [["13:00:00", "自选"], ["10:00:00", "全市场"]]);
  assert.equal(out.sentence, pub.sentence);
  assert.equal(withOwnAlerts(pub, [{ date: "2026-12-08", rows: [] }]), pub);
});

test("全市场异动一天几千行:开一只票只解析提到它的那几行,别的票的不碰", async () => {
  const r = roots();
  try {
    resetDossierCache(); resetStockCacheMemory();
    const day = "2026-12-08", dir = path.join(r.market, "shortline", "market-alerts");
    fs.mkdirSync(dir, { recursive: true });
    const row = (ts: string, code: string, msg: string) => JSON.stringify({ ts, code, name: "某股", kind: "急拉", change_pct: 2.1, price: 10, pct: 3, msg, sources: ["全市场", "腾讯"] });
    const others = Array.from({ length: 5_000 }, (_, i) => row(`10:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`, String(600_000 + i % 900), "别的票"));
    // 第一行、中间、坏行、最后一行(没有换行收尾)都要对
    const lines = [row("09:31:00", "300308", "第一条"), ...others.slice(0, 2_500), row("10:30:00", "300308", "中间"), '{"ts":"11:00:00","code":"300308",坏了', ...others.slice(2_500), row("14:55:00", "300308", "最后一条")];
    fs.writeFileSync(path.join(dir, `${day}.jsonl`), lines.join("\n"));
    const real = JSON.parse; let foreign = 0;
    JSON.parse = ((text: string, ...rest: [never]) => { if (typeof text === "string" && text.includes("别的票")) foreign++; return real(text, ...rest); }) as typeof JSON.parse;
    try {
      const d = await stockShortline(r.ctx, { symbol: "300308", date: day }, signal, bj("2026-12-09T21:00:00"));
      assert.deepEqual(d.alerts.map((a) => [a.ts, a.msg]), [["14:55:00", "最后一条"], ["10:30:00", "中间"], ["09:31:00", "第一条"]]);
    } finally { JSON.parse = real; }
    assert.equal(foreign, 0);
  } finally { resetDossierCache(); r.done(); }
});

test("档案:缓存里有齐的那份就直接给,不去源站;自己的异动只在返回里,不写回缓存", async () => {
  const r = roots();
  try {
    resetDossierCache(); resetStockCacheMemory();
    writeStockCache(r.ctx, "dossier", dossierKey("300308", "2026-12-08"), { complete: true, dossier: dossier({ pools_at: { ladder: "2026-12-08T10:30:00.000Z" } }) }, bj("2026-12-08T19:00:00").getTime());
    fs.mkdirSync(path.join(r.user, "shortline", "alerts"), { recursive: true });
    fs.writeFileSync(path.join(r.user, "shortline", "alerts", "2026-12-08.jsonl"), JSON.stringify({ ts: "13:00:00", code: "300308", name: "中际旭创", kind: "急拉", msg: "我的自选", sources: ["自选"] }) + "\n");
    const got = await stockShortline(r.ctx, { symbol: "300308", date: "2026-12-08" }, signal, bj("2026-12-09T21:00:00"));
    assert.deepEqual(got.alerts.map((a) => a.msg), ["我的自选", "全市场"]);
    assert.equal(got.sentence, "近 1 个交易日没有涨停", "公共部分原样(源站取不到时会写成没取到)");
    assert.ok(!sharedText(path.join(r.market, "stock-cache")).includes("我的自选"), "自己的异动不写进个股缓存");
    // 旧键存下的不再读:席位对照表改之前的(旧分类)、按单个标签找题材的(键里没有 -lines)。重拼(这里取数必然失败,拼出来写明没取到)
    for (const key of ["300309-2026-12-08", dossierKey("300309", "2026-12-08").replace("-lines", "")]) {
      resetDossierCache(); resetStockCacheMemory();
      writeStockCache(r.ctx, "dossier", key, { complete: true, dossier: dossier({ symbol: "300309" }) }, bj("2026-12-08T19:00:00").getTime());
      const again = await stockShortline(r.ctx, { symbol: "300309", date: "2026-12-08" }, signal, bj("2026-12-09T21:00:00"));
      assert.notEqual(again.sentence, "近 1 个交易日没有涨停", key);
      assert.deepEqual(again.pools_at, { ladder: null }, "重拼的写明涨停池的时刻(没取到 = 不知道)");
    }
  } finally { resetDossierCache(); r.done(); }
});

test("分时:收盘后取到的存进缓存,盘后再打开直接读;盘中照旧现取", async () => {
  const r = roots();
  try {
    resetStockCacheMemory();
    const m: StockMinute = { symbol: "300308", source: "腾讯分时", date: "2026-12-09", prev_close: 100, points: [{ time: "09:30", price: 101, avg: 101, main_net: null }], gaps: [], fetched_at: bj("2026-12-09T15:20:00").toISOString() };
    writeStockCache(r.ctx, "minute", "300308", m, bj("2026-12-09T15:20:00").getTime());
    assert.deepEqual(await stockMinute(r.ctx, { symbol: "300308" }, signal, bj("2026-12-10T08:00:00")), m);
    const live = await stockMinute(r.ctx, { symbol: "300308" }, signal, bj("2026-12-10T10:00:00"));
    assert.equal(live.points.length, 0, "盘中不拿昨天的分时充数(这里取数必然失败)");
    assert.match(live.gaps[0] ?? "", /分时没取到/);
  } finally { r.done(); }
});

// ---------------------------------------------------------------- 事件日历

test("事件日历:公告类认最近一轮盘后预算之后取到的;宏观日历从缓存那份里挑", () => {
  const r = roots();
  try {
    resetStockCacheMemory();
    const now = bj("2026-12-10T11:00:00");
    assert.equal(calMaxAge(r.ctx, now), CAL_MAX_AGE_MS, "没跑过预算:6 小时");
    writePrepareState(r.ctx, { day: "2026-12-09", started_at: bj("2026-12-09T18:00:00").toISOString() });
    resetStockCacheMemory();
    assert.equal(calMaxAge(r.ctx, now), 17 * 3600_000);
    writePrepareState(r.ctx, { day: "2026-12-05", started_at: bj("2026-12-05T18:00:00").toISOString() });
    resetStockCacheMemory();
    assert.equal(calMaxAge(r.ctx, now), CAL_MAX_AGE_MS, "一天多以前的预算不算(后台停了)");

    const ev = (date: string): CalendarEvent => ({ date, kind: "macro", symbol: null, name: "美国", title: `数据 ${date}`, detail: [], source: "x", fetched_at: null, themes: [], major: false });
    writeStockCache(r.ctx, null, "macro", { from: "2026-12-09", to: "2027-03-09", events: [ev("2026-12-09"), ev("2026-12-11"), ev("2027-01-20")] }, bj("2026-12-09T18:30:00").getTime());
    writePrepareState(r.ctx, { day: "2026-12-09", started_at: bj("2026-12-09T18:00:00").toISOString() });
    resetStockCacheMemory();
    assert.deepEqual(macroFromCache(r.ctx, "2026-12-10", "2026-12-20", now)?.map((e) => e.date), ["2026-12-11"]);
    assert.equal(macroFromCache(r.ctx, "2026-12-10", "2027-04-01", now), null, "盖不住窗口");
    writePrepareState(r.ctx, { day: "2026-12-10", started_at: bj("2026-12-10T18:00:00").toISOString() });
    resetStockCacheMemory();
    assert.equal(macroFromCache(r.ctx, "2026-12-10", "2026-12-20", bj("2026-12-10T19:00:00")), null, "比最近一轮预算还旧");
  } finally { r.done(); }
});

test("事件日历:台账没写名字的先查缓存的名字表", async () => {
  const r = roots();
  try {
    resetStockCacheMemory();
    writeStockCache(r.ctx, null, "names", { "300308": "中际旭创" });
    await ledgerUpsert(r.ctx, { kind: "watch", record: { symbol: "300308", name: "" } });
    const out = await eventCalendar(r.ctx, { macro: "0" }, signal, bj("2026-12-10T11:00:00"));
    assert.deepEqual(out.symbols.map((s) => [s.symbol, s.name]), [["300308", "中际旭创"]]);
  } finally { r.done(); }
});

// ---------------------------------------------------------------- 盘后预算

test("targetDay:交易日 18:00 后备当天,09:00–18:00 不备,其余备最近一个已收盘的交易日", () => {
  const dates = ["2026-12-07", "2026-12-08", "2026-12-09"];
  assert.equal(targetDay("2026-12-09", "18:30", true, dates), "2026-12-09");
  assert.equal(targetDay("2026-12-09", "16:00", true, dates), null);
  assert.equal(targetDay("2026-12-09", "08:00", true, dates), "2026-12-08");
  assert.equal(targetDay("2026-12-12", "10:00", false, dates), "2026-12-09", "周六");
  assert.equal(targetDay("2026-12-14", "07:00", true, []), "2026-12-11", "没有日历按工作日");
});

test("股票集合:先持仓、自选,再涨停、龙虎榜;去重、只认沪深京股票、限量", () => {
  assert.deepEqual(stockSet(["600519", "300308"], ["300308", "000001", "abc"], ["688981", "600519"], 4), ["600519", "300308", "000001", "688981"]);
  assert.deepEqual(stockSet(["510300", "00700"], [], []), [], "ETF、港股不进档案预算");
});

test("自己的持仓和自选合成一个代码集合,持仓在前,只认沪深京股票", async () => {
  const r = roots();
  try {
    await ledgerUpsert(r.ctx, { kind: "watch", record: { symbol: "300308", name: "我的私房备注名" } });
    await ledgerUpsert(r.ctx, { kind: "watch", record: { symbol: "AAPL", name: "苹果" } });
    assert.deepEqual(await followedCodes([r.ctx]), ["300308"]);
  } finally { r.done(); }
});
test("prepareStocks:各部分按集合做;公告只查自己的 A 股股票;个股缓存里看不出关注了什么", async () => {
  const r = roots();
  try {
    resetStockCacheMemory();
    await ledgerUpsert(r.ctx, { kind: "watch", record: { symbol: "300308", name: "我的私房备注名" } });
    await ledgerUpsert(r.ctx, { kind: "watch", record: { symbol: "510300", name: "" } });
    const calls: string[] = [];
    const fetch = (async (_c: ServiceContext, req: { endpoint: string; symbol?: string; args?: Record<string, unknown> }) => {
      calls.push(`${req.endpoint}${req.symbol ? `:${req.symbol}` : ""}`);
      if (req.endpoint === "cn_shortline_board_ladder") return { envelope: { status: "ok", extra: { result: { date: "2026-12-09", ladder: { available: true, levels: [{ boards: 1, stocks: [{ code: "000001", name: "平安银行" }] }] } } } }, cached: false } as unknown as FetchResult;
      if (req.endpoint === "tx_quotes_batch") return { envelope: { status: "ok", evidence: [{ record_key: "sz300308", note: "中际旭创(sz300308)" }, { record_key: "sz000001", note: "平安银行(sz000001)" }] }, cached: false } as unknown as FetchResult;
      return { envelope: { status: "ok", evidence: [] }, cached: false } as unknown as FetchResult;
    }) as never;
    const charted: string[] = [], dossiers: string[] = [], minutes: string[][] = [], barred: string[][] = [], noticed: string[][] = [];
    const ok = await prepareStocks(r.shared, "2026-12-09", signal, {
      fetch, users: () => [r.ctx], pauseMs: 0, open: () => true, now: () => bj("2026-12-09T18:10:00"),
      dragon: async () => ({ date: "2026-12-09", rows: [{ symbol: "688981" }] as never, gaps: [] }),
      chart: (async (_c: ServiceContext, req: { six: string }) => { charted.push(req.six); return { ok: true, cached: false, result: {} }; }) as never,
      window: async () => ({ date: "2026-12-09", window: ["2026-12-09"], gaps: [] }),
      dossier: (async (_c: ServiceContext, s: string) => { dossiers.push(s); return {} as never; }) as never,
      minutes: async (_c, list) => { minutes.push(list); return list.length; },
      dayBars: async (_c, day, list) => { barred.push([day, ...list]); return list.length + 1; },
      dayNotices: async (_c, day, list) => { noticed.push([day, ...list]); return list.length; },
      macro: async () => ({ events: [] }),
      tactics: async () => undefined,
    });
    assert.equal(ok, true);
    assert.deepEqual(barred, [["2026-12-09", "sz000001"]], "题材日线只备当天涨停的(和上证),不跟自选走");
    assert.deepEqual(noticed, [["2026-12-09", "000001"]], "当日公告同样只备当天涨停的");
    assert.deepEqual(charted, ["300308", "000001", "688981"]);
    assert.deepEqual(dossiers, ["300308", "000001", "688981"]);
    assert.deepEqual(minutes, [["300308", "000001", "688981"]]);
    assert.deepEqual(calls.filter((c) => /next_disclosure|em_lockup_expiry|em_dividend_history/.test(c)).sort(),
      ["em_dividend_history:300308", "em_lockup_expiry:300308", "next_disclosure:300308"], "只查自己的 A 股股票(ETF、涨停股不查)");
    const state = readPrepareState(r.shared);
    assert.equal(state.day, "2026-12-09");
    assert.ok(state.finished_at);
    assert.deepEqual(state.counts, { stocks: 3, names: 2, minute: 3, kline: 3, daybars: 2, notices: 1, dossier: 3, events: 1, macro: 0 });
    const text = sharedText(path.join(r.market, "stock-cache"));
    assert.ok(!text.includes("我的私房备注名"), "台账里自己写的名字不进个股缓存");
    assert.ok(!JSON.stringify(state).includes("300308"), "进度文件里没有代码");
    assert.equal(readStockCache<Record<string, string>>(r.shared, null, "names")?.value["300308"], "中际旭创", "名字表是公开行情里的名字");
  } finally { r.done(); }
});

test("stockPrepareOnce:备过的不重备;一天最多试 3 次;盘中不备", async () => {
  const r = roots();
  try {
    resetStockCacheMemory();
    const runs: string[] = [];
    const run = async (day: string) => { runs.push(day); return false; };
    const base = { run, todayTrading: true, tradingDates: ["2026-12-08", "2026-12-09"] };
    await stockPrepareOnce(r.shared, signal, { ...base, now: () => bj("2026-12-09T11:00:00") });
    assert.deepEqual(runs, [], "盘中不备");
    for (let i = 0; i < MAX_ATTEMPTS + 1; i++) { resetStockCacheMemory(); await stockPrepareOnce(r.shared, signal, { ...base, now: () => bj("2026-12-09T19:00:00") }); }
    assert.deepEqual(runs, ["2026-12-09", "2026-12-09", "2026-12-09"], "试满 3 次就放下");
    writePrepareState(r.shared, { day: "2026-12-09", finished_at: "x" });
    resetStockCacheMemory();
    await stockPrepareOnce(r.shared, signal, { ...base, now: () => bj("2026-12-10T07:00:00") });
    assert.equal(runs.length, 3, "备好了就不再做(第二天开盘前也是备这一天)");
  } finally { r.done(); }
});

test("prepareStocks:进度文件记着做到哪一部分、堆用到多少;做完不留 step,带着上一次异常退出的记录", async () => {
  const r = roots();
  try {
    resetStockCacheMemory();
    const failure = { day: "2026-12-08", at: "2026-12-08T12:10:54.000Z", step: "kline", heap_mb: 251, limit_mb: 256, exit: "SIGABRT", reason: "堆满了(上限 256 MB)" };
    writePrepareState(r.shared, { day: "2026-12-08", failure });
    let heap = 40;
    const seen: { step?: string; heap_mb?: number }[] = [];
    const look = () => { resetStockCacheMemory(); const s = readPrepareState(r.shared); seen.push({ step: s.step, heap_mb: s.heap_mb }); };
    const fetch = (async () => ({ envelope: { status: "ok", evidence: [] }, cached: false })) as never;
    const ok = await prepareStocks(r.shared, "2026-12-09", signal, {
      fetch, users: () => [], pauseMs: 0, open: () => true, now: () => bj("2026-12-09T18:10:00"), heap: () => heap, heapEveryMs: 5,
      dragon: async () => ({ date: "2026-12-09", rows: [{ symbol: "688981" }, { symbol: "300308" }] as never, gaps: [] }),
      minutes: async (_c, list) => { look(); return list.length; },
      chart: (async () => {
        heap += 60;  // 一部分中间堆涨了不少:不等换部分,隔几毫秒就记下
        await new Promise((res) => setTimeout(res, 30));
        look();
        return { ok: true, cached: true, result: {} };
      }) as never,
      window: async () => ({ date: "2026-12-09", window: ["2026-12-09"], gaps: [] }),
      dossier: (async () => { heap = 70; look(); return {} as never; }) as never,
      macro: async () => ({ events: [] }),
      tactics: async () => undefined,
    });
    assert.equal(ok, true);
    assert.deepEqual(seen[0], { step: "minute", heap_mb: 40 });
    assert.deepEqual(seen.slice(1, 3).map((x) => x.step), ["kline", "kline"]);
    assert.deepEqual(seen.slice(1, 3).map((x) => x.heap_mb), [100, 160], "这一部分中间涨上去的也记下了");
    assert.deepEqual(seen.slice(3).map((x) => x.step), ["dossier", "dossier"]);
    assert.equal(seen[3]!.heap_mb, 160, "记的是最高值");
    resetStockCacheMemory();
    const state = readPrepareState(r.shared);
    assert.ok(state.finished_at);
    assert.equal(state.step, undefined, "做完了不留 step");
    assert.equal(state.heap_mb, 160, "整轮的最高值");
    assert.deepEqual(state.failure, failure, "上一次异常退出的记录照旧带着");
  } finally { r.done(); }
});

test("子进程异常退出的原因:堆满了、超时、被系统杀掉、出错(报错里的代码和用户目录打码)", () => {
  const exit = (o: Partial<{ code: number | null; signal: NodeJS.Signals | null; timedOut: boolean }>) => ({ code: null, signal: null, timedOut: false, ...o });
  const fatal = "<--- Last few GCs --->\nFATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n----- Native stack trace -----";
  assert.equal(failureReason(exit({ signal: "SIGABRT" }), fatal, 256), "堆满了(上限 256 MB)");
  assert.equal(failureReason(exit({ code: 2, timedOut: true }), "", 256), "超过 60 分钟还没做完,停掉了");
  assert.match(failureReason(exit({ signal: "SIGKILL" }), "", 256), /SIGKILL.*内存不够/);
  assert.equal(failureReason(exit({ signal: "SIGABRT" }), "", 256), "进程中止(SIGABRT)");
  const said = failureReason(exit({ code: 1 }), "随便一行\n[stock-prepare] 读 /Users/someone/Askill/.local/ledger 出错:300308 不认识\n", 256);
  assert.equal(said, "出错退出(退出码 1):读 ~/Askill/.local/ledger 出错:****** 不认识");
  assert.equal(failureReason(exit({ code: 1 }), "[stock-prepare] 读 /home/someone/x 出错\n", 256), "出错退出(退出码 1):读 ~/x 出错");
});

test("prepareInChild:子进程堆满了 / 被杀 / 出错,把原因、停在哪一部分、堆多大记进进度文件;后台自己在停时不记", async () => {
  const r = roots();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vra-stockprep-child-"));
  const script = (name: string, body: string) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
  // 像真的撞了堆上限:V8 先往 stderr 写这一行再中止(这里用退出码代替真中止,免得测试机留转储)
  const oom = script("oom.mjs", 'process.stderr.write("FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\\n"); process.exit(134);');
  const killed = script("killed.mjs", 'process.kill(process.pid, "SIGKILL");');
  const failed = script("failed.mjs", 'console.error("[stock-prepare] 出错了 300308"); process.exit(1);');
  const slow = script("slow.mjs", 'process.on("SIGTERM", () => process.exit(2)); setInterval(() => {}, 1000);');
  const done = script("done.mjs", "process.exit(0);");
  const at = () => bj("2026-12-09T20:10:54");
  try {
    const quiet = process.stderr.write;
    process.stderr.write = (() => true) as never;  // 子进程的报错照旧转到这里,测试里不打
    try {
      writePrepareState(r.shared, { day: "2026-12-09", started_at: "x", step: "kline", heap_mb: 250, attempts: { on: "2026-12-09", n: 1 } });
      assert.equal(await prepareInChild(r.shared, "2026-12-09", signal, { script: oom, now: at }), false);
      resetStockCacheMemory();
      let s = readPrepareState(r.shared);
      assert.deepEqual(s.failure, { day: "2026-12-09", at: at().toISOString(), step: "kline", heap_mb: 250, limit_mb: 256, exit: "134", reason: "堆满了(上限 256 MB)" });
      assert.deepEqual(s.attempts, { on: "2026-12-09", n: 1 }, "进度文件别的字段不动");
      assert.equal(s.step, "kline");

      // 子进程还没写进度(换了一天)就被杀:不带上一天的步骤
      assert.equal(await prepareInChild(r.shared, "2026-12-10", signal, { script: killed, heapMb: 128, now: at }), false);
      resetStockCacheMemory();
      s = readPrepareState(r.shared);
      assert.equal(s.failure?.exit, "SIGKILL");
      assert.equal(s.failure?.limit_mb, 128);
      assert.equal(s.failure?.step, undefined);
      assert.equal(s.failure?.heap_mb, undefined);

      assert.equal(await prepareInChild(r.shared, "2026-12-10", signal, { script: failed, now: at }), false);
      resetStockCacheMemory();
      assert.equal(readPrepareState(r.shared).failure?.reason, "出错退出(退出码 1):出错了 ******");
      assert.ok(!JSON.stringify(readPrepareState(r.shared)).includes("300308"), "进度文件里没有代码");

      // 后台进程自己在停(关掉、重启):子进程被叫停,不算出了问题
      writePrepareState(r.shared, { day: "2026-12-10" });
      const stopping = new AbortController();
      const going = prepareInChild(r.shared, "2026-12-10", stopping.signal, { script: slow, now: at });
      await new Promise((res) => setTimeout(res, 300));
      stopping.abort();
      assert.equal(await going, false);
      resetStockCacheMemory();
      assert.equal(readPrepareState(r.shared).failure, undefined);

      assert.equal(await prepareInChild(r.shared, "2026-12-10", signal, { script: done, now: at }), true);
      resetStockCacheMemory();
      assert.equal(readPrepareState(r.shared).failure, undefined, "正常做完不记");
    } finally { process.stderr.write = quiet; }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); r.done(); }
});

test("重活排队:复盘补数和股票预算的子进程不同时跑,前一个出错也不卡后面", async () => {
  const { inHeavySlot } = await import("../src/finance/heavy_slot.ts");
  const log: string[] = [];
  const job = (n: string, fail = false) => inHeavySlot(async () => { log.push(`${n}+`); await new Promise((r) => setTimeout(r, 5)); log.push(`${n}-`); if (fail) throw new Error(n); return n; });
  const out = await Promise.allSettled([job("a", true), job("b"), job("c")]);
  assert.deepEqual(log, ["a+", "a-", "b+", "b-", "c+", "c-"]);
  assert.deepEqual(out.map((o) => o.status), ["rejected", "fulfilled", "fulfilled"]);
});
