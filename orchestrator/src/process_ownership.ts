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
