/**
 * **取数快照层**(Core):页面打开时读上次的结果,不重新取数。
 *
 * 为什么要有它:每打开一个页面就把它依赖的端点全跑一遍,既慢又费钱,而绝大多数时候
 * 用户只是想再看一眼**上次看到的东西**。⇒ 默认读快照,要新数据由用户显式点刷新。
 *
 * 三层(照搬 Vibe Research 原版已经跑通的那套,不自己发明):
 *   ① 内存 TTL —— 同一次会话里连点几下不重复读盘
 *   ② 磁盘快照 —— **跨重启存活**,"上次打开是什么就是什么"
 *   ③ 显式刷新 —— 只有用户点了才真去取数,取到才覆盖快照
 *
 * 🔴 **拿旧数据必须说是旧的**。每份快照都带 `fetched_at`,调用方要把它显示出来 ——
 *    这个产品的全部信用建立在"每个数字都挂着资料期"上,拿三天前的数据冒充实时是自毁根基。
 * 🔴 **失败与空结果不写快照**。否则一次网络抖动会被记住,用户下次打开看到的是那次失败,
 *    而且再也不会自己好 —— 原版 `_cached` 的 `valid()` 就是干这个的。
 * ⚠️ `SNAPSHOT_SCHEMA` 是结构版本:信封结构变了就 +1,旧快照自动作废重取,
 *    不会拿新代码去读旧形状。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { atomicWrite, nowIso, readJsonIfExists } from "./fsutil.ts";

/** 快照结构版本。**改了信封形状就 +1** —— 旧快照会被当成过期,重新取一次 */
export const SNAPSHOT_SCHEMA = 1;

/** 内存层存活时间:同一次会话里连点几下不重复读盘。磁盘层没有过期概念(那是用户点刷新的事) */
const MEM_TTL_MS = 60_000;
/**
 * 内存层的总量上限(按快照文件的字节数算;解析出来的对象大约是它的几倍)。常驻进程里读过的大快照过期就删、
 * 超了先删最早读的 —— 不能只涨不落。单份比 MEM_MAX_ENTRY_BYTES 还大的不进内存层,每次读盘。
 */
const MEM_MAX_BYTES = 32 * 1024 * 1024;
const MEM_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const MEM_MAX_ENTRIES = 512;

/**
 * 取数一致性策略。**不能只有一个 `refresh: boolean`** ——
 * 那等于说"不刷新就接受任意年代的快照",对界面尚可,对 MCP / doctor / agent 都不成立:
 *  · MCP 的 schema 里没暴露刷新 ⇒ **它永远只能拿到旧快照**;
 *  · doctor 的网络探针读快照 ⇒ **把历史上的一次成功报成"当前网络健康"**。
 * (Codex 架构评审 arch-r1 §A)
 */
export type Consistency =
  | { mode: "cache_only" }                              // 只读快照,没有就没有(离线 / 绝不联网)
  | { mode: "prefer_cache"; max_age_ms?: number }       // 有就用,可给时效上限
  | { mode: "fresh" };                                  // 必须真取(刷新 / 体检 / 正式研究运行)

export const DEFAULT_CONSISTENCY: Consistency = { mode: "prefer_cache" };

export interface Snapshot<T = unknown> {
  schema: number;
  key: string;
  endpoint: string;
  symbol: string;
  /** 取到这份数据的时刻。**必须显示给用户** */
  fetched_at: string;
  payload: T;
}

/** 插入顺序就是读入时刻的先后(每次放进去都先删旧的),从头删就是先删最早的 */
const mem = new Map<string, { at: number; snap: Snapshot; bytes: number }>();
let memBytes = 0;

function forget(file: string): void {
  const e = mem.get(file);
  if (!e) return;
  mem.delete(file);
  memBytes -= e.bytes;
}

/** 删掉过期的;再要放 `room` 字节进来时,超出上限就从最早的删起 */
function sweep(now: number, room = 0, slots = 0): void {
  for (const [file, e] of mem) {
    const over = memBytes + room > MEM_MAX_BYTES || mem.size + slots > MEM_MAX_ENTRIES;
    if (!over && now - e.at < MEM_TTL_MS) break;
    forget(file);
  }
}

