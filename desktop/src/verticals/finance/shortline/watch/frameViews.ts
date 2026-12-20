/**
 * 回放帧 → 面板读的那几路数据（纯函数）。后端每分钟落的一帧（视图 shortline_watch_replay 的 frame + alerts + events + auction）
 * 在这里拼回盯盘轮询、盘中面板、题材读数三路的形状，面板照实时的画法画，不用为回放另写一套。
 *
 * 帧分两种：盘中实录的帧带完整读数（board / board_ladder / cohort / pool / gate_read / vane_today / dragon_today），面板能原样重画；
 * 收盘后回填的帧（rebuilt）只有精简读数——能画的画成精简版并标「回填，精简」（数据上带 lite），画不了的那一块写明原因（reason），不拿别的时刻的数冒充。
 */
import type {
  AuctionData, BoardBlock, DragonData, DragonTheme, FlowData, FlowRow, GateData, GateRead, LadderWatchRow, MarketBreadth, ReplayFrame, ReplayFrameView, ReplayThemeRow,
  ThemeLadderData, ThemeLimitsData, ThemeStat, ThemesData, TodayVaneData, VaneThemeRow, WatchBoardView, WatchRow, WatchThemesView, WatchView,
} from "../watchTypes.ts";

export const REBUILT_TAG = "回填，精简";

/** 帧里没有某一块时写的原因 */
export function frameGap(frame: Pick<ReplayFrame, "rebuilt">, what: string): string {
  return frame.rebuilt ? `这一帧是收盘后回填的精简帧，没有${what}` : `这一分钟的帧里没有${what}`;
}

const blockOf = <T,>(data: T | null | undefined, reason: string, at: string): BoardBlock<T> => ({ data: data ?? null, reason: data ? null : reason, as_of: data ? at : null, stale: false });

const GRADE_LABELS = ["", "沉寂", "零星", "活跃", "强势", "主线"];
const gradeLabel = (g: number | null) => (g != null ? GRADE_LABELS[g] ?? "" : "");

/** 帧里的题材行 → 题材榜的一行（帧里没有的列留空值，面板按 lite 不画那几列） */
function statOf(r: ReplayThemeRow): ThemeStat {
  return {
    code: r.code, name: r.name, kind: r.level === 1 ? "industry1" : "concept", level: r.level, parent: null, parent_name: null, cross: false,
    members: 0, priced: 0, limit_up: r.limit_up ?? 0, limit_down: r.limit_down ?? 0, up: 0, down: 0, flat: 0, up_ratio: r.up_ratio,
    pct: r.pct, weighting: null, amount_yuan: r.amount_yuan ?? 0, highest: 0, pullback_pct: null, float_cap_yi: 0,
    persist: 0, grade: r.grade ?? 0, grade_label: gradeLabel(r.grade), prev_grade: null, grade_change: null,
  };
}
const vaneRowOf = (r: ReplayThemeRow): VaneThemeRow => ({
  code: r.code, name: r.name, pct: r.pct, limit_up: r.limit_up ?? 0, limit_down: r.limit_down ?? 0, up: 0, down: 0, priced: 0, grade: r.grade ?? 0, pullback_pct: null, leaders: [],
});

const EMPTY_BREADTH: MarketBreadth = { priced: 0, up: 0, down: 0, flat: 0, up_ratio: null, limit_up: 0, limit_down: 0, vwap_known: 0, above_vwap: 0, above_vwap_ratio: null, open_known: 0, below_open: 0, below_open_ratio: null, median_pct: null, amount_yuan: 0 };

