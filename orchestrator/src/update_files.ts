import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/**
 * 不靠 git 的一键更新:给整包解压、拷贝安装这类没有 .git 的源码安装用。
 *
 * 做法:
 * 1. 从 GitHub 官方接口取当前版本和新版本两个标签各自的提交编号和完整文件清单(每个文件的 git 对象编号)。
 * 2. 对照当前版本的清单检查本机文件:改过程序文件就不动(和 git 安装的规矩一样),只打包说明类文件不算改动。
 * 3. 下载新版本的源码包(GitHub 官方,失败再走国内镜像),逐个文件算 git 对象编号,和官方清单一字不差才用。
 * 4. 只换有变化的文件,换之前把旧文件备份;任何一步失败都从备份退回。
 * 用户数据(数据目录)、依赖目录和清单之外的文件一概不碰。
 */

export interface TreeEntry { sha: string; mode: string }
export type Tree = Map<string, TreeEntry>;

/** 整包里和 git 版本本来就可能不同的打包说明类文件:不当成用户改动,更新时直接换成新版本的 */
const PACKAGING = new Set([
  "AGENTS.md", "README.md", "README_en.md", "CHANGELOG.md", ".gitignore",
  "skills/askill/workbuddy-metadata.json", "skills/askill/SKILL.md",
  "skills/askill/scripts/package-workbuddy.py", "skills/askill/scripts/test_package_workbuddy.py",
]);
/** 整包可能不带的文件(测试、仓库自动化):本机没有不算改动 */
const OPTIONAL_PREFIXES = ["desktop/test/", "orchestrator/test/", ".github/", "assets/askill/"];
/** 不是安装说明里的旧整包清单就留着;更新后它描述的是旧版本，换成新版本后删掉，免得下次核对拿旧清单对新文件 */
export const STALE_BUNDLE_MANIFEST = "source-manifest.json";

export function blobSha(content: Buffer): string {
  return crypto.createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

/** 和官方对象编号一致:原样一致，或者换行统一成 LF 后一致(.cmd 这类文件在源码包里是 CRLF) */
export function matchesBlob(content: Buffer, sha: string): boolean {
  if (blobSha(content) === sha) return true;
  if (!content.includes(13)) return false;
  return blobSha(Buffer.from(content.toString("latin1").replace(/\r\n/g, "\n"), "latin1")) === sha;
}

/** 读 tar.gz:返回「去掉最外层目录后的路径 → 内容」,只收普通文件;顺带返回 GitHub 写在包头里的提交编号 */
export function readTarGz(gz: Buffer): { files: Map<string, Buffer>; commit: string | null } {
  const tar = zlib.gunzipSync(gz);
  const files = new Map<string, Buffer>();
  let commit: string | null = null;
  let longName: string | null = null;
  let paxPath: string | null = null;
  const text = (b: Buffer) => b.toString("utf8").replace(/\0.*$/s, "");
  const pax = (b: Buffer) => {
    const out: Record<string, string> = {};
    let i = 0;
    while (i < b.length) {
      const sp = b.indexOf(32, i);
      if (sp < 0) break;
      const len = Number(b.toString("utf8", i, sp));
      if (!Number.isFinite(len) || len <= 0) break;
      const rec = b.toString("utf8", sp + 1, i + len - 1);
      const eq = rec.indexOf("=");
      if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
      i += len;
    }
    return out;
  };
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const size = parseInt(text(h.subarray(124, 136)).trim() || "0", 8);
    const type = String.fromCharCode(h[156]!);
    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "g") { const c = pax(body).comment; if (c && /^[0-9a-f]{40,64}$/.test(c)) commit = c; continue; }
    if (type === "x") { paxPath = pax(body).path ?? null; continue; }
    if (type === "L") { longName = text(body); continue; }
    const prefix = text(h.subarray(345, 500));
    const name = paxPath ?? longName ?? (prefix ? `${prefix}/${text(h.subarray(0, 100))}` : text(h.subarray(0, 100)));
    paxPath = null; longName = null;
    if (type !== "0" && type !== "\0") continue;
    const rel = name.split("/").slice(1).join("/");
    if (!rel || rel.split("/").some((p) => p === ".." || p === "")) continue;
    files.set(rel, Buffer.from(body));
  }
  return { files, commit };
}

