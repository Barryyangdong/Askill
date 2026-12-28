/**
 * 盯盘两个分页的数据形状,照后端 orchestrator/src/finance/shortline/watch.ts 与 intraday.ts。
 */
import type { Direction, ReadingKind } from "./viewTypes";

export type Phase = "weekend" | "pre_open" | "auction" | "morning" | "lunch" | "afternoon" | "closing_auction" | "closed";
export type AlertKind = "急拉" | "急跌" | "封板" | "开板";
export interface WatchAlert { ts: string; code: string; name: string; kind: AlertKind; change_pct: number | null; price: number | null; pct: number | null; msg: string; sources: string[];
  /** 他没在看的时候发生的，打开后补上的；语音不念 */
  before?: boolean }
export interface WatchRow { code: string; name: string; price: number | null; pct: number | null; amount_yuan: number | null; quote_time: string | null; today: boolean }
/**
 * at_limit：封住没有（只在连续竞价和收盘后判，竞价、午休是 null）；
 * limit：此刻在涨停价 / 跌停价上（行情源给的当天涨跌停价，不分时段，竞价里碰到也算；报价不是行情日的是 null）。旧数据没有 limit。
 */
export interface LadderWatchRow extends WatchRow { boards: number; label: string; sector: string; at_limit: boolean | null; limit?: "up" | "down" | null }
export interface WatchView {
  personal_unavailable?: boolean;
  updating?: boolean;
  snapshot_at?: string;
  date: string; clock: string; phase: Phase; phase_label: string;
  trading_day: boolean | null;
  /** 刚启动，后台今天的第一份还没写出来：名单、家数空着是正在取，不是没取到 */
  preparing?: boolean;
  detecting: boolean; poll_ms: number;
  quote_day: string | null;
  holdings: (WatchRow & { pnl_pct: number | null })[];
  watchlist: WatchRow[];
  ladder: { sample_date: string; quote_date: string; highest: number; rows: LadderWatchRow[] } | null;
  turnover: { date: string; rows: (WatchRow & { rank: number })[] } | null;
  bigcap: { total: number; date: string; refreshed_at: string | null; top: WatchRow[]; bottom: WatchRow[] } | null;
  /** 此刻的盘中情绪（东财三池），轮询每 20 秒取一次；中途启动、当天还没有时点快照时指标带靠它。waiting＝隔了一阵没人看，重新去取的这一次还没回来 */
  live_now?: { counts: LiveCounts | null; names?: LiveNameSet; at: string | null; reason?: string; waiting?: boolean } | null;
  alerts: WatchAlert[];
  /** 当日盯盘事件（风向标涨跌停、大盘、题材等级升降、新题材、持仓状态变化），新的在前；类型在文件后面 */
  events?: WatchEvent[];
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
/**
 * 家数后面是哪几只：炸板、跌停、连板三份名单，和家数是同一次取到的，对得上。取不到的那份是 null。
 * total 是全部只数，rows 太多时只带前一截；sectors 按全部只数数行业，只留两只以上的前几个。
 */
export interface LiveName {
  code: string; name: string; ret: number | null; sector: string;
  /** 连板：今天几板；炸板、跌停：昨天几板（昨天没涨停是 null） */
  boards: number | null;
  /** 炸板：今天开过几次；跌停：连着跌停几天；连板：没有 */
  times: number | null;
}
export interface LiveNames { total: number; prev_limit: number | null; sectors: { name: string; count: number }[]; rows: LiveName[] }
export type LiveNameKind = "broken" | "limit_down" | "consec";
export type LiveNameSet = Record<LiveNameKind, LiveNames | null>;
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
  /** 自己写的验证条件；null = 还没读到（浏览器记住的那一份里不留个人条件） */
  checks: { set_date: string | null; items: CheckItem[] } | null;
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
  /** 昨日全天那份头一次还在取 */
  prev_pending?: true;
  progress: number | null; progress_clock: string | null;
  prev_same_time_yuan: number | null; projected_yuan: number | null; change_pct: number | null;
  closed: boolean; reason: string | null;
}
export interface BreadthData { date: string; dist: Distribution | null; dist_reason: string | null; volume: VolumeRead; notes: string[] }
export interface ThemeStock { code: string; name: string; boards: number; label: string; first_seal: string | null; broken_times: number | null; pct: number | null; board: string }
/** 一条题材线并了几种写法时，每种各几只；只有一种写法的没有这一项 */
export interface LineParts { parts?: { tag: string; count: number }[] }
/** 一栏是一条题材线 */
export interface ThemeColumn extends LineParts { tag: string; limit_up: number; limit_down: number | null; highest: number; stocks: ThemeStock[] }
export interface SoloStock extends ThemeStock { reason: string }
export interface ThemeLimitsData {
  date: string; prev_date: string | null; settled: boolean;
  total_limit_up: number; reason_covered: number; reason_note: string;
  themes: ThemeColumn[]; priced: number;
  /** 有两只以上涨停的题材一共几个（themes 最多给前 10 个） */
  groups?: number;
  /** 凑成两只以上的那些栏里列不到的涨停股，带着它自己的原因（没写是空串） */
  solo?: SoloStock[];
  /** 回放的精简帧拼出来的：只有各题材的涨停家数和最高板，没有个股 */
  lite?: boolean;
  /** 有涨停、但一条涨停原因都没有时的一句话 */
  no_reason?: string;
  /** 一条涨停原因都没有时先按板数分栏（tag 是「4 板」「首板」） */
  by_boards?: ThemeColumn[];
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
export interface VaneTheme extends LineParts { tag: string; limit_up: number; avg_pct: number | null; priced: number; stocks: VaneStock[] }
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

// ================================================================ 盯盘第三批：题材、资金流、竞价榜、题材天梯、龙头、风向标、开仓读数、持仓读数、回放、事件、封盘、模版
// 以下类型照后端各文件的导出逐字抄来（字段口径见 docs/handoff/worklog/benchmark-batch3-backend-done.md）。只追加，不改上面已有的类型。

// ---- 题材名单（后端 theme_universe.ts）
export type WatchThemeKind = "industry1" | "industry2" | "concept";

// ---- 题材读数（后端 theme_calc.ts）
export type LimitState = "up" | "down" | null;
export interface MarketBreadth {
  priced: number; up: number; down: number; flat: number; up_ratio: number | null;
  limit_up: number; limit_down: number;
  /** 有分时均价的家数，和其中现价在均价上方的家数 */
  vwap_known: number; above_vwap: number; above_vwap_ratio: number | null;
  /** 有开盘价的家数，和其中现价低于开盘价的家数 */
  open_known: number; below_open: number; below_open_ratio: number | null;
  median_pct: number | null;
  amount_yuan: number;
}
export interface ThemeAgg {
  code: string; name: string; kind: WatchThemeKind; level: 1 | 2; parent: string | null; parent_name: string | null; cross: boolean;
  members: number; priced: number;
  limit_up: number; limit_down: number; up: number; down: number; flat: number;
  up_ratio: number | null;
  /** 加权涨跌幅 % */
  pct: number | null;
  weighting: "float_cap" | "equal" | null;
  amount_yuan: number;
  /** 今日涨停成分股里的最高连板（没有涨停或没有连板数据时是 0） */
  highest: number;
  /** 相对日内高点的加权回落 %（≤ 0） */
  pullback_pct: number | null;
  /** 名单快照里的流通市值合计（亿元） */
  float_cap_yi: number;
}
export interface ThemeStat extends ThemeAgg { persist: number; grade: number; grade_label: string; prev_grade: number | null; grade_change: number | null; /** 按地区、按政策口号圈的大名单（数字经济 382 只） */ wide?: true }
export interface ThemeDay { date: string; limit_up: number; limit_down: number; highest: number; pct: number | null; persist: number; grade: number; label: string }
export interface MemberRow {
  code: string; name: string; price: number | null; pct: number | null;
  /** 总市值（元）：名单快照里的总市值 × 现价 ÷ 快照时的价，是估算 */
  total_cap_yuan: number | null;
  float_cap_yuan: number | null; amount_yuan: number | null;
  limit: LimitState; boards: number; board_label: string | null; first_seal: string | null;
  /** 近 N 日涨停次数；null = 这几日的记录没取到，原因见 ThemeMembers.recent_reason */
  recent_limit_ups: number | null; roles: string[]; facts: string[];
}
export interface ThemeMembers {
  ranked: MemberRow[]; others: MemberRow[]; priced: number; total: number;
  /** 近几日涨停次数没取到的原因（这时「近 N 日涨停最多」那条事实不出）；旧后端没有 */
  recent_reason?: string | null;
}

// ---- 开仓读数与持仓健康分（后端 open_gate.ts）
export interface GateItem { id: string; label: string; raw: number | null; unit: string; lo: number; hi: number; weight: number; score: number | null; note: string | null }
/** value：数值读数原样；布尔读数是 1 / 0。threshold：阈值（布尔规则是 1 / 0） */
/** op：比较符（is 是布尔规则，value / threshold 是 1 / 0）；unit：读数单位，和回测战法开仓判定的单位一致 */
export interface GateRule { id: string; label: string; op?: string; unit?: string; value: number | null; threshold: number; hit: boolean | null }
export interface GateCriterion { id: string; label: string; op?: string; unit?: string; raw: number | null; met: boolean | null }
export type GateDay = "long" | "short" | "neutral";
export type GateVerdict = GateDay | "blocked";
export type GateRisk = "low" | "mid" | "high";
export interface GateRead {
  /** 情绪指数（0–100）和它落在五档里的哪一档 */
  score: number | null; band: number | null; band_label: string | null;
  /** 绝对规则触发时是 blocked，否则同 day.verdict */
  verdict: GateVerdict | null; verdict_label: string;
  /** 情绪指数的打分明细 */
  items: GateItem[]; rules: GateRule[];
  /** 情绪指数里能算的项的权重合计 ÷ 全部权重 */
  coverage: number;
  reason: string | null;
  /** 多空日判定：满足几条、几条不知道。以前落盘的定格和旧回放帧里没有 day / open / blocked / statement */
  day?: { verdict: GateDay | null; label: string | null; met: number; unknown: number; total: number; long_min: number; short_max: number; criteria: GateCriterion[] };
  /** 开仓打分和风险档 */
  open?: { score: number | null; items: GateItem[]; coverage: number; risk: GateRisk | null; risk_label: string | null };
  blocked?: boolean; blocked_text?: string | null;
  statement?: string;
}
export interface HealthRead { score: number | null; parts: { id: string; label: string; delta: number }[]; tags: string[] }

// ---- 竞价榜（后端 watch_auction.ts）
export interface AuctionRow {
  rank: number; code: string; name: string; price: number | null;
  /** 竞价涨跌幅 %（匹配价 ÷ 昨收 − 1） */
  pct: number | null;
  /** 定格后：竞价成交额；撮合前：虚拟匹配额（元） */
  amount_yuan: number;
  match_volume_lot: number | null; unmatched_buy_lot: number | null; unmatched_sell_lot: number | null;
}
export interface AuctionData {
  date: string; stage: "matching" | "fixed";
  /** 这份榜用的那轮扫描是什么时候扫完的 */
  as_of: string | null;
  rebuilt: boolean;
  basis: string;
  rows: AuctionRow[];
  /** 参与排序的票数 */
  sample: number;
  notes: string[];
}

// ---- 视图 shortline_watch_themes（GET；POST {action:"poll", parts?, flow_source?, themes_limit?}；POST {action:"details", codes, charts?}）（后端 watch_themes.ts）
export interface UniverseInfo { date: string | null; built_at: string | null; counts: { level1: number; level2: number; industry2: number; concept: number; stocks: number; em_concept?: number } | null; building: boolean; stale: boolean; reason: string | null; rule: string | null; source: string | null;
  /** 东财补充（见文件末尾 EmSupplementInfo）；没补过是 null，旧后端没有这一项 */
  em?: EmSupplementInfo | null }
export interface ThemesData { date: string; scanned_at: string; sample: number; total: { level1: number; level2: number }; level1: ThemeStat[]; level2: ThemeStat[]; truncated: boolean; notes: string[];
  /** 回放帧拼出来的：只有涨幅、涨停跌停家数、上涨占比、等级、成交额，没有股数等其余列 */
  lite?: boolean }
/** auto = 按候补顺序（腾讯 → 东财）；其余 = 只用这一个。返回里的 source 是实际用的那个，不会是 auto */
export type FlowSource = "auto" | "tencent" | "eastmoney" | "sina";
export interface FlowRow { code: string; name: string; level: 1 | 2 | null; pct: number | null; net_yuan: number | null; in_yuan: number | null; out_yuan: number | null; amount_yuan: number | null;
  /** 本机汇总时：有主力净额的成分股只数 / 成分股只数 */
  covered?: number | null; members?: number | null }
export interface FlowSeries { date: string; codes: string[]; points: Record<string, { time: string; net_yuan: number }[]>; note: string;
  /** 整条线是哪个源的（同一天不拼接两个源）、从几点起有点 */
  source?: FlowSource; source_label?: string; from?: string | null }
export interface FlowData {
  source: FlowSource; source_label: string;
  /** 这个源的「净额」是什么口径 */
  basis: string;
  date: string | null;
  net_in: FlowRow[]; net_out: FlowRow[]; amount: FlowRow[]; total: number;
  series: FlowSeries | null; series_reason: string | null;
  sources: { id: FlowSource; label: string; basis: string }[];
  /** 回放帧拼出来的：只有净流入、净流出各前几名的净额 */
  lite?: boolean;
  /** 以下是取数候补（见文件末尾）：页面要的是哪个、东财走的哪条路、候补顺序里每个源的情况、今天几点换过源、本机汇总的覆盖 */
  requested?: FlowSource; route?: string | null; tried?: TriedSource[]; switches?: FlowSwitch[]; coverage?: string | null;
}
export interface LadderRow {
  code: string; name: string; kind: string; parent_name: string | null;
  /** 和 dates 对齐：每天 [等级, 涨停家数, 最高连板] */
  history: [number, number, number][];
  today: { grade: number; label: string; limit_up: number; limit_down: number; highest: number; persist: number; pct: number | null } | null;
  /** 今日等级 − 上一交易日等级 */
  change: number | null;
}
export interface ThemeLadderData { dates: string[]; today: string; settled: boolean; rows: LadderRow[]; rule: string; notes: string[] }
export interface Leader { code: string; name: string; roles: string[]; facts: string[]; boards: number; first_seal: string | null; pct: number | null; limit: "up" | "down" | null }
export interface DragonTheme {
  code: string; name: string; grade: number; grade_label: string; limit_up: number; limit_down: number; pct: number | null;
  /** 盘中才进入涨停家数前几名（开盘后 new_theme_after 之前就在的不算） */
  new_entry: boolean; entered_at: string | null;
  /** 涨停股大半和它是同一批的其他题材名：并在这一行里，不再各占一行 */
  same?: string[];
  leaders: Leader[];
  /** 涨停梯队：按连板数从高到低 */
  tiers: { boards: number; stocks: { code: string; name: string; first_seal: string | null; pct: number | null }[] }[];
}
export interface DragonData {
  prev: { date: string; note?: string | null; themes: { code: string; name: string; limit_up: number; highest: number; grade: number; same?: string[]; leaders: (Leader & { prev_pct: number | null })[] }[] } | null;
  prev_reason: string | null;
  today: { date: string; themes: DragonTheme[] };
  notes: string[];
  /** 回放的精简帧拼出来的：只有各主线题材的龙头，没有涨停梯队和上一交易日龙头池 */
  lite?: boolean;
}
export interface VaneThemeRow { code: string; name: string; pct: number | null; limit_up: number; limit_down: number; up: number; down: number; priced: number; grade: number; pullback_pct: number | null; same?: string[]; leaders: Leader[] }
export interface TodayVaneData {
  strongest: (VaneThemeRow & { rank_limit_up: number; rank_pct: number })[];
  divergent: (VaneThemeRow & { divergence: number })[];
  divergent_base_date: string | null; divergent_reason: string | null;
  market: { indices: { symbol: string; name: string; price: number | null; pct: number | null }[]; indices_reason: string | null;
    weights: { code: string; name: string; pct: number | null; float_cap_yi: number; limit_up: number; limit_down: number; up_ratio: number | null }[] };
  /** 回放的精简帧拼出来的：题材行只有涨幅、涨停跌停家数和等级 */
  lite?: boolean;
}
export interface FrozenGate { slot: "morning" | "closing"; target: string; clock: string; at: string; late: boolean; read: GateRead }
export interface GateData {
  read: GateRead;
  morning: FrozenGate | null; morning_reason: string | null;
  closing: FrozenGate | null; closing_reason: string | null;
  breadth: MarketBreadth;
  strongest: { code: string; name: string; pct: number | null; pullback_pct: number | null; limit_up: number; limit_down: number } | null;
  divergent: { code: string; name: string; pct: number | null; pullback_pct: number | null; limit_up: number; limit_down: number; divergence: number } | null;
  /** 昨日涨停股今天：平均涨跌幅（溢价）、下跌占比、相对日内高点的平均回落 */
  prev_limit_up: { date: string; count: number; priced: number; avg_pct: number | null; median_pct?: number | null; promote_rate?: number | null; down_share: number | null; pullback_pct: number | null } | null;
  mainline: { code: string; name: string; grade: number; limit_up: number; pct: number | null }[];
  notes: string[];
  /** 回放帧拼出来的：只有读数本身（和回放到的 10:30 / 14:30 两帧），没有判据里的广度、题材明细 */
  lite?: boolean;
}
export type ThemesPart = "themes" | "flow" | "ladder" | "dragon" | "vane" | "gate" | "auction";
export interface WatchThemesView {
  date: string; clock: string; phase: Phase; trading_day: boolean | null; quote_day: string | null; session: boolean;
  poll_ms: number; updating: boolean;
  universe: UniverseInfo;
  /** 没要的块是 null（见 parts） */
  themes: BoardBlock<ThemesData> | null;
  flow: BoardBlock<FlowData> | null;
  ladder: BoardBlock<ThemeLadderData> | null;
  dragon: BoardBlock<DragonData> | null;
  vane: BoardBlock<TodayVaneData> | null;
  gate: BoardBlock<GateData> | null;
  auction: BoardBlock<AuctionData> | null;
  source: string;
  /** 每块数据此刻用的源（见文件末尾 DataSourceRow）；旧后端没有 */
  data_sources?: DataSourceRow[];
  /** 各源各接口最近一次的成败、冷却 */
  sources_status?: SourceStatusRow[];
}
export interface MinutePointPct { time: string; pct: number | null; price?: number | null; avg?: number | null }
/** fetched_at：从上游取到的时刻（本机自己算的没有） */
export interface DetailSeries { date: string; source: string; points: MinutePointPct[]; fetched_at?: string }
export interface ThemeDetail {
  kind: "theme"; code: string; name: string;
  /** 答的那天（北京日期） */
  date?: string;
  /** 走势正在后台取：隔一两秒再问 */
  updating?: boolean;
  stat: ThemeStat | null; def: { kind: string; level: number; parent: string | null; parent_name: string | null; parent_overlap: number | null; cross: boolean; members: number };
  members: ThemeMembers | null; members_reason: string | null;
  minute: DetailSeries | null; minute_reason: string | null;
  kline: { bars: { date: string; open: number; close: number; high: number; low: number; volume: number | null }[]; source: string; fetched_at?: string } | null; kline_reason: string | null;
  fund: { date: string; points: { time: string; main_net_yuan: number | null; super_net_yuan: number | null; big_net_yuan: number | null }[]; basis: string; source?: string } | null; fund_reason: string | null;
  history: ThemeDay[];
  /** 逐日历史没取到的原因；旧后端没有 */
  history_reason?: string | null;
  /** 分时、日 K、分钟资金流各自按候补顺序试了哪些源 */
  tried?: DetailTried;
  /** 按名称对上的东财板块 */
  em_board?: { code: string; name: string } | null;
}
export type SealRow = [code: string, seal_fund_yuan: number | null, boards: number, first_seal: string | null, last_seal: string | null, broken_times: number | null];

// ---- 盯盘轮询（shortline_watch 的 POST {action:"poll"}）返回里新增的 events 字段：WatchEvent[]（后端 watch_events.ts）
export type WatchEventKind = "vane_limit" | "market" | "grade" | "new_theme" | "position";
export interface WatchEvent {
  /** 去重键 */
  id: string;
  /** HH:MM:SS */
  ts: string;
  at: string;
  kind: WatchEventKind;
  title: string; msg: string;
  code?: string; theme?: string;
  /** 只和用户自己的持仓有关：页面不要把它放进给 AI 的上下文 */
  personal?: boolean;
}

// ---- 视图 shortline_watch_positions（只在本机，不进 AI 上下文）（后端 watch_positions.ts）
export interface PositionTheme { code: string; name: string; level: number; grade: number; grade_label: string; pct: number | null; limit_up: number; limit_down: number }
export interface PositionRow {
  code: string; name: string; price: number | null; pct: number | null; pnl_pct: number | null;
  market_value_yuan: number | null; day_pnl_yuan: number | null;
  /** 占持仓市值合计的比例 % */
  weight_pct: number | null;
  theme: PositionTheme | null; other_themes: string[];
  health: HealthRead;
}
export interface PositionsView {
  local_only: true; privacy: string;
  quote_day: string | null; as_of: string | null;
  rows: PositionRow[];
  summary: { count: number; priced: number; market_value_yuan: number | null; day_pnl_yuan: number | null; day_pnl_pct: number | null; avg_health: number | null;
    by_theme: { code: string; name: string; weight_pct: number; count: number }[] } | null;
  reason: string | null; notes: string[];
}

// ---- 视图 shortline_watch_replay（后端 watch_replay.ts）
export interface ReplayThemeRow { code: string; name: string; level: 1 | 2; pct: number | null; limit_up: number | null; limit_down: number | null; up_ratio: number | null; grade: number | null; amount_yuan: number | null }
export interface ReplayStockRow { code: string; name: string; pct: number | null; note?: string }
export interface ReplayPoolRow { code: string; name: string; price: number | null; pct: number | null; limit: "up" | "down" | null }
export interface ReplayLadderStock { code: string; name: string; boards: number; label: string; first_seal: string | null; broken_times: number | null; tags: string[]; price: number | null; pct: number | null; limit: "up" | "down" | null }
/** 今日风向标 / 大盘风向标、龙头模式的完整读数：形状同 shortline_watch_themes 的 vane.data / dragon.data（这里不重复声明，避免两个文件互相引用） */
export type ReplayBlock = Record<string, unknown>;
export interface ReplayFrame {
  /** HH:MM */
  t: string;
  at: string;
  rebuilt?: boolean;
  /** 这一帧里哪些读数是近似的、怎么来的 */
  approx?: string[];
  indices: { symbol: string; name: string; price: number | null; pct: number | null }[] | null;
  breadth: { up: number; down: number; flat: number; up_ratio: number | null; limit_up: number; limit_down: number; amount_yuan: number | null; bins: [string, number][] | null } | null;
  themes: ReplayThemeRow[] | null;
  /** 题材涨停（按涨停原因归组的前几栏） */
  theme_limits: { tag: string; limit_up: number; highest: number }[] | null;
  ranks: { gainers: ReplayStockRow[]; losers: ReplayStockRow[]; amount: ReplayStockRow[] } | null;
  flow: { net_in: { code: string; name: string; net_yuan: number }[]; net_out: { code: string; name: string; net_yuan: number }[] } | null;
  gate: { score: number | null; band_label: string | null; verdict_label: string } | null;
  vane: { strongest: ReplayThemeRow[]; divergent: ReplayThemeRow[] } | null;
  dragon: { code: string; name: string; limit_up: number; leaders: { code: string; name: string; roles: string[]; boards: number; pct: number | null }[] }[] | null;
  // ---- 下面是能让面板原样重画的完整读数；回填的帧没有（键不存在）
  /** 盘中面板四块（shortline_watch_board 各块的 data 原样；ranks 每个榜只留前 20，非全市场分组只留前 10） */
  board?: { breadth: BreadthData | null; themes: ThemeLimitsData | null; ranks: RanksData | null; vane: VaneData | null };
  /** 实时连板天梯：今天的涨停梯队和每只此刻的价格、涨幅、在不在涨停价 */
  board_ladder?: { date: string; settled: boolean; total: number; levels: { boards: number; stocks: ReplayLadderStock[] }[] } | null;
  /** 昨日梯队（上一交易日的涨停股）此刻的报价：实时连板天梯、昨日梯队、竞价最强回放时用 */
  cohort?: { sample_date: string; rows: { code: string; name: string; boards: number; label: string; sector: string; price: number | null; pct: number | null; at_limit: boolean | null; limit?: "up" | "down" | null }[] } | null;
  /** 行情池：自选和持有的票此刻的公开报价（不带股数、成本）。只在本机，不进 AI */
  pool?: { personal: true; watch: ReplayPoolRow[]; holdings: ReplayPoolRow[] } | null;
  /** 开仓读数全文（打分明细、绝对规则） */
  gate_read?: GateRead;
  vane_today?: ReplayBlock;
  dragon_today?: ReplayBlock;
}
export interface ReplayPanel { id: string; label: string; supported: boolean; reason: string | null }
export interface ReplayIndexView { days: { date: string; frames: number; first: string | null; last: string | null; rebuilt: number }[]; panels: ReplayPanel[]; start: string }
export interface ReplayDayView { date: string; times: string[]; rebuilt: number; panels: ReplayPanel[]; reason: string | null }
export interface ReplayFrameView {
  date: string; time: string; exact: boolean; frame: ReplayFrame; panels: ReplayPanel[];
  /** 这一分钟（含）之前的个股异动，新的在前，最多 200 条 */
  alerts: WatchAlert[];
  /** 这一分钟（含）之前的盯盘事件（不含持仓那一类：它不进回放），新的在前，最多 200 条 */
  events: WatchEvent[];
  /** 当天定格的竞价榜（09:25 之后的帧才带；那天没有定格就是 null） */
  auction: AuctionData | null;
}

// ---- 视图 shortline_watch_lock / shortline_watch_layouts（后端 watch_store.ts）
export type LockPage = "board" | "feed" | "immersive";
export interface LockWindow { start: string; end: string }
export interface LockConfig { enabled: boolean; windows: LockWindow[]; lunch_locked: boolean; trading_days_only: boolean; pages: Record<LockPage, boolean> }
export type LockRecordKind = "config" | "temp_lock" | "force_unlock";
export interface LockRecord { at: string; kind: LockRecordKind; detail: string; reason: string | null }
export type LockSource = "schedule" | "lunch" | "temp";
export interface LockState {
  locked: boolean; source: LockSource | null;
  /** 封到什么时候（ISO）和它的北京时间 HH:MM */
  until: string | null; until_hm: string | null;
  /** 一句话：现在为什么封着 / 为什么没封 */
  reason: string;
  /** 此刻哪些形态要遮（没封时全是 false） */
  pages: Record<LockPage, boolean>;
  /** 强制解锁到什么时候（没有解锁过或已经过了是 null） */
  unlocked_until: string | null;
  /** 今天是不是交易日；basis 写明是交易日历说的还是按星期几估的 */
  trading_day: boolean; trading_day_basis: "calendar" | "weekday";
  /** 日历没取到、trading_day 是按星期几估的时候写明（节假日可能被当成交易日）；其余是 null */
  trading_day_note?: string | null;
}
export interface LockView { config: LockConfig; state: LockState; temp: { from: string; until: string; reason: string | null } | null; records: LockRecord[]; unlock_phrase: string; unlock_reason_min: number; now: string }
/** 页面的整份版面文档：服务端只看 items 的基本形状，别的原样存 */
export type LayoutDoc = Record<string, unknown> & { items: Record<string, unknown>[] };
export interface Layout { id: string; name: string; version: number; updated_at: string | null; builtin: boolean; doc: LayoutDoc }
export interface LayoutsView { schema: 2; cols: number; default_id: string; layouts: Layout[]; limits: { layouts: number; items: number; doc_bytes: number; name: number } }
export interface LayoutOneView { layout: Layout; is_default: boolean }

// ---- 视图 shortline_watch_config（后端 watch_config.ts）
export interface GradeRule { grade: number; label: string; min_limit_up: number; min_highest: number; min_persist: number }
export interface WatchConfig {
  universe: {
    /** 概念板块成分股多于这个数就不当题材（太宽，是风格 / 属性，不是题材） */
    concept_max_members: number;
    concept_min_members: number;
    /** 名字里含这些词的概念板块不当题材（属性、风格、指数成分、持股类） */
    concept_name_deny: string[];
    /** 东财独有的概念按名称补进题材名单时，名字里含这些词的不补（旧后端没有这一项） */
    em_extra_name_deny?: string[];
    /** 二级题材和它归到的一级行业重合不到这个比例时，标「跨行业」 */
    cross_parent_below: number;
  };
  grades: {
    /** 从高到低：涨停家数达标，并且（最高连板达标 或 持续天数达标）就是这一档；都不满足是 1 档 */
    rules: GradeRule[];
    lowest_label: string;
    /** 一个题材当天涨停家数到这个数，才算「持续」了一天 */
    persist_min_limit_up: number;
    /** 这一档及以上算主线题材；一个都没有时取涨停家数最多的前几个 */
    mainline_min_grade: number;
    mainline_fallback_top: number;
    history_days: number;
  };
  roles: { recent_days: number };
  vane: {
    strongest_top: number; divergent_top: number;
    /** 分歧度 = 上涨与下跌家数里少的一方 ÷ 有报价的家数；到这个数才算分歧 */
    divergent_min: number;
    weight_themes: number;
    /** 盘中首次进入涨停家数前几名、且至少几只涨停，记一次「新题材」；开盘后这个时刻之前不记 */
    new_theme_top: number; new_theme_min_limit_up: number; new_theme_after: string;
  };
  gate: {
    /** 情绪指数的打分项（读数名 → 权重和锚点）：lo 记 0 分、hi 记 100 分（lo 大于 hi 表示越小越好） */
    items: Record<string, { weight: number; lo: number; hi: number }>;
    bands: number[]; band_labels: string[];
    /** 多空日判据；满足 ≥ long_min 条是多头日，满足的加不知道的 ≤ short_max 条是空头日（是条数，不是分数） */
    criteria: { ind: string; op: string; value: number }[];
    long_min: number; short_max: number;
    score_items: Record<string, { weight: number; lo: number; hi: number }>;
    /** 绝对规则：命中任意一条就是 blocked */
    rules: { ind: string; op: string; value: number }[];
    risk_low_min: number; risk_high_max: number;
    morning_at: string; closing_at: string;
  };
  health: { base: number; pct_weight: number; pct_cap: number; above_vwap: number; below_vwap: number; below_open: number; limit_up: number; limit_down: number;
    theme_grade_step: number; theme_limit_down_each: number; theme_limit_down_cap: number; theme_pct_weight: number; theme_pct_cap: number };
  events: {
    index_window_sec: number; index_move_pct: number;
    limit_window_sec: number; limit_up_jump: number; limit_down_jump: number;
    grade_min: number; cooldown_sec: number;
  };
  flow: { top: number; series_top: number };
  auction: { top: number; backfill_candidates: number };
  replay: { keep_days: number; themes_top: number };
}
export interface WatchConfigView { config: WatchConfig; defaults: WatchConfig; customized: boolean; file: string }

// ---- shortline_watch_themes 的 POST {action:"stocks", codes}：一批个股的报价、市值和所属题材（后端 watch_themes.ts 的 watchStocks）
export interface StockRead {
  code: string; name: string; price: number | null; pct: number | null; amount_yuan: number | null;
  float_cap_yuan: number | null;
  /** 总市值（元）：名单快照里的总市值按现价折算，是估算 */
  total_cap_yuan: number | null;
  limit: LimitState;
  theme: { code: string; name: string; level: number; grade: number; grade_label: string; pct: number | null; limit_up: number; limit_down: number } | null;
  other_themes: string[];
}
export interface StocksView { quote_day: string | null; as_of: string | null; rows: StockRead[]; reason: string | null; notes: string[] }

// ---- 视图 shortline_watch_picks：自选题材（后端 watch_store.ts）
export interface ThemePick { code: string; name: string }
export interface PicksView { themes: ThemePick[]; version: number; updated_at: string | null; limits: { themes: number } }

// ---- 取数候补（后端 source_fallback.ts、theme_em_supplement.ts；shortline_watch_themes 的 data_sources / sources_status / flow.tried / detail.tried）
export type SourceId = "tencent" | "em_push2" | "em_relay" | "em_push2ex" | "em_datacenter" | "em_search" | "ths" | "sina" | "szse" | "sse" | "local";
/** 候补顺序里的一个源这一次的情况：used 用了它；failed 试了没取到；cooling 上次失败还在冷却、这次没试；skipped 没轮到或不适用 */
export interface TriedSource { source: SourceId; label: string; state: "used" | "failed" | "cooling" | "skipped"; reason: string | null }
export interface DetailTried { minute: TriedSource[]; kline: TriedSource[]; fund: TriedSource[] }
export interface FlowSwitch { at: string; from: Exclude<FlowSource, "auto">; to: Exclude<FlowSource, "auto"> }
export interface DataSourceRow { block: string; source: string; basis: string | null; note: string | null }
export interface SourceStatusRow {
  source: SourceId; source_label: string; iface: string; iface_label: string; ok: boolean; at: string; reason: string | null;
  /** 冷却到什么时候；没在冷却是 null */
  cool_until: string | null;
  /** 失败后实际改用的源 */
  fallback_to: string | null;
  /** 给人看的一行 */
  text: string;
}
export interface EmSupplementInfo {
  date: string | null; updated_at: string | null; route: string | null;
  /** 按名称对上东财板块的题材数、补进来的东财独有概念数、按东财补了成分的概念数、名字相同但成分对不上的冲突数 */
  mapped: number; extra: number; patched: number; conflicts: number;
  error: string | null; tried_at: string | null; running: boolean; note: string | null;
}
