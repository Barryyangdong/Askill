/**
 * 今日页的读数规则（纯函数，有单测）：页头「此刻」一句话、每章开头的一句话和关键读数、吸顶条核心读数、看板顶栏每个场景的短读数。
 * 都是已经发生的盘面事实，按固定规则拼，不是判断，也不是买卖建议；缺数的段不写，不把缺数写成 0。
 * 🔴 持仓不进这里：读数只用全市场家数、昨日涨停股和异动条数，不碰持仓和浮动盈亏。
 */
import { STAGE_TEXT, type TodayChapterId, type TodayStage } from "./todayBoard.ts";
import type { IntradayResult, LadderWatchRow, LiveCounts, LiveNameSet, Snapshot, WatchRow, WatchView } from "./watchTypes.ts";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { minuteOf, minuteToPos } from "./watch/replay.ts";
import { hasLadderChange, ladderSession } from "./liveLadder.ts";

export interface TodayStat { label: string; text: string; tone?: "up" | "down"; title?: string }
export interface TodayReadout { sentence: string; short: string; stats: TodayStat[] }
const EMPTY: TodayReadout = { sentence: "", short: "", stats: [] };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const sgn = (v: number | null) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);
const tone = (v: number | null): "up" | "down" | undefined => (v == null || v === 0 ? undefined : v > 0 ? "up" : "down");

/** 后端交易阶段 → 今日页的四种主视图。休市日按「收盘后」看上一个交易日 */
export function stageOf(phase: WatchView["phase"] | null | undefined, tradingDay: boolean | null | undefined): TodayStage {
  if (tradingDay === false || phase === "weekend") return "closed";
  if (phase === "pre_open") return "pre";
  if (phase === "auction") return "auction";
  if (phase === "closed") return "closed";
  return "live";
}

/** 已存时点里最新的一张（有全市场家数的优先） */
export function newestSnapshot(r: IntradayResult | null): Snapshot | null {
  const saved = (r?.slots ?? []).filter(s => s.snapshot).map(s => s.snapshot!);
  return saved.filter(s => s.live).at(-1) ?? saved.at(-1) ?? null;
}

/** 今天不开市：盯盘整页停在上一个交易日收盘 */
export const marketShut = (v: Pick<WatchView, "phase" | "trading_day"> | null | undefined): boolean => v?.trading_day === false || v?.phase === "weekend";

/** 各张名单的逐只报价：休市日那天（quote_day）的照样算数。页面写明了是哪天收盘，不再逐行标「非今日」 */
export function sessionView(v: WatchView): WatchView {
  if (!marketShut(v) || !v.quote_day) return v;
  const day = v.quote_day.replaceAll("-", "");
  const own = <R extends WatchRow>(rows: R[]): R[] => rows.map(r => (r.quote_time?.replaceAll("-", "").startsWith(day) ? { ...r, today: true } : r));
  return { ...v, holdings: own(v.holdings), watchlist: own(v.watchlist),
    ladder: v.ladder && { ...v.ladder, rows: own(v.ladder.rows) },
    turnover: v.turnover && { ...v.turnover, rows: own(v.turnover.rows) },
    bigcap: v.bigcap && { ...v.bigcap, top: own(v.bigcap.top), bottom: own(v.bigcap.bottom) } };
}

/** 这一场的时点快照：平时是今天的；休市日是上一个交易日的（WatchData 的 session，null = 还在取） */
export const sessionSlots = (d: { r: IntradayResult | null; session?: IntradayResult | null }): IntradayResult | null => (d.session === undefined ? d.r : d.session);

/** 昨日涨停股的逐只报价。休市日停在上一个交易日收盘：那天的报价照样算数，不因为不是今天的就整排空着 */
export function sessionRows(v: WatchView | null): readonly LadderWatchRow[] | undefined {
  const rows = v?.ladder?.rows, session = ladderSession(v);
  return rows && session?.frozen ? rows.map(r => (hasLadderChange(r, session) ? { ...r, today: true } : r)) : rows;
}

/** 昨日涨停股此刻：取到今天行情的只数、红绿、封住 */
export function ladderNow(rows: readonly LadderWatchRow[]) {
  const today = rows.filter(r => r.today && num(r.pct) != null);
  return {
    total: rows.length, sample: today.length,
    up: today.filter(r => r.pct! > 0).length, down: today.filter(r => r.pct! < 0).length,
    sealed: rows.some(r => r.at_limit !== null) ? rows.filter(r => r.at_limit === true).length : null,
  };
}

