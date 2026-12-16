/**
 * **状态数据库**(Core):`<dataRoot>/state/app.db`,`node:sqlite`(Node 内置,零新依赖)+ WAL。
 *
 * 放什么:用户台账、数据源健康统计(按端点累计 + 按小时按原因)、研究运行列表的索引缓存。研究运行目录本身(manifest / evidence /
 * report …)仍是文件 —— 那是研究的磁盘契约,validator 与防篡改登记都逐文件核对,不进数据库。
 *
 * 为什么:本地服务现在是两个常驻进程(API + 后台进程)共用一个数据目录,原来的「JSON 整份读改写 + 自制文件锁」
 * 在两个进程之间不是真互斥(见 ledger.ts 旧注释)。SQLite 的写锁是内核级的:`BEGIN IMMEDIATE` 拿到写锁,
 * 另一个进程等 `busy_timeout`,持有者进程被强杀时内核立即释放,不靠 PID、不靠超时回收。
 *
 * 两条连接,同一个文件:
 * - `stateDb`      `synchronous=FULL`:用户自己写下的东西(台账),每次提交都落到盘上。
 * - `stateDbFast`  `synchronous=NORMAL`:可重建的观测与缓存(健康统计、运行索引),断电最多丢最后几次,库本身不会坏。
 *
 * 版本化迁移:`PRAGMA user_version` = 已应用的迁移数;只追加,不改已发布的迁移。
 * 库来自更新的版本(user_version 比这里认识的大)时直接报错,不在不认识的表结构上写。
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const STATE_DIR = "state";
export const STATE_DB = "app.db";

/** 只追加。第 n 条执行完 user_version = n */
const MIGRATIONS: readonly string[] = [
  // 1:台账记录、幂等登记、从 JSON 文件导入的流水
  `CREATE TABLE ledger_records(
     kind TEXT NOT NULL,
     id   TEXT NOT NULL,
     pos  INTEGER NOT NULL,
     body TEXT NOT NULL CHECK(json_valid(body)),
     PRIMARY KEY(kind, id)
   ) WITHOUT ROWID;
   CREATE INDEX ledger_records_pos ON ledger_records(kind, pos);
   CREATE TABLE ledger_receipts(
     kind   TEXT NOT NULL,
     key    TEXT NOT NULL,
     digest TEXT NOT NULL,
     ids    TEXT NOT NULL CHECK(json_valid(ids)),
     PRIMARY KEY(kind, key)
   ) WITHOUT ROWID;
   CREATE TABLE ledger_imports(
     seq      INTEGER PRIMARY KEY AUTOINCREMENT,
     kind     TEXT NOT NULL,
     at       TEXT NOT NULL,
     mode     TEXT NOT NULL,
     source_sha256 TEXT NOT NULL,
     records  INTEGER NOT NULL,
     moved_to TEXT NOT NULL,
     done     INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX ledger_imports_kind ON ledger_imports(kind, seq);`,
  // 2:数据源健康统计(原 source-health.json)
  `CREATE TABLE source_health(endpoint TEXT PRIMARY KEY, row TEXT NOT NULL CHECK(json_valid(row))) WITHOUT ROWID;`,
  // 3:研究运行列表的索引缓存(只缓存已结束的运行;清单文件变了就作废重读)
  `CREATE TABLE run_index(
     run_id TEXT PRIMARY KEY,
     stamp  TEXT NOT NULL,
     row    TEXT NOT NULL CHECK(json_valid(row))
   ) WITHOUT ROWID;`,
  // 4:数据源按小时、按原因的次数(source_health.ts;留 8 天)。hour 是产品时区(UTC+8)的「YYYY-MM-DD HH」;
  //    iface 为空串 = 端点登记的来源(整次取数),否则是来源尝试 / 候补链里的接口编号
  `CREATE TABLE source_hourly(
     hour          TEXT NOT NULL,
     source        TEXT NOT NULL,
     iface         TEXT NOT NULL,
     ok            INTEGER NOT NULL DEFAULT 0,
     broken        INTEGER NOT NULL DEFAULT 0,
     incomplete    INTEGER NOT NULL DEFAULT 0,
     not_available INTEGER NOT NULL DEFAULT 0,
     bad_params    INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY(hour, source, iface)
   ) WITHOUT ROWID;`,
];

export const STATE_SCHEMA_VERSION = MIGRATIONS.length;

export class StateDbError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "StateDbError";
    this.code = code;
  }
}

interface Handle { db: DatabaseSync; file: string; ino: number; depth: number }
const durable = new Map<string, Handle>();
const fast = new Map<string, Handle>();

export function stateDbPath(dataRoot: string): string {
  return path.join(path.resolve(dataRoot), STATE_DIR, STATE_DB);
}

/** SQLITE_BUSY(含扩展码) */
export function isBusy(e: unknown): boolean {
  const code = (e as { errcode?: number }).errcode;
  return typeof code === "number" && (code & 0xff) === 5;
}

