import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { REPO_SLUG } from "./brand.ts";
import { installKind, isNewer, parseVersion, updateStatus, type UpdateDeps } from "./update_check.ts";
import { productVersion } from "./version.ts";
import { applyFileUpdate } from "./update_files.ts";

/**
 * 一键更新(只管源码安装):把本机项目快进到 GitHub 上最新的**正式发布**标签,依赖有变就重装,然后请启动器重启。
 *
 * 边界:
 * - 只认正式发布(Release)的标签,不跟 main —— main 上随时可能有没做完的改动。
 * - 标签只从官方仓库地址取,不用本机 origin(那个谁都能改)。
 * - 只做快进:本机改过受管文件、或有不在正式版本里的提交,一律不动,说明原因。
 * - 有任务在跑就不更新,免得换代码时把用户的任务打断。
 * - 用户数据都在数据目录(.local),更新不碰它。
 * - 任何一步失败都退回原来的版本。
 */
export const OFFICIAL_REPO = `https://github.com/${REPO_SLUG}.git`;
/**
 * 国内连不上 GitHub 时的下载镜像(地址前缀 + 官方地址)。只在官方地址下载失败后才用;
 * 镜像下到的版本必须和 GitHub 官方接口报的提交编号完全一致才算数,对不上就丢掉,
 * 官方接口也连不上就不用镜像 —— 镜像只管搬运,不当来源。
 */
export const DOWNLOAD_MIRRORS = ["https://ghfast.top/", "https://gh-proxy.com/"];
export const RELEASE_COMMIT_API = (tag: string) => `https://api.github.com/repos/${REPO_SLUG}/commits/${encodeURIComponent(tag)}`;
/** 启动器认这个退出码:本机 API 主动退出,请求整套服务用新代码重启 */
export { RESTART_EXIT_CODE } from "./supervisor.ts";
/** 依赖清单:这些文件变了才重装依赖 */
export const DEPENDENCY_FILES = [
  "orchestrator/package-lock.json", "orchestrator/package.json",
  "desktop/package-lock.json", "desktop/package.json",
  ".agents/skills/data-access/scripts/requirements.txt", "scripts/setup",
];

export type ApplyState = "running" | "done" | "failed";
export type RestartScope = "all" | "backend";

/** 启动器经 VRA_LAUNCHER_RESTART 告诉 API 它能接住「更新完请重启」(退出码 75):1 = 整套,backend = 只换后端 */
export function launcherRestart(env: NodeJS.ProcessEnv = process.env): { canRestart: boolean; restartScope: RestartScope } {
  const v = env.VRA_LAUNCHER_RESTART;
  return { canRestart: v === "1" || v === "backend", restartScope: v === "backend" ? "backend" : "all" };
}

/** 页面服务器(vite)用到的依赖清单:变了只重启后端不够,得整套重开 */
const UI_DEPENDENCY_FILES = new Set(["desktop/package-lock.json", "desktop/package.json"]);
export interface ApplyJob {
  state: ApplyState;
  step: string;
  from: string;
  to: string;
  /** done 时:auto = 启动器马上用新代码重启;manual = 请用户自己重启 */
  restart?: "auto" | "manual";
  code?: string;
  detail?: string;
}

export interface RunResult { code: number; stdout: string; stderr: string }
export type Runner = (file: string, args: string[], opts: { cwd: string; timeoutMs: number }) => Promise<RunResult>;

export interface ApplyDeps extends UpdateDeps {
  run?: Runner;
  /** 还在跑的后台任务数 */
  busy?: () => number;
  /** 启动器能不能自动重启(startup.ts 或 backend_supervisor.ts 拉起的 API 才能) */
  canRestart?: boolean;
  /**
   * 自动重启能换掉哪些进程:all = 整套(startup.ts:页面服务器也重启);backend = 只换本机 API 与后台进程
   * (Windows 的 backend_supervisor.ts,页面服务器由 PowerShell 启动脚本管着、不重启)。默认 all。
   */
  restartScope?: RestartScope;
  platform?: NodeJS.Platform;
  /** 测试用:改用本机的仓库;正式运行固定是官方地址 */
  repoUrl?: string;
  /** 测试用:按文件更新时下载源码包的地址(默认 GitHub 官方，再国内镜像) */
  archiveUrls?: string[];
  /** 测试用:换掉镜像清单;空数组 = 不用镜像 */
  mirrors?: string[];
  /** 测试用:把镜像前缀替换为本机的仓库地址 */
  mirrorUrl?: (prefix: string) => string;
  /** 测试用:本机这个端口有没有程序在听(查 git 代理是不是开着) */
  probe?: (host: string, port: number) => Promise<boolean>;
}

