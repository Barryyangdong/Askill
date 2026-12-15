import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/finance/register.ts";
import { cachedPy, panelStamp, resetTacticsPyCache, tacticsAction, tacticsCodeStamp, tacticsDeps, tacticsPyCache, tacticsView, type PyReply } from "../src/finance/tactics.ts";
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
    assert.equal(calls.length, 3, "进程重启(内存清空)后读共用区那份");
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