function remember(file: string, snap: Snapshot, bytes: number): void {
  const now = Date.now();
  forget(file);
  sweep(now, bytes, 1);
  if (bytes > MEM_MAX_ENTRY_BYTES) return;
  mem.set(file, { at: now, snap, bytes });
  memBytes += bytes;
}

/** 诊断 / 测试用:内存层现在有几份、合计多少字节 */
export function snapshotMemoryStats(): { entries: number; bytes: number } {
  return { entries: mem.size, bytes: memBytes };
}

/**
 * 递归规范化:对象按键名排序,数组保序(数组的顺序是语义的一部分)。
 * 🔴 只排第一层不够 —— `{a:{x:1,y:2}}` 与 `{a:{y:2,x:1}}` 是**同一个查询**,
 *    却会算出两把键、各存一份、互相看不见(Codex 架构评审 arch-r1 §A-2)。
 */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return Object.keys(o).sort().reduce<Record<string, unknown>>((acc, k) => { acc[k] = canonical(o[k]); return acc; }, {});
  }
  return v;
}

/**
 * 快照键:端点 + 主体 + 参数。
 * 🔴 参数要进键 —— 同一个端点取不同参数是**不同的数据**,共用一把键会让用户看到别的查询的结果。
 */
export function snapshotKey(endpoint: string, symbol: string, args?: Record<string, unknown>): string {
  const stable = JSON.stringify(canonical(args ?? {}));
  const h = crypto.createHash("sha256").update(`${endpoint}\u0000${symbol}\u0000${stable}`).digest("hex").slice(0, 12);
  // 前缀留可读的端点名,便于人工翻 .local/snapshots/ 时认得出来
  return `${endpoint.replace(/[^\w.-]/g, "_").slice(0, 40)}-${h}`;
}

function fileOf(dataRoot: string, key: string): string {
  const dir = path.resolve(dataRoot, "snapshots");
  const abs = path.resolve(dir, `${key}.json`);
  // key 由 snapshotKey 生成(只含 \w.- 与短哈希);这里是第二道:别人换个方式造 key 也拼不出穿越
  if (path.dirname(abs) !== dir) throw new Error(`非法快照键:${JSON.stringify(key)}`);
  return abs;
}

/**
 * 快照目录和快照文件都不能是符号链接(第四轮审计 A3):`snapshots/` 被换成链接时,
 * 正常取数会跟着链接把文件写到数据目录外面,读也会读到外面的文件。数据目录本身由用户指定,不在此列。
 * Windows 的目录联接(junction)在 lstat 里同样算符号链接。
 */
function linkFree(file: string): boolean {
  for (const p of [path.dirname(file), file]) {
    try { if (fs.lstatSync(p).isSymbolicLink()) return false; } catch { /* 还不存在:写的时候会新建成普通目录 / 文件 */ }
  }
  return true;
}

/**
 * 这份快照按给定策略还能不能用。
 * @param maxAgeMs 端点自己声明的上限(注册表 `cache_max_age_sec`)。`0` = 从不缓存。
 */
export function snapshotUsable(snap: Snapshot | null, c: Consistency, endpointMaxAgeMs?: number | null): boolean {
  if (!snap || c.mode === "fresh") return false;
  // 端点声明的上限**永远生效**,调用方放宽不了 —— 它是数据本身的性质(如 session_phase 随分钟变)
  const limits = [endpointMaxAgeMs, c.mode === "prefer_cache" ? c.max_age_ms : undefined]
    .filter((x): x is number => typeof x === "number");
  if (limits.length === 0) return true;
  return within(Date.parse(snap.fetched_at), Date.now(), Math.min(...limits));
}

/** 还没旧过上限。取到的时刻在「将来」的不算:那是电脑的钟走快过、后来校准回来了,认它的话要一直用到那一刻以后 */
const within = (at: number, now: number, limitMs: number): boolean => { const age = now - at; return age >= -60_000 && age <= limitMs; };

