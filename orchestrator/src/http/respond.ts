/**
 * 响应的唯一出口:所有接口都经这里写回 Node 的原生响应,响应头、Content-Length 与安全头一处定。
 *
 * 路由层(Hono)只负责「这条请求归谁处理」;写响应仍直接落在 `http.ServerResponse` 上,
 * 这样换路由框架不会改动任何响应头的名字、大小写和顺序(见 test/api_characterization.test.ts)。
 */
import fs from "node:fs";
import type http from "node:http";
import { NOFOLLOW_FLAG } from "../fsutil.ts";

/** 所有响应统一带:不缓存、不发 Referer(登录 URL 含 token)、禁止 MIME 嗅探 */
export const SECURITY_HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" } as const;

/**
 * HTML 响应额外的 CSP。
 * 🔴 `viewer.html` 是**运行产物**,内容来自生成链;它以 text/html 在 API 这个源上渲染,
 *    一旦里面混进 `<script>`,脚本就在"已认证的源"里跑 —— 可以用 cookie 拉别的运行报告再发出去。
 *    普通 HTML 禁止脚本；viewer 路由另用源码内固定脚本的哈希白名单，仍保持隔离源与禁止联网。
 */
export const HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; sandbox";

/**
 * /ui 与 /ui/runs/:id 是本服务自己拼的页面(运行 ID、报告正文都先转义),不带脚本,只靠普通链接互相跳转。
 * 纯 `sandbox` 会把页面变成不透明来源:点页面里的链接时浏览器把请求当成跨站
 * (Sec-Fetch-Site: cross-site 被拒成 403;SameSite=Strict 的 cookie 也不带,成 401)(#27)。
 * 这两页加 allow-same-origin 让同源链接照常带 cookie;仍不许脚本(没有 allow-scripts、没有 script-src)、表单和外部资源。
 */
export const UI_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; sandbox allow-same-origin";

export const HTML_TYPE = "text/html; charset=utf-8";

export function send(res: http.ServerResponse, code: number, body: unknown, type = "application/json; charset=utf-8", htmlCsp = HTML_CSP): void {
  const data = typeof body === "string" ? body : JSON.stringify(body);
  const csp = type.startsWith("text/html") ? { "Content-Security-Policy": htmlCsp } : {};
  res.writeHead(code, { "Content-Type": type, "Content-Length": Buffer.byteLength(data), ...SECURITY_HEADERS, ...csp });
  res.end(data);
}

export function sendFile(res: http.ServerResponse, file: string, name: string, type: string): void {
  // 校验和打开必须落在同一个文件描述符上；若在 lstat 与读取之间把文件换成符号链接，
  // 仅靠路径检查仍可能把资料库之外的文件下载出去。
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("download target is not a regular file");
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": stat.size,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      ...SECURITY_HEADERS,
    });
    const stream = fs.createReadStream(file, { fd, autoClose: true });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

/** 二进制内容(合成好的音频这类):直接回,不当附件下载 */
export function sendBytes(res: http.ServerResponse, data: Buffer, type: string): void {
  res.writeHead(200, { "Content-Type": type, "Content-Length": data.length, ...SECURITY_HEADERS });
  res.end(data);
}

/** 大文件按流回(不当附件下载);和 sendFile 一样在同一个文件描述符上校验与读取 */
export function sendStream(res: http.ServerResponse, file: string, type: string): void {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | NOFOLLOW_FLAG);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("target is not a regular file");
    res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size, ...SECURITY_HEADERS });
    const stream = fs.createReadStream(file, { fd, autoClose: true });
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

/**
 * 路由处理函数的返回值:响应已经直接写到 Node 的响应对象上了。
 * Hono 要求处理函数返回一个 Response,这个占位对象只用来结束分发,不会被写出去(见 node_adapter.ts)。
 */
export const HANDLED_HEADER = "x-askill-handled";
export function handled(): Response {
  return new Response(null, { status: 204, headers: { [HANDLED_HEADER]: "1" } });
}
