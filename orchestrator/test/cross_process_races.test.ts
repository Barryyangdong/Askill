/**
 * 双进程形态下的读改写竞态(页面在本机 API 进程、持续监测与定时任务在后台进程):
 * 条件核验、盘中快照状态都用内核锁(process_ownership.ts)跨进程互斥。这里用真子进程验证。
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import "../src/finance/register.ts";
import { evaluateObservations } from "../src/finance/observation_rules.ts";
import { CAPTURE_BUSY, readStatus, shortlineIntradayAct, writeStatus } from "../src/finance/shortline/intraday.ts";
import { withOwnershipLock, OwnershipLockTimeout } from "../src/process_ownership.ts";
import { ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { coordination } from "../src/coordination.ts";
import { coordFiles, useMemoryCoordination } from "./helpers/memory_coordination.ts";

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

test("条件核验:另一个进程正在评估这一轮时跳过,不取数、不改核验与待发通知文件", async () => {
  const ctx = tmpCtx();
  let holder: ChildProcess | null = null;
  try {
    await ledgerUpsert(ctx, { kind: "criterion", record: { symbol: "000001", statement: "放量突破", type: "decision_point", status: "pending", rule: { metric: "price", operator: "gte", value: 10 } } });
    holder = await hold(path.join(ctx.dataRoot, "observation-eval.owner"));
    await evaluateObservations(ctx, signal);   // 拿不到锁:直接返回(真取数会因为 python 不存在而报错)
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "observation-checks.json")), false);
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "observation-notices.json")), false);
    // 对照:那个进程没了,这一轮真的去取数(测试里的 python 不存在,取数失败)
    await kill(holder);
    await assert.rejects(evaluateObservations(ctx, signal));
  } finally { await kill(holder); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("条件核验:占位换成别的实现,别处占着时照样跳过;数据目录下不落占位文件", async () => {
  const ctx = tmpCtx();
  const mem = useMemoryCoordination();
  try {
    await ledgerUpsert(ctx, { kind: "criterion", record: { symbol: "000001", statement: "放量突破", type: "decision_point", status: "pending", rule: { metric: "price", operator: "gte", value: 10 } } });
    const other = await coordination(ctx.dataRoot).tryHold("observation-eval");
    assert.ok(other);
    await evaluateObservations(ctx, signal);
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "observation-checks.json")), false);
    await other();
    await assert.rejects(evaluateObservations(ctx, signal));
    assert.equal(mem.holds.size, 0, "出错也归还");
    assert.deepEqual(coordFiles(ctx.dataRoot), []);
  } finally { mem.restore(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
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
