import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, resolveConfig } from "vite";

test("开发服务按原始字节提供公开档案，构建和 preview 沿用 public", async t => {
  const desktop = fileURLToPath(new URL("../", import.meta.url));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "askill-public-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const archive = path.join(root, "public", "mentor-archives");
  await fs.mkdir(archive, { recursive: true });
  await fs.writeFile(path.join(root, "index.html"), "<h1>工作台</h1>");
  const html = "<!doctype html><p>原始帖子</p>";
  await fs.writeFile(path.join(archive, "原帖.html"), html);
  const inline = { root, configFile: path.join(desktop, "vite.config.ts"), logLevel: "silent" as const };
  const server = await createServer({ ...inline, optimizeDeps: { noDiscovery: true }, server: {
    host: "127.0.0.1", port: 0, strictPort: false, hmr: false, fs: { allow: [root] },
  } });
  try {
    assert.equal(server.config.publicDir, "");
    await server.listen();
    const port = (server.httpServer!.address() as { port: number }).port;
    const origin = `http://127.0.0.1:${port}`;
    const url = origin + "/mentor-archives/" + encodeURIComponent("原帖.html") + "?v=1";
    const original = await fetch(url);
    assert.equal(original.status, 200);
    assert.match(original.headers.get("content-type")!, /text\/html/);
    assert.equal(await original.text(), html);
    const head = await fetch(url, { method: "HEAD" });
    assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(html)));
    assert.equal(await head.text(), "");
    const etag = original.headers.get("etag")!;
    assert.equal((await fetch(url, { headers: { "if-none-match": etag } })).status, 304);
    assert.equal((await fetch(origin + "/mentor-archives/missing.json")).status, 404);
    assert.match(await (await fetch(origin + "/desk")).text(), /工作台/);
    await fs.writeFile(path.join(archive, "new.json"), '{"new":true}');
    assert.deepEqual(await (await fetch(origin + "/mentor-archives/new.json")).json(), { new: true });
    const build = await resolveConfig(inline, "build");
    const preview = await resolveConfig(inline, "serve", "production", "production", true);
    for (const config of [build, preview]) assert.equal(path.resolve(config.publicDir), path.join(root, "public"));
    assert.equal(build.build.copyPublicDir, true);
  } finally { await server.close(); }
});
