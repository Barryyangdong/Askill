/**
 * 「这个请求是不是本机用户发的」—— 唯一口径。
 *
 * 以前同一条「本机专用」策略各写一份:有的只看环境变量 VRA_REMOTE,有的只看页面服务器加的
 * `x-askill-remote` 头,有的只看连接来源地址。局域网模式(VRA_LAN=1)下页面服务器会给外来请求加头,
 * 但只看 VRA_REMOTE 的那几处照样放行 —— 同一 Wi-Fi 的人能改 WorkBuddy 位置和设置页凭据。
 *
 * 判为「非本机」的任一条件:
 * - 远程访问模式(VRA_REMOTE=1):云平台的反向代理连进来也是回环地址,不能信来源地址;
 * - 页面服务器标了 `x-askill-remote`(局域网 / 远程客户端经代理转发);
 * - TCP 连接不是从回环地址来的。
 */
import type { IncomingMessage } from "node:http";

/** 回环地址(含 IPv4 映射的 IPv6 形式) */
export function isLoopbackAddress(addr: string | null | undefined): boolean {
  if (!addr) return false;
  const a = addr.toLowerCase();
  if (a === "::1") return true;
  const v4 = a.startsWith("::ffff:") ? a.slice(7) : a;
  return /^127(?:\.\d{1,3}){3}$/.test(v4);
}

export function isRemoteRequest(req: Pick<IncomingMessage, "headers" | "socket">, env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VRA_REMOTE === "1" || !!req.headers["x-askill-remote"] || !isLoopbackAddress(req.socket?.remoteAddress);
}

/** 给服务层用:把「这次请求来自远程」折进环境(服务层的本机专用检查读的是 env.VRA_REMOTE) */
export function envForRequest(req: Pick<IncomingMessage, "headers" | "socket">, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return isRemoteRequest(req, env) && env.VRA_REMOTE !== "1" ? { ...env, VRA_REMOTE: "1" } : env;
}