/** 帧里的开仓读数 → 面板读的那份。frozen = 回放到 10:30 / 14:30 之后，那两帧里的读数（当作那一刻的定格） */
export function gateFromFrame(frame: ReplayFrame, frozen: { morning: ReplayFrame | null; closing: ReplayFrame | null } = { morning: null, closing: null }): GateData | null {
  const read: GateRead | null = frame.gate_read ?? (frame.gate && frame.gate.score != null
    ? { score: frame.gate.score, band: null, band_label: frame.gate.band_label, verdict: null, verdict_label: frame.gate.verdict_label, items: [], rules: [], coverage: 0, reason: null } : null);
  if (!read) return null;
  const slot = (f: ReplayFrame | null, which: "morning" | "closing", target: string) => (f?.gate_read ? { slot: which, target, clock: `${f.t}:00`, at: f.at, late: f.t > target, read: f.gate_read } : null);
  const morning = slot(frozen.morning, "morning", "10:30"), closing = slot(frozen.closing, "closing", "14:30");
  const b = frame.breadth;
  return {
    read, morning, morning_reason: morning ? null : frame.t < "10:30" ? "回放还没到 10:30" : "10:30 那一分钟没有带完整读数的帧",
    closing, closing_reason: closing ? null : frame.t < "14:30" ? "回放还没到 14:30" : "14:30 那一分钟没有带完整读数的帧",
    breadth: b ? { ...EMPTY_BREADTH, up: b.up, down: b.down, flat: b.flat, priced: b.up + b.down + b.flat, up_ratio: b.up_ratio, limit_up: b.limit_up, limit_down: b.limit_down, amount_yuan: b.amount_yuan ?? 0 } : EMPTY_BREADTH,
    strongest: null, divergent: null, prev_limit_up: null, mainline: [], notes: [], lite: true,
  };
}

/** 题材天梯：逐日历史不随回放时刻变，用实时视图里的；当日那一列换成帧里这一分钟的等级 */
export function ladderFromFrame(frame: ReplayFrame, date: string, live: ThemeLadderData | null): ThemeLadderData | null {
  if (!live || !frame.themes) return null;
  // 回放的是以前的日子：实时视图的历史里含回放日及之后的日子，截掉
  const keep = live.dates.map((d, i) => (d < date ? i : -1)).filter(i => i >= 0);
  const byCode = new Map(frame.themes.map(t => [t.code, t]));
  return {
    dates: keep.map(i => live.dates[i]!), today: date, settled: false, rule: live.rule,
    rows: live.rows.map(r => {
      const t = byCode.get(r.code);
      const history = keep.map(i => r.history[i]!);
      const prev = history[history.length - 1]?.[0] ?? null;
      return {
        ...r, history,
        today: t && t.grade != null ? { grade: t.grade, label: gradeLabel(t.grade), limit_up: t.limit_up ?? 0, limit_down: t.limit_down ?? 0, highest: 0, persist: 0, pct: t.pct } : null,
        change: t && t.grade != null && prev != null ? t.grade - prev : null,
      };
    }),
    notes: [...live.notes, "回放：当日一列是这一分钟帧里的等级；帧里只留最热的几十个题材，没留的那几行当日写「—」"],
  };
}

function dragonFromFrame(frame: ReplayFrame, date: string): DragonData | null {
  if (frame.dragon_today) return frame.dragon_today as unknown as DragonData;
  if (!frame.dragon) return null;
  const byCode = new Map((frame.themes ?? []).map(t => [t.code, t]));
  const themes: DragonTheme[] = frame.dragon.map(d => {
    const t = byCode.get(d.code);
    return {
      code: d.code, name: d.name, grade: t?.grade ?? 0, grade_label: gradeLabel(t?.grade ?? null), limit_up: d.limit_up, limit_down: t?.limit_down ?? 0, pct: t?.pct ?? null,
      new_entry: false, entered_at: null, tiers: [],
      leaders: d.leaders.map(l => ({ code: l.code, name: l.name, roles: l.roles, facts: [], boards: l.boards, first_seal: null, pct: l.pct, limit: null })),
    };
  });
  return { prev: null, prev_reason: frameGap(frame, "上一交易日的龙头池"), today: { date, themes }, notes: [], lite: true };
}

