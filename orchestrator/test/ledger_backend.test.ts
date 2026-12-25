/** 台账存储接缝:登记了后端的数据目录一律走它,没登记的照旧走本机数据库;两条路行为一致 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import {
  LedgerError, cancelReceipt, insertRecords, listRecords, listKindsChecked, receiptOf, removeRecord, replaceRecords, setLedgerBackend, upsertRecord,
  type LedgerBackend, type LedgerFile, type LedgerRecord,
} from "../src/ledger.ts";

/** 内存实现:update 先在副本上改,fn 抛错就丢掉副本(与事务回滚同义) */
function memoryBackend(): { backend: LedgerBackend; store: Map<string, LedgerFile>; calls: string[] } {
  const store = new Map<string, LedgerFile>();
  const calls: string[] = [];
  const copy = (f: LedgerFile): LedgerFile => structuredClone(f);
  const current = (kind: string): LedgerFile => store.get(kind) ?? { schema_version: 1, kind, records: [] };
  return {
    store, calls,
    backend: {
      async read(kind) { calls.push(`read:${kind}`); return copy(current(kind)); },
      async records(kinds) { calls.push(`records:${kinds.join(",")}`); return new Map(kinds.map((k) => [k, copy(current(k)).records])); },
      async update(kind, fn) {
        calls.push(`update:${kind}`);
        const data = copy(current(kind));
        const out = fn(data);
        store.set(kind, data);
        return out;
      },
    },
  };
}

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "vra-ledger-backend-"));
const strip = (rs: readonly LedgerRecord[]) => rs.map(({ id: _i, created_at: _c, updated_at: _u, ...rest }) => rest);
const RECEIPT = "0f0e0d0c-0b0a-4908-8706-050403020100";

/** 同一串操作在给定数据目录上跑一遍,返回能比较的结果 */
async function scenario(root: string) {
  const a = await upsertRecord(root, "watch", { symbol: "600000", note: "甲" });
  const edited = await upsertRecord(root, "watch", { id: a.id, symbol: "600000", note: "甲改" });
  const added = await insertRecords(root, "watch", [{ symbol: "600001" }, { symbol: "600002" }], { key: RECEIPT, digest: "a".repeat(64) });
  // 同一个幂等标识再来一次:已处理过
  await assert.rejects(() => insertRecords(root, "watch", [{ symbol: "600009" }], { key: RECEIPT, digest: "a".repeat(64) }), (e: unknown) => e instanceof LedgerError && e.code === "partial");
  const receipt = await receiptOf(root, "watch", RECEIPT);
  const replaced = await replaceRecords(root, "watch", (r) => r.symbol === "600001" || r.symbol === "600002",
    (cur) => [...cur.filter((r) => r.symbol === "600002"), { symbol: "600003" }]);
  // 校验不过整组不写
  await assert.rejects(() => replaceRecords(root, "watch", () => true, [{ nope: 1 }]), (e: unknown) => e instanceof LedgerError && e.code === "bad_record");
  const removed = await removeRecord(root, "watch", a.id);
  const removedAgain = await removeRecord(root, "watch", a.id);
  const cancelled = await cancelReceipt(root, "watch", "1f0e0d0c-0b0a-4908-8706-050403020100");
  const list = await listRecords(root, "watch");
  return {
    edited: [edited.id === a.id, edited.note, edited.created_at === a.created_at],
    added: added.length, receipt: receipt?.ids.length,
    replaced: { saved: strip(replaced.saved), removed: replaced.removed.length, records: strip(replaced.records) },
    removed, removedAgain, cancelled,
    list: strip(list),
  };
}

