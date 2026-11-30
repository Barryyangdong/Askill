/**
 * worker 线程入口:解析一份 PDF / DOCX,把结果或失败(code + message)发回主线程。
 * 由 report_library.ts 的 extractInWorker 启动,带超时与堆内存上限;主线程不跑解析,HTTP 与后台循环不被卡住。
 */
import { parentPort, workerData } from "node:worker_threads";

import { ExtractFailure, extractInThread } from "./report_extract.ts";

const input = workerData as { ext: string; buf: Uint8Array; maxPages: number };
try {
  const result = await extractInThread(input.ext, Buffer.from(input.buf.buffer, input.buf.byteOffset, input.buf.byteLength), { maxPages: input.maxPages });
  parentPort?.postMessage({ ok: true, result });
} catch (e) {
  parentPort?.postMessage(e instanceof ExtractFailure
    ? { ok: false, code: e.code, message: e.message }
    : { ok: false, code: "report_parse_failed", message: `正文提取失败：${e instanceof Error ? e.message : String(e)}` });
}
