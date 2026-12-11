import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts"; // 测试文件也是入口:插件要先注册
import { ENVELOPE_KEYS, LedgerError, withLock, checkRecord, insertRecords, kinds, listAll, listAllIssues, listRecords, listRecordsChecked, removeRecord, replaceRecords, upsertRecord } from "../src/ledger.ts";
import { assertKnownFormats } from "../src/formats.ts";
import { PLUGIN_SCHEMA } from "../src/plugin.ts";
import { DatabaseSync } from "node:sqlite";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function tmpRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "vra-ledger-"));
}

/** 按种类的 required 造一条最小合法记录(不硬编码字段名 —— 那样加字段时这里会假绿) */
type Prop = { type?: string; enum?: unknown[]; format?: string; minItems?: number; items?: Prop; required?: string[]; properties?: Record<string, Prop> };
function minimalValue(name: string, p: Prop | undefined): unknown {
  if (p?.enum) return p.enum[0];
  if (p?.type === "number" || p?.type === "integer") return 1;
  // 列表字段按 minItems 造够条数,每条再按自己的 required 造(AI 复盘的 sections 至少 1 段)
  if (p?.type === "array") return Array.from({ length: p.minItems ?? 0 }, () => minimalValue("", p.items));
  if (p?.type === "object") return minimalObject(p.required ?? [], p.properties ?? {});
  if (name === "symbol") return "300308";
  if (p?.format === "date") return "2026-09-01";
  return "x";
}
function minimalObject(required: readonly string[], properties: Record<string, Prop>): Record<string, unknown> {
  return Object.fromEntries(required.map((r) => [r, minimalValue(r, properties[r])]));
}
function buildMinimal(kind: string): Record<string, unknown> {
  const def = kinds()[kind]!;
  return minimalObject(def.required, def.properties as Record<string, Prop>);
}

const anyKind = (): string => Object.keys(kinds())[0]!;

/** 直接打开状态数据库(模拟库外改动 / 看库里原样) */
const dbOf = (root: string) => new DatabaseSync(path.join(root, "state", "app.db"));
const rawRows = (root: string, kind: string): string => {
  const db = dbOf(root);
  try {
    return JSON.stringify([db.prepare("SELECT id, pos, body FROM ledger_records WHERE kind = ? ORDER BY pos").all(kind),
      db.prepare("SELECT key, digest, ids FROM ledger_receipts WHERE kind = ? ORDER BY key").all(kind)]);
  } finally { db.close(); }
};
/** 绕过软件直接改库里的一条(用户 / 别的工具改了数据库) */
function tamper(root: string, kind: string, id: string, edit: (r: Record<string, unknown>) => Record<string, unknown>): void {
  const db = dbOf(root);
  try {
    const row = db.prepare("SELECT body FROM ledger_records WHERE kind = ? AND id = ?").get(kind, id) as { body: string };
    db.prepare("UPDATE ledger_records SET body = ? WHERE kind = ? AND id = ?").run(JSON.stringify(edit(JSON.parse(row.body) as Record<string, unknown>)), kind, id);
  } finally { db.close(); }
}

test("清仓名称备注可选、真实保存重读，旧记录兼容，长备注不截断而明确拒绝", async () => {
  const root = tmpRoot();
  const base = { symbol: "600519", closed_at: "2026-09-01", price: 1200, shares: 1, cost: 1000 };
  await upsertRecord(root, "closed_position", base);
  const saved = await upsertRecord(root, "closed_position", { ...base, name: "贵州茅台", note: "核对中报后复盘" });
  assert.equal((await listRecords(root, "closed_position")).find(r => r.id === saved.id)?.note, "核对中报后复盘");
  await assert.rejects(() => upsertRecord(root, "closed_position", { ...base, note: "字".repeat(1001) }), LedgerError);
  assert.equal((await listRecords(root, "closed_position")).length, 2);
});