/** 快照文件的位置(不读文件):只关心文件变没变的地方用它看修改时刻 */
export function snapshotFile(dataRoot: string, key: string): string {
  return fileOf(dataRoot, key);
}

// ---------------------------------------------------------------- 用过的记一笔、久不用的清掉

/**
 * 快照按「端点 + 主体 + 参数」分文件,参数里常带日期、代码清单,天天有新键,旧键再也没人读。
 * 不清的话只涨不落(2026-12 线上每个工作日新增约 300 MB,还连带把它引用的原始响应钉住不能清)。
 *
 * 「最近一次用到」记在旁边的 `snapshots/.used/<键>`(空文件,看它的修改时刻),**不碰快照文件本身**:
 * 别处拿快照文件的修改时刻判断「数据变没变」(day_inputs 的 stampOf、raw_retention 的引用缓存),
 * 碰了会让它们白白重算。也不能看文件的访问时刻:清理原始响应时要把每份快照都读一遍,访问时刻永远是新的。
 */
const USED_DIR = ".used";
/** 同一份快照多久记一次「用过」(进程内去重,免得每次读都写盘) */
const USED_EVERY_MS = 6 * 3600_000;
const USED_SEEN_MAX = 50_000;
const usedSeen = new Map<string, number>();

function noteUsed(file: string, now: number): void {
  const last = usedSeen.get(file);
  if (last !== undefined && now - last < USED_EVERY_MS) return;
  if (usedSeen.size >= USED_SEEN_MAX) usedSeen.clear();
  usedSeen.set(file, now);
  const dir = path.join(path.dirname(file), USED_DIR);
  const marker = path.join(dir, path.basename(file, ".json"));
  try {
    if (!linkFree(path.join(dir, "x")) || !linkFree(marker)) return;
    const t = new Date(now);
    try { fs.utimesSync(marker, t, t); } catch { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(marker, ""); }
  } catch { /* 记不上只是少一笔「用过」,不影响读 */ }
}

/** 快照键生成的文件名(`<端点>-<12 位哈希>.json`)。同目录里别的文件(如按日期命名的题材体系)不归这里管 */
const SNAPSHOT_FILE_RE = /^[\w.-]{1,40}-[0-9a-f]{12}\.json$/;

export interface SnapshotRetentionPolicy {
  enabled: boolean;
  /** 多少天没用过就删;0 = 不按天删 */
  maxIdleDays: number;
  /** 总量上限(字节),超了从最久没用的删起;0 = 不限 */
  maxTotalBytes: number;
}

export interface SnapshotPruneReport { scanned: number; removed: number; removedBytes: number; keptBytes: number; errors: number }

/**
 * 清掉久不用的取数快照。最近一次用到 = 快照写入时刻与 `.used` 记号时刻里较晚的那个。
 * 只动快照键命名的普通文件;符号链接、子目录、别的文件一概不碰。删了的只是缓存:再有人要会重新取。
 */