function inodeOf(file: string): number | null {
  try { return fs.statSync(file).ino; } catch { return null; }
}

function open(dataRoot: string, sync: "FULL" | "NORMAL"): Handle {
  const file = stateDbPath(dataRoot);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dir).isSymbolicLink()) throw new StateDbError("unsafe_path", `状态数据库所在文件夹是符号链接,拒绝使用:${dir}`);
  // 先以 0600 建空文件:SQLite 建 -wal / -shm 时沿用库文件的权限,私有数据不给同机其他用户读
  try { fs.closeSync(fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600)); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  if (fs.lstatSync(file).isSymbolicLink()) throw new StateDbError("unsafe_path", `状态数据库是符号链接,拒绝使用:${file}`);
  // 两个进程同时第一次打开时,切 WAL / 建表可能直接报 BUSY(不走 busy_timeout):短暂退避后重试
  const deadline = Date.now() + 10_000;
  for (;;) {
    const db = new DatabaseSync(file);
    try {
      // WAL 默认写满约 4MB(1000 页)才回写,回写后文件也不缩:网站版每人一份库,光这个文件就是每人 4MB。
      // 256 页(约 1MB)就回写,回写后截回 0 —— 每人的日志文件不超过约 1MB
      db.exec(`PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=256; PRAGMA journal_size_limit=0; PRAGMA synchronous=${sync}; PRAGMA foreign_keys=ON`);
      migrate(db, file);
      return { db, file, ino: inodeOf(file) ?? -1, depth: 0 };
    } catch (e) {
      db.close();
      if (!isBusy(e) || Date.now() > deadline) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 + Math.floor(Math.random() * 40));
    }
  }
}

function migrate(db: DatabaseSync, file: string): void {
  const version = () => Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (version() === MIGRATIONS.length) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const at = version();
    if (at > MIGRATIONS.length) {
      throw new StateDbError(
        "newer_schema",
        `状态数据库(${file})来自更新的版本(结构版本 ${at},本版本只认识到 ${MIGRATIONS.length})。请升级到最新版本再打开,不要在旧版本上继续写。`,
      );
    }
    for (let i = at; i < MIGRATIONS.length; i++) db.exec(MIGRATIONS[i]!);
    db.exec(`PRAGMA user_version=${MIGRATIONS.length}`);
    db.exec("COMMIT");
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 已回滚 */ }
    throw e;
  }
}

function handle(cache: Map<string, Handle>, dataRoot: string, sync: "FULL" | "NORMAL"): Handle {
  const key = stateDbPath(dataRoot);
  const hit = cache.get(key);
  // 库文件被删掉或换了(测试清理数据目录后同名重建、用户手动恢复)⇒ 旧连接指着已经不在的文件,重开
  if (hit && hit.depth === 0 && inodeOf(hit.file) !== hit.ino) {
    try { hit.db.close(); } catch { /* 已关 */ }
    cache.delete(key);
  } else if (hit) {
    return hit;
  }
  const h = open(dataRoot, sync);
  cache.set(key, h);
  return h;
}

/** 用户数据用的连接(每次提交都落盘) */
export function stateDb(dataRoot: string): DatabaseSync {
  return handle(durable, dataRoot, "FULL").db;
}

/** 可重建数据用的连接(观测、缓存) */
export function stateDbFast(dataRoot: string): DatabaseSync {
  return handle(fast, dataRoot, "NORMAL").db;
}

function handleOf(db: DatabaseSync): Handle | undefined {
  for (const m of [durable, fast]) for (const h of m.values()) if (h.db === db) return h;
  return undefined;
}

/**
 * 写事务:`BEGIN IMMEDIATE` 先拿写锁(跨进程互斥),`fn` 正常返回就提交,抛错就回滚。
 * 可重入:已在本连接的事务里时直接并进外层事务(与外层一起提交或回滚)。
 * 等锁超过 busy_timeout 抛 `StateDbError("locked")`。
 */
export function writeTx<T>(db: DatabaseSync, fn: () => T): T {
  const h = handleOf(db);
  if (h && h.depth > 0) {
    h.depth++;
    try { return fn(); } finally { h.depth--; }
  }
  try {
    db.exec("BEGIN IMMEDIATE");
  } catch (e) {
    if (isBusy(e)) throw new StateDbError("locked", "状态数据库被另一个进程占用超过 10 秒,请稍后重试");
    throw e;
  }
  if (h) h.depth = 1;
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    try { db.exec("ROLLBACK"); } catch { /* 提交失败时 SQLite 可能已自动回滚 */ }
    throw e;
  } finally {
    if (h) h.depth = 0;
  }
}

/** 关闭本进程对某个数据目录(不给就是全部)打开的连接。测试与进程收尾用 */
export function closeStateDb(dataRoot?: string): void {
  for (const m of [durable, fast]) {
    for (const [key, h] of m) {
      if (dataRoot !== undefined && key !== stateDbPath(dataRoot)) continue;
      try { h.db.close(); } catch { /* 已关 */ }
      m.delete(key);
    }
  }
}
