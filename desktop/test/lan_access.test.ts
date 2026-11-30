import assert from "node:assert/strict";
import type http from "node:http";
import test from "node:test";

import { exposureFrom, isLocalClient, listenHost } from "../access-mode.ts";
import { ACCESS_COOKIE, createAccessGate, remoteAccessMiddlewares, type Middleware } from "../remote-access.ts";

const TOKEN = "lan-access-test-token-0123456789abcdef-xyz";

function pass(mw: Middleware, req: { url?: string; addr?: string; cookie?: string }) {
  const out = { status: 0, headers: {} as Record<string, unknown>, passed: false, setCookie: undefined as unknown };
  const res = {
    writeHead(status: number, headers: Record<string, unknown>) { out.status = status; out.headers = headers; return res; },
    setHeader(k: string, v: unknown) { if (k.toLowerCase() === "set-cookie") out.setCookie = v; },
    end() {},
  };
  mw({ method: "GET", url: req.url ?? "/", headers: req.cookie ? { cookie: req.cookie } : {}, socket: { remoteAddress: req.addr ?? "192.168.1.9" } } as unknown as http.IncomingMessage,
    res as unknown as http.ServerResponse, () => { out.passed = true; });
  return out;
}

test("暴露方式与本机判断只有一处口径", () => {
  assert.equal(exposureFrom({}), "local");
  assert.equal(exposureFrom({ VRA_LAN: "1" }), "lan");
  assert.equal(exposureFrom({ VRA_LAN: "1", VRA_REMOTE: "1" }), "remote");
  const sock = (a: string) => ({ socket: { remoteAddress: a } }) as never;
  assert.equal(isLocalClient("local", sock("10.0.0.2")), true);
  assert.equal(isLocalClient("lan", sock("127.0.0.1")), true);
  assert.equal(isLocalClient("lan", sock("::ffff:127.0.0.1")), true);
  assert.equal(isLocalClient("lan", sock("192.168.1.9")), false);
  assert.equal(isLocalClient("remote", sock("127.0.0.1")), false, "远程模式下云平台代理也是回环,不能信");
  assert.deepEqual([listenHost("local", "dev"), listenHost("lan", "dev"), listenHost("remote", "dev")], ["127.0.0.1", "0.0.0.0", "127.0.0.1"]);
  assert.deepEqual([listenHost("local", "preview"), listenHost("lan", "preview"), listenHost("remote", "preview")], ["127.0.0.1", "127.0.0.1", "0.0.0.0"]);
});

test("局域网模式:外来设备没口令一律 401;用链接兑换会话后放行;本机回环不需要口令", () => {
  const gate = createAccessGate(TOKEN, { allowLoopback: true });
  assert.equal(pass(gate, { addr: "127.0.0.1" }).passed, true, "本机直接打开");
  const denied = pass(gate, { url: "/api/ledger" });
  assert.equal(denied.passed, false);
  assert.equal(denied.status, 401);
  assert.equal(pass(gate, { cookie: `${ACCESS_COOKIE}=nope` }).status, 401);
  const link = pass(gate, { url: `/?access=${TOKEN}` });
  assert.equal(link.status, 303);
  const cookie = String(link.headers["Set-Cookie"]).split(";")[0]!;
  assert.ok(!cookie.includes(TOKEN));
  assert.equal(pass(gate, { cookie, url: "/api/ledger" }).passed, true);
  // 远程模式(不放行回环):回环来的也要口令
  assert.equal(pass(createAccessGate(TOKEN), { addr: "127.0.0.1" }).status, 401);
});

test("撤销全部会话:换服务端密钥后旧会话立即失效,链接重新兑换后可用", () => {
  let secret = Buffer.alloc(32, 1);
  const gate = createAccessGate(TOKEN, { sessionSecret: () => secret });
  const cookie = String(pass(gate, { url: `/?access=${TOKEN}` }).headers["Set-Cookie"]).split(";")[0]!;
  assert.equal(pass(gate, { cookie }).passed, true);
  secret = Buffer.alloc(32, 2);
  assert.equal(pass(gate, { cookie }).status, 401);
  const again = String(pass(gate, { url: `/?access=${TOKEN}` }).headers["Set-Cookie"]).split(";")[0]!;
  assert.equal(pass(gate, { cookie: again }).passed, true);
});

test("口令缺失时局域网 / 远程都拒绝启动,不留没门的对外页面", () => {
  assert.throws(() => remoteAccessMiddlewares(undefined, { allowLoopback: true }), /访问口令/);
});

test("局域网链接的提示说清楚:revoke 只让已登录的会话失效,要彻底踢掉设备得换访问口令", async () => {
  const { gateTokenFor } = await import("../access-mode.ts");
  const lines: string[] = [];
  const token = "t".repeat(40);
  gateTokenFor("lan", process.cwd(), { VRA_ACCESS_TOKEN: token, VRA_UI_PORT: "5940" }, (l) => lines.push(l));
  const text = lines.join("\n");
  assert.match(text, /access_sessions\.ts revoke/);
  assert.match(text, /带口令的链接仍能重新登录/);
  assert.match(text, /换访问口令/);
  assert.match(text, /VRA_ACCESS_TOKEN/, "口令来自环境变量时要说改变量");
});