/** 项目不是 git 检出:由 applyUpdate 改走按文件更新 */
class NotGitCheckout extends Error {
  from: string; to: string; tag: string;
  constructor(from: string, to: string, tag: string) { super("not a git checkout"); this.from = from; this.to = to; this.tag = tag; }
}

class UpdateRefused extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
const refuse = (code: string, message: string): never => { throw new UpdateRefused(code, message); };

const defaultRunner: Runner = (file, args, opts) => new Promise((resolve) => {
  // 不经过 shell;git 不弹任何交互提示
  const child = spawn(file, args, { cwd: opts.cwd, shell: false, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (c: string) => { stdout = (stdout + c).slice(-200_000); });
  child.stderr.setEncoding("utf8").on("data", (c: string) => { stderr = (stderr + c).slice(-20_000); });
  const timer = setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs);
  child.once("error", (e) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: e.message }); });
  child.once("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
});

/** 能不能在这台机器上一键更新;不能就说清楚为什么。不改任何东西 */
export async function updatePreflight(d: ApplyDeps): Promise<{ ok: true; from: string; to: string; tag: string; head: string; branch: string | null } | { ok: false; code: string; detail: string }> {
  try {
    return { ok: true, ...(await preflight(d)) };
  } catch (e) {
    if (e instanceof NotGitCheckout) return { ok: true, from: e.from, to: e.to, tag: e.tag, head: "", branch: null };
    if (e instanceof UpdateRefused) return { ok: false, code: e.code, detail: e.message };
    throw e;
  }
}

async function git(d: ApplyDeps, args: string[], timeoutMs = 30_000): Promise<RunResult> {
  return (d.run ?? defaultRunner)("git", args, { cwd: d.repoRoot, timeoutMs });
}

const portOpen = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const socket = net.connect({ host, port });
  const done = (open: boolean) => { socket.destroy(); resolve(open); };
  socket.setTimeout(1500, () => done(false));
  socket.once("connect", () => done(true));
  socket.once("error", () => done(false));
});

/**
 * git 连 GitHub 用的代理指向本机、但那个端口没有程序在听:返回代理地址和它设在哪里;否则 null。
 * 常见情形:以前开过代理软件并写进了 git 全局设置,后来软件关了,git 还一直往那个端口送。
 * 只认本机地址(127.x / localhost / ::1):连不上就是代理没开，不会误判成网络慢。
 */
export async function deadGitProxy(d: ApplyDeps): Promise<{ proxy: string; source: string } | null> {
  const configured = (await git(d, ["config", "--get-urlmatch", "http.proxy", OFFICIAL_REPO])).stdout.trim();
  const env = d.env ?? process.env;
  // git 的规矩:http.proxy 设置优先，没有才看环境变量
  const fromEnv = ["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"].find((k) => env[k]?.trim());
  const proxy = configured || (fromEnv ? env[fromEnv]!.trim() : "");
  if (!proxy) return null;
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(proxy) ? proxy : `http://${proxy}`); } catch { return null; }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!url.port || !(host === "localhost" || host === "::1" || /^127\./.test(host))) return null;
  if (await (d.probe ?? portOpen)(host, Number(url.port))) return null;
  return { proxy, source: configured ? "git 设置 http.proxy" : `环境变量 ${fromEnv}` };
}

