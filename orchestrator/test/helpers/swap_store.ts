/**
 * 测试用：把某个数据目录的用户数据换到另一个临时目录里的存储（模拟网站版换成别的存储），测试结束还原。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { setUserStoreBackend, userStore } from "../../src/user_store.ts";

/** 返回新存储所在的目录（默认实现，路径规则和数据目录一样） */
export function swapStore(t: TestContext, dataRoot: string): string {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "user-store-swap-"));
  setUserStoreBackend((d) => (path.resolve(d) === path.resolve(dataRoot) ? userStore(other) : null));
  t.after(() => { setUserStoreBackend(null); fs.rmSync(other, { recursive: true, force: true }); });
  return other;
}

/** 目录下的全部文件（相对路径）；不含表示「谁在跑」的 `.owner` 锁文件 */
export function filesUnder(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (!e.name.endsWith(".owner")) out.push(path.relative(root, p));
    }
  };
  walk(root);
  return out.sort();
}
