import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { pruneRawResponses, pruneRawRing, rawRefCacheStats, rawRetentionPolicy, rawRingPolicy } from "../src/raw_retention.ts";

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

test("环形保留按文件名认引用:只认本会话 raw 目录的引用,别的会话里同名文件被引用不算本会话的保护", async () => {
  const { root, put } = setup();
  const name = "tencent_q_20261216T093000000001_11_00aa.json";
  const mine = put(name, 0);
  put("tencent_q_20261216T100000000001_11_00bb.json", 0);
  put("tencent_q_20261216T110000000001_11_00cc.json", 0);
  const other = path.join(root, "mcp", "other", "raw");
  fs.mkdirSync(other, { recursive: true });
  const theirs = put(name, 0, 10, other);
  // 快照引用的是 other 会话里的同名文件(以及一个解析到 raw 目录外的 raw/..)
  fs.writeFileSync(path.join(root, "snapshots", "ep-o.json"), JSON.stringify({ schema: 1, payload: { out_dir: "mcp/other",
    envelope: { evidence: [{ raw_ref: `raw/${name}` }, { raw_ref: "raw/.." }] } } }));
  const r = await pruneRawRing(root, "default", 2);
  assert.equal(r.protected, 0);
  assert.equal(r.removed, 1);
  assert.equal(fs.existsSync(mine), false, "本会话的同名文件没被引用,最旧就删");
  assert.equal(fs.existsSync(theirs), true, "别的会话的文件不动");
  // 改成引用本会话的那个:最旧也不删,也不占名额
  fs.writeFileSync(mine, "x");
  fs.writeFileSync(path.join(root, "snapshots", "ep-o.json"), JSON.stringify({ schema: 1, payload: { out_dir: "mcp/default",
    envelope: { evidence: [{ raw_ref: `raw/${name}` }] } } }));
  const r2 = await pruneRawRing(root, "default", 1);
  assert.equal(r2.protected, 1);
  assert.equal(r2.removed, 1);
  assert.equal(fs.existsSync(mine), true, "被引用的永不删");
  assert.equal(fs.existsSync(path.join(root, "mcp", "default", "raw", "tencent_q_20261216T110000000001_11_00cc.json")), true, "未引用里最新的留下");
});

