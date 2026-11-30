import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { ReportLibraryError, extractInWorker, extractReportText } from "../src/report_library.ts";

/** 多页最小 PDF:每页一行文字 */
function multiPagePdf(pages: string[]): Buffer {
  const objects: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids: string[] = [];
  for (const text of pages) {
    const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    const contentId = objects.length;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`;
  let body = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((obj, i) => { offsets.push(Buffer.byteLength(body)); body += `${i + 1} 0 obj\n${obj}\nendobj\n`; });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "ascii");
}

test("PDF 在 worker 线程里解析,结果与页码完整", async () => {
  const r = await extractReportText(".pdf", multiPagePdf(["alpha one", "beta two", "gamma three"]));
  assert.equal(r.pages, 3);
  assert.equal(r.truncated, false);
  assert.match(r.text, /第 3 页[\s\S]*gamma three/);
});

test("页数上限:只取前 N 页并如实标为截断", async () => {
  const r = await extractInWorker(".pdf", multiPagePdf(["alpha one", "beta two", "gamma three"]), { maxPages: 2 });
  assert.equal(r.pages, 3);
  assert.equal(r.truncated, true);
  assert.match(r.text, /beta two/);
  assert.doesNotMatch(r.text, /gamma three/);
});

test("超时:终止 worker 并报 report_parse_timeout", async () => {
  await assert.rejects(extractInWorker(".pdf", multiPagePdf(["a"]), { timeoutMs: 1 }),
    (e: unknown) => e instanceof ReportLibraryError && e.code === "report_parse_timeout");
});

test("worker 内失败(扫描件无文字层 / 坏文件)按原错误码报回主线程", async () => {
  await assert.rejects(extractReportText(".pdf", multiPagePdf([""])), (e: unknown) => e instanceof ReportLibraryError && e.code === "report_no_text");
  await assert.rejects(extractReportText(".docx", Buffer.from("not a zip")), (e: unknown) => e instanceof ReportLibraryError && e.code === "report_parse_failed");
});

test("worker 中途崩溃 → report_parse_failed,不拖垮主线程", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rep-worker-"));
  const crash = path.join(dir, "crash.mjs");
  fs.writeFileSync(crash, "setTimeout(() => { throw new Error('boom'); }, 5);\n");
  try {
    await assert.rejects(extractInWorker(".pdf", multiPagePdf(["a"]), { workerUrl: new URL(`file://${crash}`) }),
      (e: unknown) => e instanceof ReportLibraryError && e.code === "report_parse_failed");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 进程级 --max-old-space-size(如 NODE_OPTIONS 里设了)会覆盖 worker 的 resourceLimits,此时堆上限不生效,只剩超时兜底
const heapFlagOverrides = /max-old-space-size/.test(`${process.env.NODE_OPTIONS ?? ""} ${process.execArgv.join(" ")}`);
test("内存超限:worker 被终止并报 report_parse_failed", { skip: heapFlagOverrides && "进程设置了 --max-old-space-size,worker 堆上限被覆盖" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rep-worker-"));
  const hog = path.join(dir, "hog.mjs");
  fs.writeFileSync(hog, "const keep = []; for (;;) keep.push({ a: Math.random(), b: [1, 2, 3] });\n");
  try {
    await assert.rejects(extractInWorker(".pdf", multiPagePdf(["a"]), { workerUrl: new URL(`file://${hog}`), maxHeapMb: 32, timeoutMs: 30_000 }),
      (e: unknown) => e instanceof ReportLibraryError && e.code === "report_parse_failed" && /内存/.test(e.message));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
