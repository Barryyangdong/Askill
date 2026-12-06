import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyUpdate, updatePreflight, type ApplyDeps, type Runner } from "../src/update_apply.ts";
import { RESTART_EXIT_CODE } from "../src/supervisor.ts";
import { restartArgs, startupArgv, parseStartupArgs } from "../src/startup.ts";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8",
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();

/** 官方仓库(带 v1.0.0、v1.1.0 两个标签)+ 用户从 v1.0.0 克隆下来的本机项目 */
function fixture(t: test.TestContext, opts: { depsChange?: boolean; desktopDeps?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "update-apply-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const official = path.join(root, "official");
  fs.mkdirSync(official);
  sh(official, "init", "-q", "-b", "main");
  fs.mkdirSync(path.join(official, "orchestrator"));
  fs.writeFileSync(path.join(official, "orchestrator/package.json"), '{"version":"1.0.0"}\n');
  fs.mkdirSync(path.join(official, "desktop"));
  fs.writeFileSync(path.join(official, "desktop/package.json"), '{"name":"d"}\n');
  fs.writeFileSync(path.join(official, "app.txt"), "v1\n");
  sh(official, "add", "-A"); sh(official, "commit", "-qm", "v1"); sh(official, "tag", "v1.0.0");
  fs.writeFileSync(path.join(official, "app.txt"), "v1.1\n");
  if (opts.depsChange) fs.writeFileSync(path.join(official, "orchestrator/package.json"), '{"version":"1.1.0","dependencies":{"x":"1"}}\n');
  if (opts.desktopDeps) fs.writeFileSync(path.join(official, "desktop/package.json"), '{"name":"d","dependencies":{"y":"1"}}\n');
  sh(official, "add", "-A"); sh(official, "commit", "-qm", "v1.1"); sh(official, "tag", "v1.1.0");
  fs.writeFileSync(path.join(official, "app.txt"), "unreleased\n");
  sh(official, "commit", "-qam", "main 上没发布的改动");
  const repo = path.join(root, "repo");
  sh(root, "clone", "-q", official, repo);
  sh(repo, "reset", "-q", "--hard", "v1.0.0");
  const dataRoot = path.join(root, "data");
  const release = { tag_name: "v1.1.0", draft: false, prerelease: false, published_at: "2026-12-03T00:00:00Z" };
  const fetchImpl = (async () => new Response(JSON.stringify(release), { status: 200 })) as typeof fetch;
  const installs: string[][] = [];
  let installFails = false;
  const run: Runner = async (file, args, o) => {
    if (file !== "git") { installs.push([file, ...args]); return { code: installFails ? 1 : 0, stdout: "", stderr: "" }; }
    try { return { code: 0, stdout: execFileSync("git", args, { cwd: o.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), stderr: "" }; }
    catch (e) { const err = e as { status?: number; stdout?: string; stderr?: string }; return { code: err.status ?? 1, stdout: String(err.stdout ?? ""), stderr: String(err.stderr ?? "") }; }
  };
  const deps: ApplyDeps = { repoRoot: repo, dataRoot, current: "1.0.0", fetchImpl, run, repoUrl: official, busy: () => 0, canRestart: true, platform: "darwin", env: {} };
  return { repo, official, deps, installs, failInstall: () => { installFails = true; } };
}

test("快进到最新正式版本的标签，不跟 main 上没发布的改动；依赖没变就不重装；启动器自动重启", async t => {
  const { repo, deps, installs } = fixture(t);
  const steps: string[] = [];
  const job = await applyUpdate(deps, s => steps.push(s));
  assert.equal(job.state, "done", job.detail);
  assert.deepEqual([job.from, job.to, job.restart], ["1.0.0", "1.1.0", "auto"]);
  assert.equal(fs.readFileSync(path.join(repo, "app.txt"), "utf8"), "v1.1\n");
  assert.equal(sh(repo, "rev-parse", "HEAD"), sh(repo, "rev-parse", "v1.1.0^{commit}"));
  assert.equal(sh(repo, "symbolic-ref", "--short", "HEAD"), "main", "还在原来的分支上");
  assert.deepEqual(installs, []);
  assert.ok(steps.some(s => s.includes("1.1.0")));
});

test("依赖变了就重装；装不上就退回原版本", async t => {
  const ok = fixture(t, { depsChange: true });
  assert.equal((await applyUpdate(ok.deps)).state, "done");
  assert.deepEqual(ok.installs, [["sh", "scripts/setup", "--skip-doctor"]]);

  const bad = fixture(t, { depsChange: true });
  bad.failInstall();
  const before = sh(bad.repo, "rev-parse", "HEAD");
  const job = await applyUpdate(bad.deps);
  assert.deepEqual([job.state, job.code], ["failed", "install_failed"]);
  assert.equal(sh(bad.repo, "rev-parse", "HEAD"), before);
  assert.equal(fs.readFileSync(path.join(bad.repo, "app.txt"), "utf8"), "v1\n");
  assert.equal(bad.installs.length, 2, "退回后把原版本的依赖装回来");
});

test("本机改过文件、有没发布的提交、还有任务在跑：都不动，说明原因", async t => {
  const dirty = fixture(t);
  fs.writeFileSync(path.join(dirty.repo, "app.txt"), "我改的\n");
  const p1 = await updatePreflight(dirty.deps);
  assert.equal(p1.ok, false);
  assert.equal(!p1.ok && p1.code, "local_changes");
  assert.equal(fs.readFileSync(path.join(dirty.repo, "app.txt"), "utf8"), "我改的\n");

  const ahead = fixture(t);
  fs.writeFileSync(path.join(ahead.repo, "mine.txt"), "x\n");
  sh(ahead.repo, "add", "mine.txt");
  sh(ahead.repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "我的提交");
  const head = sh(ahead.repo, "rev-parse", "HEAD");
  const job = await applyUpdate(ahead.deps);
  assert.deepEqual([job.state, job.code], ["failed", "diverged"]);
  assert.equal(sh(ahead.repo, "rev-parse", "HEAD"), head);

  const busy = fixture(t);
  const p3 = await updatePreflight({ ...busy.deps, busy: () => 1 });
  assert.equal(!p3.ok && p3.code, "jobs_running");
});

test("已是最新、没有正式版本、免安装包、没法自动重启：各自如实说明", async t => {
  const f = fixture(t);
  const latest = await updatePreflight({ ...f.deps, current: "1.1.0" });
  assert.equal(!latest.ok && latest.code, "up_to_date");
  const none = await updatePreflight({ ...f.deps, dataRoot: f.deps.dataRoot + "-empty", fetchImpl: (async () => new Response("{}", { status: 404 })) as typeof fetch });
  assert.equal(!none.ok && none.code, "no_release");
  fs.writeFileSync(path.join(f.repo, "package-info.json"), '{"kind":"portable"}');
  const portable = await updatePreflight(f.deps);
  assert.equal(!portable.ok && portable.code, "portable_install");
  fs.rmSync(path.join(f.repo, "package-info.json"));
  const manual = await applyUpdate({ ...f.deps, canRestart: false });
  assert.deepEqual([manual.state, manual.restart], ["done", "manual"]);
});

test("启动器重启：端口固定成这次实际用的，不再开浏览器、不再换访问口令", () => {
  assert.equal(RESTART_EXIT_CODE, 75);
  const args = parseStartupArgs(["--remote", "--rotate-access", "--public-url", "https://x.example.app"]);
  const { restart } = restartArgs(args, { ui: 5941, api: 8771 });
  assert.equal(restart.rotateAccess, false);
  assert.deepEqual(startupArgv(restart), ["--port", "5941", "--api-port", "8771", "--no-open", "--remote", "--public-url", "https://x.example.app"]);
  assert.deepEqual(parseStartupArgs(startupArgv(restart)), { ...restart, help: false });
});

test("本机 API 以 75 退出：守护器不原地拉起，启动器收到「整套重启」", async () => {
  const { ChildSupervisor } = await import("../src/supervisor.ts");
  const { createShutdownMonitor } = await import("../src/startup.ts");
  const { EventEmitter } = await import("node:events");
  let spawns = 0;
  const child = Object.assign(new EventEmitter(), { pid: 1 });
  const api = new ChildSupervisor({ label: "本机 API", log: () => {}, spawn: () => { spawns++; return child as never; } }).start();
  const ui = new EventEmitter();
  const signals = new EventEmitter() as unknown as NodeJS.Process;
  const monitor = createShutdownMonitor(api, ui, signals);
  child.emit("exit", RESTART_EXIT_CODE, null);
  assert.deepEqual(await monitor.wait, { kind: "restart" });
  assert.equal(spawns, 1);
  monitor.dispose();
});

test("Windows 后端守护(只换 API 与后台进程):自动重启;页面依赖变了才改成手动并说明原因", async t => {
  const a = fixture(t);
  const auto = await applyUpdate({ ...a.deps, platform: "win32", restartScope: "backend" });
  assert.deepEqual([auto.state, auto.restart], ["done", "auto"]);
  const b = fixture(t, { depsChange: true });
  const backendDeps = await applyUpdate({ ...b.deps, platform: "win32", restartScope: "backend" });
  assert.deepEqual([backendDeps.state, backendDeps.restart], ["done", "auto"], "只有后端依赖变了:新进程用新依赖,照样自动");
  const c = fixture(t, { desktopDeps: true });
  const ui = await applyUpdate({ ...c.deps, platform: "win32", restartScope: "backend" });
  assert.deepEqual([ui.state, ui.restart], ["done", "manual"]);
  assert.match(ui.detail ?? "", /页面用到的依赖有变化/);
  const d = fixture(t);
  const whole = await applyUpdate({ ...d.deps, platform: "win32" });
  assert.equal(whole.restart, "manual", "Windows 上没有能整套重启的启动器");
  const e = fixture(t, { desktopDeps: true });
  assert.equal((await applyUpdate(e.deps)).restart, "auto", "macOS / Linux 整套重启:页面服务器也换,页面依赖变了也自动");
});

test("启动器经环境变量声明能接住的重启范围", async () => {
  const { launcherRestart } = await import("../src/update_apply.ts");
  assert.deepEqual(launcherRestart({ VRA_LAUNCHER_RESTART: "1" }), { canRestart: true, restartScope: "all" });
  assert.deepEqual(launcherRestart({ VRA_LAUNCHER_RESTART: "backend" }), { canRestart: true, restartScope: "backend" });
  assert.deepEqual(launcherRestart({}), { canRestart: false, restartScope: "all" });
});

test("下载失败时查 git 代理：指向本机但没开的代理写明地址和设在哪里，代理开着或没设代理仍是普通的下载失败", async t => {
  const { repo, deps } = fixture(t);
  // 不读开发机自己的全局 git 设置
  const saved = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = path.join(repo, "no-global"); process.env.GIT_CONFIG_NOSYSTEM = "1";
  t.after(() => {
    if (saved.g === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved.g;
    if (saved.s === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = saved.s;
  });
  const before = sh(repo, "rev-parse", "HEAD");
  // 官方地址换成不存在的仓库，让下载这一步失败
  const broken = { ...deps, repoUrl: path.join(repo, "missing.git") };
  sh(repo, "config", "http.proxy", "127.0.0.1:7897");
  const down = await applyUpdate({ ...broken, probe: async () => false });
  assert.deepEqual([down.state, down.code, down.step], ["failed", "git_proxy_down", "下载"]);
  assert.match(down.detail ?? "", /127\.0\.0\.1:7897（git 设置 http\.proxy）/);
  assert.match(down.detail ?? "", /原版本没有改动/);
  assert.equal(sh(repo, "rev-parse", "HEAD"), before);

  assert.equal((await applyUpdate({ ...broken, probe: async () => true })).code, "fetch_failed", "代理开着：不是代理的问题");
  sh(repo, "config", "--unset", "http.proxy");
  assert.equal((await applyUpdate({ ...broken, probe: async () => false })).code, "fetch_failed", "没设代理");

  const viaEnv = await applyUpdate({ ...broken, env: { HTTPS_PROXY: "socks5://localhost:1080" }, probe: async () => false });
  assert.equal(viaEnv.code, "git_proxy_down");
  assert.match(viaEnv.detail ?? "", /环境变量 HTTPS_PROXY/);
  const remote = await applyUpdate({ ...broken, env: { HTTPS_PROXY: "http://10.0.0.2:7897" }, probe: async () => false });
  assert.equal(remote.code, "fetch_failed", "不是本机地址的代理不下结论");
});

test("GitHub 连不上时走国内镜像：提交编号和官方接口一致才用，对不上丢掉，官方接口也连不上就不用镜像", async t => {
  const { repo, official, deps } = fixture(t);
  const before = sh(repo, "rev-parse", "HEAD");
  const sha = sh(official, "rev-parse", "v1.1.0^{commit}");
  const release = { tag_name: "v1.1.0", draft: false, prerelease: false, published_at: "2026-12-03T00:00:00Z" };
  const api = (commit: string | null) => (async (url: string | URL) => {
    if (String(url).includes("/commits/")) return commit ? new Response(commit, { status: 200 }) : new Response("", { status: 502 });
    return new Response(JSON.stringify(release), { status: 200 });
  }) as typeof fetch;
  // 「官方地址」连不上；镜像就是官方仓库本身(内容一致)，或者一个被改过的仓库
  const tampered = path.join(path.dirname(official), "tampered");
  sh(path.dirname(official), "clone", "-q", official, tampered);
  sh(tampered, "tag", "-d", "v1.1.0"); fs.writeFileSync(path.join(tampered, "app.txt"), "evil\n");
  sh(tampered, "commit", "-qam", "改过"); sh(tampered, "tag", "v1.1.0");
  const offline = { ...deps, repoUrl: path.join(repo, "missing.git"), probe: async () => true };
  const steps: string[] = [];

  const ok = await applyUpdate({ ...offline, fetchImpl: api(sha), mirrors: ["good"], mirrorUrl: () => official }, s => steps.push(s));
  assert.equal(ok.state, "done", ok.detail);
  assert.equal(sh(repo, "rev-parse", "HEAD"), sha);
  assert.ok(steps.some(s => s.includes("国内镜像")));

  const second = fixture(t);
  const offline2 = { ...second.deps, repoUrl: path.join(second.repo, "missing.git"), probe: async () => true };
  const bad = await applyUpdate({ ...offline2, fetchImpl: api(sha), mirrors: ["bad"], mirrorUrl: () => tampered });
  assert.equal(bad.code, "fetch_failed", "镜像内容和官方对不上");
  assert.notEqual(sh(second.repo, "rev-parse", "HEAD"), sh(tampered, "rev-parse", "v1.1.0^{commit}"));
  assert.throws(() => sh(second.repo, "rev-parse", "--verify", "-q", "refs/tags/v1.1.0^{commit}"), "对不上的标签已删掉");
  const noApi = await applyUpdate({ ...offline2, fetchImpl: api(null), mirrors: ["good"], mirrorUrl: () => official });
  assert.equal(noApi.code, "fetch_failed", "官方接口连不上就不用镜像");
  assert.equal(sh(second.repo, "rev-parse", "HEAD"), sh(second.repo, "rev-parse", "v1.0.0^{commit}"));
  assert.equal(before.length, 40);
});

test("不是 git 下载的项目(整包解压、拷贝安装)不再拒绝，改走按文件更新", async t => {
  const { repo, deps } = fixture(t);
  fs.rmSync(path.join(repo, ".git"), { recursive: true, force: true });
  const release = { tag_name: "v1.1.0", draft: false, prerelease: false, published_at: "2026-12-03T00:00:00Z" };
  const urls: string[] = [];
  const fetchImpl = (async (u: string | URL) => {
    urls.push(String(u));
    return String(u).includes("/releases/") ? new Response(JSON.stringify(release)) : new Response("", { status: 503 });
  }) as typeof fetch;
  const steps: string[] = [];
  const job = await applyUpdate({ ...deps, fetchImpl }, s => steps.push(s));
  assert.notEqual(job.code, "not_git");
  assert.deepEqual([job.state, job.code, job.step], ["failed", "fetch_failed", "核对"]);
  assert.ok(urls.some(u => u.includes("/commits/v1.1.0")), "去官方接口核对新版本的文件清单");
  assert.equal(fs.readFileSync(path.join(repo, "app.txt"), "utf8"), "v1\n");
});