async function preflight(d: ApplyDeps) {
  if (installKind(d.repoRoot) === "portable") refuse("portable_install", "免安装包请到发布页下载新版本，解压后用「从旧版导入」迁移数据。");
  const status = await updateStatus(d, { force: true });
  const from = status.current;
  if (!status.latest) refuse("no_release", status.error ?? "GitHub 上还没有正式发布的版本。");
  const { tag, version: to } = status.latest!;
  if (!parseVersion(tag) || !isNewer(to, from)) refuse("up_to_date", `已经是最新版本（${from}）。`);
  if ((d.busy?.() ?? 0) > 0) refuse("jobs_running", "还有任务在跑，等它们结束后再更新。");
  // 不是 git 下载的(整包解压、拷贝安装)，或者电脑上没装 git:改走按文件更新
  const top = await git(d, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0 || path.resolve(top.stdout.trim()) !== path.resolve(fs.realpathSync(d.repoRoot))) {
    throw new NotGitCheckout(from, to, tag);
  }
  const dirty = await git(d, ["status", "--porcelain", "--untracked-files=no"]);
  if (dirty.code !== 0) refuse("git_failed", "读不到项目的修改状态。");
  const changed = dirty.stdout.split("\n").filter(Boolean).length;
  if (changed) refuse("local_changes", `本机改过 ${changed} 个项目文件，一键更新会和它们冲突，所以没有动。可以先把改动另存，再更新。`);
  const head = (await git(d, ["rev-parse", "HEAD"])).stdout.trim();
  const branchOut = await git(d, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = branchOut.code === 0 ? branchOut.stdout.trim() : null;
  return { from, to, tag, head, branch };
}

/** 依赖变了就重装:走安装脚本自己的步骤(只装依赖，不跑体检) */
async function installDependencies(d: ApplyDeps): Promise<RunResult> {
  const win = (d.platform ?? process.platform) === "win32";
  const run = d.run ?? defaultRunner;
  return win
    ? run("cmd.exe", ["/d", "/s", "/c", "scripts\\setup-windows.cmd", "--skip-doctor"], { cwd: d.repoRoot, timeoutMs: 15 * 60_000 })
    : run("sh", ["scripts/setup", "--skip-doctor"], { cwd: d.repoRoot, timeoutMs: 15 * 60_000 });
}

/**
 * 跑一次更新;onStep 报进度。返回最终结论(成功或失败，失败时已退回原版本)。
 * 本函数不重启进程:由调用方在把结论交给页面之后再退出。
 */
export async function applyUpdate(d: ApplyDeps, onStep: (step: string) => void = () => {}): Promise<ApplyJob> {
  let pre: Awaited<ReturnType<typeof preflight>>;
  try { pre = await preflight(d); }
  catch (e) {
    if (e instanceof NotGitCheckout) return applyByFiles(d, e, onStep);
    if (e instanceof UpdateRefused) return { state: "failed", step: "检查", from: d.current ?? productVersion(), to: "", code: e.code, detail: e.message };
    throw e;
  }
  const { from, to, tag, head, branch } = pre;
  const base = { from, to };
  const fail = (code: string, detail: string, step: string): ApplyJob => ({ state: "failed", step, ...base, code, detail });

  onStep(`正在从 GitHub 下载 ${to}…`);
  const ref = `refs/tags/${tag}`;
  const got = await downloadRelease(d, tag, onStep);
  if (!got.ok) {
    if (got.dead) {
      return fail("git_proxy_down", `git 连 GitHub 要走代理 ${got.dead.proxy}（${got.dead.source}），但这个代理现在没有在运行；绕开它直连和国内镜像也都没下载成。`
        + "打开对应的代理软件后再更新；不再用这个代理的话，删掉这条代理设置再试。原版本没有改动。", "下载");
    }
    return fail("fetch_failed", "从 GitHub 和国内镜像都没能下载新版本，请检查网络后重试。原版本没有改动。", "下载");
  }
  const target = (await git(d, ["rev-parse", `${ref}^{commit}`])).stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(target)) return fail("fetch_failed", "下载到的版本标签看不懂，原版本没有改动。", "下载");
  const ancestor = await git(d, ["merge-base", "--is-ancestor", head, target]);
  if (ancestor.code !== 0) return fail("diverged", "本机有不在正式版本里的提交，一键更新只做快进，所以没有动。", "检查");
  const deps = await git(d, ["diff", "--name-only", head, target, "--", ...DEPENDENCY_FILES]);
  const depsChanged = deps.code !== 0 || deps.stdout.trim().length > 0;
  // 读不出变了哪些时按「页面依赖也变了」算(宁可让用户手动重开)
  const uiDepsChanged = deps.code !== 0 || deps.stdout.split("\n").map((l) => l.trim()).some((f) => UI_DEPENDENCY_FILES.has(f));

  onStep(`正在切换到 ${to}…`);
  const moved = branch ? await git(d, ["merge", "--ff-only", "--quiet", target]) : await git(d, ["checkout", "--quiet", "--detach", target]);
  if (moved.code !== 0) {
    await rollback(d, head, branch);
    return fail("switch_failed", "切换到新版本时出错，已退回原版本。", "切换");
  }
  if (depsChanged) {
    onStep("依赖有变化，正在重装（可能要几分钟）…");
    const installed = await installDependencies(d);
    if (installed.code !== 0) {
      await rollback(d, head, branch);
      onStep("新依赖没装上，正在恢复原版本的依赖…");
      await installDependencies(d);
      return fail("install_failed", "新版本的依赖没装上，已退回原版本。请检查网络后重试。", "安装依赖");
    }
  }
  const scope = d.restartScope ?? "all";
  const win = (d.platform ?? process.platform) === "win32";
  // 整套重启只有 macOS / Linux 的 startup.ts 做得到;只换后端时,页面依赖变了就得关掉窗口重开(页面服务器还在用旧依赖)
  const autoOk = !!d.canRestart && (scope === "backend" ? !uiDepsChanged : !win);
  if (autoOk) return { state: "done", step: "正在重启…", ...base, restart: "auto" };
  return { state: "done", step: "已更新，请重启", ...base, restart: "manual",
    ...(d.canRestart && scope === "backend" && uiDepsChanged ? { detail: "页面用到的依赖有变化：请关掉启动窗口，再重新运行启动命令。" } : {}) };
}

