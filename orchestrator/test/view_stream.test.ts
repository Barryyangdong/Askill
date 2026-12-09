import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createApiServer } from "../src/api.ts";
import { registerView } from "../src/views.ts";

let probe: string | null = "1";
registerView({ id: "stream_probe", label: "推送探针", stamp: () => probe, run: async () => ({}) });
registerView({ id: "stream_plain", label: "不能推的", run: async () => ({}) });

const TOKEN = "t".repeat(32);

/** 订阅变更通知,收到的原文一段段攒起来 */
function subscribe(port: number, ids: string): Promise<{ status: number; text: () => string; close: () => void; type: string }> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const req = http.get({ host: "127.0.0.1", port, path: `/view-stream?ids=${ids}`, headers: { authorization: `Bearer ${TOKEN}` } }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (d: string) => { buf += d; });
      resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"]), text: () => buf, close: () => req.destroy() });
    });
    req.on("error", (e) => { if ((e as NodeJS.ErrnoException).code !== "ECONNRESET") reject(e); });
  });
}
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("等不到"); await new Promise((r) => setTimeout(r, 50)); }
};

test("视图变更通知:先说哪些推得了;指纹一变就推 {id, stamp};只推能推的视图;断开就停", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-stream-"));
  const server = createApiServer({ dataRoot: root, repoRoot: root, python: "python3", node: process.execPath }, { token: TOKEN, backgroundServices: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const bad = await subscribe(port, "stream_plain");
    assert.equal(bad.status, 400, "不能推的视图不收");
    bad.close();
    probe = "1";
    const s = await subscribe(port, "stream_probe");
    assert.equal(s.status, 200);
    assert.match(s.type, /text\/event-stream/);
    await until(() => s.text().includes("event: ready"));
    assert.match(s.text(), /retry: 3000/);
    assert.match(s.text(), /data: \{"stream_probe":"1"\}/);
    probe = "2";
    await until(() => s.text().includes(`data: {"id":"stream_probe","stamp":"2"}`));
    probe = null;
    await until(() => s.text().includes(`data: {"id":"stream_probe","stamp":null}`));
    s.close();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
