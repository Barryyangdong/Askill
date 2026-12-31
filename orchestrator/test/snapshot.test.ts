import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { SNAPSHOT_SCHEMA, listSnapshots, pruneSnapshots, readSnapshot, registerServedFromSnapshot, resetSnapshotMemory, servedFromSnapshot, snapshotKey, snapshotMemoryStats, snapshotUsable, writeSnapshot } from "../src/snapshot.ts";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "vra-snap-"));
const ok = () => true;
const META = { endpoint: "fetch_quote", symbol: "300308" };

test("快照内存按数据根隔离，等价根路径仍使用同一份缓存", () => {
  resetSnapshotMemory();
  const a = tmp(), b = tmp(), k = snapshotKey("ep", "s");
  try {
    writeSnapshot(a, k, META, { owner: "a" }, ok);
    assert.equal(readSnapshot(b, k), null, "空 B 根不能读到 A 的内存快照");
    writeSnapshot(b, k, META, { owner: "b" }, ok);
    assert.equal(readSnapshot<{ owner: string }>(a, k)?.payload.owner, "a");
    assert.equal(readSnapshot<{ owner: string }>(path.join(a, "unused", ".."), k)?.payload.owner, "a");
    assert.equal(readSnapshot<{ owner: string }>(b, k)?.payload.owner, "b");
    resetSnapshotMemory();
    assert.equal(readSnapshot<{ owner: string }>(b, k)?.payload.owner, "b");
    assert.equal(readSnapshot<{ owner: string }>(a, k)?.payload.owner, "a", "磁盘回填内存也必须隔离");
  } finally {
    resetSnapshotMemory();
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  }
});

test("🔴 默认读上次的快照 —— 页面打开不该把依赖的端点全跑一遍(慢且费钱)", () => {
  resetSnapshotMemory();
  const root = tmp();
  const k = snapshotKey("fetch_quote", "300308", { limit: 1 });
  assert.equal(readSnapshot(root, k), null, "还没存过 → null,调用方去真取");
  writeSnapshot(root, k, META, { v: 1 }, ok);
  resetSnapshotMemory(); // 清掉内存层,证明**跨重启**也在
  const hit = readSnapshot<{ v: number }>(root, k);
  assert.equal(hit?.payload.v, 1);
  assert.ok(hit?.fetched_at, "必须带取数时刻 —— 拿旧数据不说是旧的等于骗人");
});

test("🔴 失败与空结果不写快照 —— 一次网络抖动被记住就再也不会自愈", () => {
  resetSnapshotMemory();
  const root = tmp();
  const k = snapshotKey("fetch_quote", "300308");
  const valid = (p: { evidence: unknown[] }) => p.evidence.length > 0;
  assert.equal(writeSnapshot(root, k, META, { evidence: [] }, valid), null, "空结果不该被写下来");
  assert.equal(readSnapshot(root, k), null);
  assert.ok(writeSnapshot(root, k, META, { evidence: [1] }, valid), "真取到了才写");
  assert.ok(readSnapshot(root, k));
});

test("🔴 参数进键:同一端点取不同参数是不同的数据,不能共用一把键", () => {
  const a = snapshotKey("ep", "300308", { limit: 10 });
  const b = snapshotKey("ep", "300308", { limit: 20 });
  const c = snapshotKey("ep", "000001", { limit: 10 });
  assert.notEqual(a, b, "参数不同 → 不同键");
  assert.notEqual(a, c, "主体不同 → 不同键");
  // 键名顺序不该影响结果,否则 {a,b} 与 {b,a} 各存一份、互相看不见
  assert.equal(snapshotKey("ep", "s", { a: 1, b: 2 }), snapshotKey("ep", "s", { b: 2, a: 1 }));
  assert.match(a, /^ep-[0-9a-f]{12}$/, "前缀留可读端点名,便于人工翻目录");
});

test("结构版本变了旧快照自动作废(不会拿新代码读旧形状)", () => {
  resetSnapshotMemory();
  const root = tmp();
  const k = snapshotKey("ep", "s");
  writeSnapshot(root, k, META, { v: 1 }, ok);
  const f = path.join(root, "snapshots", `${k}.json`);
  const d = JSON.parse(fs.readFileSync(f, "utf8")) as { schema: number };
  d.schema = SNAPSHOT_SCHEMA + 1;
  fs.writeFileSync(f, JSON.stringify(d));
  resetSnapshotMemory();
  assert.equal(readSnapshot(root, k), null, "版本对不上就当没有,重新取");
});

