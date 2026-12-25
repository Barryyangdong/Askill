/**
 * 战法（模式 → 战法库 / 我的模式）的类型与取数。
 *
 * 形状以 `backtest/tactics/CONTRACT.md` 为准：指标目录、战法 AST、回测报告都由 Python 给出，
 * 这里只描述形状，不再算一遍。规则文字也用 Python 渲染好的，不在界面上另拼一套。
 * 战法和回测结果是规则与模拟统计，不是用户的真实成交：不进台账，也不登记进 AI 的页面上下文。
 */
import { callBackend } from "./backend";
import type { PathStats, ReturnPath } from "../tactics/returnPath";
import { currentWording } from "./tacticWording";

// ------------------------------------------------------------------ 指标目录

/** 战法四层条件各自对应的指标层；intraday（个股盘中）只能放进盘中买点组 */
export type IndicatorLayer = "market" | "theme" | "stock" | "intraday";
/** 目录一共六层：holding（持仓）只能放进战法的自定义卖出条件和模式里「卖出满足条件的持仓」的风控；account（账户）只能放进模式的风控规则 */
export type CatalogLayer = IndicatorLayer | "account" | "holding";
/** 数据分组，决定本机从哪天起有数（契约第 1 节） */
export type IndicatorGroup = "daily" | "prev" | "lb" | "pool" | "cap" | "lhb" | "seat" | "minute" | "seal" | "theme" | "theme_any" | "roll" | "algo" | "sim" | "live" | "val" | "watch" | "index";
export type IndicatorType = "number" | "bool" | "enum" | "text";
export type TacticOp = ">=" | "<=" | ">" | "<" | "between" | "is" | "in" | "not_in";

