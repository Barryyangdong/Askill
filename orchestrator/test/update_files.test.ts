import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyFileUpdate, blobSha, matchesBlob, readTarGz, type FileUpdateDeps } from "../src/update_files.ts";

type Files = Record<string, string>;
const SLUG = "owner/app";
const LONG = `desktop/src/${"deep/".repeat(22)}file.ts`;

/** 一个版本：文件内容 + 官方清单 + 源码包(用系统 tar 打,带最外层目录) */
function release(t: test.TestContext, name: string, files: Files, exec: string[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "update-files-rel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const top = path.join(dir, `app-${name}`);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(top, rel)), { recursive: true });
    fs.writeFileSync(path.join(top, rel), content);
    if (exec.includes(rel)) fs.chmodSync(path.join(top, rel), 0o755);
  }
  execFileSync("tar", ["-czf", path.join(dir, "a.tgz"), "-C", dir, `app-${name}`], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  const commit = blobSha(Buffer.from(name)).padEnd(40, "0").slice(0, 40);
  const tree = Object.entries(files).map(([p, c]) => ({ path: p, type: "blob", mode: exec.includes(p) ? "100755" : "100644", sha: blobSha(Buffer.from(c)) }));
  return { commit, tree, tgz: fs.readFileSync(path.join(dir, "a.tgz")) };
}

function setup(t: test.TestContext, opts: { local?: Files; v2Archive?: Buffer[]; noApi?: boolean; failInstall?: boolean } = {}) {
  const v1: Files = { "app.ts": "v1\n", "gone.ts": "old\n", "orchestrator/package.json": '{"version":"1.0.0"}\n', "README.md": "readme\n", "desktop/test/a.test.ts": "t\n", [LONG]: "deep v1\n", "run.cmd": "@echo off\n" };
  const v2: Files = { "app.ts": "v2\n", "new/added.ts": "added\n", "orchestrator/package.json": '{"version":"1.1.0"}\n', "README.md": "readme 2\n", "desktop/test/a.test.ts": "t\n", [LONG]: "deep v2\n", "scripts/start": "#!/bin/sh\n", "run.cmd": "@echo off\n" };
  const r1 = release(t, "1.0.0", v1), r2 = release(t, "1.1.0", v2, ["scripts/start"]);
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "update-files-repo-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  // 整包安装：没有测试文件，README 是打包时的版本，多一份旧整包清单和清单之外的本机文件；.cmd 是 CRLF
  const local: Files = opts.local ?? { ...v1, "README.md": "bundle readme\n", "run.cmd": "@echo off\r\n", "source-manifest.json": "{}", "mine/notes.txt": "keep\n" };
  delete (local as Files)["desktop/test/a.test.ts"];
  for (const [rel, c] of Object.entries(local)) { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), c); }
  const installs: number[] = [];
  const archives = opts.v2Archive ?? [r2.tgz];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    if (opts.noApi && url.startsWith("https://api.github.com")) return new Response("", { status: 503 });
    if (url.endsWith("/commits/v1.0.0")) return new Response(r1.commit);
    if (url.endsWith("/commits/v1.1.0")) return new Response(r2.commit);
    if (url.includes(`/git/trees/${r1.commit}`)) return Response.json({ truncated: false, tree: r1.tree });
    if (url.includes(`/git/trees/${r2.commit}`)) return Response.json({ truncated: false, tree: r2.tree });
    const m = /archive-(\d+)$/.exec(url);
    if (m) { const body = archives[Number(m[1])]; return body ? new Response(new Uint8Array(body)) : new Response("", { status: 502 }); }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  const deps: FileUpdateDeps = {
    repoRoot: repo, repoSlug: SLUG, fetchImpl,
    archiveUrls: archives.map((_, i) => `https://example.test/archive-${i}`),
    installDependencies: async () => { installs.push(1); return { code: opts.failInstall ? 1 : 0 }; },
    dependencyFiles: ["orchestrator/package.json"],
  };
  return { repo, deps, installs, r2 };
}
const readRel = (repo: string, rel: string) => fs.readFileSync(path.join(repo, rel), "utf8");

test("源码包读取：长路径、去掉最外层目录、只收普通文件；换行不同的 .cmd 也认作同一份", (t) => {
  const r = release(t, "x", { "a.txt": "a", [LONG]: "deep" });
  const { files } = readTarGz(r.tgz);
  assert.equal(files.get("a.txt")?.toString(), "a");
  assert.equal(files.get(LONG)?.toString(), "deep");
  assert.ok(matchesBlob(Buffer.from("x\r\ny\r\n"), blobSha(Buffer.from("x\ny\n"))));
  assert.ok(!matchesBlob(Buffer.from("x\r\nz\r\n"), blobSha(Buffer.from("x\ny\n"))));
});

