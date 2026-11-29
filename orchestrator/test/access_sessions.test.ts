import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { issueSession, loadSessionSecret, revokeAllSessions, sessionKey, sessionSecretProvider, verifySession } from "../src/access_sessions.ts";

const TOKEN = "a".repeat(43);

test("会话 cookie:签名可验、不含口令、过期 / 篡改 / 换口令 / 换密钥都失效", () => {
  const secret = Buffer.alloc(32, 7);
  const key = sessionKey(secret, TOKEN);
  const now = Date.parse("2026-11-30T00:00:00Z");
  const s = issueSession(key, now);
  assert.match(s, /^v1\.[A-Za-z0-9_-]{22}\.[0-9a-z]+\.[A-Za-z0-9_-]{43}$/);
  assert.ok(!s.includes(TOKEN));
  assert.equal(verifySession(key, s, 3600, now + 1000), true);
  assert.equal(verifySession(key, s, 3600, now + 3601_000), false, "过期");
  assert.equal(verifySession(key, s.slice(0, -1) + (s.endsWith("A") ? "B" : "A"), 3600, now), false, "篡改签名");
  const [p, sid, iat, mac] = s.split(".");
  assert.equal(verifySession(key, [p, sid, (parseInt(iat!, 36) + 1).toString(36), mac].join("."), 3600, now), false, "改签发时刻");
  assert.equal(verifySession(sessionKey(secret, "b".repeat(43)), s, 3600, now), false, "换口令即失效");
  assert.equal(verifySession(sessionKey(Buffer.alloc(32, 8), TOKEN), s, 3600, now), false, "换服务端密钥(撤销)即失效");
  assert.equal(verifySession(key, TOKEN, 3600, now), false, "口令原文不是会话");
  assert.equal(verifySession(key, null, 3600, now), false);
  assert.notEqual(issueSession(key, now), s, "每次签发的会话 id 不同");
});

test("服务端密钥:0600 落盘、重启沿用;撤销后提供者无需重启就读到新密钥;符号链接拒绝", { skip: process.platform === "win32" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acc-sess-"));
  const file = path.join(dir, "access-sessions.key");
  const a = loadSessionSecret(file);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(loadSessionSecret(file), a);
  const provider = sessionSecretProvider(file, 0);
  const key1 = sessionKey(provider(), TOKEN);
  const s = issueSession(key1);
  await new Promise((r) => setTimeout(r, 15));
  revokeAllSessions(file);
  const key2 = sessionKey(provider(), TOKEN);
  assert.equal(verifySession(key2, s, 3600), false, "撤销全部会话后旧 cookie 失效");
  const link = path.join(dir, "link.key");
  fs.symlinkSync(file, link);
  assert.throws(() => loadSessionSecret(link), /不是普通文件/);
  fs.rmSync(dir, { recursive: true, force: true });
});