test("手改坏的快照文件不许当成数据用", () => {
  resetSnapshotMemory();
  const root = tmp();
  const k = snapshotKey("ep", "s");
  writeSnapshot(root, k, META, { v: 1 }, ok);
  const f = path.join(root, "snapshots", `${k}.json`);
  for (const bad of ["{ 不是 JSON", "[]", '{"schema":1}']) {
    fs.writeFileSync(f, bad);
    resetSnapshotMemory();
    assert.equal(readSnapshot(root, k), null, `坏内容不该被当数据:${bad}`);
  }
});

test("非法快照键拼不出目录穿越", () => {
  const root = tmp();
  for (const k of ["../evil", "a/b", "/abs", "../../etc/passwd"]) {
    assert.throws(() => readSnapshot(root, k), /非法快照键/, `应拒 ${k}`);
  }
  // ⚠️ `".."` **不在**拒绝之列,而且这是对的:拼上 `.json` 后是目录里一个叫 `...json` 的普通文件,
  //    不构成穿越。(我第一版把它列进去了 —— 是**预期写错**不是代码错,实测后改的测试。)
  assert.equal(readSnapshot(root, ".."), null);
});

test("快照目录或文件是符号链接时不读也不写,外面的文件保持不变(第四轮审计 A3)", () => {
  resetSnapshotMemory();
  const root = tmp(), outside = tmp();
  const k = snapshotKey("a", "s");
  fs.symlinkSync(outside, path.join(root, "snapshots"), "dir");
  assert.equal(writeSnapshot(root, k, { endpoint: "a", symbol: "s" }, { v: 1 }, ok), null);
  assert.deepEqual(fs.readdirSync(outside), [], "不该跟着链接写到数据目录外面");
  fs.writeFileSync(path.join(outside, `${k}.json`), JSON.stringify({ schema: SNAPSHOT_SCHEMA, key: k, endpoint: "a", symbol: "s", fetched_at: new Date().toISOString(), payload: { v: 666 } }));
  assert.equal(readSnapshot(root, k), null);
  assert.deepEqual(listSnapshots(root), []);
  // 目录正常、叶子文件是链接:同样不读不写
  const root2 = tmp();
  fs.mkdirSync(path.join(root2, "snapshots"), { recursive: true });
  const victim = path.join(outside, "victim.json");
  fs.writeFileSync(victim, "keep");
  fs.symlinkSync(victim, path.join(root2, "snapshots", `${k}.json`));
  assert.equal(readSnapshot(root2, k), null);
  assert.equal(writeSnapshot(root2, k, { endpoint: "a", symbol: "s" }, { v: 1 }, ok), null);
  assert.equal(fs.readFileSync(victim, "utf8"), "keep");
});

test("列出快照:按时间倒序,带端点与取数时刻(界面要显示'这页的数据是什么时候的')", () => {
  resetSnapshotMemory();
  const root = tmp();
  writeSnapshot(root, snapshotKey("a", "s"), { endpoint: "a", symbol: "s" }, { v: 1 }, ok);
  writeSnapshot(root, snapshotKey("b", "s"), { endpoint: "b", symbol: "s" }, { v: 2 }, ok);
  const list = listSnapshots(root);
  assert.equal(list.length, 2);
  assert.ok(list.every((x) => x.fetched_at && x.endpoint));
  assert.ok(list[0]!.fetched_at >= list[1]!.fetched_at, "倒序");
  assert.deepEqual(listSnapshots(tmp()), [], "没有快照目录时返回空表,不抛错");
});

test("🔴 一致性策略:光有 refresh 布尔不够 —— MCP / 体检会被永久旧快照坑", () => {
  const fresh = { schema: 1, key: "k", endpoint: "e", symbol: "s", fetched_at: new Date().toISOString(), payload: 1 };
  const old = { ...fresh, fetched_at: new Date(Date.now() - 3600_000).toISOString() };

  // prefer_cache 不给上限 = 任意年代都收(界面默认:打开就是上次的)
  assert.equal(snapshotUsable(old, { mode: "prefer_cache" }), true);
  // 给了上限就按上限
  assert.equal(snapshotUsable(old, { mode: "prefer_cache", max_age_ms: 60_000 }), false);
  assert.equal(snapshotUsable(fresh, { mode: "prefer_cache", max_age_ms: 60_000 }), true);
  // fresh 一律不收 —— 体检的网络探针必须走这条,否则会把历史上的一次成功报成"当前网络健康"
  assert.equal(snapshotUsable(fresh, { mode: "fresh" }), false);
  // cache_only:有就用
  assert.equal(snapshotUsable(old, { mode: "cache_only" }), true);
  assert.equal(snapshotUsable(null, { mode: "cache_only" }), false);
});