export interface FileUpdateDeps {
  repoRoot: string;
  repoSlug: string;
  fetchImpl?: typeof fetch;
  /** 下载源码包的地址:先官方，再镜像 */
  archiveUrls: string[];
  installDependencies: () => Promise<{ code: number }>;
  dependencyFiles: string[];
}

export type FileUpdateResult =
  | { ok: true; changed: number; depsChanged: boolean; uiDepsChanged: boolean; via: string }
  | { ok: false; code: string; detail: string; step: string };

async function api<T>(d: FileUpdateDeps, url: string, accept = "application/vnd.github+json"): Promise<T | null> {
  try {
    const res = await (d.fetchImpl ?? fetch)(url, { headers: { Accept: accept, "User-Agent": "askill-update" }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    return (accept.endsWith("sha") ? (await res.text()).trim() : await res.json()) as T;
  } catch { return null; }
}

/** 官方接口:标签 → 提交编号 → 完整文件清单 */
export async function officialTree(d: FileUpdateDeps, tag: string): Promise<{ commit: string; tree: Tree } | null> {
  const base = `https://api.github.com/repos/${d.repoSlug}`;
  const commit = await api<string>(d, `${base}/commits/${encodeURIComponent(tag)}`, "application/vnd.github.sha");
  if (!commit || !/^[0-9a-f]{40,64}$/.test(commit)) return null;
  const body = await api<{ truncated?: boolean; tree?: { path: string; type: string; sha: string; mode: string }[] }>(d, `${base}/git/trees/${commit}?recursive=1`);
  if (!body?.tree || body.truncated) return null;
  const tree: Tree = new Map();
  for (const e of body.tree) if (e.type === "blob") tree.set(e.path, { sha: e.sha, mode: e.mode });
  return { commit, tree };
}

const read = (file: string): Buffer | null => { try { return fs.readFileSync(file); } catch { return null; } };

/** 本机相对当前版本改过的程序文件(打包说明类、整包本来就不带的不算) */
export function localChanges(repoRoot: string, current: Tree): string[] {
  const changed: string[] = [];
  for (const [rel, e] of current) {
    const optional = OPTIONAL_PREFIXES.some((p) => rel.startsWith(p));
    const content = read(path.join(repoRoot, rel));
    if (!content) { if (!optional && !PACKAGING.has(rel)) changed.push(rel); continue; }
    if (!matchesBlob(content, e.sha) && !PACKAGING.has(rel) && !optional) changed.push(rel);
  }
  return changed;
}

/** 跑一次不靠 git 的更新;onStep 报进度。成功时文件已换好(依赖也按需重装了),失败时已全部退回 */
export async function applyFileUpdate(d: FileUpdateDeps, from: string, to: string, tag: string, onStep: (s: string) => void): Promise<FileUpdateResult> {
  const fail = (code: string, detail: string, step: string): FileUpdateResult => ({ ok: false, code, detail, step });
  onStep("正在向 GitHub 官方核对当前版本和新版本的文件清单…");
  const [cur, next] = await Promise.all([officialTree(d, `v${from}`), officialTree(d, tag)]);
  if (!next) return fail("fetch_failed", "连不上 GitHub 官方接口，没法核对新版本的文件，所以没有动。请检查网络后重试。原版本没有改动。", "核对");
  if (!cur) return fail("not_release", `当前的 ${from} 不是 GitHub 上正式发布过的版本，核对不了本机文件有没有改过，所以没有动。请到发布页下载新版本。`, "核对");
  const changed = localChanges(d.repoRoot, cur.tree);
  if (changed.length) {
    return fail("local_changes", `本机改过 ${changed.length} 个项目文件（如 ${changed.slice(0, 3).join("、")}），一键更新会覆盖它们，所以没有动。可以先把改动另存，再更新。`, "检查");
  }

  // 下载并逐个文件核对
  let files: Map<string, Buffer> | null = null;
  let via = "";
  for (const [i, url] of d.archiveUrls.entries()) {
    onStep(i === 0 ? `正在从 GitHub 下载 ${to}…` : `GitHub 下载不成，改从国内镜像下载 ${to}（下好后和官方逐个文件核对）…`);
    let buf: Buffer;
    try {
      const res = await (d.fetchImpl ?? fetch)(url, { headers: { "User-Agent": "askill-update" }, redirect: "follow", signal: AbortSignal.timeout(5 * 60_000) });
      if (!res.ok) continue;
      buf = Buffer.from(await res.arrayBuffer());
    } catch { continue; }
    let parsed: ReturnType<typeof readTarGz>;
    try { parsed = readTarGz(buf); } catch { continue; }
    if (parsed.commit && parsed.commit !== next.commit) continue;
    const ok = [...next.tree].every(([rel, e]) => { const c = parsed.files.get(rel); return !!c && matchesBlob(c, e.sha); });
    if (!ok) continue;
    files = parsed.files;
    via = i === 0 ? "official" : "mirror";
    break;
  }
  if (!files) return fail("fetch_failed", "从 GitHub 和国内镜像都没能下载到和官方一致的新版本，请检查网络后重试。原版本没有改动。", "下载");

  // 要换的:新增或内容变了的;要删的:旧版本有、新版本没有的
  const writes: string[] = [];
  for (const [rel, e] of next.tree) {
    const local = read(path.join(d.repoRoot, rel));
    if (!local || !matchesBlob(local, e.sha)) writes.push(rel);
  }
  const removes = [...cur.tree.keys()].filter((rel) => !next.tree.has(rel) && fs.existsSync(path.join(d.repoRoot, rel)));
  const touched = [...writes, ...removes];
  const depsChanged = touched.some((f) => d.dependencyFiles.includes(f));
  const uiDepsChanged = touched.some((f) => f === "desktop/package.json" || f === "desktop/package-lock.json");

  onStep(`正在切换到 ${to}（${writes.length} 个文件更新，${removes.length} 个删除）…`);
  const backup = path.join(d.repoRoot, `.askill-update-backup-${Date.now()}`);
  const saved: { rel: string; existed: boolean }[] = [];
  const restore = () => {
    for (const { rel, existed } of saved.reverse()) {
      const target = path.join(d.repoRoot, rel);
      try {
        if (existed) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(path.join(backup, rel), target); }
        else fs.rmSync(target, { force: true });
      } catch { /* 尽量退回其余文件 */ }
    }
  };
  try {
    for (const rel of touched) {
      const target = path.join(d.repoRoot, rel);
      const existed = fs.existsSync(target);
      if (existed) {
        fs.mkdirSync(path.dirname(path.join(backup, rel)), { recursive: true });
        fs.copyFileSync(target, path.join(backup, rel));
      }
      saved.push({ rel, existed });
      if (removes.includes(rel)) { fs.rmSync(target, { force: true }); continue; }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, files.get(rel)!);
      if (next.tree.get(rel)!.mode === "100755") fs.chmodSync(target, 0o755);
    }
  } catch {
    restore();
    fs.rmSync(backup, { recursive: true, force: true });
    return fail("switch_failed", "写入新版本文件时出错，已退回原版本。", "切换");
  }

  if (depsChanged) {
    onStep("依赖有变化，正在重装（可能要几分钟）…");
    if ((await d.installDependencies()).code !== 0) {
      restore();
      onStep("新依赖没装上，正在恢复原版本的依赖…");
      await d.installDependencies();
      fs.rmSync(backup, { recursive: true, force: true });
      return fail("install_failed", "新版本的依赖没装上，已退回原版本。请检查网络后重试。", "安装依赖");
    }
  }
  fs.rmSync(backup, { recursive: true, force: true });
  // 整包带的旧清单描述的是旧版本:留着会让下次核对拿旧清单对新文件
  fs.rmSync(path.join(d.repoRoot, STALE_BUNDLE_MANIFEST), { force: true });
  return { ok: true, changed: touched.length, depsChanged, uiDepsChanged, via };
}
