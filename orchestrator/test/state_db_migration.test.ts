/**
 * 台账从 `ledger/<kind>.json` 迁入 `state/app.db`:首次迁移、幂等、崩溃恢复、按备份恢复、降级后追加、损坏文件、导出、多进程并发。
 * 夹具是照旧版格式手写的(不读任何真实数据目录)。
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import { checkRecord, exportLedger, LedgerError, listRecords, receiptOf, upsertRecord } from "../src/ledger.ts";
import { closeStateDb, stateDb, StateDbError } from "../src/state_db.ts";
import { fingerprint } from "../src/audit_chain.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "vra-statedb-"));
const at = (d: string, hm: string) => `${d}T${hm}:00.000+08:00`;

/** 旧版真实形状:字段先后、+08:00 时间、幂等登记 */
const TRADES = [
  { symbol: "600519", name: "贵州茅台", type: "buy", date: "2026-09-01", shares: 100, price: 1500.5, fee: 5, id: "trade-0b6a1d0e-1111-4111-8111-111111111111", kind: "trade", created_at: at("2026-09-01", "10:01"), updated_at: at("2026-09-01", "10:01") },
  { symbol: "600519", name: "贵州茅台", type: "sell", date: "2026-09-03", shares: 100, price: 1520, fee: 6, note: "冲高减", id: "trade-0b6a1d0e-2222-4222-8222-222222222222", kind: "trade", created_at: at("2026-09-03", "14:30"), updated_at: at("2026-09-03", "14:35") },
  { symbol: "300308", type: "buy", date: "2026-09-04", shares: 200, price: 98.1, id: "trade-0b6a1d0e-3333-4333-8333-333333333333", kind: "trade", created_at: at("2026-09-04", "09:40"), updated_at: at("2026-09-04", "09:40") },
];
const RECEIPT_KEY = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";
const RECEIPTS = { [RECEIPT_KEY]: { digest: "a".repeat(64), ids: [TRADES[2]!.id] } };
const NOTES = [
  { title: "九月复盘笔记", body: "情绪退潮，控制节奏", id: "note-5d1f0000-0000-4000-8000-000000000001", kind: "note", created_at: at("2026-09-05", "21:00"), updated_at: at("2026-09-05", "21:10") },
];

function writeLegacy(root: string, kind: string, records: unknown[], extra: Record<string, unknown> = {}): string {
  const file = path.join(root, "ledger", `${kind}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ schema_version: 1, kind, records, ...extra }, null, 2)}\n`);
  return file;
}

const imports = (root: string) => stateDb(root).prepare("SELECT kind, mode, records, moved_to, done FROM ledger_imports ORDER BY seq").all() as { kind: string; mode: string; records: number; moved_to: string; done: number }[];
const backupDirs = (root: string) => fs.readdirSync(path.join(root, "ledger")).filter((f) => f.startsWith("数据库迁移备份-"));

async function captureLog<T>(fn: () => T | Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try { return { value: await fn(), lines }; } finally { console.log = orig; }
}

test("夹具本身符合垂类契约(否则下面测的是坏数据)", () => {
  for (const r of TRADES) {
    const { id: _i, kind: _k, created_at: _c, updated_at: _u, ...rest } = r;
    assert.equal(checkRecord("trade", rest), null);
  }
});

test("首次迁移:记录原样进库(键序不变、防篡改指纹不变),原文件挪进备份文件夹只读保留,有说明和日志", async () => {
  const root = tmpRoot();
  const original = fs.readFileSync(writeLegacy(root, "trade", TRADES, { receipts: RECEIPTS }));
  writeLegacy(root, "note", NOTES);
  fs.writeFileSync(path.join(root, "ledger", "trade.json.lock"), "999999:deadbeef"); // 旧版残留锁:不挡

  const { value: trades, lines } = await captureLog(() => listRecords(root, "trade"));
  assert.equal(JSON.stringify(trades), JSON.stringify(TRADES), "逐条逐键一致,顺序一致");
  assert.deepEqual(trades.map(fingerprint), TRADES.map(fingerprint));
  assert.deepEqual((await receiptOf(root, "trade", RECEIPT_KEY)), RECEIPTS[RECEIPT_KEY]);
  assert.equal((await listRecords(root, "note"))[0]!.body, "情绪退潮，控制节奏");

  assert.ok(!fs.existsSync(path.join(root, "ledger", "trade.json")), "原位置不再有文件(旧版本不会再读到一份过期的)");
  const [dir] = backupDirs(root);
  assert.ok(dir, "有备份文件夹");
  const kept = path.join(root, "ledger", dir!, "trade.json");
  assert.ok(fs.readFileSync(kept).equals(original), "原文件一字不差地留着");
  if (process.platform !== "win32") assert.equal(fs.statSync(kept).mode & 0o777, 0o400, "只读");
  const readme = fs.readFileSync(path.join(root, "ledger", dir!, "README.md"), "utf8");
  assert.match(readme, /ledger\/trade\.json\(3 条\)迁入 state\/app\.db/);
  assert.match(readme, /node orchestrator\/src\/ledger\.ts export/);
  assert.ok(lines.some((l) => /\[台账\] 已把 ledger\/trade\.json\(3 条\)迁入/.test(l)), lines.join("\n"));
  assert.deepEqual(imports(root).map((r) => [r.kind, r.mode, r.records, r.done]), [["trade", "migrate", 3, 1], ["note", "migrate", 1, 1]]);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(root, "state", "app.db")).mode & 0o777, 0o600, "库文件只给本人读写");
});

