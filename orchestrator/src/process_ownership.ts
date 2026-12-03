import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// Ownership must never depend on GC reachability of a caller's handle.
const owners = new Set<DatabaseSync>();

/** Kernel-backed exclusion, with no PID, lease expiry, or stale-file deletion.
 * Keep the database inode in place forever: replacing it would split ownership.
 * Use only on a local filesystem with working SQLite file locks.
 */
export function tryAcquireOwnership(file: string): (() => void) | null {
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === 5) return null; // SQLITE_BUSY
    throw error;
  }
  owners.add(db);
  let closed = false;
  return () => {
    if (closed) return;
    db.close();
    owners.delete(db);
    closed = true;
  };
}

/** 同上,但先建好所在目录 */
export function tryAcquireOwnershipIn(file: string): (() => void) | null {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return tryAcquireOwnership(file);
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms: number): void { Atomics.wait(sleeper, 0, 0, ms); }

export class OwnershipLockTimeout extends Error {
  constructor(file: string, ms: number) { super(`等待 ${path.basename(file)} 超过 ${Math.round(ms / 1000)} 秒(另一个进程一直占着)`); this.name = "OwnershipLockTimeout"; }
}

/**
 * 跨进程互斥地跑一段**同步**代码(典型用法:读 → 改 → 写一个 JSON 文件)。
 * 内核锁:持有者进程退出(含被强杀)立即释放,不靠 PID、不靠超时回收,没有「误回收别人的锁」的窗口。
 * 拿不到就短暂等待重试,超过 timeoutMs 抛 OwnershipLockTimeout。
 * ⚠️ 不可重入:持有期间本进程再拿同一个文件会等到超时。fn 里不要再套同一把锁,也不要 await。
 */
export function withOwnershipLock<T>(file: string, fn: () => T, timeoutMs = 5_000): T {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const release = tryAcquireOwnershipIn(file);
    if (release) {
      try { return fn(); } finally { release(); }
    }
    if (Date.now() > deadline) throw new OwnershipLockTimeout(file, timeoutMs);
    sleepSync(5 + Math.floor(Math.random() * 20));
  }
}

/**
 * 有没有某个活着的进程(包括本进程)正持有这个所有权文件。
 * 只探测、不创建:文件不存在 = 从来没人拿过。持有者进程一退出(含被强杀)内核就释放,不会误报。
 */
export function ownershipHeld(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  let release: (() => void) | null;
  try { release = tryAcquireOwnership(file); }
  catch { return false; }
  if (!release) return true;
  release();
  return false;
}
