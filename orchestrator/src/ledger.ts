/**
 * **用户自有台账**(Core 侧):记录的存储、校验与增删改查。
 *
 * 边界:Core 只知道"有若干**种类**的记录,每种有一组字段"。
 * **种类叫什么、字段是什么,全部由 Plugin 声明**(`Plugin.ledger.kinds`)——
 * 换个垂类换一套种类,这个文件一行都不用改。
 *
 * 与研究运行的区别:运行产物是**取来的事实**(带 raw_ref,可复算);
 * 台账是**用户自己写下的东西**(计划、判据、记录)。两者永不混在一起:
 * 台账不进证据账本,也不参与数字绑定。
 *
 * 落盘:`<dataRoot>/state/app.db`(`state_db.ts`,SQLite + WAL)。读-改-写整段在一个 `BEGIN IMMEDIATE`
 * 写事务里 —— 内核级互斥,API 与后台两个进程同时写也不会互相覆盖;中途出错整段回滚,一行不写。
 * 这是用户手写的数据,丢一条就是真丢。
 * 旧版本的 `ledger/<kind>.json` 在第一次读写这种台账时自动迁入(见 `importLegacy`),原文件挪进备份文件夹、不删。
 * 存储可换:`setLedgerBackend` 登记后,对应数据目录的读写交给登记的后端;种类白名单与字段校验仍在这里做。
 * 对外读写接口一律返回 Promise(本机数据库仍是同步执行)。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import AjvModule from "ajv";

import { readConfiguredDataRoot, resolveDataRoot } from "./data_root.ts";
import { applyCoreFormats } from "./formats.ts";
import { nowIso } from "./fsutil.ts";
import { LEDGER_ENVELOPE_KEYS, currentPlugin, hasPlugin, type LedgerKindDef } from "./plugin.ts";
import { OwnershipLockTimeout, withOwnershipLock } from "./process_ownership.ts";
import { STATE_DB, STATE_DIR, StateDbError, stateDb, stateDbPath, writeTx } from "./state_db.ts";
import type { LedgerIssue, LedgerRecord } from "./contract/ledger.ts";
export type { LedgerIssue, LedgerRecord };

export type { LedgerKindDef };

const AjvCtor = ((AjvModule as unknown as { default?: unknown }).default ?? AjvModule) as new (o: object) => {
  compile: (s: object) => ((d: unknown) => boolean) & { errors?: { instancePath?: string; message?: string }[] | null };
  addFormat: (name: string, def: { type: "string"; validate: (s: string) => boolean }) => unknown;
};

function newAjv(): InstanceType<typeof AjvCtor> {
  return applyCoreFormats(new AjvCtor({ allErrors: true, strict: false }));
}


/** 与契约同一份定义,别在这里再写一遍(两处各写一份 = 迟早漂移) */
export const ENVELOPE_KEYS = LEDGER_ENVELOPE_KEYS;

export interface LedgerFile {
  schema_version: number;
  kind: string;
  records: LedgerRecord[];
  receipts?: Record<string, { digest: string; ids: string[] }>;
}

export class LedgerError extends Error {
  // 不用参数属性语法:本仓库开了 erasableSyntaxOnly(Node 直接跑 .ts,不允许会产生运行时代码的 TS 语法)
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
  }
}

/** 声明的种类表;插件没声明台账就是空表(合法 —— 不是每个垂类都需要台账) */
export function kinds(): Readonly<Record<string, LedgerKindDef>> {
  if (!hasPlugin()) return {};
  return currentPlugin().ledger?.kinds ?? {};
}

/**
 * 字段 / 枚举的显示名。**Core 不解释这些字符串**,只负责把它们送到界面。
 * 没声明就是空表 —— 界面退回原键名显示,而不是整块不显示。
 */
export function labels(): { fields: Readonly<Record<string, string>>; enums: Readonly<Record<string, string>> } {
  const l = hasPlugin() ? currentPlugin().ledger : undefined;
  return { fields: l?.fieldLabels ?? {}, enums: l?.enumLabels ?? {} };
}

/**
 * 种类名 → 旧版文件路径(迁入检查与种类白名单)。
 * 🔴 **kind 必须是已声明的种类**,不是"看着像个安全的字符串就行" ——
 *    它会被拼进文件路径,白名单是这里唯一可靠的防线(`..` / 绝对路径 / 大小写变体一概挡在外面)。
 */
function fileOf(dataRoot: string, kind: string): string {
  if (!Object.prototype.hasOwnProperty.call(kinds(), kind)) {
    throw new LedgerError("unknown_kind", `台账没有这个种类:${JSON.stringify(kind)}`);
  }
  const dir = path.resolve(dataRoot, "ledger");
  const abs = path.resolve(dir, `${kind}.json`);
  // 🔴 第二道:上面那句只证明"这个字符串是插件对象的键",**不证明它是安全文件名**。
  // ⚠️ **当前不可达,变异测试测不出来** —— 注册期已按 `^[a-z][a-z0-9_]{0,31}$` 挡住了全部穿越
  //    (实测:`../../config` / `..` / `a/b` / `a\b` / `__proto__` 一律拒),所以能走到这里的 kind
  //    一定是安全的。留着是为了**第一道被改松时还有第二道**,别因为"测试是绿的"就以为它被覆盖了。
  if (abs !== path.join(dir, `${kind}.json`) || path.dirname(abs) !== dir) {
    throw new LedgerError("unknown_kind", `种类名不是安全文件名:${JSON.stringify(kind)}`);
  }
  return abs;
}

const validators = new Map<string, (d: unknown) => boolean>();

