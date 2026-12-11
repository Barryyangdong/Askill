/**
 * 一个数据目录(一个使用者)自己的数据,统一从这里存取。三种形态:
 *
 * - **文档** `docs`:按「种类 + 编号」存取的一段文本(通常是 JSON),带版本号,支持「版本对得上才写」和原子的读-改-写。
 * - **记录流** `streams`:只追加的多行记录,按「种类 + 分段」(分段常是日期)存放。
 * - **文件** `files`:按相对路径存取的大块内容(上传的原件、提取的正文、图片)。
 *
 * 默认实现读写数据目录里的文件(路径与以前各模块自己读写时一致,见 `declareDocKind` / `declareStreamKind`)。
 * `setUserStoreBackend` 可以让某些数据目录改用别的存储;业务代码只认这里的接口,不关心存在哪。
 * 所有方法都是异步的。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { atomicWrite } from "./fsutil.ts";
import { OwnershipLockTimeout, withOwnershipLock } from "./process_ownership.ts";

export class UserStoreError extends Error {
  readonly code: "conflict" | "bad_name" | "locked" | "too_large";
  constructor(code: UserStoreError["code"], message: string) { super(message); this.code = code; }
}

export interface Doc { body: string; version: number; updatedAt: number }
export interface DocMeta { id: string; version: number; updatedAt: number; size: number }
export interface StreamRow { seq: number; body: string }

export interface UserDocs {
  get(kind: string, id: string): Promise<Doc | null>;
  /** 写入并返回新版本号。`ifVersion`:现有版本等于它才写(0 = 必须还不存在),对不上抛 conflict;不给 = 直接覆盖 */
  put(kind: string, id: string, body: string, opts?: { ifVersion?: number }): Promise<number>;
  /** 原子的读-改-写:`fn` 同步,拿到现有正文(没有是 null),返回新正文(null = 删除、undefined = 不改)和要带出去的结果 */
  update<T>(kind: string, id: string, fn: (cur: string | null) => { body?: string | null; result: T }): Promise<T>;
  list(kind: string): Promise<DocMeta[]>;
  remove(kind: string, id: string): Promise<boolean>;
}

export interface UserStreams {
  append(kind: string, part: string, bodies: readonly string[]): Promise<void>;
  /** 原子追加:`fn` 同步,拿到这一段现有的最后一条(没有是 null)和条数,返回要追加的几条 */
  appendWith(kind: string, part: string, fn: (last: string | null, count: number) => readonly string[]): Promise<void>;
  /** 按写入先后返回;`last` = 只要最后 N 条 */
  read(kind: string, part: string, opts?: { last?: number }): Promise<StreamRow[]>;
  /** 这个种类现有的分段,按名字升序 */
  parts(kind: string): Promise<string[]>;
  /** 删掉名字排在 `before` 之前的分段,返回删了几段 */
  prune(kind: string, before: string): Promise<number>;
}

export interface FileMeta { key: string; size: number; updatedAt: number }
export interface UserFiles {
  put(key: string, data: Buffer | string): Promise<{ size: number; sha256: string }>;
  get(key: string): Promise<Buffer | null>;
  stat(key: string): Promise<FileMeta | null>;
  /** `prefix` 下的全部文件(含子目录),按路径升序 */
  list(prefix: string): Promise<FileMeta[]>;
  remove(key: string): Promise<boolean>;
  removePrefix(prefix: string): Promise<number>;
}

export interface UserStore { docs: UserDocs; streams: UserStreams; files: UserFiles }

/* ---------------- 种类登记 ---------------- */

export interface DocKindDef {
  /** 默认实现里放在数据目录下的哪个子目录;不给 = 与种类同名;"." = 数据目录本身 */
  dir?: string;
  /** 默认实现里的文件扩展名,默认 ".json" */
  ext?: string;
  /** 内容不外传:换到别的存储时要加密存放 */
  sealed?: boolean;
  /** 单个文档(或记录流里一条)的字节上限,默认 4 MiB */
  maxBytes?: number;
}
const DOC_KINDS = new Map<string, DocKindDef>();
const STREAM_KINDS = new Map<string, DocKindDef>();
const KIND = /^[a-z][a-z0-9_-]{0,47}$/;
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}._-]{0,127}$/u;
const DEFAULT_MAX = 4 * 1024 * 1024;