test("幂等:迁过之后再读写不会重复导入,也不再动备份", async () => {
  const root = tmpRoot();
  writeLegacy(root, "trade", TRADES);
  await listRecords(root, "trade");
  const snapshot = JSON.stringify(fs.readdirSync(path.join(root, "ledger"), { recursive: true }));
  for (let i = 0; i < 3; i++) assert.equal((await listRecords(root, "trade")).length, 3);
  closeStateDb(root); // 换个连接(相当于重启)
  assert.equal((await listRecords(root, "trade")).length, 3);
  assert.equal(imports(root).length, 1);
  assert.equal(JSON.stringify(fs.readdirSync(path.join(root, "ledger"), { recursive: true })), snapshot);
});

test("崩溃恢复:导入已提交、文件还没挪走就断电 —— 下次只补挪文件,不重复导入、不当成恢复", async () => {
  const root = tmpRoot();
  const file = writeLegacy(root, "trade", TRADES);
  const text = fs.readFileSync(file);
  await listRecords(root, "trade");
  // 还原「提交之后、挪文件之前」的现场:文件回到原处,流水标未挪走
  fs.writeFileSync(file, text);
  stateDb(root).prepare("UPDATE ledger_imports SET done = 0").run();
  const { lines } = await captureLog(async () => assert.equal((await listRecords(root, "trade")).length, 3));
  assert.equal(lines.length, 0, "不是新的导入,不打导入日志");
  assert.ok(!fs.existsSync(file));
  assert.deepEqual(imports(root).map((r) => [r.mode, r.done]), [["migrate", 1]]);
  const files = fs.readdirSync(path.join(root, "ledger", backupDirs(root)[0]!));
  assert.ok(!files.some((f) => f.includes("导入前的数据库内容")), "没有多余的数据库快照");
});

test("按备份恢复:把备份的 <kind>.json 复制回 ledger ⇒ 整份替换,替换前的数据库内容另存一份", async () => {
  const root = tmpRoot();
  writeLegacy(root, "trade", TRADES);
  await listRecords(root, "trade");
  const added = await upsertRecord(root, "trade", { symbol: "000001", type: "buy", date: "2026-09-10", shares: 100, price: 11 });
  const dir = path.join(root, "ledger", backupDirs(root)[0]!);
  fs.copyFileSync(path.join(dir, "trade.json"), path.join(root, "ledger", "trade.json"));
  fs.chmodSync(path.join(root, "ledger", "trade.json"), 0o600);

  const { lines } = await captureLog(() => listRecords(root, "trade"));
  assert.equal(JSON.stringify((await listRecords(root, "trade"))), JSON.stringify(TRADES), "回到备份那一刻");
  assert.ok(lines.some((l) => /整份替换/.test(l)), lines.join("\n"));
  const snap = fs.readdirSync(dir).find((f) => f.startsWith("trade-导入前的数据库内容"));
  assert.ok(snap, "替换前的数据库内容另存了");
  const saved = JSON.parse(fs.readFileSync(path.join(dir, snap!), "utf8")) as { records: { id: string }[]; exported_from: string };
  assert.ok(saved.records.some((r) => r.id === added.id), "恢复前新加的那条在快照里,没丢");
  assert.equal(saved.exported_from, "state/app.db");
  assert.deepEqual(imports(root).map((r) => r.mode), ["migrate", "replace"]);
});

test("降级后又升级:旧版本从空白记的新文件(id 与库里毫无交集)⇒ 追加,库里原有记录不丢", async () => {
  const root = tmpRoot();
  writeLegacy(root, "trade", TRADES);
  await listRecords(root, "trade");
  const fromOld = { symbol: "000002", type: "buy", date: "2026-09-20", shares: 300, price: 8, id: "trade-9e000000-0000-4000-8000-000000000009", kind: "trade", created_at: at("2026-09-20", "10:00"), updated_at: at("2026-09-20", "10:00") };
  writeLegacy(root, "trade", [fromOld]);
  const rs = await listRecords(root, "trade");
  assert.deepEqual(rs.map((r) => r.id), [...TRADES.map((r) => r.id), fromOld.id]);
  assert.deepEqual(imports(root).map((r) => r.mode), ["migrate", "append"]);
});