test("整批新增:全部写进去、id 各不相同、录入时间按传入顺序递增;信封字段由 Core 定", async () => {
  const root = tmpRoot();
  const k = anyKind();
  const one = buildMinimal(k);
  const first = await upsertRecord(root, k, one);
  const added = await insertRecords(root, k, [{ ...one }, { ...one, kind: "别的", created_at: "1999-01-01T00:00:00.000Z" }, { ...one }]);
  // 🔴 录入时间按字符串比先后:整批写入要和单条写入同一种写法,否则先录的反而排在后面
  assert.ok(added.every((r) => r.created_at.slice(-6) === first.created_at.slice(-6) && r.created_at > first.created_at), `${first.created_at} / ${added[0]!.created_at}`);
  assert.equal(added.length, 3);
  assert.equal(new Set(added.map((r) => r.id)).size, 3);
  assert.ok(added.every((r) => r.kind === k && r.created_at === r.updated_at));
  assert.ok(added[0]!.created_at < added[1]!.created_at && added[1]!.created_at < added[2]!.created_at, "同一批按传入顺序逐条晚 1 毫秒");
  assert.deepEqual((await listRecords(root, k)).map((r) => r.id), [first.id, ...added.map((r) => r.id)]);
  assert.deepEqual((await insertRecords(root, k, [])), []);
  assert.equal((await listRecords(root, k)).length, 4);
});

test("🔴 整批新增要么全写、要么全不写:有一条不对、带 id、不是对象,都一条不写并报第几条", async () => {
  const root = tmpRoot();
  const k = anyKind();
  const one = buildMinimal(k);
  await upsertRecord(root, k, one);
  const before = rawRows(root, k);
  const cases: [unknown[], RegExp][] = [
    [[one, { ...one, 多余字段: 1 }, one], /第 2 条/],
    [[one, { ...one, id: "x" }], /第 2 条带了 id/],
    [[one, null], /第 2 条不是对象/],
    [[[one]], /第 1 条不是对象/],
  ];
  for (const [rows, msg] of cases) {
    await assert.rejects(() => insertRecords(root, k, rows as Record<string, unknown>[]), (e: unknown) => e instanceof LedgerError && e.code === "bad_record" && msg.test(e.message));
    assert.equal(rawRows(root, k), before, `${msg}:库里一字未动`);
  }
  await assert.rejects(() => insertRecords(root, "不存在的种类", [one]), LedgerError);
});

