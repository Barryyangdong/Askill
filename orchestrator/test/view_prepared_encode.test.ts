/**
 * GET /view/:name 回现成结果(ViewDef.prepared)时,同一个结果对象只序列化一次:
 * 第二次起正文逐字节相同、不再序列化;换了一版(新对象)拿到新内容;304 照旧。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createApiServer } from "../src/api.ts";
import "../src/finance/register.ts";
import { registerView } from "../src/views.ts";

const TOKEN = "p".repeat(32);
const VIEW = "prepared_encode_probe";
let current: { etag: string; body: unknown } | null = null;
registerView({ id: VIEW, label: "现成结果探针", prepared: async () => current, run: async () => ({ ran: true }) });

function get(port: number, p: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: p, headers: { authorization: `Bearer ${TOKEN}`, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (d: Buffer) => chunks.push(d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on("error", reject);
  });
}

test("现成结果:同一个对象第二次起直接回记下的正文,不再序列化;新一版拿到新内容;304 照旧", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-prepared-enc-"));
  const server = createApiServer({ dataRoot: root, repoRoot: root, python: "/nonexistent/python-for-test", node: process.execPath }, { token: TOKEN, backgroundServices: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  let encodes = 0;
  const counted = (mark: number, reason: string) => ({ toJSON: () => { encodes += 1; return { mark, reason, nested: { list: [1, 2, 3], text: "中文" } }; } });
  try {
    const v1 = counted(1, "原文");
    current = { etag: "e1", body: v1 };

    const first = await get(port, `/view/${VIEW}`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.etag, '"e1"');
    assert.equal(first.headers["cache-control"], "private, no-cache");
    assert.equal(first.headers["content-type"], "application/json; charset=utf-8");
    assert.equal(Number(first.headers["content-length"]), first.body.length);
    assert.deepEqual(JSON.parse(first.body.toString("utf8")), { mark: 1, reason: "原文", nested: { list: [1, 2, 3], text: "中文" } });
    assert.equal(encodes, 1);

    const second = await get(port, `/view/${VIEW}`);
    assert.equal(second.status, 200);
    assert.ok(second.body.equals(first.body), "同一个对象:正文逐字节相同");
    assert.equal(second.headers["content-length"], first.headers["content-length"]);
    assert.equal(encodes, 1, "第二次没有再序列化");

    const notModified = await get(port, `/view/${VIEW}`, { "if-none-match": '"e1"' });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.body.length, 0);
    assert.equal(notModified.headers.etag, '"e1"');
    assert.equal(encodes, 1, "304 不序列化");

    // 新一版:换了对象(哪怕 ETag 恰好相同)就按新对象序列化
    current = { etag: "e1", body: counted(2, "另一句") };
    const next = await get(port, `/view/${VIEW}`);
    assert.deepEqual(JSON.parse(next.body.toString("utf8")), { mark: 2, reason: "另一句", nested: { list: [1, 2, 3], text: "中文" } });
    assert.equal(encodes, 2, "新对象要序列化");

    // 不是对象的结果不记,照样能回
    current = { etag: "e2", body: "纯文字" };
    const prim = await get(port, `/view/${VIEW}`);
    assert.equal(prim.status, 200);
    assert.equal(JSON.parse(prim.body.toString("utf8")), "纯文字");
  } finally {
    current = null;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
