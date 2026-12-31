/**
 * 今日速览（/companion）的纯计算：现在是一天里的哪一段、首屏写什么、「和我的票有关」怎么合成一条流。
 * 页面在 pages/Companion.tsx。这里只拼已经算好的读数（盯盘轮询、开仓读数、时点快照、快讯、公告、日历），不另算，不经过模型。
 *
 * 🔴 持仓只在本机比对：持仓代码进不了页面上下文和 AI；隐私模式下只因持仓才出现的条目不列。
 */
import { isCnTradingDay, nearTradingDay } from "../../../../../orchestrator/src/finance/cn_trading_days.ts";
import { dayLabel, type CalendarEvent } from "./calendar.ts";
import type { DeskItem } from "../../../../../orchestrator/src/finance/contract/news.ts";
import type { GateData, IntradayResult, LiveNameKind, LiveNames, WatchAlert, WatchView } from "../shortline/watchTypes.ts";
import { nowReading } from "../shortline/todayReadings.ts";
import { topBoardText } from "../shortline/nameLists.ts";
import { feedbackTotals, liveFeedback } from "../shortline/liveFeedback.ts";

export type GlanceStage = "pre" | "auction" | "live" | "closed" | "rest";
export const GLANCE_STAGE_TEXT: Record<GlanceStage, string> = { pre: "盘前", auction: "集合竞价", live: "盘中", closed: "收盘后", rest: "休市" };

/** 交易阶段 → 速览的时段。周末、节假日单独一段（看上一个交易日和下一个交易日）；午休算盘中 */
export function glanceStage(v: Pick<WatchView, "phase" | "trading_day"> | null | undefined): GlanceStage | null {
  if (!v) return null;
  if (v.trading_day === false || v.phase === "weekend") return "rest";
  if (v.phase === "pre_open") return "pre";
  if (v.phase === "auction") return "auction";
  if (v.phase === "closed") return "closed";
  return "live";
}

export interface HeroCell {
  label: string; text: string; tone?: "up" | "down";
  /** 点开看是哪几只：和盯盘页指标带同一份名单 */
  names?: { kind: LiveNameKind; list: LiveNames; at: string | null };
}
export interface GlanceHero {
  /** 一句话：这一段最该知道的事 */
  sentence: string;
  /** 读数说的是哪天（不是今天时写出来，比如休市看上一个交易日） */
  dateNote: string | null;
  cells: HeroCell[];
}

const fin = (x: number | null | undefined): x is number => typeof x === "number" && Number.isFinite(x);
const signed = (x: number | null | undefined, digits = 2) => (fin(x) ? `${x > 0 ? "+" : ""}${x.toFixed(digits)}%` : "—");
const pct = (x: number | null | undefined) => (fin(x) ? `${Math.round(x * 100)}%` : "—");
const tone = (x: number | null | undefined): "up" | "down" | undefined => (fin(x) ? (x > 0 ? "up" : x < 0 ? "down" : undefined) : undefined);
const count = (x: number | null | undefined) => (fin(x) ? String(x) : "—");

/** 情绪指数 + 档位：「54 中性」；没算出来是「—」 */
export const moodText = (g: GateData | null | undefined) =>
  fin(g?.read.score) ? `${Math.round(g!.read.score!)}${g!.read.band_label ? ` ${g!.read.band_label}` : ""}` : "—";

export interface HeroInput {
  stage: GlanceStage;
  v: WatchView | null;
  r: IntradayResult | null;
  gate: GateData | null;
  /** 开仓读数说的是哪一天（休市、盘前是上一个交易日） */
  gateDay: string | null;
  /** 上一个交易日收盘定稿的涨停池读数（近 5 日统计里那一天）：盘前、休市优先用它，和「近 5 个交易日」对得上 */
  settled?: { date: string; limit_up: number | null; highest_board: number | null; broken_rate: number | null; settled?: boolean | null } | null;
  /**
   * 日历上的上一个交易日。交易日 00:00–09:15 题材读数带来的行情日就是今天、开仓读数还没有（gate 是空的），
   * 光靠 gateDay 认不出上一个交易日，首屏会是四个「—」；这时按它对上 settled。
   */
  prevDay?: string | null;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((x, y) => x - y), mid = s.length >> 1;
  return Math.round((s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2) * 100) / 100;
};