/** 校验器按种类缓存;键带上插件 id,免得同进程换过插件后拿到上一套的校验器 */
function validatorFor(
  kind: string,
): ((d: unknown) => boolean) & { errors?: { instancePath?: string; message?: string }[] | null } {
  const table = kinds();
  // 🔴 与 fileOf 用**同一把尺子**(hasOwnProperty),不要用"取值判真" ——
  //    `({})["constructor"]` 返回构造函数、是 truthy,取值判真的守卫会被它绕过,
  //    于是两处守卫对同一个 kind 给出不同答案。同一个不变量只能有一种判法。
  // ⚠️ **当前不可达**:公开入口都先过 fileOf,坏 kind 到不了这里(变异测试因此测不红)。
  //    改它纯粹是为了两处口径一致 —— 口径不一致本身就是下一个 bug 的温床。
  if (!Object.prototype.hasOwnProperty.call(table, kind)) {
    throw new LedgerError("unknown_kind", `台账没有这个种类:${JSON.stringify(kind)}`);
  }
  const def = table[kind]!;
  // 🔴 同 ingest:只按 id::kind 索引,换一个 id 相同、字段不同的插件会命中旧校验器。
  //    两处是同一个不变量,用同一种做法(键里带契约哈希)。
  const cacheKey = `${hasPlugin() ? currentPlugin().id : "-"}::${kind}::${crypto.createHash("sha256").update(JSON.stringify(def)).digest("hex").slice(0, 12)}`;
  const hit = validators.get(cacheKey);
  if (hit) return hit as never;
  const schema = {
    type: "object",
    additionalProperties: false, // 多写一个字段 = 拼错了名字,当场说,别静默丢掉
    required: [...def.required],
    properties: { ...def.properties },
  };
  const fn = newAjv().compile(schema);
  validators.set(cacheKey, fn as never);
  return fn;
}

function explain(fn: { errors?: { instancePath?: string; message?: string }[] | null }): string {
  return (
    (fn.errors ?? []).map((e) => `${e.instancePath || "(顶层)"} ${e.message ?? ""}`.trim()).join(";") || "字段不合法"
  );
}

/* ---------------- 排他锁 ---------------- */

const LOCK_WAIT_MS = 5_000;

/**
 * 跨进程排他执行(同步)。给仍以文件存放的状态(收件箱、索引、登记簿等)做读-改-写用;台账本身走数据库事务。
 *
 * 🔴 现在是**内核级互斥**:锁是 `<target>.lockdb` 上的 SQLite 写锁(`process_ownership.withOwnershipLock`)。
 *    持有者进程退出或被强杀时内核立即释放,没有「判定旧锁失效 → 删除」这一步,也就没有旧实现自认的竞态窗口
 *    (以前用硬链接锁文件 + 判 PID 死活回收,只能降低概率)。本地服务拆成 API 与后台两个常驻进程后,这一点是必需的。
 * ⚠️ 同一进程里持锁时再锁同一个目标会等到超时后报 `locked`(与旧实现相同)。
 * ⚠️ 旧版本留下的 `<target>.lock` 文件不再使用,也不会挡住新版本。
 */
export function withLock<T>(target: string, fn: () => T): T {
  try {
    return withOwnershipLock(`${target}.lockdb`, fn, LOCK_WAIT_MS);
  } catch (e) {
    if (e instanceof OwnershipLockTimeout) throw new LedgerError("locked", `${path.basename(target)} 被另一个进程占用超过 ${LOCK_WAIT_MS / 1000} 秒,请稍后重试`);
    throw e;
  }
}

/* ---------------- 读写:数据库 ---------------- */

/**
 * 落盘:`<dataRoot>/state/app.db` 的 `ledger_records`(一条记录一行,`body` 是整条记录的 JSON 原文,
 * 键的先后与写入时一致 —— 防篡改登记按内容指纹核对,不能因为换了存储就全部「对不上」)。
 * `pos` 只用来保持原文件里的先后:老记录位置不变,新增的接在末尾。
 */
interface Row { pos: number; body: string }
interface KindState { data: LedgerFile; rows: Map<string, Row>; receipts: Map<string, string> }

const EXPORT_MARK = "exported_from";

function corrupt(where: string, why: string): never {
  throw new LedgerError("corrupt", `台账数据损坏:${where}(${why});已保留原数据,请人工处理`);
}

/** 信封与 id 唯一性。文件和数据库共用同一把尺子 */
function checkShape(records: unknown[], kind: string, where: string): LedgerRecord[] {
  // 🔴 元素若是 null / 字符串,后面 `r.id` 会抛 TypeError(变成 500);
  //    id 重复时**更新只改第一条、删除却删掉全部**,两个操作对同一份数据给出不同答案。
  //    用户数据区是不可信输入 —— 形状不对就当场拒,不要带着坏数据继续跑。
  const seen = new Set<string>();
  for (const [i, r] of records.entries()) {
    if (!r || typeof r !== "object" || Array.isArray(r)) corrupt(where, `第 ${i + 1} 条不是对象`);
    const rec = r as Record<string, unknown>;
    for (const k of ENVELOPE_KEYS) {
      if (typeof rec[k] !== "string" || !rec[k]) corrupt(where, `第 ${i + 1} 条缺少或非法的 ${k}`);
    }
    if (rec.kind !== kind) corrupt(where, `第 ${i + 1} 条的 kind 是 ${JSON.stringify(rec.kind)},与种类不符`);
    if (seen.has(rec.id as string)) corrupt(where, `id 重复:${String(rec.id)}`);
    seen.add(rec.id as string);
  }
  return records as LedgerRecord[];
}

const RECEIPT_KEY = /^[a-f0-9-]{36}$/;
function badReceipt(k: string, v: unknown): boolean {
  const r = v as { digest?: unknown; ids?: unknown } | null;
  return !RECEIPT_KEY.test(k) || !r || typeof r !== "object" || typeof r.digest !== "string" || !/^[a-f0-9]{64}$/.test(r.digest)
    || !Array.isArray(r.ids) || r.ids.some((id) => typeof id !== "string");
}