test("整包安装按文件更新：换掉变了的、补上新增的、删掉旧版本独有的；清单外的本机文件不动；旧整包清单删掉", async (t) => {
  const { repo, deps, installs } = setup(t);
  const steps: string[] = [];
  const res = await applyFileUpdate(deps, "1.0.0", "1.1.0", "v1.1.0", (s) => steps.push(s));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(readRel(repo, "app.ts"), "v2\n");
  assert.equal(readRel(repo, "new/added.ts"), "added\n");
  assert.equal(readRel(repo, LONG), "deep v2\n");
  assert.equal(readRel(repo, "README.md"), "readme 2\n", "打包说明类文件不算改动，直接换");
  assert.equal(fs.existsSync(path.join(repo, "gone.ts")), false);
  assert.equal(readRel(repo, "mine/notes.txt"), "keep\n");
  assert.equal(readRel(repo, "run.cmd"), "@echo off\r\n", "只是换行不同的文件不动");
  assert.equal(fs.existsSync(path.join(repo, "source-manifest.json")), false);
  assert.equal(fs.statSync(path.join(repo, "scripts/start")).mode & 0o111, 0o111, "可执行位保留");
  assert.deepEqual(installs, [1], "依赖清单变了就重装");
  assert.ok(fs.readdirSync(repo).every((n) => !n.startsWith(".askill-update-backup")), "备份用完就删");
  assert.ok(steps.some((s) => s.includes("1.1.0")));
});

test("改过程序文件就不动；官方接口连不上、当前版本不是正式版本都如实说明", async (t) => {
  const changed = setup(t, { local: { "app.ts": "我改的\n", "gone.ts": "old\n", "orchestrator/package.json": '{"version":"1.0.0"}\n', "README.md": "readme\n", [LONG]: "deep v1\n", "run.cmd": "@echo off\n" } });
  const res = await applyFileUpdate(changed.deps, "1.0.0", "1.1.0", "v1.1.0", () => {});
  assert.deepEqual([res.ok, !res.ok && res.code], [false, "local_changes"]);
  assert.equal(readRel(changed.repo, "app.ts"), "我改的\n");

  const offline = setup(t, { noApi: true });
  const off = await applyFileUpdate(offline.deps, "1.0.0", "1.1.0", "v1.1.0", () => {});
  assert.equal(!off.ok && off.code, "fetch_failed");
  assert.equal(readRel(offline.repo, "app.ts"), "v1\n");

  const unknown = setup(t);
  const nr = await applyFileUpdate(unknown.deps, "0.9.0", "1.1.0", "v1.1.0", () => {});
  assert.equal(!nr.ok && nr.code, "not_release");
});

test("官方下载失败走镜像；镜像内容和官方清单对不上就丢掉；都不对就不动", async (t) => {
  const tampered = release(t, "1.1.0", { "app.ts": "evil\n" }).tgz;
  const good = setup(t);
  const viaMirror = setup(t, { v2Archive: [Buffer.alloc(0), tampered, good.r2.tgz] });
  const res = await applyFileUpdate({ ...viaMirror.deps, archiveUrls: ["https://example.test/archive-9", "https://example.test/archive-1", "https://example.test/archive-2"] }, "1.0.0", "1.1.0", "v1.1.0", () => {});
  assert.equal(res.ok && res.via, "mirror");
  assert.equal(readRel(viaMirror.repo, "app.ts"), "v2\n");

  const allBad = setup(t, { v2Archive: [tampered] });
  const bad = await applyFileUpdate(allBad.deps, "1.0.0", "1.1.0", "v1.1.0", () => {});
  assert.equal(!bad.ok && bad.code, "fetch_failed");
  assert.equal(readRel(allBad.repo, "app.ts"), "v1\n");
});

test("新依赖装不上：文件全部退回原版本，并把原版本的依赖装回来", async (t) => {
  const { repo, deps, installs } = setup(t, { failInstall: true });
  const res = await applyFileUpdate(deps, "1.0.0", "1.1.0", "v1.1.0", () => {});
  assert.equal(!res.ok && res.code, "install_failed");
  assert.equal(readRel(repo, "app.ts"), "v1\n");
  assert.equal(readRel(repo, "gone.ts"), "old\n");
  assert.equal(fs.existsSync(path.join(repo, "new/added.ts")), false);
  assert.equal(readRel(repo, LONG), "deep v1\n");
  assert.equal(installs.length, 2);
});
