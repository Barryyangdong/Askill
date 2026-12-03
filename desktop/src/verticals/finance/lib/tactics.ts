/**
 * 战法（研究 → 模式研究 → 战法）的类型与取数。
 *
 * 形状以 `backtest/tactics/CONTRACT.md` 为准：指标目录、战法 AST、回测报告都由 Python 给出，
 * 这里只描述形状，不再算一遍。规则文字也用 Python 渲染好的，不在界面上另拼一套。
 * 战法和回测结果是规则与模拟统计，不是用户的真实成交：不进台账，也不登记进 AI 的页面上下文。
 */
import { callBackend } from "./backend";

// ------------------------------------------------------------------ 指标目录

export type IndicatorLayer = "market" | "theme" | "stock";
export type IndicatorType = "number" | "bool" | "enum" | "text";
export type TacticOp = ">=" | "<=" | ">" | "<" | "between" | "is" | "in" | "not_in";

export interface Indicator {
  id: string;
  label: string;
  layer: IndicatorLayer;
  type: IndicatorType;
  unit: string;
  ops: TacticOp[];
  offsets: boolean;
  param: { name: string; label: string; min: number; max: number; default: number } | null;
  group: "daily" | "prev" | "lb" | "pool";
  data_start: string;
  approx: boolean;
  source: string;
  note: string;
  rankable: boolean;
  values?: { value: string; label: string }[];
  /** 本机实际从哪天起有数；null = 本机完全没有 */
  effective_start: string | null;
  available: boolean;
}

// ------------------------------------------------------------------ 战法 AST

export type ConditionValue = number | boolean | string | [number, number] | string[];

export interface Condition {
  ind: string;
  op: TacticOp;
  value: ConditionValue;
  offset?: 0 | -1 | -2;
  param?: number;
}

export interface ConditionGroup { mode: "all" | "any"; items: Condition[] }

export type ExitRule =
  | { type: "board_break"; when: "same_day" | "observe" }
  | { type: "stop_loss"; pct: number }
  | { type: "take_profit"; pct: number }
  | { type: "trailing"; pct: number }
  | { type: "limit_broken" };
export type ExitType = ExitRule["type"];

export interface TacticAst {
  name: string;
  scope: "stock" | "theme";
  pool_exclude: Condition[];
  timing: ConditionGroup;
  theme: ConditionGroup;
  stock: ConditionGroup;
  rank: { by: string; param?: number; dir: "desc" | "asc"; top: number; skip_prev_selected: boolean };
  fill: { at: "open" | "close"; skip_limit_open: boolean; defer_days: number };
  exits: ExitRule[];
  hold_days: number[];
  default_hold: number;
  expire_at: "open" | "close";
  defer_on_limit_down: boolean;
}

export interface TacticError { path: string; message: string }
export interface RuleLine { section: string; text: string }

// ------------------------------------------------------------------ 回测设置与报告

export type RunRange = { months: 3 | 6 | 12 | 24 } | { start: string; end: string };

export interface RunSettings {
  range: RunRange;
  commission_bps: number;
  slippage_pct: number;
  oos_ratio: number;
  ex_right?: "adjust" | "drop";
}