test("🔴 两个进程同时往同一种台账整批写:一条不丢(数据库写锁是内核级互斥)", async () => {
  const root = tmpRoot();
  const k = anyKind();
  const one = buildMinimal(k);
  await upsertRecord(root, k, one);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const script = path.join(root, "writer.ts");
  fs.writeFileSync(script, [
    `import ${JSON.stringify(path.join(here, "..", "src", "finance", "register.ts"))};`,
    `import { insertRecords, upsertRecord } from ${JSON.stringify(path.join(here, "..", "src", "ledger.ts"))};`,
    `const one = ${JSON.stringify(one)};`,
    `for (let i = 0; i < 40; i++) { if (i % 2) await insertRecords(process.argv[2], ${JSON.stringify(k)}, [one, one]); else await upsertRecord(process.argv[2], ${JSON.stringify(k)}, one); }`,
  ].join("\n"));
  // 三个进程并发:旧的文件锁在这里会因「读到锁失效 → 删除」的窗口偶发丢写
  const run = `const { spawn } = require("node:child_process");
    const ps = [0, 1, 2].map(() => spawn(process.execPath, [${JSON.stringify(script)}, ${JSON.stringify(root)}], { stdio: "inherit" }));
    let left = ps.length, bad = 0;
    for (const p of ps) p.on("exit", (c) => { if (c) bad++; if (!--left) process.exit(bad); });`;
  const r = spawnSync(process.execPath, ["-e", run], { encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  // 每个进程 20 次单条 + 20 次两条 = 60 条
  assert.equal((await listRecords(root, k)).length, 1 + 3 * 60);
  assert.equal(new Set((await listRecords(root, k)).map((x) => x.id)).size, 1 + 3 * 60);
});

test("🔴 整组替换:组内改 / 删 / 加一次写完,正文没变的原样留下,组外不动;有一条不对或 id 不在组里就一条不写", async () => {
  const root = tmpRoot();
  const kind = anyKind();
  const rec = buildMinimal(kind);
  const [a, b, other] = await insertRecords(root, kind, [rec, rec, rec]);
  const inGroup = (r: { id: string }) => r.id === a!.id || r.id === b!.id;
  const raw = () => rawRows(root, kind);

  // 正文没变(连信封一起交回、字段先后打乱也算没变):原样,不写盘
  const shuffled = Object.fromEntries(Object.entries(a!).reverse());
  const before = raw();
  const same = await replaceRecords(root, kind, inGroup, [shuffled, b!]);
  assert.deepEqual(same.saved, []);
  assert.deepEqual(same.removed, []);
  assert.equal(raw(), before);

  // 留 a(不变)、删 b、加一条
  const out = await replaceRecords(root, kind, inGroup, [a!, rec]);
  assert.deepEqual(out.removed, [b!.id]);
  assert.equal(out.saved.length, 1);
  assert.deepEqual(out.records[0], a, "没变的那条连 updated_at 都不动");
  const ids = (await listRecords(root, kind)).map((r) => r.id);
  assert.deepEqual(ids, [a!.id, other!.id, out.saved[0]!.id], "组外原位不动,新增接在末尾");

  const bad = async (inputs: Record<string, unknown>[], code: string) => {
    const snap = raw();
    await assert.rejects(() => replaceRecords(root, kind, (r) => r.id === a!.id, inputs), (e: unknown) => e instanceof LedgerError && e.code === code);
    assert.equal(raw(), snap, "一条都没写");
  };
  await bad([rec, { ...rec, 不认识的字段: 1 }], "bad_record");
  await bad([{ id: other!.id, ...rec }], "not_found"); // 组外的 id 不许借道改
  await bad([a!, a!], "bad_record");
  await bad([{ id: "", ...rec }], "bad_id");
});

test("只校验不写:能存返回 null、不能存返回原因,磁盘上什么都不产生", () => {
  const root = tmpRoot();
  const k = anyKind();
  assert.equal(checkRecord(k, buildMinimal(k)), null);
  assert.equal(checkRecord(k, { ...buildMinimal(k), id: "x", created_at: "y" }), null, "信封字段不算内容");
  assert.match(checkRecord(k, { ...buildMinimal(k), 多余字段: 1 }) ?? "", /\S/);
  assert.equal(fs.existsSync(path.join(root, "ledger")), false);
});

test("契约:ledger 是可选槽位 —— 不声明台账的垂类必须仍然合法", () => {
  // 第二垂类验收装置里的包就没有台账。required 里出现 ledger = 把一个可选能力变成了强制项。
  assert.ok(!(PLUGIN_SCHEMA.required as readonly string[]).includes("ledger"));
});

test("种类表来自插件,不是 Core 写死的", () => {
  const ks = kinds();
  assert.ok(Object.keys(ks).length > 0, "金融包声明了台账种类");
  for (const [k, def] of Object.entries(ks)) {
    assert.match(k, /^[a-z][a-z0-9_]{0,31}$/, `种类名要是安全路径段:${k}`);
    assert.ok(def.label && typeof def.label === "string");
    // 信封字段归 Core,垂类不许重名 —— 注册期就该拦住
    for (const e of ENVELOPE_KEYS) assert.ok(!(e in def.properties), `${k} 不该声明信封字段 ${e}`);
    for (const r of def.required) assert.ok(r in def.properties, `${k}.required 的 ${r} 缺 properties`);
  }
});

test("增改删:id / created_at 由 Core 拥有,更新是整条替换", async () => {
  const root = tmpRoot();
  const kind = "position";
  const a = await upsertRecord(root, kind, { symbol: "300308", shares: 100, cost: 846, note: "先写一条" });
  assert.ok(a.id.startsWith(`${kind}-`));
  assert.equal(a.kind, kind);
  assert.equal(a.created_at, a.updated_at);

  const b = await upsertRecord(root, kind, { id: a.id, symbol: "300308", shares: 200, cost: 846 });
  assert.equal(b.id, a.id);
  assert.equal(b.created_at, a.created_at, "created_at 不因更新而改变");
  assert.equal(b.shares, 200);
  // 🔴 整条替换而非字段合并:否则"我把 note 清空了"与"我这次没提 note"无法区分
  assert.ok(!("note" in b), "更新是整条替换,没提到的字段就该消失");

  assert.equal((await listRecords(root, kind)).length, 1);
  assert.equal((await removeRecord(root, kind, a.id)), true);
  assert.equal((await removeRecord(root, kind, a.id)), false, "删不存在的要返回 false,不能假装删了");
  assert.equal((await listRecords(root, kind)).length, 0);
});

test("客户端塞信封字段无效:kind / created_at 一律由 Core 定", async () => {
  const root = tmpRoot();
  const r = await upsertRecord(root, "position", {
    symbol: "300308",
    shares: 1,
    cost: 1,
    kind: "evil",
    created_at: "1999-01-01",
    updated_at: "1999-01-01",
  });
  assert.equal(r.kind, "position");
  assert.notEqual(r.created_at, "1999-01-01");
});

test("未知种类一律拒绝 —— 它会被拼进文件路径,白名单是唯一防线", async () => {
  const root = tmpRoot();
  for (const bad of ["nosuch", "../api.token", "position/../../x", "POSITION", ""]) {
    await assert.rejects(
      () => listRecords(root, bad),
      (e: unknown) => e instanceof LedgerError && e.code === "unknown_kind",
      `应拒绝 ${JSON.stringify(bad)}`,
    );
  }
  // 变异测试用:去掉 fileOf 的白名单,上面 "../api.token" 那条就会写到数据区外
  assert.ok(!fs.existsSync(path.join(root, "api.token")));
});

test("字段校验:必填缺失 / 多余字段 / 类型不对都要当场拒绝", async () => {
  const root = tmpRoot();
  const bad: Record<string, unknown>[] = [
    { symbol: "300308" }, // 缺 shares / cost
    { symbol: "300308", shares: 1, cost: 1, typo: 1 }, // 多余字段 = 拼错了名字
    { symbol: "abc", shares: 1, cost: 1 }, // 代码不合模式
    { symbol: "300308", shares: -5, cost: 1 }, // 负数量
    { symbol: "300308", shares: 1, cost: 1, opened_at: "2026/08/25" }, // 日期格式
  ];
  for (const rec of bad) {
    await assert.rejects(
      () => upsertRecord(root, "position", rec),
      (e: unknown) => e instanceof LedgerError && e.code === "bad_record",
      `应拒绝 ${JSON.stringify(rec)}`,
    );
  }
  assert.equal((await listRecords(root, "position")).length, 0, "被拒的记录一条都不许落盘");
});

test("更新不存在的 id 要报错,不能悄悄变成新增", async () => {
  const root = tmpRoot();
  await assert.rejects(
    () => upsertRecord(root, "position", { id: "position-nope", symbol: "300308", shares: 1, cost: 1 }),
    (e: unknown) => e instanceof LedgerError && e.code === "not_found",
  );
  assert.equal((await listRecords(root, "position")).length, 0);
});

test("文件损坏时报错并保留原文件 —— 不许'尽力解析'后丢掉一半记录", async () => {
  const root = tmpRoot();
  const f = path.join(root, "ledger", "position.json");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ schema_version: 1, records: { not: "an array" } }));
  await assert.rejects(
    () => listRecords(root, "position"),
    (e: unknown) => e instanceof LedgerError && e.code === "corrupt",
  );
  assert.ok(fs.existsSync(f), "原文件必须还在");
});

