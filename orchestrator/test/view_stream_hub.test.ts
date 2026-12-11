import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";

import { createApiServer } from "../src/api.ts";
import "../src/finance/register.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import { resetMonitorState, warmOwnerFile } from "../src/finance/shortline/monitor_state.ts";
import { setSnapshotsBackend, snapshots, snapshotStamp } from "../src/snapshots.ts";
import { createViewStreamHub, HUB_CHECK_MS, HUB_PING_MS, type HubClient } from "../src/view_stream_hub.ts";
import { registerView } from "../src/views.ts";

const client = (log: string[] = []): HubClient & { log: string[] } => ({ log, send: (id, s) => log.push(`${id}=${s}`), ping: () => log.push("ping") });

test("hub:1000 个连接订阅同 3 个视图,一拍里每个视图只算一次指纹;最后一个断开后不留定时器", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const calls = new Map<string, number>();
    let ver = 1;
    const hub = createViewStreamHub({ stamp: (id) => { calls.set(id, (calls.get(id) ?? 0) + 1); return `${id}@${ver}`; } });
    const ids = ["a", "b", "c"];
    const members = Array.from({ length: 1000 }, () => { const c = client(); return { c, m: hub.join(ids, c) }; });
    assert.deepEqual(members[999]!.m.initial, { a: "a@1", b: "b@1", c: "c@1" });
    calls.clear();
    mock.timers.tick(HUB_CHECK_MS);
    assert.deepEqual(Object.fromEntries(calls), { a: 1, b: 1, c: 1 }, "一拍每个视图一次");
    assert.equal(members.every(({ c }) => c.log.length === 0), true, "没变不发");
    ver = 2;
    calls.clear();
    mock.timers.tick(HUB_CHECK_MS);
    assert.deepEqual(Object.fromEntries(calls), { a: 1, b: 1, c: 1 });
    assert.equal(members.every(({ c }) => c.log.join() === "a=a@2,b=b@2,c=c@2"), true, "变了每条连接各收一次");
    mock.timers.tick(HUB_PING_MS);
    assert.equal(members[0]!.c.log.filter((x) => x === "ping").length, 1, "保活每条连接一次(不按视图重复)");
    for (const { m } of members) m.leave();
    assert.equal(hub.hubIdle(), true);
    calls.clear();
    mock.timers.tick(HUB_CHECK_MS * 5);
    assert.equal(calls.size, 0, "没有连接时不再算");
  } finally { mock.timers.reset(); }
});

test("hub:跟着事件的视图,事件一到订阅它的连接在下一拍之前就收到;断开时退订事件", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let stamp = "1";
    const pokes = new Map<string, () => void>();
    let offs = 0;
    const hub = createViewStreamHub({
      stamp: (id) => (id === "snap" ? stamp : "x"),
      changes: (id, poke) => { if (id !== "snap") return null; pokes.set(id, poke); return () => { offs++; }; },
    });
    const a = client(), b = client();
    const ma = hub.join(["snap", "other"], a), mb = hub.join(["other"], b);
    stamp = "2";
    pokes.get("snap")!();
    assert.deepEqual(a.log, ["snap=2"], "没走拍子就收到");
    assert.deepEqual(b.log, [], "没订阅的不收");
    ma.leave();
    assert.equal(offs, 1, "没人订阅了就退订事件");
    assert.equal(hub.hubIdle(), false);
    mb.leave();
    assert.equal(hub.hubIdle(), true);
  } finally { mock.timers.reset(); }
});

// ---------------------------------------------------------------- 两个进程:后台发布看板快照,接口这边推通知、带 ETag 回整屏

const TOKEN = "t".repeat(32);
registerView({ id: "hub_plain_probe", label: "不带指纹的", run: async () => ({ ok: 1 }) });

async function holdInOtherProcess(file: string): Promise<ChildProcess> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const child = spawn(process.execPath, ["-e", `const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(${JSON.stringify(file)});db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");console.log("held");setInterval(()=>{},1e6);`], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once("data", () => resolve());
    child.once("exit", (code) => reject(new Error(`holder exited ${code}`)));
  });
  return child;
}
function get(port: number, p: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: p, headers: { authorization: `Bearer ${TOKEN}`, ...headers } }, (res) => {
      let body = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { body += d; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    }).on("error", reject);
  });
}
function subscribe(port: number, ids: string): Promise<{ text: () => string; close: () => void }> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const req = http.get({ host: "127.0.0.1", port, path: `/view-stream?ids=${ids}`, headers: { authorization: `Bearer ${TOKEN}` } }, (res) => {
      res.setEncoding("utf8"); res.on("data", (d: string) => { buf += d; });
      resolve({ text: () => buf, close: () => req.destroy() });
    });
    req.on("error", (e) => { if ((e as NodeJS.ErrnoException).code !== "ECONNRESET") reject(e); });
  });
}
const until = async (cond: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("等不到"); await new Promise((r) => setTimeout(r, 30)); }
};

test("两个进程:后台发布看板快照,接口经 /view-stream 收到通知,再取 /view 拿到新内容;带旧 ETag 回 200、带新 ETag 回 304", async () => {
  resetMonitorState();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "askill-hub-"));
  const holder = await holdInOtherProcess(warmOwnerFile(root));
  const board = (mark: number) => JSON.stringify({ at: Date.now(), cfg: "c", view: { date: clockOf(new Date()).day, clock: "10:00:00", mark } });
  // 「后台进程」的快照对象;清掉之后接口这边拿到的是另一个
  const bg = snapshots(root);
  setSnapshotsBackend(null);
  const v1 = board(1);
  await bg.publish("watch/board", v1);
  const server = createApiServer({ dataRoot: root, repoRoot: root, python: "/nonexistent/python-for-test", node: process.execPath }, { token: TOKEN, backgroundServices: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const s = await subscribe(port, "shortline_watch_board");
    await until(() => s.text().includes("event: ready"));
    assert.match(s.text(), new RegExp(`"shortline_watch_board":"${snapshotStamp(v1)}"`));
    const first = await get(port, "/view/shortline_watch_board");
    assert.equal(first.status, 200);
    assert.equal(JSON.parse(first.body).mark, 1);
    assert.equal(first.headers.etag, `"${snapshotStamp(v1)}"`);
    assert.equal(first.headers["cache-control"], "private, no-cache", "只许浏览器自己留,不给共享缓存");

    const v2 = board(2);
    await bg.publish("watch/board", v2);
    await until(() => s.text().includes(`data: {"id":"shortline_watch_board","stamp":"${snapshotStamp(v2)}"}`));
    const stale = await get(port, "/view/shortline_watch_board", { "if-none-match": first.headers.etag! });
    assert.equal(stale.status, 200, "带旧 ETag:拿到新内容");
    assert.equal(JSON.parse(stale.body).mark, 2);
    const same = await get(port, "/view/shortline_watch_board", { "if-none-match": stale.headers.etag! });
    assert.equal(same.status, 304, "带新 ETag:没变不传正文");
    assert.equal(same.body, "");
    s.close();

    // 其余视图照旧:不带 ETag、不许缓存
    const plain = await get(port, "/view/hub_plain_probe", { "if-none-match": "*" });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers.etag, undefined);
    assert.equal(plain.headers["cache-control"], "no-store");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => { holder.once("exit", () => resolve()); holder.kill("SIGKILL"); });
    setSnapshotsBackend(null);
    resetMonitorState();
  }
});
