/**
 * 共用快照:后台算好、所有人看同一份的整屏内容(不含任何个人数据)。一方发布,其余各方读取并得知「变了」。
 *
 * - `publish(name, body)`:整份替换,返回这一版的指纹。
 * - `read(name)`:最新一版(指纹 + 正文);没有返回 null。
 * - `stamp(name)`:本进程已知的最新指纹,同步、不做读写(给变更通知用);还不知道返回 null。
 * - `onChange(fn)`:任何一份变了就调(本进程发布的也调);返回退订函数。每个进程对一个范围只维持一路订阅。
 *
 * 默认实现放在数据目录里(一份一个文件,指纹是内容指纹),靠定时看文件发现别的进程发布的新版。
 * `setSnapshotsBackend` 可以让某些范围改用别的实现(发布即广播)。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface Snapshot { stamp: string; body: string }

export interface Snapshots {
  publish(name: string, body: string): Promise<string>;
  read(name: string): Promise<Snapshot | null>;
  stamp(name: string): string | null;
  onChange(fn: (name: string, stamp: string) => void): () => void;
  /** 让 `stamp` 开始跟着这一份(默认实现据此决定看哪些文件);重复调用无害 */
  track(name: string): void;
  /** 本进程暂时不看这一份了:丢掉留着的正文、不再跟着(再 `track` / `read` 就恢复)。可选 */
  forget?(name: string): void;
}

const NAME = /^[a-z0-9][a-z0-9._-]{0,63}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}){0,2}$/;
export function checkSnapshotName(name: string): string {
  if (typeof name !== "string" || !NAME.test(name) || name.split("/").some((s) => s === "." || s === "..")) throw new Error(`快照名不合法:${JSON.stringify(name)}`);
  return name;
}
export const snapshotStamp = (body: string): string => createHash("sha256").update(body).digest("hex").slice(0, 24);

/** 默认实现多久看一次文件 */
export const SNAPSHOT_POLL_MS = 500;

function fileSnapshots(scope: string): Snapshots {
  const root = path.join(path.resolve(scope), "snapshots");
  const file = (name: string) => path.join(root, ...checkSnapshotName(name).split("/")) + ".json";
  const known = new Map<string, { stat: string; stamp: string }>();
  const listeners = new Set<(name: string, stamp: string) => void>();
  let timer: ReturnType<typeof setInterval> | null = null;
  const emit = (name: string, stamp: string) => { for (const fn of [...listeners]) { try { fn(name, stamp); } catch { /* 一个订阅出错不影响别的 */ } } };
  const look = (name: string): string | null => {
    let stat: string;
    try { const st = fs.statSync(file(name)); stat = `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return known.get(name)?.stamp ?? null; }
    const hit = known.get(name);
    if (hit && hit.stat === stat) return hit.stamp;
    let stamp: string;
    try { stamp = snapshotStamp(fs.readFileSync(file(name), "utf8")); } catch { return hit?.stamp ?? null; }
    known.set(name, { stat, stamp });
    if (hit && hit.stamp !== stamp) emit(name, stamp);
    return stamp;
  };
  const tracked = new Set<string>();
  const arm = () => {
    if (timer || !listeners.size || !tracked.size) return;
    timer = setInterval(() => { for (const n of tracked) look(n); }, SNAPSHOT_POLL_MS);
    timer.unref?.();
  };
  return {
    async publish(name, body) {
      const f = file(name);
      await fs.promises.mkdir(path.dirname(f), { recursive: true });
      const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
      await fs.promises.writeFile(tmp, body, { mode: 0o600 });
      await fs.promises.rename(tmp, f);
      const stamp = snapshotStamp(body);
      const prev = known.get(name)?.stamp;
      try { const st = fs.statSync(f); known.set(name, { stat: `${st.mtimeMs}:${st.size}:${st.ino}`, stamp }); } catch { known.set(name, { stat: "", stamp }); }
      if (prev !== stamp) emit(name, stamp);
      return stamp;
    },
    async read(name) {
      let body: string;
      try { body = await fs.promises.readFile(file(name), "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
      return { stamp: snapshotStamp(body), body };
    },
    forget(name) { tracked.delete(checkSnapshotName(name)); },
    // 定时器在跑时它已替跟着的那几份看过文件;没跑(没有订阅)就现看一眼,免得一直回旧指纹
    stamp(name) { return tracked.has(checkSnapshotName(name)) && timer ? (known.get(name)?.stamp ?? look(name)) : look(name); },
    track(name) { tracked.add(checkSnapshotName(name)); look(name); arm(); },
    onChange(fn) {
      listeners.add(fn);
      arm();
      return () => { listeners.delete(fn); if (!listeners.size && timer) { clearInterval(timer); timer = null; } };
    },
  };
}

let resolveBackend: ((scope: string) => Snapshots | null) | null = null;
export function setSnapshotsBackend(resolve: ((scope: string) => Snapshots | null) | null): void { resolveBackend = resolve; byScope.clear(); }

const byScope = new Map<string, Snapshots>();
/** 这个范围(共用数据目录)的快照;同一范围在本进程里是同一个对象 */
export function snapshots(scope: string): Snapshots {
  const key = path.resolve(scope);
  let s = byScope.get(key);
  if (!s) { s = resolveBackend?.(key) ?? fileSnapshots(key); byScope.set(key, s); }
  return s;
}