test("登记内存后端后增删改查都走它,结果与本机数据库一致;没登记的数据目录仍走本机", async (t) => {
  const local = tmpRoot(), remote = tmpRoot();
  const mem = memoryBackend();
  setLedgerBackend((root) => (root === remote ? mem.backend : null));
  t.after(() => { setLedgerBackend(null); fs.rmSync(local, { recursive: true, force: true }); fs.rmSync(remote, { recursive: true, force: true }); });

  const viaLocal = await scenario(local);
  const viaBackend = await scenario(remote);
  assert.deepEqual(viaBackend, viaLocal);
  assert.deepEqual(viaLocal.list, [{ kind: "watch", symbol: "600002" }, { kind: "watch", symbol: "600003" }]);

  // 后端那边:数据都在内存里,数据目录里没建库、没有文件
  assert.deepEqual(fs.readdirSync(remote), []);
  assert.ok(mem.calls.includes("update:watch") && mem.calls.includes("read:watch"));
  assert.deepEqual(strip(mem.store.get("watch")!.records), viaLocal.list);
  // 本机那边真的写进了数据库
  assert.ok(fs.existsSync(path.join(local, "state", "app.db")));
});

test("登记了后端也照样拒未知种类,而且不去问后端", async (t) => {
  const root = tmpRoot();
  const mem = memoryBackend();
  setLedgerBackend(() => mem.backend);
  t.after(() => { setLedgerBackend(null); fs.rmSync(root, { recursive: true, force: true }); });
  for (const kind of ["不存在的种类", "../../config", "constructor"]) {
    await assert.rejects(() => listRecords(root, kind), (e: unknown) => e instanceof LedgerError && e.code === "unknown_kind");
    await assert.rejects(() => upsertRecord(root, kind, { symbol: "600000" }), (e: unknown) => e instanceof LedgerError && e.code === "unknown_kind");
    await assert.rejects(() => removeRecord(root, kind, "x"), (e: unknown) => e instanceof LedgerError && e.code === "unknown_kind");
  }
  assert.deepEqual(mem.calls, []);
});

test("后端里 fn 抛错:一行不写", async (t) => {
  const root = tmpRoot();
  const mem = memoryBackend();
  setLedgerBackend(() => mem.backend);
  t.after(() => { setLedgerBackend(null); fs.rmSync(root, { recursive: true, force: true }); });
  const a = await upsertRecord(root, "watch", { symbol: "600000" });
  await assert.rejects(() => upsertRecord(root, "watch", { id: "watch-nope", symbol: "600001" }), (e: unknown) => e instanceof LedgerError && e.code === "not_found");
  assert.deepEqual((await listRecords(root, "watch")).map((r) => r.id), [a.id]);
});

test("一次读几种:后端只问一次;本机和后端给出同样的记录和问题清单;有一种不认识就整个拒、不去问后端", async (t) => {
  const local = tmpRoot(), remote = tmpRoot();
  const mem = memoryBackend();
  setLedgerBackend((root) => (root === remote ? mem.backend : null));
  t.after(() => { setLedgerBackend(null); fs.rmSync(local, { recursive: true, force: true }); fs.rmSync(remote, { recursive: true, force: true }); });
  for (const root of [local, remote]) {
    await upsertRecord(root, "watch", { symbol: "600000" });
    await upsertRecord(root, "thesis", { title: "甲" });
  }
  const view = async (root: string) => [...await listKindsChecked(root, ["thesis", "watch", "note"])].map(([k, v]) => [k, strip(v.records), v.issues.length]);
  mem.calls.length = 0;
  assert.deepEqual(await view(remote), await view(local));
  assert.deepEqual(mem.calls, ["records:thesis,watch,note"]);
  mem.store.get("thesis")!.records[0]!.title = 123;
  const bad = (await listKindsChecked(remote, ["thesis", "watch"])).get("thesis")!;
  assert.deepEqual(bad.issues.map((i) => i.id), bad.records.map((r) => r.id), "坏记录照样返回,并列进问题清单");
  mem.calls.length = 0;
  await assert.rejects(() => listKindsChecked(remote, ["watch", "constructor"]), (e: unknown) => e instanceof LedgerError && e.code === "unknown_kind");
  assert.deepEqual(mem.calls, []);
});
