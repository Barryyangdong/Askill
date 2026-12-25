/** 测试用:放在内存里的占位与标记(按范围分开),用来确认各模块只经 coordination 接口表示「谁在跑」 */
import fs from "node:fs";
import path from "node:path";
import { checkCoordName, type Coordination, setCoordinationBackend } from "../../src/coordination.ts";

export interface MemoryCoordination {
  /** 当前占着的:`<范围>|<名字>` → 份数 */
  holds: Map<string, number>;
  /** 当前的标记:`<范围>|<名字>` → 值 */
  flags: Map<string, string>;
  /** 用到过的范围与名字 */
  seen: Set<string>;
  restore: () => void;
}

/** 把所有范围换成内存实现;`restore` 换回默认 */
export function useMemoryCoordination(): MemoryCoordination {
  const holds = new Map<string, number>();
  const flags = new Map<string, string>();
  const seen = new Set<string>();
  const make = (scope: string): Coordination => {
    const key = (name: string) => { const k = `${path.resolve(scope)}|${checkCoordName(name)}`; seen.add(k); return k; };
    return {
      async tryHold(name, opts = {}) {
        const k = key(name);
        const limit = Math.max(1, Math.floor(opts.limit ?? 1));
        const n = holds.get(k) ?? 0;
        if (n >= limit) return null;
        holds.set(k, n + 1);
        let done = false;
        return async () => {
          if (done) return;
          done = true;
          const left = (holds.get(k) ?? 1) - 1;
          if (left > 0) holds.set(k, left); else holds.delete(k);
        };
      },
      async held(name) { return (holds.get(key(name)) ?? 0) > 0; },
      async heldAmong(names) { return new Set(names.filter((n) => (holds.get(key(n)) ?? 0) > 0)); },
      async setFlag(name, value = "1") { flags.set(key(name), value); },
      async setFlagIfAbsent(name, value = "1") { if (flags.has(key(name))) return false; flags.set(key(name), value); return true; },
      async getFlag(name) { return flags.get(key(name)) ?? null; },
      async clearFlag(name) { flags.delete(key(name)); },
    };
  };
  setCoordinationBackend(make);
  return { holds, flags, seen, restore: () => setCoordinationBackend(null) };
}

/** 目录下所有 `.owner` / `.flag` 文件(相对路径) */
export function coordFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let list: fs.Dirent[];
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(owner|flag)$/.test(e.name)) out.push(path.relative(root, p));
    }
  };
  walk(root);
  return out.sort();
}
