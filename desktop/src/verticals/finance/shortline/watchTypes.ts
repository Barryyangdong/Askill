/**
 * 盯盘两个分页的数据形状,照后端 orchestrator/src/finance/shortline/watch.ts 与 intraday.ts。
 */
import type { Direction, ReadingKind } from "./viewTypes";

export type Phase = "weekend" | "pre_open" | "auction" | "morning" | "lunch" | "afternoon" | "closing_auction" | "closed";
export type AlertKind = "急拉" | "急跌" | "封板" | "开板";
export interface WatchAlert { ts: string; code: string; name: string; kind: AlertKind; change_pct: number | null; price: number | null; pct: number | null; msg: string; sources: string[] }
export interface WatchRow { code: string; name: string; price: number | null; pct: number | null; amount_yuan: number | null; quote_time: string | null; today: boolean }
export interface LadderWatchRow extends WatchRow { boards: number; label: string; sector: string; at_limit: boolean | null }
export interface WatchView {
  personal_unavailable?: boolean;
  updating?: boolean;
  snapshot_at?: string;
  date: string; clock: string; phase: Phase; phase_label: string;
  trading_day: boolean | null;
  detecting: boolean; poll_ms: number;
  quote_day: string | null;
  holdings: (WatchRow & { pnl_pct: number | null })[];
  watchlist: WatchRow[];
  ladder: { sample_date: string; quote_date: string; highest: number; rows: LadderWatchRow[] } | null;
  turnover: { date: string; rows: (WatchRow & { rank: number })[] } | null;
  bigcap: { total: number; date: string; refreshed_at: string | null; top: WatchRow[]; bottom: WatchRow[] } | null;
  alerts: WatchAlert[];
  notes: string[];
  rules: { surge_pct: number; window_min: number; cooldown_min: number };
  source: string;
}

export type Slot = "09:25" | "09:35" | "10:00" | "11:30" | "14:00" | "15:00";
export type Basis = "open" | "latest";
export interface TierStat { sample: number; avg: number; median: number; up_rate: number }
export interface TopBoard { code: string; name: string; boards: number; sector: string; pct: number | null; at_limit: boolean | null }
export interface Cohort {
  expected: number; sample: number; coverage_rate: number;
  avg: number; median: number; up_count: number; down_count: number; up_rate: number; deep_loss_5: number;
  by_tier: Record<string, TierStat>;
  top_board_level: number; top_boards: TopBoard[];
}
export interface LiveCounts {
  limit_up: number | null; broken: number | null; limit_down: number | null; highest_board: number | null; consec_count: number | null;
  seal_rate: number | null; broken_rate: number | null; promotion_1to2: number | null; promotion_all: number | null;
}
export interface Snapshot {
  schema: number; date: string; slot: Slot;
  captured_at: string; clock: string; drift_minutes: number;
  basis: Basis; prev_date: string;
  cohort: Cohort;
  live: LiveCounts | null;
  live_reason?: string;
  gaps: string[];
}
export type SlotState = "saved" | "failed" | "skipped" | "missing" | "upcoming";
export interface SlotRow { slot: Slot; window_end: string; state: SlotState; reason: string | null; snapshot: Snapshot | null }
export interface CheckPoint { slot: Slot; value: number | null; actual: Direction | null; actual_label: string | null; verified: boolean | null }
export interface CheckItem {
  id: string; metric: string; label: string; unit: string; kind: ReadingKind; eps: number;
  direction: Direction; direction_label: string; reason: string;
  base_value: number | null; close_only: boolean; points: CheckPoint[];
}
export interface IntradayResult {
  date: string; today: boolean;
  /** 这一天开不开市;null = 没查到 */
  trading_day: boolean | null;
  slots: SlotRow[];
  auction: Snapshot | null;
  auction_reason: string | null;
  checks: { set_date: string | null; items: CheckItem[] };
  warnings: string[];
  gaps: string[];
  basis_labels: Record<Basis, string>;
  source: string;
  generated_at: string;
}
export interface CaptureResult { slot: string; ok: boolean; already: boolean; reason: string | null }

// ---------------------------------------------------------------- 盘中面板（照后端 orchestrator/src/finance/shortline/watch_board.ts）

export interface BoardBlock<T> {
  data: T | null;
  /** 没有数据、或最近一次没取到的原因 */
  reason: string | null;
  as_of: string | null;
  /** 最近一次没取到，data 是上一次的 */
  stale: boolean;
}
export type BinSide = "up" | "flat" | "down";
export interface BreadthBin { key: string; label: string; count: number; side: BinSide; limit: boolean }
export interface Distribution { bins: BreadthBin[]; up: number; flat: number; down: number; total: number }
export interface VolumeRead {
  amount_yuan: number | null; bj_amount_yuan: number | null;
  prev_date: string | null; prev_full_yuan: number | null;
  progress: number | null; progress_clock: string | null;
  prev_same_time_yuan: number | null; projected_yuan: number | null; change_pct: number | null;
  closed: boolean; reason: string | null;
}
export interface BreadthData { date: string; dist: Distribution | null; dist_reason: string | null; volume: VolumeRead; notes: string[] }
export interface ThemeStock { code: string; name: string; boards: number; label: string; first_seal: string | null; broken_times: number; pct: number | null; board: string }
export interface ThemeColumn { tag: string; limit_up: number; limit_down: number | null; highest: number; stocks: ThemeStock[] }
export interface ThemeLimitsData {
  date: string; prev_date: string | null; settled: boolean;
  total_limit_up: number; reason_covered: number; reason_note: string;
  themes: ThemeColumn[]; priced: number;
}
export type RankBoard = "all" | "main" | "chinext" | "star" | "bse";
export interface RankRow { code: string; name: string; price: number; pct: number; amount_yuan: number | null; speed_pct: number | null }
export interface RankLists { gainers: RankRow[]; losers: RankRow[]; amount: RankRow[]; speed: RankRow[] | null }
export interface RanksData {
  date: string; scanned_at: string; sample: number; expected: number | null;
  boards: Record<RankBoard, RankLists>; counts: Record<RankBoard, number>;
  speed_window_sec: number | null; speed_reason: string | null;
}
export interface VaneStock {
  code: string; name: string; roles: string[]; boards: number; label: string; first_seal: string | null;
  prev_pct: number | null; d3_pct: number | null; pct: number | null;
}
export interface VaneTheme { tag: string; limit_up: number; avg_pct: number | null; priced: number; stocks: VaneStock[] }
export interface VaneData { sample_date: string; quote_date: string; themes: VaneTheme[]; notes: string[] }
export interface WatchBoardView {
  date: string; clock: string; phase: Phase;
  trading_day: boolean | null;
  /** 这些读数说的是哪个交易日（休市时是上一个交易日） */
  quote_day: string | null;
  /** 现在在不在交易时段（集合竞价到收盘集合竞价，午休不算） */
  session: boolean;
  poll_ms: number; updating: boolean;
  breadth: BoardBlock<BreadthData>;
  themes: BoardBlock<ThemeLimitsData>;
  ranks: BoardBlock<RanksData>;
  vane: BoardBlock<VaneData>;
  source: string;
}
