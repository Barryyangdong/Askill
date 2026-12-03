/**
 * 双进程形态下的读改写竞态(页面在本机 API 进程、持续监测与定时任务在后台进程):
 * 模式工作室、条件核验、盘中快照状态都用内核锁(process_ownership.ts)跨进程互斥。这里用真子进程验证。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import "../src/finance/register.ts";
import { modeAction, tickModes } from "../src/finance/mode_studio.ts";
import { evaluateObservations } from "../src/finance/observation_rules.ts";
import { CAPTURE_BUSY, readStatus, shortlineIntradayAct, writeStatus } from "../src/finance/shortline/intraday.ts";
import { withOwnershipLock, OwnershipLockTimeout } from "../src/process_ownership.ts";
import { ledgerUpsert, type ServiceContext } from "../src/service.ts";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const mod = (rel: string) => JSON.stringify(pathToFileURL(path.join(SRC, rel)).href);
const signal = new AbortController().signal;

function tmpCtx(): ServiceContext {
  return { repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-race-")), python: "/nonexistent/python-for-test", node: process.execPath };
}

/** 另起一个真进程持有某个所有权文件,直到被杀 */
async function hold(file: string): Promise<ChildProcess> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const child = spawn(process.execPath, ["-e", `const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(${JSON.stringify(file)});db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");console.log("held");setInterval(()=>{},1e6);`], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => { child.stdout!.once("data", () => resolve()); child.once("exit", (c) => reject(new Error(`holder exited ${c}`))); });
  return child;
}
async function kill(child: ChildProcess | null) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => { child.once("exit", () => resolve()); child.kill("SIGKILL"); });
}
/** 另起一个真进程跑一段 ESM 代码(可 import 本仓库的 .ts),等它跑完 */
function runModule(code: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "inherit", "inherit"] });
    child.once("exit", (c) => c === 0 ? resolve() : reject(new Error(`child exited ${c}`)));
  });
}