/** 昨日涨停股此刻的中位涨幅和红盘占比：按逐只报价现算（3 秒一刷）；一只今天的报价都没有 = null */
export function ladderCohort(rows: readonly LadderWatchRow[] | undefined): { median: number; up_rate: number; sample: number } | null {
  const pcts = (rows ?? []).filter(r => r.today && num(r.pct) != null).map(r => r.pct!).sort((a, b) => a - b);
  if (!pcts.length) return null;
  const mid = pcts.length >> 1;
  const median = pcts.length % 2 ? pcts[mid]! : (pcts[mid - 1]! + pcts[mid]!) / 2;
  return { median: Math.round(median * 100) / 100, up_rate: pcts.filter(p => p > 0).length / pcts.length, sample: pcts.length };
}

export interface NowReading {
  /** 全市场涨停 / 炸板 / 跌停 / 最高板 / 1进2 */
  live: LiveCounts | null;
  /** 全市场家数出自哪：「此刻 14:39」「14:00 快照」「收盘」「12-25 收盘」（休市日）「14:20 的，正在换新」「停在 14:20，没更新上」，或者为什么还没有 */
  label: string;
  /** 全市场家数不是此刻的：源站停住了、手上只有更早的时点快照，或者今天休市。写成一句话时要带上 label */
  stale: boolean;
  /** 昨日涨停股中位涨幅、红盘占比 */
  median: number | null; up_rate: number | null;
  /** 炸板、跌停、连板是哪几只：只有「此刻」那份带，时点快照只记家数 */
  names?: LiveNameSet | null;
  /** 「此刻」那份取到的时刻（13:49）；用的是时点快照时没有 */
  at?: string | null;
  /** 头一次还在取：该有数、还没到，也没报过没取到 */
  pending?: boolean;
}

/** 盘中约 20 秒一取：隔了这么多交易分钟还是同一份，就是后来一直没取到，不能再叫「此刻」 */
const STUCK_MINUTES = 3;
const tradingPos = (clock: string) => minuteToPos(minuteOf(clock) ?? 0);
/** 14:57 起收盘集合竞价，家数停在那一刻不再取，收盘后一两分钟才有收盘的：都只比到 14:57 */
const stuck = (v: WatchView, at: string): boolean => !["weekend", "pre_open", "auction"].includes(v.phase)
  && Math.min(tradingPos(v.clock), tradingPos("14:57")) - tradingPos(at) >= STUCK_MINUTES;

/**
 * 此刻读数。全市场家数：盯盘轮询带回的「此刻」盘中情绪（20 秒一取）比最新一张时点快照新就用它，否则用快照；
 * 昨涨停中位：逐只报价现算，取不到再用快照。
 * 🔴 时点快照只在各时点之后 8 分钟内存，中途才启动项目的话当天一张都没有 —— 读数不能因此整排空着。
 */
export function nowReading(v: WatchView | null, r: IntradayResult | null): NowReading {
  const snap = newestSnapshot(r);
  const ln = v?.live_now;
  const now = ln?.counts && ln.at ? { counts: ln.counts, at: ln.at } : null;
  const useNow = !!now && (!snap?.live || !(Date.parse(now.at) <= Date.parse(snap.captured_at)));
  const live = useNow ? now!.counts : snap?.live ?? null;
  const nowAt = useNow ? beijingText(now!.at, "time") : "";
  // 休市日带来的是上一个交易日收盘的
  const shut = marketShut(v);
  const past = useNow && shut ? beijingText(now!.at, "md") : null;
  const stale = !!past || (!!v && !!live && stuck(v, useNow ? nowAt : snap!.slot));
  // 隔一阵再打开，先摆上次的、新的正在来：不是没取到
  const coming = v?.updating === true || ln?.waiting === true;
  // 名单 17:00 定稿，之后取全过就不再取：写「此刻 17:04」像是停住了
  const closed = v?.phase === "closed" && nowAt >= "17:00";
  const label = past ? `${past} 收盘` : useNow ? (!stale ? (closed ? "收盘" : `此刻 ${nowAt}`) : coming ? `${nowAt} 的，正在换新` : `停在 ${nowAt}，没更新上`)
    : snap?.live ? `${snap.slot} 快照`
    : !v ? "取数中"
    // 知道上一个交易日是哪天的，正在取它收盘的数；连那天都不知道，才只写休市
    : shut && !v.quote_day ? "今天休市"
    : !shut && (v.phase === "pre_open" || v.phase === "auction") ? "开盘后出数"
    : ln?.reason ?? "取数中";
  const pending = !!v && !live && (shut ? !!v.quote_day : !["pre_open", "auction"].includes(v.phase)) && !ln?.reason;
  const c = ladderCohort(sessionRows(v));
  const median = c ? c.median : num(snap?.cohort?.median);
  const up_rate = c ? c.up_rate : num(snap?.cohort?.up_rate);
  return { live, label, stale, median, up_rate, names: (useNow && ln?.names) || null, at: nowAt || null, pending };
}

