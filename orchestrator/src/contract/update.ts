/** 新版提示与一键更新:GET /update、POST /update(见 update_check.ts、update_apply.ts) */
import { z } from "zod";

export const LatestRelease = z.object({
  version: z.string(),
  tag: z.string(),
  url: z.string(),
  published_at: z.string().nullable(),
});

/** GET /update 与 POST /update {action: disable|enable|skip|check} 的响应 */
export const UpdateInfo = z.object({
  enabled: z.boolean(),
  skip_version: z.string().nullable(),
  checked_at: z.string().nullable(),
  latest: LatestRelease.nullable(),
  error: z.string().nullable(),
  current: z.string(),
  /** portable = 免安装包;其余按源码安装 */
  install: z.enum(["portable", "source"]),
  env_disabled: z.boolean(),
  update_available: z.boolean(),
});
export type UpdateInfo = z.infer<typeof UpdateInfo>;

export const UpdateActionName = z.enum(["disable", "enable", "skip", "check"]);
export type UpdateActionName = z.infer<typeof UpdateActionName>;

/** 一键更新只许在这台电脑上点:远程请求回 403 remote_forbidden */
export const UpdateApplyAction = z.enum(["apply", "apply_status"]);
export type UpdateApplyAction = z.infer<typeof UpdateApplyAction>;

/**
 * POST /update 的请求体。
 * 后端不在路由层拒绝未知 action:交给 updateAction 回 bad_update_action(文案按动作给)。
 */
export const UpdateRequest = z.object({
  action: z.union([UpdateActionName, UpdateApplyAction]),
  /** 只有 skip 用:要跳过的版本号 */
  version: z.string().optional(),
});
export type UpdateRequest = z.infer<typeof UpdateRequest>;

/**
 * POST /update {action: apply | apply_status} 的响应。
 * 没跑过时只有 {state: "idle"};running / done / failed 时 step、from、to 必有(见 update_apply.ts 的 ApplyJob)。
 */
export const UpdateApplyJob = z.object({
  state: z.enum(["idle", "running", "done", "failed"]),
  step: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  /** done 时:auto = 启动器马上用新代码重启;manual = 请用户自己重启 */
  restart: z.enum(["auto", "manual"]).optional(),
  code: z.string().optional(),
  detail: z.string().optional(),
});
export type UpdateApplyJob = z.infer<typeof UpdateApplyJob>;