test("内核锁:另一个进程占着时等它放手;一直占着就超时报错,不会抢", async () => {
  const ctx = tmpCtx();
  const file = path.join(ctx.dataRoot, "x.owner");
  const holder = await hold(file);
  try {
    assert.throws(() => withOwnershipLock(file, () => 1, 150), OwnershipLockTimeout);
    setTimeout(() => void kill(holder), 100);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(withOwnershipLock(file, () => 42, 2_000), 42, "持有者被强杀后立刻拿得到");
  } finally { await kill(holder); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("模式工作室:两个进程同时各存 150 条规则,一条都不丢", async () => {
  const ctx = tmpCtx();
  try {
    const ready = path.join(ctx.dataRoot, "child-ready");
    const child = runModule(`import ${mod("finance/register.ts")};
      const fs = await import("node:fs");
      const { modeAction } = await import(${mod("finance/mode_studio.ts")});
      const ctx = { dataRoot: ${JSON.stringify(ctx.dataRoot)} };
      fs.writeFileSync(${JSON.stringify(ready)}, "1");
      for (let i = 0; i < 150; i++) await modeAction(ctx, { action: "save_rule", name: "子" + i, base_version: 0, query: { universe: "watch", change_pct_min: "2" } }, new AbortController().signal);`);
    // 等子进程加载完再一起开写,保证两边真的交错
    for (let i = 0; i < 400 && !fs.existsSync(ready); i++) await new Promise((r) => setTimeout(r, 10));
    const self = (async () => { for (let i = 0; i < 150; i++) { await modeAction(ctx, { action: "save_rule", name: `父${i}`, base_version: 0, query: { universe: "watch", change_pct_min: "2" } }, signal); await new Promise((r) => setImmediate(r)); } })();
    await Promise.all([child, self]);
    const store = JSON.parse(fs.readFileSync(path.join(ctx.dataRoot, "mode-studio.json"), "utf8")) as { rules: { name: string }[] };
    assert.equal(store.rules.filter((r) => r.name.startsWith("子")).length, 150);
    assert.equal(store.rules.length, 300);
  } finally { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("模式观察:另一个进程正在观察时,手动观察说明在忙;后台定时观察这一轮让出去,不重复跑、不记失败", async () => {
  const ctx = tmpCtx();
  let holder: ChildProcess | null = null;
  try {
    const saved = await modeAction(ctx, { action: "save_rule", name: "量能", base_version: 0, query: { universe: "watch", amount_min: "1" } }, signal);
    const rule = saved.rules[0]!;
    const withCombo = await modeAction(ctx, { action: "save_combination", name: "组合", base_version: 0, rules: [{ id: rule.id, version: 1 }], limit: 5 }, signal);
    const combo = withCombo.combinations[0]!;
    await modeAction(ctx, { action: "track", id: combo.id, version: 1, enabled: true }, signal);
    holder = await hold(path.join(ctx.dataRoot, "mode-studio-observe.owner"));
    await assert.rejects(modeAction(ctx, { action: "observe", id: combo.id, version: 1 }, signal), /已有模式观察正在取数/);
    await tickModes(ctx, signal);
    const store = JSON.parse(fs.readFileSync(path.join(ctx.dataRoot, "mode-studio.json"), "utf8")) as { runs: unknown[]; tracking: Record<string, { last_attempt: string | null; error: string | null }> };
    assert.equal(store.runs.length, 0, "没有跑第二份");
    assert.deepEqual(store.tracking[`${combo.id}@1`], { ...store.tracking[`${combo.id}@1`], last_attempt: null, error: null }, "后台这一轮整个让出:不记尝试、不记失败");
  } finally { await kill(holder); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("条件核验:另一个进程正在评估这一轮时跳过,不取数、不改核验与待发通知文件", async () => {
  const ctx = tmpCtx();
  let holder: ChildProcess | null = null;
  try {
    ledgerUpsert(ctx, { kind: "criterion", record: { symbol: "000001", statement: "放量突破", type: "decision_point", status: "pending", rule: { metric: "price", operator: "gte", value: 10 } } });
    holder = await hold(path.join(ctx.dataRoot, "observation-eval.owner"));
    await evaluateObservations(ctx, signal);   // 拿不到锁:直接返回(真取数会因为 python 不存在而报错)
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "observation-checks.json")), false);
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "observation-notices.json")), false);
    // 对照:那个进程没了,这一轮真的去取数(测试里的 python 不存在,取数失败)
    await kill(holder);
    await assert.rejects(evaluateObservations(ctx, signal));
  } finally { await kill(holder); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

const DAY = "2026-10-12";
test("盘中快照:另一个进程正在存这个时点时,手动补存不再取数,说明在忙", async () => {
  const ctx = tmpCtx();
  let holder: ChildProcess | null = null;
  try {
    holder = await hold(path.join(ctx.dataRoot, "shortline", "intraday", ".locks", `${DAY}-1000.capture.owner`));
    let fetched = 0;
    const r = await shortlineIntradayAct(ctx, { action: "capture" }, signal, {
      clock: () => new Date(`${DAY}T10:01:00+08:00`),
      fetch: async () => { fetched++; throw new Error("不该取数"); },
    });
    assert.deepEqual([r.slot, r.ok, r.reason], ["10:00", false, CAPTURE_BUSY]);
    assert.equal(fetched, 0);
    assert.deepEqual(readStatus(ctx.dataRoot, DAY), {}, "不替另一个进程记状态");
  } finally { await kill(holder); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("盘中快照状态:两个进程各写各的时点,互不覆盖;快照已存上时晚到的失败不盖掉它", async () => {
  const ctx = tmpCtx();
  try {
    const at = "2026-10-12T02:00:00.000Z";
    const child = runModule(`const { writeStatus } = await import(${mod("finance/shortline/intraday.ts")});
      for (let i = 1; i <= 150; i++) writeStatus(${JSON.stringify(ctx.dataRoot)}, "${DAY}", "09:35", { state: "failed", reason: "x", at: "${at}", tries: i });`);
    const self = (async () => { for (let i = 1; i <= 150; i++) { writeStatus(ctx.dataRoot, DAY, "10:00", { state: "failed", reason: "y", at, tries: i }); await new Promise((r) => setImmediate(r)); } })();
    await Promise.all([child, self]);
    const st = readStatus(ctx.dataRoot, DAY);
    assert.equal(st["09:35"]?.tries, 150);
    assert.equal(st["10:00"]?.tries, 150);
    // 另一个进程刚把 11:30 存上:这边晚到的失败不能把状态改成失败
    writeStatus(ctx.dataRoot, DAY, "11:30", { state: "saved", at, tries: 1 });
    fs.writeFileSync(path.join(ctx.dataRoot, "shortline", "intraday", DAY, "1130.json"), "{}");
    writeStatus(ctx.dataRoot, DAY, "11:30", { state: "failed", reason: "晚到", at, tries: 2 });
    assert.equal(readStatus(ctx.dataRoot, DAY)["11:30"]?.state, "saved");
  } finally { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});