function readKind(db: DatabaseSync, kind: string): KindState {
  const rows = new Map<string, Row>();
  const records: unknown[] = [];
  const all = db.prepare("SELECT id, pos, body FROM ledger_records WHERE kind = ? ORDER BY pos").all(kind) as { id: string; pos: number; body: string }[];
  for (const [i, r] of all.entries()) {
    let rec: unknown;
    try { rec = JSON.parse(r.body); } catch { corrupt(`数据库 ${kind}`, `第 ${i + 1} 条不是合法 JSON`); }
    if ((rec as { id?: unknown } | null)?.id !== r.id) corrupt(`数据库 ${kind}`, `第 ${i + 1} 条的 id 与索引不符`);
    records.push(rec);
    rows.set(r.id, { pos: Number(r.pos), body: r.body });
  }
  const receipts = new Map<string, string>();
  const out: Record<string, { digest: string; ids: string[] }> = {};
  for (const r of db.prepare("SELECT key, digest, ids FROM ledger_receipts WHERE kind = ?").all(kind) as { key: string; digest: string; ids: string }[]) {
    let ids: unknown;
    try { ids = JSON.parse(r.ids); } catch { ids = null; }
    const v = { digest: r.digest, ids };
    if (badReceipt(r.key, v)) corrupt(`数据库 ${kind}`, "幂等登记损坏");
    out[r.key] = v as { digest: string; ids: string[] };
    receipts.set(r.key, JSON.stringify(v));
  }
  const data: LedgerFile = { schema_version: 1, kind, records: checkShape(records, kind, `数据库 ${kind}`) };
  if (receipts.size) data.receipts = out;
  return { data, rows, receipts };
}

/** 只写变了的行:老记录保留原位置,新增的接在末尾,不在新内容里的删掉 */
function writeKind(db: DatabaseSync, kind: string, before: KindState, data: LedgerFile): void {
  checkShape(data.records, kind, `写入 ${kind}`);
  let maxPos = -1;
  for (const r of before.rows.values()) maxPos = Math.max(maxPos, r.pos);
  const ins = db.prepare("INSERT INTO ledger_records(kind, id, pos, body) VALUES (?, ?, ?, ?)");
  const upd = db.prepare("UPDATE ledger_records SET body = ? WHERE kind = ? AND id = ?");
  const del = db.prepare("DELETE FROM ledger_records WHERE kind = ? AND id = ?");
  const keep = new Set<string>();
  for (const rec of data.records) {
    keep.add(rec.id);
    const body = JSON.stringify(rec);
    const prev = before.rows.get(rec.id);
    if (!prev) ins.run(kind, rec.id, ++maxPos, body);
    else if (prev.body !== body) upd.run(body, kind, rec.id);
  }
  for (const id of before.rows.keys()) if (!keep.has(id)) del.run(kind, id);

  const next = data.receipts ?? {};
  const rIns = db.prepare("INSERT INTO ledger_receipts(kind, key, digest, ids) VALUES (?, ?, ?, ?) ON CONFLICT(kind, key) DO UPDATE SET digest = excluded.digest, ids = excluded.ids");
  const rDel = db.prepare("DELETE FROM ledger_receipts WHERE kind = ? AND key = ?");
  for (const [key, v] of Object.entries(next)) {
    if (badReceipt(key, v)) throw new LedgerError("bad_record", "幂等登记格式不对");
    if (before.receipts.get(key) !== JSON.stringify({ digest: v.digest, ids: v.ids })) rIns.run(kind, key, v.digest, JSON.stringify(v.ids));
  }
  for (const key of before.receipts.keys()) if (!(key in next)) rDel.run(kind, key);
}

function dbError(e: unknown): never {
  if (e instanceof StateDbError) throw new LedgerError(e.code === "locked" ? "locked" : "storage", e.message);
  throw e;
}

/* ---------------- 存储接缝 ---------------- */

/** 一个数据目录的台账存在哪:不登记时用本机数据库(默认);登记后由它决定 */
export interface LedgerBackend {
  /** 读一种台账的现状,带幂等登记 */
  read(kind: string): Promise<LedgerFile>;
  /** 一次读几种台账的记录(给的每一种都有,没有记录的是空数组),不含幂等登记。只读的地方都走它 */
  records(kinds: readonly string[]): Promise<Map<string, LedgerRecord[]>>;
  /** 读-改-写:在排他事务里读出现状交给 fn(同步,直接改传入的对象),fn 抛错整段回滚、一行不写 */
  update<T>(kind: string, fn: (data: LedgerFile) => T): Promise<T>;
}

let backendOf: ((dataRoot: string) => LedgerBackend | null) | null = null;

/** 登记(或清掉)台账后端的选择函数;返回 null 的数据目录仍用本机数据库 */
export function setLedgerBackend(resolve: ((dataRoot: string) => LedgerBackend | null) | null): void {
  backendOf = resolve;
}

/** 读-改-写一种台账:整段在一个写事务里(跨进程互斥),`fn` 抛错就整段回滚、一行不写 */
async function withKind<T>(dataRoot: string, kind: string, fn: (data: LedgerFile) => T): Promise<T> {
  fileOf(dataRoot, kind);
  const backend = backendOf?.(dataRoot);
  if (backend) return backend.update(kind, fn);
  return withLocalKind(dataRoot, kind, fn);
}

function withLocalKind<T>(dataRoot: string, kind: string, fn: (data: LedgerFile) => T): T {
  importLegacy(dataRoot, kind);
  try {
    const db = stateDb(dataRoot);
    return writeTx(db, () => {
      const before = readKind(db, kind);
      const data: LedgerFile = { ...before.data, records: [...before.data.records], ...(before.data.receipts ? { receipts: { ...before.data.receipts } } : {}) };
      const out = fn(data);
      writeKind(db, kind, before, data);
      return out;
    });
  } catch (e) { dbError(e); }
}

