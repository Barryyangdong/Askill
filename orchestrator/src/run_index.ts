/**
 * 研究运行列表的索引缓存(`state/app.db` 的 `run_index` 表)。
 *
 * 运行目录本身仍是文件(研究的磁盘契约,validator 与防篡改登记逐文件核对),这里只缓存「列表上的一行」:
 * 已结束的运行,清单文件不再变,列表每次都重读、解析几百份清单是白花的。
 * 判据是清单文件和这一行用到的其他文件(如取名字的取数文件)的 修改时间 + 大小 + inode,外加它们在不在:
 * 任何一个变了就作废、重读文件。没结束的运行不缓存(状态一直在变)。
 * 缓存读写失败一律退回直接读文件 —— 它只是加速,不是数据来源。
 */
import fs from "node:fs";

import { stateDbFast } from "./state_db.ts";

function stampOf(file: string): string | null {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return null;
    return `${st.mtimeMs}:${st.size}:${st.ino}`;
  } catch {
    return null;
  }
}

function stampAll(files: readonly string[]): string | null {
  const [manifest, ...rest] = files;
  const head = manifest ? stampOf(manifest) : null;
  if (!head) return null; // 清单不是普通文件:不缓存
  return [head, ...rest.map((f) => stampOf(f) ?? "-")].join("|");
}

/**
 * 取运行 `runId` 的列表行:`files`(第一个是清单)都没变就用缓存,否则 `build()` 重算;`build` 说可以缓存时存下来。
 */
export function cachedRunRow<T>(dataRoot: string, runId: string, files: readonly string[], build: () => { row: T; cacheable: boolean }): T {
  const stamp = stampAll(files);
  let had = false;
  try {
    const hit = stateDbFast(dataRoot).prepare("SELECT stamp, row FROM run_index WHERE run_id = ?").get(runId) as { stamp: string; row: string } | undefined;
    if (hit && stamp && hit.stamp === stamp) return JSON.parse(hit.row) as T;
    had = !!hit;
  } catch { /* 走文件 */ }
  const { row, cacheable } = build();
  try {
    const db = stateDbFast(dataRoot);
    if (cacheable && stamp && stampAll(files) === stamp) {
      db.prepare("INSERT INTO run_index(run_id, stamp, row) VALUES (?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET stamp = excluded.stamp, row = excluded.row").run(runId, stamp, JSON.stringify(row));
    } else if (had) {
      db.prepare("DELETE FROM run_index WHERE run_id = ?").run(runId);
    }
  } catch { /* 缓存写不进去不影响列表 */ }
  return row;
}

/** 运行被删掉时顺手清掉它的缓存行 */
export function forgetRun(dataRoot: string, runId: string): void {
  try { stateDbFast(dataRoot).prepare("DELETE FROM run_index WHERE run_id = ?").run(runId); } catch { /* 无所谓 */ }
}