export const TODAY_HERO_RULE = "全市场涨停、炸板、跌停家数和最高板取此刻的盘中情绪（东财涨停、炸板、跌停池，不含 ST，约 20 秒一取；比它新的时点快照优先）；昨日涨停股今天的中位涨幅和红盘比例按逐只实时报价算。盘前写昨日复盘日和验证条件数。";


const fromSnapshot = (s: Snapshot | null): NowReading | null =>
  s ? { live: s.live, label: `${s.slot} 快照`, stale: false, median: num(s.cohort?.median), up_rate: num(s.cohort?.up_rate) } : null;

function readingParts(s: NowReading | null, auction = false): { parts: string[]; stats: TodayStat[] } {
  const parts: string[] = [];
  const stats: TodayStat[] = [];
  const live = s?.live;
  if (live && num(live.limit_up) != null) {
    parts.push(`${s!.stale ? `${s!.label}：` : ""}涨停 ${live.limit_up}${num(live.broken) != null ? `、炸板 ${live.broken}` : ""}${num(live.limit_down) != null ? `、跌停 ${live.limit_down}` : ""}${num(live.highest_board) != null ? `，最高 ${live.highest_board} 板` : ""}`);
    stats.push({ label: "涨停", text: String(live.limit_up), tone: "up" });
    if (num(live.broken_rate) != null) stats.push({ label: "炸板率", text: pct(live.broken_rate) });
  }
  if (s && s.median != null) {
    parts.push(`昨涨停中位 ${sgn(s.median)}，${auction ? "高开" : "红盘"} ${pct(s.up_rate)}`);
    stats.push({ label: "昨涨停中位", text: sgn(s.median), tone: tone(s.median) });
  }
  return { parts, stats };
}

