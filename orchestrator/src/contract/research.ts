/**
 * 研究运行:/research、/research/cancel、/runs、/runs/:id/{status,report,compare}、/alerts。
 *
 * 响应是服务层直接产出的对象,这里给的是**同一份 TS 类型**(服务层 import 它来标返回值,
 * 前端 import type 来标 call<>),改字段两边一起编译失败。请求体只在服务层逐项校验,这里给形状。
 */
import { z } from "zod";

/** 研究失败的分类码(执行器的错误通道;固定文案见 research_failure.ts) */
export const RESEARCH_FAILURE_CODES = ["quota", "authentication", "rate_limit", "timeout", "endpoint_redirect"] as const;
export type ResearchFailureCode = typeof RESEARCH_FAILURE_CODES[number];
export interface ResearchFailure { code: ResearchFailureCode; message: string; action: string; retryable: boolean }

/** POST /research 的请求体(服务层逐项校验;engine / executionMode / llm 由服务层判形状) */
export const ResearchStartRequest = z.object({
  symbol: z.string(),
  company_name: z.string().optional(),
  market: z.string().optional(),
  stages: z.array(z.string()).optional(),
  endpoints: z.enum(["full", "core"]).optional(),
  knowledge: z.enum(["on", "off"]).optional(),
  run_id: z.string().optional(),
  overwrite: z.boolean().optional(),
  no_agent: z.boolean().optional(),
  engine: z.unknown().optional(),
  executionMode: z.unknown().optional(),
  llm: z.unknown().optional(),
});
export type ResearchStartRequest = z.infer<typeof ResearchStartRequest>;

/** POST /research(202)与 /chat/confirm-research:研究已在后台启动 */
export interface StartResult { run_id: string; run_dir: string; log: string; pid: number | undefined }

/** GET /runs/:id/status:一次研究运行的状态,阶段逐个推进 */
export interface RunStatus {
  run_id: string;
  exists: boolean;
  status: string | null;
  exit_code: number | null;
  stages: { stage: string; status: string; attempts: number }[];
  evidence_count: number | null;
  calculation_count: number | null;
  finished_at: string | null;
  last_events: Record<string, unknown>[];
  report: boolean;
  /** 有成品查看页时是 `runs/<id>/viewer.html` */
  viewer: string | null;
  failure?: ResearchFailure | null;
}

/** GET /runs 的一项 */
export interface RunListItem {
  run_id: string;
  status: string | null;
  symbol: string | null;
  /** 名称来自这次研究已落盘的证据,不在前端猜 */
  name: string | null;
  /** 同代码不同市场不算时间序列 —— 比较两次运行要带上它 */
  market: string | null;
  started_at: string | null;
  finished_at: string | null;
  stages_done: number | null;
  stages_total: number | null;
  test_scenario: boolean;
}

/** DELETE /runs/:id(找不到时 404,体里多一个 error: "not_found") */
export interface RunDeleted { run_id: string; deleted: boolean }

/** GET /runs/:id/report */
export interface RunReport {
  run_id: string;
  report: string | null;
  appendix: string | null;
  availability: "ready" | "unvalidated" | "missing";
  run_status: string | null;
}

/** 变化提醒里一条证据(证据记录原样带过来,这里列出界面会读的字段) */
export interface EvidenceLite { id: string; field: string; value: unknown; unit: string; currency?: string; period: string; adjustment?: string; record_key?: string; source: string; script?: string; as_of?: string }

/** 两次研究之间的一条差异:变了 / 新增 / 消失 */
export interface AlertDiff { key: string; field: string; period: string; unit: string; currency?: string; kind: "changed" | "added" | "removed"; base?: EvidenceLite; next?: EvidenceLite }

/** GET /alerts(不足两次研究时报 need_two_runs,不是空 diffs) */
export interface AlertsResult { symbol: string; base: string; next: string; diffs: AlertDiff[] }

/** GET /runs/:id/compare 的一次运行的过程指标 */
export interface RunMetrics {
  run_id: string;
  status: string | null;
  started_at: string | null;
  finished_at: string | null;
  /** 跑这次研究的 Agent:来源名、CLI 自报的版本、模型(本机订阅 CLI 多半不回报模型) */
  engine: { provider: string | null; version: string | null; model: string | null };
  /** 取数范围(全量 / 核心):范围不同,证据数量不能直接比 */
  endpoint_scope: string | null;
  /** 开始到结束的总用时(含取数) */
  duration_s: number | null;
  /** Agent 自己干活的时间(各阶段每一轮相加) */
  agent_s: number | null;
  /** 资料齐全的阶段(状态 complete:必需的数据和计算都在)/ 这次要跑的阶段(清单里的执行范围,中途停下时没跑到的也算)。
   *  其余是资料不完整、跳过、失败或没跑到 */
  stages: { complete: number; total: number } | null;
  /** 第一次交上来就过了校验的阶段 / 跑过校验的阶段 */
  first_pass: { passed: number; total: number } | null;
  /** 报告里**引了证据或计算编号的那些行**上的数字:对得上的 / 核对了的(没引编号的行不核对,不进分母) */
  numbers: { exact: number; total: number } | null;
  /** 取到的证据条数 / 各阶段实际引用的(去重、且确实存在的) */
  evidence: { fetched: number | null; cited: number | null };
  /** 各阶段引用的计算 / 本次全部计算 */
  calcs: { cited: number | null; total: number | null };
  /** 各阶段自己写出的缺口条数 */
  gaps: number | null;
  /** 跨来源对不上的证据 */
  conflicts: number | null;
  /** 产出红线命中 */
  gate_hits: number | null;
  /** 收尾时被拦回去补做的次数 */
  stop_blocks: number | null;
  /** 取数脚本:成功 / 只取到一部分 / 失败(含超时、出错) */
  fetch: { ok: number; partial: number; failed: number } | null;
}

/** GET /runs/:id/compare:同一对象几次研究的过程指标并排 */
export interface RunCompareResult { run_id: string; runs: RunMetrics[]; omitted: number }