/**
 * 竞价时 09:25 那张快照还没存：用盯盘 3 秒一轮的逐只竞价报价现算（和「昨日涨停 · 分板位反馈」同一份），写明定格前会变。
 * 一只竞价报价都没有时 null（照旧写「还没存到」）。
 */
export function auctionNow(v: WatchView | null): GlanceHero | null {
  const f = liveFeedback(v);
  if (!f || f.stage !== "auction" || !f.priced) return null;
  const all = feedbackTotals(f);
  const mid = median(f.details.map((d) => d.ret));
  const topBoard = Math.max(...f.details.map((d) => Number(d.board) || 1));
  const top = [...f.details].filter((d) => (Number(d.board) || 1) === topBoard).sort((x, y) => y.ret - x.ret)[0] ?? null;
  const clock = v?.clock?.slice(0, 5) ?? "";
  return {
    sentence: `竞价 ${clock}：昨日涨停股中位 ${signed(mid)}，高开 ${pct(all.晋级率)}（取到 ${f.priced}/${f.total} 只，09:25 定格前会变）`.replace("竞价 ：", "竞价："),
    dateNote: null,
    cells: [
      { label: "竞价中位", text: signed(mid), tone: tone(mid) },
      { label: "高开占比", text: pct(all.晋级率) },
      { label: "低开超 5%", text: `${all["跌超5%"] + all.跌停} 只` },
      { label: top ? `最高标 ${top.name}` : "最高标", text: signed(top?.ret), tone: tone(top?.ret) },
    ],
  };
}

