/**
 * 页面 / 后台取数的原始响应保留策略(`<数据根>/mcp/<session>/raw/`)。
 *
 * 取数器每次都把上游原始响应落盘(文件名带时间戳,绝不覆盖),而页面与后台循环取数很频繁:
 * 不清理的话每天上万个小文件、上 GB,数周内写满磁盘 → 台账等用户手写数据也跟着写不进去。
 *
 * 规则(按顺序):
 * 1. 仍被某份取数快照(`<数据根>/snapshots/*.json`)引用的原始文件一律保留 ——
 *    页面读缓存时还要从它解析数据(如逐日序列),删了就坏;
 * 2. 其余文件超过保留天数(默认 7 天)的删除;
 * 3. 剩下的未引用文件总量仍超过容量上限(默认 2 GB)时,从最旧的开始删,直到降到上限以内。
 *
 * 研究运行目录(`runs/<id>/raw/`)是研究的磁盘契约,不在这里清理。
 *
 * 每天那一遍先清久不用的取数快照(snapshot.ts 的 pruneSnapshots),再清原始响应:
 * 快照删了,它钉住的原始响应才放开,按上面的规则清。
 * 只处理普通文件;符号链接、子目录一概不跟随、不删除。全程异步 IO,不阻塞 HTTP 服务。
 *
 * 配置(环境变量):
 * - `VRA_RAW_RETENTION_DAYS`:保留天数,默认 7;设 0 关闭按天清理
 * - `VRA_RAW_MAX_MB`:容量上限(MB),默认 2048;设 0 关闭容量上限
 * - `VRA_SNAPSHOT_IDLE_DAYS`:取数快照多少天没用过就删,默认 7;设 0 关闭按天清理
 * - `VRA_SNAPSHOT_MAX_MB`:取数快照总量上限(MB),默认 1024,超了从最久没用的删起;设 0 关闭
 * - `VRA_RAW_RETENTION=off`:整体关闭(快照一起)
 */
import fs from "node:fs";
import path from "node:path";
import { pruneSnapshots, type SnapshotRetentionPolicy } from "./snapshot.ts";

export interface RawRetentionPolicy {
  enabled: boolean;
  maxAgeDays: number;
  maxTotalBytes: number;
}

export const DEFAULT_RAW_RETENTION_DAYS = 7;
export const DEFAULT_RAW_MAX_MB = 2048;
const DAY_MS = 24 * 3600 * 1000;