export async function pruneSnapshots(dataRoot: string, policy: SnapshotRetentionPolicy, now = Date.now()): Promise<SnapshotPruneReport> {
  const report: SnapshotPruneReport = { scanned: 0, removed: 0, removedBytes: 0, keptBytes: 0, errors: 0 };
  if (!policy.enabled) return report;
  const dir = path.resolve(dataRoot, "snapshots");
  const usedDir = path.join(dir, USED_DIR);
  if (!linkFree(path.join(dir, "x"))) return report;
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return report; }
  const files: { file: string; name: string; size: number; lastUse: number }[] = [];
  const usedOk = linkFree(path.join(usedDir, "x"));
  for (const e of entries) {
    if (!e.isFile() || !SNAPSHOT_FILE_RE.test(e.name)) continue;
    const file = path.join(dir, e.name);
    try {
      const st = await fs.promises.lstat(file);
      if (!st.isFile()) continue;
      let lastUse = st.mtimeMs;
      if (usedOk) {
        try { const u = await fs.promises.lstat(path.join(usedDir, e.name.slice(0, -5))); if (u.isFile()) lastUse = Math.max(lastUse, u.mtimeMs); } catch { /* 没记过 */ }
      }
      files.push({ file, name: e.name, size: st.size, lastUse });
    } catch { /* 并发删除 */ }
  }
  report.scanned = files.length;
  const remove = async (f: { file: string; name: string; size: number }): Promise<boolean> => {
    try { await fs.promises.unlink(f.file); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") { report.errors++; return false; } }
    forget(f.file);
    usedSeen.delete(f.file);
    if (usedOk) await fs.promises.unlink(path.join(usedDir, f.name.slice(0, -5))).catch(() => undefined);
    report.removed++; report.removedBytes += f.size;
    return true;
  };
  const left: typeof files = [];
  for (const f of files) {
    if (policy.maxIdleDays > 0 && now - f.lastUse > policy.maxIdleDays * 24 * 3600_000) {
      if (!(await remove(f))) left.push(f);
      continue;
    }
    left.push(f);
  }
  let total = left.reduce((a, f) => a + f.size, 0);
  if (policy.maxTotalBytes > 0 && total > policy.maxTotalBytes) {
    left.sort((a, b) => a.lastUse - b.lastUse);
    for (const f of left) {
      if (total <= policy.maxTotalBytes) break;
      if (await remove(f)) total -= f.size;
    }
  }
  report.keptBytes = total;
  // 快照已经不在的记号:顺手删掉
  if (usedOk) {
    const alive = new Set(left.map((f) => f.name.slice(0, -5)));
    let marks: fs.Dirent[] = [];
    try { marks = await fs.promises.readdir(usedDir, { withFileTypes: true }); } catch { /* 还没有 */ }
    for (const m of marks) {
      if (!m.isFile() || alive.has(m.name)) continue;
      if (fs.existsSync(path.join(dir, `${m.name}.json`))) continue;   // 清理期间刚写的新快照
      await fs.promises.unlink(path.join(usedDir, m.name)).catch(() => undefined);
    }
  }
  return report;
}

/**
 * 读快照。没有 / 结构版本对不上 → null(调用方去真取)。
 * `remember: false`:读完就丢,不进内存层(只读一次的大快照,免得挤掉常用的)。
 */
export function readSnapshot<T = unknown>(dataRoot: string, key: string, opts: { remember?: boolean } = {}): Snapshot<T> | null {
  const file = fileOf(dataRoot, key);
  if (!linkFree(file)) return null;
  const keep = opts.remember !== false;
  const now = Date.now();
  sweep(now);
  const hit = keep ? mem.get(file) : undefined;
  if (hit) { noteUsed(file, now); return hit.snap as Snapshot<T>; }
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch { return null; }
  noteUsed(file, now);
  let raw: Snapshot<T> | null;
  try { raw = JSON.parse(text) as Snapshot<T>; } catch { return null; }
  // ⚠️ 读的是产品自己写的文件,但仍要查形状:用户可能手改过,也可能是上一个版本写的
  if (!raw || typeof raw !== "object" || raw.schema !== SNAPSHOT_SCHEMA || typeof raw.fetched_at !== "string") return null;
  if (keep) remember(file, raw as Snapshot, Buffer.byteLength(text));
  return raw;
}

/**
 * 写快照。**只在这次真取到东西时调**。
 * @param valid 判断这次结果算不算"取到了"。返回 false 就不写 —— 一次失败不该被记住。
 */
export function writeSnapshot<T>(
  dataRoot: string,
  key: string,
  meta: { endpoint: string; symbol: string },
  payload: T,
  valid: (p: T) => boolean,
): Snapshot<T> | null {
  if (!valid(payload)) return null;
  const snap: Snapshot<T> = {
    schema: SNAPSHOT_SCHEMA,
    key,
    endpoint: meta.endpoint,
    symbol: meta.symbol,
    fetched_at: nowIso(),
    payload,
  };
  const file = fileOf(dataRoot, key);
  if (!linkFree(file)) return null;   // 不写:本次结果照常返回,只是不留快照
  const text = `${JSON.stringify(snap, null, 2)}\n`;
  atomicWrite(file, text);
  remember(file, snap as Snapshot, Buffer.byteLength(text));
  return snap;
}

