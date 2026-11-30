/**
 * 远程 / 局域网访问的会话 cookie。
 *
 * 以前访问 cookie 的值就是访问口令原文:任何一台设备的 cookie 泄露都等于整条链接泄露,
 * 要踢掉一台设备只能换口令、全体重发。现在:
 * - 用链接里的口令兑换时,服务端签发一个会话:`v1.<随机会话 id>.<签发时刻>.<HMAC>`,cookie 里不再有口令;
 * - HMAC 的密钥 = HMAC(服务端密钥, SHA-256(口令)):换口令(--rotate-access)或换服务端密钥,旧会话一律失效;
 * - 服务端密钥存在 <数据根>/access-sessions.key(0600)。「撤销全部会话」= 重新生成它:
 *   `node orchestrator/src/access_sessions.ts revoke`,页面服务器会在两秒内读到新密钥,不用重启;
 *   之后各设备要用完整链接重新打开一次。
 * - 会话自带签发时刻,过期(默认 30 天)即拒绝,不依赖浏览器遵守 Max-Age。
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readConfiguredDataRoot, resolveDataRoot } from "./data_root.ts";

export const SESSION_PREFIX = "v1";
const SESSION_RE = /^v1\.([A-Za-z0-9_-]{22})\.([0-9a-z]{1,12})\.([A-Za-z0-9_-]{43})$/;

export function sessionSecretPath(repoRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveDataRoot(repoRoot, readConfiguredDataRoot(repoRoot), env), "access-sessions.key");
}

function writeSecret(file: string): Buffer {
  const secret = randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${secret.toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  try { fs.renameSync(tmp, file); }
  catch (error) { fs.rmSync(tmp, { force: true }); throw error; }
  fs.chmodSync(file, 0o600);
  return secret;
}

/** 读服务端密钥;没有或损坏就生成 */
export function loadSessionSecret(file: string): Buffer {
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (st) {
    // 符号链接 / 目录:不跟随、不覆盖,明确失败
    if (!st.isFile()) throw new Error(`访问会话密钥不是普通文件:${file}`);
    const hex = fs.readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, "hex");
  }
  // 不存在或内容损坏:重新生成(等于撤销全部会话)
  return writeSecret(file);
}

/** 撤销全部会话:换一把服务端密钥 */
export function revokeAllSessions(file: string): void {
  writeSecret(file);
}

/**
 * 读密钥的提供者:按文件修改时间缓存,最多每 checkMs 毫秒看一次文件 —— 撤销后不用重启页面服务器。
 * file 为 null 时用进程内随机密钥(测试 / 没有数据目录时),重启即失效。
 */
export function sessionSecretProvider(file: string | null, checkMs = 2_000): () => Buffer {
  if (!file) {
    const secret = randomBytes(32);
    return () => secret;
  }
  let secret = loadSessionSecret(file);
  let mtime = fs.statSync(file).mtimeMs;
  let checkedAt = Date.now();
  return () => {
    const now = Date.now();
    if (now - checkedAt < checkMs) return secret;
    checkedAt = now;
    try {
      const m = fs.statSync(file).mtimeMs;
      if (m !== mtime) { secret = loadSessionSecret(file); mtime = fs.statSync(file).mtimeMs; }
    } catch {
      // 文件被删:重新生成(等于撤销全部会话)
      secret = loadSessionSecret(file);
      try { mtime = fs.statSync(file).mtimeMs; } catch { /* 下次再看 */ }
    }
    return secret;
  };
}

/** 会话签名密钥:绑定服务端密钥与当前访问口令 */
export function sessionKey(secret: Buffer, token: string): Buffer {
  return createHmac("sha256", secret).update(createHash("sha256").update(token, "utf8").digest()).digest();
}

function mac(key: Buffer, sid: string, issued: string): string {
  return createHmac("sha256", key).update(`${SESSION_PREFIX}.${sid}.${issued}`).digest("base64url");
}

export function issueSession(key: Buffer, nowMs = Date.now()): string {
  const sid = randomBytes(16).toString("base64url");
  const issued = Math.floor(nowMs / 1000).toString(36);
  return `${SESSION_PREFIX}.${sid}.${issued}.${mac(key, sid, issued)}`;
}

export function verifySession(key: Buffer, value: string | null | undefined, maxAgeSec: number, nowMs = Date.now()): boolean {
  if (typeof value !== "string") return false;
  const m = SESSION_RE.exec(value);
  if (!m) return false;
  const [, sid, issued, given] = m as unknown as [string, string, string, string];
  const expected = Buffer.from(mac(key, sid, issued));
  const got = Buffer.from(given);
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return false;
  const issuedSec = parseInt(issued, 36);
  const nowSec = Math.floor(nowMs / 1000);
  // 允许 5 分钟时钟回拨;超过有效期一律拒绝
  return Number.isFinite(issuedSec) && issuedSec <= nowSec + 300 && nowSec - issuedSec <= maxAgeSec;
}

function isEntry(argv1: string | undefined): boolean {
  return !!argv1 && path.resolve(argv1) === fileURLToPath(import.meta.url);
}

if (isEntry(process.argv[1])) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (process.argv[2] === "revoke") {
    const file = sessionSecretPath(repoRoot);
    revokeAllSessions(file);
    console.log([
      "已撤销全部访问会话：各设备需要用完整访问链接重新打开一次（页面服务器两秒内生效，无需重启）。",
      "注意：这只让已登录的会话失效。设备浏览器历史里带口令的链接、旧版本留下的「cookie 值就是口令」，在口令不变时仍能重新登录。",
      "要彻底踢掉某台设备，得换访问口令：远程模式停掉服务后运行 scripts/start --remote --rotate-access；",
      "局域网模式停掉服务、删除数据目录里的 access.token 后重新启动（口令来自环境变量 VRA_ACCESS_TOKEN 时改它的值）。",
    ].join("\n"));
  } else {
    console.error("用法: node orchestrator/src/access_sessions.ts revoke   撤销全部远程 / 局域网访问会话");
    process.exit(2);
  }
}
