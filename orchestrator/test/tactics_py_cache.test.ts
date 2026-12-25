import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { cachedPy, panelStamp, pyMemoSize, resetTacticsPyCache, servedPy, startCatalogWarm, tacticsAction, tacticsCodeStamp, tacticsDeps, tacticsPyCache, tacticsView, type PyReply } from "../src/finance/tactics.ts";
import type { ServiceContext } from "../src/service.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const signal = new AbortController().signal;

async function withCache(fn: (ctx: ServiceContext, market: string, calls: string[], status: { pending: unknown }) => Promise<void>) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "askill-tpc-"));
  // 本机只有一个数据根:战法面板、按版本记住的结果都在里面
  const market = path.join(base, "data");
  fs.mkdirSync(market);
  const ctx: ServiceContext = { repoRoot: REPO, dataRoot: market, python: "python", node: process.execPath };
  const original = tacticsDeps.python;
  const calls: string[] = [];
  const status = { pending: null as unknown };
  tacticsDeps.python = async (_c, req): Promise<PyReply> => {
    calls.push(String(req.action));
    if (req.action === "panel_status") return { ok: true, result: { empty: false, first: "2026-08-20", last: "2026-12-02", days: 68, updating: null, pending: status.pending } };
    if (req.action === "open_gate") return { ok: true, result: { score: 55, config: req.config ?? "default" } };
    return { ok: true, result: { [String(req.action)]: [], indicators: [], presets: [] } };
  };
  tacticsPyCache.always = true;
  resetTacticsPyCache();
  try { await fn(ctx, market, calls, status); }
  finally { tacticsDeps.python = original; tacticsPyCache.always = false; resetTacticsPyCache(); fs.rmSync(base, { recursive: true, force: true }); }
}

test("指标目录、预设、面板状态:同一版本只问一次 Python;重启后读数据根里那份;面板变了重问", async () => {
  await withCache(async (ctx, market, calls) => {
    const quick = { timeoutMs: 5_000, signal };
    await tacticsView(ctx, {}, signal);
    assert.deepEqual(calls.sort(), ["indicators", "panel_status", "presets"]);
    await tacticsView(ctx, {}, signal);
    assert.equal(calls.length, 3, "第二次打开战法页不起 Python");
    resetTacticsPyCache();
    await tacticsView(ctx, {}, signal);
    assert.equal(calls.length, 3, "进程重启(内存清空)后读存下来的那份");
    assert.ok(fs.existsSync(path.join(market, "tactics", "py-cache", "indicators.json")));
    // 面板补了一天:面板相关的重问,预设不受影响
    fs.mkdirSync(path.join(market, "tactics", "panel", "2026"), { recursive: true });
    fs.writeFileSync(path.join(market, "tactics", "panel", "meta.json"), "{}");
    await tacticsView(ctx, {}, signal);
    assert.deepEqual(calls.slice(3).sort(), ["indicators", "panel_status"]);
    // 面板正在写:不读也不记
    fs.writeFileSync(path.join(market, "tactics", "panel", "updating.json"), "{}");
    assert.equal(await panelStamp(ctx), null);
    await cachedPy(ctx, "panel_status", quick); await cachedPy(ctx, "panel_status", quick);
    assert.equal(calls.filter((c) => c === "panel_status").length, 4);
    // 程序版本是按文件算的,同一份程序两次一样
    assert.equal(tacticsCodeStamp(REPO, 0), tacticsCodeStamp(REPO, 10_000));
  });
});