function nonNegative(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function rawRetentionPolicy(env: NodeJS.ProcessEnv = process.env): RawRetentionPolicy {
  return {
    enabled: (env.VRA_RAW_RETENTION ?? "").toLowerCase() !== "off",
    maxAgeDays: nonNegative(env.VRA_RAW_RETENTION_DAYS, DEFAULT_RAW_RETENTION_DAYS),
    maxTotalBytes: Math.floor(nonNegative(env.VRA_RAW_MAX_MB, DEFAULT_RAW_MAX_MB) * 1024 * 1024),
  };
}

export const DEFAULT_SNAPSHOT_IDLE_DAYS = 7;
export const DEFAULT_SNAPSHOT_MAX_MB = 1024;

export function snapshotRetentionPolicy(env: NodeJS.ProcessEnv = process.env): SnapshotRetentionPolicy {
  return {
    enabled: (env.VRA_RAW_RETENTION ?? "").toLowerCase() !== "off",
    maxIdleDays: nonNegative(env.VRA_SNAPSHOT_IDLE_DAYS, DEFAULT_SNAPSHOT_IDLE_DAYS),
    maxTotalBytes: Math.floor(nonNegative(env.VRA_SNAPSHOT_MAX_MB, DEFAULT_SNAPSHOT_MAX_MB) * 1024 * 1024),
  };
}

export interface RawPruneReport {
  scanned: number;
  removed: number;
  removedBytes: number;
  keptBytes: number;
  protected: number;
  errors: number;
}

// 文件名里可能有 +(计算型端点的来源写成「eastmoney+calc」,落盘名就带 +):漏了它,快照引用的原文只认到 + 之前、保护不住,7 天后被删
const RAW_REF_RE = /raw\/[A-Za-z0-9_.+-]+/g;

/**
 * 快照文件 → 它引用的原始文件。按文件修改时间缓存:环形清理几分钟跑一次,
 * 快照多数没变,不必每次把几十 MB 的快照全读一遍(修改时间、大小、inode 任一变了就重读)。
 *
 * 同一份引用存两种形状,都只在快照变了重读时算一次:
 * - `refs`:绝对路径,给每天那一遍(pruneRawResponses)按完整路径比对;
 * - `byDir`:按所在目录(绝对路径)分组的文件名,给环形清理只取本会话 raw 目录那一组、按文件名比对 ——
 *   不必每次给目录里四万多个文件各拼一遍完整路径。按「目录 + 文件名」两级比对和按完整路径比对等价:
 *   引用都是 path.resolve 出来的规范绝对路径,dirname / basename 拆开再拼回去就是它本身;
 *   别的会话目录里的同名文件落在另一组,不会被算进来。
 */
interface SnapshotRefs { mtimeMs: number; size: number; ino: number; refs: string[]; byDir: Map<string, string[]> }
const refCache = new Map<string, SnapshotRefs>();

/** 刷新快照引用缓存,返回此刻每份快照的引用(只含能读、能解析的普通文件) */
async function snapshotRefs(dataRoot: string): Promise<SnapshotRefs[]> {
  const out: SnapshotRefs[] = [];
  const dir = path.join(dataRoot, "snapshots");
  let names: string[];
  try { names = await fs.promises.readdir(dir); } catch { return out; }
  const seen = new Set<string>();
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    seen.add(file);
    let st: fs.Stats;
    try {
      st = await fs.promises.lstat(file);
      if (!st.isFile()) continue;
    } catch { continue; }
    const hit = refCache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.ino === st.ino) { out.push(hit); continue; }
    let text: string;
    try { text = await fs.promises.readFile(file, "utf8"); } catch { continue; }
    let outDir: string | null = null;
    try {
      const snap = JSON.parse(text) as { payload?: { out_dir?: unknown } };
      if (typeof snap.payload?.out_dir === "string") outDir = snap.payload.out_dir;
    } catch { continue; }
    const refs: string[] = [];
    const byDir = new Map<string, string[]>();
    if (outDir) {
      const base = path.resolve(dataRoot, outDir);
      // 🔴 只记不同的:一份快照里每条证据都带着它的原始文件,几百条证据常常指向同一个文件。
      //    原来每出现一次就记一条路径,常驻一百多 MB、每个取数的进程各背一份
      //    (2026-12-21 线上实测:五千多份快照共出现约 79 万次、去重后约 4 万个;后台进程重启后新增常驻内存的九成在这张表里)。
      for (const ref of new Set(text.match(RAW_REF_RE) ?? [])) {
        const abs = path.resolve(base, ref);
        refs.push(abs);
        const d = path.dirname(abs);
        const group = byDir.get(d);
        if (group) group.push(path.basename(abs)); else byDir.set(d, [path.basename(abs)]);
      }
    }
    const entry: SnapshotRefs = { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, refs, byDir };
    refCache.set(file, entry);
    out.push(entry);
  }
  for (const file of refCache.keys()) if (file.startsWith(dir + path.sep) && !seen.has(file)) refCache.delete(file);
  return out;
}

/** 引用缓存此刻记着几份快照、合计几条引用(给测试和排查用) */
export function rawRefCacheStats(): { snapshots: number; refs: number } {
  let refs = 0;
  for (const s of refCache.values()) refs += s.refs.length;
  return { snapshots: refCache.size, refs };
}

/** 所有快照引用到的原始文件(绝对路径) */
async function referencedRawFiles(dataRoot: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const s of await snapshotRefs(dataRoot)) for (const r of s.refs) out.add(r);
  return out;
}

/** 快照引用到的、就在 dir 这个目录里的原始文件名(dir 按绝对路径比,只认这一个目录,不含子目录和别的会话) */
async function referencedRawNames(dataRoot: string, dir: string): Promise<Set<string>> {
  const out = new Set<string>();
  const abs = path.resolve(dir);
  for (const s of await snapshotRefs(dataRoot)) {
    const group = s.byDir.get(abs);
    if (group) for (const n of group) out.add(n);
  }
  return out;
}