test("环形保留删哪些文件和原来的写法逐个一致(随机目录、随机引用、两种文件名混排、修改时间相同的按名字定先后)", async () => {
  // 原来的写法照搬一份当对照:每个条目拼完整路径,按完整路径比对引用,按时间戳 / 修改时间倒序、再按完整路径倒序
  const STAMP = /_(\d{8}T\d{12})_\d+_[0-9a-f]{4}\.[A-Za-z0-9]+$/;
  const REF = /raw\/[A-Za-z0-9_.+-]+/g;
  const oldPlan = (root: string, keep: number): Set<string> => {
    const dir = path.join(root, "mcp", "default", "raw");
    const refs = new Set<string>();
    const snapDir = path.join(root, "snapshots");
    for (const n of fs.readdirSync(snapDir)) {
      if (!n.endsWith(".json")) continue;
      const text = fs.readFileSync(path.join(snapDir, n), "utf8");
      const outDir = (JSON.parse(text) as { payload?: { out_dir?: string } }).payload?.out_dir;
      if (typeof outDir !== "string" || !outDir) continue;
      const base = path.resolve(root, outDir);
      for (const ref of text.match(REF) ?? []) refs.add(path.resolve(base, ref));
    }
    const files: { file: string; order: string }[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      const file = path.join(dir, e.name);
      const stamp = STAMP.exec(e.name)?.[1];
      if (stamp) { files.push({ file, order: stamp }); continue; }
      const d = new Date(fs.lstatSync(file).mtimeMs + 8 * 3600_000);
      const p2 = (n: number, w = 2) => String(n).padStart(w, "0");
      files.push({ file, order: `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}${p2(d.getUTCMilliseconds(), 3)}000` });
    }
    if (files.length <= keep) return new Set();
    const free = files.filter(f => !refs.has(f.file)).sort((a, b) => (a.order < b.order ? 1 : a.order > b.order ? -1 : a.file < b.file ? 1 : -1));
    return new Set(free.slice(keep).map(f => f.file));
  };
  let seed = 20261221;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let round = 0; round < 12; round++) {
    const { root, raw, put } = setup();
    const other = path.join(root, "mcp", "other", "raw");
    fs.mkdirSync(other, { recursive: true });
    const names: string[] = [];
    const count = 20 + rand(40);
    for (let i = 0; i < count; i++) {
      // 时间戳故意大量重复(同一秒、同一微秒),逼出按名字定先后的分支
      const stamp = `202612${String(10 + rand(3))}T0930${String(rand(3)).padStart(2, "0")}00000${rand(3)}`;
      const name = rand(4) === 0 ? `legacy_${i}.json` : `src+calc_ep_${stamp}_${rand(100)}_${rand(65536).toString(16).padStart(4, "0")}.json`;
      if (names.includes(name)) continue;
      names.push(name);
      put(name, rand(3) / 10);   // 修改时间也只有三档,非取数器格式的同样会撞
      if (rand(3) === 0) put(name, 0, 10, other);   // 别的会话放同名文件
    }
    fs.symlinkSync(path.join(raw, names[0]!), path.join(raw, "link.json"));   // 符号链接不跟随
    fs.mkdirSync(path.join(raw, "sub"));
    for (let s = 0; s < 3; s++) {
      const refs = names.filter(() => rand(3) === 0).map(n => ({ raw_ref: `raw/${n}` }));
      fs.writeFileSync(path.join(root, "snapshots", `ep-${s}.json`), JSON.stringify({ schema: 1, payload: { out_dir: s === 2 ? "mcp/other" : "mcp/default", envelope: { evidence: refs } } }));
    }
    const keep = 1 + rand(15);
    const expected = oldPlan(root, keep);
    const before = new Set(fs.readdirSync(raw).map(n => path.join(raw, n)));
    const otherBefore = fs.readdirSync(other).sort();
    const r = await pruneRawRing(root, "default", keep);
    const gone = new Set([...before].filter(f => !fs.existsSync(f) && !(fs.lstatSync(f, { throwIfNoEntry: false })?.isSymbolicLink())));
    assert.deepEqual([...gone].sort(), [...expected].sort(), `第 ${round} 轮删的文件和原来的写法不一致`);
    assert.equal(r.removed, expected.size);
    assert.deepEqual(fs.readdirSync(other).sort(), otherBefore, "别的会话不动");
    assert.equal(fs.lstatSync(path.join(raw, "link.json")).isSymbolicLink(), true);
  }
});

test("引用缓存只记不同的原始文件:一份快照里几百条证据指向同一个文件,只占一条;保护照旧", async () => {
  const { root, raw, put } = setup();
  const a = put("a_ref.json", 30), b = put("b_ref.json", 30), c = put("c_old.json", 30);
  const before = rawRefCacheStats();
  // 600 条证据引 a、1 条引 b:原来记 601 条路径
  const evidence = [...Array.from({ length: 600 }, () => ({ raw_ref: "raw/a_ref.json" })), { raw_ref: "raw/b_ref.json" }];
  fs.writeFileSync(path.join(root, "snapshots", "ep-many.json"), JSON.stringify({ schema: 1, payload: { out_dir: "mcp/default", envelope: { evidence } } }, null, 2));
  const r = await pruneRawResponses(root, { enabled: true, maxAgeDays: 7, maxTotalBytes: 1 << 30 });
  const after = rawRefCacheStats();
  assert.equal(after.snapshots - before.snapshots, 1);
  assert.equal(after.refs - before.refs, 2, "两个不同的文件,只记两条");
  assert.equal(r.protected, 2);
  assert.deepEqual([fs.existsSync(a), fs.existsSync(b), fs.existsSync(c)], [true, true, false], "被引用的两个都留着,没被引用的照删");
  // 环形清理按文件名认的那一份同样只记不同的,保护也照旧
  for (let i = 0; i < 4; i++) put(`n${i}.json`, i + 1);
  const ring = await pruneRawRing(root, "default", 2);
  assert.equal(ring.protected, 2);
  assert.deepEqual([fs.existsSync(a), fs.existsSync(b)], [true, true]);
  assert.equal(fs.readdirSync(raw).length, 4, "两个被引用的 + 最新的两个");
});