test("程序版本把战法目录外面的对照表和规则算在内:北交所新老代码、不设涨跌幅的第一天改了,用到它们的模拟账本要重算", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tactics-stamp-"));
  try {
    let at = 0, before = tacticsCodeStamp(repo, at);
    for (const rel of ["knowledge/market/bse-code-map.json", "knowledge/market/no-limit-first-days.json", "backtest/engines/cn_first_days.py"]) {
      assert.ok(fs.existsSync(path.join(REPO, rel)), rel);
      const file = path.join(repo, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      for (const text of ["一", "二"]) {
        fs.writeFileSync(file, text);
        const now = tacticsCodeStamp(repo, at += 10_000);
        assert.notEqual(now, before, `${rel} 改了,版本要跟着变`);
        before = now;
      }
    }
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test("面板状态里有没算好的日子:不记,下次照问", async () => {
  await withCache(async (ctx, _market, calls, status) => {
    status.pending = { count: 2 };
    const quick = { timeoutMs: 5_000, signal };
    await cachedPy(ctx, "panel_status", quick); await cachedPy(ctx, "panel_status", quick);
    assert.equal(calls.length, 2);
  });
});

test("开仓读数:默认配置记一份在数据根;自己的配置只在内存里记,不落盘", async () => {
  await withCache(async (ctx, market, calls) => {
    const a = await tacticsAction(ctx, { action: "open_gate" }, signal) as { gate: { config: unknown } };
    await tacticsAction(ctx, { action: "open_gate" }, signal);
    assert.equal(calls.length, 1);
    assert.equal(a.gate.config, "default");
    assert.ok(fs.existsSync(path.join(market, "tactics", "py-cache", "open_gate-last.json")));
    const mine = { open_gate: { risk: { low_min: 70, high_max: 30 } } };
    await tacticsAction(ctx, { action: "open_gate", config: mine }, signal);
    const b = await tacticsAction(ctx, { action: "open_gate", config: mine }, signal) as { gate: { config: unknown } };
    assert.equal(calls.length, 2);
    assert.deepEqual(b.gate.config, mine);
    assert.deepEqual(fs.readdirSync(path.join(market, "tactics", "py-cache")).filter((f) => f.startsWith("open_gate")), ["open_gate-last.json"], "自己的配置只记在内存里,不落盘");
  });
});

test("一天天往回翻开仓读数:内存里只留最近用的那些,常用的目录不被挤掉;挤掉的那天读数据目录里的文件,不重算", async () => {
  await withCache(async (ctx, _market, calls) => {
    const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const quick = { timeoutMs: 5_000, signal };
    for (let i = 0; i < 80; i++) { await cachedPy(ctx, "indicators", quick); await tacticsAction(ctx, { action: "open_gate", date: day(i) }, signal); }
    assert.equal(pyMemoSize(), 32);
    assert.equal(calls.length, 81);
    await tacticsAction(ctx, { action: "open_gate", date: day(0) }, signal);
    assert.equal(calls.length, 81);
  });
});

const until = async (cond: () => boolean | Promise<boolean>) => { const end = Date.now() + 3_000; while (!(await cond())) { if (Date.now() > end) throw new Error("等不到"); await new Promise((r) => setTimeout(r, 10)); } };

test("面板正在更新:战法页先回上一份并注明更新中,多次打开只在后台问一次 Python;写完就重问", async () => {
  await withCache(async (ctx, market, calls) => {
    const panel = path.join(market, "tactics", "panel");
    fs.mkdirSync(panel, { recursive: true });
    await tacticsView(ctx, {}, signal);
    calls.length = 0;
    fs.writeFileSync(path.join(panel, "updating.json"), "{}");
    const first = await tacticsView(ctx, {}, signal);
    assert.equal(first.panel?.last, "2026-12-02", "更新前的那份");
    assert.equal(first.panel?.updating?.active, true);
    assert.match(first.panel!.updating!.text, /更新/);
    assert.deepEqual(first.errors, []);
    await until(() => calls.length === 1);
    for (let i = 0; i < 4; i++) await tacticsView(ctx, {}, signal);
    assert.deepEqual(calls, ["panel_status"], "指标目录、预设都不问,面板状态只问一次");
    // 重启后(内存清空)也有上一份可回
    resetTacticsPyCache();
    assert.equal((await tacticsView(ctx, {}, signal)).panel?.last, "2026-12-02");
    // 往下算的(记账、回测前检查)不吃旧的,照旧现问
    const n = calls.length;
    await cachedPy(ctx, "panel_status", { timeoutMs: 5_000, signal });
    assert.ok(calls.length > n);
    // 写完:按新版本重问,不再标更新中
    fs.rmSync(path.join(panel, "updating.json"));
    fs.writeFileSync(path.join(panel, "meta.json"), "{\"v\":2}");
    calls.length = 0;
    const after = await tacticsView(ctx, {}, signal);
    assert.equal(after.panel?.updating, null);
    assert.deepEqual([...calls].sort(), ["indicators", "panel_status"]);
  });
});

test("面板正在更新、一份都没有:同时来的共用一次;问不成也不会一个请求起一个", async () => {
  await withCache(async (ctx, market, calls) => {
    const panel = path.join(market, "tactics", "panel"), quick = { timeoutMs: 5_000 };
    fs.mkdirSync(panel, { recursive: true });
    fs.writeFileSync(path.join(panel, "updating.json"), "{}");
    await Promise.all([1, 2, 3].map(() => servedPy(ctx, "panel_status", quick)));
    assert.equal(calls.length, 1);
    fs.rmSync(path.join(panel, "updating.json"));
    await servedPy(ctx, "panel_status", quick);
    fs.writeFileSync(path.join(panel, "updating.json"), "{}");
    const fake = tacticsDeps.python;
    calls.length = 0;
    tacticsDeps.python = async (_c, req) => { calls.push(String(req.action)); return { ok: false, error: "起不来" }; };
    try {
      resetTacticsPyCache();
      assert.equal((await servedPy(ctx, "panel_status", quick)).ok, true);
      await until(() => calls.length === 1);
      await new Promise((r) => setTimeout(r, 20));
      for (let i = 0; i < 3; i++) assert.equal((await servedPy(ctx, "panel_status", quick)).ok, true);
      assert.equal(calls.length, 1);
    } finally { tacticsDeps.python = fake; }
  });
});

test("还有没算好的日子(记不住的):页面几秒内的请求共用一次", async () => {
  await withCache(async (ctx, _market, calls, status) => {
    status.pending = { count: 2 };
    for (let i = 0; i < 3; i++) await servedPy(ctx, "panel_status", { timeoutMs: 5_000 });
    assert.equal(calls.length, 1);
  });
});

test("后台进程起来就备好三样:之后打开战法页不起 Python;面板正在写时隔一会儿再备,备齐就停", async () => {
  await withCache(async (ctx, market, calls) => {
    const own: ServiceContext = { ...ctx, dataRoot: market };
    const panel = path.join(market, "tactics", "panel");
    fs.mkdirSync(panel, { recursive: true });
    fs.writeFileSync(path.join(panel, "updating.json"), "{}");
    const stop = startCatalogWarm(own, { delayMs: 1, retryMs: 30, tries: 50 });
    try {
      await until(() => calls.length >= 4);
      fs.rmSync(path.join(panel, "updating.json"));
      await until(() => ["presets", "indicators", "panel_status"].every((n) => fs.existsSync(path.join(market, "tactics", "py-cache", `${n}.json`))));
      await new Promise((r) => setTimeout(r, 100));
      const n = calls.length;
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(calls.length, n, "备齐了不再来");
      resetTacticsPyCache();
      await tacticsView(ctx, {}, signal);
      assert.equal(calls.length, n);
    } finally { stop(); }
  });
});
