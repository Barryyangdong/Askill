import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";

import { accessTokenPath, ensureAccessToken, isValidAccessToken } from "../orchestrator/src/access_token.ts";
import { sessionSecretPath, sessionSecretProvider } from "../orchestrator/src/access_sessions.ts";
import { isLoopbackAddress } from "../orchestrator/src/request_origin.ts";

/**
 * 页面服务器的对外暴露方式与「是不是本机用户」—— 页面服务器这一侧的唯一口径
 * (后端那一侧见 orchestrator/src/request_origin.ts,两边用同一个回环地址判断)。
 *
 * - local:默认,只听 127.0.0.1;所有请求都来自本机。
 * - lan:VRA_LAN=1,开发服务器听所有网卡。非回环来的请求要过访问口令门,并标成远程(本机专用操作拒绝)。
 * - remote:scripts/start --remote,vite preview 对外。云平台的反向代理连进来也是回环地址,
 *   所以**一律**当远程、一律过口令门。
 */
export type Exposure = "local" | "lan" | "remote";

export function exposureFrom(env: NodeJS.ProcessEnv): Exposure {
  if (env.VRA_REMOTE === "1") return "remote";
  if (env.VRA_LAN === "1") return "lan";
  return "local";
}

/** 这个请求算不算本机用户发的 */
export function isLocalClient(exposure: Exposure, req: Pick<IncomingMessage, "socket">): boolean {
  if (exposure === "local") return true;
  if (exposure === "remote") return false;
  return isLoopbackAddress(req.socket?.remoteAddress);
}

/** 监听地址:开发服务器只在 lan 时听所有网卡;打包页面(preview)只在 remote 时对外 */
export function listenHost(exposure: Exposure, server: "dev" | "preview"): string {
  if (server === "dev") return exposure === "lan" ? "0.0.0.0" : "127.0.0.1";
  return exposure === "remote" ? "0.0.0.0" : "127.0.0.1";
}

/**
 * 口令门用的访问口令。remote:启动器经 VRA_ACCESS_TOKEN 传进来(没有或不合格由 remoteAccessMiddlewares 当场报错);
 * lan:优先 VRA_ACCESS_TOKEN,否则沿用 / 生成 <数据根>/access.token(与远程模式同一个文件),并把局域网链接打在终端;
 * local:不设门。
 */
export function gateTokenFor(exposure: Exposure, repoRoot: string, env: NodeJS.ProcessEnv, log: (line: string) => void = (l) => console.log(l)): string | undefined {
  if (exposure === "remote") return env.VRA_ACCESS_TOKEN;
  if (exposure !== "lan") return undefined;
  const fromEnv = isValidAccessToken(env.VRA_ACCESS_TOKEN);
  const token = fromEnv
    ? env.VRA_ACCESS_TOKEN!
    : ensureAccessToken(repoRoot, { ...env, VRA_ACCESS_TOKEN: undefined }).token;
  // 🔴 revoke 只换会话签名密钥:已登录的 cookie 失效,但设备浏览器历史里带口令的链接一打开就能重新登录。
  //    要真正踢掉一台设备只能换口令(换了口令,旧会话也一并失效)。
  const rotate = fromEnv
    ? "改掉环境变量 VRA_ACCESS_TOKEN 的值再重启"
    : `停掉服务、删除 ${accessTokenPath(repoRoot, env)} 后重新启动(会生成新口令)`;
  const port = env.VRA_UI_PORT || "<页面端口>";
  const ips = Object.values(os.networkInterfaces()).flat()
    .filter((a): a is os.NetworkInterfaceInfo => !!a && a.family === "IPv4" && !a.internal).map((a) => a.address);
  log([
    "[LAN] 局域网模式：其他设备要用带访问口令的链接打开（本机 127.0.0.1 直接打开不需要）：",
    ...(ips.length ? ips : ["<本机局域网 IP>"]).map((ip) => `      http://${ip}:${port}/?access=${token}`),
    "      链接等同于这台机器上工作台的使用权，只发给自己的设备。",
    "      让已登录的设备退出：node orchestrator/src/access_sessions.ts revoke（只让会话失效，设备上带口令的链接仍能重新登录）；",
    `      要彻底踢掉某台设备得换访问口令：${rotate}。`,
  ].join("\n"));
  return token;
}

/** 会话签名密钥:数据目录存在就落盘(重启后已登录的设备仍有效),否则只在进程内 */
export function sessionSecretFor(repoRoot: string, env: NodeJS.ProcessEnv): () => Buffer {
  const file = sessionSecretPath(repoRoot, env);
  return sessionSecretProvider(fs.existsSync(path.dirname(file)) ? file : null);
}
