import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { BackgroundJobs, jobRetention } from "../src/background_jobs.ts";

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse("2026-11-30T00:00:00Z");

function seed(dir: string, n: number, status: string, ageDays: number) {
  const id = `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
  const at = new Date(NOW - ageDays * DAY).toISOString();
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, key: `k${n}`, title: "t", status, created_at: at, updated_at: at, seq: 1, events: [], event_storage: "jsonl" }));
  fs.writeFileSync(path.join(dir, `${id}.events.jsonl`), JSON.stringify({ seq: 1, event: { type: "x" } }) + "\n");
  return id;
}

test("保留策略默认 30 天 / 200 条,可用环境变量调整", () => {
  assert.deepEqual(jobRetention({}), { maxAgeDays: 30, maxFinished: 200 });
  assert.deepEqual(jobRetention({ VRA_JOB_RETENTION_DAYS: "7", VRA_JOB_RETENTION_MAX: "10" }), { maxAgeDays: 7, maxFinished: 10 });
});

test("启动时清理过期的已结束任务记录与事件文件;条数超限时删最旧的;运行中断的不受影响", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-jobs-ret-"));
  const dir = path.join(root, "background-jobs");
  fs.mkdirSync(dir, { recursive: true });
  const old = seed(dir, 1, "completed", 40);
  const oldFailed = seed(dir, 2, "failed", 31);
  const recent = [3, 4, 5].map((n) => seed(dir, n, "completed", n));
  const interrupted = seed(dir, 6, "running", 90);
  const jobs = new BackgroundJobs(root, { retention: { maxAgeDays: 30, maxFinished: 3 }, now: () => NOW });
  try {
    await jobs.prune();
    const ids = (await jobs.list()).map((j) => j.id);
    assert.ok(!ids.includes(old) && !ids.includes(oldFailed));
    for (const f of [old, oldFailed]) {
      assert.equal(fs.existsSync(path.join(dir, `${f}.json`)), false);
      assert.equal(fs.existsSync(path.join(dir, `${f}.events.jsonl`)), false);
    }
    // 没有进程占着的「运行中」被标成 failed、更新时间是此刻:保留
    assert.ok(ids.includes(interrupted));
    // 留 3 条:中断的 + 最近两条;最旧的那条 recent 被按条数删掉
    assert.equal(ids.length, 3);
    assert.ok(ids.includes(recent[0]!) && ids.includes(recent[1]!));
    assert.ok(!ids.includes(recent[2]!));
  } finally { jobs.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("任务结束时也会顺手清理,运行中的任务不会被删", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-jobs-ret2-"));
  const jobs = new BackgroundJobs(root, { retention: { maxAgeDays: 0, maxFinished: 1 } });
  try {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const a = await jobs.start("a", "A", async () => {});
    const running = await jobs.start("r", "R", async () => { await gate; });
    await new Promise((r) => setTimeout(r, 30));
    const b = await jobs.start("b", "B", async () => {});
    await new Promise((r) => setTimeout(r, 30));
    const ids = (await jobs.list()).map((j) => j.id);
    assert.ok(ids.includes(running), "运行中的不删");
    assert.ok(ids.includes(b));
    assert.ok(!ids.includes(a), "超出条数的最旧已结束任务被删");
    release();
    await new Promise((r) => setTimeout(r, 20));
  } finally { jobs.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
