/**
 * 今日页的读数规则（纯函数，有单测）：页头「此刻」一句话、每章开头的一句话和关键读数、吸顶条核心读数、看板顶栏每个场景的短读数。
 * 都是已经发生的盘面事实，按固定规则拼，不是判断，也不是买卖建议；缺数的段不写，不把缺数写成 0。
 * 🔴 持仓不进这里：读数只用全市场家数、昨日涨停股和异动条数，不碰持仓和浮动盈亏。
 */
import { STAGE_TEXT, type TodayChapterId, type TodayStage } from "./todayBoard.ts";
import type { IntradayResult, LadderWatchRow, Snapshot, WatchThemesView, WatchView } from "./watchTypes.ts";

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

/** 昨日涨停股此刻：取到今天行情的只数、红绿、封住 */
export function ladderNow(rows: readonly LadderWatchRow[]) {
  const today = rows.filter(r => r.today && num(r.pct) != null);
  return {
    total: rows.length, sample: today.length,
    up: today.filter(r => r.pct! > 0).length, down: today.filter(r => r.pct! < 0).length,
    sealed: rows.some(r => r.at_limit !== null) ? rows.filter(r => r.at_limit === true).length : null,
  };
}

export const TODAY_HERO_RULE = "取最新一张盘中时点快照：全市场涨停、炸板、跌停家数和最高板；昨日涨停股今天的中位涨幅和红盘比例。盘前还没有快照时写昨日复盘日和验证条件数。";
export const TODAY_RULES: Record<TodayChapterId, string> = {
  yesterday: "取情绪历史里前一个交易日的读数：涨停、最高连板、炸板率、1进2、昨涨停今日中位。",
  plan: "前一晚写下的验证条件，只列条件；盘中才有读数。昨日梯队按板位分组。",
  auction: "09:25 竞价快照里昨日涨停股的高开比例和中位；竞价最强按此刻涨幅排（昨日梯队不再按竞价涨幅另列一遍，和竞价最强、行情池重复）。",
  band: "最新一张时点快照的全市场读数；昨日涨停股此刻的红绿只数按实时报价算。涨跌分布与量能约 30 秒取一次，口径见面板的 ⓘ。",
  close: "15:00 收盘快照存好、15:30 前后涨停池定稿、18:00 后龙虎榜和两融到齐。涨跌分布与量能是收盘时的读数。",
  path: "后台在 09:25 / 09:35 / 10:00 / 11:30 / 14:00 / 15:00 自动存时点快照；验证条件按每个时点的读数对照预期方向。",
  themes: "题材按涨停原因归组，一只票有几个原因就在几个题材里各算一次；各面板的取数来源、刷新间隔和口径见各自的 ⓘ。都是已经发生的行情，不是推荐。",
  market: "昨日梯队取到今天行情的只数、红绿只数和封住只数；异动按急拉 / 急跌 / 封板 / 开板记，客观行情事件，不是推荐。",
  gate: "开仓管理是按固定规则算出的读数（情绪指数、多空日判据、开仓打分、绝对规则），10:30 / 14:30 各定格一次；持仓管理只在本机计算和显示，不进 AI。历史统计不代表未来收益，不构成投资建议。",
  desk: "题材名单是申万一级、二级行业和滤掉属性类的概念板块，涨跌幅按流通市值加权；资金流取腾讯（可切东财、新浪），各源口径不同；题材天梯的历史按今日名单回算。都是已经发生的行情，不是推荐。",
};

/** 「开仓与持仓」「题材全景」两章的读数：来自题材读数那条轮询（视图 shortline_watch_themes），由页面接上 */
export function themesChapterReadout(id: "gate" | "desk", t: WatchThemesView | null): TodayReadout {
  if (id === "gate") {
    const read = t?.gate?.data?.read;
    if (!read || num(read.score) == null) return EMPTY;
    const parts = [`情绪指数 ${Math.round(read.score!)}（${read.band_label ?? "—"}）`, read.verdict_label];
    return { sentence: `${parts.join("，")}。`, short: `${Math.round(read.score!)} 分`,
      stats: [{ label: "情绪指数", text: String(Math.round(read.score!)) }, { label: "判定", text: read.verdict_label }] };
  }
  const l2 = t?.themes?.data?.level2 ?? [];
  if (!l2.length) return EMPTY;
  const top = [...l2].sort((a, b) => b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99))[0]!;
  return { sentence: `涨停最多的二级题材是${top.name}（涨停 ${top.limit_up}，加权 ${sgn(top.pct)}）。`, short: top.name,
    stats: [{ label: "最强题材", text: top.name }, { label: "涨停", text: String(top.limit_up), tone: "up" }] };
}