export interface Indicator {
  id: string;
  label: string;
  layer: CatalogLayer;
  type: IndicatorType;
  unit: string;
  ops: TacticOp[];
  offsets: boolean;
  param: { name: string; label: string; min: number; max: number; default: number } | null;
  /** 数据分组：sim = 模式的模拟账户逐日记账算出来的；live = 没有历史来源，回测里恒为缺数据 */
  group: IndicatorGroup;
  data_start: string | null;
  /** 近似口径，原因在 note 里 */
  approx: boolean;
  /** 自定算法：我们自己定的确定性公式，不是行情源直接给的数。老目录里没有这个字段 */
  algo?: boolean;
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
  /** watch = 断板后观察：之后 days 个交易日内重新涨停就取消，否则在第 days 天收盘卖 */
  | { type: "board_break"; when: "same_day" | "observe" | "watch"; days?: number }
  | { type: "stop_loss"; pct: number }
  | { type: "take_profit"; pct: number }
  | { type: "trailing"; pct: number }
  | { type: "limit_broken" }
  /** 跌破分时均价：after（HHMM）起某一分钟收盘价低于分时均价 pct%，按下一分钟开盘价卖 */
  | { type: "below_vwap"; pct: number; after: number }
  /** 题材退潮：入选时的主题材退出龙头池，或天梯等级一天降 drop 级以上 */
  | { type: "theme_fade"; drop: number; when: "same_day" | "observe" }
  /** 自定义卖出条件：持仓层、个股盘后层、大盘层指标，每天收盘后判 */
  | { type: "custom"; mode: "all" | "any"; items: Condition[]; when: "same_day" | "observe" };
export type ExitType = ExitRule["type"];

/** 盘中买点组：组内要同一分钟全部满足；只能用盘中层指标 */
export interface BuyGroup { name?: string; items: Condition[] }
/** 一键套用的买点组模板（示例参数，非推荐） */
export interface BuyGroupTemplate { id: string; name: string; note: string; description: string; group: BuyGroup; valid: boolean; text: string }

export interface TacticAst {
  name: string;
  scope: "stock" | "theme";
  pool_exclude: Condition[];
  timing: ConditionGroup;
  theme: ConditionGroup;
  stock: ConditionGroup;
  rank: { by: string; limit_tiers?: boolean; param?: number; dir: "desc" | "asc"; top: number; dedupe?: "passed" | "ranked" | "none"; skip_prev_selected: boolean };
  /** 盘中买点组，最多 5 组，任一组满足即买。老版本的战法里没有这个字段 */
  buy_groups?: BuyGroup[];
  /** intraday = T+1 盘中按买点组买（触发后下一分钟的开盘价）；填了买点组时一律是它 */
  fill: { at: "open" | "close" | "intraday"; skip_limit_open: boolean; defer_days: number };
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
  execution?: "strict" | "explore";
  range: RunRange;
  commission_bps: number;
  slippage_pct: number;
  oos_ratio: number;
  ex_right?: "adjust" | "drop";
}

/** 战法回测的默认设置。区间和战法清单上的系统回测一样是近 12 个月：自己跑出来的数能和清单上的对上 */
export const DEFAULT_RUN_SETTINGS: RunSettings = { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3 };

/** 统计块：`stats`、`tiers[].stats`、`split.*.stats` 同一形状。样本少于 20 笔时均值类是 null */
export interface TacticStats extends PathStats {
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
  /** 盈亏比是 null 的原因（没有亏损的样本、没有盈利的样本、样本不足……）；有值时是 null。老报告里没有这个字段 */
  profit_loss_ratio_reason?: string | null;
}

export type SampleStatus = "counted" | "holding" | "ex_right" | "halted" | "limit_open" | "no_buy_data" | "no_minute" | "no_trigger";

export interface TacticSampleTier {
  /** 这一档自己的状态：done 已了结 / holding 还在持有 / ex_right 持有期跨除权且无法复权，剔除（exit_reason 写的是剔除原因） */
  status: "done" | "holding" | "ex_right";
  sell_date: string | null;
  sell_price: number | null;
  exit_reason: string | null;
  return_pct: number | null;
  excess_pct: number | null;
  holding: boolean;
  float_return_pct: number | null;
}

export interface LeaderHistory { theme: string; date: string; days_ago: number; snapshot: string }
export interface TacticSample {
  leader_history?: LeaderHistory | null;
  rank?: number | null;
  signal_time?: number | null;
  sell_time?: number | null;
  sell_at?: "open" | "close" | null;
  ambiguous?: boolean;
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
  /** 盘中买点成交的时刻（HHMM，932 = 09:32）；开盘、收盘买的没有 */
  buy_time?: number | null;
  /** 触发的是第几个买点组（从 0 数） */
  buy_group?: number | null;
  /** 入选当天的主题材 */
  theme?: string | null;
  /** 服务端给这一页补上的显示文字：「09:32」「第 2 组「均价线上放量走强」」、题材 */
  buy_time_text?: string | null;
  buy_group_text?: string | null;
  theme_text?: string | null;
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
/** 交易日太少、切不出前后两段时：两段都是空的，只有一句说明 */
export interface SplitNone { ratio: number; split_date: null; in_sample: null; out_of_sample: null; note: string }

export interface TacticAudit {
  controls?: { label: string; n: number; paired_pct: number|null; control_pct: number|null; diff_pct: number|null; note: string }[];
  version: number;
  execution: "strict" | "explore";
  rules_hash: string;
  snapshot_id: string;
  rank_missing: number;
  stock_count: number;
  day_equal_pct: number | null;
  without_best_day_pct: number | null;
  without_best_stock_pct: number | null;
  tail5_pct: number | null;
  fill_pct: number | null;
  ambiguous: number;
  ci_note: string;
  stress: { label: string; avg_pct: number | null; n: number }[];
  windows: { start: string; end: string; n: number; days: number; avg_pct: number | null; win_pct: number | null }[];
  cross_boundary: number;
}

export interface TacticReport {
  nav?: ReturnPath;
  audit?: TacticAudit;
  header: {
    provenance?: {snapshot: string; engine: string; signature: string; execution: string; rule: string};
    ran_at: string;
    data_as_of: string;
    range: { requested_start: string; requested_end: string; start: string; end: string };
    trading_days: number;
    /** first / last / days 是回测能用的那一段；files、pending、updating 与面板状态同义（回补进行中时用来提示数据还在补） */
    panel: { first: string | null; last: string | null; days: number; files?: PanelSpan | null; pending?: PanelPending | null; updating?: PanelUpdating | null };
    missing_dates: { date: string; reason: string }[];
    no_package_weekdays?: { count: number; dates: string[]; note: string };
    pool_snapshot_days?: { count: number; first: string | null; note: string };
    costs: { commission_bps: number; slippage_pct: number; ex_right: string; note: string; capital?: number };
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
  split: { ratio: number; split_date: string; in_sample: SplitSide; out_of_sample: SplitSide; note: string } | SplitNone | null;
  funnel: TacticFunnel;
  samples: TacticSample[];
  /** 这次回测用没用分钟线、有多少持仓·日缺分钟线；没用到分钟线是 null，老报告没有这个字段 */
  minute?: { used: boolean; missing_hold_days: number; note: string } | null;
  event_days: number;
  rejected_conditions: {
    where: string; indicator: string; condition: string; data_start: string | null;
    affected_days: number; total_days: number; reason: string; handling: string;
  }[];
  disclosures: string[];
}

// ------------------------------------------------------------------ 模式（契约第 7、8 节；服务端在 orchestrator/src/finance/tactic_modes.ts）
// 全部是程序按用户规则算的模拟数据：和真实成交、持仓分开，不进台账，也不登记进 AI 的页面上下文。

/** 模式里的一条战法指到哪：我的战法的某个版本，或一条预设 */
export type StrategyRef = { kind: "tactic"; id: string; version: number } | { kind: "preset"; id: string };
export interface ModeGate { mode: "always" | "all" | "any"; items: Condition[] }
export interface ModeStrategy {
  ref: StrategyRef;
  enabled: boolean;
  /** 这条战法每天最多出几只候选；auto = 战法自己的「每天取前几只」 */
  pick_cap: "auto" | number;
  /** 每只仓位（总资产的十分之一，2 = 20%）；equal = 当天仓位上限 ÷ 最多持有只数 */
  lot: "equal" | number;
  gate: ModeGate;
  /** 预留仓位（十分之一） */
  reserve: number;
}
export interface ModeTier { weight: number; conditions: Condition[] }
/** sell_matched = 只卖满足持仓条件的那几只（只用于收盘后判的规则） */
export type RiskAction = "no_new" | "clear_all" | "reduce_to" | "sell_matched";
/** when = intraday：每天在 at（HHMM，0931–1455）那一刻按当时的价格估算账户读数，当场执行 */
export interface ModeRisk { when: "close" | "intraday"; at?: number; conditions: Condition[]; action: RiskAction; value?: number | null }

/** 开仓判定里的一个分项：lo 是 0 分的读数、hi 是 100 分的读数（lo > hi 表示越小越好） */
export interface GateItem { ind: string; lo: number; hi: number; weight: number }
export interface GateCriterion { ind: string; op: TacticOp; value: ConditionValue }
/** 开仓判定配置（契约第 9 节）：只写要改的部分，其余用默认值 */
export interface OpenGateConfig {
  emotion?: { items?: GateItem[]; tiers?: number[] };
  long_short?: { criteria?: GateCriterion[]; long_min?: number; short_max?: number };
  score?: { items?: GateItem[] };
  rules?: GateCriterion[];
  risk?: { low_min: number; high_max: number };
  /** 高风险时下一个交易日不开新仓（只在模式回测和账本里生效） */
  enforce?: boolean;
}
export interface GateScoreItem { ind: string; label: string; unit?: string; raw: number | boolean | string | null; zero_at: number; full_at: number; weight: number; score: number | null; missing: boolean }
/** 某一天收盘后的开仓读数：把已经发生的读数按固定公式折成分数和档位，不是买卖建议 */
export interface OpenGateReading {
  date?: string | null; session: string; session_label?: string;
  emotion: { index: number | null; tier: string | null; tier_label: string | null; tiers: number[]; tier_labels: string[]; items: GateScoreItem[] };
  long_short: { verdict: string | null; label: string | null; met: number; unknown: number; total: number; long_min: number; short_max: number; criteria: { ind: string; text: string; unit?: string; raw: number | boolean | string | null; met: boolean | null }[] };
  score: { value: number | null; items: GateScoreItem[] };
  rules: { ind: string; text: string; unit?: string; raw: number | boolean | string | null; hit: boolean | null }[];
  blocked: boolean; blocked_text: string | null;
  risk: "low" | "mid" | "high" | null; risk_label: string | null;
  statement: string;
}
/** 模式。仓位字段（lot、reserve、weight、default_tier、max_per_stock、减仓到的 value）以总资产的十分之一为单位，页面显示成百分比 */
export interface ModeSpec {
  name: string;
  strategies: ModeStrategy[];
  tiers: ModeTier[];
  default_tier: number;
  max_holdings: number;
  max_per_stock: number;
  max_turnover_pct?: number | null;
  max_per_theme: number | null;
  pick_cap: number;
  take_order: "by_order" | "round_robin";
  risk: ModeRisk[];
  /** 开仓判定；null 或没有 = 不配 */
  open_gate?: OpenGateConfig | null;
}

export interface ModeVersion { version: number; created_at: string; name: string; spec: ModeSpec; rules_text: string[]; rules: RuleLine[] }

export type RefState = "ok" | "stale" | "disabled" | "deleted" | "missing_version" | "invalid";
/** 模式里每条战法现在的情况 */
export interface ModeRefInfo {
  index: number; kind: "tactic" | "preset"; id: string; version: number | null; name: string;
  experimental?: boolean;
  /** 战法库里最新到第几版 */
  latest_version: number | null;
  /** stale = 战法已有更新的版本；disabled = 战法库里停用了；deleted = 战法删了；invalid = 这个版本的规则要改了才能用 */
  state: RefState;
  /** 模式里这一条有没有启用 */
  enabled: boolean;
  /** 战法删了、但还在回收区（恢复它，这一条就又能用） */
  in_trash?: boolean;
  /** invalid 时：规则要改哪里；fixed = 战法库里已经有改好的新版本 */
  problem?: string; fixed?: boolean;
}

export interface ModeRunSettings extends RunSettings { capital: number; contrast?:string }
export const DEFAULT_MODE_RUN_SETTINGS: ModeRunSettings = { range: { months: 12 }, commission_bps: 2.5, slippage_pct: 0.1, oos_ratio: 0.3, capital: 200000 };

export interface ModeStats extends TacticStats { holding?: number; holding_float_pnl?: number | null; holding_float_pct?: number | null }

export interface ModeRunSummary {
  run_id: string; mode_id: string; mode_version: number; name: string; status: RunStatus; started_at: string; finished_at: string | null;
  settings: ModeRunSettings;
  stats: ModeStats | null;
  capital: {
    initial: number | null; final: number | null; total_return_pct: number | null; max_drawdown_pct: number | null;
    /** 现金分红合计、区间之后接着记到哪天、记到那天的总盈亏；老记录没有 */
    dividends?: number | null; tracked_through?: string | null; tracked_pnl?: number | null; tracked_days?: number | null;
  } | null;
  range: { start: string; end: string } | null; trading_days: number | null; data_as_of: string | null;
  refused: { reason: string; remedy: string } | null; error: string | null;
  /** 这次回测时库里的情况（某条战法停用了没参与……） */
  notes: string[];
}

export interface ModeDrawdown {
  pct: number | null; amount: number | null; peak_date: string | null; trough_date: string | null; recovered_date: string | null;
  peak_equity: number | null; trough_equity: number | null; note: string | null;
}
export interface ModeCurvePoint {
  date: string; equity: number; cash: number; market_value: number; position_pct: number; holdings: number; day_pnl: number;
  day_return_pct: number; drawdown_pct: number; cap: number; no_new: boolean; buys: number; sells: number;
  /** 当天记进现金的分红（元） */
  dividends?: number;
}
/** 一笔现金分红或送转：记在除权日 */
export interface DividendEntry { date?: string; code: string; name?: string; cash: number; bonus_shares?: number; per10_cash?: number; per10_shares?: number; shares_after?: number }
/** 区间最后一天之后接着记的那一段：已经选出的候选和没卖掉的持仓记到卖出或面板最后一天 */
export interface ModeTracked { through: string | null; days: number; final: number | null; pnl: number | null; total_return_pct: number | null; still_holding: number; curve?: { date: string; equity: number }[]; note?: string }
export interface ModeStrategyRow {
  index: number; name: string; label: string; id: string | null; version: number | null;
  n: number; win_rate: number | null; profit_loss_ratio: number | null; avg_return: number | null; stats: TacticStats;
  selected: number; top_ranked: number; bought: number; holding: number; duplicates_removed: number; pnl: number | null;
  timing_blocked_days: number; rejected_conditions: TacticReport["rejected_conditions"];
}
export interface ModeSample {
  rank_tier?:string; rank_by?:string; rank_top?:number; leader_history?:LeaderHistory | null;
  buy_at?:string; sell_at?:string; available_budget?:number; minimum_cost?:number; constraint?:string; reserved_other?:number;
  occupied?:{name:string;code:string;strategy:number;buy_date:string|null}[];
  budget?:number; capacity_limited?:boolean; slots_before?:number; cash_before?:number; decision_day?:string;
  difference_day?:string; alternate?:{buy_at?:string;sell_at?:string;buy_price?:number|null;sell_price?:number|null;status_label:string;buy_date:string|null;shares:number|null;amount:number|null;sell_date:string|null;pnl:number|null};
  event_date: string; code: string; name: string;
  /** 模式里第几条战法（从 0 数） */
  strategy: number; strategy_name: string; strategy_id: string | null; strategy_version: number | null;
  /** 去向：样本去向里 gate_off 起的那些 id */
  status: string; status_label: string;
  rank_in_strategy: number | null; rank_value: number | null; themes: string[] | null;
  buy_date: string | null; buy_price: number | null; shares: number | null; amount: number | null; position_pct: number | null;
  sell_date: string | null; sell_price: number | null; exit_reason: string | null; return_pct: number | null; excess_pct: number | null;
  pnl: number | null; holding: boolean; hold_days: number | null;
  float_pnl?: number | null; float_return_pct?: number | null; float_as_of?: string | null;
  /** 盘中买点成交的时刻（HHMM）、触发的第几个买点组（从 0 数）、买卖佣金、实际卖出股数、持有期现金分红 */
  buy_time?: number | null; buy_group?: number | null; buy_commission?: number | null; sell_commission?: number | null; shares_sold?: number | null; dividends?: number | null;
  /** 服务端给这一页补上的显示文字 */
  buy_time_text?: string | null; buy_group_text?: string | null; theme_text?: string | null;
}
export interface ModeSplitSide extends SplitSide { equity_return_pct: number | null }

/** 报告里补完默认值的模式：战法已换成完整规则（Python 给的原样，只取页面要用的几项） */
export interface ResolvedMode {
  strategies?: { tactic?: Partial<TacticAst> | null; [k: string]: unknown }[];
  risk?: ModeRisk[];
  open_gate?: OpenGateConfig | null;
  [k: string]: unknown;
}
export interface ModeStress {
  gross: number; fees: number; avg_invested: number | null; underwater: number;
  limit: number | null; assumed_limit: number; limited: number; measured: number; filled: number; max_ratio: number | null;
  scale: { multiple: number; over: number }[];
  slippage: { bps: number; drag: number; return_pct: number }[];
}

export interface ModeReport {
  attribution?: {closed_wins:number; gross_profit:number; top_wins:{code:string;name:string;sell_date:string;pnl:number;strategy?:number;strategy_name?:string}[]};
  rank_cut_summary?: {total:number;shown:number;limit:number};
  contrast?:{drawdown?:number;path?:number[];base_buys?:number;buys?:number;axis:string;label:string;changed:number;total:number;final:number;first:ModeSample|null;through:string};
  execution_stress?: ModeStress;
  header: TacticReport["header"];
  mode: ResolvedMode;
  rules_text: string[];
  rules: RuleLine[];
  stats: ModeStats;
  capital: {
    initial: number; final: number; total_return_pct: number; pnl: number; realized_pnl: number; float_pnl: number; pnl_matches: boolean;
    max_drawdown: ModeDrawdown; flat_days: number; flat_days_pct: number; note: string;
    /** 现金分红合计（已经在现金里）和逐笔明细；老报告没有 */
    dividends?: number; dividend_log?: DividendEntry[];
    /** 已了结盈亏、浮动盈亏和样本是记到 tracked.through 的；期末资金、累计收益、回撤、资金曲线只算区间内 */
    tracked?: ModeTracked | null;
  };
  position_impact: {
    slot_full: number; crowded: number; no_quota: number; no_open: number; theme_full: number; already_held: number;
    flat_days_pct: number; risk_triggered: number; theme_limit_days: number; theme_note: string; note: string;
  };
  curve: ModeCurvePoint[];
  monthly_equity: { month: string; end_equity: number; pnl: number; return_pct: number }[];
  monthly: TacticReport["monthly"];
  strategies: ModeStrategyRow[];
  distribution: TacticReport["distribution"];
  split: { cross_boundary?: number; ratio: number; split_date: string; in_sample: ModeSplitSide; out_of_sample: ModeSplitSide; note: string } | SplitNone | null;
  funnel: { selected: number; items: FunnelItem[]; sum: number; sum_matches: boolean; passed_before_rank: number; note: string };
  samples: ModeSample[];
  risk_log: { date: string; rule: number; action: RiskAction | "unverified"; sell: string[]; when?: "close" | "intraday"; at?: number | null }[];
  event_days: number;
  condition_missing_days: { tier: number; gate: number; risk: number; note: string };
  statement: string;
  disclosures: string[];
}

export interface ModeRunRecord extends ModeRunSummary {
  rules_text: string[];
  report: ModeReport | null;
  /** 同一个模式上一次跑完的回测，用来「对比上一次」 */
  previous: ModeRunSummary | null;
  /** 各战法拆分那一行能跳到哪份战法报告；那条战法没回测过时 run_id 是 null */
  links: { index: number; kind: "tactic" | "preset"; id: string; run_id: string | null }[];
  /** 这次取的时候没带样本明细（明细分页另取：modeRunSamples） */
  samples_omitted: boolean;
  /** 样本明细一共多少条；老服务端没有这个字段 */
  samples_total?: number;
  /** 上一次那份报告里逐表对比要用的几块；上一次的报告文件读不到时是 null */
  previous_report?: ModePreviousReport | null;
}

/** 上一次模式报告里用来对比的块（不带样本和资金曲线） */
export interface ModePreviousReport {
  stats: ModeStats | null;
  capital: Partial<Omit<ModeReport["capital"], "note" | "pnl_matches" | "dividend_log" | "tracked">> & { tracked?: Omit<ModeTracked, "curve" | "note"> | null } | null;
  position_impact: Partial<ModeReport["position_impact"]> | null;
  monthly_equity: ModeReport["monthly_equity"];
  monthly: TacticReport["monthly"];
  strategies: Pick<ModeStrategyRow, "index" | "name" | "id" | "version" | "n" | "win_rate" | "profit_loss_ratio" | "avg_return" | "stats" | "selected" | "top_ranked" | "bought" | "holding" | "pnl">[];
  split: ModeReport["split"];
  funnel: { selected: number; items: FunnelItem[] } | null;
}

/** 上一次战法报告里用来对比的块（不带样本） */
export interface TacticPreviousReport {
  default_hold: number | null;
  stats: TacticStats | null;
  tiers: TacticReport["tiers"];
  monthly: TacticReport["monthly"];
  split: TacticReport["split"];
  funnel: { selected: number; items: FunnelItem[] } | null;
}

/** 样本明细的一页（服务端筛选、排序、分页） */
export interface SamplePage<T> {
  total_all: number;
  counts: { key: string; label: string; count: number }[];
  total: number; page: number; pages: number; size: number; from: number; to: number;
  rows: T[];
}
export interface SampleQuery { filter?: string; sort?: { key: string; dir: "asc" | "desc" } | null; page?: number; size?: number }
export interface CsvFile { filename: string; csv: string; rows: number }
/** 回收区的一行：删掉的战法或模式，到 purge_at 连回测记录一起清理 */
export interface TrashItem { id: string; name: string; version: number; deleted_at: string; purge_at: string; run_count: number; booking?: boolean }
export interface TacticsTrash { days: number; tactics: TrashItem[]; modes: TrashItem[] }

/** 账本摘要：设置是用户定的，其余是程序最近一次记到哪 */
export interface ModeBookSummary {
  enabled: boolean; start: string; capital: number; commission_bps: number; slippage_pct: number; enabled_at: string;
  mode_version: number | null; as_of: string | null; days: number | null;
  equity: number | null; day_pnl: number | null; total_pnl: number | null; total_pnl_pct: number | null; position_pct: number | null; holdings: number | null;
  updated_at: string | null;
  /** 上一次没记成的原因 */
  error: string | null;
  /** 该记而还没记的原因（面板还没到当天） */
  pending: string | null;
  notes: string[];
  /** 最近一次从头重算：什么时候、为什么 */
  reset: { at: string; reason: string } | null;
  /** 该从开始记账日重算而还没算成（定下要重算时记上，换成重算出来的账本才清）：读数还是重算前那本的 */
  redo_due?: { at: string; reason: string } | null;
  /** 正在记 */
  updating: boolean;
}

export interface SimHolding {
  code: string; name: string; strategy: number; strategy_name: string; strategy_id: string | null; strategy_version: number | null;
  event_date: string; buy_date: string; buy_price: number; shares: number; cost: number; last_price: number | null; last_price_date: string | null;
  market_value: number | null; float_pnl: number | null; hold_float_pct: number | null; hold_days: number | null; weight_pct: number | null; themes: string[] | null;
  /** 持仓层的另外三个读数、盘中买入的时刻、持有期收到的现金分红 */
  hold_peak_pct?: number | null; hold_drawdown_pct?: number | null; hold_no_high_days?: number | null; buy_time?: number | null; dividends?: number | null;
}
/** at：「开盘」「收盘」或「盘中 09:32」 */
export interface SimBuy { capacity_limited?: boolean; prior_amount?: number | null; budget?: number; code: string; name: string; strategy: number; strategy_name: string; event_date: string; price: number; shares: number; amount: number; position_pct: number | null; at: string; commission?: number | null; buy_time?: number | null }
export interface SimSell { code: string; name: string; strategy: number; strategy_name: string; buy_date: string; /** 行情缺口按缺口前收盘价了结的那一笔没有成交价 */ price: number | null; shares: number; amount: number; reason: string; return_pct: number | null; pnl: number | null; at: string; commission?: number | null }
export interface SimSkip { code: string; name: string; strategy: number; strategy_name: string; event_date: string; status: string; reason: string }
export interface PlanCandidate {
  capacity?: number | null;
  order: number; code: string; name: string; strategy: number; strategy_name: string; strategy_id: string | null; strategy_version: number | null;
  leader_history?:LeaderHistory | null;
  event_date: string; rank_in_strategy: number | null; rank_by: string; rank_by_label: string; rank_dir: "desc" | "asc"; rank_value: number | null; rank_text: string;
  buy_at: string; planned_amount: number; themes: string[] | null; deferred: boolean; note: string | null;
}
export interface PlanHolding {
  code: string; name: string; strategy: number; strategy_name: string; strategy_id: string | null; strategy_version: number | null;
  buy_date: string; hold_days: number | null; max_hold_days: number | null; days_left: number | null;
  /** 未来的交易日历面板里没有：按工作日推算的，页面要带「约」 */
  latest_sell_date: string | null; latest_sell_date_estimated: boolean; latest_sell_text: string;
  sell_conditions: { type: string; price: number | null; text: string }[];
  note: string | null;
}
export interface SimPlan {
  for: string; based_on: string; open: boolean; open_reason: string;
  /** 仓位上限、现在的仓位：总资产的十分之一（6 = 60%），页面显示成百分比 */
  cap_tenths: number; cap_amount: number; tier: number | null; position_tenths_now: number | null;
  free_slots: number; slots_freed_if_planned_sells_fill: number; max_holdings: number;
  risk_triggered: { rule: number; action: RiskAction | "unverified"; value?: number | null; text: string; sell: string[] }[];
  candidates: PlanCandidate[];
  screening?: { index: number; name: string; shortlist: number; taken: number; missing: number; reason: string }[];
  holdings: PlanHolding[];
  note: string;
  /** 按 based_on 那天收盘的读数判的开仓风险；enforced = 模式配了「高风险不开新仓」 */
  open_gate?: { unknown?: boolean; risk: "low" | "mid" | "high" | null; score: number | null; blocked: boolean; enforced: boolean } | null;
}
/** 某一天收盘后的账本和下一个交易日的计划（`mode_book` 的 sim） */
export interface ModeSim {
  statement: string; as_of: string; start: string; requested_start?: string; days: number; computed_at?: string;
  initial_capital: number; equity: number; cash: number; market_value: number; position_pct: number;
  day_pnl: number; day_pnl_pct: number; total_pnl: number; total_pnl_pct: number; peak_equity: number; drawdown_pct: number;
  holdings: SimHolding[]; buys_today: SimBuy[]; sells_today: SimSell[]; skipped_today: SimSkip[];
  plan: SimPlan;
  rules_text: string[]; notes: string[]; note: string;
  /** as_of 那天收盘的开仓读数；当天记进现金的分红和累计分红。老账本没有 */
  open_gate?: OpenGateReading | null;
  dividends_today?: DividendEntry[]; dividends_total?: number;
}
/** 逐日流水的一行：资金曲线的一个点，买入、卖出、没买成、分红、风控折成笔数 */
export interface BookStepRow {
  date: string; equity: number; cash: number; market_value?: number; position_pct: number; holdings: number; day_pnl: number; day_return_pct?: number; drawdown_pct?: number;
  cap: number; no_new: boolean; buys: number; sells: number; dividends: number; next_cap?: number; next_no_new?: boolean;
  skipped: number; dividend_count: number; risk: number;
  /**
   * 这一天有当时记下的流水（那天还是行情最新一天时记下的，过了当天不再改写）：
   * same = 和现在账本里这一天一样，changed = 账本重算后不一样；没有这一项 = 事后回放出来的，没有当时的记录
   */
  kept?: "same" | "changed";
}
/** 当时记下的那一行流水和现在账本里那一天的核对。一样的时候不带原件（step） */
export interface KeptStep {
  version: number; recorded_at: string; same: boolean;
  /** 记的时候的规则版本、引用的战法、资金费率和开始记账日，和现在这本一样 */
  same_rules: boolean;
  /** 记的时候的记账程序和现在一样 */
  same_engine: boolean;
  step?: BookStep;
}
/** 某一天的完整流水 */
export interface BookStep extends Omit<BookStepRow, "skipped" | "dividend_count" | "risk"> {
  buys_list: SimBuy[]; sells_list: SimSell[]; skipped_list: SimSkip[]; dividends_list: DividendEntry[];
  risk_triggered: { rule: number; action: RiskAction | "unverified"; text?: string; sell?: string[]; when?: string; at?: number | null }[];
}
export interface FrozenPlan {
  snapshot?: string; engine?: string;
  plan: SimPlan; version: number; recorded_at: string | null;
  source: "replay" | "legacy" | "latest"; matches: boolean; changed: boolean;
  /** 只在上一交易日那份上：它和选中这一天当时记下的流水出自同一套规则和记账程序，账本后来重算过也能拿这两份核对 */
  paired?: true;
}
export interface ModeBookDay {
  legacy?: boolean;
  /**
   * 盘上这本账要重算而还没算出来：它的规则版本、设置（资金、费率、开始记账日）是不是和现在不一样；
   * `redo` = 版本和设置都没变、仍要从开始记账日重算（行情更正过、引用的战法在战法库里停用或恢复了……）
   */
  outdated?: { mode_version: number; settings: boolean; redo?: true };
  original?: FrozenPlan | null;
  prior?: FrozenPlan | null;
  book: ModeBookSummary | null;
  /** 有账本的日子（从早到晚） */
  dates: string[];
  date: string | null;
  sim: ModeSim | null;
  /** 逐日流水（从早到晚，每天一行）；老服务端没有 */
  steps?: BookStepRow[];
  /** 选中那天的完整流水 */
  step?: BookStep | null;
  /** 选中那天当时记下的流水；事后回放出来的日子是 null */
  kept?: KeptStep | null;
  /** 账本起点到最近一天之间真实有行情的交易日 */
  calendar?: string[];
  /** 留着完整账本、能回看的日子 */
  full_dates?: string[];
}

/** 两本个人模拟账按共同交易日核对，不包含真实交易记录。 */
export interface BookComparedRow {
  code: string; name: string; left: string | null; right: string | null; different: boolean;
}
export interface BookComparedSide {
  version: number; asOf: string | null; start: string;
  metrics: { gain: number; drawdown: number } | null;
  source: string; reason: string | null; screening: string[];
}
export interface ModeBooksComparison {
  date: string; dates: string[]; start: string; count: number; warnings: string[];
  left: BookComparedSide; right: BookComparedSide;
  changes: { date: string; trades: number | null; candidates: number | null }[];
  comparedTrades: number; comparedPlans: number;
  prior: { note: string; rows: BookComparedRow[] | null };
  trades: BookComparedRow[] | null; candidates: BookComparedRow[] | null;
  first: { date: string; scope: string; row: BookComparedRow } | null;
}

export interface ModeView {
  example?: { key: string; description: string; settings: ModeRunSettings; prior_ids?: string[] };
  id: string;
  /** 最新版本号 */
  version: number;
  name: string;
  versions: ModeVersion[];
  /** 最新版本里每条战法现在的情况 */
  refs: ModeRefInfo[];
  /** 引用出了什么问题（战法删了、停用了、有新版本），逐条写明 */
  problems: string[];
  last_run: ModeRunSummary | null;
  run_count: number;
  running: boolean;
  /** 没启用过记账是 null */
  book: ModeBookSummary | null;
}

export type ModeSaveResult =
  | { ok: true; id: string; version: number; view: TacticsView }
  | { ok: false; errors: TacticError[] };

// ------------------------------------------------------------------ 服务端视图（orchestrator/src/finance/tactics.ts）

export type RunOwner = { kind: "tactic"; id: string; version: number } | { kind: "preset"; id: string; version: null };
/** cancelled = 用户点了取消：进程已停，没有统计和报告 */
export type RunStatus = "running" | "done" | "refused" | "failed" | "cancelled";

/** 一次回测的摘要：战法库和历史回测列表用，不带样本明细 */
export interface RunSummary {
  provenance?: TacticReport["header"]["provenance"];
  forward?: string;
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
  /** 上一次那份报告里逐表对比要用的几块；上一次的报告文件读不到时是 null。老服务端没有这个字段 */
  previous_report?: TacticPreviousReport | null;
  /** 这次取的时候没带样本明细（明细分页另取：runSamples） */
  samples_omitted?: boolean;
  samples_total?: number;
}

export interface TacticVersion {
  strict_rules_text?: string[];
  version: number;
  created_at: string;
  name: string;
  tactic: TacticAst;
  rules_text: string[];
  rules: RuleLine[];
  /** 这个版本过不了现在的规则校验（条件的可选项变了等）时要改什么；能用的版本没有这一项 */
  problems?: string[];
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
  /** 停止新增展示，旧模式、历史报告和原版对照仍可按 ID 解析。 */
  archived?: boolean;
  /** 经历史数据筛选的实验模板，和样本极少的标记相互独立。 */
  experimental?: boolean;
  /** 样本极少，仅探索 */
  explore?: boolean;
  note: string;
  description: string;
  tactic: TacticAst;
  valid: boolean;
  rules_text: string[];
  strict_rules_text?: string[];
  last_run: RunSummary | null;
  run_count: number;
}

/** 展示目录由预设清单决定，更新回测后不会因盈亏自动上下架。 */
export function listedPresets(presets: readonly PresetTactic[], refs: readonly StrategyRef[] = []) {
  return presets.filter(p => !p.archived || refs.some(r => r.kind === "preset" && r.id === p.id));
}

export interface PanelSpan { first: string | null; last: string | null; days: number }
/** 已下载、还没算好派生数据的日子 */
export interface PanelPending { count: number; first: string; last: string; reason: string }
/** 谁在写面板（契约第 4 节）。inferred = 没有登记进度，是按最近有新文件写入推断的 */
export interface PanelUpdating {
  active: true; inferred: boolean; pid: number | null; since: string | null;
  action: string | null; range: { start: string; end: string } | null; phase: string | null; current: string | null;
  /** 一句给人看的话，直接显示 */
  text: string;
}

export interface PanelStatus {
  example_history_problem?: string | null;
  /** 只影响特定示例的行情缺口。 */
  example_history_problems?: Record<string, string>;
  /** 一个文件都没有才是 true */
  empty: boolean;
  /** first / last / days：已算好派生数据、回测能用的连续日期段 */
  first: string | null;
  last: string | null;
  days: number;
  /** false = 一天都还不能用。老数据里没有这个字段 */
  ready?: boolean;
  /** 磁盘上已下载的范围（含还没算好的） */
  files?: PanelSpan | null;
  pending?: PanelPending | null;
  no_package: string[];
  failed: Record<string, string>;
  gaps: string[];
  pool_days: string[];
  columns: Record<string, { start: string | null; source: string; note: string; days?: number }>;
  built_at: string | null;
  source_first_day: string;
  note: string;
  /** 有没有进程正在写面板（页面点的、收盘后的定时任务、命令行直接跑的回补都算）；null = 没有 */
  updating: PanelUpdating | null;
  /** 上一次补面板出错的原因 */
  update_error: string | null;
  /** 上一次补面板被拒绝（别的进程正在写面板）：reason 和 remedy 原样显示 */
  update_refused?: { reason: string; remedy: string } | null;
  update_last_at: string | null;
}

/**
 * 旁路数据（交易日历、题材成分、龙虎榜、分钟线、股本）回补的一趟：pre 是 16:45 的交易日历和题材成分快照（17:30 面板更新时没取成会再取），post 在面板补到当天之后，
 * night 是 21:00 夜间补齐，heavy 是夜里 02:00 的夜间重算（股本全量、整条重算）
 */
export type SidePhase = "pre" | "post" | "night" | "heavy";
export interface SideRun {
  phase: SidePhase; day: string; started_at: string; finished_at: string | null;
  /** null = 还在跑 */
  ok: boolean | null;
  /** true = 在排队，等复盘补数这些大活做完再开始 */
  queued?: boolean;
  problems: string[]; notes: string[]; rederived_since: string | null;
}
/** 老服务端没有 night、heavy */
export interface SideView { running: boolean; pre: SideRun | null; post: SideRun | null; night?: SideRun | null; heavy?: SideRun | null }
/** 各组数据本机从哪天起有（`indicators` 动作的 side） */
export type IndicatorSide = Partial<Record<IndicatorGroup, { start: string | null; source?: string; note?: string; days?: number; exact_from?: string | null }>>;

export interface TacticsView {
  indicators: Indicator[];
  not_in_phase1: { label?: string; name?: string; indicator?: string | null; reason?: string; tried?: string[]; [k: string]: unknown }[];
  /** 各组数据本机起点；老服务端没有 */
  indicators_side?: IndicatorSide | null;
  /** 盘中买点组的模板，第一条是「竞价弱转强」；老服务端没有 */
  buy_group_templates?: BuyGroupTemplate[];
  /** 最近各趟旁路数据回补；老服务端没有 */
  side?: SideView;
  /** 开仓判定的默认配置（Python 给的原样），模式编辑器拿它当起点；没读到是 null */
  open_gate_default?: OpenGateConfig | null;
  presets: PresetTactic[];
  tactics: MyTactic[];
  /** 旧「观察」规则 id → 迁过来的战法 id；老服务端没有 */
  migrated_rules?: Record<string, string>;
  /** Python 没跑起来时是 null，原因在 errors */
  panel: PanelStatus | null;
  /** 正在跑的回测 */
  running: { run_id: string; owner: RunOwner; started_at: string }[];
  /** 模式（多战法 + 仓位、名额、风控的虚拟账户）；老服务端没有这个字段 */
  modes?: ModeView[];
  examples?: ModeView[];
  examples_updating?: boolean;
  examples_error?: string | null;
  /** 回收区；老服务端没有这个字段 */
  trash?: TacticsTrash;
  /** 这次没读到的部分及原因（指标目录、预设、面板状态） */
  errors: string[];
}

export interface CancelResult { ok: true; cancelled: boolean; stopped: boolean; status: RunStatus; view: TacticsView }

export type SaveResult =
  | { ok: true; id: string; version: number; view: TacticsView }
  | { ok: false; errors: TacticError[] };

/** 战法页的固定提示：所有出自战法的统计和入选都带这句 */
export const TACTIC_FOOTNOTE = "历史统计不代表未来收益，不构成投资建议";

/** 今日入选（契约第 14 节）：按战法的盘后选股层在最近一个已收盘交易日选一次，程序计算，不经过模型 */
export interface TodayBasisLine { section: string; kind: "exclude" | "require"; condition: string; value: string; ok: boolean | null }
export interface TodayPick {
  order: number; code: string; name: string; theme: string | null;
  rank_value: number | null; rank_shown: string; rank_text: string;
  basis: TodayBasisLine[];
}
export interface TodayMissing { code: string; name: string; conditions: { section: string; condition: string; reason: string }[] }
export interface TodayResult {
  stages?: { label: string; input: number; passed: number; missing: number }[];
  explain?: {code: string; name: string; status: string; reason: string; basis: TodayBasisLine[]; rank: number | null; rank_shown: string} | null;
  date: string;
  panel: { first: string; last: string };
  tactic_name: string;
  rules_text: string[];
  timing: { result: boolean | null; mode: "all" | "any"; items: { condition: string; value: string; ok: boolean | null; reason: string | null }[] };
  rank: { text: string; top: number; dedupe?: "passed" | "ranked" | "none"; skip_prev_selected: boolean };
  buy_at: string;
  picks: TodayPick[];
  counts: { stocks: number; passed: number; missing: number; consecutive: number; rank_cut: number; picked: number };
  consecutive: { code: string; name: string }[];
  rank_cut: { code: string; name: string; rank_shown: string }[];
  /** 最多列 100 只；总数看 counts.missing */
  missing: TodayMissing[];
  missing_by_condition: { condition: string; count: number }[];
  notes: string[];
  computed_at: string;
  statement: string;
  note: string;
}
export type TodayReply =
  | { ok: true; owner: RunOwner; today: TodayResult }
  | { ok: false; owner: RunOwner; refused: { reason: string; remedy: string } };
export type TodayTarget = { tactic_id: string; version?: number } | { preset: string };

// 已经存下的旧文字（旧版本的规则说明、旧报告、当时留存的计划）里仓位写的是「几成」：读出来统一换成百分比
const post = <T>(body: Record<string, unknown>, signal?: AbortSignal) =>
  callBackend<T>("/view/tactics", { method: "POST", body: JSON.stringify(body), signal }).then(currentWording);

export const tacticsApi = {
  view: (signal?: AbortSignal) => callBackend<TacticsView>("/view/tactics", { signal }).then(currentWording),
  /** 新建（不带 id，base_version 传 0）或保存为新版本（带 id 和读到的最新版本号） */
  save: (req: { id?: string; base_version: number; tactic: TacticAst }) => post<SaveResult>({ action: "save", ...req }),
  /** 删除 = 移进回收区，30 天内可恢复 */
  remove: (id: string) => post<{ ok: true; view: TacticsView }>({ action: "delete", id }),
  restore: (id: string) => post<{ ok: true; view: TacticsView }>({ action: "restore", id }),
  /** 在回收区里彻底删除，恢复不了 */
  purge: (id: string) => post<{ ok: true; view: TacticsView }>({ action: "purge", id }),
  reorder: (ids: string[]) => post<{ ok: true; view: TacticsView }>({ action: "reorder", ids }),
  toggle: (id: string, enabled: boolean) => post<{ ok: true; view: TacticsView }>({ action: "toggle", id, enabled }),
  /** 开始回测：立即返回 run_id，结果用 runGet 轮询 */
  run: (target: { tactic_id: string; version?: number } | { preset: string }, settings: RunSettings) =>
    post<{ run_id: string; status: RunStatus }>({ action: "run", ...target, settings }),
  /** samples: false 时不带样本明细（报告页首屏用；明细用 runSamples 一页一页取） */
  runGet: (runId: string, signal?: AbortSignal, opts: { samples?: boolean } = {}) => post<RunRecord>({ action: "run_get", run_id: runId, ...opts }, signal),
  /** 取消在跑的回测：进程停掉，记录写成「已取消」。stopped = 这次请求返回时它已经停了 */
  runCancel: (runId: string) => post<CancelResult>({ action: "run_cancel", run_id: runId }),
  runSamples: (runId: string, q: SampleQuery = {}, signal?: AbortSignal) => post<SamplePage<TacticSample>>({ action: "run_samples", run_id: runId, ...q }, signal),
  runCsv: (runId: string, q: Pick<SampleQuery, "filter" | "sort"> = {}) => post<CsvFile>({ action: "run_csv", run_id: runId, ...q }),
  runs: (target: { tactic_id: string } | { preset: string }, signal?: AbortSignal) => post<{ runs: RunSummary[] }>({ action: "runs", ...target }, signal),
  /** 别的进程正在写面板时不起新的，refused 里是那句进度说明 */
  panelUpdate: () => post<{ ok: true; refused?: { reason: string; remedy: string } | null; view: TacticsView }>({ action: "panel_update" }),
  /** 补齐系统示例回测要的那段行情和股本 */
  prepareExamples: () => post<{ ok: true; refused?: { reason: string; remedy: string } | null; view: TacticsView }>({ action: "panel_prepare_examples" }),

  /** 新建（不带 id，base_version 传 0）或保存为新版本 */
  syncExamples: () => post<{ ok: true; view: TacticsView }>({ action: "mode_examples_sync" }),
  modeSave: (req: { id?: string; base_version: number; mode: ModeSpec }) => post<ModeSaveResult>({ action: "mode_save", ...req }),
  modeRemove: (id: string) => post<{ ok: true; view: TacticsView }>({ action: "mode_delete", id }),
  modeRestore: (id: string) => post<{ ok: true; view: TacticsView }>({ action: "mode_restore", id }),
  modePurge: (id: string) => post<{ ok: true; view: TacticsView }>({ action: "mode_purge", id }),
  modeRunCancel: (runId: string) => post<CancelResult>({ action: "mode_run_cancel", run_id: runId }),
  modeRunSamples: (runId: string, q: SampleQuery & {trace?:boolean;include_cuts?:boolean;term?:string;start?:string;end?:string;changes?:boolean;limited?:boolean} = {}, signal?: AbortSignal) => post<SamplePage<ModeSample>>({ action: "mode_run_samples", run_id: runId, ...q }, signal),
  modeRunCsv: (runId: string, q: Pick<SampleQuery, "filter" | "sort"> = {}) => post<CsvFile>({ action: "mode_run_csv", run_id: runId, ...q }),
  /** 启用记账要给开始记账日和初始资金；停用只传 enabled: false */
  modeToggle: (id: string, req: { enabled: false } | { enabled: true; start: string; capital: number; commission_bps?: number; slippage_pct?: number }) =>
    post<{ ok: true; view: TacticsView }>({ action: "mode_toggle", id, ...req }),
  modeRun: (id: string, settings: ModeRunSettings, version?: number) => post<{ run_id: string; status: RunStatus }>({ action: "mode_run", id, settings, version }),
  /** samples: false 时不带样本明细（模式概览只要统计、资金曲线和各战法拆分） */
  modeRunGet: (runId: string, opts: { samples?: boolean } = {}, signal?: AbortSignal) => post<ModeRunRecord>({ action: "mode_run_get", run_id: runId, ...opts }, signal),
  modeRuns: (id: string, signal?: AbortSignal) => post<{ runs: ModeRunSummary[] }>({ action: "mode_runs", id }, signal),
  /** 某一天的账本和次日计划；不给日期 = 最近一天 */
  modeBookGet: (id: string, date?: string, signal?: AbortSignal) => post<ModeBookDay>({ action: "mode_book_get", id, ...(date ? { date } : {}) }, signal),
  /** 两套个人模式的模拟账逐日对照（只读，不改原账） */
  modeBooksCompare: (left: string, right: string, limit: number, date?: string, signal?: AbortSignal) =>
    post<ModeBooksComparison>({ action: "mode_books_compare", left, right, limit, date }, signal),
  /** 把账本记到最近交易日；full = 从开始记账日重算 */
  modeBookRefresh: (id: string, full = false) => post<{ ok: true; view: TacticsView }>({ action: "mode_book_refresh", id, full }),
  /** 某一天收盘后的开仓读数（不给日期 = 面板最后一天）；config 是模式的开仓判定配置，不给用默认 */
  openGate: (req: { date?: string; config?: OpenGateConfig | null } = {}, signal?: AbortSignal) => post<{ ok: true; gate: OpenGateReading } | { ok: false; refused: { reason: string; remedy: string } }>({ action: "open_gate", ...(req.date ? { date: req.date } : {}), ...(req.config ? { config: req.config } : {}) }, signal),
};

// ------------------------------------------------------------------ 展示用的小函数

/** 没有指名模式时先看哪一套：自己正在记账的，其次自己的第一套，都没有才是系统示例。模式页和侧栏共用。 */
export function defaultMode<T extends { book?: { enabled: boolean } | null }>(examples: readonly T[], personal: readonly T[]): T | null {
  return personal.find(m => m.book?.enabled) ?? personal[0] ?? examples[0] ?? null;
}

/** 样本少于这么多笔，均值类读数不显示（与 Python 的 low_sample 同一个数） */
export const LOW_SAMPLE_N = 20;

export const RANGE_MONTHS = [3, 6, 12, 24] as const;

export function rangeLabel(range: RunRange): string {
  return "months" in range ? `近 ${range.months} 个月` : `${range.start} 至 ${range.end}`;
}

export function fmtPct(v: number | null | undefined, digits = 2, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${signed && v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

/** 金额（元）：带千分位；signed 时正数带加号 */
export function fmtMoney(v: number | null | undefined, digits = 0, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const body = Math.abs(v).toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${v < 0 ? "-" : signed && v > 0 ? "+" : ""}${body}`;
}

export function fmtNum(v: number | null | undefined, digits = 2): string {
  return v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(digits);
}

// ------------------------------------------------------------------ 时间
// 两种时间分开写：
// - 「事件发生的时刻」（回测是几点跑的、规则几点存的、账本几点更新的、几点删的）按这台电脑现在的时区显示，旁边或悬停写出时区；
// - 交易日、行情时刻是交易所的时间，一律北京时间，原样显示日期并标明，不跟着电脑时区变。

export interface WhenParts {
  /** 「12-03 22:08」；不是今年的带年份「2025-12-03 22:08」 */
  text: string;
  /** 「UTC+9」「UTC+5:30」「UTC-3:30」「UTC」 */
  zone: string;
  /** 悬停里的完整写法：「2026-12-03 22:08:31（UTC+9，这台电脑的时区）」 */
  full: string;
  /** 这个时区里的日期 YYYY-MM-DD */
  date: string;
}
export interface WhenOptions {
  /** IANA 时区名；不给 = 这台电脑现在的时区 */
  timeZone?: string;
  /** 「现在」，用来判断要不要带年份 */
  now?: Date;
}

function zoneFields(d: Date, timeZone?: string): Record<"year" | "month" | "day" | "hour" | "minute" | "second", string> {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const out: Record<string, string> = {};
  for (const p of parts) out[p.type] = p.value;
  return out as ReturnType<typeof zoneFields>;
}

/** 某个时刻在某个时区相对 UTC 差多少分钟（夏令时按那个时刻算） */
export function zoneOffsetMinutes(d: Date, timeZone?: string): number {
  const f = zoneFields(d, timeZone);
  const asUtc = Date.UTC(Number(f.year), Number(f.month) - 1, Number(f.day), Number(f.hour), Number(f.minute), Number(f.second));
  return Math.round((asUtc - Math.floor(d.getTime() / 1000) * 1000) / 60000);
}

export function zoneLabel(offsetMinutes: number): string {
  if (!offsetMinutes) return "UTC";
  const abs = Math.abs(offsetMinutes), h = Math.floor(abs / 60), m = abs % 60;
  return `UTC${offsetMinutes > 0 ? "+" : "-"}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

/** 这台电脑现在的时区写法（表头「时间（UTC+9）」用） */
export function localZone(opts: WhenOptions = {}): string {
  return zoneLabel(zoneOffsetMinutes(opts.now ?? new Date(), opts.timeZone));
}

/** 事件发生的时刻，按这台电脑的时区拆成要显示的几段；不是合法时间返回 null */
export function whenParts(iso: string | null | undefined, opts: WhenOptions = {}): WhenParts | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const f = zoneFields(d, opts.timeZone);
  const zone = zoneLabel(zoneOffsetMinutes(d, opts.timeZone));
  const thisYear = zoneFields(opts.now ?? new Date(), opts.timeZone).year;
  const date = `${f.year}-${f.month}-${f.day}`;
  return {
    text: `${f.year === thisYear ? `${f.month}-${f.day}` : date} ${f.hour}:${f.minute}`,
    zone, date, full: `${date} ${f.hour}:${f.minute}:${f.second}（${zone}，这台电脑的时区）`,
  };
}

/** ISO 时间 → 「12-03 22:08（UTC+9）」 */
export function fmtWhenZone(iso: string | null | undefined, opts: WhenOptions = {}): string {
  if (!iso) return "—";
  const p = whenParts(iso, opts);
  return p ? `${p.text}（${p.zone}）` : iso;
}

/** 交易日、行情时刻是交易所时间：标在日期旁边的那句 */
export const EXCHANGE_TIME_NOTE = "交易日，北京时间";

/** 涨红跌绿的文字色；0 和缺失不上色 */
export function toneOf(v: number | null | undefined): string {
  return v === null || v === undefined || v === 0 ? "text-1" : v > 0 ? "text-up" : "text-down";
}