/** 只读一种台账。数据库还没建过(从没写过台账)时直接当空的,不为一次读取去建库 */
async function readState(dataRoot: string, kind: string): Promise<LedgerFile> {
  fileOf(dataRoot, kind);
  const backend = backendOf?.(dataRoot);
  if (backend) return backend.read(kind);
  return readLocalState(dataRoot, kind);
}

/** 一次读几种台账的记录。登记了后端的一次取回;本机数据库就在进程里,逐种读 */
async function readRecords(dataRoot: string, names: readonly string[]): Promise<Map<string, LedgerRecord[]>> {
  for (const k of names) fileOf(dataRoot, k);
  const backend = backendOf?.(dataRoot);
  if (backend) return backend.records(names);
  return new Map(names.map((k) => [k, readLocalState(dataRoot, k).records]));
}

function readLocalState(dataRoot: string, kind: string): LedgerFile {
  importLegacy(dataRoot, kind);
  if (!fs.existsSync(stateDbPath(dataRoot))) return { schema_version: 1, kind, records: [] };
  try { return readKind(stateDb(dataRoot), kind).data; } catch (e) { dbError(e); }
}

/* ---------------- 从 JSON 文件迁入 ---------------- */

/**
 * 旧版本把每种台账存成 `ledger/<kind>.json`。这里负责把它迁进数据库 —— 每次读写这种台账前都看一眼文件在不在:
 *
 * - **第一次**(数据库里这种台账还没有导入过):整份导入,原文件**挪进** `ledger/数据库迁移备份-<日期>/`(只读),不删。
 * - **之后又出现**(用户按备份说明把文件复制回来、或降级到旧版本后又升级回来):
 *   先把数据库里这种台账的现状导出一份放进同一个备份文件夹,再导入:
 *   - 文件是本版本导出的(带 `exported_from`)、或数据库里这种台账为空、或两边有相同的 id ⇒ **整份替换**(与旧版「复制回去覆盖」同义);
 *   - 两边 id 毫无交集(多半是降级到旧版本时从空白开始记的)⇒ **追加**,不丢数据库里已有的记录。
 *   内容与数据库现状完全相同时只挪文件,不重复备份。
 *
 * 崩溃安全:导入(记录 + 一条 `ledger_imports` 流水,标「未挪走」)在一个事务里提交,提交后才挪文件,挪完标「已挪走」。
 * 提交后、挪文件前崩溃:下次看到同一份文件(sha256 相同)且流水是「未挪走」⇒ 只补挪文件,不重复导入。
 * 文件损坏:报 `corrupt`、一行不导、原文件原样留着(与旧版读到坏文件时相同)。
 */
const MIGRATE_DIR = "数据库迁移备份";

function localStamp(): { day: string; hms: string } {
  const iso = nowIso();
  return { day: iso.slice(0, 10), hms: iso.slice(11, 19).replace(/:/g, "") };
}

function freeName(dir: string, base: string, hms: string): string {
  const names = [`${base}.json`, `${base}-${hms}.json`];
  for (let i = 2; i < 1000; i++) names.push(`${base}-${hms}-${i}.json`);
  for (const n of names) if (!fs.existsSync(path.join(dir, n))) return path.join(dir, n);
  throw new LedgerError("storage", `备份文件名用尽:${dir}`);
}

