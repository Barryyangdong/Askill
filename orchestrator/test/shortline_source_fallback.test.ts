// 东财、腾讯先后候补：各源成败与冷却、按顺序试、题材名单的东财补充、本机题材日 K、盯盘资金流自动换源、点开题材 / 个股时分时日 K 的候补。
// 取数全用假的 fetch；东财 push2 的真实响应形状由 Python 侧夹具测试守着（.agents/skills/data-access/scripts/tests/test_em_boards.py）。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { test } from "node:test";

import "../src/finance/register.ts";
import type { ServiceContext } from "../src/service.ts";
import { marketQuotes, marketScanMeta, scanDeps, tickMarket, type MarketQuote } from "../src/finance/shortline/market_scan.ts";
import {
  COOLDOWN_MS, FIRST_COOLDOWN_MS, cooling, describeRecord, errorLogFile, flushSourceStatus, humanReason, noteAttempts, recordSource, resetSourceStatus, runChain, sourceRecords, statusFile, SourceStepError,
} from "../src/finance/shortline/source_fallback.ts";
import { setDrill } from "../src/finance/source_drill.ts";
import { noteSourceAttempts, sourceHourly } from "../src/source_health.ts";
import { applyEmMap, emMapFile, emSymbol, normName, readEmMap, refreshEmMap, resetEmMap, stripEm } from "../src/finance/shortline/theme_em_supplement.ts";
import { ownThemeKline, resetThemeKline, weightedDay } from "../src/finance/shortline/theme_kline.ts";
import { assembleUniverse, resetUniverse, type RankBoardRow, type Universe } from "../src/finance/shortline/theme_universe.ts";
import type { LadderDay, WatchBoardView } from "../src/finance/shortline/watch_board.ts";
import { DEFAULT_WATCH_CONFIG as CFG } from "../src/finance/shortline/watch_config.ts";
import { resetWatchEvents } from "../src/finance/shortline/watch_events.ts";
import { resetReplay } from "../src/finance/shortline/watch_replay.ts";
import { resetWatchThemes, settleWatchThemes, shortlineWatchThemes, watchDetail, type StockDetail, type ThemeDetail, type ThemesDeps, type WatchThemesView } from "../src/finance/shortline/watch_themes.ts";
import type { Phase } from "../src/finance/shortline/watch.ts";