export function todayChapterReadout(id: TodayChapterId, v: WatchView | null, r: IntradayResult | null): TodayReadout {
  switch (id) {
    case "band": {
      const now = nowReading(v, r);
      const { parts, stats } = readingParts(now);
      if (!parts.length) return EMPTY;
      const from = now.live ? now.label : "昨日涨停股实时报价";
      return { sentence: `${now.stale ? "" : `${from}：`}${parts.join("；")}。`, short: stats[0] ? `涨停 ${stats[0].text}` : from, stats };
    }
    case "close": {
      const close = r?.slots.find(s => s.slot === "15:00");
      const saved = close?.state === "saved";
      const { parts, stats } = readingParts(close?.snapshot ? fromSnapshot(close.snapshot) : nowReading(v, r));
      return { sentence: `${saved ? "15:00 收盘快照已存" : "收盘快照还没存好"}${parts.length ? `；${parts.join("；")}` : ""}。`, short: saved ? "已存" : "待存", stats };
    }
    case "path": {
      const saved = (r?.slots ?? []).filter(s => s.state === "saved");
      const items = r?.checks?.items ?? [];
      const judged = items.flatMap(it => { const last = [...it.points].reverse().find(p => p.verified != null); return last ? [last.verified] : []; });
      const hit = judged.filter(Boolean).length;
      if (!r) return EMPTY;
      const parts = [saved.length ? `已存 ${saved.length} 个时点快照，最新 ${saved.at(-1)!.slot}` : "还没存到时点快照"];
      if (items.length) parts.push(judged.length ? `验证条件 ${items.length} 条，盘中 ${hit}/${judged.length} 条符合预期方向` : `验证条件 ${items.length} 条，还没有读数`);
      else parts.push(r.checks ? "昨晚没写验证条件" : "验证条件还没读到");
      return { sentence: parts.join("；") + "。", short: saved.length ? `${saved.length} 个时点` : "无快照",
        stats: [{ label: "时点", text: `${saved.length} 个` }, { label: "验证", text: judged.length ? `${hit}/${judged.length}` : `${items.length} 条` }] };
    }
    case "market": {
      if (!v) return EMPTY;
      const ls = v.ladder ? ladderNow(v.ladder.rows) : null;
      const parts: string[] = [];
      if (ls && ls.sample) parts.push(`昨日涨停股取到今天行情 ${ls.sample}/${ls.total} 只：上涨 ${ls.up}、下跌 ${ls.down}${ls.sealed != null ? `、封住 ${ls.sealed}` : ""}`);
      else if (ls) parts.push(`昨日梯队 ${ls.total} 只，今天的行情还没取到`);
      parts.push(v.alerts.length ? `今天记下异动 ${v.alerts.length} 条` : "今天还没记下异动");
      return { sentence: parts.join("；") + "。", short: ls && ls.sample ? `${ls.up}/${ls.down}` : `异动 ${v.alerts.length}`,
        stats: [
          ...(ls && ls.sample ? [{ label: "昨涨停 红/绿", text: `${ls.up}/${ls.down}` }] : []),
          ...(ls && ls.sealed != null ? [{ label: "封住", text: String(ls.sealed), tone: "up" as const }] : []),
          { label: "异动", text: `${v.alerts.length} 条` },
        ] };
    }
    // 「题材与排名」的读数来自另一条轮询（watchBoard.ts 的 boardReadout），由页面接上
    case "themes": case "gate": case "desk": return EMPTY;
    case "yesterday": {
      const d = v?.ladder?.sample_date ?? r?.checks?.set_date;
      if (!d) return EMPTY;
      return { sentence: `前一个交易日是 ${d}${v?.ladder ? `，涨停 ${v.ladder.rows.length} 只，最高 ${v.ladder.highest} 板` : ""}。`, short: d.slice(5),
        stats: v?.ladder ? [{ label: "昨涨停", text: `${v.ladder.rows.length} 只`, tone: "up" }, { label: "最高", text: `${v.ladder.highest} 板` }] : [] };
    }
    case "plan": {
      if (!r?.checks) return EMPTY;
      const n = r.checks.items.length;
      return { sentence: n ? `昨晚写了 ${n} 条验证条件，盘中按时点对照。` : "昨晚没写验证条件。", short: `${n} 条`, stats: [{ label: "条件", text: `${n} 条` }] };
    }
    case "auction": {
      const a = r?.auction;
      if (!a || num(a.cohort?.median) == null) return EMPTY;
      return { sentence: `竞价：昨日涨停股中位 ${sgn(a.cohort.median)}，高开 ${pct(a.cohort.up_rate)}，取到 ${a.cohort.sample}/${a.cohort.expected} 只。`,
        short: sgn(a.cohort.median), stats: [{ label: "竞价中位", text: sgn(a.cohort.median), tone: tone(a.cohort.median) }, { label: "高开", text: pct(a.cohort.up_rate) }] };
    }
  }
}

/** 页头「此刻」：阶段 + 北京时间，再接最新快照的读数（盘前没有快照时写昨日复盘日和验证条件数） */
export function todayConclusion(stage: TodayStage, v: WatchView | null, r: IntradayResult | null): { parts: string[]; mood: "hot" | "cold" | null } {
  const parts: string[] = [];
  parts.push(`${STAGE_TEXT[stage]}${v?.clock ? ` ${v.clock.slice(0, 5)}` : ""}`);
  const now = stage === "pre" ? null : stage === "auction" ? fromSnapshot(r?.auction ?? null) : nowReading(v, r);
  const { parts: read } = readingParts(now, stage === "auction");
  if (read.length) parts.push(...read);
  else if (stage === "pre") {
    const d = todayChapterReadout("yesterday", v, r);
    if (d.short) parts.push(`前一个交易日 ${v?.ladder?.sample_date ?? d.short}`);
    if (r?.checks) parts.push(r.checks.items.length ? `待验证 ${r.checks.items.length} 条` : "昨晚没写验证条件");
  }
  const median = now?.median ?? null;
  return { parts, mood: median == null ? null : median > 0 ? "hot" : median < 0 ? "cold" : null };
}

/** 吸顶条 / 看板读数带的核心读数 */
export function todayCore(v: WatchView | null, r: IntradayResult | null): { key: string; label: string; text: string; tone?: "up" | "down" }[] {
  const { live, median } = nowReading(v, r);
  const ls = v?.ladder ? ladderNow(sessionRows(v)!) : null;
  return [
    { key: "limitUp", label: "涨停", text: num(live?.limit_up) == null ? "—" : String(live!.limit_up), tone: "up" },
    { key: "limitDown", label: "跌停", text: num(live?.limit_down) == null ? "—" : String(live!.limit_down), tone: "down" },
    { key: "cohort", label: "昨涨停中位", text: sgn(median), tone: tone(median) },
    { key: "ladder", label: "昨涨停红/绿", text: ls && ls.sample ? `${ls.up}/${ls.down}` : "—" },
  ];
}
