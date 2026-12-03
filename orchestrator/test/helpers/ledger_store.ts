/**
 * 测试用:台账存进 `state/app.db` 之后,原来直接读 `ledger/<kind>.json` 的断言改从这里读。
 * 模拟「用户手改了台账」仍可以照旧往 `ledger/<kind>.json` 写一份 —— 软件下次读写时会把它当作恢复导入(整份替换)。
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

function open(root: string): DatabaseSync | null {
  const file = path.join(root, "state", "app.db");
  return fs.existsSync(file) ? new DatabaseSync(file) : null;
}

/** 库里这种台账的原样内容(行 + 幂等登记),用来断言「一字未动」 */
export function ledgerBytes(root: string, kind: string): string {
  const db = open(root);
  if (!db) return "[]";
  try {
    return JSON.stringify([
      db.prepare("SELECT id, pos, body FROM ledger_records WHERE kind = ? ORDER BY pos").all(kind),
      db.prepare("SELECT key, digest, ids FROM ledger_receipts WHERE kind = ? ORDER BY key").all(kind),
    ]);
  } finally { db.close(); }
}

/** 按旧版文件的形状读出一种台账 */
export function readLedgerDoc(root: string, kind: string): { schema_version: number; kind: string; records: Record<string, unknown>[] } {
  const db = open(root);
  if (!db) return { schema_version: 1, kind, records: [] };
  try {
    const rows = db.prepare("SELECT body FROM ledger_records WHERE kind = ? ORDER BY pos").all(kind) as { body: string }[];
    return { schema_version: 1, kind, records: rows.map((r) => JSON.parse(r.body) as Record<string, unknown>) };
  } finally { db.close(); }
}

/**
 * 模拟库外手改:整份写回 `ledger/<kind>.json`,下次访问时被整份替换导入。
 * 带上导出标记 ⇒ 一定是「整份替换」(不会因为 id 全换了被当成降级后的追加)。
 */
export function writeLedgerDoc(root: string, kind: string, doc: { records: unknown[] }): void {
  const file = path.join(root, "ledger", `${kind}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema_version: 1, kind, ...doc, exported_from: "test" }));
}

/** 备份文件夹里导出的那份(旧版文件格式)里的记录,与 `readLedgerDoc` 同口径比较 */
export function exportedRecords(file: string): string {
  return JSON.stringify((JSON.parse(fs.readFileSync(file, "utf8")) as { records: unknown[] }).records);
}

/**
 * 绕开软件直接改数据库(库外工具、手动 SQL):每条记录按 id 给新内容,null = 删掉,没有的 id = 新加一行。
 * 这是迁到数据库之后「不是从软件里改的」的真实样子,防篡改核对要能照样查出来。
 */
export function editLedgerDb(root: string, kind: string, edits: Record<string, Record<string, unknown> | null>): void {
  const db = new DatabaseSync(path.join(root, "state", "app.db"));
  try {
    for (const [id, rec] of Object.entries(edits)) {
      if (rec === null) { db.prepare("DELETE FROM ledger_records WHERE kind = ? AND id = ?").run(kind, id); continue; }
      const hit = db.prepare("SELECT pos FROM ledger_records WHERE kind = ? AND id = ?").get(kind, id);
      if (hit) db.prepare("UPDATE ledger_records SET body = ? WHERE kind = ? AND id = ?").run(JSON.stringify(rec), kind, id);
      else db.prepare("INSERT INTO ledger_records(kind, id, pos, body) VALUES (?, ?, (SELECT COALESCE(MAX(pos), -1) + 1 FROM ledger_records WHERE kind = ?), ?)").run(kind, id, kind, JSON.stringify(rec));
    }
  } finally { db.close(); }
}

/**
 * 模拟某种台账写盘失败(磁盘满、IO 错误):在库里装一个触发器,往这种台账写任何一行都报错。
 * 返回撤掉触发器的函数。写在库里而不是钩 fs:台账现在整段在一个数据库事务里写,失败 = 整段回滚。
 */
export function failLedgerWrites(root: string, kind: string): () => void {
  const db = new DatabaseSync(path.join(root, "state", "app.db"));
  const name = `fail_${kind}`;
  const when = `WHEN NEW.kind = '${kind.replace(/'/g, "''")}'`;
  db.exec(`CREATE TRIGGER ${name}_ins BEFORE INSERT ON ledger_records ${when} BEGIN SELECT RAISE(ABORT, '模拟写盘失败'); END;
           CREATE TRIGGER ${name}_upd BEFORE UPDATE ON ledger_records ${when} BEGIN SELECT RAISE(ABORT, '模拟写盘失败'); END;`);
  db.close();
  return () => {
    const d = new DatabaseSync(path.join(root, "state", "app.db"));
    d.exec(`DROP TRIGGER IF EXISTS ${name}_ins; DROP TRIGGER IF EXISTS ${name}_upd;`);
    d.close();
  };
}
