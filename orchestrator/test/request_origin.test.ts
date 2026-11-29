import assert from "node:assert/strict";
import { test } from "node:test";

import { envForRequest, isLoopbackAddress, isRemoteRequest } from "../src/request_origin.ts";

test("本机判断唯一口径:远程模式、代理标记、非回环连接都算远程", () => {
  const req = (addr: string | undefined, headers: Record<string, string> = {}) => ({ headers, socket: { remoteAddress: addr } }) as never;
  for (const a of ["127.0.0.1", "127.0.0.2", "::1", "::ffff:127.0.0.1"]) assert.equal(isLoopbackAddress(a), true, a);
  for (const a of ["192.168.1.5", "::ffff:10.0.0.1", "", undefined, "1270.0.0.1"]) assert.equal(isLoopbackAddress(a), false, String(a));
  assert.equal(isRemoteRequest(req("127.0.0.1"), {}), false);
  assert.equal(isRemoteRequest(req("127.0.0.1", { "x-askill-remote": "1" }), {}), true);
  assert.equal(isRemoteRequest(req("192.168.1.5"), {}), true);
  assert.equal(isRemoteRequest(req("127.0.0.1"), { VRA_REMOTE: "1" }), true);
  assert.equal(envForRequest(req("127.0.0.1", { "x-askill-remote": "1" }), {}).VRA_REMOTE, "1");
  const env = {};
  assert.equal(envForRequest(req("127.0.0.1"), env), env);
});