/** 列出现有快照(诊断 / 让界面显示"这一页的数据是什么时候的") */
export function listSnapshots(dataRoot: string): { key: string; endpoint: string; symbol: string; fetched_at: string }[] {
  const dir = path.resolve(dataRoot, "snapshots");
  if (!fs.existsSync(dir) || !linkFree(path.join(dir, "x"))) return [];
  const out: { key: string; endpoint: string; symbol: string; fetched_at: string }[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json") || !linkFree(path.join(dir, f))) continue;
    const s = readJsonIfExists<Snapshot>(path.join(dir, f));
    if (s && s.schema === SNAPSHOT_SCHEMA) out.push({ key: s.key, endpoint: s.endpoint, symbol: s.symbol, fetched_at: s.fetched_at });
  }
  return out.sort((a, b) => (a.fetched_at < b.fetched_at ? 1 : -1));
}

/**
 * 由后台定时备好的查询:插件登记一条规则,告诉取数层「这份查询(按快照键认)此刻由后台按节拍在取」。
 * 命中时请求只回快照 —— 「要最新的」也一样,快照超过端点有效期也一样(后台的节拍就是它的新鲜度);
 * 源站请求只由后台发,不随看的人数增长。快照比规则给的 `max_age_ms` 还旧(后台停了、卡住了),退回平常的取数。
 * 规则在**发请求的进程**里判断「后台在别的进程里跑」,后台自己取数时不能命中,否则它永远取不到新的。
 */
export type ServedRule = (snapRoot: string, key: string) => { max_age_ms: number } | null;
const servedRules = new Set<ServedRule>();
export function registerServedFromSnapshot(rule: ServedRule): () => void {
  servedRules.add(rule);
  return () => { servedRules.delete(rule); };
}
/** 这份查询的快照还够不够直接回(规则命中且快照没旧过规则给的上限) */
export function servedFromSnapshot(snap: Snapshot | null, snapRoot: string, key: string, now = Date.now()): boolean {
  if (!snap) return false;
  const at = Date.parse(snap.fetched_at);
  if (!Number.isFinite(at)) return false;
  for (const rule of servedRules) {
    const hit = rule(snapRoot, key);
    if (hit && within(at, now, hit.max_age_ms)) return true;
  }
  return false;
}

/** 有没有规则认这把键(不看快照本身):调用方据此决定要不要为「只回快照」去读一次盘 */
export function servedRuleMatches(snapRoot: string, key: string): boolean {
  for (const rule of servedRules) if (rule(snapRoot, key)) return true;
  return false;
}

/** 测试用:清空内存层(磁盘层不动) */
export function resetSnapshotMemory(): void {
  mem.clear();
  memBytes = 0;
}

/**
 * 按日期取的数据有「定稿时刻」(注册表 `cache_settles_at`,如 `15:00+08:00`):
 * 过了那天的定稿时刻,定稿之前取的快照(盘中版本)不再当作那天的数据。日期认 YYYY-MM-DD / YYYYMMDD,认不出不管。
 */
export function preSettleSnapshot(snap: Snapshot | null, date: unknown, settlesAt: unknown, now = Date.now()): boolean {
  if (!snap || typeof settlesAt !== "string" || typeof date !== "string") return false;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(date.trim());
  if (!m) return false;
  const cut = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${settlesAt}`);
  const at = Date.parse(snap.fetched_at);
  return Number.isFinite(cut) && now >= cut && !(Number.isFinite(at) && at >= cut);
}

/**
 * 定稿快照:那天的定稿时刻以后才取到、而且信封自己说取全了(status ok)的快照,就是那天的定稿 —— 以后不会再变。
 * 端点的缓存上限(`cache_max_age_sec`)是给「按此刻算出来」的读数用的;定稿的日子不再随此刻变,不必过期重取
 * (往日的复盘打开时不该因为缓存过了期就去源站再取一遍)。没声明定稿时刻、日期认不出、没取全的都不算。
 */
export function settledSnapshot(snap: Snapshot | null, date: unknown, settlesAt: unknown): boolean {
  if (!snap || typeof settlesAt !== "string" || typeof date !== "string") return false;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(date.trim());
  if (!m) return false;
  const cut = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${settlesAt}`);
  const at = Date.parse(snap.fetched_at);
  const status = ((snap.payload as { envelope?: { status?: unknown } } | null)?.envelope)?.status;
  return Number.isFinite(cut) && Number.isFinite(at) && at >= cut && status === "ok";
}

