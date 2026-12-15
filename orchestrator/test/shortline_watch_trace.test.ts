/**
 * 盯盘回放按可见时刻截断、现场天梯变化（watch_trace.ts）。搬自网站版 0d75022a 的 shortline_observation.test.ts 里盯盘那两例。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import type { ServiceContext } from "../src/service.ts";
import { universeFile } from "../src/finance/shortline/theme_universe.ts";
import { marketTrace, watchTrace } from "../src/finance/shortline/watch_trace.ts";
import { appendFrame, resetReplay, watchReplay, type ReplayFrame } from "../src/finance/shortline/watch_replay.ts";
import { alertsFile } from "../src/finance/shortline/watch.ts";

const date = "2026-12-10";
const stock = (code: string, boards = 1) => ({ name: `公开样本${code}`, code, boards, tags: ["题材甲"] });
const ctxOf = (): ServiceContext => ({ repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "watch-trace-")), python: "python3", node: process.execPath });

test("回放按可见时刻截断，尾盘 501 条不挤掉上午记录，天梯变化不带行情池和回填帧", async () => {
  const ctx = ctxOf();
  resetReplay();
  try {
    const frame = { t: "09:35", at: `${date}T09:38:01+08:00`, board_ladder: { date, total: 1, levels: [{ stocks: [stock("000001")] }] }, pool: { holdings: ["敏感"] } } as unknown as ReplayFrame;
    assert.deepEqual(marketTrace([frame], date, "09:30", "09:36").rows, [], "09:38 才采到的帧,09:36 看不到");
    const trace = marketTrace([frame, { ...frame, rebuilt: true }], date, "09:30", "09:39");
    assert.equal(trace.rows.length, 1, "回填帧不进天梯变化");
    assert.equal(trace.rows[0]?.at, "09:38:01");
    assert.doesNotMatch(JSON.stringify(trace), /敏感/);
    appendFrame(ctx.dataRoot, date, frame, 5);
    const index = await watchReplay(ctx, { date });
    assert.ok("times" in index);
    assert.deepEqual(index.times, ["09:38"], "时间轴按真正采集的那一分钟");
    await assert.rejects(watchReplay(ctx, { date, time: "09:36" }), /没有回放帧/);
    const file = alertsFile(ctx.dataRoot, date);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${Array.from({ length: 502 }, (_, i) => JSON.stringify({ ts: i ? "14:55:20" : "09:33:11", code: "000001", kind: "封板", msg: "测试", sources: ["昨日梯队"] })).join("\n")}\n`);
    const r = await watchReplay(ctx, { date, time: "09:38" });
    assert.ok("alerts" in r);
    assert.deepEqual(r.alerts.map((x) => x.ts), ["09:33:11"]);
  } finally { resetReplay(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("回放分时只含可见快照，历史名单不串用收盘后版本，缺名单仍能读分时", async () => {
  const ctx = ctxOf(), topic = "pt02003554";
  resetReplay();
  try {
    for (const [t, pct] of [["10:20", 1.3], ["10:30", null], ["10:31", 8.1]] as const) {
      const frame = { t, at: `${date}T${t}:03+08:00`, themes: [{ code: topic, name: "题材甲", pct, level: 2 }], pool: { holdings: ["敏感"] } } as unknown as ReplayFrame;
      appendFrame(ctx.dataRoot, date, frame, 5);
    }
    const query = { date, time: "10:30", from: "09:15", topic };
    const bare = await watchTrace(ctx, query);
    assert.ok("minute" in bare);
    assert.deepEqual(bare.minute?.points, [{ time: "10:20", pct: 1.3 }]);
    assert.equal(bare.members, null);
    for (const day of ["2026-12-09", date]) {
      const file = universeFile(ctx.dataRoot, day);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ schema: 1, date: day, built_at: `${day}T15:30:00+08:00`, themes: [{ name: "题材甲", code: topic, members: ["sz000001"] }], stocks: { sz000001: [day === date ? "收盘才看得到" : "历史成分", null, null, null] } }));
    }
    const got = await watchTrace(ctx, query);
    assert.ok("members" in got);
    assert.equal(got.members?.others[0]?.name, "历史成分");
    assert.doesNotMatch(JSON.stringify(got), /收盘才看得到|敏感|8\.1/);
  } finally { resetReplay(); fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});

test("现场天梯变化:参数不对直接拒绝,还没到的日子不给", async () => {
  const ctx = ctxOf();
  try {
    await assert.rejects(watchTrace(ctx, { date, from: "10:00", time: "09:00" }), /有效时段/);
    await assert.rejects(watchTrace(ctx, { date, from: "09:00", time: "10:00", topic: "../x" }), /题材代码/);
    await assert.rejects(watchTrace(ctx, { date: "2099-01-02", from: "09:00", time: "10:00" }), /暂无该日/);
  } finally { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); }
});
