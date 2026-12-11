/**
 * 同一份 AI 生成在几个服务进程之间只做一次。本进程里的去重由调用方自己的 Promise 表负责,这里管别的进程:
 * 占上就自己生成;别的进程正占着就等它(轮询占位,最多 `waitMs`),然后读它存下的结果;等不到或读不到再自己生成。
 */
import { createHash } from "node:crypto";
import { coordination } from "../coordination.ts";

/** 等别的进程时多久看一次(测试可调小) */
export const aiOnceLimits = { pollMs: 500 };

/** 占位名:`mentor/<哪种生成>/<请求键的指纹>` */
export const onceName = (kind: string, key: string): string => `mentor/${kind}/${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;

export async function aiOnce<T>(dataRoot: string, name: string, waitMs: number, produce: () => Promise<T>, readDone: () => Promise<T | undefined>): Promise<T> {
  const c = coordination(dataRoot);
  let release = await c.tryHold(name);
  if (!release) {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline && (await c.held(name))) await new Promise((r) => setTimeout(r, aiOnceLimits.pollMs));
    const done = await readDone();
    if (done !== undefined) return done;
    // 等不到(还占着就不占了,照样生成)或它没生成成:自己来
    release = await c.tryHold(name);
  }
  try { return await produce(); }
  finally { await release?.().catch(() => { /* 占位到期自己会放 */ }); }
}