function vaneFromFrame(frame: ReplayFrame): TodayVaneData | null {
  if (frame.vane_today) return frame.vane_today as unknown as TodayVaneData;
  if (!frame.vane && !frame.indices) return null;
  const level1 = (frame.themes ?? []).filter(t => t.level === 1);
  return {
    strongest: (frame.vane?.strongest ?? []).map(r => ({ ...vaneRowOf(r), rank_limit_up: 0, rank_pct: 0 })),
    divergent: (frame.vane?.divergent ?? []).map(r => ({ ...vaneRowOf(r), divergence: 0 })),
    divergent_base_date: null, divergent_reason: frame.vane?.divergent.length ? null : frameGap(frame, "分歧题材"),
    market: {
      indices: frame.indices ?? [], indices_reason: frame.indices ? null : frameGap(frame, "指数"),
      // 帧里没有流通市值：按成交额从大到小列一级行业
      weights: [...level1].sort((a, b) => (b.amount_yuan ?? 0) - (a.amount_yuan ?? 0)).slice(0, 8)
        .map(t => ({ code: t.code, name: t.name, pct: t.pct, float_cap_yi: 0, limit_up: t.limit_up ?? 0, limit_down: t.limit_down ?? 0, up_ratio: t.up_ratio })),
    },
    lite: true,
  };
}

function flowFromFrame(frame: ReplayFrame, live: FlowData | null): FlowData | null {
  if (!frame.flow) return null;
  const row = (r: { code: string; name: string; net_yuan: number }): FlowRow => ({ code: r.code, name: r.name, level: 2, pct: null, net_yuan: r.net_yuan, in_yuan: null, out_yuan: null, amount_yuan: null });
  const tencent = live?.sources.find(s => s.id === "tencent");
  return {
    source: "tencent", source_label: tencent?.label ?? "腾讯", basis: tencent?.basis ?? "主力 = 超大单 + 大单，净额 = 主力流入 − 主力流出",
    date: null, net_in: frame.flow.net_in.map(row), net_out: frame.flow.net_out.map(row), amount: [], total: frame.flow.net_in.length + frame.flow.net_out.length,
    series: null, series_reason: "回放帧只留净流入、净流出各前 10 名的净额，不带逐分钟序列和成交额榜", sources: live?.sources ?? [], lite: true,
  };
}

export interface FrameViews {
  poll: WatchView;
  board: WatchBoardView;
  themes: WatchThemesView;
  /** 这一帧是收盘后回填的精简帧 */
  rebuilt: boolean;
  approx: string[];
}

/**
 * 一帧 → 三路数据。date = 回放的是哪天；liveThemes = 实时的题材读数（题材天梯的逐日历史、资金流口径说明从它拿）；
 * frozen = 回放时刻过了 10:30 / 14:30 时那两帧（开仓管理的早盘、尾盘定格）。
 */