/** 列出 mcp/<session>/raw/ 下的普通文件 */
async function rawFiles(dataRoot: string): Promise<{ file: string; size: number; mtimeMs: number }[]> {
  const root = path.join(dataRoot, "mcp");
  const out: { file: string; size: number; mtimeMs: number }[] = [];
  let sessions: fs.Dirent[];
  try { sessions = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return out; }
  for (const s of sessions) {
    if (!s.isDirectory()) continue;   // 符号链接的 Dirent 不是 directory:不跟随
    const dir = path.join(root, s.name, "raw");
    let entries: fs.Dirent[];
    try {
      if (!(await fs.promises.lstat(dir)).isDirectory()) continue;
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch { continue; }
    for (const e of entries) {
      if (!e.isFile()) continue;
      const file = path.join(dir, e.name);
      try {
        const st = await fs.promises.lstat(file);
        if (st.isFile()) out.push({ file, size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* 并发删除 */ }
    }
  }
  return out;
}

export async function pruneRawResponses(dataRoot: string, policy: RawRetentionPolicy = rawRetentionPolicy(), now = Date.now()): Promise<RawPruneReport> {
  const report: RawPruneReport = { scanned: 0, removed: 0, removedBytes: 0, keptBytes: 0, protected: 0, errors: 0 };
  if (!policy.enabled) return report;
  const files = await rawFiles(dataRoot);
  report.scanned = files.length;
  if (!files.length) return report;
  const keep = await referencedRawFiles(dataRoot);
  const remove = async (f: { file: string; size: number }) => {
    try { await fs.promises.unlink(f.file); report.removed++; report.removedBytes += f.size; return true; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") report.errors++; return false; }
  };
  const candidates: { file: string; size: number; mtimeMs: number }[] = [];
  for (const f of files) {
    if (keep.has(f.file)) { report.protected++; report.keptBytes += f.size; continue; }
    if (policy.maxAgeDays > 0 && now - f.mtimeMs > policy.maxAgeDays * DAY_MS) {
      if (!(await remove(f))) report.keptBytes += f.size;
      continue;
    }
    candidates.push(f);
  }
  let total = candidates.reduce((a, f) => a + f.size, 0) + report.keptBytes;
  if (policy.maxTotalBytes > 0 && total > policy.maxTotalBytes) {
    candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const f of candidates) {
      if (total <= policy.maxTotalBytes) { report.keptBytes += f.size; continue; }
      if (await remove(f)) total -= f.size; else report.keptBytes += f.size;
    }
  } else {
    report.keptBytes += candidates.reduce((a, f) => a + f.size, 0);
  }
  return report;
}

export interface RawRingPolicy {
  /** 每个会话保留的未引用原始文件数;0 = 关闭 */
  keep: number;
  /** 新写多少个原始文件后触发一次 */
  every: number;
}

export const DEFAULT_RAW_RING = 1000;

/** 环形保留:`VRA_RAW_RING`(默认 1000,0 关闭);`VRA_RAW_RETENTION=off` 时也关闭 */
export function rawRingPolicy(env: NodeJS.ProcessEnv = process.env): RawRingPolicy {
  if ((env.VRA_RAW_RETENTION ?? "").toLowerCase() === "off") return { keep: 0, every: 0 };
  const keep = Math.floor(nonNegative(env.VRA_RAW_RING, DEFAULT_RAW_RING));
  return { keep, every: Math.max(1, Math.ceil(keep / 5)) };
}

/** 取数器落盘的文件名带微秒时间戳(common.py 的 save_raw:`<来源>_<端点>_<YYYYMMDDTHHMMSSffffff>_<pid>_<4 位十六进制>.<扩展名>`) */
const RAW_STAMP_RE = /_(\d{8}T\d{12})_\d+_[0-9a-f]{4}\.[A-Za-z0-9]+$/;

/**
 * 环形保留(页面 / 后台轮询的会话):`mcp/<session>/raw/` 里**未被快照引用**的文件只留最新的 keep 个。
 * 按天 / 总量的清理(pruneRawResponses)仍照常运行;环形保留让高频轮询的会话不必等到每天那一次。
 * 被快照引用的文件一律保留(页面读缓存时还要解析它);只处理普通文件,不跟随符号链接。
 *
 * 新旧按文件名里的时间戳排,不逐个查文件信息:这个目录常年四万多个文件(大多被快照钉住),
 * 原来每次都对每个文件查一遍,网站版盘中这一项占后台进程 CPU 的一成多。文件名不是取数器格式的才查修改时间。
 * keptBytes 不统计(要逐个查大小);removedBytes 只算删掉的那些。
 *
 * 调用方(service.ts 的 noteRawWritten)已按会话限成至少五分钟一遍,贵在单次:四万多个条目各拼一遍完整路径、
 * 各建一个对象、各跑一遍时间戳正则,再拿完整路径去比四万多条引用。现在第一遍只用 Dirent 自带的文件名计数、
 * 判断格式(不取出时间戳),被快照钉住的按文件名直接跳过,只给剩下没钉住的那一两千个取时间戳、排序,
 * 真要删的那几个才拼完整路径。删哪些文件和原来逐个一致。
 */
export async function pruneRawRing(dataRoot: string, session: string, keep: number): Promise<RawPruneReport> {
  const report: RawPruneReport = { scanned: 0, removed: 0, removedBytes: 0, keptBytes: 0, protected: 0, errors: 0 };
  if (keep <= 0 || !/^[A-Za-z0-9_.-]{1,80}$/.test(session) || session === "." || session === "..") return report;
  const dir = path.join(dataRoot, "mcp", session, "raw");
  let entries: fs.Dirent[];
  try {
    if (!(await fs.promises.lstat(dir)).isDirectory()) return report;
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch { return report; }
  // 第一遍:只认普通文件。取数器格式的只记名字(时间戳留到确定没被钉住再取);
  // 不是取数器格式的当场查修改时间(和原来同一时刻查,查不到 / 已不是普通文件就不算进来)
  const names: string[] = [];
  const mtimeOrder = new Map<string, string>();
  for (const e of entries) {
    if (!e.isFile()) continue;   // 符号链接、子目录:Dirent 不是普通文件,不跟随
    if (RAW_STAMP_RE.test(e.name)) { names.push(e.name); continue; }
    try {
      const st = await fs.promises.lstat(path.join(dir, e.name));
      if (!st.isFile()) continue;
      mtimeOrder.set(e.name, orderOfMtime(st.mtimeMs));
      names.push(e.name);
    } catch { /* 并发删除 */ }
  }
  report.scanned = names.length;
  if (names.length <= keep) return report;
  const protectedNames = await referencedRawNames(dataRoot, dir);
  const free: { name: string; order: string }[] = [];
  for (const name of names) {
    if (protectedNames.has(name)) { report.protected++; continue; }
    free.push({ name, order: mtimeOrder.get(name) ?? RAW_STAMP_RE.exec(name)?.[1] ?? "" });
  }
  // 同一目录下按名字比和按完整路径比先后一样(前缀相同),名字又不重复
  free.sort((a, b) => (a.order < b.order ? 1 : a.order > b.order ? -1 : a.name < b.name ? 1 : -1));
  for (let i = keep; i < free.length; i++) {
    const file = path.join(dir, free[i]!.name);
    try {
      const st = await fs.promises.lstat(file);
      if (!st.isFile()) continue;
      await fs.promises.unlink(file);
      report.removed++; report.removedBytes += st.size;
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") report.errors++; }
  }
  return report;
}

/** 修改时间 → 和文件名里的时间戳同一格式(北京时间 YYYYMMDDTHHMMSS + 6 位小数秒),两种文件排在一起 */
function orderOfMtime(mtimeMs: number): string {
  const d = new Date(mtimeMs + 8 * 3600_000);
  const p2 = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}${p2(d.getUTCMilliseconds(), 3)}000`;
}

/**
 * 后台定期清理:启动后稍等一会儿跑一次,之后每天一次。返回停止函数。
 * 同一时刻只跑一次;出错只记日志。
 */
export function startRawRetention(dataRoot: string, opts: { env?: NodeJS.ProcessEnv; firstDelayMs?: number; intervalMs?: number; log?: (line: string) => void } = {}): () => void {
  const policy = rawRetentionPolicy(opts.env);
  if (!policy.enabled) return () => undefined;
  const log = opts.log ?? ((line: string) => console.error(line));
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    pruneSnapshots(dataRoot, snapshotRetentionPolicy(opts.env)).then((r) => {
      if (r.removed || r.errors) log(`[snapshot-retention] 清理久不用的取数快照 ${r.removed} 份(${Math.round(r.removedBytes / 1024 / 1024)} MB),保留 ${Math.round(r.keptBytes / 1024 / 1024)} MB${r.errors ? `,${r.errors} 份删除失败` : ""}`);
    }, (e) => log(`[snapshot-retention] 清理失败:${e instanceof Error ? e.message : String(e)}`))
      .then(() => pruneRawResponses(dataRoot, policy)).then((r) => {
      if (r.removed || r.errors) log(`[raw-retention] 清理原始响应 ${r.removed} 个(${Math.round(r.removedBytes / 1024 / 1024)} MB),保留 ${Math.round(r.keptBytes / 1024 / 1024)} MB${r.errors ? `,${r.errors} 个删除失败` : ""}`);
    }, (e) => log(`[raw-retention] 清理失败:${e instanceof Error ? e.message : String(e)}`))
      .finally(() => { running = false; });
  };
  const first = setTimeout(run, opts.firstDelayMs ?? 30_000);
  const every = setInterval(run, opts.intervalMs ?? DAY_MS);
  first.unref();
  every.unref();
  return () => { clearTimeout(first); clearInterval(every); };
}