function parseLegacy(text: string, kind: string, label: string): LedgerFile & { exported?: boolean } {
  // 🔴 「文件不存在」和「文件在但读不动」必须分开:读不动就报错、不导入、原文件留着 ——
  //    当成空台账导入,原来的记录就从界面上消失了。
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch (e) {
    throw new LedgerError("corrupt", `台账文件不是合法 JSON:${label}(${e instanceof Error ? e.message : String(e)});已保留原文件,请人工处理`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray(raw.records)) corrupt(label, "records 不是数组");
  const records = checkShape(raw.records as unknown[], kind, label);
  const receipts = raw.receipts;
  if (receipts !== undefined && (!receipts || typeof receipts !== "object" || Array.isArray(receipts) || Object.entries(receipts).some(([k, v]) => badReceipt(k, v)))) corrupt(label, "幂等登记损坏");
  return {
    schema_version: Number(raw.schema_version) || 1, kind, records,
    ...(receipts ? { receipts: receipts as Record<string, { digest: string; ids: string[] }> } : {}),
    ...(raw[EXPORT_MARK] !== undefined ? { exported: true } : {}),
  };
}

function sameContent(a: LedgerFile, b: LedgerFile): boolean {
  return JSON.stringify(a.records) === JSON.stringify(b.records) && JSON.stringify(a.receipts ?? {}) === JSON.stringify(b.receipts ?? {});
}

function fileText(data: LedgerFile, kind: string): string {
  return `${JSON.stringify({ schema_version: 1, kind, records: data.records, ...(data.receipts && Object.keys(data.receipts).length ? { receipts: data.receipts } : {}), [EXPORT_MARK]: `${STATE_DIR}/${STATE_DB}`, exported_at: nowIso() }, null, 2)}\n`;
}

function importLegacy(dataRoot: string, kind: string): void {
  const file = fileOf(dataRoot, kind);
  let st: fs.Stats;
  try { st = fs.lstatSync(file); } catch { return; }
  // 数据区里被放了指向别处的链接:不跟着去导入区外的文件
  if (!st.isFile()) throw new LedgerError("unsafe_path", `旧版台账文件不是普通文件(可能是链接),拒绝导入:ledger/${kind}.json`);
  const dir = path.join(path.dirname(file), `${MIGRATE_DIR}-${localStamp().day}`);
  const rel = (p: string) => path.relative(path.resolve(dataRoot), p).split(path.sep).join("/");
  let pending: { seq: number; to: string; note: string | null } | null = null;
  try {
    const db = stateDb(dataRoot);
    writeTx(db, () => {
      let buf: Buffer;
      try { buf = fs.readFileSync(file); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return; // 另一个进程刚挪走
        throw e;
      }
      const sha = crypto.createHash("sha256").update(buf).digest("hex");
      const last = db.prepare("SELECT seq, source_sha256, moved_to, done FROM ledger_imports WHERE kind = ? ORDER BY seq DESC LIMIT 1").get(kind) as
        { seq: number; source_sha256: string; moved_to: string; done: number } | undefined;
      if (last && !last.done && last.source_sha256 === sha) {
        // 上次已提交、文件还没来得及挪走:只补挪,不重复导入
        pending = { seq: Number(last.seq), to: path.resolve(dataRoot, last.moved_to), note: null };
        return;
      }
      const incoming = parseLegacy(buf.toString("utf8"), kind, path.basename(file));
      const before = readKind(db, kind);
      const cur = before.data;
      const { hms } = localStamp();
      const first = !last;
      let mode: "migrate" | "replace" | "append" | "same";
      if (first && !cur.records.length) mode = "migrate";
      else if (sameContent(cur, incoming)) mode = "same";
      else if (incoming.exported || !cur.records.length || incoming.records.some((r) => before.rows.has(r.id))) mode = "replace";
      else mode = "append";

      let snapshot: string | null = null;
      if ((mode === "replace" || mode === "append") && (cur.records.length || before.receipts.size)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        snapshot = freeName(dir, `${kind}-导入前的数据库内容`, hms);
        fs.writeFileSync(snapshot, fileText(cur, kind), { flag: "wx", mode: 0o600 });
      }
      const next: LedgerFile = mode === "append"
        ? { ...cur, records: [...cur.records, ...incoming.records], receipts: { ...(incoming.receipts ?? {}), ...(cur.receipts ?? {}) } }
        : mode === "same" ? cur : { schema_version: 1, kind, records: incoming.records, ...(incoming.receipts ? { receipts: incoming.receipts } : {}) };
      if (mode !== "same") writeKind(db, kind, before, next);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const to = freeName(dir, mode === "migrate" ? kind : `${kind}-已导入`, hms);
      const info = db.prepare("INSERT INTO ledger_imports(kind, at, mode, source_sha256, records, moved_to) VALUES (?, ?, ?, ?, ?, ?)")
        .run(kind, nowIso(), mode, sha, incoming.records.length, rel(to));
      const what = {
        migrate: `已把 ledger/${kind}.json(${incoming.records.length} 条)迁入 ${STATE_DIR}/${STATE_DB}`,
        same: `ledger/${kind}.json 与数据库内容相同,只挪走文件`,
        replace: `按 ledger/${kind}.json 整份替换了数据库里的这种台账(${cur.records.length} → ${incoming.records.length} 条)`,
        append: `ledger/${kind}.json 的 ${incoming.records.length} 条与数据库里的记录没有相同 id,已追加(原有 ${cur.records.length} 条保留)`,
      }[mode];
      pending = { seq: Number(info.lastInsertRowid), to, note: `${what};原文件移到 ${rel(to)}${snapshot ? `;导入前的数据库内容另存为 ${rel(snapshot)}` : ""}` };
    });
  } catch (e) { dbError(e); }
  if (!pending) return;
  const p = pending as { seq: number; to: string; note: string | null };
  fs.mkdirSync(path.dirname(p.to), { recursive: true, mode: 0o700 });
  try {
    fs.renameSync(file, p.to);
    try { fs.chmodSync(p.to, 0o400); } catch { /* 只读是额外保护 */ }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; // 另一个进程已挪走
  }
  try { stateDb(dataRoot).prepare("UPDATE ledger_imports SET done = 1 WHERE seq = ?").run(p.seq); } catch { /* 下次看到文件已不在,不影响 */ }
  if (!p.note) return;
  console.log(`[台账] ${p.note}`);
  try {
    const readme = path.join(path.dirname(p.to), "README.md");
    const head = fs.existsSync(readme) ? "" : [
      `# ${MIGRATE_DIR}`, "",
      `台账从这一版起存在数据库 ${STATE_DIR}/${STATE_DB} 里(两个本机进程同时读写也不会互相覆盖)。`,
      "原来的 ledger/<种类>.json 没有删,挪到了这个文件夹(只读)。", "",
      "恢复:先退出软件,把这里的某个文件复制回上一级 ledger 文件夹、改名为 <种类>.json,再打开软件 ——",
      "它会被自动导入(整份替换这种台账;导入前数据库里的内容会先另存一份到这里)。", "",
      "退回旧版本:旧版本读不到数据库。先在新版本里运行 `node orchestrator/src/ledger.ts export`,",
      "把导出的 <种类>.json 复制进 ledger 文件夹,再启动旧版本。", "",
      "## 记录", "",
    ].join("\n");
    fs.appendFileSync(readme, `${head}- ${nowIso()}:${p.note}\n`, { mode: 0o600 });
  } catch { /* 说明文件写不进去不影响数据 */ }
}

/* ---------------- 导出(备份 / 退回旧版本) ---------------- */

/**
 * 把一种台账按旧版文件格式写到 `dest`(带 `exported_from` 标记;旧版本读它时忽略这个键)。
 * 没有记录也写一份空的 —— 恢复时复制回去就是「这种台账清空」,与备份那一刻一致。返回条数。
 */
/** 一种台账按旧版文件格式导出的文本和条数(不落盘,由调用方决定存到哪) */
export async function exportLedgerKindText(dataRoot: string, kind: string): Promise<{ text: string; records: number }> {
  const data = await readState(dataRoot, kind);
  return { text: fileText(data, kind), records: data.records.length };
}

export async function exportLedgerKind(dataRoot: string, kind: string, dest: string): Promise<number> {
  const data = await readState(dataRoot, kind);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, fileText(data, kind), { flag: "wx", mode: 0o600 });
  return data.records.length;
}