/** 首屏：一句话 + 三四个读数。都是盯盘那几份读数里取的，取不到写「—」并在句子里说清楚 */
export function glanceHero({ stage, v, r, gate, gateDay, settled, prevDay }: HeroInput): GlanceHero {
  const today = v?.date ?? null;
  const b = gate?.breadth ?? null;
  const prev = gate?.prev_limit_up ?? null;
  // 全市场家数：此刻的盘中情绪或更新的时点快照（中途启动、当天还没快照时也有），和盯盘页指标带同一个数（东财涨停、跌停池，不含 ST）。
  // 开仓读数里的家数按全市场报价数、跌停含 ST，只在上面那份没取到时垫着：
  // 2026-12-25 10:46 同一分钟，盯盘页写跌停 26、这里写 43，多出来的全是 ST
  const now = nowReading(v, r), live = now.live;
  const limitUp = count(live?.limit_up ?? b?.limit_up), limitDown = count(live?.limit_down ?? b?.limit_down);
  const top = topBoardText(now.names?.consec, live?.highest_board);
  const highest = fin(live?.highest_board) ? `${live!.highest_board} 板${top && `（${top}）`}` : "—";
  const downNames = now.names?.limit_down;
  // 昨日涨停股今天的中位涨幅：盘中、收盘后和盯盘页同一份逐只报价；盘前、休市看的是上一个交易日，取那天的开仓读数
  const prevMedian = (stage === "live" || stage === "closed" ? now.median : null) ?? prev?.median_pct ?? null;
  const marketCells: HeroCell[] = [
    { label: "涨停", text: limitUp, tone: "up" },
    { label: "跌停", text: limitDown, tone: "down", ...(downNames?.rows.length ? { names: { kind: "limit_down" as const, list: downNames, at: now.at ?? null } } : {}) },
    { label: "情绪指数", text: moodText(gate) },
    { label: "昨涨停中位", text: signed(prevMedian), tone: tone(prevMedian) },
  ];
  const otherDay = gateDay && today && gateDay !== today ? gateDay : null;

  if (stage === "auction") {
    const a = r?.auction?.cohort ?? null;
    if (!(a && fin(a.median))) {
      const now = auctionNow(v);
      if (now) return now;
    }
    const top = a?.top_boards?.[0] ?? null;
    return {
      sentence: a && fin(a.median)
        ? `竞价：昨日涨停股中位 ${signed(a.median)}，高开 ${pct(a.up_rate)}（取到 ${a.sample}/${a.expected} 只）`
        : "竞价读数还没存到（09:25 那一刻存一张）",
      dateNote: null,
      cells: [
        { label: "竞价中位", text: signed(a?.median), tone: tone(a?.median) },
        { label: "高开占比", text: pct(a?.up_rate) },
        { label: "低开超 5%", text: a ? `${a.deep_loss_5} 只` : "—" },
        { label: top ? `最高标 ${top.name}` : "最高标", text: signed(top?.pct), tone: tone(top?.pct) },
      ],
    };
  }

  // 盘前、休市看上一个交易日：涨停家数、最高板、炸板率用收盘定稿的涨停池（和复盘、「近 5 个交易日」同一个数）。
  // 有定稿时不写跌停：开仓读数里的跌停是按报价数的，和收盘摘要里东财跌停池的家数对不上

  const lastDay = otherDay ?? (stage === "rest" ? gateDay : stage === "pre" ? prevDay ?? null : null);
  const fixed = settled && lastDay && settled.date === lastDay ? settled : null;
  const lastCells: HeroCell[] = [
    { label: "涨停", text: count(fixed ? fixed.limit_up : b?.limit_up), tone: "up" },
    ...(fixed ? [] : [{ label: "跌停", text: count(b?.limit_down), tone: "down" as const }]),
    ...(fixed ? [{ label: "最高板", text: fin(fixed.highest_board) ? `${fixed.highest_board} 板` : "—" }, { label: "炸板率", text: pct(fixed.broken_rate) }] : []),
    // 有定稿读数、开仓读数却没有（交易日开盘前）时，不再摆两个「—」
    ...(gate || !fixed ? [marketCells[2]!, marketCells[3]!] : []),
  ];
  const lastUp = count(fixed ? fixed.limit_up : b?.limit_up);

  if (stage === "pre") {
    const n = r?.checks?.items.length ?? null;
    const parts = [`盘前 ${v?.clock?.slice(0, 5) ?? ""}`.trim()];
    const shown = otherDay ?? (fixed ? lastDay : null);
    if (shown) parts.push(`上个交易日 ${shown}：涨停 ${lastUp}${gate ? `，情绪 ${moodText(gate)}` : fixed ? `，最高 ${fin(fixed.highest_board) ? `${fixed.highest_board} 板` : "—"}，炸板率 ${pct(fixed.broken_rate)}` : ""}`);
    parts.push(n === null ? "验证条件还没读到" : n ? `今天要验证 ${n} 条` : "没写验证条件");
    return { sentence: parts.join(" · "), dateNote: shown, cells: lastCells };
  }

  if (stage === "rest") {
    return {
      sentence: lastDay
        ? `休市 · 上个交易日 ${lastDay}：涨停 ${lastUp}${fixed ? `，最高 ${fin(fixed.highest_board) ? `${fixed.highest_board} 板` : "—"}` : `，跌停 ${count(b?.limit_down)}`}，情绪 ${moodText(gate)}`
        : "休市 · 上个交易日的读数还没取到",
      dateNote: lastDay,
      cells: lastCells,
    };
  }

  // 盘中、收盘后
  const read = gate?.read;
  // 命中绝对规则的，把命中的那条写出来：只写「绝对规则触发」看不出是为什么
  const hit = read?.blocked ? (read.rules ?? []).filter(x => x.hit).map(x => x.label) : [];
  const why = hit.length ? `（${hit[0]}${hit.length > 1 ? ` 等 ${hit.length} 条` : ""}）` : "";
  const tail = [`情绪 ${moodText(gate)}`, ...(read?.verdict_label ? [`开仓判定「${read.verdict_label}」${why}`] : [])];
  // 收盘后涨停池定稿了(约 15:30):涨停、最高板、炸板率用定稿的数,和复盘盘面、「近 5 个交易日」同一个数。
  // 不写跌停和 1进2:开仓读数里的家数按报价数(含 ST 等),盘中情绪那份是东财实时池,都和定稿的口径对不上
  const closedFixed = stage === "closed" && settled && today && settled.date === today && settled.settled !== false ? settled : null;
  if (closedFixed) {
    const top = fin(closedFixed.highest_board) ? `${closedFixed.highest_board} 板` : "—";
    return {
      sentence: `收盘 · 涨停 ${count(closedFixed.limit_up)}，最高 ${top}，炸板率 ${pct(closedFixed.broken_rate)} · ${tail.join("，")}`,
      dateNote: otherDay,
      cells: [
        { label: "涨停", text: count(closedFixed.limit_up), tone: "up" },
        { label: "最高板", text: top },
        { label: "炸板率", text: pct(closedFixed.broken_rate) },
        marketCells[2]!,
        marketCells[3]!,
      ],
    };
  }
  const head = stage === "closed" ? "收盘" : v?.phase === "lunch" ? "上午收盘" : `盘中 ${v?.clock?.slice(0, 5) ?? ""}`.trim();
  const facts = [`涨停 ${limitUp}`, `跌停 ${limitDown}`];
  if (highest !== "—") facts.push(`最高 ${highest}`);
  return {
    // 源站停住、或者手上只有更早的时点快照：写明这几个数是几点的，不当成此刻
    sentence: `${head} · ${facts.join("，")}${now.stale ? `（${now.label}）` : ""} · ${tail.join("，")}`,
    dateNote: otherDay,
    cells: [
      ...marketCells.slice(0, 2),
      { label: "炸板率", text: pct(live?.broken_rate) },
      { label: "1进2", text: pct(live?.promotion_1to2) },
      marketCells[2]!,
      marketCells[3]!,
    ],
  };
}

