import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { pruneRawResponses, pruneRawRing, rawRetentionPolicy, rawRingPolicy } from "../src/raw_retention.ts";

const DAY = 24 * 3600 * 1000;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "raw-ret-"));
  const raw = path.join(root, "mcp", "default", "raw");
  fs.mkdirSync(raw, { recursive: true });
  fs.mkdirSync(path.join(root, "snapshots"), { recursive: true });
  const now = Date.now();
  const put = (name: string, ageDays: number, size = 10, dir = raw) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, "x".repeat(size));
    const t = new Date(now - ageDays * DAY);
    fs.utimesSync(f, t, t);
    return f;
  };
  return { root, raw, now, put };
}

test("配置:默认 7 天 / 2 GB,可用环境变量调整或关闭", () => {
  assert.deepEqual(rawRetentionPolicy({}), { enabled: true, maxAgeDays: 7, maxTotalBytes: 2048 * 1024 * 1024 });
  assert.deepEqual(rawRetentionPolicy({ VRA_RAW_RETENTION_DAYS: "3", VRA_RAW_MAX_MB: "1" }), { enabled: true, maxAgeDays: 3, maxTotalBytes: 1024 * 1024 });
  assert.equal(rawRetentionPolicy({ VRA_RAW_RETENTION: "off" }).enabled, false);
  assert.equal(rawRetentionPolicy({ VRA_RAW_RETENTION_DAYS: "abc" }).maxAgeDays, 7, "非法值回落默认");
});

test("超过保留天数的删除;仍被快照引用的原始文件保留", async () => {
  const { root, raw, now, put } = setup();
  const old = put("a_old.json", 10);
  const referenced = put("b_ref.json", 30);
  const fresh = put("c_new.json", 1);
  fs.writeFileSync(path.join(root, "snapshots", "ep-1.json"), JSON.stringify({ schema: 1, payload: { out_dir: "mcp/default",
    envelope: { evidence: [{ raw_ref: "raw/b_ref.json" }] } } }));
  const r = await pruneRawResponses(root, { enabled: true, maxAgeDays: 7, maxTotalBytes: 0 }, now);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(referenced), true);
  assert.equal(fs.existsSync(fresh), true);
  assert.equal(r.removed, 1);
  assert.equal(r.protected, 1);
  assert.ok(fs.existsSync(raw));
});

test("文件名带 + 的原文(计算型端点「eastmoney+calc」落的盘)被快照引用时同样保留", async () => {
  const { root, now, put } = setup();
  const referenced = put("extracted_tdx+calc__daily_readings_1.json", 30);
  const other = put("tdx+calc__daily_readings_2.json", 30);
  fs.writeFileSync(path.join(root, "snapshots", "ep-1.json"), JSON.stringify({ schema: 1, payload: { out_dir: "mcp/default",
    envelope: { evidence: [{ raw_ref: "raw/extracted_tdx+calc__daily_readings_1.json" }] } } }));
  await pruneRawResponses(root, { enabled: true, maxAgeDays: 7, maxTotalBytes: 0 }, now);
  assert.equal(fs.existsSync(referenced), true);
  assert.equal(fs.existsSync(other), false);
});

test("总量超过上限时从最旧的未引用文件开始删,直到降到上限以内", async () => {
  const { root, put, now } = setup();
  const f1 = put("1.json", 3, 100);
  const f2 = put("2.json", 2, 100);
  const f3 = put("3.json", 1, 100);
  const r = await pruneRawResponses(root, { enabled: true, maxAgeDays: 7, maxTotalBytes: 150 }, now);
  assert.equal(fs.existsSync(f1), false);
  assert.equal(fs.existsSync(f2), false);
  assert.equal(fs.existsSync(f3), true);
  assert.equal(r.removedBytes, 200);
  assert.equal(r.keptBytes, 100);
});