/** 导出全部种类(声明过的 + 数据库里有的)到 `destDir/<kind>.json` */
export async function exportLedger(dataRoot: string, destDir: string): Promise<{ kind: string; records: number }[]> {
  const names = new Set(Object.keys(kinds()));
  // 登记了后端的数据目录只导出声明过的种类(未声明的种类只在本机数据库里找得到)
  if (!backendOf?.(dataRoot) && fs.existsSync(stateDbPath(dataRoot))) try {
    for (const r of stateDb(dataRoot).prepare("SELECT DISTINCT kind FROM ledger_records").all() as { kind: string }[]) names.add(r.kind);
  } catch (e) { dbError(e); }
  const out: { kind: string; records: number }[] = [];
  for (const kind of [...names].sort()) {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(kind)) continue;
    if (Object.prototype.hasOwnProperty.call(kinds(), kind)) {
      out.push({ kind, records: await exportLedgerKind(dataRoot, kind, path.join(destDir, `${kind}.json`)) });
      continue;
    }
    // 插件已不再声明的种类(换过垂类 / 种类改名):照原样导出,不丢
    const db = stateDb(dataRoot);
    const data = readKind(db, kind).data;
    fs.mkdirSync(destDir, { recursive: true });
    fs.writeFileSync(path.join(destDir, `${kind}.json`), fileText(data, kind), { flag: "wx", mode: 0o600 });
    out.push({ kind, records: data.records.length });
  }
  return out;
}

/**
 * 生成 id:种类前缀 + UUID。
 * 🔴 不用 `Date.now()+Math.random()`:同毫秒可撞,而撞了之后**更新只改第一条、删除删掉全部** ——
 *    是会丢用户数据的那种不一致。调用处还会在持锁后再查一次重(万一 UUID 也撞)。
 */
function newId(kind: string): string {
  return `${kind}-${crypto.randomUUID()}`;
}


/**
 * 读一种记录,并按**垂类契约**逐条复核。
 *
 * 🔴 为什么读也要校验:写入路径过 `validatorFor`,读取路径此前只查信封形状 ——
 *    台账文件是**用户能直接编辑的磁盘文件**,手改一条 `shares: "很多"` 就能绕开全部字段约束,
 *    然后以 200 成功返回给界面和下游。**同一个不变量在写入和读取两侧口径不同,本身就是 bug。**
 *
 * ⚠️ 复核**不抛错、不丢记录**,只回报问题。理由:垂类日后新增一个必填字段,
 *    老记录会全部"不合契约" —— 若在这里抛错,用户的台账会在一次升级后整份打不开,
 *    而且他连进界面把字段补上的机会都没有。比原来的 bug 更糟。
 */
export async function listRecordsChecked(dataRoot: string, kind: string): Promise<{ records: LedgerRecord[]; issues: LedgerIssue[] }> {
  return (await listKindsChecked(dataRoot, [kind])).get(kind)!;
}

/** 一次读几种,逐种复核(口径同上)。要几种就一起要:存在远端库里时,逐种读就是逐次往返 */
export async function listKindsChecked(dataRoot: string, names: readonly string[]): Promise<Map<string, { records: LedgerRecord[]; issues: LedgerIssue[] }>> {
  const read = await readRecords(dataRoot, names);
  return new Map([...read].map(([kind, records]) => [kind, { records, issues: issuesOf(kind, records) }]));
}

function issuesOf(kind: string, records: readonly LedgerRecord[]): LedgerIssue[] {
  const fn = validatorFor(kind);
  const issues: LedgerIssue[] = [];
  for (const r of records) {
    const rest: Record<string, unknown> = { ...r };
    for (const k of ENVELOPE_KEYS) delete rest[k];
    if (!fn(rest)) issues.push({ id: r.id, why: explain(fn) });
  }
  return issues;
}

export async function listRecords(dataRoot: string, kind: string): Promise<LedgerRecord[]> {
  return (await listRecordsChecked(dataRoot, kind)).records;
}

/** 即使系统时钟回拨或同一毫秒连写，两次变更仍有不同的版本。 */
function nextUpdate(prev: LedgerRecord, at = Date.now()): string {
  if (!kinds()[prev.kind]?.versionedUpdates) return nowIso(new Date(at));
  const last = Date.parse(prev.updated_at);
  return nowIso(new Date(Number.isFinite(last) ? Math.max(at, last + 1) : at));
}

/**
 * 新增或更新一条。带 `id` 且能找到 = 更新(**整条替换,不做字段级合并**);否则新增。
 * 不合并是刻意的:合并会让"我把某个字段清空了"和"我这次没提这个字段"变得无法区分。
 */
export async function upsertRecord(dataRoot: string, kind: string, input: Record<string, unknown>): Promise<LedgerRecord> {
  fileOf(dataRoot, kind);
  const rest: Record<string, unknown> = { ...input };
  const id = rest.id;
  for (const k of ENVELOPE_KEYS) delete rest[k];
  const fn = validatorFor(kind);
  if (!fn(rest)) throw new LedgerError("bad_record", explain(fn));

  return withKind(dataRoot, kind, (data) => {
    const now = nowIso();
    if (id !== undefined) {
      if (typeof id !== "string" || !id) throw new LedgerError("bad_id", "id 必须是非空字符串");
      const i = data.records.findIndex((r) => r.id === id);
      if (i < 0) throw new LedgerError("not_found", `台账里没有这条记录:${id}`);
      const prev = data.records[i]!;
      if (kinds()[kind]?.versionedUpdates) {
        if (bodyKey(prev) === bodyKey(rest)) return prev;
        if (input.updated_at !== prev.updated_at) {
          throw new LedgerError("version_conflict", "记录已变更或缺少原版本，请读取最新记录后核对修改");
        }
      }
      const next: LedgerRecord = { ...rest, id, kind, created_at: prev.created_at, updated_at: nextUpdate(prev) };
      data.records[i] = next;
      // 🔴 比**整条内容**,不只比 id 与时间戳:并发覆盖可以保留同一个 id、
      //    同一毫秒里 `updated_at` 还会一模一样 ⇒ 只比标识的话,字段已经是别人的版本也照样报成功。
      return next;
    }
    let fresh = newId(kind);
    // 便宜的兜底:UUID 撞的概率可以忽略,但"忽略"和"检查过"在数据丢失面前不是一回事
    for (let i = 0; data.records.some((r) => r.id === fresh) && i < 5; i++) fresh = newId(kind);
    if (data.records.some((r) => r.id === fresh)) throw new LedgerError("id_collision", "生成 id 连续撞车,请重试");
    const next: LedgerRecord = { ...rest, id: fresh, kind, created_at: now, updated_at: now };
    data.records.push(next);
    return next;
  });
}

