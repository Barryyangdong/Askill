import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { barsFromSeries, applyAdjust, buildChart, chartDeps, chartOf, chartRequestOf, parseFactorJs, pyRound, type ChartRequest, type RawBar } from "../src/finance/shortline/kline_chart.ts";
import { stockDaily } from "../src/finance/shortline/stock_dossier.ts";
import { readStockCache, resetStockCacheMemory, writeStockCache } from "../src/finance/shortline/stock_cache.ts";
import { refreshing, resetRefresh } from "../src/finance/shortline/stale_refresh.ts";
import { financeToolRequest } from "../src/finance/tool_cache.ts";
import type { FetchResult, ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_TEST_PYTHON || path.join(REPO, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

/** 确定性的假行情:N 根不复权日线 + 两次除权的新浪因子 */
function fixture(n = 90): { rows: RawBar[]; factors: { date: string; factor: number }[] } {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const rows: RawBar[] = [];
  let px = 23.37;
  const d0 = Date.parse("2026-06-01T00:00:00Z");
  for (let i = 0, k = 0; rows.length < n; i++) {
    const day = new Date(d0 + i * 86_400_000);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    const open = Math.round(px * (1 + (rnd() - 0.5) * 0.04) * 100) / 100;
    const close = Math.round(open * (1 + (rnd() - 0.5) * 0.08) * 100) / 100;
    const high = Math.round(Math.max(open, close) * (1 + rnd() * 0.03) * 100) / 100;
    const low = Math.round(Math.min(open, close) * (1 - rnd() * 0.03) * 100) / 100;
    rows.push({ date: day.toISOString().slice(0, 10), open, high, low, close, volume: k++ === 5 ? 0 : Math.round(rnd() * 90000 + 1000), code: "sh600519", adjust: "none" });
    px = close;
  }
  const factors = [{ date: "1900-01-01", factor: 1.2134 }, { date: rows[30]!.date, factor: 1.0817 }, { date: rows[70]!.date, factor: 1 }];
  return { rows, factors };
}

test("pyRound 和 Python 的 round 一致:恰好落在正中间时取偶数,其余按精确值", () => {
  assert.equal(pyRound(0.03125, 4), 0.0312);
  assert.equal(pyRound(0.03135, 4), Number((0.03135).toFixed(4)));
  assert.equal(pyRound(2.5, 0), 2);
  assert.equal(pyRound(3.5, 0), 4);
  assert.equal(pyRound(-1.23456, 4), -1.2346);
  assert.equal(pyRound(1532.88 / 1.0236675985693, 4), 1497.4392);
});

test("chartRequestOf:只接沪深京个股的日 / 周 / 月线画图请求;北交所老代码照旧交给 kline 工具", () => {
  assert.deepEqual(chartRequestOf({ symbol: "600519", period: "day", adjust: "qfq", charts: true }), { six: "600519", exchange: "SH", period: "day", adjust: "qfq" });
  assert.deepEqual(chartRequestOf({ symbol: "300308.sz", charts: true }), { six: "300308", exchange: "SZ", period: "day", adjust: "qfq" });
  assert.deepEqual(chartRequestOf({ symbol: "920819.BJ", period: "week", charts: true }), { six: "920819", exchange: "BJ", period: "week", adjust: "qfq" });
  for (const bad of [
    { symbol: "600519", period: "m5", adjust: "none", charts: true }, { symbol: "600519", charts: false }, { symbol: "00700.HK", charts: true },
    { symbol: "830799", charts: true }, { symbol: "510300", charts: true }, { symbol: "600519.SZ", charts: true }, { symbol: "920819.SH", charts: true }, { symbol: "600519", charts: true, extra: 1 },
  ]) assert.equal(chartRequestOf(bad), null, JSON.stringify(bad));
});

test("parseFactorJs:读新浪 js 原文,尾巴上的注释不碍事", () => {
  const js = 'var sh600519qfq={"total":2,"data":[{"d":"2026-06-26", "f":"1.0000000000000000"},{"d":"2025-12-19", "f":"1.0236675985693000"}]}\n/* 签名 {乱码} */';
  assert.deepEqual(parseFactorJs(js), [{ date: "2026-06-26", factor: 1 }, { date: "2025-12-19", factor: 1.0236675985693 }]);
  assert.throws(() => parseFactorJs("没有对象"));
});

for (const [six, exchange] of [["600519", "SH"], ["920819", "BJ"]] as const)
test(`一致性:同一份数据,这里和 backtest/kline.py 算出的整段 K 线逐字段一样(${six}.${exchange})`, { skip: !fs.existsSync(PY) && "没有 .venv" }, () => {
  const { rows, factors } = fixture(320);
  const adjusted = applyAdjust(rows, factors, "qfq");
  const req: ChartRequest = { six, exchange, period: "day", adjust: "qfq" };
  const mine = buildChart({ req, bars: adjusted, volumeScale: 100, adjusted: true, adjustLabel: "前复权（等比，按新浪复权因子）", notes: [], fetchedAt: "2026-12-09T16:00:00+08:00", today: "2099-01-01" });
  const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(REPO)})
sys.path.insert(0, ${JSON.stringify(path.join(REPO, ".agents/skills/data-access/scripts"))})
from sources.sina import apply_adjust
import backtest.kline as k
inp = json.load(sys.stdin)
adj = apply_adjust(inp["rows"], inp["factors"], kind="qfq")
k._a_share = lambda code, period, adjust, out: {"rows": adj, "volume_scale": 100, "source": "腾讯 K 线、新浪复权因子", "endpoint": "tx_kline",
  "fetched_at": "2026-12-09T16:00:00+08:00", "adjust_label": "前复权（等比，按新浪复权因子）", "adjust": "qfq", "notes": []}
out = k.build({"symbol": inp["six"], "period": "day", "adjust": "qfq", "charts": True}, Path("."))
print(json.dumps({"adjusted": [{kk: r[kk] for kk in ("date", "open", "high", "low", "close")} for r in adj], "result": out}, ensure_ascii=False))
`;
  const r = spawnSync(PY, ["-c", script], { input: JSON.stringify({ rows, factors, six }), encoding: "utf8", cwd: REPO });
  assert.equal(r.status, 0, r.stderr);
  const theirs = JSON.parse(r.stdout) as { adjusted: unknown[]; result: Record<string, unknown> };
  assert.deepEqual(adjusted.map((b) => ({ date: b.date, open: b.open, high: b.high, low: b.low, close: b.close })), theirs.adjusted);
  assert.ok(mine.ok);
  assert.deepEqual(JSON.parse(JSON.stringify(mine.result)), theirs.result);
});

// ---------------------------------------------------------------- 取数、共用区缓存

function fakeFetch(root: string, opts: { factor?: boolean; code?: string; today_bar?: string } = {}) {
  const { rows, factors } = fixture();
  const calls: string[] = [];
  const outDir = "mcp/default";
  fs.mkdirSync(path.join(root, outDir, "raw"), { recursive: true });
  fs.writeFileSync(path.join(root, outDir, "raw", "extracted_k.json"), JSON.stringify({ rows: rows.map((r) => ({ ...r, code: opts.code ?? "sh600519" })) }));
  fs.writeFileSync(path.join(root, outDir, "raw", "sina_f.js"), `var x={"data":${JSON.stringify(factors.map((f) => ({ d: f.date, f: String(f.factor) })))}}`);
  const fn = (async (_ctx: ServiceContext, req: { endpoint: string }) => {
    calls.push(req.endpoint);
    if (req.endpoint === "tx_kline") {
      return { envelope: { status: "ok", fetched_at: "2026-12-09T16:00:00+08:00", evidence: [{ field: "kline_volume", unit: "手" }], extra: { raw_files: ["raw/extracted_k.json"], today_bar: opts.today_bar } }, out_dir: outDir, cached: false } as unknown as FetchResult;
    }
    if (opts.factor === false) return { envelope: { status: "failed", note: "没有" }, out_dir: outDir, cached: false } as unknown as FetchResult;
    return { envelope: { status: "ok", extra: { raw_files: ["raw/sina_f.js"] } }, out_dir: outDir, cached: false } as unknown as FetchResult;
  }) as typeof chartDeps.fetch;
  return { fn, calls, rows, factors };
}

test("chartOf:算好写进共用区;盘后再问直接读,盘中过了一分钟才重取;抽屉日 K 读同一份", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-chart-"));
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot: root, python: "false", node: process.execPath };
  const real = chartDeps.fetch;
  const f = fakeFetch(root);
  chartDeps.fetch = f.fn;
  try {
    resetStockCacheMemory();
    const req: ChartRequest = { six: "600519", exchange: "SH", period: "day", adjust: "qfq" };
    const evening = new Date("2026-12-09T12:00:00Z");   // 北京 20:00,周三
    const a = await chartOf(ctx, req, { now: evening });
    assert.ok(a.ok, JSON.stringify(a));
    assert.deepEqual(f.calls.sort(), ["sina_adjust_factor", "tx_kline"]);
    assert.equal(a.result.symbol, "600519.SH");
    assert.equal(a.result.adjust_label, "前复权（等比，按新浪复权因子）");
    assert.equal(a.result.volume_unit, "股");
    assert.ok(readStockCache(ctx, "kline", "600519-day-qfq"), "写进了共用区");
    // 第二天早上 08:00 还没开盘:收盘后算的照用
    const b = await chartOf(ctx, req, { now: new Date("2026-12-10T00:00:00Z") });
    assert.equal(b.cached, true);
    assert.equal(f.calls.length, 2, "盘后不再去取");
    // 抽屉日 K:同一份的最后 120 根(这里只有 90 根)
    const d = await stockDaily(ctx, { symbol: "600519" }, new AbortController().signal, new Date("2026-12-10T00:00:00Z"));
    assert.equal(f.calls.length, 2, "抽屉日 K 也读共用区那份");
    assert.equal(d.bars.length, 90);
    assert.equal(d.bars.at(-1)!.close, (a.result.ui_only.series.close.at(-1)));
    assert.deepEqual(barsFromSeries(a.result.ui_only.series, 5).map((x) => x.date), a.result.ui_only.series.dates.slice(-5));
    // 第二天盘中 10:00:昨晚算的已经旧了,重取
    const c = await chartOf(ctx, req, { now: new Date("2026-12-10T02:00:00Z") });
    assert.ok(c.ok);
    assert.equal(f.calls.length, 4);
    // 页面点「重新取」:跳过缓存
    await chartOf(ctx, req, { now: new Date("2026-12-10T12:00:00Z"), fresh: true });
    assert.equal(f.calls.length, 6);
    // kline 工具入口:沪深个股走这里,不起工具进程(python 是 false,起了就会失败)
    const viaTool = await financeToolRequest({ dataRoot: root, repoRoot: REPO, python: "false", name: "kline", input: { symbol: "600519", period: "day", adjust: "qfq", charts: true }, policy: "prefer", run: async () => { throw new Error("不该起工具进程"); } }) as { ok: boolean };
    assert.equal(viaTool.ok, true);
  } finally { chartDeps.fetch = real; fs.rmSync(root, { recursive: true, force: true }); }
});

test("chartOf:收盘后今天那根还没拿到的,写明画到哪天、不留着用;补上了的照常留", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-chart-"));
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot: root, python: "false", node: process.execPath };
  const real = chartDeps.fetch, req: ChartRequest = { six: "600519", exchange: "SH", period: "day", adjust: "qfq" }, now = new Date("2026-12-09T12:00:00Z");
  try {
    resetStockCacheMemory();
    chartDeps.fetch = fakeFetch(root, { today_bar: "unknown" }).fn;
    const a = await chartOf(ctx, req, { now });
    assert.ok(a.ok && (a.result.notes as string[]).includes("今天这根日 K 还没出，先画到上一个交易日"));
    assert.equal(readStockCache(ctx, "kline", "600519-day-qfq"), null, "收盘后存下的会一直用到第二天");
    assert.equal(readStockCache(ctx, "daily", "600519-day-qfq"), null);
    chartDeps.fetch = fakeFetch(root, { today_bar: "filled" }).fn;
    const b = await chartOf(ctx, req, { now });
    assert.ok(b.ok && !b.cached && !(b.result.notes as string[]).some((n) => n.includes("还没出")));
    assert.ok(readStockCache(ctx, "kline", "600519-day-qfq"));
  } finally { chartDeps.fetch = real; fs.rmSync(root, { recursive: true, force: true }); }
});

test("chartOf:个股没有复权因子、取回来的不是同一只,都当结论给出去,不写缓存", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-chart-"));
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot: root, python: "false", node: process.execPath };
  const real = chartDeps.fetch;
  try {
    resetStockCacheMemory();
    const now = new Date("2026-12-09T12:00:00Z");
    chartDeps.fetch = fakeFetch(root, { factor: false }).fn;
    const a = await chartOf(ctx, { six: "600519", exchange: "SH", period: "day", adjust: "qfq" }, { now });
    assert.deepEqual(a, { ok: false, error: "复权因子没有取到，换算不了。可以先切到「不复权」看" });
    const none = await chartOf(ctx, { six: "600519", exchange: "SH", period: "week", adjust: "none" }, { now });
    assert.ok(none.ok && none.result.adjust === "none" && none.result.adjust_label === "不复权");
    chartDeps.fetch = fakeFetch(root, { code: "sz000001" }).fn;
    const b = await chartOf(ctx, { six: "600519", exchange: "SH", period: "month", adjust: "none" }, { now });
    assert.equal(b.ok, false);
    assert.match((b as { error: string }).error, /不是同一只/);
    assert.equal(readStockCache(ctx, "kline", "600519-day-qfq"), null);
    assert.equal(readStockCache(ctx, "kline", "600519-month-none"), null);
  } finally { chartDeps.fetch = real; fs.rmSync(root, { recursive: true, force: true }); }
});

test("先回旧(抽屉日 K、完整个股页):以前算的先给、标 stale、后台算新的;隔夜的也给;隔了长假还旧的不给;不带 staleOk 照常现算", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-chart-stale-"));
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot: root, python: "false", node: process.execPath };
  const real = chartDeps.fetch;
  const f = fakeFetch(root);
  chartDeps.fetch = f.fn;
  const key = "600519-day-qfq", flight = "kline|" + root + "|" + key, none = new AbortController().signal;
  try {
    resetStockCacheMemory(); resetRefresh();
    const req: ChartRequest = { six: "600519", exchange: "SH", period: "day", adjust: "qfq" };
    const now = new Date("2026-12-10T02:30:00Z");   // 北京周四 10:30
    const first = await chartOf(ctx, req, { now });
    assert.ok(first.ok);
    const small = readStockCache<unknown>(ctx, "daily", key)!.value;
    const age = (iso: string) => {
      writeStockCache(ctx, "kline", key, first, Date.parse(iso)); writeStockCache(ctx, "daily", key, small, Date.parse(iso));
      resetStockCacheMemory(); resetRefresh();
      return f.calls.length;
    };
    for (const [what, iso] of [["半小时前", "2026-12-10T02:00:00Z"], ["昨天盘中", "2026-12-09T02:00:00Z"]] as const) {
      let calls = age(iso);
      const a = await chartOf(ctx, req, { now, staleOk: true });
      assert.equal(a.stale, true, what);
      await refreshing(flight);
      assert.equal(f.calls.length, calls + 2, `${what}:后台算了一份新的`);
      calls = age(iso);
      const d = await stockDaily(ctx, { symbol: "600519" }, none, now);
      assert.equal(d.stale, true, what);
      assert.equal(d.bars.length, 90);
      assert.equal(d.fetched_at, "2026-12-09T16:00:00+08:00", "带着当初取到的时刻");
      await refreshing(flight);
      assert.equal(f.calls.length, calls + 2);
    }
    // 给 AI 的资料要等最新的
    let calls = age("2026-12-10T02:00:00Z");
    assert.equal((await stockDaily(ctx, { symbol: "600519" }, none, now, { wait: true })).stale, undefined);
    assert.equal(f.calls.length, calls + 2);
    calls = age("2026-12-10T02:00:00Z");
    assert.equal((await chartOf(ctx, req, { now })).stale, undefined);
    assert.equal(f.calls.length, calls + 2);
    calls = age("2026-11-20T02:00:00Z");
    assert.equal((await stockDaily(ctx, { symbol: "600519" }, none, now)).stale, undefined, "二十天前的不先给");
    assert.equal(f.calls.length, calls + 2);
    // 后台刚补过一次没成:照样给手上的,写明是什么时候的,不让页面一直追着要
    age("2026-12-09T02:00:00Z");
    chartDeps.fetch = (async () => { throw new Error("源站没回"); }) as unknown as typeof chartDeps.fetch;
    assert.equal((await stockDaily(ctx, { symbol: "600519" }, none, now)).stale, true);
    await refreshing(flight);
    const kept = await stockDaily(ctx, { symbol: "600519" }, none, now);
    assert.equal(kept.stale, undefined);
    assert.deepEqual(kept.gaps, ["K 线暂时没更新上，这份是 2026-12-09 10:00 取到的"]);
    assert.equal(kept.bars.length, 90);
  } finally { chartDeps.fetch = real; resetRefresh(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("抽屉日 K 命中缓存:读那一小份,不碰整段 K 线的文件;同一份不重复解析", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-chart-daily-"));
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot: root, python: "false", node: process.execPath };
  const real = chartDeps.fetch;
  chartDeps.fetch = fakeFetch(root).fn;
  const none = new AbortController().signal, evening = new Date("2026-12-09T12:00:00Z");
  try {
    resetStockCacheMemory();
    const a = await stockDaily(ctx, { symbol: "600519" }, none, evening);
    // 整段那份换成坏的:读到它就会露馅
    fs.writeFileSync(path.join(root, "stock-cache", "kline", "600519-day-qfq.json"), "坏了");
    chartDeps.fetch = (async () => { throw new Error("不该取"); }) as unknown as typeof chartDeps.fetch;
    const b = await stockDaily(ctx, { symbol: "600519" }, none, evening);
    const c = await stockDaily(ctx, { symbol: "600519" }, none, evening);
    assert.deepEqual(b, a);
    assert.equal(c.bars, b.bars, "同一个文件只解析一次");
  } finally { chartDeps.fetch = real; fs.rmSync(root, { recursive: true, force: true }); }
});