function declare(table: Map<string, DocKindDef>, kind: string, def: DocKindDef): void {
  if (!KIND.test(kind)) throw new UserStoreError("bad_name", `种类名不合法:${JSON.stringify(kind)}`);
  const dir = def.dir ?? kind;
  if (dir !== "." && (path.isAbsolute(dir) || dir.split(/[\\/]/).some((s) => !s || s === "." || s === ".."))) throw new UserStoreError("bad_name", `目录不合法:${JSON.stringify(dir)}`);
  table.set(kind, { ...def });
}
/** 登记一种文档(模块加载时调用一次;重复登记以最后一次为准) */
export function declareDocKind(kind: string, def: DocKindDef = {}): void { declare(DOC_KINDS, kind, def); }
/** 登记一种记录流;默认扩展名 ".jsonl" */
export function declareStreamKind(kind: string, def: DocKindDef = {}): void { declare(STREAM_KINDS, kind, { ext: ".jsonl", ...def }); }

export function docKind(kind: string): DocKindDef {
  const def = DOC_KINDS.get(kind);
  if (!def) throw new UserStoreError("bad_name", `没有登记过这种文档:${JSON.stringify(kind)}`);
  return def;
}
export function streamKind(kind: string): DocKindDef {
  const def = STREAM_KINDS.get(kind);
  if (!def) throw new UserStoreError("bad_name", `没有登记过这种记录流:${JSON.stringify(kind)}`);
  return def;
}
export function docKinds(): ReadonlyMap<string, DocKindDef> { return DOC_KINDS; }
export function streamKinds(): ReadonlyMap<string, DocKindDef> { return STREAM_KINDS; }

/** 编号、分段名:字母数字(含中文)、点、横线、下划线,不以点开头 */
export function checkName(name: string): string {
  if (typeof name !== "string" || !NAME.test(name)) throw new UserStoreError("bad_name", `名字不合法:${JSON.stringify(name)}`);
  return name;
}
/** 文件路径:用 / 分开的几段,每段都是合法名字 */
export function checkFileKey(key: string): string {
  if (typeof key !== "string" || !key || key.length > 512) throw new UserStoreError("bad_name", `文件路径不合法:${JSON.stringify(key)}`);
  for (const seg of key.split("/")) checkName(seg);
  return key;
}
export function checkSize(body: string, def: DocKindDef): void {
  const max = def.maxBytes ?? DEFAULT_MAX;
  if (Buffer.byteLength(body, "utf8") > max) throw new UserStoreError("too_large", `内容超过上限(${Math.round(max / 1024)} KB)`);
}
/** 一条记录占一行:不能带换行 */
export function checkLine(body: string): string {
  if (typeof body !== "string" || /[\r\n]/.test(body)) throw new UserStoreError("bad_name", "记录流的一条记录不能带换行");
  return body;
}

/* ---------------- 默认实现:数据目录里的文件 ---------------- */

/** 版本号取内容指纹的前 48 位:内容一样版本就一样,用来做「对得上才写」 */
export function versionOf(body: string): number {
  return Number.parseInt(crypto.createHash("sha256").update(body, "utf8").digest("hex").slice(0, 12), 16) || 1;
}

