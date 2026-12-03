/**
 * 用户资料库:/reports(列表 / 上传)、/reports/:id/delete、/reports/:id/preview。
 * 原文件与提取文本都留在本机,接口只回展示字段,不回 sha256 / 磁盘路径。
 */
import { z } from "zod";

/** 资料库里的一份资料(列表项、上传结果) */
export interface ReportSummary {
  id: string; name: string; size: number; ext: string; ts: number; uploaded_at: string;
  chars: number; pages: number | null; truncated: boolean; symbols: string[];
}

/** POST /reports 的请求体:content 是 base64 正文(服务层校验大小与格式) */
export const ReportUploadRequest = z.object({ name: z.string(), content: z.string() });
export type ReportUploadRequest = z.infer<typeof ReportUploadRequest>;

/** POST /reports/:id/delete */
export interface ReportRemoved { removed: boolean }

/** GET /reports/:id/preview:提取出的正文(最多 10 万字),不回原始 HTML 或路径 */
export interface ReportPreview { report: ReportSummary; text: string; truncated: boolean }