const DAY = "2026-10-12", PREV = "2026-10-09", YMD = "20261012";
const signal = new AbortController().signal;
const tmpCtx = (): ServiceContext => ({ repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-fallback-")), python: "python3", node: process.execPath });
const clean = (ctx: ServiceContext) => { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); resetWatchThemes(); resetUniverse(); resetReplay(); resetWatchEvents(); resetSourceStatus(); resetEmMap(); resetThemeKline(); };
const at = (hms: string, day = DAY) => new Date(`${day}T${hms.length === 5 ? `${hms}:00` : hms}+08:00`);

// ---------------------------------------------------------------- 各源成败与冷却

test("各源成败：第一次失败先歇 1 分钟，成功清掉；落盘给别的进程看；一行字写明原因、冷却到几点、改用了谁", () => {
  const ctx = tmpCtx();
  try {
    const t0 = at("12:03").getTime();
    recordSource(ctx.dataRoot, "em_push2", "stock_flow", "broken", "HTTP 502", t0);
    assert.ok(cooling(ctx.dataRoot, "em_push2", "stock_flow", t0 + FIRST_COOLDOWN_MS - 1), "冷却中");
    assert.equal(cooling(ctx.dataRoot, "em_push2", "stock_flow", t0 + FIRST_COOLDOWN_MS + 1), null, "过了 1 分钟可以再试");
    assert.equal(cooling(ctx.dataRoot, "em_push2", "quotes", t0), null, "按接口分开记");
    const r = sourceRecords(ctx.dataRoot)[0]!;
    assert.equal(describeRecord(r, t0), "东财 push2 · 逐只主力净额：不可用，拒绝访问（HTTP 502）；12:03 起冷却到 12:04");
    // 另一个进程（清掉内存）照样读得到
    flushSourceStatus(ctx.dataRoot, t0);
    assert.ok(fs.existsSync(statusFile(ctx.dataRoot)));
    resetSourceStatus();
    assert.ok(cooling(ctx.dataRoot, "em_push2", "stock_flow", t0 + 1000), "从文件读回冷却");
    recordSource(ctx.dataRoot, "em_push2", "stock_flow", "ok", null, t0 + 2000);
    assert.equal(cooling(ctx.dataRoot, "em_push2", "stock_flow", t0 + 3000), null, "成功清掉冷却");
    assert.match(describeRecord(sourceRecords(ctx.dataRoot)[0]!, t0 + 3000), /东财 push2 · 逐只主力净额：可用（12:03 取到）/);
  } finally { clean(ctx); }
});

test("电脑的钟走快过、后来校准回来了：记着「将来」的那条不认，来源照常去取，新记的一条马上换上它", () => {
  const ctx = tmpCtx();
  try {
    const t0 = at("10:05").getTime(), fast = t0 + 23 * 3_600_000;
    recordSource(ctx.dataRoot, "em_push2ex", "limit_pools", "broken", "东财响应超时", fast);
    flushSourceStatus(ctx.dataRoot, fast);
    for (const again of [false, true]) {   // 还是那个进程（内存里也记着）、重启以后（只有文件）
      if (again) resetSourceStatus();
      assert.equal(cooling(ctx.dataRoot, "em_push2ex", "limit_pools", t0), null);
      assert.deepEqual(sourceRecords(ctx.dataRoot, t0), []);
    }
    const r = recordSource(ctx.dataRoot, "em_push2ex", "limit_pools", "broken", "东财响应超时", t0)!;
    assert.deepEqual([r.fails, r.cool_until], [1, new Date(t0 + FIRST_COOLDOWN_MS).toISOString()], "从头算：歇 1 分钟");
    flushSourceStatus(ctx.dataRoot, t0); resetSourceStatus();
    assert.deepEqual(sourceRecords(ctx.dataRoot, t0).map((x) => x.at), [new Date(t0).toISOString()], "文件里也换掉了");
    assert.ok(cooling(ctx.dataRoot, "em_push2ex", "limit_pools", t0 + 1000));
  } finally { clean(ctx); }
});

test("歇多久：第一次坏歇 1 分钟，歇完再试还坏歇 5 分钟；取到一次就从头算；内容不全不算坏过", () => {
  const ctx = tmpCtx();
  try {
    const t0 = at("09:30").getTime(), rest = (r: ReturnType<typeof recordSource>) => (Date.parse(r!.cool_until!) - Date.parse(r!.at)) / 60_000;
    const broke = (min: number) => recordSource(ctx.dataRoot, "em_push2ex", "limit_pools", "broken", "东财响应超时", t0 + min * 60_000);
    recordSource(ctx.dataRoot, "em_push2ex", "limit_pools", "incomplete", "少了 3 只", t0 - 60_000);
    assert.deepEqual([rest(broke(0)), rest(broke(1)), rest(broke(6)), rest(broke(40))], [1, 5, 5, 5]);
    recordSource(ctx.dataRoot, "em_push2ex", "limit_pools", "ok", null, t0 + 46 * 60_000);
    assert.equal(rest(broke(50)), 1);
  } finally { clean(ctx); }
});

test("一阵里一起断的几个请求只算一次（2026-12-28 开盘 13 秒里报来 3 次超时）：不多歇、按小时只记一次，歇完再坏才又算一次", () => {
  const ctx = tmpCtx();
  try {
    const hour = () => sourceHourly(ctx.dataRoot, { now: at("09:40") }).find((h) => h.source === "em_push2ex")!;
    const slow = [{ source: "em_push2ex", iface: "limit_pools", outcome: "broken", note: "东财响应超时" }, { source: "ths", iface: "limit_pools", outcome: "ok", note: "" }];
    for (const t of ["09:30:34", "09:30:44", "09:30:47"]) noteSourceAttempts(ctx.dataRoot, slow, at(t));
    const r = sourceRecords(ctx.dataRoot).find((x) => x.source === "em_push2ex")!;
    assert.deepEqual([r.fails, r.cool_until, r.fallback_to, hour().broken], [1, at("09:31:47").toISOString(), "ths", 1]);
    assert.equal(sourceHourly(ctx.dataRoot, { now: at("09:40") }).find((h) => h.source === "ths")!.ok, 3, "候补取到几次照记");
    noteSourceAttempts(ctx.dataRoot, slow, at("09:31:58"));
    assert.deepEqual([sourceRecords(ctx.dataRoot).find((x) => x.source === "em_push2ex")!.cool_until, hour().broken], [at("09:36:58").toISOString(), 2]);
    recordSource(ctx.dataRoot, "em_push2ex", "limit_pools", "broken", "东财响应超时", at("09:32:05").getTime());
    assert.equal(hour().broken, 2, "本机这边自己记的也一样");
  } finally { clean(ctx); }
});

test("源状态原因一律转成给人看的中文：Python 异常、HTTP 码、超时都不原样上页面；原始文本只进日志", () => {
  const cases: [string, string][] = [
    ["RuntimeError: push2delay.eastmoney.com HTTP 502;push2.eastmoney.com HTTP 502", "东财实时接口拒绝访问（HTTP 502，2 台主机都一样），多半是本机网络出口不在大陆"],
    ["RuntimeError: push2delay.eastmoney.com HTTP 502;push2.eastmoney.com ConnectionError: ('Connection aborted.', RemoteDisconnected('Remote end closed connection without response'))",
      "东财实时接口拒绝访问 / 连不上（HTTP 502，连接被对方断开），多半是本机网络出口不在大陆"],
    ["eastmoney ValueError: 东财序列一样都没取到:RuntimeError: push2his.eastmoney.com ConnectionError: ('Connection aborted.', RemoteDisconnected('Remote end closed", "东财历史行情接口连不上（连接被对方断开），多半是本机网络出口不在大陆"],
    ["取数进程超时(180 秒)已终止", "取数超过 180 秒被停止"],
    ["东财 push2：取数进程超时(180 秒)已终止；冷却到 13:21；东财数据页转发：RuntimeError: data.eastmoney.com HTTP 403", "东财 push2：取数超过 180 秒被停止；冷却到 13:21；东财数据页转发：东财数据页拒绝访问（HTTP 403），多半是本机网络出口不在大陆"],
    ["ReadTimeout: HTTPSConnectionPool(host='qt.gtimg.cn', port=443): Read timed out. (read timeout=10)", "腾讯行情接口响应超时"],
    ["KeyError: 'data'", "源站返回的数据读不出（多半是源站改了格式，原始报错在日志里）"],
    ["腾讯板块榜没取到", "腾讯板块榜没取到"],
    // 旧版本截短后存下的：主机名被截断、没有 HTTP 码，只留中文那半句
    ["eastmoney ValueError: 东财序列一样都没取到:RuntimeError: push2delay.eastmoney.co", "东财序列一样都没取到"],
    ["东财 push2：拒绝访问（HTTP 502）；东财数据页转发：连不上", "东财 push2：拒绝访问（HTTP 502）；东财数据页转发：连不上"],
  ];
  for (const [raw, want] of cases) {
    assert.equal(humanReason(raw), want, raw);
    assert.equal(humanReason(want), want, "已经转过的再转一次不变");
    assert.doesNotMatch(humanReason(raw)!, /Error|Exception|Remote|eastmoney\.com|gtimg/, "页面上不出英文异常和主机名");
  }
  assert.equal(humanReason(null), null);
  const ctx = tmpCtx();
  try {
    const raw = "RuntimeError: push2delay.eastmoney.com HTTP 502;push2.eastmoney.com HTTP 502";
    const rec = recordSource(ctx.dataRoot, "em_push2", "quotes", "broken", raw, at("13:28").getTime())!;
    assert.equal(rec.reason, "东财实时接口拒绝访问（HTTP 502，2 台主机都一样），多半是本机网络出口不在大陆");
    assert.equal(describeRecord(rec, at("13:28").getTime()), "东财 push2 · 全市场报价：不可用，东财实时接口拒绝访问（HTTP 502，2 台主机都一样），多半是本机网络出口不在大陆；13:28 起冷却到 13:29");
    flushSourceStatus(ctx.dataRoot, at("13:28").getTime());
    assert.doesNotMatch(fs.readFileSync(statusFile(ctx.dataRoot), "utf8"), /RuntimeError/, "状态文件里也是中文");
    assert.match(fs.readFileSync(errorLogFile(ctx.dataRoot), "utf8"), /em_push2\tquotes\tRuntimeError: push2delay\.eastmoney\.com HTTP 502/, "原始异常留在日志");
    // 旧版本写进状态文件的原始原因：读出来照样转
    assert.match(describeRecord({ ...rec, reason: raw }, at("13:29").getTime()), /不可用，东财实时接口拒绝访问/);
  } finally { clean(ctx); }
});

test("按顺序试：冷却中的跳过，一步失败换下一步，成功的记成功、失败的补上「已改用谁」；都不行时把每个源的原因连起来", async () => {
  const ctx = tmpCtx();
  try {
    let now = at("10:00").getTime();
    const calls: string[][] = [];
    const steps = (txOk: boolean, emOk: boolean) => [
      { sources: ["tencent" as const], run: async (a: string[]) => { calls.push(a); if (!txOk) throw new Error("HTTP 502"); return { data: "tx", used: "tencent" as const }; } },
      { sources: ["em_push2" as const, "em_relay" as const], run: async (a: string[]) => {
        calls.push(a);
        if (!emOk) throw new SourceStepError("东财没取到", { em_push2: "HTTP 502", em_relay: "连不上" });
        return { data: "em", used: "em_relay" as const, errors: a.includes("em_push2") ? { em_push2: "HTTP 502" } : {} };
      } },
    ];
    const r1 = await runChain(ctx.dataRoot, "minute", steps(false, true), () => now);
    assert.deepEqual([r1.data, r1.used, r1.tried.map((t) => `${t.source}:${t.state}`)], ["em", "em_relay", ["tencent:failed", "em_push2:failed", "em_relay:used"]]);
    assert.match(describeRecord(sourceRecords(ctx.dataRoot).find((x) => x.source === "tencent")!, now), /腾讯 · 分时：不可用，拒绝访问（HTTP 502）；10:00 起冷却到 10:01；已改用东财数据页转发/);
    // 半分钟后：腾讯和 push2 都在冷却，直接走转发
    now += 30_000; calls.length = 0;
    const r2 = await runChain(ctx.dataRoot, "minute", steps(true, true), () => now);
    assert.deepEqual([r2.used, calls, r2.tried.map((t) => `${t.source}:${t.state}`)], ["em_relay", [["em_relay"]], ["tencent:cooling", "em_push2:cooling", "em_relay:used"]]);
    // 冷却过了：腾讯好了就用腾讯
    now += COOLDOWN_MS; calls.length = 0;
    const r3 = await runChain(ctx.dataRoot, "minute", steps(true, true), () => now);
    assert.deepEqual([r3.used, calls], ["tencent", [["tencent"]]]);
    resetSourceStatus(); fs.rmSync(statusFile(ctx.dataRoot), { force: true });
    const r4 = await runChain(ctx.dataRoot, "minute", steps(false, false), () => now);
    assert.equal(r4.data, null);
    assert.equal(r4.reason, "腾讯：拒绝访问（HTTP 502）；东财 push2：拒绝访问（HTTP 502）；东财数据页转发：连不上");
  } finally { clean(ctx); }
});

test("四类结果：内容不全记失败、不进冷却；还没有、参数不对状态不变；每一次都按小时记进统计", () => {
  const ctx = tmpCtx();
  try {
    const t0 = at("10:00").getTime();
    recordSource(ctx.dataRoot, "tencent", "quotes", "ok", null, t0);
    const inc = recordSource(ctx.dataRoot, "em_push2", "quotes", "incomplete", "缺 12 只", t0)!;
    assert.deepEqual([inc.ok, inc.fault, inc.cool_until, inc.fails], [false, "incomplete", null, 1]);
    assert.equal(cooling(ctx.dataRoot, "em_push2", "quotes", t0 + 1000), null, "内容不全不进冷却：来源是通的");
    assert.equal(describeRecord(inc, t0), "东财 push2 · 全市场报价：内容不全，缺 12 只（10:00 那次）");
    const before = sourceRecords(ctx.dataRoot).find((r) => r.source === "tencent")!;
    assert.deepEqual(recordSource(ctx.dataRoot, "tencent", "quotes", "not_available", "还没开盘", t0 + 1000), before, "还没有：状态不变");
    assert.deepEqual(recordSource(ctx.dataRoot, "tencent", "quotes", "bad_params", "代码不对", t0 + 2000), before, "参数不对：状态不变");
    assert.equal(recordSource(ctx.dataRoot, "sina", "quotes", "not_available", null, t0), null, "从没记过的还是没有");
    const hours = sourceHourly(ctx.dataRoot, { now: new Date(t0) });
    assert.deepEqual(hours.map((h) => [h.hour, h.source, h.iface, h.ok, h.incomplete, h.not_available, h.bad_params]),
      [["2026-10-12 10", "em_push2", "quotes", 0, 1, 0, 0], ["2026-10-12 10", "sina", "quotes", 0, 0, 1, 0], ["2026-10-12 10", "tencent", "quotes", 1, 0, 1, 1]]);
  } finally { clean(ctx); }
});

test("取数层报来的来源尝试：坏了的进冷却、内容不全的不进；后面取到的补上「已改用谁」；冷却中、演练关掉的没去取、状态不变；编号不认识的不记", () => {
  const ctx = tmpCtx();
  try {
    noteAttempts(ctx.dataRoot, [
      { source: "em_push2", iface: "limit_pools", outcome: "broken", note: "HTTP 502" },
      { source: "ths", iface: "limit_pools", outcome: "incomplete", note: "名单少了 3 只" },
      { source: "em_push2ex", iface: "limit_pools", outcome: "ok", note: "" },
      { source: "somewhere", iface: "limit_pools", outcome: "broken", note: "x" },
      { source: "tencent", iface: "quotes", outcome: "cooling", note: "" },
      { source: "sina", iface: "quotes", outcome: "not_available", note: "" },
    ], at("10:30"));
    const recs = new Map(sourceRecords(ctx.dataRoot).map((r) => [`${r.source}|${r.iface}`, r]));
    assert.deepEqual([...recs.keys()].sort(), ["em_push2ex|limit_pools", "em_push2|limit_pools", "ths|limit_pools"]);
    const em = recs.get("em_push2|limit_pools")!, ths = recs.get("ths|limit_pools")!;
    assert.ok(em.cool_until, "坏了：进冷却");
    assert.equal(ths.cool_until, null, "内容不全：不进冷却");
    assert.deepEqual([em.fallback_to, ths.fallback_to], ["em_push2ex", "em_push2ex"]);
    assert.equal(describeRecord(em, at("10:30").getTime()), "东财 push2 · 涨停 / 炸板 / 跌停池：不可用，拒绝访问（HTTP 502）；10:30 起冷却到 10:31；已改用东财涨停池接口");
    // 演练关掉的(disabled)没去取：状态不变；后面同花顺取到了
    noteAttempts(ctx.dataRoot, [{ source: "em_push2ex", iface: "limit_pools", outcome: "disabled", note: "演练中：东财已临时关掉（到 11:00）" }, { source: "ths", iface: "limit_pools", outcome: "ok", note: "" }], at("10:32"));
    const after = new Map(sourceRecords(ctx.dataRoot).map((r) => [`${r.source}|${r.iface}`, r]));
    assert.equal(after.get("em_push2ex|limit_pools")!.ok, true);
    assert.equal(after.get("ths|limit_pools")!.ok, true);
  } finally { clean(ctx); }
});

test("演练关掉的来源：当作暂时不可用、不去请求，原因写「演练中」；演练造成的失败不记；东财几个编号一起关；到点自动恢复", async () => {
  const ctx = tmpCtx();
  try {
    const t0 = at("14:00").getTime();
    setDrill(ctx.dataRoot, "tencent", 30 * 60_000, t0);
    const c = cooling(ctx.dataRoot, "tencent", "minute", t0 + 1000)!;
    assert.equal(c.drill, true);
    assert.equal(c.reason, "演练中：腾讯已临时关掉（到 14:30）");
    assert.equal(cooling(ctx.dataRoot, "em_push2", "minute", t0 + 1000), null, "别的来源照常");
    const calls: string[] = [];
    const r = await runChain(ctx.dataRoot, "minute", [
      { sources: ["tencent"], run: async () => { calls.push("tencent"); return { data: "tx", used: "tencent" as const }; } },
      { sources: ["em_push2"], run: async () => { calls.push("em_push2"); return { data: "em", used: "em_push2" as const }; } },
    ], () => t0 + 2000);
    assert.deepEqual([r.data, r.used, calls, r.tried.map((t) => `${t.source}:${t.state}:${t.reason ?? ""}`)],
      ["em", "em_push2", ["em_push2"], ["tencent:cooling:演练中：腾讯已临时关掉（到 14:30）", "em_push2:used:"]]);
    assert.equal(sourceRecords(ctx.dataRoot).some((x) => x.source === "tencent"), false, "演练关掉的不记成失败");
    // 取数层报回来的演练失败(原因带「演练中」)也不记
    recordSource(ctx.dataRoot, "sina", "quotes", "broken", "演练中：新浪已临时关掉（到 14:30）", t0);
    assert.equal(sourceRecords(ctx.dataRoot).some((x) => x.source === "sina"), false);
    setDrill(ctx.dataRoot, "eastmoney", 10 * 60_000, t0);
    for (const s of ["em_push2", "em_relay", "em_push2ex", "em_search"] as const) assert.equal(cooling(ctx.dataRoot, s, "quotes", t0 + 1000)?.drill, true, s);
    assert.equal(cooling(ctx.dataRoot, "local", "quotes", t0 + 1000), null, "本机聚合不属于任何来源");
    assert.equal(cooling(ctx.dataRoot, "tencent", "minute", t0 + 30 * 60_000 + 1), null, "到点自动恢复");
  } finally { clean(ctx); }
});

test("全市场报价：演练关掉腾讯时不去问腾讯，整份由东财 push2 候补补齐（不用再问新浪）；腾讯不记失败", async () => {
  const ctx = tmpCtx();
  const real = scanDeps.fetch;
  try {
    setDrill(ctx.dataRoot, "tencent", 30 * 60_000);
    const syms = Array.from({ length: 1000 }, (_, i) => `sh${600000 + i}`);
    const calls: string[] = [];
    scanDeps.fetch = (async (_c: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
      calls.push(req.endpoint);
      if (req.endpoint === "fetch_trade_calendar") return { envelope: { status: "failed", errors: [] } };
      if (req.endpoint === "cn_market_inventory") {
        const page = Number(req.args?.page);
        return { envelope: { status: "ok", extra: { result: { total: 1000, stocks: syms.slice((page - 1) * 100, page * 100).map((symbol) => ({ symbol, name: `名${symbol.slice(-3)}` })) } } } };
      }
      if (req.endpoint === "em_quotes_batch") {
        const codes = req.args?.codes as string[];
        return { envelope: { status: "ok", evidence: codes.flatMap((c) => [{ record_key: c, field: "price", value: 10 }, { record_key: c, field: "last_close", value: 9.5 }, { record_key: c, field: "quote_time", value: "20261012100000" }]) } };
      }
      throw new Error(`不该问 ${req.endpoint}`);
    }) as unknown as typeof scanDeps.fetch;
    await tickMarket(ctx, signal, true);
    const qs = marketQuotes(ctx);
    assert.equal(qs.length, 1000);
    assert.ok(qs.every((q) => q.price === 10 && q.source === "东财"), "全部由东财补齐");
    assert.equal(calls.includes("cn_market_quotes"), false, "腾讯一次都没问");
    assert.equal(calls.includes("cn_market_quotes_backup"), false, "东财补齐了，新浪不用问");
    const recs = sourceRecords(ctx.dataRoot);
    assert.equal(recs.some((r) => r.source === "tencent"), false, "腾讯不记失败");
    assert.equal(recs.find((r) => r.source === "em_push2" && r.iface === "quotes")?.ok, true);
    assert.equal(marketScanMeta(ctx).error, null);
  } finally { scanDeps.fetch = real; clean(ctx); }
});

// ---------------------------------------------------------------- 题材名单的东财补充

const HOT = "pt02GN0001", COLD = "pt02GN0002", L1A = "pt01801001", L1B = "pt01801002";
const board = (code: string, name: string, kind: RankBoardRow["kind"], net = 0): RankBoardRow =>
  ({ code, name, kind, pct: 1, speed_pct: 0, amount_wan: 5000, float_cap_yi: 100, total_cap_yi: 200, main_net_wan: net, main_in_wan: Math.max(net, 0) + 10, main_out_wan: Math.max(-net, 0) + 10, up: 3, members: 5, leader: null });
const BOARDS = [board(L1A, "甲行业", "industry1", 50), board(L1B, "乙行业", "industry1", -20), board(HOT, "热题材", "concept", 300), board(COLD, "冷题材", "concept", -150)];
const mem = (symbol: string) => ({ symbol, name: `名${symbol.slice(-2)}`, price: 10, pct: 0, float_cap_yi: 10, total_cap_yi: 20, amount_wan: 0 });
const MEMBERS: Record<string, string[]> = {
  [L1A]: ["sz000001", "sz000002", "sz000003", "sz000004", "sz000005", "bj830001"], [L1B]: ["sh600001", "sh600002", "sh600003", "sh600004"],
  [HOT]: ["sz000001", "sz000002", "sz000003", "sz000004", "sh600001"], [COLD]: ["sh600001", "sh600002", "sh600003", "sh600004", "sz000005"],
};
const universe = (date = PREV): Universe => assembleUniverse(date, `${date}T08:00:00.000Z`, BOARDS, new Map(Object.entries(MEMBERS).map(([c, xs]) => [c, xs.map(mem)])), new Map(), CFG.universe);
const env = (result: unknown) => ({ envelope: { status: "ok", extra: { result } } });
const fail = (why: string) => ({ envelope: { status: "failed", errors: [{ error: why }] } });
const emRow = (code: string, name: string, kind: string, members_est: number | null) => ({ code, name, kind, pct: 1, main_net_yuan: 1e8, members_est });
const m6 = (sym: string) => ({ code: sym.slice(2), mkt: sym.startsWith("sh") ? 1 : 0, name: sym, main_net_yuan: 1e6 });
type F = NonNullable<ThemesDeps["fetch"]>;
const fetchOf = (h: (endpoint: string, args: Record<string, unknown>) => unknown, calls: string[] = []): F =>
  (async (_c: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => { calls.push(req.endpoint); return h(req.endpoint, req.args ?? {}); }) as unknown as F;

const EM_BOARDS: Record<string, unknown[]> = {
  concept: [emRow("BK0001", "热题材概念", "concept", 12), emRow("BK0002", "新题材", "concept", 6), emRow("BK0003", "一季报预增", "concept", 50), emRow("BK0004", "冷题材Ⅱ", "concept", 5)],
  industry1: [emRow("BK0010", "甲行业", "industry1", null)], industry2: [],
};
const EM_MEMBERS: Record<string, string[]> = {
  BK0001: ["sz000001", "sz000002", "sz000003", "sz000004", "sh600001", "sz000005", "sh600002", "sh699999"],
  BK0002: ["sh600002", "sh600003", "sh600004", "sz000005", "sz000004", "bj830001"],
};
const emFetch = (calls: string[] = [], down = false) => fetchOf((endpoint, args) => {
  if (down) return env({ boards: [], route: null, route_errors: { push2: "HTTP 502", relay: "连不上" } });
  if (endpoint === "em_board_list") return env({ board_type: args.board_type, boards: EM_BOARDS[args.board_type as string], source_time: `${YMD}150000`, route: "relay", route_errors: { push2: "HTTP 502" } });
  if (endpoint === "em_board_members") return env({ boards: (args.codes as string[]).map((code) => ({ code, members: (EM_MEMBERS[code] ?? []).map(m6) })), route: "relay", route_errors: { push2: "HTTP 502" } });
  return fail("测试里没有这个端点");
}, calls);

test("东财板块榜、成分先走数据页转发、再走 push2（网站版服务器上 push2 的列表接口几乎全被断开，2026-12-15 线上逐个试过）", async () => {
  const ctx = tmpCtx();
  try {
    const routes: [string, unknown][] = [];
    const inner = emFetch();
    const fetch = (async (c: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
      routes.push([req.endpoint, req.args?.routes]);
      return (inner as unknown as (c: ServiceContext, r: typeof req) => Promise<unknown>)(c, req);
    }) as unknown as F;
    await refreshEmMap(ctx, universe(), signal, { fetch, now: () => at("15:30") });
    assert.ok(routes.some(([e]) => e === "em_board_list") && routes.some(([e]) => e === "em_board_members"));
    assert.deepEqual(routes[0], ["em_board_list", ["relay", "push2"]], "先转发、后 push2");
    // 这份假数据里 push2 报了 502：之后 push2 冷却，只走转发
    for (const [endpoint, r] of routes.slice(1)) assert.deepEqual(r, ["relay"], `${endpoint}：push2 冷却中只走转发`);
  } finally { clean(ctx); }
});

test("东财代码换成带前缀的：按东财市场号和名单里有没有，不按代码首位猜", () => {
  const has = (s: string) => ["sh600001", "sz000001", "bj830001"].includes(s);
  assert.deepEqual([emSymbol("600001", 1, has), emSymbol("000001", 0, has), emSymbol("830001", 0, has), emSymbol("600001", 0, has), emSymbol("12345", 1, has), emSymbol("000001", null, has)],
    ["sh600001", "sz000001", "bj830001", null, null, null]);
  assert.deepEqual(["热题材概念", "冷题材Ⅱ", "AI（人工智能）板块"].map(normName), ["热题材", "冷题材", "ai(人工智能)"]);
});

test("题材名单的东财补充：同名映射、成分明显缺漏的补成分、东财独有的概念补成二级题材（代码 = BK）；黑名单过滤；合并幂等；东财取不到沿用上一份", async () => {
  const ctx = tmpCtx();
  try {
    const u = universe();
    const calls: string[] = [];
    const m = await refreshEmMap(ctx, u, signal, { fetch: emFetch(calls), now: () => at("15:30") });
    assert.deepEqual([m.date, m.route, m.error], [DAY, "em_relay", null]);
    assert.deepEqual(m.map, { [HOT]: { em_code: "BK0001", em_name: "热题材概念" }, [COLD]: { em_code: "BK0004", em_name: "冷题材Ⅱ" }, [L1A]: { em_code: "BK0010", em_name: "甲行业" } });
    assert.deepEqual(m.patched[HOT]!.added, ["sz000005", "sh600002"], "腾讯 5 只不到东财估计 12 只的六成、且全在东财里：补东财多出的、名单里有的票（sh699999 不在名单，不补）");
    assert.equal(m.patched[COLD], undefined, "冷题材东财只有 5 只，不缺");
    assert.deepEqual(Object.keys(m.extra), ["BK0002"]);
    assert.deepEqual(m.extra.BK0002!.members, ["sh600002", "sh600003", "sh600004", "sz000005", "sz000004", "bj830001"]);
    assert.match(m.dropped.find((d) => d.code === "BK0003")!.why, /名字含「(?:一)?季报」/);
    assert.deepEqual(calls.filter((c) => c === "em_board_members").length, 1, "要取成分的一批取完");
    assert.deepEqual(["15:30:59", "15:31"].map((t) => !!cooling(ctx.dataRoot, "em_push2", "em_boards", at(t).getTime())), [true, false], "push2 没取到：从那一刻起歇 1 分钟");

    const merged = applyEmMap(u, m, CFG.universe);
    const hot = merged.themes.find((t) => t.code === HOT)!;
    assert.deepEqual([hot.members.length, hot.em_added], [7, ["sz000005", "sh600002"]]);
    const extra = merged.themes.find((t) => t.code === "BK0002")!;
    assert.deepEqual([extra.origin, extra.level, extra.kind, extra.name], ["eastmoney", 2, "concept", "新题材"]);
    assert.deepEqual([merged.counts.concept, merged.counts.em_concept], [3, 1]);
    assert.ok(merged.excluded.some((x) => x.code === "BK0003" && /东财概念/.test(x.why)), "滤掉的东财概念写进 excluded");
    assert.match(String((merged.sources!.eastmoney as { note: string }).note), /东财成分是 2026-10-12 取的/);
    assert.deepEqual(applyEmMap(merged, m, CFG.universe), merged, "幂等：再合一次一样");
    assert.deepEqual(stripEm(merged).themes, u.themes, "去掉东财的部分回到腾讯那一份");
    for (const t of u.themes) assert.ok(merged.themes.some((x) => x.code === t.code && x.name === t.name), "题材代码、名字不变");

    // 第二天东财取不到：映射表沿用，记下错误；名单照上一份合并，不少题材
    const m2 = await refreshEmMap(ctx, u, signal, { fetch: emFetch([], true), now: () => at("15:30", "2026-10-13") });
    assert.match(m2.error!, /东财板块榜（concept）没取到/);
    assert.deepEqual([Object.keys(m2.extra), m2.date], [["BK0002"], DAY]);
    assert.deepEqual(readEmMap(ctx.dataRoot).extra, m.extra, "文件里还是上一份");
    const merged2 = applyEmMap(u, m2, CFG.universe);
    assert.ok(merged2.themes.some((t) => t.code === "BK0002"));
    assert.match(String((merged2.sources!.eastmoney as { note: string }).note), /最近一次没取到/);
    // 腾讯后来有了同名概念：东财那个退下
    const u3 = assembleUniverse(DAY, `${DAY}T08:00:00.000Z`, [...BOARDS, board("pt02GN0003", "新题材", "concept")], new Map(Object.entries({ ...MEMBERS, pt02GN0003: ["sh600002", "sh600003", "sh600004", "sz000005"] }).map(([c, xs]) => [c, xs.map(mem)])), new Map(), CFG.universe);
    const merged3 = applyEmMap(u3, m, CFG.universe);
    assert.equal(merged3.themes.filter((t) => t.name === "新题材").length, 1);
    assert.equal(merged3.themes.find((t) => t.name === "新题材")!.code, "pt02GN0003", "用腾讯的");
    assert.ok(fs.existsSync(emMapFile(ctx.dataRoot)));
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 本机题材日 K

function writePanel(dataRoot: string, date: string, rows: [string, string, number, number, number, number, number, number][]) {
  const dir = path.join(dataRoot, "tactics", "panel", date.slice(0, 4));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${date}.json.gz`), zlib.gzipSync(JSON.stringify({ date, cols: ["code", "mkt", "pc", "o", "h", "l", "c", "fs", "halt", "amt"], rows: rows.map((r) => [...r, false, 100]) })));
}

test("本机题材日 K：成分股昨收流通市值加权，从 1000 点连乘；能算的成分不到一半那天断开；今天按此刻报价补一根", () => {
  const ctx = tmpCtx();
  try {
    // A 流通 100 万股、B 流通 300 万股，昨收都是 10；C 不在面板里
    writePanel(ctx.dataRoot, "2026-10-07", [["000001", "sz", 10, 10, 11, 10, 11, 100], ["000002", "sz", 10, 10, 10, 9, 9, 300]]);
    writePanel(ctx.dataRoot, "2026-10-08", [["000001", "sz", 11, 11, 11, 11, 11, 100], ["000002", "sz", 0, 9, 9, 9, 9, 300]]);
    writePanel(ctx.dataRoot, PREV, [["000001", "sz", 11, 11, 12.1, 11, 12.1, 100], ["000002", "sz", 9, 9, 9.9, 9, 9.9, 300]]);
    const members = ["sz000001", "sz000002", "sz000003"];
    const k = ownThemeKline(ctx.dataRoot, members, DAY, 120, null)!;
    // 10-07：(1000×0.1 + 3000×(−0.1)) / 4000 = −5% → 950；10-08 B 没有昨收，3 只里只有 1 只能算（不到一半）不出；10-09 两只都 +10% → 1045
    assert.deepEqual(k.bars.map((b) => [b.date, b.open, b.high, b.low, b.close]), [["2026-10-07", 1000, 1025, 925, 950], [PREV, 950, 1045, 950, 1045]]);
    assert.deepEqual([k.today_live, k.covered_min], [false, 0.67]);
    const quote = (symbol: string, price: number, last_close: number, float_cap: number): MarketQuote => ({ symbol, name: symbol, price, pct: null, open: last_close, last_close, high: price, low: last_close, amount: 1, limit_up: null, limit_down: null, float_cap, volume: 1, quote_time: `${YMD}103000`, source: "腾讯" });
    const live = ownThemeKline(ctx.dataRoot, members, DAY, 120, { date: DAY, quotes: new Map([["sz000001", quote("sz000001", 12.1 * 1.02, 12.1, 12.1 * 100 * 1.02)], ["sz000002", quote("sz000002", 9.9 * 1.02, 9.9, 9.9 * 300 * 1.02)]]) })!;
    assert.deepEqual([live.today_live, live.bars.at(-1)!.date, live.bars.at(-1)!.close], [true, DAY, 1065.9], "今天 +2%");
    assert.equal(ownThemeKline(fs.mkdtempSync(path.join(os.tmpdir(), "vra-nopanel-")), members, DAY, 120, null), null, "没有回测面板：算不出，返回 null");
    assert.equal(weightedDay([{ pc: null, o: 1, h: 1, l: 1, c: 1, w: 1, amount: null }]), null);
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 盯盘：资金流自动换源

const q = (symbol: string, pct: number): MarketQuote => {
  const price = Math.round(10 * (1 + pct / 100) * 100) / 100;
  return { symbol, name: `名${symbol.slice(-2)}`, price, pct, open: 10, last_close: 10, high: Math.max(price, 10), low: Math.min(price, 10), amount: 1000, limit_up: 11, limit_down: 9, float_cap: 10,
    volume: 10_000_000 / (price * 100), quote_time: `${YMD}103000`, source: "腾讯" };
};
const FILLER = Array.from({ length: 1100 }, (_, i) => q(`sz1${String(i).padStart(5, "0")}`, i % 2 ? 1 : -1));
const THEMED = [q("sz000001", 10), q("sz000002", 10), q("sz000003", 10), q("sz000004", -2), q("sz000005", -1), q("sh600001", -3), q("sh600002", -4), q("sh600003", -1), q("sh600004", -2), q("bj830001", 1)];
const blockOf = <T>(data: T | null) => ({ data, reason: data === null ? "没有" : null, as_of: null, stale: false });
const boardView = (hms: string, phase: Phase) => async (): Promise<WatchBoardView> => ({
  date: DAY, clock: `${hms}:00`, phase, trading_day: true, quote_day: DAY, session: true, poll_ms: 5000, updating: false,
  breadth: blockOf(null), themes: blockOf(null), ranks: blockOf(null), vane: blockOf(null), source: "测试" });
const LADDER: LadderDay = { date: DAY, prev_date: PREV, settled: false, total: 0, covered: 0, note: "", reasonOk: true, levels: [] };

/** 东财逐只主力净额：转发那条路取到（push2 502），形状和 em_stock_flow 的返回一致 */
const EM_FLOW = { rows: [
  { code: "000001", mkt: 0, name: "名01", main_net_yuan: 2e8 }, { code: "000002", mkt: 0, name: "名02", main_net_yuan: 1e8 }, { code: "000003", mkt: 0, name: "名03", main_net_yuan: 5e7 },
  { code: "000004", mkt: 0, name: "名04", main_net_yuan: -2e7 }, { code: "600001", mkt: 1, name: "名01", main_net_yuan: -1e8 }, { code: "600002", mkt: 1, name: "名02", main_net_yuan: -3e8 },
  { code: "600003", mkt: 1, name: "名03", main_net_yuan: -1e7 }, { code: "000005", mkt: 0, name: "名05", main_net_yuan: null },
], source_time: `${YMD}103000`, expected: 5663, route: "relay", route_errors: { push2: "HTTP 502" } };

function flowDeps(state: { tx: "ok" | "down"; em: "ok" | "down" }, now: { ms: number }, calls: string[]): ThemesDeps {
  return {
    fetch: fetchOf((endpoint) => {
      if (endpoint === "tx_board_rank") return state.tx === "ok" ? env({ boards: BOARDS, source_time: `${YMD}103000`, totals: {}, got: {} }) : fail("HTTP 502");
      if (endpoint === "em_stock_flow") return state.em === "ok" ? env(EM_FLOW) : env({ rows: [], route: null, route_errors: { push2: "HTTP 502", relay: "连不上" } });
      if (endpoint === "tx_board_series") return state.tx === "ok" ? env({ boards: [] }) : fail("HTTP 502");
      return fail("测试里没有这个端点");
    }, calls),
    clock: () => new Date(now.ms), scan: () => ({ quotes: [...THEMED, ...FILLER], day: DAY, completed_at: `${DAY}T02:30:00.000Z`, expected: 1110 }),
    board: boardView("10:31", "morning"), ladders: () => ({ today: LADDER, get: () => null }), history: () => [], owner: () => true, universe: () => universe(), pool: () => null,
  };
}
async function poll(ctx: ServiceContext, d: ThemesDeps, opts: Parameters<typeof shortlineWatchThemes>[2] = { parts: ["flow"] }): Promise<WatchThemesView> {
  for (let i = 0; i < 2; i++) { await shortlineWatchThemes(ctx, true, opts, signal, d); await settleWatchThemes(ctx); }
  return shortlineWatchThemes(ctx, true, opts, signal, d);
}

test("资金流自动换源：腾讯取不到换东财（本机按题材汇总逐只净额，写明走的哪条路、覆盖多少）；腾讯冷却完恢复就换回腾讯，记下几点换的", async () => {
  const ctx = tmpCtx();
  try {
    const state = { tx: "down" as "ok" | "down", em: "ok" as "ok" | "down" };
    const now = { ms: at("10:31").getTime() };
    const calls: string[] = [];
    const d = flowDeps(state, now, calls);
    const v1 = await poll(ctx, d);
    const f1 = v1.flow!.data!;
    assert.deepEqual([f1.source, f1.requested, f1.route], ["eastmoney", "auto", "东财数据页转发"]);
    assert.deepEqual(f1.net_in.map((r) => [r.name, r.net_yuan, r.covered, r.members]), [["热题材", 2.3e8, 5, 5]], "热题材 = 2 + 1 + 0.5 − 0.2 − 1 亿");
    assert.deepEqual(f1.net_out.map((r) => [r.name, r.net_yuan, r.covered, r.members]), [["冷题材", -4.1e8, 3, 5]], "冷题材 = −1 − 3 − 0.1 亿；sh600004 东财没给、sz000005 净额是空：不当 0，记在覆盖里");
    assert.deepEqual(f1.tried!.map((t) => [t.source, t.state, t.reason]), [["tencent", "cooling", "拒绝访问（HTTP 502）"], ["em_push2", "cooling", "拒绝访问（HTTP 502）"], ["em_relay", "used", null]]);
    assert.match(f1.coverage!, /东财数据页转发 10:31 取到 8 只的主力净额/);
    assert.match(f1.basis, /东财/);
    const ds = v1.data_sources!.find((r) => r.block === "题材资金流")!;
    assert.match(ds.source, /东财（按题材汇总）（东财数据页转发），自动候补/);
    const tx = v1.sources_status!.find((r) => r.source === "tencent" && r.iface === "board_rank")!;
    assert.match(tx.text, /腾讯 · 板块资金流榜：不可用，拒绝访问（HTTP 502）；10:31 起冷却到 10:32；已改用东财数据页转发/);
    const push2 = v1.sources_status!.find((r) => r.source === "em_push2" && r.iface === "stock_flow")!;
    assert.match(push2.text, /东财 push2 · 逐只主力净额：不可用，拒绝访问（HTTP 502）.*已改用东财数据页转发/);
    assert.equal(calls.filter((c) => c === "tx_board_rank").length, 1, "腾讯在冷却、东财取得到：冷却期里不再打腾讯");

    // 冷却过后腾讯好了：换回腾讯
    state.tx = "ok"; now.ms += 6 * 60_000;
    const v2 = await poll(ctx, d);
    const f2 = v2.flow!.data!;
    assert.deepEqual([f2.source, f2.net_in[0]!.net_yuan, f2.switches], ["tencent", 3_000_000, [{ at: "10:37", from: "eastmoney", to: "tencent" }]]);
    assert.deepEqual(f2.tried!.map((t) => [t.source, t.state]), [["tencent", "used"], ["em_push2", "failed"], ["em_relay", "skipped"]], "push2 冷却过了，但最近一次还是失败");
  } finally { clean(ctx); }
});

test("资金流：东财取不到、腾讯正常时照常用腾讯；手动指定东财时不退回腾讯冒充；两家都取不到时两家的原因都写、不出 0", async () => {
  const ctx = tmpCtx();
  try {
    const state = { tx: "ok" as "ok" | "down", em: "down" as "ok" | "down" };
    const now = { ms: at("10:31").getTime() };
    const calls: string[] = [];
    const d = flowDeps(state, now, calls);
    const v1 = await poll(ctx, d);
    assert.equal(v1.flow!.data!.source, "tencent");
    assert.equal(calls.filter((c) => c === "em_stock_flow").length, 0, "腾讯取得到：自动时不去打东财");
    const man = await poll(ctx, d, { parts: ["flow"], flow_source: "eastmoney" });
    assert.equal(man.flow!.data, null);
    assert.match(man.flow!.reason!, /东财数据页转发：连不上；东财 push2：拒绝访问（HTTP 502）/, "先试数据页转发、再试 push2");
    resetWatchThemes(); resetSourceStatus();
    state.tx = "down";
    const both = await poll(ctx, d);
    assert.equal(both.flow!.data, null);
    assert.match(both.flow!.reason!, /^腾讯：.*拒绝访问（HTTP 502）；东财：.*东财数据页转发：连不上.*东财 push2：拒绝访问（HTTP 502）/);
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 点开题材 / 个股

test("点开题材：本机算不出时分时、日 K 按 腾讯 → 东财板块指数 取，写明用的谁、别的为什么没用；东财独有的题材直接问东财；个股腾讯取不到换东财", async () => {
  const ctx = tmpCtx();
  try {
    fs.mkdirSync(path.dirname(emMapFile(ctx.dataRoot)), { recursive: true });
    fs.writeFileSync(emMapFile(ctx.dataRoot), JSON.stringify({ schema: 1, updated_at: `${DAY}T07:30:00.000Z`, date: DAY, route: "em_relay", map: { [HOT]: { em_code: "BK0001", em_name: "热题材概念" } }, extra: {}, patched: {}, conflicts: [], dropped: [], retired: [], error: null, tried_at: null }));
    const calls: { endpoint: string; codes: unknown }[] = [];
    const series = { minute: { date: DAY, prev_close: 100, points: [{ time: "09:31", price: 101, volume_cum: 10, amount_cum: 101000 }] }, kline: { bars: [{ date: DAY, open: 100, close: 101, high: 102, low: 99, volume: 1 }] }, fund: { date: DAY, points: [{ time: "09:31", main_net_yuan: 5, super_net_yuan: 3, big_net_yuan: 2 }] } };
    const d: ThemesDeps = {
      fetch: (async (_c: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
        calls.push({ endpoint: req.endpoint, codes: req.args?.codes });
        if (req.endpoint === "tx_board_series") return fail("HTTP 502");
        if (req.endpoint === "em_board_series") return env({ boards: [{ code: (req.args!.codes as string[])[0], errors: {}, ...series }] });
        return fail("测试里没有这个端点");
      }) as unknown as F,
      clock: () => at("10:31"), universe: () => applyEmMap(universe(), { ...readEmMap(ctx.dataRoot), extra: { BK0002: { name: "新题材", members: ["sh600002", "sh600003", "sh600004", "sz000005"], first_seen: DAY, as_of: DAY } } }, CFG.universe),
    };
    const t = await watchDetail(ctx, { kind: "theme", code: HOT }, signal, d) as ThemeDetail;
    assert.match(t.minute!.source, /东财板块指数/);
    assert.match(t.kline!.source, /东财板块指数/);
    assert.equal(t.fund!.source, "东财 push2");
    assert.deepEqual(t.em_board, { code: "BK0001", name: "热题材概念" });
    assert.deepEqual(t.tried!.minute.map((x) => [x.source, x.state]), [["local", "skipped"], ["tencent", "failed"], ["em_push2", "used"]]);
    assert.match(t.tried!.kline[0]!.reason!, /没有回测面板/);
    assert.deepEqual(calls.map((c) => [c.endpoint, c.codes]), [["tx_board_series", [HOT]], ["em_board_series", ["BK0001"]]]);
    calls.length = 0;
    const em = await watchDetail(ctx, { kind: "theme", code: "BK0002" }, signal, d) as ThemeDetail;
    assert.deepEqual([em.name, em.tried!.minute.find((x) => x.source === "tencent")!.state, calls.map((c) => c.endpoint)], ["新题材", "skipped", ["em_board_series"]], "腾讯没有这个板块，直接问东财");
    // 腾讯刚失败过（还在冷却）：点开别的票不再先打腾讯
    calls.length = 0;
    const s = await watchDetail(ctx, { kind: "stock", code: "600001" }, signal, d) as StockDetail;
    assert.deepEqual([s.minute!.source, s.kline!.source, calls.map((c) => [c.endpoint, c.codes])], ["东财分时", "东财日线（前复权）", [["em_board_series", ["sh600001"]]]]);
    assert.deepEqual(s.tried!.kline.map((x) => [x.source, x.state, x.reason]), [["tencent", "cooling", "拒绝访问（HTTP 502）"], ["em_push2", "used", null]]);
  } finally { clean(ctx); }
});
