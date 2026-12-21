/**
 * 模式页（重做后）读到的形状：照抄 orchestrator/src/finance/mode_views.ts 的返回类型（docs/handoff/worklog/modes-redo-backend.md）。
 */
export type RegimeChoice = "off" | "light" | "normal";
export type ModeKind = "showcase" | "mine";

export interface Provenance { mode_id: string; name: string; version: number; statement: string; computed_by: string }

export interface RecordSummary {
  status: "recording" | "waiting" | "off";
  start: string | null;
  days: number | null;
  trading_days: number;
  equity: number | null;
  return_pct: number | null;
  max_drawdown_pct: number | null;
  corrections: number;
  as_of: string | null;
  note: string | null;
}

export interface HomeEntry {
  id: string; kind: ModeKind | "intraday"; name: string; version: number;
  description: string | null;
  /** preview = 预演（还没有实跑记录，不计入战绩） */
  today: {
    day: string;
    /** 这份计划对哪个交易日生效（信号日的下一个交易日，按交易日历算）；算不出来是 null */
    for_day: string | null;
    action: "trade" | "rest"; text: string; preview: boolean;
  } | null;
  today_note: string | null;
  record: RecordSummary | null;
}
export interface HomeView {
  mine: HomeEntry[];
  showcase: HomeEntry[];
  /** 六个打法自己最多拿几天、原来的卖法逐条（和 wizard_load 同一来源） */
  archetypes: { key: string; hold_days: number | null; sell: string[] }[];
  statement: string;
}

export interface RegimeReading {
  day: string | null; index: number | null; band: number | null; label: string | null;
  choice: RegimeChoice | null; in_range: boolean; note: string | null;
}
export interface AfterEvent { day: string; kind: "bought" | "not_bought" | "sold"; text: string; price: number | null; return_pct: number | null }
export interface TodayCandidate {
  order: number; code: string; name: string;
  reasons: string[];
  buy_text: string;
  planned_amount: number | null;
  /** 入选那天（信号日）收盘后的几项读数（连板、当天涨幅、成交额……），一行摆开；这一功能上线前记的计划是空数组 */
  facts: { label: string; text: string }[];
  /** 规矩里每条个股条件和这只票信号日的读数（取不到写「缺数据」），默认收起；旧计划是空数组 */
  checks: { text: string; reading: string }[];
  after?: AfterEvent[];
}
export interface TodayHolding {
  code: string; name: string;
  buy_date: string | null; hold_days: number | null; max_hold_days: number | null;
  state: string;
  /** 一条一句、价位写在句子里；due = 已经触发、下一个交易日要卖的那条（排最前） */
  sell: { text: string; price: number | null; due: boolean }[];
  float_pnl: number | null; float_pct: number | null;
  after?: AfterEvent[];
}
export interface TodayView {
  provenance: Provenance;
  kind: ModeKind;
  /** 信号日：这份计划是哪天收盘后记下的 */
  day: string | null;
  /** 对哪个交易日生效；日历算不出来是 null */
  for_day: string | null;
  /** 下一份计划什么时候记下的一句话；不用提示时是 null */
  next_note: string | null;
  days: string[];
  replayed: boolean;
  recorded_at: string | null;
  action: "trade" | "rest" | null;
  headline: string;
  reason: { regime: RegimeReading; max_holdings: number | null; per_stock: number | null; cap_tenths: number | null; text: string };
  candidates: TodayCandidate[];
  holdings: TodayHolding[];
  empty_reason: string | null;
  /** 仓位档位开着、却一只票都没有时，每条打法各自为什么没出票；别的情况是空数组（旧接口没有这一项） */
  why_none?: string[];
  past: boolean;
  /**
   * ready = 有计划；preview = 还没有实跑记录，给的是预演（preview_note 写明按哪天收盘算、不计入实跑记录）；
   * computing = 刚定下，第一份计划正在算（页面隔几秒再取）；none = 还没有计划（原因在 empty_reason）
   */
  plan_status: "ready" | "preview" | "computing" | "none";
  preview: boolean;
  preview_note: string | null;
  statement: string;
}