function locked<T>(target: string, fn: () => T): T {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try { return withOwnershipLock(`${target}.lockdb`, fn, 5_000); }
  catch (e) {
    if (e instanceof OwnershipLockTimeout) throw new UserStoreError("locked", `${path.basename(target)} 正被占用,请稍后重试`);
    throw e;
  }
}
const readText = (file: string): string | null => {
  try { return fs.readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
};
const mtime = (file: string): number => Math.floor(fs.statSync(file).mtimeMs);

function fileStore(dataRoot: string): UserStore {
  const root = path.resolve(dataRoot);
  const dirOf = (def: DocKindDef, kind: string) => (def.dir === "." ? root : path.join(root, def.dir ?? kind));
  const docFile = (kind: string, id: string) => { const def = docKind(kind); return path.join(dirOf(def, kind), `${checkName(id)}${def.ext ?? ".json"}`); };
  const partFile = (kind: string, part: string) => { const def = streamKind(kind); return path.join(dirOf(def, kind), `${checkName(part)}${def.ext ?? ".jsonl"}`); };
  const fileOf = (key: string) => path.join(root, ...checkFileKey(key).split("/"));
  const lines = (file: string): string[] => (readText(file) ?? "").split("\n").filter((l) => l.trim());

  const docs: UserDocs = {
    async get(kind, id) {
      const file = docFile(kind, id);
      const body = readText(file);
      return body === null ? null : { body, version: versionOf(body), updatedAt: mtime(file) };
    },
    async put(kind, id, body, opts = {}) {
      const file = docFile(kind, id);
      checkSize(body, docKind(kind));
      const write = () => { atomicWrite(file, body); return versionOf(body); };
      if (opts.ifVersion === undefined) { fs.mkdirSync(path.dirname(file), { recursive: true }); return write(); }
      return locked(file, () => {
        const cur = readText(file);
        if ((cur === null ? 0 : versionOf(cur)) !== opts.ifVersion) throw new UserStoreError("conflict", "内容已经被别处改过,请刷新后重试");
        return write();
      });
    },
    async update(kind, id, fn) {
      const file = docFile(kind, id);
      const def = docKind(kind);
      return locked(file, () => {
        const { body, result } = fn(readText(file));
        if (body === null) fs.rmSync(file, { force: true });
        else if (body !== undefined) { checkSize(body, def); atomicWrite(file, body); }
        return result;
      });
    },
    async list(kind) {
      const def = docKind(kind);
      const ext = def.ext ?? ".json";
      let names: string[];
      try { names = fs.readdirSync(dirOf(def, kind)); } catch { return []; }
      const out: DocMeta[] = [];
      for (const n of names.sort()) {
        if (!n.endsWith(ext)) continue;
        const id = n.slice(0, -ext.length);
        if (!NAME.test(id)) continue;
        const file = path.join(dirOf(def, kind), n);
        const body = readText(file);
        if (body !== null) out.push({ id, version: versionOf(body), updatedAt: mtime(file), size: Buffer.byteLength(body, "utf8") });
      }
      return out;
    },
    async remove(kind, id) {
      const file = docFile(kind, id);
      if (!fs.existsSync(file)) return false;
      fs.rmSync(file, { force: true });
      return true;
    },
  };

  const appendLines = (kind: string, file: string, bodies: readonly string[]) => {
    if (!bodies.length) return;
    const def = streamKind(kind);
    for (const b of bodies) { checkLine(b); checkSize(b, def); }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${bodies.join("\n")}\n`, { mode: 0o600 });
  };
  const streams: UserStreams = {
    async append(kind, part, bodies) { const file = partFile(kind, part); locked(file, () => appendLines(kind, file, bodies)); },
    async appendWith(kind, part, fn) {
      const file = partFile(kind, part);
      locked(file, () => { const all = lines(file); appendLines(kind, file, fn(all.at(-1) ?? null, all.length)); });
    },
    async read(kind, part, opts = {}) {
      const all = lines(partFile(kind, part)).map((body, i) => ({ seq: i + 1, body }));
      return opts.last !== undefined ? all.slice(-Math.max(0, opts.last)) : all;
    },
    async parts(kind) {
      const def = streamKind(kind);
      const ext = def.ext ?? ".jsonl";
      try { return fs.readdirSync(dirOf(def, kind)).filter((n) => n.endsWith(ext) && NAME.test(n.slice(0, -ext.length))).map((n) => n.slice(0, -ext.length)).sort(); }
      catch { return []; }
    },
    async prune(kind, before) {
      let n = 0;
      for (const part of await streams.parts(kind)) if (part < before) { fs.rmSync(partFile(kind, part), { force: true }); n++; }
      return n;
    },
  };

  const walk = (dir: string, rel: string, out: FileMeta[]) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const key = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), key, out);
      else if (e.isFile()) { const st = fs.statSync(path.join(dir, e.name)); out.push({ key, size: st.size, updatedAt: Math.floor(st.mtimeMs) }); }
    }
  };
  const files: UserFiles = {
    async put(key, data) {
      const file = fileOf(key);
      const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      atomicWrite(file, buf);
      return { size: buf.length, sha256: crypto.createHash("sha256").update(buf).digest("hex") };
    },
    async get(key) {
      try { return fs.readFileSync(fileOf(key)); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
    },
    async stat(key) {
      try { const st = fs.statSync(fileOf(key)); return st.isFile() ? { key, size: st.size, updatedAt: Math.floor(st.mtimeMs) } : null; } catch { return null; }
    },
    async list(prefix) { const out: FileMeta[] = []; walk(fileOf(prefix), prefix, out); return out; },
    async remove(key) { const file = fileOf(key); if (!fs.existsSync(file)) return false; fs.rmSync(file, { force: true }); return true; },
    async removePrefix(prefix) { const n = (await files.list(prefix)).length; fs.rmSync(fileOf(prefix), { recursive: true, force: true }); return n; },
  };
  return { docs, streams, files };
}

/* ---------------- 入口 ---------------- */

let resolveBackend: ((dataRoot: string) => UserStore | null) | null = null;
/** 登记(或清掉)存储的选择函数;返回 null 的数据目录仍用数据目录里的文件 */
export function setUserStoreBackend(resolve: ((dataRoot: string) => UserStore | null) | null): void { resolveBackend = resolve; }

/** 这个数据目录的存储 */
export function userStore(dataRoot: string): UserStore {
  return resolveBackend?.(dataRoot) ?? fileStore(dataRoot);
}