/**
 * 那天定稿时刻以后取的、但没取全(status partial)的快照:读数是定稿后的,只是缺几样。
 * 过了有效期、甚至隔了几天,都可以先顶上、后台再补 —— 那天的数不会再变,不存在「拿别的时段冒充」;
 * 不这样的话,缺口补不回来的那些日子每次打开都要现取一遍。
 */
export function settledPartialSnapshot(snap: Snapshot | null, date: unknown, settlesAt: unknown): boolean {
  const status = ((snap?.payload as { envelope?: { status?: unknown } } | null | undefined)?.envelope)?.status;
  if (!snap || status !== "partial" || typeof settlesAt !== "string" || typeof date !== "string") return false;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(date.trim());
  const at = Date.parse(snap.fetched_at);
  return !!m && at >= Date.parse(`${m[1]}-${m[2]}-${m[3]}T${settlesAt}`);
}

// ---------------------------------------------------------------- 先回旧、后台补

/**
 * 公共读数过期时,**页面在等的那次请求**不再现取:先回上一份快照(带它取到的时刻、标「已过期」),
 * 同时后台补一份(service.ts 的 fetchEndpointCore)。页面看到 `stale` 会在几秒后再来取一次,那时就是新的。
 *
 * 哪些旧快照还能这样先顶上,由垂类决定(`setStaleServePolicy`):比如只认同一个时段里取的,
 * 跨过定稿时刻、换了日子的不顶(那等于拿别的阶段的数冒充这一阶段)。垂类没登记 = 不启用,照旧现取。
 */
export type StaleServePolicy = (fetchedAtMs: number, nowMs: number, maxAgeMs: number) => boolean;
let stalePolicy: StaleServePolicy | null = null;

export function setStaleServePolicy(policy: StaleServePolicy | null): void {
  stalePolicy = policy;
}

/** 这份过期快照能不能先顶上(垂类没登记规则时一律不能) */
export function staleServable(snap: Snapshot | null, maxAgeMs: number, now = Date.now()): boolean {
  if (!snap || !stalePolicy) return false;
  const at = Date.parse(snap.fetched_at);
  if (!Number.isFinite(at) || at > now) return false;
  try { return stalePolicy(at, now, maxAgeMs); } catch { return false; }
}

/**
 * 「页面在等」的读范围:只有在这里面的取数才会先回旧快照(HTTP 的视图、页面查询、/fetch 在这里面跑)。
 * 后台任务、AI 资料包不在里面 —— 它们要的是真数,不该拿到旧的。
 * 范围里记着「这次有没有拿旧快照顶上」,路由据此在结果上标 `stale: true`。
 */
const readScope = new AsyncLocalStorage<{ stale: boolean } | null>();

export async function servingStale<T>(fn: () => Promise<T>): Promise<{ value: T; stale: boolean }> {
  const box = { stale: false };
  const value = await readScope.run(box, fn);
  return { value, stale: box.stale };
}

/** 当前是不是在「页面在等」的读范围里 */
export function staleAllowed(): boolean {
  return !!readScope.getStore();
}

/** 记一笔:这次拿旧快照顶上了 */
export function noteStaleServed(): void {
  const box = readScope.getStore();
  if (box) box.stale = true;
}

/** 离开读范围执行(后台补取用:它不该再拿旧的,也不该给发起请求的那一屏记「已过期」) */
export function outsideReadScope<T>(fn: () => T): T {
  return readScope.run(null, fn);
}

/** 结果上标 `stale: true`(只给普通对象标;数组、空值原样返回) */
export function markStale<T>(value: T, stale: boolean): T {
  if (!stale || !value || typeof value !== "object" || Array.isArray(value)) return value;
  return { ...(value as Record<string, unknown>), stale: true } as T;
}
