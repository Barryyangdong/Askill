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
import { restrictPrivateFile } from "./fsutil.ts";
import { OwnershipLockTimeout, withOwnershipLock } from "./process_ownership.ts";

export class UserStoreError extends Error {
  readonly code: "conflict" | "bad_name" | "locked" | "too_large";
  constructor(code: UserStoreError["code"], message: string) { super(message); this.code = code; }
}

export interface Doc { body: string; version: number; updatedAt: number }
export interface DocMeta { id: string; version: number; updatedAt: number }
export interface DocRow extends Doc { id: string }
export interface StreamRow { seq: number; body: string }

export interface UserDocs {
  get(kind: string, id: string): Promise<Doc | null>;
  /** 一次取同一种类的好几份(编号 → 内容);没有的不在结果里 */
  getMany(kind: string, ids: readonly string[]): Promise<Map<string, Doc>>;
  /** 写入并返回新版本号。`ifVersion`:现有版本等于它才写(0 = 必须还不存在),对不上抛 conflict;不给 = 直接覆盖 */
  put(kind: string, id: string, body: string, opts?: { ifVersion?: number }): Promise<number>;
  /** 原子的读-改-写:`fn` 同步,拿到现有正文(没有是 null),返回新正文(null = 删除、undefined = 不改)和要带出去的结果 */
  update<T>(kind: string, id: string, fn: (cur: string | null) => { body?: string | null; result: T }): Promise<T>;
  /** 按编号升序列出一层(不带正文):不给 `prefix` = 编号不带层级的那些;给了 = 正好在「prefix/」下一层的 */
  list(kind: string, prefix?: string): Promise<DocMeta[]>;
  /** 同 `list`,连正文一次读回来:要看每一份内容时用它,别列出来再一份一份 `get` */
  readAll(kind: string, prefix?: string): Promise<DocRow[]>;
  /** 一次列出几个种类各有哪些不带层级的编号(升序);每个要的种类都在结果里 */
  ids(kinds: readonly string[]): Promise<Map<string, string[]>>;
  remove(kind: string, id: string): Promise<boolean>;
  /** 一次删好几份,返回实际删了几份 */
  removeMany(kind: string, ids: readonly string[]): Promise<number>;
}

