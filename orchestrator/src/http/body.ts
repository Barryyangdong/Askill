/** 请求体读取:按字节限长、超限边读边丢、非对象 JSON 一律当空对象 */
import type http from "node:http";
import { ServiceError } from "../service.ts";

/** 默认请求体上限;只对明确需要大体积的路由放宽(导入要带 base64 文件) */
export const MAX_BODY = 256 * 1024;

export function readBody(req: http.IncomingMessage, max = MAX_BODY): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    // 🔴 按**字节**计,不按字符计。原来 `buf += c` 先把 chunk 解码成字符串,再拿 `buf.length`
    //    (UTF-16 码元数)跟字节上限比 —— 一个中文字 3 字节只算 1,256KB 的上限实际能塞进约 768KB。
    //    顺带:攒 Buffer 也避免了在 chunk 边界上把多字节字符切成两半。
    const chunks: Buffer[] = [];
    let bytes = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      if (over) return; // 已经判超限了:继续把数据读完丢掉,别再累计也别再攒
      bytes += c.length;
      if (bytes > max) {
        // 超限之后:**继续读、但一律丢掉**。
        // 🔴 两条更"干脆"的做法都试过,都是错的:
        //    ① `req.destroy()` —— 掐断连接,客户端拿到 EPIPE / "network error",
        //       看不到那句"请求体过大",只会以为网断了;
        //    ② `req.pause()` —— 不读了但也不收,客户端卡在上传上、连接被长期占住;
        //       想在响应 flush 之后再 destroy socket 也不行:客户端还在写,照样 EPIPE。
        //    ⇒ 只有边读边丢才能同时做到:内存有界(丢掉不攒)、客户端写得完、
        //      写完就能读到我们回的 413。这也是通用 HTTP 服务器的常规做法。
        //    (所以 node_adapter 不用 @hono/node-server 的请求监听器:它在响应结束 500ms 后会强关仍在上传的连接。)
        if (!over) {
          over = true;
          chunks.length = 0;
          reject(new ServiceError("body_too_large", "请求体过大"));
        }
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => { const buf = Buffer.concat(chunks).toString("utf8"); if (!buf.trim()) return resolve({}); try { const v = JSON.parse(buf); resolve(v && typeof v === "object" && !Array.isArray(v) ? v : {}); } catch { reject(new ServiceError("bad_json", "请求体不是合法 JSON")); } });
    req.on("error", reject);
  });
}
