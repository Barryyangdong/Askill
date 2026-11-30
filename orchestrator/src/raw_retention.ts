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
 * 只处理普通文件;符号链接、子目录一概不跟随、不删除。全程异步 IO,不阻塞 HTTP 服务。
 *
 * 配置(环境变量):
 * - `VRA_RAW_RETENTION_DAYS`:保留天数,默认 7;设 0 关闭按天清理
 * - `VRA_RAW_MAX_MB`:容量上限(MB),默认 2048;设 0 关闭容量上限
 * - `VRA_RAW_RETENTION=off`:整体关闭
 */
import fs from "node:fs";
import path from "node:path";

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

export interface RawPruneReport {
  scanned: number;
  removed: number;
  removedBytes: number;
  keptBytes: number;
  protected: number;
  errors: number;
}

const RAW_REF_RE = /raw\/[A-Za-z0-9_.-]+/g;

/** 所有快照引用到的原始文件(绝对路径) */
async function referencedRawFiles(dataRoot: string): Promise<Set<string>> {
  const out = new Set<string>();
  const dir = path.join(dataRoot, "snapshots");
  let names: string[];
  try { names = await fs.promises.readdir(dir); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    let text: string;
    try {
      const st = await fs.promises.lstat(file);
      if (!st.isFile()) continue;
      text = await fs.promises.readFile(file, "utf8");
    } catch { continue; }
    let outDir: string | null = null;
    try {
      const snap = JSON.parse(text) as { payload?: { out_dir?: unknown } };
      if (typeof snap.payload?.out_dir === "string") outDir = snap.payload.out_dir;
    } catch { continue; }
    if (!outDir) continue;
    const base = path.resolve(dataRoot, outDir);
    for (const ref of text.match(RAW_REF_RE) ?? []) out.add(path.resolve(base, ref));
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
    pruneRawResponses(dataRoot, policy).then((r) => {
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
