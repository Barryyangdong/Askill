/**
 * 短线视图的共享契约:GET /view/<短线视图>?date=&days=&refresh=、POST /view/<短线视图> {action, ...}。
 * 只许 import zod 与同目录文件(前端 tsc 也会检查这里,见 src/contract/common.ts 的约定)。
 * 后端各视图自己的动作分发仍在 shortline/*.ts(未知 action 回 bad_request),这里描述的是页面发出的形状。
 */
import { z } from "zod";

/** 页面用 backend.shortlineView 读的视图 */
export const ShortlineViewId = z.enum([
  "shortline_history", "shortline_limit_trend", "review_board_metrics", "review_dragon", "review_dragon_trend",
  "review_sentiment_rhythm", "shortline_verify", "shortline_samples", "shortline_structure", "shortline_weekly",
  "shortline_review", "shortline_weekly_review",
]);
export type ShortlineViewId = z.infer<typeof ShortlineViewId>;

/** 读视图的查询串 */
export const ShortlineViewQuery = z.object({
  date: z.string(),
  days: z.number().int().positive().optional(),
  refresh: z.boolean().optional(),
});
export type ShortlineViewQuery = z.infer<typeof ShortlineViewQuery>;

export const Direction = z.enum(["up", "down", "flat"]);
export type Direction = z.infer<typeof Direction>;

/** 明日验证的一条判据 */
export const ReviewCondition = z.object({ metric: z.string(), direction: Direction, reason: z.string() });
export type ReviewCondition = z.infer<typeof ReviewCondition>;

// ---------------------------------------------------------------- AI 复盘 / AI 周报

/** POST /view/shortline_review | shortline_weekly_review {action:"start"} :开工,后台一段段写 */
export const ShortlineAiStartRequest = z.object({
  action: z.literal("start"),
  date: z.string(),
  /** 给人看的 AI 来源名 */
  ai: z.string(),
  llm: z.unknown().optional(),
  executionMode: z.unknown().optional(),
});
export type ShortlineAiStartRequest = z.infer<typeof ShortlineAiStartRequest>;

/** POST /view/shortline_review | shortline_weekly_review {action:"cancel", id} */
export const ShortlineAiCancelRequest = z.object({ action: z.literal("cancel"), id: z.string() });
export type ShortlineAiCancelRequest = z.infer<typeof ShortlineAiCancelRequest>;

export const ReviewStageStatus = z.enum(["pending", "running", "done", "failed", "skipped", "cancelled"]);
export const ReviewAudit = z.object({
  total: z.number(), bound: z.number(), derived: z.number(), loose: z.number(),
  bad_math: z.array(z.object({ raw: z.string(), stated: z.number(), recomputed: z.number(), percent: z.boolean() })),
});
export type ReviewAudit = z.infer<typeof ReviewAudit>;

/** 一段稿的进度;id 是日复盘或周报的分段编号 */
export const ReviewStage = z.object({
  id: z.string(), label: z.string(), desc: z.string(), status: ReviewStageStatus,
  text: z.string(), error: z.string().optional(), evidence_count: z.number(),
  audit: ReviewAudit.optional(),
  cited: z.array(z.object({ id: z.string(), line: z.string() })).optional(),
  unknown_cites: z.array(z.string()).optional(),
});

/**
 * 已存的一版生成以后,它用到的数据哪儿变了(后端 shortline/review_fingerprint.ts 比出来;没变就是空数组)。
 * name 是数据的中文名(周报带上是哪几天);filled = 补全了,appeared = 生成时没取到、现在取到了,updated = 更新过;
 * more / unit = 多了几(负数是少了几)、量词,说不出条数变化就不给。
 */
export const ReviewDataChange = z.object({
  name: z.string(),
  what: z.enum(["filled", "updated", "appeared"]),
  more: z.number().optional(),
  unit: z.string().optional(),
});
export type ReviewDataChange = z.infer<typeof ReviewDataChange>;

/** 开工 / 取消的响应,也是视图里 runs[] 的元素 */
export const ReviewRun = z.object({
  id: z.string(), date: z.string(), settled: z.boolean().nullable(), ai: z.string(),
  started_at: z.string(), finished_at: z.string().nullable(),
  stages: z.array(ReviewStage), gaps: z.array(z.string()),
  conditions: z.array(ReviewCondition), conditions_note: z.string(),
  done: z.boolean(),
  outcome: z.enum(["running", "completed", "completed_with_errors", "failed", "cancelled"]),
  saved_id: z.string().nullable(), save_error: z.string().nullable(),
});
export type ReviewRun = z.infer<typeof ReviewRun>;

// ---------------------------------------------------------------- 明日验证、盯盘、盘中

/** POST /view/shortline_verify {action:"save"} */
export const ShortlineVerifySaveRequest = z.object({
  action: z.literal("save"),
  date: z.string(),
  items: z.array(z.object({ metric: z.string(), direction: z.string(), reason: z.string() })),
});
export type ShortlineVerifySaveRequest = z.infer<typeof ShortlineVerifySaveRequest>;

/** POST /view/shortline_watch {action:"poll"}:下一次隔多久听响应里的 poll_ms */
export const ShortlineWatchPollRequest = z.object({ action: z.literal("poll"), snapshot: z.literal(true).optional() });
export type ShortlineWatchPollRequest = z.infer<typeof ShortlineWatchPollRequest>;

/** POST /view/shortline_intraday {action:"capture"}:手动存一张盘中快照 */
export const ShortlineIntradayCaptureRequest = z.object({ action: z.literal("capture") });
export type ShortlineIntradayCaptureRequest = z.infer<typeof ShortlineIntradayCaptureRequest>;