export interface EquityPoint { day: string; equity: number; return_pct: number; index_pct: number | null }
export interface TradeRow {
  buy_date: string; code: string; name: string; buy_price: number | null;
  sell_date: string | null; sell_price: number | null;
  return_pct: number | null; pnl: number | null;
  why_bought: string; why_sold: string | null;
}
/** 历史回测的一笔：[买入日, 代码, 名称, 买价, 卖出日, 卖价, 盈亏%, 因为什么买, 因为什么卖] */
export type TradeTuple = [string, string, string, number | null, string | null, number | null, number | null, string, string | null];
export interface RecordEntry { seq: number; kind: "plan" | "fill" | "correction"; day: string; version: number; at: string; text: string; hash: string; prev: string | null; late?: boolean; ref?: number }
export interface HistoryYear {
  year: string; start: string; end: string;
  return_pct: number | null; max_drawdown_pct: number | null; trades: number; win_rate: number | null;
  /** 同期上证（%）；取不到是 null */
  index_pct: number | null;
}
/** 历史回测：内置模式取打法目录（逐笔在静态文件 trades_file），我的模式取最近一次跑完的回测（逐笔在 trade_rows） */
export interface HistoryView {
  source: "catalog" | "run";
  /** 回测的是模式的哪一版 */
  version: number;
  range: { start: string; end: string };
  /** 区间和定模式时的估算一样；null = 估算区间读不到 */
  same_as_estimate: boolean | null;
  /** 两段时间不同时的说明（后端写好的话）；一样或读不到时 null */
  range_note: string | null;
  return_pct: number | null; max_drawdown_pct: number | null;
  /** 区间里的交易日数 */
  trading_days: number | null;
  trades: number; win_rate: number | null;
  index_pct: number | null;
  by_year: HistoryYear[];
  /** 净值线：从区间开始算起的累计收益（%） */
  curve: { day: string; return_pct: number }[];
  trade_rows: TradeTuple[];
  trades_file: string | null;
  trades_count: number;
  run_id: string | null;
  statement: string;
}
export interface RecordView {
  provenance: Provenance;
  kind: ModeKind;
  summary: RecordSummary;
  curve: EquityPoint[];
  benchmark: { name: string; return_pct: number | null; note: string | null };
  entries: RecordEntry[];
  entries_total: number;
  page: number; pages: number;
  chain: { ok: boolean; broken_at: number | null };
  /** 实跑记录里配好对的成交（开始记之前按规则倒推的不算） */
  trades: TradeRow[];
  /** 历史回测；没有是 null，原因在 history_note（有时 history 在、note 也在：比如同期上证没取到） */
  history: HistoryView | null;
  history_note: string | null;
  /** 内置模式各版（每升一版换编号、另起实跑记录；旧版只读）；我的模式是空数组 */
  versions: { version: number; id: string; current: boolean }[];
  statement: string;
}

export interface RuleSentence { key: "when" | "what" | "sell" | "size"; title: string; text: string; detail: string[] }
export interface RulesView {
  provenance: Provenance;
  kind: ModeKind | "intraday";
  rules: RuleSentence[];
  groups: { key: string; name: string; text: string; enabled: boolean; scale: number }[];
  statement: string;
}

export interface WizardOptions {
  archetypes: string[];
  regimes: RegimeChoice[];
  max_holdings: number;
  per_stock: number;
  stop_loss: number | null;
  max_hold: number;
  filters?: { cap?: number; pos?: number; turnover?: number };
  tactic_ids?: Record<string, string>;
}
export interface WizardInput extends WizardOptions { name: string }
export interface WizardLoad {
  id: string | null; base_version: number;
  options: WizardInput;
  /** hold_days = 打法自己最多拿几天（第 3 步默认值）；sell = 打法原来的卖法逐条大白话（不含最多拿几天）。读不到时 null、[] */
  archetypes: { key: string; label: string; blurb: string; rule: string; suggested: RegimeChoice[]; hold_days: number | null; sell: string[] }[];
  regimes: { label: string; rule: string }[];
  filters: { key: string; label: string; options: string[] }[];
}
/** 保存后那次回测：running = 已经开始跑；skipped = 没起来（名额满、正有回测在跑……），保存照样成功 */
export type WizardBacktest = { status: "running"; run_id: string } | { status: "skipped"; note: string };
/** 保存后第一份计划：computing = 正在按 based_on 收盘算（preview = 是预演）；waiting = 第一条在之后的收盘记；null = 没开始记（原因在 record_note） */
export type FirstPlanState =
  | { state: "computing"; based_on: string; preview: boolean; note: string }
  | { state: "waiting"; note: string }
  | null;
