// 个股分时（个股抽屉、个股页）走盯盘同一条候补链：腾讯 → 东财，同样的先后、冷却和成败记录；两家口径对齐（价、均价、昨收、时间轴）。
// 取数全用假的 fetch；两家真实响应的解析由 Python 侧夹具测试守着（test_tx_boards.py、test_em_boards.py）。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { ServiceContext } from "../src/service.ts";
import { onMinuteAxis, stockMinuteLine, type SeriesBoard, type SeriesFetch } from "../src/finance/shortline/series_chain.ts";
import { cooling, resetSourceStatus, sourceRecords } from "../src/finance/shortline/source_fallback.ts";
import { prepareMinutes, stockMinute } from "../src/finance/shortline/stock_dossier.ts";
import { readStockCache } from "../src/finance/shortline/stock_cache.ts";

const signal = new AbortController().signal;
const tmpCtx = (): ServiceContext => ({ repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-minute-")), python: "python3", node: process.execPath });
const clean = (ctx: ServiceContext) => { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); resetSourceStatus(); };
const DAY = "2026-12-16";

// 2026-12-16 收盘后两家实测（688981 中芯国际，科创板；腾讯的累计成交量按股、东财按手；均价东财给的 f58）
const TX_688981: SeriesBoard = { code: "sh688981", errors: {}, minute: { date: DAY, prev_close: 121.16, points: [
  { time: "09:30", price: 120, volume_cum: 99109, amount_cum: 11893080 },
  { time: "09:31", price: 120.74, volume_cum: 506347, amount_cum: 61041214 },
  { time: "11:30", price: 121.89, volume_cum: 18038485, amount_cum: 2193662412 },
  { time: "13:00", price: 121.89, volume_cum: 18038485, amount_cum: 2193662412 },
  { time: "13:01", price: 121.51, volume_cum: 18633564, amount_cum: 2266091479 },
  { time: "15:00", price: 119.72, volume_cum: 37037915, amount_cum: 4478152472 },
  { time: "15:06", price: 119.72, volume_cum: 37044141, amount_cum: 4478897848.72 },
  { time: "15:30", price: 119.72, volume_cum: 37064734, amount_cum: 4481363242.68 },
] } };
const EM_688981: SeriesBoard = { code: "sh688981", errors: {}, minute: { date: DAY, prev_close: 121.16, points: [
  { time: "09:30", price: 120, volume_cum: 991, amount_cum: 11893080, avg: 120 },
  { time: "09:31", price: 120.74, volume_cum: 5063, amount_cum: 61041214, avg: 120.552 },
  { time: "11:30", price: 121.89, volume_cum: 180385, amount_cum: 2193662412, avg: 121.61 },
  { time: "13:01", price: 121.51, volume_cum: 186336, amount_cum: 2266091479, avg: 121.613 },
  { time: "15:00", price: 119.72, volume_cum: 370379, amount_cum: 4478152472, avg: 120.907 },
] } };

test("口径：两家只留 09:30–11:30、13:01–15:00；腾讯的 13:00（和 11:30 一样）和 15:06 之后的盘后不要", () => {
  assert.deepEqual(["09:29", "09:30", "11:30", "13:00", "13:01", "15:00", "15:06"].filter(onMinuteAxis), ["09:30", "11:30", "13:01", "15:00"]);
  const tx = stockMinuteLine(TX_688981, "tencent");
  assert.deepEqual(tx.points.map((p) => p.time), ["09:30", "09:31", "11:30", "13:01", "15:00"]);
});

test("口径：均价腾讯按累计成交额 ÷ 累计股数算（科创板量是股），东财用它自己给的，两家逐分钟一样；价、昨收一样", () => {
  const tx = stockMinuteLine(TX_688981, "tencent"), em = stockMinuteLine(EM_688981, "em_push2");
  assert.deepEqual(tx.points.map((p) => p.avg), [120, 120.552, 121.61, 121.613, 120.907]);
  assert.deepEqual(em.points, tx.points, "同一分钟的价、均价两家对得上");
  assert.deepEqual([tx.prev_close, tx.date, tx.gaps], [121.16, DAY, []]);
  assert.deepEqual([em.prev_close, em.date, em.gaps], [121.16, DAY, []]);
});

test("口径：北交所腾讯不给成交额，均价写缺不拿东财补；东财还没成交的那几分钟不画均价；一整天没成交不画线", () => {
  const txBj = stockMinuteLine({ code: "bj920118", errors: {}, minute: { date: DAY, prev_close: 15.92, points: [
    { time: "09:30", price: 15.92, volume_cum: 0 }, { time: "11:30", price: 15.82, volume_cum: 352 }, { time: "13:00", price: 15.82, volume_cum: 352 }, { time: "15:00", price: 15.85, volume_cum: 936 },
  ] } }, "tencent");
  assert.deepEqual(txBj.points, [{ time: "09:30", price: 15.92, avg: null }, { time: "11:30", price: 15.82, avg: null }, { time: "15:00", price: 15.85, avg: null }]);
  assert.deepEqual(txBj.gaps, ["均价没画：腾讯分时没给成交额"]);
  const emBj = stockMinuteLine({ code: "bj920118", errors: {}, minute: { date: DAY, prev_close: 15.92, points: [
    { time: "09:30", price: 15.92, volume_cum: 0, amount_cum: 0, avg: 15.92 }, { time: "11:30", price: 15.82, volume_cum: 352, amount_cum: 556_000, avg: 15.775 }, { time: "15:00", price: 15.85, volume_cum: 938, amount_cum: 1_480_000, avg: 15.786 },
  ] } }, "em_push2");
  assert.deepEqual(emBj.points.map((p) => p.avg), [null, 15.775, 15.786], "还没成交时东财给的「均价」就是现价，不画");
  const emNoAvg = stockMinuteLine({ code: "sz000001", errors: {}, minute: { date: DAY, prev_close: 11.91, points: [{ time: "09:30", price: 11.9, volume_cum: 10, amount_cum: 11900 }] } }, "em_push2");
  assert.deepEqual([emNoAvg.points[0]!.avg, emNoAvg.gaps], [null, ["均价没画：东财分时没给均价"]]);
  const halted = stockMinuteLine({ code: "sh600087", errors: {}, minute: { date: DAY, prev_close: 3.1, points: [{ time: "09:30", price: 3.1, volume_cum: 0, amount_cum: 0 }] } }, "tencent");
  assert.deepEqual([halted.points, halted.gaps], [[], ["这一天没有成交（停牌，或还没开盘）"]]);
  const odd = stockMinuteLine({ code: "sz000001", errors: {}, minute: { date: DAY, prev_close: 10, points: [{ time: "09:30", price: 10, volume_cum: 10, amount_cum: 5 }] } }, "tencent");
  assert.deepEqual([odd.points[0]!.avg, odd.gaps], [null, ["均价没画：成交额 ÷ 成交量按手、按股算都不在当天价格范围里"]]);
});

// ---------------------------------------------------------------- 候补链

interface Call { endpoint: string; codes: string[]; parts: string[] }
const ok = (boards: SeriesBoard[]) => ({ envelope: { status: "ok", extra: { result: { boards } } }, fetched_at: new Date().toISOString() });
const fail = (why: string) => ({ envelope: { status: "failed", errors: [{ error: why }] }, fetched_at: new Date().toISOString() });
const FUND = { date: DAY, points: [{ time: "09:30", main_net_yuan: -1e6, super_net_yuan: null, big_net_yuan: null }, { time: "09:31", main_net_yuan: 2e6, super_net_yuan: null, big_net_yuan: null }] };
const minuteOf = (_sym: string, vendor: "tx" | "em"): SeriesBoard["minute"] => ({ date: DAY, prev_close: 10, points: [
  { time: "09:30", price: 10, volume_cum: 100, amount_cum: 100_000, ...(vendor === "em" ? { avg: 10 } : {}) },
  { time: "09:31", price: 10.2, volume_cum: 300, amount_cum: 304_000, ...(vendor === "em" ? { avg: 10.133 } : {}) },
] });
type Answer = (sym: string, parts: string[]) => SeriesBoard | string;
/** tx / em：每只给板块，或给一句整份失败的原因 */
function fakeFetch(calls: Call[], tx: Answer | string, em: Answer | string): SeriesFetch {
  return (async (_ctx, req) => {
    const codes = (req.args?.codes as string[]) ?? [], parts = (req.args?.parts as string[]) ?? [];
    calls.push({ endpoint: req.endpoint, codes, parts });
    const a = req.endpoint === "tx_board_series" ? tx : req.endpoint === "em_board_series" ? em : "测试里没有这个端点";
    if (typeof a === "string") return fail(a);
    const boards = codes.map((c) => a(c, parts));
    const bad = boards.find((b): b is string => typeof b === "string");
    return bad !== undefined ? fail(bad) : ok(boards as SeriesBoard[]);
  }) as SeriesFetch;
}
const txOk: Answer = (sym, parts) => ({ code: sym, errors: {}, ...(parts.includes("minute") ? { minute: minuteOf(sym, "tx") } : {}), ...(parts.includes("fund") ? { fund: FUND } : {}) });
const emOk: Answer = (sym, parts) => ({ code: sym, errors: {}, ...(parts.includes("minute") ? { minute: minuteOf(sym, "em") } : {}), ...(parts.includes("fund") ? { fund: FUND } : {}) });
const view = (ctx: ServiceContext, symbol: string, fetch: SeriesFetch) => stockMinute(ctx, { symbol }, signal, new Date(), fetch);

test("腾讯取到就用腾讯：一次要分时和主力净流入，不标来源、不问东财", async () => {
  const ctx = tmpCtx();
  try {
    const calls: Call[] = [];
    const m = await view(ctx, "600519", fakeFetch(calls, txOk, emOk));
    assert.deepEqual(calls, [{ endpoint: "tx_board_series", codes: ["sh600519"], parts: ["minute", "fund"] }]);
    assert.deepEqual([m.source, m.fallback, m.gaps], ["腾讯分时", undefined, []]);
    assert.deepEqual(m.points[1], { time: "09:31", price: 10.2, avg: 10.133, main_net: 2e6 });
    assert.ok(readStockCache(ctx, "minute", "600519"), "取到的进缓存区");
  } finally { clean(ctx); }
});

test("腾讯没取到用东财：写明「腾讯没取到，用的东财」；主力净流入不问东财；腾讯记失败进冷却、记下改用了东财", async () => {
  const ctx = tmpCtx();
  try {
    const calls: Call[] = [];
    const m = await view(ctx, "300750", fakeFetch(calls, "HTTP 502", emOk));
    assert.deepEqual(calls.map((c) => [c.endpoint, c.parts]), [["tx_board_series", ["minute", "fund"]], ["em_board_series", ["minute"]]]);
    assert.equal(m.source, "东财分时");
    assert.equal(m.fallback, "腾讯没取到，用的东财");
    assert.deepEqual(m.points.map((p) => [p.avg, p.main_net]), [[10, null], [10.133, null]], "均价用东财自己给的；主力净流入不拿东财补");
    assert.deepEqual(m.gaps, ["主力净流入没取到（腾讯：拒绝访问（HTTP 502））；东财的主力口径和腾讯不一样，不拿来补"]);
    assert.ok(cooling(ctx.dataRoot, "tencent", "minute"), "腾讯分时进冷却，和盯盘共用");
    assert.equal(sourceRecords(ctx.dataRoot).find((r) => r.source === "tencent" && r.iface === "minute")!.fallback_to, "em_push2");
    assert.equal(sourceRecords(ctx.dataRoot).find((r) => r.source === "em_push2" && r.iface === "minute")!.ok, true);

    // 冷却期间：别的票直接问东财，不再先打腾讯
    calls.length = 0;
    const next = await view(ctx, "000001", fakeFetch(calls, txOk, emOk));
    assert.deepEqual(calls.map((c) => [c.endpoint, c.codes]), [["em_board_series", ["sz000001"]]]);
    assert.equal(next.fallback, "腾讯没取到，用的东财");
    assert.deepEqual(next.gaps, ["主力净流入没取到（腾讯在冷却：拒绝访问（HTTP 502））；东财的主力口径和腾讯不一样，不拿来补"]);
  } finally { clean(ctx); }
});

test("腾讯只缺分时、主力净流入取到了：分时用东财，主力净流入仍用腾讯，写明", async () => {
  const ctx = tmpCtx();
  try {
    const calls: Call[] = [];
    const tx: Answer = (sym) => ({ code: sym, errors: { minute: "ReadTimeout: 读超时" }, fund: FUND });
    const m = await view(ctx, "002594", fakeFetch(calls, tx, emOk));
    assert.deepEqual(calls.map((c) => [c.endpoint, c.parts]), [["tx_board_series", ["minute", "fund"]], ["em_board_series", ["minute"]]]);
    assert.equal(m.fallback, "腾讯没取到，用的东财；主力净流入仍用腾讯");
    assert.deepEqual(m.points.map((p) => p.main_net), [-1e6, 2e6]);
    assert.ok(cooling(ctx.dataRoot, "tencent", "minute") && !cooling(ctx.dataRoot, "tencent", "fund"), "分时、主力净流入各记各的");
  } finally { clean(ctx); }
});

test("两家都没取到：不画，写明每家为什么", async () => {
  const ctx = tmpCtx();
  try {
    const m = await view(ctx, "601318", fakeFetch([], "HTTP 502", "ConnectionError: 连接被拒绝"));
    assert.deepEqual([m.source, m.points, m.fetched_at], [null, [], null]);
    assert.equal(m.gaps[0], "分时没取到（腾讯：拒绝访问（HTTP 502）；东财 push2：连不上）");
    assert.equal(readStockCache(ctx, "minute", "601318"), null, "没取到的不进缓存区");
  } finally { clean(ctx); }
});

test("源站回得好好的、只是没有这只的分时：照样问东财，但腾讯不记坏、不进冷却", async () => {
  const ctx = tmpCtx();
  try {
    const calls: Call[] = [];
    const tx: Answer = (sym) => ({ code: sym, errors: { minute: "DataNotAvailable: 分时是空的" }, fund: FUND });
    const m = await view(ctx, "688256", fakeFetch(calls, tx, emOk));
    assert.equal(m.fallback, "腾讯没取到，用的东财；主力净流入仍用腾讯");
    assert.equal(cooling(ctx.dataRoot, "tencent", "minute"), null);
    // 两家都说没有：写明，不当成源站坏了
    const none = await view(ctx, "600000", fakeFetch([], "DataNotAvailable: 分时是空的", "DataNotAvailable: 分时是空的"));
    assert.equal(none.gaps[0], "分时没取到（腾讯：分时是空的；东财 push2：分时是空的）");
    const early = await view(ctx, "600000", fakeFetch([], "NotYetPublished: 09:30 开盘后才有今天的分时", "DataNotAvailable: 分时是空的"));
    assert.equal(early.gaps[0], "分时没取到（腾讯：09:30 开盘后才有今天的分时；东财 push2：分时是空的）", "还没发布的也不当成源站坏了");
    assert.equal(cooling(ctx.dataRoot, "tencent", "minute"), null);
    assert.equal(cooling(ctx.dataRoot, "em_push2", "minute"), null);
  } finally { clean(ctx); }
});

test("北交所只问分时（腾讯不给北交所的分钟主力资金），写明主力净流入为什么没有", async () => {
  const ctx = tmpCtx();
  try {
    const calls: Call[] = [];
    const m = await view(ctx, "920118", fakeFetch(calls, txOk, emOk));
    assert.deepEqual(calls, [{ endpoint: "tx_board_series", codes: ["bj920118"], parts: ["minute"] }]);
    assert.deepEqual(m.gaps, ["主力净流入：腾讯不给北交所的分钟主力资金，东财的主力口径和腾讯不一样，不拿来补"]);
  } finally { clean(ctx); }
});

test("后台一批：一次最多问 12 只；同一批里腾讯缺的那几只才问东财；有一只取到就不算腾讯坏了", async () => {
  const ctx = tmpCtx();
  try {
    const calls: Call[] = [];
    const syms = ["600000", "600004", "600006", "600007", "600008", "600009", "600010", "600011", "600012", "600015", "600016", "600017", "600018", "920118"];
    const tx: Answer = (sym, parts) => (sym === "sh600018" ? { code: sym, errors: { minute: "ReadTimeout: 读超时", fund: "ReadTimeout: 读超时" } } : txOk(sym, parts));
    const n = await prepareMinutes(ctx, syms, signal, new Date(), fakeFetch(calls, tx, emOk));
    assert.equal(n, 14);
    assert.deepEqual(calls.map((c) => [c.endpoint, c.codes.length, c.parts]), [
      ["tx_board_series", 12, ["minute", "fund"]], ["tx_board_series", 1, ["minute", "fund"]], ["em_board_series", 1, ["minute"]], ["tx_board_series", 1, ["minute"]],
    ]);
    assert.deepEqual(calls[2]!.codes, ["sh600018"]);
    assert.equal(cooling(ctx.dataRoot, "tencent", "minute"), null, "一批里大多取到了：腾讯照常可用");
    assert.equal(readStockCache<{ fallback?: string }>(ctx, "minute", "600018")!.value.fallback, "腾讯没取到，用的东财");
    assert.equal(readStockCache<{ fallback?: string }>(ctx, "minute", "600000")!.value.fallback, undefined);
  } finally { clean(ctx); }
});

test("用了候补的分时也记进这一屏的候补说明（页面顶栏写「用了候补」）；腾讯取到的不记", async () => {
  const { withFallbackNotes } = await import("../src/fallback_notes.ts");
  const ctx = tmpCtx();
  try {
    const used = await withFallbackNotes(async () => ({ m: await view(ctx, "300750", fakeFetch([], "HTTP 502", emOk)) }));
    assert.deepEqual((used as { fallback_notes?: string[] }).fallback_notes, ["300750 分时：腾讯没取到，用的东财"]);
    const cooled = await withFallbackNotes(async () => ({ m: await view(ctx, "000001", fakeFetch([], txOk, emOk)) }));
    assert.deepEqual((cooled as { fallback_notes?: string[] }).fallback_notes, ["000001 分时：腾讯没取到，用的东财"], "腾讯在冷却、直接用东财的也写");
  } finally { clean(ctx); }
  const fresh = tmpCtx();
  try {
    const plain = await withFallbackNotes(async () => ({ m: await view(fresh, "600519", fakeFetch([], txOk, emOk)) }));
    assert.equal((plain as { fallback_notes?: string[] }).fallback_notes, undefined);
  } finally { clean(fresh); }
});