export const DEFAULT_RUN_SETTINGS: RunSettings = { range: { months: 3 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 };

/** 统计块：`stats`、`tiers[].stats`、`split.*.stats` 同一形状。样本少于 20 笔时均值类是 null */
export interface TacticStats {
  n: number;
  win_rate: number | null;
  profit_loss_ratio: number | null;
  avg_return: number | null;
  avg_return_ci90: [number, number] | null;
  median_return: number | null;
  avg_excess: number | null;
  max_gain: number | null;
  max_loss: number | null;
  max_consecutive_losses: number | null;
  covered_days: number | null;
  total_days: number | null;
  low_sample: boolean;
  low_sample_reason: string | null;
}

export type SampleStatus = "counted" | "holding" | "ex_right" | "halted" | "limit_open" | "no_buy_data";

export interface TacticSampleTier {
  status: string;
  sell_date: string | null;
  sell_price: number | null;
  exit_reason: string | null;
  return_pct: number | null;
  excess_pct: number | null;
  holding: boolean;
  float_return_pct: number | null;
}

export interface TacticSample {
  event_date: string;
  code: string;
  name: string;
  status: SampleStatus;
  status_label: string;
  buy_date: string | null;
  buy_price: number | null;
  sell_date: string | null;
  sell_price: number | null;
  exit_reason: string | null;
  return_pct: number | null;
  excess_pct: number | null;
  holding: boolean;
  float_return_pct: number | null;
  tiers?: Record<string, TacticSampleTier>;
}

export interface FunnelItem { id: string; label: string; count: number }

export interface TacticFunnel {
  selected: number;
  items: FunnelItem[];
  sum: number;
  sum_matches: boolean;
  passed_before_rank: number;
  missing_by_condition: { condition: string; count: number }[];
  missing_examples: { event_date: string; code: string; name: string; conditions: string[] }[];
  timing_blocked_days: number;
  timing_missing_days: number;
  note: string;
}

export interface SplitSide { start: string | null; end: string | null; trading_days: number; stats: TacticStats }

export interface TacticReport {
  header: {
    ran_at: string;
    data_as_of: string;
    range: { requested_start: string; requested_end: string; start: string; end: string };
    trading_days: number;
    panel: { first: string; last: string; days: number };
    missing_dates: { date: string; reason: string }[];
    no_package_weekdays?: { count: number; dates: string[]; note: string };
    pool_snapshot_days?: { count: number; first: string | null; note: string };
    costs: { commission_bps: number; slippage_pct: number; ex_right: string; note: string };
    notes: string[];
  };
  tactic: TacticAst;
  rules_text: string[];
  rules: RuleLine[];
  default_hold: number;
  stats: TacticStats;
  tiers: { hold_days: number; stats: TacticStats; holding: number; ex_right_dropped: number }[];
  distribution: { lo: number | null; hi: number | null; label: string; count: number }[];
  monthly: { month: string; n: number; avg_return: number | null; win_rate: number | null; low_sample: boolean }[];
  split: { ratio: number; split_date: string | null; in_sample: SplitSide; out_of_sample: SplitSide; note: string } | null;
  funnel: TacticFunnel;
  samples: TacticSample[];
  event_days: number;
  rejected_conditions: {
    where: string; indicator: string; condition: string; data_start: string | null;
    affected_days: number; total_days: number; reason: string; handling: string;
  }[];
  disclosures: string[];
}

// ------------------------------------------------------------------ 服务端视图（orchestrator/src/finance/tactics.ts）

export type RunOwner = { kind: "tactic"; id: string; version: number } | { kind: "preset"; id: string; version: null };
export type RunStatus = "running" | "done" | "refused" | "failed";

/** 一次回测的摘要：战法库和历史回测列表用，不带样本明细 */
export interface RunSummary {
  run_id: string;
  owner: RunOwner;
  /** 回测时的战法名 */
  name: string;
  status: RunStatus;
  started_at: string;
  finished_at: string | null;
  settings: RunSettings;
  /** 默认持有档的统计；没跑完、被拒绝或失败时是 null */
  stats: TacticStats | null;
  default_hold: number | null;
  range: { start: string; end: string } | null;
  trading_days: number | null;
  data_as_of: string | null;
  /** 规则不成立（面板是空的、区间在未来……）：原样显示 reason 和 remedy */
  refused: { reason: string; remedy: string } | null;
  /** 真出错了 */
  error: string | null;
}

/** 一次回测的完整记录：`run_get` 返回 */
export interface RunRecord extends RunSummary {
  tactic: TacticAst;
  rules_text: string[];
  report: TacticReport | null;
  /** 同一条战法（或预设）上一次跑完的回测，用来「对比上一次」；没有就是 null */
  previous: RunSummary | null;
}

export interface TacticVersion {
  version: number;
  created_at: string;
  name: string;
  tactic: TacticAst;
  rules_text: string[];
  rules: RuleLine[];
}

export interface MyTactic {
  id: string;
  enabled: boolean;
  from_preset: string | null;
  /** 最新版本号 */
  version: number;
  name: string;
  versions: TacticVersion[];
  /** 最近一次回测（任意版本）；没回测过是 null */
  last_run: RunSummary | null;
  run_count: number;
}

export interface PresetTactic {
  id: string;
  note: string;
  description: string;
  tactic: TacticAst;
  valid: boolean;
  rules_text: string[];
  last_run: RunSummary | null;
  run_count: number;
}

export interface PanelStatus {
  empty: boolean;
  first: string | null;
  last: string | null;
  days: number;
  no_package: string[];
  failed: Record<string, string>;
  gaps: string[];
  pool_days: string[];
  columns: Record<string, { start: string | null; source: string; note: string; days?: number }>;
  built_at: string | null;
  source_first_day: string;
  note: string;
  /** 本机是否正在补面板（页面点的或收盘后的定时任务） */
  updating: boolean;
  /** 上一次补面板没成功的原因 */
  update_error: string | null;
  update_last_at: string | null;
}

export interface TacticsView {
  indicators: Indicator[];
  not_in_phase1: { name?: string; reason?: string; [k: string]: unknown }[];
  presets: PresetTactic[];
  presets_note: string;
  tactics: MyTactic[];
  /** Python 没跑起来时是 null，原因在 errors */
  panel: PanelStatus | null;
  /** 正在跑的回测 */
  running: { run_id: string; owner: RunOwner; started_at: string }[];
  /** 这次没读到的部分及原因（指标目录、预设、面板状态） */
  errors: string[];
}

export type SaveResult =
  | { ok: true; id: string; version: number; view: TacticsView }
  | { ok: false; errors: TacticError[] };

const post = <T>(body: Record<string, unknown>, signal?: AbortSignal) =>
  callBackend<T>("/view/tactics", { method: "POST", body: JSON.stringify(body), signal });

export const tacticsApi = {
  view: (signal?: AbortSignal) => callBackend<TacticsView>("/view/tactics", { signal }),
  /** 新建（不带 id，base_version 传 0）或保存为新版本（带 id 和读到的最新版本号） */
  save: (req: { id?: string; base_version: number; tactic: TacticAst }) => post<SaveResult>({ action: "save", ...req }),
  remove: (id: string) => post<{ ok: true; view: TacticsView }>({ action: "delete", id }),
  reorder: (ids: string[]) => post<{ ok: true; view: TacticsView }>({ action: "reorder", ids }),
  toggle: (id: string, enabled: boolean) => post<{ ok: true; view: TacticsView }>({ action: "toggle", id, enabled }),
  clonePreset: (preset: string) => post<{ ok: true; id: string; version: number; view: TacticsView }>({ action: "clone_preset", preset }),
  /** 开始回测：立即返回 run_id，结果用 runGet 轮询 */
  run: (target: { tactic_id: string; version?: number } | { preset: string }, settings: RunSettings) =>
    post<{ run_id: string; status: RunStatus }>({ action: "run", ...target, settings }),
  runGet: (runId: string, signal?: AbortSignal) => post<RunRecord>({ action: "run_get", run_id: runId }, signal),
  runs: (target: { tactic_id: string } | { preset: string }, signal?: AbortSignal) => post<{ runs: RunSummary[] }>({ action: "runs", ...target }, signal),
  panelUpdate: () => post<{ ok: true; view: TacticsView }>({ action: "panel_update" }),
};

// ------------------------------------------------------------------ 展示用的小函数

/** 样本少于这么多笔，均值类读数不显示（与 Python 的 low_sample 同一个数） */
export const LOW_SAMPLE_N = 20;

export const RANGE_MONTHS = [3, 6, 12, 24] as const;

export function rangeLabel(range: RunRange): string {
  return "months" in range ? `近 ${range.months} 个月` : `${range.start} 至 ${range.end}`;
}

/** 战法库一行里的回测摘要：没回测过、在跑、没跑成、样本少，各有各的写法，不写成 0 */
export function runBrief(run: RunSummary | null): { text: string; winRate: number | null; ratio: number | null; lowSample: boolean; tone: "none" | "ok" | "warn" | "busy" } {
  if (!run) return { text: "未回测", winRate: null, ratio: null, lowSample: false, tone: "none" };
  if (run.status === "running") return { text: "回测中", winRate: null, ratio: null, lowSample: false, tone: "busy" };
  if (run.status === "refused") return { text: "上次没跑成", winRate: null, ratio: null, lowSample: false, tone: "warn" };
  if (run.status === "failed") return { text: "上次出错", winRate: null, ratio: null, lowSample: false, tone: "warn" };
  const s = run.stats;
  if (!s || s.n === 0) return { text: "没有样本", winRate: null, ratio: null, lowSample: false, tone: "warn" };
  return { text: "", winRate: s.win_rate, ratio: s.profit_loss_ratio, lowSample: s.n < LOW_SAMPLE_N, tone: "ok" };
}

export function fmtPct(v: number | null | undefined, digits = 2, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${signed && v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

export function fmtNum(v: number | null | undefined, digits = 2): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(digits);
}

/** ISO 时间 → 「12-03 19:02」（按本机时区） */
export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 涨红跌绿的文字色；0 和缺失不上色 */
export function toneOf(v: number | null | undefined): string {
  return v === null || v === undefined || v === 0 ? "text-1" : v > 0 ? "text-up" : "text-down";
}