export function frameViews(fv: ReplayFrameView, liveThemes: WatchThemesView | null, frozen?: { morning: ReplayFrame | null; closing: ReplayFrame | null }): FrameViews {
  const frame = fv.frame, date = fv.date, at = frame.at;
  const clock = `${frame.t}:00`;
  const minute = Number(frame.t.slice(0, 2)) * 60 + Number(frame.t.slice(3));
  const phase = minute < 9 * 60 + 30 ? "auction" as const : minute < 11 * 60 + 30 ? "morning" as const : minute < 13 * 60 ? "lunch" as const : minute < 15 * 60 ? "afternoon" as const : "closed" as const;
  const stamp = `${date.replaceAll("-", "")}${frame.t.replace(":", "")}00`;
  const poolRow = (r: { code: string; name: string; price: number | null; pct: number | null }): WatchRow => ({ code: r.code, name: r.name, price: r.price, pct: r.pct, amount_yuan: null, quote_time: r.price == null ? null : stamp, today: r.price != null });
  const cohortRows: LadderWatchRow[] | null = frame.cohort ? frame.cohort.rows.map(r => ({ ...poolRow(r), boards: r.boards, label: r.label, sector: r.sector, at_limit: r.at_limit, ...(r.limit !== undefined ? { limit: r.limit } : {}) })) : null;
  const poll: WatchView = {
    date, clock, phase, phase_label: "回放", trading_day: true, detecting: false, poll_ms: 60_000, quote_day: date,
    holdings: (frame.pool?.holdings ?? []).map(r => ({ ...poolRow(r), pnl_pct: null })),
    watchlist: (frame.pool?.watch ?? []).map(poolRow),
    ladder: cohortRows && frame.cohort ? { sample_date: frame.cohort.sample_date, quote_date: date, highest: cohortRows.reduce((m, r) => Math.max(m, r.boards), 0), rows: cohortRows } : null,
    turnover: null, bigcap: null, alerts: fv.alerts, events: fv.events, notes: [],
    rules: { surge_pct: 0, window_min: 3, cooldown_min: 0 }, source: "回放帧",
  };

  const liteLimits: ThemeLimitsData | null = frame.theme_limits ? {
    date, prev_date: null, settled: false, total_limit_up: frame.breadth?.limit_up ?? frame.theme_limits.reduce((n, t) => n + t.limit_up, 0), reason_covered: 0,
    reason_note: "", themes: frame.theme_limits.map(t => ({ tag: t.tag, limit_up: t.limit_up, limit_down: null, highest: t.highest, stocks: [] })), priced: 0, lite: true,
  } : null;
  const board: WatchBoardView = {
    date, clock, phase, trading_day: true, quote_day: date, session: phase !== "lunch" && phase !== "closed", poll_ms: 60_000, updating: false,
    breadth: blockOf(frame.board?.breadth, frameGap(frame, "涨跌分布与量能"), at),
    themes: blockOf(frame.board?.themes ?? liteLimits, frameGap(frame, "题材涨停"), at),
    ranks: blockOf(frame.board?.ranks, frameGap(frame, "综合排名"), at),
    vane: blockOf(frame.board?.vane, frameGap(frame, "昨日风向标"), at),
    source: "回放帧",
  };

  const rows = frame.themes ?? [];
  const themesData: ThemesData | null = frame.themes ? {
    date, scanned_at: at, sample: 0, total: { level1: rows.filter(r => r.level === 1).length, level2: rows.filter(r => r.level === 2).length },
    level1: rows.filter(r => r.level === 1).map(statOf), level2: rows.filter(r => r.level === 2).map(statOf), truncated: true,
    notes: ["回放帧里留的是全部一级题材、最热的几十个二级题材和涨跌幅前后各 10 个，不是全部"], lite: true,
  } : null;
  const auction: AuctionData | null = fv.auction;
  const themes: WatchThemesView = {
    date, clock, phase, trading_day: true, quote_day: date, session: board.session, poll_ms: 60_000, updating: false,
    universe: liveThemes?.universe ?? { date: null, built_at: null, counts: null, building: false, stale: false, reason: null, rule: null, source: null },
    themes: blockOf(themesData, frameGap(frame, "题材榜"), at),
    flow: blockOf(flowFromFrame(frame, liveThemes?.flow?.data ?? null), frameGap(frame, "题材资金流向"), at),
    ladder: blockOf(ladderFromFrame(frame, date, liveThemes?.ladder?.data ?? null), frame.themes ? "题材天梯的逐日历史取自实时读数，这次还没取到" : frameGap(frame, "题材等级"), at),
    dragon: blockOf(dragonFromFrame(frame, date), frameGap(frame, "龙头读数"), at),
    vane: blockOf(vaneFromFrame(frame), frameGap(frame, "风向标读数"), at),
    gate: blockOf(gateFromFrame(frame, frozen), frameGap(frame, "开仓读数"), at),
    auction: blockOf(auction, frame.t < "09:25" ? "回放还没到 09:25" : `${date} 09:25 没有定格的竞价榜`, at),
    source: "回放帧",
  };
  return { poll, board, themes, rebuilt: Boolean(frame.rebuilt), approx: frame.approx ?? [] };
}

/** 回放时这个面板要的东西帧里有没有（只管盯盘轮询那一路的几个面板；其余面板的缺口写在各自那一块的 reason 里）。有 → null */
export function panelFrameGap(panelId: string, frame: ReplayFrame): string | null {
  switch (panelId) {
    case "liveLadder": case "ladderNames": case "auctionTop": case "boardFeedback":
      return frame.cohort ? null : frameGap(frame, "昨日涨停股逐只的报价");
    case "pool": case "watchStocks":
      return frame.pool || frame.cohort ? null : frameGap(frame, "自选和行情池的报价");
    default: return null;
  }
}

/** 分时线按回放时刻截断（分时、资金流这类整天一条的线回放时只画到这一分钟） */
export function cutSeries<T extends { time: string }>(points: readonly T[], clock: string | null): T[] {
  return clock ? points.filter(p => p.time.slice(0, 5) <= clock) : [...points];
}