/** 只校验、不写:这条按垂类契约能不能存。能存返回 null,不能返回原因(给预览用,与真正写入是同一套检查) */
export function checkRecord(kind: string, input: Record<string, unknown>): string | null {
  const rest: Record<string, unknown> = { ...input };
  for (const k of ENVELOPE_KEYS) delete rest[k];
  const fn = validatorFor(kind);
  return fn(rest) ? null : explain(fn);
}

/**
 * 一次新增多条(批量导入用)。**要么全写进去,要么一条都不写**:先逐条校验,有一条不合契约就整批拒,报出第几条、为什么。
 *
 * 🔴 只新增:带 id 的整批拒 —— 批量覆盖已有记录太容易误伤,改已有记录走 `upsertRecord` 一条条来。
 * 🔴 同一批的 `created_at` 按传入顺序逐条加 1 毫秒:按录入先后排序的地方(同一天的几条谁先谁后)要能从记录本身还原,
 *    全写成同一个时刻的话,先后就只剩随机 id 决定了。
 */
export async function receiptOf(dataRoot: string, kind: string, key: string): Promise<{ digest: string; ids: string[] } | undefined> {
  fileOf(dataRoot, kind);
  return (await readState(dataRoot, kind)).receipts?.[key];
}

/** 在与批量插入相同的锁和文件中登记取消，迟到请求不能再写入。 */
export async function cancelReceipt(dataRoot: string, kind: string, key: string): Promise<"recorded" | "cancelled"> {
  fileOf(dataRoot, kind);
  return withKind(dataRoot, kind, (data) => {
    const prior = data.receipts?.[key];
    if (prior) return prior.ids.length ? "recorded" : "cancelled";
    data.receipts = { ...data.receipts, [key]: { digest: "0".repeat(64), ids: [] } };
    return "cancelled";
  });
}

export async function insertRecords(dataRoot: string, kind: string, inputs: readonly Record<string, unknown>[], receipt?: { key: string; digest: string }): Promise<LedgerRecord[]> {
  fileOf(dataRoot, kind);
  const fn = validatorFor(kind);
  const rests = inputs.map((input, i) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new LedgerError("bad_record", `第 ${i + 1} 条不是对象`);
    if (input.id !== undefined) throw new LedgerError("bad_record", `第 ${i + 1} 条带了 id:批量只新增,改已有记录请一条条改`);
    const rest: Record<string, unknown> = { ...input };
    for (const k of ENVELOPE_KEYS) delete rest[k];
    if (!fn(rest)) throw new LedgerError("bad_record", `第 ${i + 1} 条:${explain(fn)}`);
    return rest;
  });
  if (!rests.length) return [];
  return withKind(dataRoot, kind, (data) => {
    if (receipt && data.receipts?.[receipt.key]) {
      if (!data.receipts[receipt.key]!.ids.length) throw new LedgerError("request_cancelled", "该请求已取消，不能再写入成交");
      if (data.receipts[receipt.key]!.digest !== receipt.digest) throw new LedgerError("request_conflict", "请求标识已用于不同内容，请核对后开始新记录");
      throw new LedgerError("partial", "该请求已处理，请核对流水和标注");
    }
    // 录入先后按 created_at 比:同一毫秒里紧接着单条新增再整批新增时,整批要排在后面
    const latest = data.records.reduce((m, r) => Math.max(m, Date.parse(r.created_at) || 0), 0);
    const base = Math.max(Date.now(), latest + 1);
    const taken = new Set(data.records.map((r) => r.id));
    const added = rests.map((rest, i) => {
      let fresh = newId(kind);
      for (let n = 0; taken.has(fresh) && n < 5; n++) fresh = newId(kind);
      if (taken.has(fresh)) throw new LedgerError("id_collision", "生成 id 连续撞车,请重试");
      taken.add(fresh);
      // 🔴 与 upsertRecord 同一种时间写法(nowIso,+08:00):录入先后按字符串比,混用 `Z` 写法会把同一天的先后排反
      const at = nowIso(new Date(base + i));
      return { ...rest, id: fresh, kind, created_at: at, updated_at: at } as LedgerRecord;
    });
    data.records.push(...added);
    if (receipt) data.receipts = { ...data.receipts, [receipt.key]: { digest: receipt.digest, ids: added.map((r) => r.id) } };
    return added;
  });
}

/** 记录去掉信封字段后的正文;键按字母排序后序列化,比内容时不受字段先后影响 */
function bodyKey(r: Record<string, unknown>): string {
  const rest: Record<string, unknown> = { ...r };
  for (const k of ENVELOPE_KEYS) delete rest[k];
  return JSON.stringify(rest, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v);
}

/**
 * 整组替换:把满足 `match` 的那一组记录换成 `inputs`,**只落一次盘**。
 * 带 id 的 = 改组里那条(正文没变就原样留下,updated_at 不动);不带 id 的 = 新增;组里没被提到的 = 删掉。
 *
 * 🔴 为什么要有它:逐条删、逐条加时,删完、加之前进程退出或磁盘写失败,这一组就永久残缺(旧的没了、新的没进去)。
 *    这里先整批校验,再在同一把锁里算出新文件、只写一次 —— 要么全换,要么原样不动。
 * 🔴 带的 id 必须在这一组里:不然一个调用就能顺手改掉组外的记录。
 */