/** GitHub 官方接口报的这个标签对应的提交编号;连不上或看不懂 = null */
async function officialCommit(d: ApplyDeps, tag: string): Promise<string | null> {
  try {
    const res = await (d.fetchImpl ?? fetch)(RELEASE_COMMIT_API(tag), {
      headers: { Accept: "application/vnd.github.sha", "User-Agent": "askill-update" }, signal: AbortSignal.timeout(20_000) });
    const sha = res.ok ? (await res.text()).trim() : "";
    return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
  } catch { return null; }
}

/**
 * 把正式版本的标签取到本机:
 * 1. 官方地址，按用户自己的 git 设置;
 * 2. git 设的本机代理没在运行时，这一次绕开它直连官方(不改用户的设置);
 * 3. 还不行就走国内镜像，取到后和 GitHub 官方接口报的提交编号核对，一致才留下。
 */
async function downloadRelease(d: ApplyDeps, tag: string, onStep: (step: string) => void):
  Promise<{ ok: true; via: "official" | "direct" | "mirror" } | { ok: false; dead: { proxy: string; source: string } | null }> {
  const ref = `refs/tags/${tag}`;
  const spec = `+${ref}:${ref}`;
  const official = d.repoUrl ?? OFFICIAL_REPO;
  if ((await git(d, ["fetch", "--no-tags", "--quiet", official, spec], 5 * 60_000)).code === 0) return { ok: true, via: "official" };
  const dead = await deadGitProxy(d).catch(() => null);
  // 空的 http.proxy = 这一条命令不走代理
  const bypass = dead ? ["-c", "http.proxy=", "-c", "https.proxy="] : [];
  if (dead) {
    onStep(`git 设的代理 ${dead.proxy} 没在运行，这次绕开它直连 GitHub…`);
    if ((await git(d, [...bypass, "fetch", "--no-tags", "--quiet", official, spec], 3 * 60_000)).code === 0) return { ok: true, via: "direct" };
  }
  const mirrors = d.mirrors ?? DOWNLOAD_MIRRORS;
  if (!mirrors.length) return { ok: false, dead };
  const expected = await officialCommit(d, tag);
  // 官方接口也连不上：没法核对镜像下的是不是正版，干脆不用
  if (!expected) return { ok: false, dead };
  for (const prefix of mirrors) {
    onStep(`GitHub 连不上，改从国内镜像下载 ${tag}（下好后和 GitHub 官方核对）…`);
    const url = d.mirrorUrl ? d.mirrorUrl(prefix) : `${prefix}${OFFICIAL_REPO}`;
    if ((await git(d, [...bypass, "fetch", "--no-tags", "--quiet", url, spec], 3 * 60_000)).code !== 0) continue;
    const got = (await git(d, ["rev-parse", `${ref}^{commit}`])).stdout.trim();
    if (got === expected) return { ok: true, via: "mirror" };
    await git(d, ["update-ref", "-d", ref]);
  }
  return { ok: false, dead };
}