function snapshotParts(s: Snapshot | null): { parts: string[]; stats: TodayStat[] } {
  const parts: string[] = [];
  const stats: TodayStat[] = [];
  const live = s?.live;
  if (live && num(live.limit_up) != null) {
    parts.push(`涨停 ${live.limit_up}${num(live.broken) != null ? `、炸板 ${live.broken}` : ""}${num(live.limit_down) != null ? `、跌停 ${live.limit_down}` : ""}${num(live.highest_board) != null ? `，最高 ${live.highest_board} 板` : ""}`);
    stats.push({ label: "涨停", text: String(live.limit_up), tone: "up" });
    if (num(live.broken_rate) != null) stats.push({ label: "炸板率", text: pct(live.broken_rate) });
  }
  if (s && num(s.cohort?.median) != null) {
    parts.push(`昨涨停中位 ${sgn(s.cohort.median)}，${s.slot === "09:25" ? "高开" : "红盘"} ${pct(s.cohort.up_rate)}`);
    stats.push({ label: "昨涨停中位", text: sgn(s.cohort.median), tone: tone(s.cohort.median) });
  }
  return { parts, stats };
}

export function todayChapterReadout(id: TodayChapterId, v: WatchView | null, r: IntradayResult | null): TodayReadout {
  const snap = newestSnapshot(r);
  switch (id) {
    case "band": {
      const { parts, stats } = snapshotParts(snap);
      if (!parts.length) return EMPTY;
      return { sentence: `${snap!.slot} 快照：${parts.join("；")}。`, short: stats[0] ? `涨停 ${stats[0].text}` : snap!.slot, stats };
    }
    case "close": {
      const close = r?.slots.find(s => s.slot === "15:00");
      const saved = close?.state === "saved";
      const { parts, stats } = snapshotParts(close?.snapshot ?? snap);
      return { sentence: `${saved ? "15:00 收盘快照已存" : "收盘快照还没存好"}${parts.length ? `；${parts.join("；")}` : ""}。`, short: saved ? "已存" : "待存", stats };
    }
    case "path": {
      const saved = (r?.slots ?? []).filter(s => s.state === "saved");
      const items = r?.checks.items ?? [];
      const judged = items.flatMap(it => { const last = [...it.points].reverse().find(p => p.verified != null); return last ? [last.verified] : []; });
      const hit = judged.filter(Boolean).length;
      if (!r) return EMPTY;
      const parts = [saved.length ? `已存 ${saved.length} 个时点快照，最新 ${saved.at(-1)!.slot}` : "还没存到时点快照"];
      if (items.length) parts.push(judged.length ? `验证条件 ${items.length} 条，盘中 ${hit}/${judged.length} 条符合预期方向` : `验证条件 ${items.length} 条，还没有读数`);
      else parts.push("昨晚没写验证条件");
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
      const d = v?.ladder?.sample_date ?? r?.checks.set_date;
      if (!d) return EMPTY;
      return { sentence: `前一个交易日是 ${d}${v?.ladder ? `，涨停 ${v.ladder.rows.length} 只，最高 ${v.ladder.highest} 板` : ""}。`, short: d.slice(5),
        stats: v?.ladder ? [{ label: "昨涨停", text: `${v.ladder.rows.length} 只`, tone: "up" }, { label: "最高", text: `${v.ladder.highest} 板` }] : [] };
    }
    case "plan": {
      if (!r) return EMPTY;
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
  const snap = stage === "pre" ? null : stage === "auction" ? r?.auction ?? null : newestSnapshot(r);
  const { parts: read } = snapshotParts(snap);
  if (read.length) parts.push(...read);
  else if (stage === "pre") {
    const d = todayChapterReadout("yesterday", v, r);
    if (d.short) parts.push(`前一个交易日 ${v?.ladder?.sample_date ?? d.short}`);
    if (r) parts.push(r.checks.items.length ? `待验证 ${r.checks.items.length} 条` : "昨晚没写验证条件");
  }
  const median = num(snap?.cohort?.median);
  return { parts, mood: median == null ? null : median > 0 ? "hot" : median < 0 ? "cold" : null };
}

/** 吸顶条 / 看板读数带的核心读数 */
export function todayCore(v: WatchView | null, r: IntradayResult | null): { key: string; label: string; text: string; tone?: "up" | "down" }[] {
  const snap = newestSnapshot(r);
  const live = snap?.live;
  const ls = v?.ladder ? ladderNow(v.ladder.rows) : null;
  return [
    { key: "limitUp", label: "涨停", text: num(live?.limit_up) == null ? "—" : String(live!.limit_up), tone: "up" },
    { key: "limitDown", label: "跌停", text: num(live?.limit_down) == null ? "—" : String(live!.limit_down), tone: "down" },
    { key: "cohort", label: "昨涨停中位", text: sgn(num(snap?.cohort?.median)), tone: tone(num(snap?.cohort?.median)) },
    { key: "ladder", label: "昨涨停红/绿", text: ls && ls.sample ? `${ls.up}/${ls.down}` : "—" },
  ];
}