export type GroupInputs = readonly Record<string, unknown>[] | ((current: readonly LedgerRecord[]) => readonly Record<string, unknown>[]);

export async function replaceRecords(
  dataRoot: string,
  kind: string,
  match: (r: LedgerRecord) => boolean,
  inputs: GroupInputs,
): Promise<{ records: LedgerRecord[]; saved: LedgerRecord[]; removed: string[] }> {
  fileOf(dataRoot, kind);
  const fn = validatorFor(kind);
  return withKind(dataRoot, kind, (data) => {
    const group = new Map(data.records.filter(match).map((r) => [r.id, r]));
    const requested = typeof inputs === "function" ? inputs([...group.values()]) : inputs;
    const items = requested.map((input, i) => {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new LedgerError("bad_record", `第 ${i + 1} 条不是对象`);
      const id = input.id;
      if (id !== undefined && (typeof id !== "string" || !id)) throw new LedgerError("bad_id", `第 ${i + 1} 条:id 必须是非空字符串`);
      const rest: Record<string, unknown> = { ...input };
      for (const k of ENVELOPE_KEYS) delete rest[k];
      if (group.get(id as string) !== input && !fn(rest)) throw new LedgerError("bad_record", `第 ${i + 1} 条:${explain(fn)}`);
      return { id: id as string | undefined, rest };
    });
    const ids = items.flatMap((x) => (x.id ? [x.id] : []));
    if (new Set(ids).size !== ids.length) throw new LedgerError("bad_record", "同一条记录在这一批里出现了两次");
    const taken = new Set(data.records.map((r) => r.id));
    const base = Date.now();
    const saved: LedgerRecord[] = [];
    const next = items.map(({ id, rest }, i) => {
      const at = nowIso(new Date(base + i));
      if (id !== undefined) {
        const prev = group.get(id);
        if (!prev) throw new LedgerError("not_found", `这一组里没有这条记录:${id}`);
        if (bodyKey(prev) === bodyKey(rest)) return prev;
        const r = { ...rest, id, kind, created_at: prev.created_at, updated_at: nextUpdate(prev, base + i) } as LedgerRecord;
        saved.push(r);
        return r;
      }
      let fresh = newId(kind);
      for (let n = 0; taken.has(fresh) && n < 5; n++) fresh = newId(kind);
      if (taken.has(fresh)) throw new LedgerError("id_collision", "生成 id 连续撞车,请重试");
      taken.add(fresh);
      const r = { ...rest, id: fresh, kind, created_at: at, updated_at: at } as LedgerRecord;
      saved.push(r);
      return r;
    });
    const byId = new Map(next.map((r) => [r.id, r]));
    const removed = [...group.keys()].filter((id) => !byId.has(id));
    if (!saved.length && !removed.length) return { records: next, saved, removed };
    // 组外的、留下的原位不动,新增的接在末尾
    data.records = data.records.flatMap((r) => (!group.has(r.id) ? [r] : byId.has(r.id) ? [byId.get(r.id)!] : []));
    data.records.push(...next.filter((r) => !group.has(r.id)));
    return { records: next, saved, removed };
  });
}

/** 删除一条。返回是否真的删掉了 —— 调用方要能区分"删了"和"本来就没有" */
export async function removeRecord(dataRoot: string, kind: string, id: string): Promise<boolean> {
  if (typeof id !== "string" || !id) throw new LedgerError("bad_id", "id 必须是非空字符串");
  fileOf(dataRoot, kind);
  return withKind(dataRoot, kind, (data) => {
    const before = data.records.length;
    data.records = data.records.filter((r) => r.id !== id);
    if (data.records.length === before) return false;
    return true;
  });
}

/** 全部种类的记录(界面一次性拉取用) */
export async function listAll(dataRoot: string): Promise<Record<string, LedgerRecord[]>> {
  // 用无原型对象:种类名由插件给,普通 `{}` 上写 `constructor` / `__proto__` 这类键会碰到原型
  // (前者虽能建自有属性但读起来歧义,后者会触发 setter)。注册期已挡住多数,这里再断一次根。
  const out = Object.create(null) as Record<string, LedgerRecord[]>;
  for (const [k, v] of await listKindsChecked(dataRoot, Object.keys(kinds()))) out[k] = v.records;
  return out;
}

/** 全部种类里不合契约的记录(界面据此提示"这几条要修",而不是装作没看见) */
export async function listAllIssues(dataRoot: string): Promise<Record<string, LedgerIssue[]>> {
  const out = Object.create(null) as Record<string, LedgerIssue[]>;
  for (const [k, { issues }] of await listKindsChecked(dataRoot, Object.keys(kinds()))) if (issues.length) out[k] = issues;
  return out;
}

/* ---------------- 命令行:导出(退回旧版本前用) ---------------- */

function isEntry(argv1: string | undefined): boolean {
  return !!argv1 && path.resolve(argv1) === fileURLToPath(import.meta.url);
}

if (isEntry(process.argv[1])) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (process.argv[2] === "export") {
    const dataRoot = resolveDataRoot(repoRoot, readConfiguredDataRoot(repoRoot));
    const { day, hms } = localStamp();
    const dest = path.resolve(process.argv[3] ?? path.join(dataRoot, "ledger", `数据库导出-${day}-${hms}`));
    const out = await exportLedger(dataRoot, dest);
    console.log([
      `已把台账按旧版文件格式导出到:${dest}`,
      ...out.map((o) => `- ${o.kind}.json:${o.records} 条`),
      "退回旧版本:先退出软件,把这些文件复制进数据目录的 ledger 文件夹,再启动旧版本。",
      "之后再升级回来时,新版本会把它们当作恢复导入(导入前数据库里的内容先另存一份)。",
    ].join("\n"));
  } else {
    console.error("用法: node orchestrator/src/ledger.ts export [目标文件夹]   把台账按旧版 <种类>.json 格式导出");
    process.exit(2);
  }
}
