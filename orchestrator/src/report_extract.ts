/**
 * 资料正文提取(PDF / DOCX / 纯文本)。纯函数,不碰数据目录;
 * report_library.ts 把 PDF / DOCX 放进 worker 线程跑(见 report_extract_worker.ts),这里也是 worker 里实际执行的代码。
 */
import mammoth from "mammoth";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export const REPORT_MAX_TEXT_CHARS = 1_000_000;
/** PDF 最多提取的页数 */
export const REPORT_MAX_PAGES = 2_000;

export type Extracted = { text: string; pages: number | null; truncated: boolean };

/** 提取失败;code 与 ReportLibraryError 同一套(跨线程时只传 code + message) */
export class ExtractFailure extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ExtractFailure";
    this.code = code;
  }
}

function normalText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[\t\u00a0]+/g, " ").replace(/[ ]{2,}/g, " ").replace(/\n{4,}/g, "\n\n\n").trim();
}

function clampText(text: string): { text: string; truncated: boolean } {
  const clean = normalText(text);
  if (!clean) throw new ExtractFailure("report_no_text", "没有从文件中提取到正文；扫描版 PDF 目前需要先做 OCR 再导入");
  if (clean.length <= REPORT_MAX_TEXT_CHARS) return { text: clean, truncated: false };
  return { text: clean.slice(0, REPORT_MAX_TEXT_CHARS), truncated: true };
}

async function extractPdf(buf: Buffer, maxPages: number): Promise<Extracted> {
  let task: ReturnType<typeof getDocument> | null = null;
  try {
    task = getDocument({ data: new Uint8Array(buf), useSystemFonts: true, disableFontFace: true });
    const doc = await task.promise;
    const chunks: string[] = [];
    let bodyChars = 0;
    // 页数上限:上千页的文件只取前 maxPages 页,并如实标为截断
    const pages = Math.min(doc.numPages, Math.max(1, maxPages));
    for (let i = 1; i <= pages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const words = content.items.map((item) => ("str" in item ? item.str : "")).filter(Boolean);
      bodyChars += words.join("").trim().length;
      chunks.push(`--- 第 ${i} 页 ---\n${words.join(" ")}`);
    }
    // 🔴 页码标题是我们自己加的:只按真实文字层判断有没有正文,否则纯扫描件也会"提取成功"(审计 A10)
    if (!bodyChars) clampText("");
    const clamped = clampText(chunks.join("\n\n"));
    return { ...clamped, truncated: clamped.truncated || pages < doc.numPages, pages: doc.numPages };
  } catch (e) {
    if (e instanceof ExtractFailure) throw e;
    throw new ExtractFailure("report_parse_failed", `PDF 正文提取失败：${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await task?.destroy();
  }
}

async function extractDocx(buf: Buffer): Promise<Extracted> {
  try {
    const result = await mammoth.extractRawText({ buffer: buf });
    return { ...clampText(result.value), pages: null };
  } catch (e) {
    throw new ExtractFailure("report_parse_failed", `DOCX 正文提取失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

async function extractText(buf: Buffer): Promise<Extracted> {
  try {
    // Buffer.toString("utf8") 会把非法字节静默换成 �，随后页面仍显示“已建立索引”。
    // fatal 解码让 GBK / 损坏文件明确失败，避免 Agent 在用户不知情时基于乱码回答。
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    if (text.includes("\u0000")) throw new TypeError("NUL byte");
    return { ...clampText(text), pages: null };
  } catch {
    throw new ExtractFailure("report_parse_failed", "文本文件不是可读的 UTF-8；请先另存为 UTF-8 后再上传");
  }
}

/** 在当前线程里提取(worker 内部与纯文本用)。PDF 超过 maxPages 页只取前 maxPages 页并标 truncated */
export async function extractInThread(ext: string, buf: Buffer, limits: { maxPages?: number } = {}): Promise<Extracted> {
  if (ext === ".pdf") return extractPdf(buf, limits.maxPages ?? REPORT_MAX_PAGES);
  if (ext === ".docx") return extractDocx(buf);
  return extractText(buf);
}