test("不跟随符号链接、不碰研究运行目录、关闭时什么都不删", { skip: process.platform === "win32" }, async () => {
  const { root, put, now } = setup();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "raw-outside-"));
  const victim = put("victim.json", 30, 10, outside);
  fs.symlinkSync(victim, path.join(root, "mcp", "default", "raw", "link.json"));
  fs.mkdirSync(path.join(root, "mcp", "evil"), { recursive: true });
  fs.symlinkSync(outside, path.join(root, "mcp", "evil", "raw"));
  fs.mkdirSync(path.join(root, "runs", "r1", "raw"), { recursive: true });
  const runRaw = put("run.json", 30, 10, path.join(root, "runs", "r1", "raw"));
  const old = put("old.json", 30);
  assert.equal((await pruneRawResponses(root, { enabled: false, maxAgeDays: 7, maxTotalBytes: 1 }, now)).removed, 0);
  assert.equal(fs.existsSync(old), true);
  await pruneRawResponses(root, { enabled: true, maxAgeDays: 7, maxTotalBytes: 1 }, now);
  assert.equal(fs.existsSync(victim), true);
  assert.equal(fs.existsSync(runRaw), true);
  assert.equal(fs.existsSync(old), false);
});

test("环形保留:配置默认 1000、可关;只留最新 N 个未引用文件,快照引用的不算名额、一律保留", async () => {
  assert.deepEqual(rawRingPolicy({}), { keep: 1000, every: 200 });
  assert.equal(rawRingPolicy({ VRA_RAW_RING: "0" }).keep, 0);
  assert.equal(rawRingPolicy({ VRA_RAW_RETENTION: "off" }).keep, 0);
  assert.deepEqual(rawRingPolicy({ VRA_RAW_RING: "3" }), { keep: 3, every: 1 });
  const { root, put } = setup();
  const files = [5, 4, 3, 2, 1].map((age, i) => put(`f${i}.json`, age / 1000, 10));   // f0 最旧 … f4 最新
  const referenced = put("ref.json", 9);
  fs.writeFileSync(path.join(root, "snapshots", "ep-1.json"), JSON.stringify({ schema: 1, payload: { out_dir: "mcp/default",
    envelope: { evidence: [{ raw_ref: "raw/ref.json" }] } } }));
  const other = path.join(root, "mcp", "other", "raw");
  fs.mkdirSync(other, { recursive: true });
  const untouched = put("o.json", 9, 10, other);
  const r = await pruneRawRing(root, "default", 2);
  assert.equal(r.removed, 3);
  assert.equal(r.protected, 1);
  assert.deepEqual(files.map(f => fs.existsSync(f)), [false, false, false, true, true]);
  assert.equal(fs.existsSync(referenced), true);
  assert.equal(fs.existsSync(untouched), true, "只动指定会话");
  // 快照换了引用(原子替换,缓存按修改时间 / 大小 / inode 失效):原来被保护的文件变成普通文件
  const tmp = path.join(root, "snapshots", "ep-1.json.tmp");
  fs.writeFileSync(tmp, JSON.stringify({ schema: 1, payload: { out_dir: "mcp/default", envelope: { evidence: [{ raw_ref: "raw/f4.json" }] } } }));
  fs.renameSync(tmp, path.join(root, "snapshots", "ep-1.json"));
  const r2 = await pruneRawRing(root, "default", 1);
  assert.equal(fs.existsSync(referenced), false, "不再被引用且最旧 → 删除");
  assert.equal(fs.existsSync(files[4]!), true, "现在被引用");
  assert.equal(fs.existsSync(files[3]!), true, "未引用里最新的一个");
  assert.equal(r2.protected, 1);
  // 非法会话名 / 关闭:什么都不做
  assert.equal((await pruneRawRing(root, "../x", 1)).scanned, 0);
  assert.equal((await pruneRawRing(root, "default", 0)).scanned, 0);
});

test("环形保留按取数器文件名里的时间戳排新旧(不逐个查修改时间);非取数器格式的才看修改时间", async () => {
  const { root, put } = setup();
  // 文件名时间戳和修改时间故意相反:按名字,a 最旧、c 最新
  const a = put("tencent_q_20261216T093000000001_11_00aa.json", 0);
  const b = put("tencent_q_20261216T100000000001_11_00bb.json", 1);
  const c = put("extracted_tencent_q_20261216T110000000001_11_00cc.json", 2);
  const odd = put("legacy.json", 30);   // 不是取数器格式:按修改时间,30 天前最旧
  const r = await pruneRawRing(root, "default", 2);
  assert.equal(r.scanned, 4);
  assert.equal(r.removed, 2);
  assert.equal(r.removedBytes, 20);
  assert.deepEqual([a, b, c, odd].map((f) => fs.existsSync(f)), [false, true, true, false]);
});