/** 整包解压、拷贝安装:从官方源码包按文件更新(见 update_files.ts),重启规则和 git 安装一样 */
async function applyByFiles(d: ApplyDeps, t: NotGitCheckout, onStep: (step: string) => void): Promise<ApplyJob> {
  const base = { from: t.from, to: t.to };
  const archive = (prefix: string) => `${prefix}https://github.com/${REPO_SLUG}/archive/refs/tags/${t.tag}.tar.gz`;
  const result = await applyFileUpdate({
    repoRoot: d.repoRoot, repoSlug: REPO_SLUG, fetchImpl: d.fetchImpl,
    archiveUrls: d.archiveUrls ?? [`https://codeload.github.com/${REPO_SLUG}/tar.gz/refs/tags/${t.tag}`, ...(d.mirrors ?? DOWNLOAD_MIRRORS).map(archive)],
    installDependencies: () => installDependencies(d), dependencyFiles: DEPENDENCY_FILES,
  }, t.from, t.to, t.tag, onStep);
  if (!result.ok) return { state: "failed", step: result.step, ...base, code: result.code, detail: result.detail };
  const scope = d.restartScope ?? "all";
  const win = (d.platform ?? process.platform) === "win32";
  const autoOk = !!d.canRestart && (scope === "backend" ? !result.uiDepsChanged : !win);
  if (autoOk) return { state: "done", step: "正在重启…", ...base, restart: "auto" };
  return { state: "done", step: "已更新，请重启", ...base, restart: "manual",
    ...(d.canRestart && scope === "backend" && result.uiDepsChanged ? { detail: "页面用到的依赖有变化：请关掉启动窗口，再重新运行启动命令。" } : {}) };
}

async function rollback(d: ApplyDeps, head: string, branch: string | null) {
  // --keep:只回退这次更新带来的变化;本机有别的修改就不动它
  if (branch) await git(d, ["reset", "--keep", "--quiet", head]);
  else await git(d, ["checkout", "--quiet", "--detach", head]);
}

/** 页面轮询用:同一时间只跑一次更新 */
export class UpdateRunner {
  private job: ApplyJob | null = null;
  private deps: () => ApplyDeps;
  private onDone: (job: ApplyJob) => void;
  constructor(deps: () => ApplyDeps, onDone: (job: ApplyJob) => void = () => {}) { this.deps = deps; this.onDone = onDone; }

  start(): ApplyJob {
    if (this.job?.state === "running") return this.job;
    const d = this.deps();
    const job: ApplyJob = { state: "running", step: "正在检查能否更新…", from: d.current ?? productVersion(), to: "" };
    this.job = job;
    void applyUpdate(d, (step) => { job.step = step; })
      .catch((): ApplyJob => ({ state: "failed", step: "更新", from: job.from, to: job.to, code: "update_failed", detail: "更新没完成，原版本保持不变。" }))
      .then((result) => { Object.assign(job, result); this.onDone(job); });
    return job;
  }

  status(): ApplyJob | null { return this.job; }
}