// ---------------------------------------------------------------- 和我的票有关

export interface MineFiling { code: string; name: string; date: string; title: string; url: string }
export interface MineRow {
  /** 「YYYY-MM-DD HH:MM」（公告只有日子，记成当天 00:00） */
  at: string;
  kind: "异动" | "快讯" | "公告";
  code: string;
  name: string;
  text: string;
  url: string | null;
  /** 这只在持仓里（只在本机显示「持仓」两个字） */
  held: boolean;
}

/**
 * 把我的票的盘中异动、点名它们的快讯、它们的公告合成一条流，新的在前。
 * - 异动一只票只占一行；公告一只票一天只占一行（写最要紧的那份）；快讯逐条列
 * - 自选、持仓都算「我的票」；隐私模式下只在持仓里、不在自选里的不列（和盯盘同一条规矩）
 * - since：只要这一刻之后的（盘前看「上一个交易日收盘以后」）
 */
const KIND_ORDER: Record<MineRow["kind"], number> = { 异动: 0, 快讯: 1, 公告: 2 };

/** 同一天好几份公告时先写哪一份：按标题里的事由从要紧到一般排，都没碰上就写第一份。重组复牌那天一次能发十几份，多半是「符合某某规定的说明」 */
const FILING_FIRST = [/复牌|停牌(?!前)/, /立案|处罚|退市/, /业绩|快报/, /减持|增持|回购/, /预案|重组|收购/, /中标|重大合同/, /风险提示|异常波动/];
const filingRank = (title: string) => {
  const at = /说明$|意见(?:书)?$|决议公告$/.test(title) ? -1 : FILING_FIRST.findIndex(r => r.test(title));
  return at < 0 ? FILING_FIRST.length : at;
};

