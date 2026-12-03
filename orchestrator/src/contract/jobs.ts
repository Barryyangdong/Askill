/** 后台任务与研究运行的请求体:POST /background-jobs、POST /research/cancel */
import { z } from "zod";

/** 后台任务目前只有一种:多空辩论。symbol 按字符串看(与服务层一致:数字代码也收) */
export const BackgroundJobStartRequest = z.object({
  kind: z.literal("debate"),
  symbol: z.unknown().refine((v) => /^[A-Za-z0-9.]{1,20}$/.test(String(v ?? ""))),
  depth: z.unknown().optional(),
  /** 上一次的结论(给辩论做对照);形状不对时当作没给,不拒绝 */
  previous: z.unknown().optional(),
  llm: z.unknown().optional(),
  executionMode: z.unknown().optional(),
}).loose();
export type BackgroundJobStartRequest = {
  kind: "debate";
  symbol: string;
  depth?: string;
  previous?: { text: string; at: string };
  llm?: unknown;
  executionMode?: unknown;
};

export const BackgroundJobStarted = z.object({ id: z.string() });
export type BackgroundJobStarted = z.infer<typeof BackgroundJobStarted>;

/** 取消只接受研究编号,多带任何字段都回 bad_request */
export const ResearchCancelRequest = z.object({ run_id: z.unknown().optional() }).strict();
export type ResearchCancelRequest = { run_id: string };
