/**
 * 「谁在跑」和「打个招呼」:一个范围(通常是一个数据目录)里,几个进程之间互相看得到的占位和标记。
 *
 * - **占位** `tryHold(name)`:拿到就一直占着,直到归还或占着它的进程没了;别人拿不到(返回 null)。`limit` 大于 1 时最多同时占 N 个。
 *   用来保证后台循环、定时任务、长时间计算同一时刻只有一份在跑,以及判断「是不是正在别处跑」(`held`)。
 * - **标记** `setFlag / getFlag / clearFlag`:给正在跑的那一方留个话(比如「请停下」)。
 * - **登记集合** `mark / marked`(可选):各方往同一个名字下登记成员,每个成员到期自己消失。只有几份服务共用的实现才有;
 *   默认实现没有(同一台机器上没有需要合并的东西),调用方据此退回原来的做法。
 *
 * 默认实现用数据目录里的占位文件(内核锁,进程没了立刻释放)。`setCoordinationBackend` 可以让某些范围改用别的实现
 * (那里靠带有效期的租约:进程没了,过了有效期才释放)。只保护一份数据的读-改-写不用这个,用数据存储自带的原子操作。
 */
import fs from "node:fs";
import path from "node:path";
import { ownershipHeld, tryAcquireOwnershipIn } from "./process_ownership.ts";

export type Release = () => Promise<void>;

export interface Coordination {
  /** 占上返回归还函数(可重复调用),占不上返回 null;不等待 */
  tryHold(name: string, opts?: { limit?: number }): Promise<Release | null>;
  /** 现在有没有人占着(`limit` 大于 1 的:有没有至少一个) */
  held(name: string): Promise<boolean>;
  /** 一次看好几个名字,返回其中有人占着的 */
  heldAmong(names: readonly string[]): Promise<Set<string>>;
  /** 留一个标记;`ttlMs` 到了自动消失(默认实现不支持有效期,靠调用方清) */
  setFlag(name: string, value?: string, ttlMs?: number): Promise<void>;
  /** 只在还没有这个标记时留下;留成了返回 true(几方同时来只有一方成) */
  setFlagIfAbsent(name: string, value?: string, ttlMs?: number): Promise<boolean>;
  getFlag(name: string): Promise<string | null>;
  clearFlag(name: string): Promise<void>;
  /** 登记几个成员,`ttlMs` 后各自过期(再登记就续上) */
  mark?(name: string, members: readonly string[], ttlMs: number): Promise<void>;
  /** 还没过期的成员 */
  marked?(name: string): Promise<string[]>;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}){0,3}$/;
/** 名字:字母数字、点、横线、下划线,可以用 / 分最多四段 */
export function checkCoordName(name: string): string {
  if (typeof name !== "string" || !NAME.test(name) || name.split("/").some((s) => s === "." || s === "..")) throw new Error(`占位名不合法:${JSON.stringify(name)}`);
  return name;
}

function fileCoordination(scope: string): Coordination {
  const root = path.resolve(scope);
  const base = (name: string) => path.join(root, ...checkCoordName(name).split("/"));
  const slot = (name: string, i: number, limit: number) => (limit === 1 ? `${base(name)}.owner` : `${base(name)}.slot-${i}.owner`);
  const flag = (name: string) => `${base(name)}.flag`;
  const self: Coordination = {
    async tryHold(name, opts = {}) {
      const limit = Math.max(1, Math.floor(opts.limit ?? 1));
      for (let i = 0; i < limit; i++) {
        const release = tryAcquireOwnershipIn(slot(name, i, limit));
        if (release) return async () => { release(); };
      }
      return null;
    },
    async held(name) {
      if (fs.existsSync(`${base(name)}.owner`) && ownershipHeld(`${base(name)}.owner`)) return true;
      // 多名额的:看同目录下这个名字的各个名额文件
      const dir = path.dirname(base(name));
      const prefix = `${path.basename(base(name))}.slot-`;
      let names: string[];
      try { names = fs.readdirSync(dir); } catch { return false; }
      return names.some((n) => n.startsWith(prefix) && n.endsWith(".owner") && ownershipHeld(path.join(dir, n)));
    },
    async heldAmong(names) {
      const out = new Set<string>();
      for (const n of names) if (await self.held(n)) out.add(n);
      return out;
    },
    async setFlag(name, value = "1") {
      fs.mkdirSync(path.dirname(flag(name)), { recursive: true });
      fs.writeFileSync(flag(name), value, { mode: 0o600 });
    },
    async setFlagIfAbsent(name, value = "1") {
      fs.mkdirSync(path.dirname(flag(name)), { recursive: true });
      try { fs.writeFileSync(flag(name), value, { mode: 0o600, flag: "wx" }); return true; }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") return false; throw e; }
    },
    async getFlag(name) {
      try { return fs.readFileSync(flag(name), "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
    },
    async clearFlag(name) { fs.rmSync(flag(name), { force: true }); },
  };
  return self;
}

let resolveBackend: ((scope: string) => Coordination | null) | null = null;
/** 登记(或清掉)实现的选择函数;返回 null 的范围仍用占位文件 */
export function setCoordinationBackend(resolve: ((scope: string) => Coordination | null) | null): void { resolveBackend = resolve; }

/** 这个范围(数据目录)的占位与标记 */
export function coordination(scope: string): Coordination {
  return resolveBackend?.(scope) ?? fileCoordination(scope);
}

/** 占着 `name` 跑一段;占不上不跑,返回 `{ ran: false }` */
export async function runHolding<T>(c: Coordination, name: string, fn: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }> {
  const release = await c.tryHold(name);
  if (!release) return { ran: false };
  try { return { ran: true, value: await fn() }; }
  finally { await release().catch(() => { /* 占位到期自己会放 */ }); }
}
