import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { closeStateDb, stateDb, stateDbPath } from "../src/state_db.ts";

test("状态库的 WAL 文件不涨到 4MB 就回写、回写后截短(网站版每人一份库,不能每人常驻 4MB)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-wal-"));
  try {
    const db = stateDb(root);
    assert.equal((db.prepare("PRAGMA wal_autocheckpoint").get() as { wal_autocheckpoint: number }).wal_autocheckpoint, 256);
    assert.equal((db.prepare("PRAGMA journal_size_limit").get() as { journal_size_limit: number }).journal_size_limit, 0);
    db.exec("CREATE TABLE IF NOT EXISTS t_wal_probe (v TEXT)");
    const ins = db.prepare("INSERT INTO t_wal_probe (v) VALUES (?)");
    const pad = "x".repeat(4000);
    for (let i = 0; i < 3000; i++) ins.run(pad);   // 约 12MB 的写入,默认设置下 WAL 会停在 4MB 以上
    const wal = `${stateDbPath(root)}-wal`;
    const size = fs.existsSync(wal) ? fs.statSync(wal).size : 0;
    assert.ok(size < 2 * 1024 * 1024, `WAL 文件 ${size} 字节,应在约 1MB 以内`);
  } finally {
    closeStateDb(root);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