export function mineStream(input: {
  day: string; alerts: WatchAlert[]; news: DeskItem[]; filings: MineFiling[];
  watch: ReadonlySet<string>; held: ReadonlySet<string>; hide: boolean; since?: string; limit?: number;
}): MineRow[] {
  const { day, watch, held, hide } = input;
  const mine = (code: string) => watch.has(code) || (!hide && held.has(code));
  const rows: MineRow[] = [];
  // 异动一只票一行：写最近那条，后面带今天一共几条。逐条列会把整页刷满（活跃的票一天二三十条），全部的在盯盘页「盘中异动」
  const last = new Map<string, { a: WatchAlert; n: number }>();
  for (const a of input.alerts) {
    if (!mine(a.code)) continue;
    const had = last.get(a.code);
    last.set(a.code, { a: had && had.a.ts >= a.ts ? had.a : a, n: (had?.n ?? 0) + 1 });
  }
  for (const { a, n } of last.values()) {
    const text = (a.msg || `${a.kind}${fin(a.pct) ? ` ${signed(a.pct)}` : ""}`) + (n > 1 ? ` · 今天 ${n} 条` : "");
    rows.push({ at: `${day} ${a.ts.slice(0, 5)}`, kind: "异动", code: a.code, name: a.name, text, url: null, held: held.has(a.code) });
  }
  for (const it of input.news) {
    const hit = it.stocks.find((s) => mine(s.code));
    if (!hit) continue;
    rows.push({ at: it.time.slice(0, 16), kind: "快讯", code: hit.code, name: hit.name, text: it.title, url: it.url || null, held: held.has(hit.code) });
  }
  const filed = new Map<string, MineFiling[]>();
  for (const f of input.filings) {
    if (!mine(f.code)) continue;
    const k = `${f.code}|${f.date.slice(0, 10)}`, had = filed.get(k) ?? [];
    if (!had.some((x) => x.title === f.title)) filed.set(k, [...had, f]);
  }
  for (const list of filed.values()) {
    const f = list.reduce((best, x) => filingRank(x.title) < filingRank(best.title) ? x : best);
    rows.push({ at: `${f.date.slice(0, 10)} 00:00`, kind: "公告", code: f.code, name: f.name, text: f.title + (list.length > 1 ? ` · 同日 ${list.length} 份` : ""), url: f.url || null, held: held.has(f.code) });
  }
  const seen = new Set<string>();
  return rows
    .filter((r) => !input.since || r.at >= input.since.slice(0, 16) || (r.kind === "公告" && r.at.slice(0, 10) >= input.since.slice(0, 10)))
    .filter((r) => { const k = `${r.kind}|${r.code}|${r.text}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => b.at.localeCompare(a.at) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
    .slice(0, input.limit ?? 20);
}

// ---------------------------------------------------------------- 日历：今天 / 下一个交易日

/** 下一个要盯的时点：按交易阶段给；收盘后、休市时是下一个交易日的开盘竞价（按交易所公布的休市安排数，那一年还没公布的写明是估的） */
export function nextMoment(stage: string | null, date: string, clock: string): { at: string; what: string; note: string } {
  const hm = clock.slice(0, 5);
  if (stage === "pre") return { at: "09:15", what: "开盘集合竞价", note: `今天 ${date.slice(5)}` };
  if (stage === "auction") return { at: "09:30", what: "连续竞价开盘", note: `今天 ${date.slice(5)}` };
  if (stage === "live") return hm < "11:30" ? { at: "11:30", what: "上午收盘", note: "下午 13:00 开盘" } : { at: "15:00", what: "收盘", note: "收盘后看复盘" };
  const next = nearTradingDay(date, 1), { main, rel } = dayLabel(next, date);
  return { at: "09:15", what: "开盘集合竞价", note: `${main} · ${rel}${isCnTradingDay(next) === null ? " · 按工作日估计" : ""}` };
}

const TASK_KINDS = new Set(["criterion", "review", "action"]);
export const isTask = (e: CalendarEvent) => TASK_KINDS.has(e.kind);

/**
 * 某一天的日历：公司事件和到期的观察 / 条件 / 待办分开。隐私模式下只在持仓里的公司不列。
 * overdue（过了日子还没处理的）并进待办。
 */
export function dayAgenda(events: CalendarEvent[], overdue: CalendarEvent[], day: string, heldOnly: ReadonlySet<string>, hide: boolean) {
  const visible = (e: CalendarEvent) => !(hide && e.symbol && heldOnly.has(e.symbol));
  const onDay = events.filter((e) => e.date === day && visible(e));
  return {
    company: onDay.filter((e) => !isTask(e)),
    tasks: [...overdue.filter((e) => isTask(e) && visible(e)), ...onDay.filter(isTask)],
  };
}