test("电脑的钟走快过、后来校准回来了:取到的时刻写着「将来」的快照不算新的,差一分钟以内照用", () => {
  const at = (aheadMs: number) => ({ schema: 1, key: "k", endpoint: "e", symbol: "s", fetched_at: new Date(Date.now() + aheadMs).toISOString(), payload: 1 });
  const off = registerServedFromSnapshot(() => ({ max_age_ms: 60_000 }));
  try {
    for (const [ahead, usable] of [[30_000, true], [8 * 3600_000, false]] as const) {
      assert.equal(snapshotUsable(at(ahead), { mode: "prefer_cache" }, 300_000), usable);
      assert.equal(snapshotUsable(at(ahead), { mode: "prefer_cache", max_age_ms: 60_000 }), usable);
      assert.equal(servedFromSnapshot(at(ahead), "x", "k"), usable, "后台备好的那种也一样");
    }
  } finally { off(); }
});

test("🔴 端点声明的上限调用方放宽不了 —— 那是数据本身的性质,不是调用方的偏好", () => {
  const old = { schema: 1, key: "k", endpoint: "e", symbol: "s", fetched_at: new Date(Date.now() - 3600_000).toISOString(), payload: 1 };
  // 端点说"从不缓存"(0):调用方就算不给上限也不能用
  assert.equal(snapshotUsable(old, { mode: "prefer_cache" }, 0), false);
  // 端点说 5 分钟:调用方想放宽到 1 天也没用 —— 取两者更严的
  assert.equal(snapshotUsable(old, { mode: "prefer_cache", max_age_ms: 86_400_000 }, 300_000), false);
  // 反过来,调用方要求更严时按调用方的
  const recent = { ...old, fetched_at: new Date(Date.now() - 120_000).toISOString() };
  assert.equal(snapshotUsable(recent, { mode: "prefer_cache" }, 300_000), true);
  assert.equal(snapshotUsable(recent, { mode: "prefer_cache", max_age_ms: 60_000 }, 300_000), false);
});

test("🔴 快照键要**递归**规范化:嵌套对象键序不同是同一个查询,不能各存一份", () => {
  assert.equal(
    snapshotKey("ep", "s", { a: { x: 1, y: 2 }, b: [1, 2] }),
    snapshotKey("ep", "s", { b: [1, 2], a: { y: 2, x: 1 } }),
    "嵌套键序不该影响结果(第一版只排了第一层)",
  );
  // 数组顺序是语义的一部分,不能一起排掉
  assert.notEqual(snapshotKey("ep", "s", { a: [1, 2] }), snapshotKey("ep", "s", { a: [2, 1] }));
});