export type SaveResult =
  | { ok: true; id: string; version: number; start: string; record_note: string | null; first_plan: FirstPlanState; backtest: WizardBacktest }
  | { ok: false; errors: { path: string; message: string }[] };

// ---------------------------------------------------------------- 打法目录（modeCatalog.json，前端静态资源）

export interface PerTrade { days: number; trades: number; closed: number; win_rate: number | null; avg_pct: number | null }
export interface CatalogArchetype {
  key: string; label: string; blurb: string; tactic: string; rule: string; tactic_name?: string;
  range: { first: string; last: string };
  top: number;
  baseline: {
    choice: { regimes: RegimeChoice[]; max_hold: number; weight: number; stop: number | null; max_days: number };
    all: PerTrade & { total_pct: number; max_dd_pct: number; best5_share_pct: number | null; benchmark_pct: number | null };
    by_regime: PerTrade[];
    by_year: { year: string; first: string; last: string; total_pct: number; max_dd_pct: number; days: number; trades: number; win_rate: number | null; benchmark_pct: number | null }[];
    every_regime_loses?: boolean;
  };
  suggested: { regimes: RegimeChoice[] };
  picks_file: string;
  picks_count: number;
  /** 打法自己最多拿几天、原来的卖法逐条（目录没生成这两项时缺） */
  hold_days?: number | null;
  sell?: string[];
}
export interface CatalogFilter { key: string; label: string; note?: string; options: { label: string; conditions: unknown[] }[] }
export interface CatalogSplit { first: string; last: string; return_pct: number; index_pct: number | null }
export interface CatalogShowcase {
  id: string; version: number; name: string;
  curve: number[];
  stats: { first: string; last: string; days: number; trades: number; closed: number; win_rate: number | null; total_pct: number; max_dd_pct: number; best5_share_pct: number | null; top_trade_share_pct?: number | null; recent3m_pct?: number | null; benchmark_pct: number | null };
  by_year: CatalogArchetype["baseline"]["by_year"];
  by_regime: PerTrade[];
  /** 六条门槛全过是 passed，否则 watching（观察中）；要分钟线、算不了长历史的模式不进目录 */
  status: "passed" | "watching";
  /** SPEC §6.4 六条门槛逐条，label / detail 是大白话 */
  gates: { key: "beat" | "years" | "dd" | "days" | "best5" | "cap"; label: string; pass: boolean; detail: string }[];
  worst_year: { year: string; return_pct: number; index_pct: number | null };
  /** 两段合计：unseen 2022–2024（定规则时没用过）、seen 2025–2026；面板没覆盖到那段是 null */
  split: { unseen: CatalogSplit | null; seen: CatalogSplit | null };
  /** 这个模式固定的一句说明（mode_presets.json 里随模式定义走），没有是 null */
  disclosure: string | null;
  notes: string[];
  /** 历史回测逐笔的静态文件名（同一目录下） */
  trades_file: string;
  trades_count: number;
}
export interface ModeCatalog {
  schema: number;
  panel: { first: string; last: string; days: number; snapshot_id: string };
  cost_pct: number; light: number; path_days: number;
  dates: string[];
  regime_rule: string;
  regimes: { key: string; label: string; rule: string }[];
  regime_of_day: number[];
  benchmark: { name: string; prev_close?: number; close: (number | null)[] };
  filters: CatalogFilter[];
  archetypes: CatalogArchetype[];
  showcase: CatalogShowcase[];
  statement: string;
}
