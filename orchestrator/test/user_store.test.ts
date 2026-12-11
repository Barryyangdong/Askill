import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { declareDocKind, declareStreamKind, setUserStoreBackend, userStore } from "../src/user_store.ts";
import { userStoreContract } from "./helpers/user_store_contract.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "user-store-"));

test("数据存储(数据目录里的文件):符合行为约定", async () => {
  await userStoreContract(async () => userStore(tmp()), async () => userStore(tmp()));
});

test("数据存储(数据目录里的文件):落在登记的目录和扩展名上,原有的文件直接读得到", async () => {
  declareDocKind("layout-test", { dir: "legacy/dir" });
  declareDocKind("root-test", { dir: ".", ext: ".txt" });
  declareStreamKind("log-test", { dir: "logs/x" });
  const dir = tmp();
  fs.mkdirSync(path.join(dir, "legacy", "dir"), { recursive: true });
  fs.writeFileSync(path.join(dir, "legacy", "dir", "old.json"), "{\"old\":true}");
  const s = userStore(dir);
  assert.equal((await s.docs.get("layout-test", "old"))!.body, "{\"old\":true}");
  await s.docs.put("root-test", "note", "hi");
  await s.streams.append("log-test", "2026-01-01", ["{}"]);
  assert.equal(fs.readFileSync(path.join(dir, "note.txt"), "utf8"), "hi");
  assert.equal(fs.readFileSync(path.join(dir, "logs", "x", "2026-01-01.jsonl"), "utf8"), "{}\n");
  // 写出来的文件只有当前用户可读
  await s.files.put("priv/x.bin", "x");
  if (process.platform !== "win32") for (const f of ["note.txt", "logs/x/2026-01-01.jsonl", "priv/x.bin"]) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600, f);
  assert.throws(() => declareDocKind("bad-dir", { dir: "../up" }));
  assert.throws(() => declareDocKind("Bad Kind"));
});

test("数据存储:登记了选择函数后按它走,返回 null 的仍用文件", async () => {
  const a = tmp();
  const b = tmp();
  const mem = userStore(tmp());
  setUserStoreBackend((root) => (root === a ? mem : null));
  try {
    declareDocKind("pick-test");
    await userStore(a).docs.put("pick-test", "x", "1");
    await userStore(b).docs.put("pick-test", "x", "2");
    assert.equal(fs.existsSync(path.join(a, "pick-test")), false);
    assert.equal((await mem.docs.get("pick-test", "x"))!.body, "1");
    assert.equal(fs.readFileSync(path.join(b, "pick-test", "x.json"), "utf8"), "2");
  } finally { setUserStoreBackend(null); }
});