test("内存层不只涨不落:过期就删,总量有上限,超大的单份不进内存层;remember:false 读完就丢", (t) => {
  resetSnapshotMemory();
  const root = tmp();
  const clock = { now: Date.parse("2026-12-15T08:00:00Z") };
  t.mock.method(Date, "now", () => clock.now);
  try {
    // 每份约 1MB:写 40 份,内存层合计不超过 32MB,最早写的先被挤掉(读它要回磁盘,内容照旧)
    const big = "x".repeat(1024 * 1024);
    for (let i = 0; i < 40; i++) writeSnapshot(root, snapshotKey("ep", "s", { i }), META, { i, big }, ok);
    const full = snapshotMemoryStats();
    assert.ok(full.bytes <= 32 * 1024 * 1024 && full.entries < 40, JSON.stringify(full));
    assert.equal(readSnapshot<{ i: number }>(root, snapshotKey("ep", "s", { i: 0 }))?.payload.i, 0, "挤掉的回磁盘读");
    // 过了 60 秒没人再读:下一次读任何一份时把过期的全删掉
    clock.now += 61_000;
    readSnapshot(root, snapshotKey("ep", "s", { i: 39 }), { remember: false });
    assert.deepEqual(snapshotMemoryStats(), { entries: 0, bytes: 0 });
    // remember:false 读完不留
    readSnapshot(root, snapshotKey("ep", "s", { i: 5 }), { remember: false });
    assert.equal(snapshotMemoryStats().entries, 0);
    readSnapshot(root, snapshotKey("ep", "s", { i: 5 }));
    assert.equal(snapshotMemoryStats().entries, 1);
    // 单份超过 4MB 的不进内存层
    writeSnapshot(root, snapshotKey("ep", "huge"), META, { big: "y".repeat(5 * 1024 * 1024) }, ok);
    assert.equal(snapshotMemoryStats().entries, 1);
    assert.equal(readSnapshot<{ big: string }>(root, snapshotKey("ep", "huge"))?.payload.big.length, 5 * 1024 * 1024);
    assert.equal(snapshotMemoryStats().entries, 1);
    // 同一份重写:按新的字节数记,不重复累加
    const before = snapshotMemoryStats().bytes;
    writeSnapshot(root, snapshotKey("ep", "s", { i: 5 }), META, { i: 5, big }, ok);
    writeSnapshot(root, snapshotKey("ep", "s", { i: 5 }), META, { i: 5, big }, ok);
    assert.equal(snapshotMemoryStats().bytes, before);
  } finally {
    resetSnapshotMemory();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("久不用的快照被清掉:读过的留着、读不改快照文件的修改时刻,别的文件不碰", async () => {
  resetSnapshotMemory();
  const root = tmp();
  try {
    const keys = ["a", "b", "c"].map((s) => snapshotKey("tx_kline", s, { day: s }));
    for (const k of keys) writeSnapshot(root, k, META, { k }, ok);
    const dir = path.join(root, "snapshots");
    const old = new Date(Date.now() - 30 * 86400_000);
    for (const k of keys) fs.utimesSync(path.join(dir, `${k}.json`), old, old);
    fs.writeFileSync(path.join(dir, "theme_universe-2026-01-05.json"), "{}");
    fs.utimesSync(path.join(dir, "theme_universe-2026-01-05.json"), old, old);
    resetSnapshotMemory();
    const before = fs.statSync(path.join(dir, `${keys[0]}.json`)).mtimeMs;
    assert.ok(readSnapshot(root, keys[0]!), "读得到");
    assert.equal(fs.statSync(path.join(dir, `${keys[0]}.json`)).mtimeMs, before, "读不能改快照文件的修改时刻(别处靠它判断数据变没变)");
    assert.ok(fs.existsSync(path.join(dir, ".used", keys[0]!)), "用过记在旁边");

    const r = await pruneSnapshots(root, { enabled: true, maxIdleDays: 7, maxTotalBytes: 0 });
    assert.equal(r.removed, 2);
    assert.ok(fs.existsSync(path.join(dir, `${keys[0]}.json`)), "最近读过的留着");
    assert.ok(!fs.existsSync(path.join(dir, `${keys[1]}.json`)) && !fs.existsSync(path.join(dir, `${keys[2]}.json`)), "久不用的删掉");
    assert.ok(fs.existsSync(path.join(dir, "theme_universe-2026-01-05.json")), "不是快照键命名的文件不碰");
    assert.ok(!fs.existsSync(path.join(dir, ".used", keys[1]!)), "删掉的快照不留记号");
    resetSnapshotMemory();
    assert.equal(readSnapshot(root, keys[1]!), null, "删了就是没有,调用方会重新取");

    const off = await pruneSnapshots(root, { enabled: false, maxIdleDays: 1, maxTotalBytes: 1 });
    assert.equal(off.removed, 0, "关掉时什么都不删");
  } finally {
    resetSnapshotMemory();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("快照总量超过上限时从最久没用的删起", async () => {
  resetSnapshotMemory();
  const root = tmp();
  try {
    const dir = path.join(root, "snapshots");
    const keys = [0, 1, 2].map((i) => snapshotKey("tx_board_series", "", { i }));
    keys.forEach((k, i) => {
      writeSnapshot(root, k, META, { pad: "x".repeat(1000) }, ok);
      const t = new Date(Date.now() - (3 - i) * 3600_000);   // keys[0] 最久没用
      fs.utimesSync(path.join(dir, `${k}.json`), t, t);
    });
    const size = fs.statSync(path.join(dir, `${keys[0]}.json`)).size;
    const r = await pruneSnapshots(root, { enabled: true, maxIdleDays: 7, maxTotalBytes: size * 2 + 10 });
    assert.equal(r.removed, 1);
    assert.ok(!fs.existsSync(path.join(dir, `${keys[0]}.json`)), "最久没用的先删");
    assert.ok(fs.existsSync(path.join(dir, `${keys[1]}.json`)) && fs.existsSync(path.join(dir, `${keys[2]}.json`)));
    assert.ok(r.keptBytes <= size * 2 + 10);
  } finally {
    resetSnapshotMemory();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
