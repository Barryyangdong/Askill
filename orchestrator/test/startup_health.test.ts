import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { productUiReady, sameProductWorkspace } from "../src/startup_health.ts";

test("工作区身份同时按源码目录和数据根核验，链接任一侧都可还原", async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-identity-"));
  t.after(() => fs.rmSync(tmp, {recursive: true, force: true}));
  const repo = path.join(tmp, "project"), other = path.join(tmp, "other");
  const data = path.join(repo, "store"), extra = path.join(tmp, "another-store");
  const alias = path.join(tmp, "project-link"), dataAlias = path.join(tmp, "store-link");
  const config = "vibe-research.config.json";
  for (const dir of [repo, other, data, extra]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(repo, config), JSON.stringify({paths: {data_root: "store"}}));
  fs.linkSync(path.join(repo, config), path.join(other, config));
  for (const [target, link] of [[repo, alias], [data, dataAlias]]) {
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  }
  let source: string | null = null, servedData: string | null = null;
  t.mock.method(globalThis, "fetch", async () => Response.json({sources:["builtin",source], paths:{data_root:servedData}}));
  const check = (requested: string, configRoot: string, returnedData: string, env: NodeJS.ProcessEnv = {}) => {
    source=path.join(configRoot, config); servedData=returnedData;
    return sameProductWorkspace("http://127.0.0.1", requested, env);
  };
  assert.equal(await check(repo, repo, data), true);
  assert.equal(await check(repo, alias, dataAlias), true, "服务端用别名启动");
  assert.equal(await check(alias, repo, data), true, "启动器经别名运行");
  assert.equal(await check(repo, repo, extra), false, "同项目、另一份数据");
  assert.equal(await check(repo, other, data), false, "同一配置文件和数据根、另一份源码");
  assert.equal(await check(repo, repo, data, {VRA_DATA_ROOT:extra}), false);
  assert.equal(await check(repo, repo, extra, {VRA_DATA_ROOT:path.relative(repo, extra)}), true);
  const casePath = path.join(tmp, "PROJECT");
  assert.equal(await check(repo, casePath, data), fs.existsSync(casePath), "遵守实际文件系统大小写语义");
  assert.equal(await check(repo, repo, "relative/store"), false);
});

test("启动就绪必须同时收到真实界面与代理后端健康状态", async (t) => {
  let phase = "cold";
  const server = http.createServer((req, res) => {
    if (req.url === "/") { res.setHeader("Content-Type", "text/html"); res.end(phase === "wrong-ui" ? "other service" : '<div id="root"></div>'); return; }
    if (phase === "hung") return;
    if (phase === "cold") { res.writeHead(502); res.end(); return; }
    if (phase === "unauthorized") { res.writeHead(401); res.end(); return; }
    res.setHeader("Content-Type", "application/json");
    res.end(phase === "malformed" ? '<div id="root"></div>' : JSON.stringify({ ok: true, version: "test" }));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  for (phase of ["cold", "unauthorized", "malformed", "wrong-ui", "hung"]) {
    assert.equal(await productUiReady(url, 80), false, phase);
  }
  phase = "ready";
  assert.equal(await productUiReady(url), true);
});

test("Windows 启动器在打开浏览器前轮询就绪，并持续检查两棵进程", () => {
  const script = fs.readFileSync(new URL("../../scripts/start.ps1", import.meta.url), "utf8");
  assert.doesNotMatch(script, /Start-Sleep -Seconds 2/);
  assert.match(script, /startup_health\.ts/);
  assert.match(script, /while \(\[DateTime\]::UtcNow -lt \$readyDeadline\)/);
  assert.ok(script.indexOf("Start-Process $uiUrl") > script.indexOf('if (-not $ready)'));
  assert.ok(script.indexOf('if (-not $ready)') > 0);
  assert.match(script, /\$api\.Refresh\(\)[\s\S]*\$ui\.Refresh\(\)/);
});

test("就绪检查命令行:按 VRA_UI_PORT 查实际端口;经符号链接 / 目录联接运行也真的去查(否则什么都不做、退出码 0 被当成已就绪)", async (t) => {
  const { spawn } = await import("node:child_process");
  const os = await import("node:os");
  const path = await import("node:path");
  const server = http.createServer((req, res) => {
    if (req.url === "/") { res.setHeader("Content-Type", "text/html"); res.end('<div id="root"></div>'); return; }
    res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ ok: true, version: "test" }));
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vr-health-link-"));
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const closed = await new Promise<number>((resolve) => { const s = http.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
  const { fileURLToPath } = await import("node:url");
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const link = path.join(dir, "src");
  fs.symlinkSync(src, link, process.platform === "win32" ? "junction" : "dir");
  const run = (script: string, uiPort: number) => new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, VRA_UI_PORT: String(uiPort) }, stdio: "ignore" });
    child.on("exit", (code) => resolve(code));
  });
  for (const script of [path.join(src, "startup_health.ts"), path.join(link, "startup_health.ts")]) {
    assert.equal(await run(script, port), 0, `${script} 就绪`);
    assert.equal(await run(script, closed), 2, `${script} 端口没开着必须报没就绪`);
  }
});
