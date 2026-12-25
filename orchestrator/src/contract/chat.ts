/**
 * 对话:POST /chat、POST /chat/confirm-research、GET /chat/progress/:id。
 *
 * 🔴 `llm` 里可能带用户自己的 key:只在这一次请求的内存里流转,不写配置、不进日志、不入账本。
 *    它的形状由服务层(checkLlmShape)判,这里不细化,免得两份规则。
 */
import { z } from "zod";

/** 一次调用用到的来源。只放展示字段:不放本机路径、令牌、原始结果 */
export interface ToolCite {
  /** 来源名:数据端点标题 / 联网搜索 / 研究报告 … */
  label: string;
  /** 查的对象:代码 / 关键词 / 运行编号 */
  target?: string;
  /** 实际给出数据的来源 */
  sources?: string[];
  /** 数据的取得时间 */
  as_of?: string;
  /** 拿到几条 */
  count?: number;
  /** 只拿到一部分(网页正文截断也算) */
  partial?: boolean;
  /** 用的是上次的快照,没有重新取 */
  cached?: boolean;
  /** 公开网页(只收 http / https,不带账号密码) */
  links?: { title: string; url: string }[];
}

/** 本轮每次工具调用的回执(只有名字、成败与耗时,外加来源说明) */
export interface ToolReceipt { name: string; ok: boolean; duration_ms: number; cite?: ToolCite }

/** 回答引用过的用户资料 */
export interface ReportSource { id: string; name: string; page: number | null }

/** 对话里提出、等用户确认才启动的研究 */
export interface ResearchProposal { id: string; symbol: string; market?: string; company_name?: string; endpoints: "core" | "full" }

/** POST /chat 的请求体 */
export const ChatRequest = z.object({
  /** 按页面分开:后端按 session 维护线程 */
  session: z.string().optional(),
  message: z.string(),
  executionMode: z.unknown().optional(),
  llm: z.unknown().optional(),
  /** 页面生成的任务状态编号(UUID),用来轮询 /chat/progress/:id */
  progress_id: z.string().optional(),
});
export type ChatRequest = z.infer<typeof ChatRequest>;

/** 一轮对话的结果(对话层本身) */
export interface ChatTurnResult {
  session: string;
  reply: string;
  /** 触发红线被移除的行数;0 = 原样返回 */
  redacted: number;
  duration_ms: number;
  /** 传了产品工具时才有:本轮每次工具调用的回执(只有名字、成败与耗时) */
  tool_activity?: ToolReceipt[];
  /** 开了数字闸门且有数字被略去时才有:略去了几处(回答末尾已附说明) */
  numbers_masked?: number;
}

/** POST /chat */
export interface ChatResponse extends ChatTurnResult {
  report_sources: ReportSource[];
  tool_activity?: ToolReceipt[];
  pending_research?: ResearchProposal[];
}

/** POST /chat/confirm-research 的请求体:id 是 pending_research 里的那一项 */
export const ChatConfirmResearchRequest = z.object({
  id: z.string(),
  executionMode: z.unknown().optional(),
  llm: z.unknown().optional(),
});
export type ChatConfirmResearchRequest = z.infer<typeof ChatConfirmResearchRequest>;

/** GET /chat/progress/:id(过期或不存在时是 null) */
export interface ChatProgress {
  phase: "waiting" | "tool" | "complete" | "failed";
  /** 已经完成几次工具调用 */
  completed: number;
  /** 正在调的工具名(phase 为 tool 时才有);界面据此写「正在查什么」,不认识的名字按一般说法显示 */
  tool?: string;
}