export interface UserStreams {
  append(kind: string, part: string, bodies: readonly string[]): Promise<void>;
  /** 原子追加:`fn` 同步,拿到这一段现有的最后一条(没有是 null)和条数,返回要追加的几条 */
  appendWith(kind: string, part: string, fn: (last: string | null, count: number) => readonly string[]): Promise<void>;
  /** 按写入先后返回;`last` = 只要最后 N 条 */
  read(kind: string, part: string, opts?: { last?: number }): Promise<StreamRow[]>;
  /** 一次读几段(近 20 天这种按日分段的窗口):每段里按写入先后;结果里每个要的分段都有,没有记录的是空数组 */
  readMany(kind: string, parts: readonly string[]): Promise<Map<string, StreamRow[]>>;
  /** 这个种类现有的分段,按名字升序 */
  parts(kind: string): Promise<string[]>;
  /** 删掉名字排在 `before` 之前的分段,返回删了几段 */
  prune(kind: string, before: string): Promise<number>;
  /** 删掉一个分段;原来有返回 true */
  remove(kind: string, part: string): Promise<boolean>;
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
/** 文档编号:一个名字,或用 / 分开的最多四段(每段都是合法名字),例如「某人/某天」 */
export function checkDocId(id: string): string {
  if (typeof id !== "string" || id.length > 256) throw new UserStoreError("bad_name", `名字不合法:${JSON.stringify(id)}`);
  const segs = id.split("/");
  if (segs.length > 4) throw new UserStoreError("bad_name", `名字不合法:${JSON.stringify(id)}`);
  for (const seg of segs) checkName(seg);
  return id;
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
/**
 * 写一份文件:先写临时文件再换名;一创建就只有当前用户可读(数据目录里都是使用者自己的东西)。
 * `strict`(不外传的内容):在权限模型不同的系统上再额外收紧一次。
 */
function writePrivate(file: string, data: string | Buffer, strict = false): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}.part`);
  try {
    fs.writeFileSync(tmp, data, { flag: "wx", mode: 0o600 });
    if (strict) restrictPrivateFile(tmp);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
const writeDoc = (file: string, body: string, def: DocKindDef): void => writePrivate(file, body, def.sealed === true);

function fileStore(dataRoot: string): UserStore {
  const root = path.resolve(dataRoot);
  const dirOf = (def: DocKindDef, kind: string) => (def.dir === "." ? root : path.join(root, def.dir ?? kind));
  const docFile = (kind: string, id: string) => { const def = docKind(kind); const segs = checkDocId(id).split("/"); return path.join(dirOf(def, kind), ...segs.slice(0, -1), `${segs.at(-1)}${def.ext ?? ".json"}`); };
  const partFile = (kind: string, part: string) => { const def = streamKind(kind); return path.join(dirOf(def, kind), `${checkName(part)}${def.ext ?? ".jsonl"}`); };
  const fileOf = (key: string) => path.join(root, ...checkFileKey(key).split("/"));
  const lines = (file: string): string[] => (readText(file) ?? "").split("\n").filter((l) => l.trim());

  const docs: UserDocs = {
    async get(kind, id) {
      const file = docFile(kind, id);
      const body = readText(file);
      return body === null ? null : { body, version: versionOf(body), updatedAt: mtime(file) };
    },
    async getMany(kind, ids) {
      const out = new Map<string, Doc>();
      for (const id of ids) { const doc = await docs.get(kind, id); if (doc) out.set(id, doc); }
      return out;
    },
    async put(kind, id, body, opts = {}) {
      const file = docFile(kind, id);
      const def = docKind(kind);
      checkSize(body, def);
      const write = () => { writeDoc(file, body, def); return versionOf(body); };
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
        else if (body !== undefined) { checkSize(body, def); writeDoc(file, body, def); }
        return result;
      });
    },
    async list(kind, prefix) {
      return (await docs.readAll(kind, prefix)).map(({ id, version, updatedAt }) => ({ id, version, updatedAt }));
    },
    async readAll(kind, prefix) {
      const def = docKind(kind);
      const ext = def.ext ?? ".json";
      const base = dirOf(def, kind);
      const out: DocRow[] = [];
      // 只列这一层:不给前缀 = 不带层级的那些;给了前缀 = 正好在「prefix/」下一层的
      const rel = prefix === undefined ? "" : `${checkDocId(prefix)}/`;
      const dir = prefix === undefined ? base : path.join(base, ...prefix.split("/"));
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith(ext)) continue;
        const name = e.name.slice(0, -ext.length);
        if (!NAME.test(name)) continue;
        const body = readText(path.join(dir, e.name));
        if (body !== null) out.push({ id: `${rel}${name}`, body, version: versionOf(body), updatedAt: mtime(path.join(dir, e.name)) });
      }
      return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    },
    async ids(kinds) {
      const out = new Map<string, string[]>();
      for (const kind of kinds) {
        const def = docKind(kind), ext = def.ext ?? ".json";
        let entries: fs.Dirent[] = [];
        try { entries = fs.readdirSync(dirOf(def, kind), { withFileTypes: true }); } catch { /* 还没存过 */ }
        out.set(kind, entries.filter((e) => e.isFile() && e.name.endsWith(ext)).map((e) => e.name.slice(0, -ext.length)).filter((n) => NAME.test(n)).sort());
      }
      return out;
    },
    async remove(kind, id) {
      const file = docFile(kind, id);
      if (!fs.existsSync(file)) return false;
      fs.rmSync(file, { force: true });
      return true;
    },
    async removeMany(kind, ids) {
      docKind(kind);
      for (const id of ids) checkDocId(id);
      let n = 0;
      for (const id of new Set(ids)) if (await docs.remove(kind, id)) n++;
      return n;
    },
  };

  const endsOpen = (file: string): boolean => {
    let fd: number;
    try { fd = fs.openSync(file, "r"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
    try {
      const size = fs.fstatSync(fd).size;
      if (!size) return false;
      const last = Buffer.alloc(1);
      fs.readSync(fd, last, 0, 1, size - 1);
      return last[0] !== 0x0a;
    } finally { fs.closeSync(fd); }
  };
  const appendLines = (kind: string, file: string, bodies: readonly string[]) => {
    if (!bodies.length) return;
    const def = streamKind(kind);
    for (const b of bodies) { checkLine(b); checkSize(b, def); }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 上一次写到一半断掉、没留换行:先补一个,别让新记录和半截粘成同一行
    fs.appendFileSync(file, `${endsOpen(file) ? "\n" : ""}${bodies.join("\n")}\n`, { mode: 0o600 });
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
    async readMany(kind, parts) {
      const out = new Map<string, StreamRow[]>();
      for (const part of parts) if (!out.has(part)) out.set(part, await streams.read(kind, part));
      return out;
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
    async remove(kind, part) {
      const file = partFile(kind, part);
      if (!fs.existsSync(file)) return false;
      fs.rmSync(file, { force: true });
      return true;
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
      writePrivate(file, buf, true);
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
