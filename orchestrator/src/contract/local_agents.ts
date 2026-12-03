/**
 * 本机 Agent(Claude Code / Codex / WorkBuddy)的状态与 WorkBuddy 接入:
 * GET /local-agents、POST /local-agents/codebuddy/{handoff,connect,match,path}。
 * handoff / connect / match 只许本机:远程请求回 403 remote_forbidden。
 */
import { z } from "zod";

export const LocalAgentProvider = z.enum(["cli-codex", "cli-claude", "cli-codebuddy"]);
export type LocalAgentProvider = z.infer<typeof LocalAgentProvider>;

/** GET /local-agents[?provider=] 的数组元素;POST /local-agents/codebuddy/path 的响应 */
export const LocalAgentStatus = z.object({
  provider: LocalAgentProvider,
  name: z.enum(["Codex", "Claude Code", "WorkBuddy / CodeBuddy"]),
  installed: z.boolean(),
  authenticated: z.boolean(),
  available: z.boolean(),
  version: z.string().nullable(),
  status: z.enum(["ready", "not_installed", "not_authenticated", "probe_failed"]),
  detail: z.string(),
  /** 用的是桌面版自带的命令行,还是使用者自己装的独立命令行(只有 WorkBuddy / CodeBuddy 有) */
  cli_kind: z.enum(["bundled", "standalone"]).optional(),
  /** desktop_only:桌面版登录了,但内置命令行对外没有授权;status 仍是 not_authenticated */
  login_scope: z.literal("desktop_only").optional(),
  /** 正在用设置页里手动指定的位置(只有 WorkBuddy / CodeBuddy 有) */
  custom_path: z.boolean().optional(),
  /** 存着一个手动指定的位置(哪怕已经找不到了):据此给出「恢复自动检测」 */
  saved_path: z.boolean().optional(),
});
export type LocalAgentStatus = z.infer<typeof LocalAgentStatus>;

/**
 * POST /local-agents/codebuddy/handoff:begin 起一次接入编号;claim 领结果;fail 标记失败。
 * 除 begin 外都要带 id(字符串),缺了回 bad_request「缺少本次接入编号」。
 */
export const WorkBuddyHandoffRequest = z.union([
  z.object({ action: z.literal("begin") }).loose(),
  z.object({ action: z.unknown().optional(), id: z.string() }).loose(),
]);
export type WorkBuddyHandoffRequest = { action: "begin" } | { action: "claim" | "fail"; id: string };

export const WorkBuddyHandoffState = z.object({ state: z.enum(["waiting", "verified", "expired", "failed"]) });
export type WorkBuddyHandoffState = z.infer<typeof WorkBuddyHandoffState>;

export const WorkBuddyHandoffBegin = z.object({ id: z.string() });

/**
 * POST /local-agents/codebuddy/connect:页面上的「一键授权接入」。
 * start 起一次接入(没授权时官方命令行自己打开官方授权页);status 看进度;cancel 取消。
 * 未知 action 回 bad_request「未知接入操作」;编号过期回 connect_expired。
 */
export const CodeBuddyConnectAction = z.enum(["start", "status", "cancel"]);
export const CodeBuddyConnectRequestShape = z.object({ action: CodeBuddyConnectAction }).loose();
export type CodeBuddyConnectRequest =
  | { action: "start"; site?: "cn" | "international"; allow_install?: boolean }
  | { action: "status" | "cancel"; id: string };

export const CodeBuddyConnectJob = z.object({
  id: z.string(),
  state: z.enum(["running", "done", "failed", "cancelled"]),
  message: z.string(),
  /**
   * 失败 / 取消的原因码。服务自己给的有 connect_timeout(超过 15 分钟没结束)、auth_cancelled、
   * skill_missing、spawn_failed、setup_failed;其余由接入程序报出(小写字母、数字、下划线)。
   */
  code: z.string().optional(),
  detail: z.string().optional(),
  /** 正在等用户在官方授权页扫码确认时为 "authorize" */
  stage: z.literal("authorize").optional(),
  /** 扫码还剩多少毫秒;只在 stage 为 authorize 时给 */
  authRemainingMs: z.number().optional(),
});
export type CodeBuddyConnectJob = z.infer<typeof CodeBuddyConnectJob>;

/** POST /local-agents/codebuddy/match:只比较路径,不读不执行;path 必须是绝对路径,否则 bad_agent_path */
export const CodeBuddyMatchRequest = z.object({ path: z.string() }).loose();
export type CodeBuddyMatchRequest = z.infer<typeof CodeBuddyMatchRequest>;
export const CodeBuddyMatchResult = z.object({ matches: z.boolean() });
export type CodeBuddyMatchResult = z.infer<typeof CodeBuddyMatchResult>;

/**
 * POST /local-agents/codebuddy/path:{"path": "D:\\Program Files\\WorkBuddy"};{"path": null} = 恢复自动检测。
 * require_ready 给了就必须是布尔值,否则 bad_agent_path。
 */
export const CodeBuddyPathRequest = z.object({
  path: z.string().nullable().optional(),
  require_ready: z.boolean().optional(),
}).loose();
export type CodeBuddyPathRequest = z.infer<typeof CodeBuddyPathRequest>;