test("锁:持有者进程被强杀后立即可用(内核释放写锁,不靠 PID 判断、不留残留锁)", () => {
  const root = tmpRoot();
  const target = path.join(root, "inbox.json");
  const here = path.dirname(fileURLToPath(import.meta.url));
  // 子进程拿到锁后被 SIGKILL:旧实现要靠「pid 死了 → 删锁」回收,这里由内核在进程消失时释放
  const holder = `import { withLock } from ${JSON.stringify(path.join(here, "..", "src", "ledger.ts"))};
    withLock(${JSON.stringify(target)}, () => { process.kill(process.pid, "SIGKILL"); });`;
  const script = path.join(root, "holder.ts");
  fs.writeFileSync(script, holder);
  const r = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(r.signal, "SIGKILL");
  const t0 = Date.now();
  assert.equal(withLock(target, () => 42), 42);
  assert.ok(Date.now() - t0 < 1000, "被杀进程的锁应立刻可用,不该等超时");
  // 旧版本留下的锁文件不挡新版本
  fs.writeFileSync(`${target}.lock`, `${process.pid}:aliveaaa`);
  assert.equal(withLock(target, () => 7), 7);
});

test("锁:活着的持有者不许被抢,超时要报 locked 而不是覆盖写", () => {
  const root = tmpRoot();
  const target = path.join(root, "inbox.json");
  const here = path.dirname(fileURLToPath(import.meta.url));
  const script = path.join(root, "holder.ts");
  const ready = path.join(root, "ready");
  fs.writeFileSync(script, `import fs from "node:fs";
    import { withLock } from ${JSON.stringify(path.join(here, "..", "src", "ledger.ts"))};
    withLock(${JSON.stringify(target)}, () => { fs.writeFileSync(${JSON.stringify(ready)}, "1"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 8000); });`);
  const child = spawn(process.execPath, [script], { stdio: "ignore" });
  try {
    const until = Date.now() + 10_000;
    while (!fs.existsSync(ready) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    assert.ok(fs.existsSync(ready), "子进程应拿到锁");
    const t0 = Date.now();
    let ran = false;
    assert.throws(() => withLock(target, () => { ran = true; }), (e: unknown) => e instanceof LedgerError && e.code === "locked");
    assert.ok(Date.now() - t0 >= 4500, "应该真的等满超时再放弃");
    assert.equal(ran, false);
  } finally {
    child.kill("SIGKILL");
  }
});

test("listAll 覆盖全部声明的种类(少一种 = 界面上整块静默消失)", async () => {
  const root = tmpRoot();
  const k = anyKind();
  await upsertRecord(root, k, buildMinimal(k));
  const all = await listAll(root);
  assert.deepEqual(Object.keys(all).sort(), Object.keys(kinds()).sort());
  assert.equal(all[k]!.length, 1);
});

test("每种声明的种类都真的能存进去(靠 required 造记录,加字段时不会假绿)", async () => {
  const root = tmpRoot();
  for (const k of Object.keys(kinds())) {
    const r = await upsertRecord(root, k, buildMinimal(k));
    assert.equal(r.kind, k);
    assert.equal((await listRecords(root, k)).length, 1, `${k} 应落盘 1 条`);
  }
});

test("损坏记录要逐条查出来 —— 只看'records 是数组'会让坏数据一路走到界面", async () => {
  const root = tmpRoot();
  const f = path.join(root, "ledger", "position.json");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const ok = { id: "position-a", kind: "position", created_at: "t", updated_at: "t", symbol: "300308" };
  const cases: [string, unknown[]][] = [
    ["元素是 null(后面取 r.id 会 TypeError,变成 500)", [null]],
    ["元素是字符串", ["nope"]],
    ["缺 id", [{ kind: "position", created_at: "t", updated_at: "t" }]],
    ["kind 与文件不符", [{ ...ok, kind: "action" }]],
    ["id 重复(更新只改第一条、删除却删全部)", [ok, { ...ok }]],
  ];
  for (const [why, records] of cases) {
    fs.writeFileSync(f, JSON.stringify({ schema_version: 1, records }));
    await assert.rejects(
      () => listRecords(root, "position"),
      (e: unknown) => e instanceof LedgerError && e.code === "corrupt",
      `应判损坏:${why}`,
    );
  }
});

test("id 用 UUID 且新增前查重(撞 id 会让更新与删除给出不同答案)", async () => {
  const root = tmpRoot();
  const ids = new Set<string>();
  for (let i = 0; i < 30; i++) ids.add((await upsertRecord(root, "position", { symbol: "300308", shares: 1, cost: 1 })).id);
  assert.equal(ids.size, 30, "30 次新增要有 30 个不同 id");
  for (const id of ids) assert.match(id, /^position-[0-9a-f-]{36}$/, `id 应是 种类-UUID:${id}`);
});

test("🔴 库里的记录也要按契约复核 —— 数据库能被库外工具改,写入路径的校验绕得过去", async () => {
  const root = tmpRoot();
  const ok = await upsertRecord(root, "position", { symbol: "300308", shares: 100, cost: 8.46 });
  const bad = await upsertRecord(root, "position", { symbol: "300309", shares: 1, cost: 1 });
  // 绕过软件把一条改成**违反契约**的记录(类型错 + 多一个字段)
  tamper(root, "position", bad.id, (r) => ({ ...r, symbol: "not-a-symbol", shares: "很多", cost: -100, unexpected: true }));

  const r = await listRecordsChecked(root, "position");
  // 不删不改:两条都还在(丢掉用户手写的数据比报告问题更糟)
  assert.equal(r.records.length, 2);
  assert.equal(r.issues.length, 1, "只有那条坏的被报出来");
  assert.equal(r.issues[0]!.id, bad.id);
  assert.ok(/symbol|shares|cost|unexpected/.test(r.issues[0]!.why), `问题描述要点到字段:${r.issues[0]!.why}`);
  assert.ok(r.records.some((x) => x.id === ok.id));
  assert.deepEqual((await listAllIssues(root)).position?.map((i) => i.id), [bad.id]);
});

test("🔴 日期必须是真实存在的日历日 —— 只查外形会让 2026-02-31 进到期清单", async () => {
  const root = tmpRoot();
  for (const bad of ["2026-99-99", "2026-02-31", "2026-13-01", "2026-00-10", "2026-8-1"]) {
    await assert.rejects(
      () => upsertRecord(root, "action", { title: "复核", due: bad }),
      (e: unknown) => e instanceof LedgerError && e.code === "bad_record",
      `应拒绝 ${bad}`,
    );
  }
  // 合法的照过:闰年 2 月 29 要能存(不是把日期一律收紧)
  assert.equal((await upsertRecord(root, "action", { title: "复核", due: "2028-02-29" })).due, "2028-02-29");
  assert.equal((await upsertRecord(root, "action", { title: "没有日期" })).title, "没有日期");
  assert.equal((await upsertRecord(root, "action", { title: "留空", due: "" })).due, "");
});

test("写入中途出错整段回滚:库里一行不写,不返回假的成功", async () => {
  const root = tmpRoot();
  const first = await upsertRecord(root, "thesis", { title: "第一条" });
  const before = rawRows(root, "thesis");
  // 整组替换的回调在事务里执行:回调抛错 = 整段回滚
  await assert.rejects(() => replaceRecords(root, "thesis", () => true, () => { throw new Error("中途出错"); }), /中途出错/);
  assert.equal(rawRows(root, "thesis"), before);
  // 库里信封被改坏 ⇒ 读写都报损坏,不带着坏数据继续写
  tamper(root, "thesis", first.id, (r) => ({ ...r, kind: "note" }));
  await assert.rejects(() => upsertRecord(root, "thesis", { title: "第二条" }), (e: unknown) => e instanceof LedgerError && e.code === "corrupt");
  await assert.rejects(() => listRecords(root, "thesis"), (e: unknown) => e instanceof LedgerError && e.code === "corrupt");
});

test("🔴 注册期拒绝 Core 不认识的 format —— 未知 format 会被 ajv 静默忽略,等于那条字段没校验", () => {
  // 直接验守卫本身(注册期那条路要造一整份插件,成本高且测的是同一个函数)
  assertKnownFormats("t", { properties: { d: { type: "string", format: "date" } } });   // 认识 → 放行
  assert.throws(() => assertKnownFormats("t", { properties: { e: { format: "email" } } }), /不认识的 format/);
  // 藏在 anyOf / 数组深处也要找出来(垂类真实写法就是 anyOf)
  assert.throws(
    () => assertKnownFormats("t", { properties: { d: { anyOf: [{ maxLength: 0 }, { format: "uri" }] } } }),
    /不认识的 format/,
  );
  // 真实垂类的字段表必须全部认识(它现在就用了 format: "date")
  for (const [k, def] of Object.entries(kinds())) assertKnownFormats(k, def.properties);
  assert.ok(JSON.stringify(kinds()).includes('"format":"date"'), "前提:垂类确实在用 format(不用了就该删这条测试)");
});

test("🔴 台账文件损坏 ≠ 文件不存在 —— 当成不存在会让下一次新增把原文件覆盖掉", async () => {
  const root = tmpRoot();
  await upsertRecord(root, "thesis", { title: "本来就有的一条" });
  const file = path.join(root, "ledger", "thesis.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ 这不是 JSON");

  // 读:必须报"损坏",不能报成"空台账"(那是伪装成"你本来就没记过东西")
  await assert.rejects(() => listRecords(root, "thesis"), (e: unknown) => e instanceof LedgerError && e.code === "corrupt");
  // 写:同样要拒,绝不能把只含新记录的文件盖上去
  await assert.rejects(
    () => upsertRecord(root, "thesis", { title: "新的一条" }),
    (e: unknown) => e instanceof LedgerError && e.code === "corrupt",
  );
  assert.equal(fs.readFileSync(file, "utf8"), "{ 这不是 JSON", "原文件必须原样留着,等人工处理");
});

test("🔴 持仓成本允许为负 —— 分红 / 送转吃够了之后是真实存在的状态", async () => {
  const root = tmpRoot();
  // 上游 Vibe-Research issue #3：用户拿这个来报的。卡 minimum:0 的后果是这类持仓录不进来，
  // 而盈亏本来就按 (现价 − 成本) × 股数 算，成本为负照样算得对。
  const r = await upsertRecord(root, "position", { symbol: "600519", name: "负成本", shares: 100, cost: -1.5 });
  assert.equal(r.cost, -1.5);
  // 股数仍不许为负(做空是另一回事,没有证据说要支持,不顺手放开)
  await assert.rejects(() => upsertRecord(root, "position", { symbol: "600519", shares: -1, cost: 10 }), /shares/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("自选与持仓同时接受 A 股 / 港股 / 美股的规范代码", async () => {
  const root = tmpRoot();
  for (const [i, symbol] of ["600519", "00700.HK", "AAPL", "BRK.B", "USB"].entries()) {
    const pos = await upsertRecord(root, "position", { symbol, shares: i + 1, cost: 10 });
    const watch = await upsertRecord(root, "watch", { symbol });
    assert.equal(pos.symbol, symbol);
    assert.equal(watch.symbol, symbol);
  }
  for (const bad of [
    "hk00700", "700.HK", "aapl", "600519.SH", "../AAPL", "AAPL/../../x",
  ]) {
    await assert.rejects(() => upsertRecord(root, "watch", { symbol: bad }), /symbol/, `非规范形应拒绝:${bad}`);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test("研究记录能完整保存多阶段回测或辩论报告", async () => {
  const root = tmpRoot();
  const body = "完整报告。".repeat(5_000); // 明显超过旧的 2 万字限制
  const saved = await upsertRecord(root, "note", { category: "debate", title: "长报告", body });
  assert.equal(saved.body, body);
  fs.rmSync(root, { recursive: true, force: true });
});