test("损坏的旧文件:报 corrupt、一行不导、原文件原样留着;修好后照常迁入", async () => {
  const root = tmpRoot();
  const file = writeLegacy(root, "trade", TRADES);
  fs.writeFileSync(file, "{ 写到一半");
  await assert.rejects(() => listRecords(root, "trade"), (e: unknown) => e instanceof LedgerError && e.code === "corrupt");
  await assert.rejects(() => upsertRecord(root, "trade", { symbol: "000001", type: "buy", date: "2026-09-10" }), (e: unknown) => e instanceof LedgerError && e.code === "corrupt");
  assert.equal(fs.readFileSync(file, "utf8"), "{ 写到一半");
  assert.equal(imports(root).length, 0);
  writeLegacy(root, "trade", TRADES);
  assert.equal((await listRecords(root, "trade")).length, 3);
});

test("导出:按旧版格式写出(旧版本能读),删掉数据库后再导回来内容不变", async () => {
  const root = tmpRoot();
  writeLegacy(root, "trade", TRADES, { receipts: RECEIPTS });
  writeLegacy(root, "note", NOTES);
  await listRecords(root, "trade"); await listRecords(root, "note");
  const out = path.join(root, "export");
  const done = await exportLedger(root, out);
  assert.deepEqual(done.find((d) => d.kind === "trade"), { kind: "trade", records: 3 });
  assert.ok(done.some((d) => d.kind === "position" && d.records === 0), "空的种类也导出一份空文件");
  const file = JSON.parse(fs.readFileSync(path.join(out, "trade.json"), "utf8")) as { schema_version: number; kind: string; records: unknown[]; receipts: unknown };
  // 旧版 loadFile 只认这几个键
  assert.equal(file.schema_version, 1);
  assert.equal(file.kind, "trade");
  assert.equal(JSON.stringify(file.records), JSON.stringify(TRADES));
  assert.deepEqual(file.receipts, RECEIPTS);

  // 模拟换一台机器 / 退回旧版本再升级:新数据目录,只有导出的文件
  const fresh = tmpRoot();
  fs.mkdirSync(path.join(fresh, "ledger"));
  fs.copyFileSync(path.join(out, "trade.json"), path.join(fresh, "ledger", "trade.json"));
  assert.equal(JSON.stringify((await listRecords(fresh, "trade"))), JSON.stringify(TRADES));
  assert.deepEqual((await receiptOf(fresh, "trade", RECEIPT_KEY)), RECEIPTS[RECEIPT_KEY]);
});

test("命令行导出:node orchestrator/src/ledger.ts export <目录>(不需要插件也能导出库里全部种类)", async () => {
  const root = tmpRoot();
  writeLegacy(root, "trade", TRADES);
  await listRecords(root, "trade");
  const out = path.join(root, "cli-export");
  const r = await new Promise<{ code: number | null; out: string }>((resolve) => {
    const p = spawn(process.execPath, [path.join(HERE, "..", "src", "ledger.ts"), "export", out], { env: { ...process.env, VRA_DATA_ROOT: root } });
    let text = "";
    p.stdout.on("data", (b) => { text += String(b); });
    p.stderr.on("data", (b) => { text += String(b); });
    p.on("exit", (code) => resolve({ code, out: text }));
  });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /trade\.json:3 条/);
  assert.equal(JSON.stringify((JSON.parse(fs.readFileSync(path.join(out, "trade.json"), "utf8")) as { records: unknown[] }).records), JSON.stringify(TRADES));
});

test("多个进程同时首次打开:只导入一次,记录不重复", async () => {
  const root = tmpRoot();
  writeLegacy(root, "trade", TRADES);
  const script = path.join(root, "reader.ts");
  fs.writeFileSync(script, [
    `import ${JSON.stringify(path.join(HERE, "..", "src", "finance", "register.ts"))};`,
    `import { listRecords } from ${JSON.stringify(path.join(HERE, "..", "src", "ledger.ts"))};`,
    `const n = (await listRecords(process.argv[2], "trade")).length; if (n !== 3) { console.error("got " + n); process.exit(1); }`,
  ].join("\n"));
  const codes = await Promise.all([0, 1, 2, 3].map(() => new Promise<number | null>((resolve) => {
    const p = spawn(process.execPath, [script, root], { stdio: ["ignore", "ignore", "inherit"] });
    p.on("exit", resolve);
  })));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.equal((await listRecords(root, "trade")).length, 3);
  assert.deepEqual(imports(root).map((r) => [r.mode, r.done]), [["migrate", 1]]);
});

test("数据库来自更新的版本:拒绝打开,不在不认识的结构上写", async () => {
  const root = tmpRoot();
  stateDb(root);
  closeStateDb(root);
  const raw = new DatabaseSync(path.join(root, "state", "app.db"));
  raw.exec("PRAGMA user_version = 99");
  raw.close();
  assert.throws(() => stateDb(root), (e: unknown) => e instanceof StateDbError && e.code === "newer_schema");
  await assert.rejects(() => listRecords(root, "trade"), (e: unknown) => e instanceof LedgerError && e.code === "storage");
});
