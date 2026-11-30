import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { pruneRawResponses, rawRetentionPolicy } from "../src/raw_retention.ts";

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
