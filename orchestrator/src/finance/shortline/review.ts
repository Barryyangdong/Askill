/**
 * AI 复盘:情绪周期 / 主线 / 龙头与空间 / 资金 各写一段,最后汇总(定性、要点、昨晚判断回看、自选)并给明日验证提建议。
 * 2026-12-07 从按数据目录分的五段(情绪 / 资金 / 题材 / 龙虎榜 / 龙头)改成按收盘后要回答的问题分段:
 * 原来资料包只有当天的汇总读数(盘面页上全有),各段互相看不见,写出来只是把数再念一遍。现在资料包补了
 * 近 10 个交易日的读数、题材 5 日轮动、连板天梯(谁断了板、去哪了)、题材对应的快讯、昨晚明日验证的对账和自选,
 * 一段里能把同一只票、同一个题材在不同数据里的样子连起来说。
 * 移植自 Vibe AStock v2.0.0 的 review_agent/daily.py + grounding.py(分段、各段看哪些材料、读法边界)。
 *
 * 做法照搬多空辩论(../../debate.ts):
 * - 资料包在开始时取一次,各段共用;每段只看自己那几个端点的证据,用全新会话写,看不到别的段;汇总段只看五段正文。
 * - 每段写完就地核对:数字对不对得上资料包、自己写的算式重算对不对、引的证据编号在不在资料包里。只标不改。
 * 相对 VA 的改动:
 * - VA 让 AI 只写定性文字、数字由页面按引用展示;这里沿用 VR 的数字核对:AI 可以写数字,但要标证据编号,
 *   核对结果和引到的证据行(「查看依据」)一起给人看。
 * - 复盘那天之后的数据不进资料包:两融这类只给最近一段的来源按证据日期过滤;只给当天的来源,复盘旧日子时不取。
 * - 在后台一段段跑(切走页面不会打断),页面按日期查进度;跑完自动存进台账 `shortline_review`,每次一版,不覆盖旧版。
 *   一段都没写成、或用户中途停了,不存。
 * - 每一版记下资料包用到的数据指纹(每个取数单元的证据值摘要、状态、取到的时刻、条数,见 ./review_fingerprint.ts);
 *   之后数据补全、更新过,打开这一版时提示可以重写一版(只读快照比,不取数)。
 * 🔴 资料包只放取数层的确定性数字(和辩论同一条契约);股票名、题材名这类外部文字只在证据行里出现,剥控制字符、限长。
 * 分段跑、核对、存台账这套(launchRun 起)AI 周报(./weekly_review.ts)也用:两边只在资料包和各段提示词上不同。
 * 只用公开数据的段(情绪周期、主线、龙头、资金)同一份资料包、同一个模型写过,再写一版时直接用上一次写好的(./review_shared.ts),
 * 写进新的一版、照样核对;汇总段带自选和明日验证,每次重写。
 */
import crypto from "node:crypto";
import path from "node:path";
import { auditNumbers } from "../../arithmetic.ts";
import { ChatError } from "../../chat.ts";
import { coordination, type Coordination, type Release } from "../../coordination.ts";
import type { LedgerRecord } from "../../ledger.ts";
import { localClock } from "../../notify.ts";
import { claimTokens } from "../../number_fidelity.ts";
import { ServiceError, agentTurnFor, fetchEndpoint, ledgerCheck, ledgerInsertMany, ledgerList, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ, failedNote, pool } from "../schedule.ts";
import { newsReview } from "../news/review.ts";
import { tradeWindow, validDate } from "./history.ts";
import { shortlineVerify } from "./verification.ts";
import { scaledOfEvidence, scaledOfText, shortlineClaims, strictBound, type ScaledValue, type ShortlineClaim } from "./review_numbers.ts";
import { promptRefsWithPrefix, renderPrompt } from "../../prompt_catalog.ts";
import { CITED_MAX, LEGACY_REVIEW_SECTIONS, MAX_CONDITIONS, REVIEW_SECTIONS, SECTION_TEXT_MAX, type ReviewSectionId } from "./review_defs.ts";
import { DIRECTIONS, DIRECTION_LABELS, VERIFY_METRICS, type Direction } from "./verify_metrics.ts";
import { declareDocKind, userStore } from "../../user_store.ts";
import { nowIso } from "../../fsutil.ts";
import type { ReviewDataChange } from "../contract/shortline.ts";
import { readShared, sharable, writeShared, type SharedPlace } from "./review_shared.ts";
import { capRows, dataChanges, periodEnd, printOf, statusOf, upTo, validRows, type Cap, type ChangeMemo, type DataPrint, type PrintStatus } from "./review_fingerprint.ts";

export const LEDGER_KIND = "shortline_review";
/**
 * 复盘、周报各段:照着资料包写,走模型 API 时不要思考过程(按输出计费,比成品长得多);一段成品几百字,汇总段带 json,上限留足。
 * 本机 CLI 大脑不受影响(apiDefaults 只给模型 API)。
 */
export const REVIEW_CONTROLS = { apiDefaults: { thinkingEnabled: false }, maxTokens: 3000 } as const;
/** 日复盘里只用公开数据的段(汇总段带自选和明日验证,不在里面) */
export const SHARED_SECTIONS: readonly ReviewSectionId[] = ["cycle", "mainline", "leader", "capital"];
/** 测试注入的大脑:只给 turn 时不共用(认不出模型);带上 brain 才按模型共用 */
export type AgentInput = TurnFn | { turn: TurnFn; brain: string };
export const agentOf = async (ctx: ServiceContext, body: Record<string, unknown>, given?: AgentInput): Promise<{ turn: TurnFn; brain: string }> =>
  !given ? await agentTurnFor(ctx, body, REVIEW_CONTROLS) : typeof given === "function" ? { turn: given, brain: "" } : given;
/** 一段资料包的上限:太长会把角色指令挤掉;超了截断并在缺口里说 */
export const MAX_DOSSIER = 20000;
/** 每个使用者(数据目录)同时在跑的复盘和周报上限(每段一次 AI 调用,跑满一次要几分钟) */
const MAX_RUNNING = 2;
/** 全站所有使用者合计同时在跑的上限 */
const MAX_RUNNING_TOTAL = 6;
/** 跑完的稿留多久(页面靠它拿到最后的结果和报错;存下来的版本在台账里) */
const KEEP_FINISHED_MS = 30 * 60 * 1000;
/**
 * 正在写 / 刚写完的稿:一份一个文档 `<数据目录>/review-runs/<编号>.json`(进度、正文、报错),几个服务进程都查得到。
 * 资料包和取消开关只在写它的那个进程里。
 */
const RUN_KIND = "review-run";
declareDocKind(RUN_KIND, { dir: "review-runs" });
/** 进度落盘至多这么久一次(跑完必落) */
const PERSIST_MS = 400;
/** 写它的进程多久看一次取消标记(测试可调小) */
export const reviewLimits = { cancelCheckMs: 300 };
const MAX_NOTE = 300;
const FETCH_CONCURRENCY = 3;

// ---------------------------------------------------------------- 资料来源
export interface SourceDef {
  key: string;
  endpoint: string;
  title: string;
  /** 数据指纹里的中文名(「龙虎榜更新过」);不给就用 title 括号前那段 */
  name?: string;
  /** 记录(不同的 record_key)用什么量词数:数据变了能说「首板名单多了 3 只」;不给 = 记录数说不清是什么,不报条数 */
  items?: string;
  args: (date: string) => Record<string, unknown>;
  /** 每个来源最多放几条带 record_key 的记录 */
  cap?: Cap;
  /** 只给当天的来源:复盘旧日子时不取,说明一句 */
  todayOnly?: true;
  /** 一条证据都没拿到时改取这个(口径不同,缺口里说明) */
  fallback?: SourceDef;
  /** 只要这几个字段(其余证据不进资料包;周报每天只看几项,全放会挤爆资料包) */
  keep?: string[];
  /**
   * 不是一个端点、由程序拼出来的来源(近 10 日读数、题材对应快讯、昨晚对账):取不到只记缺口,不挡开工。
   * 背后逐份取的端点能记指纹的(近 10 日读数每天一份),自己交出 prints。
   */
  custom?: (ctx: ServiceContext, date: string, signal: AbortSignal) => Promise<{ evidence: Evidence[]; gaps: string[]; prints?: DataPrint[] }>;
}

/** 近几个交易日的情绪读数(和今天比、给明日验证定阈值) */
const SERIES_DAYS = 10;
const SERIES_NAME = `近 ${SERIES_DAYS} 个交易日的情绪读数`;
/** 一版最多记几个取数单元的指纹(和台账 data_fingerprint 的上限一致;日复盘约 25 个,周报最多 20 个) */
const MAX_PRINTS = 80;

export const SOURCES: Record<string, SourceDef> = {
  emotion: { key: "emotion", endpoint: "cn_shortline_emotion", title: "情绪四项", args: (d) => ({ date: d }) },
  cycle: { key: "cycle", endpoint: "cn_shortline_cycle", title: "情绪周期(近 10 个交易日)", args: (d) => ({ date: d }) },
  facts: { key: "facts", endpoint: "cn_shortline_facts", title: "盘面事实", args: (d) => ({ date: d }), cap: { fields: ["event", "event_ret"], head: 10 } },
  themes: {
    key: "themes", endpoint: "cn_shortline_themes", title: "题材事件树", args: (d) => ({ date: d }), cap: { head: 6 }, items: "个题材",
    // 每个题材只留判断强弱要用的几项(首板只数、跌停只数、末封时间这些盘面页上有,放全了会把龙虎榜挤出资料包)
    keep: ["topic_concentration", "topic_state", "topic_limit_up", "topic_consec_boards", "topic_highest", "topic_broken_rate", "topic_first_seal", "topic_continuation_rate", "topic_members"],
  },
  firstboard: {
    key: "firstboard", endpoint: "cn_shortline_firstboard", title: "首板名单(按首封时间)", args: (d) => ({ date: d }), cap: { head: 10 }, items: "只",
    keep: ["first_board_count", "first_board", "first_board_seal_time", "first_board_broken_times", "first_board_reason"],
  },
  board_ladder: {
    key: "board_ladder", endpoint: "cn_shortline_board_ladder", title: "连板天梯(每档是谁、首封开板、题材串;昨天各档今天没接上的去向)", args: (d) => ({ date: d }),
    // 没接上的按板位从高到低排:留高位的,首板没接上的几十只只留前面几只
    cap: { fields: ["ladder_fell", "ladder_fell_ret"], head: 15 },
  },
  rotation: {
    key: "rotation", endpoint: "cn_shortline_theme_rotation", title: "题材轮动(近 5 个交易日每个题材每天的涨停只数、连续几天)", args: (d) => ({ date: d }), items: "个题材",
    // 按今天涨停只数排:前 8 个是今天的方向,后 4 个是昨天还在、今天没有的;名次和天数都能从每天的只数看出来,不放
    cap: { head: 8, tail: 4 }, keep: ["rotation_topic_limit_up", "rotation_topic_status"],
  },
  turnover: { key: "turnover", endpoint: "cn_shortline_turnover_top", title: "成交额前十", args: (d) => ({ date: d, top: 10 }) },
  trend: { key: "trend", endpoint: "em_market_trend", title: "主要指数与两市成交额", args: (d) => ({ days: 60, end: d }), cap: { fields: ["market_amount_total"], head: 0, tail: 10 } },
  margin: { key: "margin", endpoint: "em_market_margin", title: "两融余额(T 日数据 T+1 才发布)", args: () => ({ days: 10 }) },
  board_flow: {
    key: "board_flow", endpoint: "em_board_fund_flow", title: "行业资金流(东财主力净额)", args: () => ({ board_type: "industry", period: "today", top_n: 20 }), cap: { head: 10 }, todayOnly: true, items: "个行业",
    // 东财列表接口 2026-09 起时常整片取不到;新浪口径是「流入 − 流出」、行业分类也不同,只能单独看
    fallback: {
      key: "board_flow", endpoint: "sina_board_flow", title: "行业资金流(新浪口径,和东财主力净额不能比)", name: "行业资金流（新浪口径）",
      args: () => ({ board_type: "industry" }), cap: { head: 10, tail: 5 }, todayOnly: true, items: "个行业",
    },
  },
  dragon: { key: "dragon", endpoint: "em_daily_dragon_tiger", title: "龙虎榜(按净买额排)", args: (d) => ({ trade_date: d }), cap: { head: 12, tail: 8 }, items: "条" },
  series: { key: "series", endpoint: "cn_shortline_daily", title: `${SERIES_NAME}(和今天比用)`, args: (d) => ({ date: d }), custom: (ctx, d, sg) => fetchSeries(ctx, d, sg) },
  news: { key: "news", endpoint: "news_review", title: "题材对应的快讯(程序按题材标签和点名个股配对,只说明先后)", args: (d) => ({ date: d }), custom: (ctx, d, sg) => fetchNews(ctx, d, sg) },
  verify: { key: "verify", endpoint: "shortline_verify", title: "昨晚写的明日验证,用今天的读数对账", args: (d) => ({ date: d }), custom: (ctx, d, sg) => fetchVerify(ctx, d, sg) },
};
/** 汇总段里「自选」的来源:不取数,从前面取到的连板天梯、首板、龙虎榜、成交额前十里挑出自选股(见 watchHits) */
const WATCH_SOURCE: SourceDef = { key: "watch", endpoint: "watch", title: "当前自选在复盘日出现在哪(只有自选,不含持仓和成交)", args: () => ({}) };

// ---------------------------------------------------------------- 程序拼出来的来源
const SERIES_FIELDS = ["limit_up_count", "ladder_highest", "broken_rate", "money_effect_median_ret", "loss_deep5_count", "promotion_rate"];
const NEWS_THEMES = 8;
const NEWS_PER_THEME = 3;
const WATCH_MAX = 30;

/** 程序拼出来的证据:编号按内容算,同一份内容同一个编号 */
export function synthEvidence(date: string, field: string, record_key: string, value: unknown, unit: string, note?: string, period = date): Evidence {
  const id = `ev-${crypto.createHash("sha1").update([date, field, record_key, String(value), period].join("\u0000")).digest("hex").slice(0, 12)}`;
  return { id, field, value, unit, period, record_key, ...(note ? { note } : {}) };
}

/** 近 N 个交易日的六项情绪读数:今天的数只有和前几天比才有意思 */
async function fetchSeries(ctx: ServiceContext, date: string, signal: AbortSignal): Promise<{ evidence: Evidence[]; gaps: string[]; prints: DataPrint[] }> {
  const { window, gap } = await tradeWindow(ctx, date, SERIES_DAYS, signal);
  const gaps = gap ? [`近 ${SERIES_DAYS} 日读数:${gap}`] : [];
  const days = window.filter((d) => d <= date).slice(-SERIES_DAYS);
  const prints: DataPrint[] = [];
  const rows = await pool(days, FETCH_CONCURRENCY, async (d) => {
    const args = { date: d };
    // 每天一份,逐天记指纹(这几项全用、不截取;没写日期的算那天的)
    const note = (status: PrintStatus, fetched_at: string, got: Evidence[]) => {
      prints.push(printOf({ name: SERIES_NAME, endpoint: "cn_shortline_daily", args, day: d, status, fetched_at }, got, { keep: SERIES_FIELDS, upto: date, fill: d }));
    };
    try {
      const r = await fetchEndpoint(ctx, { endpoint: "cn_shortline_daily", args, consistency: { mode: "prefer_cache" }, signal });
      const env = r.envelope as { status?: string; evidence?: unknown[] };
      if (env?.status === "failed") { gaps.push(`近 ${SERIES_DAYS} 日读数:${d} 没取到(${failedNote(env) || "原因不明"})`); note("failed", r.fetched_at, []); return []; }
      const got = validRows<Evidence>(env?.evidence, SERIES_FIELDS, d);
      note(statusOf(env?.status), r.fetched_at, got);
      return got;
    } catch (e) {
      if (signal.aborted) throw e;
      gaps.push(`近 ${SERIES_DAYS} 日读数:${d} 没取到`);
      note("failed", nowIso(), []);
      return [];
    }
  });
  // 按读数分组、组内按日期排:一项读数十天连着看
  const evidence = rows.flat().sort((a, b) => SERIES_FIELDS.indexOf(a.field) - SERIES_FIELDS.indexOf(b.field) || String(a.period).localeCompare(String(b.period)));
  return { evidence, gaps, prints: prints.sort((a, b) => a.day.localeCompare(b.day)) };
}

/** 收盘消息复盘(news/review.ts)的配对结果:涨停居前的几个题材各配几条快讯;配不上的写明 */
async function fetchNews(ctx: ServiceContext, date: string, signal: AbortSignal): Promise<{ evidence: Evidence[]; gaps: string[] }> {
  const r = await newsReview(ctx, { date }, signal);
  const evidence: Evidence[] = [];
  const top = r.themes.slice(0, NEWS_THEMES);
  for (const t of top) {
    if (!t.news.length) continue;
    for (const n of t.news.slice(0, NEWS_PER_THEME)) {
      evidence.push(synthEvidence(date, "theme_news", t.name, `${n.time.slice(5, 16)} ${n.title}`, "text",
        `程序按${n.via === "题材" ? "题材标签" : "点名个股"}配对;只说明先后,不说明消息导致涨停`));
    }
    if (t.lead_min !== null) evidence.push(synthEvidence(date, "theme_news_lead", t.name, t.lead_min, "分钟", "最早一条消息到这个题材首只封板隔了几分钟"));
  }
  const none = top.filter((t) => !t.news.length).map((t) => t.name);
  // 配不上的题材合成一句:一行行「未找到」只会占地方
  return { evidence, gaps: [...r.notes.map((n) => `题材对应的快讯:${n}`), ...(none.length ? [`题材对应的快讯:${none.join("、")} 没找到对应消息`] : [])] };
}

/** 昨晚写的明日验证用今天的读数对账:汇总要回看昨天的判断对不对 */
async function fetchVerify(ctx: ServiceContext, date: string, signal: AbortSignal): Promise<{ evidence: Evidence[]; gaps: string[] }> {
  const v = await shortlineVerify(ctx, { date }, signal);
  const c = v.check;
  if (!c.available) return { evidence: [], gaps: [`昨晚的明日验证:${c.reason}`] };
  if (!c.results.length) return { evidence: [], gaps: [`昨晚的明日验证:${c.set_date} 晚上没写条件`] };
  const evidence: Evidence[] = [];
  const late = c.results.filter(x => x.late).length;
  for (const x of c.results) {
    if (x.late) continue;
    const verdict = x.verified === null ? "判不了(数据没取到)" : x.verified ? "成立" : "不成立";
    evidence.push(synthEvidence(date, "verify_result", x.label, `${c.set_date} 晚写「${x.direction_label}」,实际${x.actual_label ?? "取不到"},${verdict}`, "text",
      x.reason ? `当时写的理由:${x.reason}` : undefined));
    const unit = x.kind === "rate" ? "小数" : x.unit;
    if (x.prev_value !== null) evidence.push(synthEvidence(date, "verify_prev", x.label, x.prev_value, unit, `${c.set_date} 的读数`, c.set_date));
    if (x.cur_value !== null) evidence.push(synthEvidence(date, "verify_cur", x.label, x.cur_value, unit, `${c.date} 的读数`, c.date));
  }
  if (c.summary.decided && !c.provisional) evidence.push(synthEvidence(date, "verify_hit", "合计", c.summary.hit, "条", `能判的 ${c.summary.decided} 条里成立的条数`));
  const gaps: string[] = [];
  if (late) gaps.push(`明日验证:另有 ${late} 条事后记录,未计入事前判断`);
  if (c.provisional) gaps.push(`明日验证:${c.date} 尚未定稿,仅供暂看,不计入统计`);
  return { evidence, gaps };
}

/**
 * 自选今天出现在哪:从已经取到的连板天梯、首板、龙虎榜、成交额前十里按代码挑(用原证据编号,不另起);
 * 一处都没出现的单列一行。🔴 只读自选(watch),持仓和成交不进 AI。
 */
export function watchHits(symbols: string[], fetched: Map<string, Fetched>, date: string): Fetched {
  const all = [...new Set(symbols.map((x) => /(\d{6})/.exec(x)?.[1]).filter((x): x is string => !!x))];
  const codes = all.slice(0, WATCH_MAX);
  if (!codes.length) return { source: WATCH_SOURCE, evidence: [], gaps: ["自选:还没有自选股"], settled: null };
  const want = new Set(codes);
  const seen = new Set<string>();
  const evidence: Evidence[] = [];
  const gaps: string[] = [];
  if (all.length > codes.length) gaps.push(`当前自选共 ${all.length} 只，仅核对前 ${codes.length} 只`);
  const missing: string[] = [];
  for (const k of ["board_ladder", "firstboard", "dragon", "turnover"]) {
    const f = fetched.get(k);
    const rows = f?.watchRows ?? f?.evidence ?? [];
    if (!rows.length || f?.settled === false || f?.gaps.some(g => !(f.watchRows && g.includes("资料包只放了")))) missing.push(SOURCES[k]!.title.split("(")[0]!);
    for (const e of rows) {
      const end = periodEnd(e);
      if (DATE_RE.test(end) && end !== date) continue;
      const code = /(\d{6})/.exec(String(e.record_key ?? ""))?.[1];
      if (code && want.has(code)) { evidence.push(e); seen.add(code); }
    }
  }
  if (missing.length) gaps.push(`自选:${missing.join("、")}缺失、不全或未定稿，不能断言未上榜`);
  for (const c of codes) if (!seen.has(c)) evidence.push(synthEvidence(date, missing.length ? "watch_unknown" : "watch_quiet", c,
    missing.length ? "已取名单中未匹配，覆盖不足，待核实" : "当日未出现在连板天梯、首板、龙虎榜和成交额前十里", "text"));
  return { source: WATCH_SOURCE, evidence, gaps, settled: null };
}

// ---------------------------------------------------------------- 各段写什么
// 提示词在 prompts/finance/review/(写法、读法边界、各段角色、资料框);这里只按段拼起来
/** 各段共用的写法与读法边界;汇总段的篇幅要求不同 */
const rules = (summary: boolean) => renderPrompt("finance.review.rules", {
  length_rule: renderPrompt(summary ? "finance.review.length-summary" : "finance.review.length-section"),
});

interface SectionDef { id: ReviewSectionId; sources: string[]; desc: string; prompt: () => string }

const SECTIONS: SectionDef[] = [
  {
    id: "cycle", sources: ["emotion", "series", "cycle", "facts"], desc: "处在情绪周期哪个阶段、赚钱和亏钱哪边占上风、亏钱效应集中在哪",
    prompt: () => renderPrompt("finance.review.section-cycle"),
  },
  {
    id: "mainline", sources: ["rotation", "news", "themes", "dragon", "firstboard"], desc: "最强的方向是谁、第几天了、有没有消息、龙虎榜在买还是在卖",
    prompt: () => renderPrompt("finance.review.section-mainline"),
  },
  {
    id: "leader", sources: ["board_ladder", "emotion"], desc: "最高标是谁、属于哪条线、空间被谁压住、梯队有没有断层",
    prompt: () => renderPrompt("finance.review.section-leader"),
  },
  {
    id: "capital", sources: ["trend", "margin", "turnover", "board_flow"], desc: "成交和融资在加还是在减、最活跃的票是涨是跌",
    prompt: () => renderPrompt("finance.review.section-capital"),
  },
  {
    // 汇总除了前面几段的正文,还有自己的小资料包:昨晚判断的对账、自选、近 10 日读数(给明日验证定阈值)
    id: "summary", sources: ["verify", "watch", "series"], desc: "一句话定性、三条要点、昨晚的判断对不对、自选、明天看什么",
    prompt: () => renderPrompt("finance.review.section-summary", {
      max_conditions: String(MAX_CONDITIONS),
      metric_list: VERIFY_METRICS.map((m) => `\n- ${m.key}:${m.label}(${m.kind === "count" ? `差 ${Math.max(1, Math.ceil(m.eps))}${m.unit}以上` : m.kind === "pct" ? `变动超过 ${m.eps} 个百分点` : `变动超过 ${Math.round(m.eps * 100)} 个百分点`}才算升降)`).join(""),
    }),
  },
];
const LABEL = new Map(REVIEW_SECTIONS.map((s) => [s.id, s.label]));
/** 读旧记录用:旧版五段式的名字(记录里存了 label,这里只兜底) */
const ANY_LABEL = new Map<string, string>([...LEGACY_REVIEW_SECTIONS.map((s) => [s.id, s.label] as const), ...REVIEW_SECTIONS.map((s) => [s.id, s.label] as const)]);

// ---------------------------------------------------------------- 资料包
export interface Evidence { id: string; field: string; value: unknown; unit?: string; period?: string; record_key?: string; note?: string }
export interface Fetched {
  watchRows?: Evidence[]; source: SourceDef; evidence: Evidence[]; gaps: string[]; settled: boolean | null;
  /** 这个来源背后各个取数单元的指纹(存这一版时一起存,见 review_fingerprint.ts);程序拼的、没去取的没有 */
  prints?: DataPrint[];
}
export interface Dossier {
  text: string; count: number; values: number[];
  /** 同一批出处带上单位量级:核对正文用它(严格比,不再七种倍率乱试) */
  scaled: ScaledValue[];
  lines: Map<string, string>; gaps: string[];
}
export { shortlineClaims, type ScaledValue };

export function safeNote(v: unknown): string {
  const t = String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t.length > MAX_NOTE ? `${t.slice(0, MAX_NOTE)}…` : t;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 一个来源的证据:去掉复盘那天之后的,再按 cap 只留前后几条记录。被去掉的数一律写进缺口 —— 悄悄少一半证据,
 * 写出来照样像一篇完整的复盘。挑法本身(upTo、capRows)和数据指纹共用:查看时按同一套挑法比。
 */
export function selectEvidence(src: Pick<SourceDef, "title" | "cap">, raw: Evidence[], date: string): { kept: Evidence[]; gaps: string[] } {
  const gaps: string[] = [];
  const inRange = upTo(raw, date);
  if (raw.length && !inRange.length) return { kept: [], gaps: [`${src.title}:只有 ${date} 之后的数据,不用`] };
  if (inRange.length < raw.length) gaps.push(`${src.title}:去掉了 ${raw.length - inRange.length} 条 ${date} 之后的数据`);
  const cap = src.cap;
  const c = capRows(inRange, cap);
  if (cap && c.kept < c.total) {
    const tail = cap.tail ?? 0;
    gaps.push(`${src.title}:共 ${c.total} 条记录,资料包只放了${cap.head ? `前 ${cap.head} 条` : ""}${cap.head && tail ? "和" : ""}${tail ? `后 ${tail} 条` : ""},其余 ${c.total - c.kept} 条没放进来`);
  }
  return { kept: c.rows, gaps };
}

const unitText = (u: unknown) => {
  const s = String(u ?? "");
  if (!s || ["n/a", "text", "date"].includes(s)) return "";
  return s === "小数" ? "(小数)" : s;
};

/**
 * 证据值的写法。封板时间是 6 位 HHMMSS 文字(「133925」),写成 13:39:25:模型照这个写,
 * 核对正文时两边按同一种写法取数;不转的话模型写对了的时刻全被记成「没有交代出处」(VA 复盘实跑 2026-10-10,题材段 9 个)。
 */
function valueText(e: Evidence): string {
  const v = safeNote(e.value);
  return /HHMMSS/.test(String(e.note ?? "")) && /^\d{6}$/.test(v) ? `${v.slice(0, 2)}:${v.slice(2, 4)}:${v.slice(4)}` : v;
}

/** 一条证据在「查看依据」里的写法(资料包里省掉复盘日当天的日期和重复的说明) */
export function evidenceLine(e: Evidence, opts: { note?: boolean; omitPeriod?: string } = {}): string {
  const key = e.record_key ? `${safeNote(e.record_key)} ` : "";
  const note = opts.note !== false && e.note ? ` — ${safeNote(e.note)}` : "";
  const period = e.period && e.period === opts.omitPeriod ? "" : ` (${e.period ?? "日期不明"})`;
  return `${key}${e.field} = ${valueText(e)}${unitText(e.unit)}${period} [${e.id}]${note}`;
}

/**
 * 资料包里写成文字的数也是出处:上榜理由「日涨幅达到15%」、首封时间「13:39:25」(见 valueText)、缺口「其余 52 条没放进来」。
 * 模型看得到、照着写,只收数值字段的话这些全被记成「没有交代出处」(VA 复盘实跑 2026-10-10,龙虎榜段几乎都是这种)。
 * 用和核对正文同一个取数规则(claimTokens),两边对得上;日期、代码、证据编号照样不算数。
 */
const textNumbers = (t: string) => (t ? claimTokens(t).map((x) => x.n) : []);

/**
 * 把几个来源拼成一段的资料包。省篇幅(意思不变):同一来源里同一字段的同一句说明只写第一次;日期是复盘日当天的不写。
 * 「查看依据」用的原行(lines)保留完整写法。
 */
export function renderDossier(parts: Fetched[], date: string): Dossier {
  const out: string[] = [];
  const values: number[] = [];
  const scaled: ScaledValue[] = [];
  const lines = new Map<string, string>();
  const gaps: string[] = [];
  let count = 0;
  for (const p of parts) {
    gaps.push(...p.gaps);
    if (!p.evidence.length) continue;
    out.push(`### ${p.source.title}`);
    const seen = new Set<string>();
    for (const e of p.evidence) {
      count++;
      if (typeof e.value === "number" && Number.isFinite(e.value)) { values.push(e.value); scaled.push(scaledOfEvidence(e.value, e.unit)); }
      else { values.push(...textNumbers(valueText(e))); scaled.push(...scaledOfText(valueText(e))); }
      values.push(...textNumbers(safeNote(e.record_key)), ...textNumbers(safeNote(e.note)));
      scaled.push(...scaledOfText(safeNote(e.record_key)), ...scaledOfText(safeNote(e.note)));
      lines.set(e.id, evidenceLine(e));
      const k = `${e.field}\u0000${safeNote(e.note)}`;
      out.push(`- ${evidenceLine(e, { note: !seen.has(k), omitPeriod: date })}`);
      seen.add(k);
    }
  }
  values.push(...gaps.flatMap(textNumbers));
  scaled.push(...gaps.flatMap(scaledOfText));
  let text = out.join("\n");
  if (text.length > MAX_DOSSIER) {
    text = `${text.slice(0, MAX_DOSSIER)}\n…(资料包过长已截断,后面的证据没进来)`;
    gaps.push(`资料包超过 ${MAX_DOSSIER} 字已截断,后面的证据没进这一段`);
  }
  return { text, count, values, scaled, lines, gaps };
}

export async function fetchSource(ctx: ServiceContext, src: SourceDef, date: string, today: string, signal: AbortSignal): Promise<Fetched> {
  const r = await fetchOne(ctx, src, date, today, signal);
  if (r.evidence.length || !src.fallback || (src.todayOnly && date !== today)) return r;
  const b = await fetchOne(ctx, src.fallback, date, today, signal);
  // 改用了候补:主来源那份的指纹带上全名(「行业资金流（东财主力净额）现在取到了」),和候补那份分开说
  const primary = (r.prints ?? []).map((p) => (b.evidence.length ? { ...p, name: src.title.replace(/\(/g, "（").replace(/\)/g, "）") } : p));
  return { ...b, source: { ...b.source, key: src.key }, gaps: [...r.gaps, ...(b.evidence.length ? [`改用${src.fallback.title}`] : []), ...b.gaps], prints: [...primary, ...(b.prints ?? [])] };
}

/** 数据指纹里这个来源叫什么 */
const nameOf = (src: SourceDef) => src.name ?? src.title.split("(")[0]!.trim();

async function fetchOne(ctx: ServiceContext, src: SourceDef, date: string, today: string, signal: AbortSignal): Promise<Fetched> {
  if (src.custom) {
    try {
      const r = await src.custom(ctx, date, signal);
      const { kept, gaps } = selectEvidence(src, r.evidence, date);
      return { source: src, evidence: kept, gaps: [...r.gaps, ...gaps], settled: null, ...(r.prints ? { prints: r.prints } : {}) };
    } catch (e) {
      if (signal.aborted) throw e;
      return { source: src, evidence: [], gaps: [`${src.title}:没取到(${safeNote(e instanceof Error ? e.message : String(e)).slice(0, 120)})`], settled: null };
    }
  }
  if (src.todayOnly && date !== today) return { source: src, evidence: [], gaps: [`${src.title}:这个来源只给当天,复盘 ${date} 时没有`], settled: null };
  const args = src.args(date);
  // 这一份的指纹:用到的就是下面 selectEvidence 留下的那几条(同一套挑法,存下来查看时照着比)
  const print = (status: PrintStatus, fetched_at: string, raw: Evidence[]): DataPrint[] => [printOf(
    { name: nameOf(src), endpoint: src.endpoint, args, day: date, status, fetched_at, ...(src.items ? { unit: src.items } : {}) },
    raw, { ...(src.keep ? { keep: src.keep } : {}), ...(src.cap ? { cap: src.cap } : {}), upto: date },
  )];
  try {
    const r = await fetchEndpoint(ctx, { endpoint: src.endpoint, args, consistency: { mode: "prefer_cache" }, signal });
    const env = r.envelope as { status?: string; evidence?: unknown[]; extra?: { degraded?: unknown; settled?: unknown } };
    const settled = typeof env?.extra?.settled === "boolean" ? env.extra.settled : null;
    if (env?.status === "failed") return { source: src, evidence: [], gaps: [`${src.title}:没取到(${failedNote(env) || "原因不明"})`], settled, prints: print("failed", r.fetched_at, []) };
    const raw = validRows<Evidence>(env?.evidence, src.keep);
    const { kept, gaps } = selectEvidence(src, raw, date);
    if (env?.status === "partial") gaps.unshift(`${src.title}:不完整${typeof env.extra?.degraded === "string" && env.extra.degraded ? `(${safeNote(env.extra.degraded)})` : ""}`);
    // 短名单仅用于通用段落。个人匹配保留同一交易日的完整公开名单，绝不往公共缓存写用户代码。
    const watchRows = ["board_ladder", "firstboard", "dragon", "turnover"].includes(src.key)
      ? raw.filter(e => !DATE_RE.test(periodEnd(e)) || periodEnd(e) === date) : undefined;
    return { source: src, evidence: kept, gaps, settled, prints: print(statusOf(env?.status), r.fetched_at, raw), ...(watchRows ? { watchRows } : {}) };
  } catch (e) {
    if (signal.aborted) throw e;
    return { source: src, evidence: [], gaps: [`${src.title}:没取到(${safeNote(e instanceof Error ? e.message : String(e)).slice(0, 120)})`], settled: null, prints: print("failed", nowIso(), []) };
  }
}

// ---------------------------------------------------------------- 核对
export interface Audit { total: number; bound: number; derived: number; loose: number; bad_math: { raw: string; stated: number; recomputed: number; percent: boolean }[] }

/**
 * 正文数字核对。🔴 用严格规则(见 review_numbers.ts):计数整数相等、万 / 亿不互换、正负号一致、全角和中文数字照样核。
 * 只给数字(旧调用方)时按「单位不明」处理。
 */
export function auditText(text: string, known: readonly (number | ScaledValue)[]): Audit {
  const pool: ScaledValue[] = known.map((k) => (typeof k === "number" ? { v: k, scale: null } : k));
  const a = auditNumbers<ScaledValue, ShortlineClaim>(text, pool, shortlineClaims, () => false, strictBound);
  return {
    total: a.total, bound: a.bound, derived: a.derived, loose: a.loose.length,
    bad_math: a.badMath.slice(0, 20).map((c) => ({ raw: c.raw.slice(0, 200), stated: c.stated, recomputed: c.recomputed, percent: c.percent })),
  };
}

/** 正文里引到的证据编号:在资料包里的给出原行(「查看依据」),不在的单列 —— 编出来的编号和编出来的数一样要让人看见 */
export function citationsOf(text: string, lines: Map<string, string>): { cited: { id: string; line: string }[]; unknown: string[] } {
  const ids = [...new Set([...text.matchAll(/ev-[0-9a-f]{6,}/g)].map((m) => m[0]))];
  return {
    cited: ids.filter((id) => lines.has(id)).slice(0, CITED_MAX).map((id) => ({ id, line: lines.get(id)!.slice(0, 600) })),
    unknown: ids.filter((id) => !lines.has(id)).slice(0, 40),
  };
}

export interface Condition { metric: string; direction: Direction; reason: string }
const METRIC_KEYS = new Set(VERIFY_METRICS.map((m) => m.key));

/** 汇总段最后那个 json 代码块:拆出来、逐条校验;不合格的丢掉并说明。正文里不再显示这个代码块 */
export function parseConditions(text: string): { body: string; conditions: Condition[]; note: string } {
  const blocks = [...text.matchAll(/```(?:json)?[ \t]*\n?([\s\S]*?)```/g)];
  const m = blocks[blocks.length - 1];
  if (!m) return { body: text.trim(), conditions: [], note: "AI 没给明日验证建议" };
  const body = (text.slice(0, m.index) + text.slice(m.index! + m[0].length)).trim();
  let raw: unknown;
  try { raw = JSON.parse(m[1]!); } catch { return { body, conditions: [], note: "AI 给的明日验证建议格式不对,没采用" }; }
  if (!Array.isArray(raw)) return { body, conditions: [], note: "AI 给的明日验证建议格式不对,没采用" };
  const out: Condition[] = [];
  let dropped = 0;
  for (const x of raw) {
    const o = (x && typeof x === "object" && !Array.isArray(x) ? x : {}) as Record<string, unknown>;
    const metric = typeof o.metric === "string" ? o.metric.trim() : "";
    const direction = typeof o.direction === "string" ? o.direction.trim() : "";
    if (!METRIC_KEYS.has(metric) || !(DIRECTIONS as string[]).includes(direction) || out.some((c) => c.metric === metric)) { dropped++; continue; }
    out.push({ metric, direction: direction as Direction, reason: (typeof o.reason === "string" ? o.reason : "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200) });
  }
  if (out.length > MAX_CONDITIONS) { dropped += out.length - MAX_CONDITIONS; out.length = MAX_CONDITIONS; }
  return { body, conditions: out, note: dropped ? `另有 ${dropped} 条建议不在读数清单里、方向不对、重复或超出 ${MAX_CONDITIONS} 条,没采用` : "" };
}

/** 交来的是不是一篇中文正文(去掉证据编号和网址再数字数;和辩论同一判据) */
export function formatOk(text: string): boolean {
  if (!text.trim()) return false;
  const prose = text.replace(/\bev-[A-Za-z0-9_-]+\b|https?:\/\/\S+|```[\s\S]*?```/g, "");
  const han = (prose.match(/\p{Script=Han}/gu) ?? []).length;
  const latin = (prose.match(/[a-z]/gi) ?? []).length;
  return han > 0 && han >= latin * 0.2;
}

// ---------------------------------------------------------------- 一次复盘
export type StageStatus = "pending" | "running" | "done" | "failed" | "skipped" | "cancelled";
export interface StageState {
  /** 日复盘是 ReviewSectionId,周报是 WeeklySectionId;汇总段两边都叫 summary */
  id: string; label: string; desc: string; status: StageStatus;
  text: string; error?: string; evidence_count: number;
  audit?: Audit; cited?: { id: string; line: string }[]; unknown_cites?: string[];
}
export interface ReviewRun {
  id: string; date: string; settled: boolean | null; ai: string; started_at: string; finished_at: string | null;
  stages: StageState[]; gaps: string[];
  conditions: Condition[]; conditions_note: string;
  done: boolean;
  outcome: "running" | "completed" | "completed_with_errors" | "failed" | "cancelled";
  saved_id: string | null; save_error: string | null;
}
export interface Session extends Omit<ReviewRun, "outcome"> {
  /** 发起者的数据目录:查、停、名额都只在同一个数据目录里算 */
  scope: string;
  spec: RunSpec;
  /** 写这份稿的大脑(runtimeBrainLabel);测试注入的 turn 没有 */
  model?: string;
  dossiers: Map<string, Dossier>;
  /** 资料包用到的数据指纹(存这一版时一起存;页面打开时拿它和现在的快照比) */
  prints?: DataPrint[];
  abort: AbortController;
  finishedAt: number | null;
  finished: Promise<void>;
  /** 进度变了:排一次落盘(节流) */
  changed: () => void;
}
/** 落盘的那份:页面要看的状态 + 归属(哪种稿、哪一组)和写完的时刻 */
interface StoredRun extends Omit<ReviewRun, "outcome"> { kind: string; group: string; finishedAt: number | null }
export type TurnFn = (message: string, session: string, signal?: AbortSignal) => Promise<string>;

/** 一种分段 AI 稿(日复盘 / 周报)跟别的不一样的地方;分段跑、核对、存台账共用 */
export interface RunSpec {
  /** 存进哪个台账种类 */
  kind: string;
  /** 同一份稿归在哪(日复盘 = 日期,周报 = 那周的周一):同一组不能同时写两份,视图按它列进度 */
  group: string;
  /** 报错里的称呼:「复盘」「周报」 */
  noun: string;
  /** 一段的提示词(汇总段也由它拼) */
  message: (s: Session, st: StageState) => string;
  /** 汇总段末尾带明日验证建议(json 代码块,拆出来单存) */
  conditions: boolean;
  /** 前面各段都没写成时汇总段的说明 */
  summarySkip: string;
  /** 存台账时额外的字段(周报的 week_start、days) */
  extra: Record<string, unknown>;
  /** 这种稿用到的提示词版本(promptRef),存台账时一并记下 */
  promptRefs: string[];
  /** 只用公开数据的段,同一份资料包再写一版时用上次写好的(见 ./review_shared.ts);不给 = 每段都重写 */
  share?: SharedPlace;
}

/** 本进程里正在写 / 刚写完的(带资料包和取消开关);别的进程写的只在文档里 */
const sessions = new Map<string, Session>();
const scopeOf = (ctx: Pick<ServiceContext, "dataRoot">): string => path.resolve(ctx.dataRoot);
/** 这个使用者的占位与标记 */
const userCoord = (ctx: Pick<ServiceContext, "dataRoot">): Coordination => coordination(ctx.dataRoot);
/** 全站共用的占位(全站名额):范围是共用数据根,本机版就是数据目录 */
const sharedCoord = (ctx: Pick<ServiceContext, "dataRoot">): Coordination => coordination(ctx.dataRoot);
/** 一份稿从开写占到跑完落盘(别的进程据此判断它是不是真在写) */
const runHold = (id: string) => `review/run/${id}`;
/** 同一组(同一天 / 同一周)同时只写一份 */
const groupHold = (kind: string, group: string) => `review/group/${kind}/${group}`;
/** 每个使用者同时写的名额(日复盘和周报合计) */
const SLOT_HOLD = "review/slot";
/** 全站同时写的名额 */
const SLOT_ALL_HOLD = "review/slot-all";
/** 停一份稿的标记:谁都可以放,写它的进程看到就停 */
const cancelFlag = (id: string) => `review/cancel/${id}`;
const ORPHANED = "写这份稿的服务进程已中断,没写完";

function sweep(now = Date.now()): void {
  for (const [k, s] of sessions) if (s.finishedAt !== null && now - s.finishedAt > KEEP_FINISHED_MS) sessions.delete(k);
}

function storedOf(s: Session): StoredRun {
  const { outcome: _outcome, ...state } = project(s);
  return { ...state, kind: s.spec.kind, group: s.spec.group, finishedAt: s.finishedAt };
}
function parseRun(body: string | null | undefined): StoredRun | null {
  if (!body) return null;
  try { const r = JSON.parse(body) as StoredRun; return r && typeof r.id === "string" && Array.isArray(r.stages) && typeof r.kind === "string" ? r : null; } catch { return null; }
}
const expired = (r: StoredRun, now: number) => r.done && r.finishedAt !== null && now - r.finishedAt > KEEP_FINISHED_MS;

/** 读一份落盘的稿:过期的删掉当没有;标着在写、但没人占着的(那个进程没了)改成失败 */
async function readRun(ctx: Pick<ServiceContext, "dataRoot">, id: string, now = Date.now()): Promise<StoredRun | null> {
  const docs = userStore(ctx.dataRoot).docs;
  let r: StoredRun | null;
  try { r = parseRun((await docs.get(RUN_KIND, id))?.body); } catch { return null; }
  if (!r) return null;
  if (expired(r, now)) { await docs.remove(RUN_KIND, id).catch(() => false); return null; }
  if (!r.done && !(await userCoord(ctx).held(runHold(id)))) {
    return docs.update(RUN_KIND, id, (cur) => {
      const x = parseRun(cur);
      if (!x || x.done) return { result: x };
      for (const st of x.stages) if (st.status === "running" || st.status === "pending") { st.status = "failed"; st.error = ORPHANED; }
      x.done = true;
      x.finishedAt = Date.now();
      x.finished_at = x.finished_at ?? new Date().toISOString();
      return { body: JSON.stringify(x), result: x };
    });
  }
  return r;
}

/** 这个使用者落盘的全部稿(顺手清掉过期的);本进程里的用内存里那份(比落盘的新) */
async function allRuns(ctx: Pick<ServiceContext, "dataRoot">): Promise<StoredRun[]> {
  const scope = scopeOf(ctx);
  const out: StoredRun[] = [];
  const now = Date.now();
  for (const m of await userStore(ctx.dataRoot).docs.list(RUN_KIND)) {
    const mine = sessions.get(m.id);
    if (mine && mine.scope === scope) { out.push(storedOf(mine)); continue; }
    const r = await readRun(ctx, m.id, now);
    if (r) out.push(r);
  }
  return out;
}

/** 一份稿的落盘:`soon` 节流排一次,`flush` 立刻写(按先后串起来,不会旧的盖新的) */
function writer(ctx: Pick<ServiceContext, "dataRoot">, s: Session): { soon: () => void; flush: () => Promise<void> } {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<void> = Promise.resolve();
  const write = (): Promise<void> => {
    last = Date.now();
    const body = JSON.stringify(storedOf(s));
    chain = chain.catch(() => { /* 上一次没写成,这次照写 */ }).then(async () => { await userStore(ctx.dataRoot).docs.put(RUN_KIND, s.id, body); });
    return chain;
  };
  return {
    soon: () => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; write().catch(() => { /* 下一次再写 */ }); }, Math.max(0, last + PERSIST_MS - Date.now()));
      timer.unref();
    },
    flush: () => { if (timer) { clearTimeout(timer); timer = null; } return write(); },
  };
}

function project(s: Omit<ReviewRun, "outcome">): ReviewRun {
  const done = s.stages.filter((x) => x.status === "done").length;
  const outcome: ReviewRun["outcome"] = !s.done ? "running"
    : s.stages.some((x) => x.status === "cancelled") ? "cancelled"
    : !done ? "failed"
    : s.stages.some((x) => x.status === "failed") ? "completed_with_errors" : "completed";
  return {
    id: s.id, date: s.date, settled: s.settled, ai: s.ai, started_at: s.started_at, finished_at: s.finished_at,
    stages: s.stages.map((x) => ({ ...x })), gaps: [...s.gaps],
    conditions: s.conditions.map((c) => ({ ...c })), conditions_note: s.conditions_note,
    done: s.done, outcome, saved_id: s.saved_id, save_error: s.save_error,
  };
}

/**
 * 汇总段看到的「前面各段」:写好的原文;跳过的写明原因(比如本周没有要对账的条件),不说成没写成;真没写成的单列。
 * 日复盘和周报共用。每段只看自己那几块数据,所以要提醒汇总:一段说资料包里没有某类数据,只指它自己那份。
 */
export function summaryInputs(s: Session): string[] {
  const others = s.stages.filter((x) => x.id !== "summary");
  const seen = others.filter((x) => x.status === "done" && x.text).map((x) => `## ${x.label}\n${x.text}`).join("\n\n");
  const skipped = others.filter((x) => x.status === "skipped").map((x) => `- ${x.label}:${x.error || "原因不明"}`);
  const failed = others.filter((x) => x.status !== "done" && x.status !== "skipped").map((x) => x.label);
  return [
    renderPrompt("finance.review.summary-seen", { seen }),
    skipped.length ? renderPrompt("finance.review.summary-skipped", { skipped: skipped.join("\n") }) : "",
    failed.length ? renderPrompt("finance.review.summary-failed", { failed: failed.join("、") }) : "",
  ];
}

/**
 * 一段的提示词按「固定的在前、变的在后」排:模型接口按从开头起逐字相同的前缀算缓存(命中的输入便宜几十倍)。
 * 分项段:写法与读法边界(各段一样)→ 角色(同一段每天一样)→ 日期 → 资料包 → 缺口 → 交付格式;
 * 汇总段:角色(篇幅要求里说的「上面的格式」指它)→ 写法 → 日期 → 前面各段 → 资料包 → 缺口 → 交付格式。
 */
export function messageFor(s: Session, st: StageState): string {
  const def = SECTIONS.find((x) => x.id === st.id)!;
  const head = renderPrompt("finance.review.head", {
    date: s.date, unsettled_note: s.settled === false ? renderPrompt("finance.review.unsettled-note") : "",
  });
  if (def.id === "summary") return summaryFrame(head, summaryInputs(s), s.dossiers.get("summary"), def.prompt(), rules(true));
  return sectionFrame(head, s.dossiers.get(def.id)!, def.prompt(), rules(false));
}

/** 资料框和缺口(没有资料就都不放) */
const dossierBlocks = (d: { text: string; gaps: string[]; count?: number } | undefined): string[] => (d && (d.count ?? 1) ? [
  renderPrompt("finance.review.dossier", { dossier: d.text }),
  d.gaps.length ? renderPrompt("finance.review.gaps", { gaps: d.gaps.join("\n") }) : "",
] : []);

/** 分项段(日复盘与周报共用):写法 → 角色 → 日期说明 → 资料框 → 缺口 → 交付格式 */
export function sectionFrame(head: string, d: { text: string; gaps: string[] }, role: string, rulesText: string): string {
  return [rulesText, renderPrompt("finance.review.role", { role }), head, ...dossierBlocks(d), renderPrompt("finance.review.delivery")].filter(Boolean).join("\n\n");
}

/** 汇总段(日复盘与周报共用):角色 → 写法 → 日期说明 → 前面各段 → 自己的资料框 → 缺口 → 交付格式 */
export function summaryFrame(head: string, inputs: string[], own: Dossier | undefined, role: string, rulesText: string): string {
  return [renderPrompt("finance.review.role", { role }), rulesText, head, ...inputs, ...dossierBlocks(own), renderPrompt("finance.review.delivery")].filter(Boolean).join("\n\n");
}

/** 日复盘用到的提示词(存台账时记下 promptRef) */
export const REVIEW_PROMPT_REFS = (): string[] => promptRefsWithPrefix("finance.review.");

async function runStage(s: Session, st: StageState, turn: TurnFn): Promise<void> {
  const summary = st.id === "summary";
  if (summary && !s.stages.some((x) => x.id !== "summary" && x.status === "done")) {
    st.status = "skipped";
    st.error = s.spec.summarySkip;
    return;
  }
  st.status = "running";
  s.changed();
  const signal = s.abort.signal;
  try {
    const message = s.spec.message(s, st);
    const key = `review-${s.id}-${st.id}`;
    const place = sharable(s.spec.share, st.id) ? s.spec.share : null;
    // 上一次用同一份公开资料包、同一个模型写过这一段:直接用,下面照样核对
    const reused = place ? readShared(place, s.date, st.id, message) : null;
    let text = reused ?? await turn(message, key, signal);
    if (signal.aborted) throw new ServiceError("cancelled", "已停止");
    if (!reused && !formatOk(text)) {
      text = await turn(formatRetryMessage(message), `${key}-format-retry`, signal);
      if (signal.aborted) throw new ServiceError("cancelled", "已停止");
      if (!formatOk(text)) throw new ServiceError("bad_output_format", "模型没有交回可用的中文正文,已重试一次");
    }
    let body = text.trim();
    const whole = body.length <= SECTION_TEXT_MAX;
    if (summary && s.spec.conditions) {
      const p = parseConditions(body);
      body = p.body;
      s.conditions = p.conditions;
      s.conditions_note = p.note;
    }
    if (body.length > SECTION_TEXT_MAX) {
      body = body.slice(0, SECTION_TEXT_MAX);
      s.gaps.push(`「${st.label}」正文超过 ${SECTION_TEXT_MAX} 字,存的时候截掉了后面`);
    }
    // 汇总段没有自己的资料包:数字和编号对照前面各段的资料包
    const pool_ = summary ? [...s.dossiers.values()] : [s.dossiers.get(st.id)!];
    const values = pool_.flatMap((d) => d.scaled);
    const lines = new Map(pool_.flatMap((d) => [...d.lines]));
    const c = citationsOf(body, lines);
    st.text = body;
    st.audit = auditText(body, values);
    st.cited = c.cited;
    st.unknown_cites = c.unknown;
    st.status = "done";
    // 只存核对干净、没截断的段
    if (place && !reused && whole && !st.audit.bad_math.length && !c.unknown.length) writeShared(place, s.date, st.id, message, body);
  } catch (e) {
    if ((e instanceof ChatError && e.code === "agent_shutdown_failed") || (e instanceof ServiceError && e.code === "ai_source_changed")) {
      // 停没停下来不确定 / AI 来源中途换了(审计 2026-10-11 Codex 范围 2 第 6 条):后面的一律不再调 AI
      for (const x of s.stages) if (x.status === "running" || x.status === "pending") { x.status = "failed"; x.error = `${e.code}:${e.message}`; }
      return;
    }
    if (signal.aborted) {
      for (const x of s.stages) if (x.status === "running" || x.status === "pending") { x.status = "cancelled"; x.error = "已停止"; }
      return;
    }
    st.status = "failed";
    st.error = e instanceof ChatError || e instanceof ServiceError ? `${e.code}:${e.message}` : e instanceof Error ? e.message : String(e);
  }
}

async function save(ctx: ServiceContext, s: Session): Promise<void> {
  if (!s.stages.some((x) => x.status === "done") || s.stages.some((x) => x.status === "cancelled")) return;
  const record: Record<string, unknown> = {
    date: s.date,
    ...s.spec.extra,
    ...(s.settled !== null ? { settled: s.settled } : {}),
    ai: s.ai, started_at: s.started_at, finished_at: s.finished_at ?? "",
    sections: s.stages.map((x) => ({
      id: x.id, label: x.label, status: x.status === "pending" || x.status === "running" ? "failed" : x.status,
      ...(x.text ? { text: x.text } : {}), ...(x.error ? { error: x.error.slice(0, 500) } : {}),
      evidence_count: x.evidence_count,
      ...(x.audit ? { audit: x.audit } : {}), ...(x.cited ? { cited: x.cited } : {}), ...(x.unknown_cites ? { unknown_cites: x.unknown_cites } : {}),
    })),
    gaps: s.gaps.slice(0, 80).map((g) => g.slice(0, 400)),
    ...(s.spec.conditions ? { conditions: s.conditions } : {}),
    ...(s.conditions_note ? { conditions_note: s.conditions_note.slice(0, 300) } : {}),
    // 溯源:同一天的两版结论不同时,能分清是资料、模型还是提示词变了(旧记录没有这两项)
    ...(s.spec.promptRefs.length ? { prompt_refs: s.spec.promptRefs } : {}),
    ...(s.model ? { model: s.model } : {}),
    // 资料包用到的数据指纹:以后数据补全、更新过,打开这一版时提示(旧记录没有,不提示)
    ...(s.prints?.length ? { data_fingerprint: s.prints.slice(0, MAX_PRINTS) } : {}),
  };
  const why = ledgerCheck(ctx, s.spec.kind, record);
  if (why) { s.save_error = `没存上:${why}`; return; }
  try {
    s.saved_id = (await ledgerInsertMany(ctx, { kind: s.spec.kind, records: [record] }))[0]?.id ?? null;
  } catch (e) {
    s.save_error = `没存上:${e instanceof Error ? e.message : String(e)}`;
  }
}

async function runAll(ctx: ServiceContext, s: Session, turn: TurnFn, now: () => Date): Promise<void> {
  for (const st of s.stages) {
    if (st.status !== "pending") continue;
    if (s.abort.signal.aborted) { st.status = "cancelled"; st.error = "已停止"; continue; }
    await runStage(s, st, turn);
    s.changed();
  }
  s.finished_at = now().toISOString();
  // 存完再标完成:页面看到「完成」时 saved_id / save_error 已经有了
  await save(ctx, s);
  s.done = true;
  s.finishedAt = Date.now();
}

/** 开工占下的名额:`release` 放回;`adopt` 交给跑起来的那份稿(之后 `release` 不再放,由它跑完时放) */
export interface Capacity { release: () => Promise<void>; adopt: () => () => Promise<void> }

/**
 * 开工前的检查(同一个数据目录里):同一组(同一天 / 同一周)不能同时写两份;日复盘和周报合起来最多同时跑 MAX_RUNNING 份;
 * 全站合计最多 MAX_RUNNING_TOTAL 份。都是占位,别的服务进程起的也算。
 * `label` 是报错里说的那一组(「2026-10-09 的复盘」「2026-10-05 起这一周的周报」)。
 * 过了检查就先占着(还在取资料的也算):调用方开工成功时交给 launchRun,失败时放回。
 * 🔴 不先占的话,两次几乎同时点开工会都通过检查(取资料要几秒),同一天写出两份、或超过上限。
 */
export async function ensureCapacity(ctx: Pick<ServiceContext, "dataRoot">, kind: string, group: string, label: string): Promise<Capacity> {
  sweep();
  const held: Release[] = [];
  const giveBack = async () => { await Promise.allSettled(held.splice(0).map((r) => r())); };
  const take = async (r: Release | null, err: () => ServiceError) => { if (!r) { await giveBack(); throw err(); } held.push(r); };
  await take(await userCoord(ctx).tryHold(groupHold(kind, group)), () => new ServiceError("review_busy", `${label}正在写,等它写完或先停掉`));
  await take(await userCoord(ctx).tryHold(SLOT_HOLD, { limit: MAX_RUNNING }), () => new ServiceError("capacity_full", `同时在写的 AI 复盘和周报合计最多 ${MAX_RUNNING} 份,等前面的写完`));
  await take(await sharedCoord(ctx).tryHold(SLOT_ALL_HOLD, { limit: MAX_RUNNING_TOTAL }), () => new ServiceError("capacity_full", "现在同时在写 AI 复盘和周报的人太多,稍后再试"));
  let adopted = false;
  return {
    release: async () => { if (!adopted) await giveBack(); },
    adopt: () => { adopted = true; return giveBack; },
  };
}

/** 请求里带的 AI 显示名(剥控制字符、限长) */
export const aiName = (body: Record<string, unknown>) => typeof body.ai === "string" ? body.ai.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 80) : "";

/**
 * 资料包备好以后:建一次会话,在后台一段段跑,跑完存台账。立即返回当前状态。
 * 资料都没取到的段由调用方标成 skipped 传进来。
 */
export async function launchRun(ctx: ServiceContext, spec: RunSpec, init: { date: string; settled: boolean | null; ai: string; model?: string; stages: StageState[]; gaps: string[]; dossiers: Map<string, Dossier>; prints?: DataPrint[] }, turn: TurnFn, now: Date, cap: Capacity): Promise<ReviewRun> {
  const giveBack = cap.adopt();
  let resolveFinished!: () => void;
  const s: Session = {
    id: `r${now.getTime().toString(36)}${crypto.randomBytes(4).toString("hex")}`, scope: scopeOf(ctx),
    ...init, started_at: now.toISOString(), finished_at: null,
    conditions: [], conditions_note: "",
    done: false, saved_id: null, save_error: null,
    spec, abort: new AbortController(), finishedAt: null,
    finished: new Promise<void>((r) => { resolveFinished = r; }),
    changed: () => { /* 下面换成落盘 */ },
  };
  const c = userCoord(ctx);
  const alive = await c.tryHold(runHold(s.id));
  const w = writer(ctx, s);
  s.changed = w.soon;
  sessions.set(s.id, s);
  try { await w.flush(); }
  catch (e) { sessions.delete(s.id); await Promise.allSettled([alive?.(), giveBack()]); throw e; }
  // 顺手清掉这个使用者过期的稿
  await allRuns(ctx).catch(() => []);
  // 别的进程放的停止标记:看到就停
  const watch = setInterval(() => {
    if (s.abort.signal.aborted) return;
    c.getFlag(cancelFlag(s.id)).then((v) => { if (v !== null) s.abort.abort(); }, () => { /* 下一次再看 */ });
  }, reviewLimits.cancelCheckMs);
  watch.unref();
  // 后台跑:请求本身结束不影响它;停要走 action=cancel
  void runAll(ctx, s, turn, () => new Date()).catch((e) => {
    for (const x of s.stages) if (x.status === "running" || x.status === "pending") { x.status = "failed"; x.error = e instanceof Error ? e.message : String(e); }
    s.done = true;
    s.finishedAt = Date.now();
  }).then(async () => {
    clearInterval(watch);
    // 跑完必落;落完才放占位(别的进程看到「没人占着」时文档已经是最终状态)
    await w.flush().catch(() => { /* 落不下也要放占位 */ });
    await Promise.allSettled([alive?.(), giveBack(), c.clearFlag(cancelFlag(s.id))]);
  }).finally(resolveFinished);
  return project(s);
}

/**
 * 开一次复盘:先确认接了 AI,再取一次资料包,然后在后台一段段跑。立即返回当前状态。
 * `turn` 只给测试注入(不真去起 AI)。
 */
export async function startReview(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, now = new Date(), turn?: AgentInput): Promise<ReviewRun> {
  const date = typeof body.date === "string" ? body.date : "";
  if (!validDate(date)) throw new ServiceError("bad_request", "date 要写成 YYYY-MM-DD");
  const today = localClock(now, SCHEDULE_TZ).day;
  if (date > today) throw new ServiceError("bad_request", `${date} 还没到`);
  const cap = await ensureCapacity(ctx, LEDGER_KIND, date, `${date} 的复盘`);
  try {
    return await prepareReview(ctx, body, date, today, signal, now, cap, turn);
  } finally {
    await cap.release();
  }
}

async function prepareReview(ctx: ServiceContext, body: Record<string, unknown>, date: string, today: string, signal: AbortSignal, now: Date, cap: Capacity, turn?: AgentInput): Promise<ReviewRun> {
  // 没接 AI 就别白取一遍数
  const agent = await agentOf(ctx, body, turn);
  const ai = aiName(body);

  const used = [...new Set(SECTIONS.flatMap((d) => d.sources))].filter((k) => k !== "watch");
  const fetched = new Map((await pool(used, FETCH_CONCURRENCY, (k) => fetchSource(ctx, SOURCES[k]!, date, today, signal))).map((f) => [f.source.key, f]));
  const watched = ((await ledgerList(ctx, "watch")).watch ?? []).map((r) => String(r.symbol ?? ""));
  fetched.set("watch", watchHits(watched, fetched, date));
  if (signal.aborted) throw new ServiceError("cancelled", "已取消");
  const emotion = fetched.get("emotion")!;
  // 🔴 情绪数据一条都没有就不开:多半是这天不是交易日、还没开盘或东财整片没取到,写出来的只会是空话
  if (!emotion.evidence.length) throw new ServiceError("no_data", `${date} 的情绪数据没取到,先不复盘:${emotion.gaps.join(";") || "原因不明"}`);

  const dossiers = new Map<string, Dossier>();
  const stages: StageState[] = SECTIONS.map((def) => {
    const label = LABEL.get(def.id)!;
    const d = renderDossier(def.sources.map((k) => fetched.get(k)!), date);
    dossiers.set(def.id, d);
    // 汇总没有自己的资料也照写(前面几段的正文就是它的材料)
    if (def.id === "summary") return { id: def.id, label, desc: def.desc, status: "pending", text: "", evidence_count: d.count };
    return d.count
      ? { id: def.id, label, desc: def.desc, status: "pending", text: "", evidence_count: d.count }
      : { id: def.id, label, desc: def.desc, status: "skipped", text: "", error: `资料都没取到,这一段不写:${d.gaps.join(";") || "原因不明"}`, evidence_count: 0 };
  });
  const gaps = [...new Set([...fetched.values()].flatMap((f) => f.gaps))];
  // 🔴 指纹只来自取数单元(全市场公开数据);自选那份是从台账挑的,不带指纹
  const prints = [...fetched.values()].flatMap((f) => f.prints ?? []);
  const spec: RunSpec = {
    kind: LEDGER_KIND, group: date, noun: "复盘", message: messageFor, conditions: true, summarySkip: "前面几段都没写成,不汇总", extra: {}, promptRefs: REVIEW_PROMPT_REFS(),
    share: { root: ctx.dataRoot, kind: LEDGER_KIND, model: agent.brain, sections: SHARED_SECTIONS },
  };
  return await launchRun(ctx, spec, { date, settled: emotion.settled, ai, ...(agent.brain ? { model: agent.brain } : {}), stages, gaps, dossiers, prints }, agent.turn, now, cap);
}

/**
 * 停一次复盘 / 周报。只认同一个数据目录发起的、这个台账种类的(日复盘页停不掉周报,反过来也一样)。
 * 本进程在写的直接停;别的进程在写的放停止标记,它看到就停(返回时多半还没停下)。
 */
export async function cancelRun(ctx: Pick<ServiceContext, "dataRoot">, id: string, kind: string, noun: string): Promise<ReviewRun> {
  const missing = () => new ServiceError("not_found", `没有这次${noun}(可能已经写完很久、被清掉了)`);
  const s = sessions.get(id);
  if (s && s.scope === scopeOf(ctx)) {
    if (s.spec.kind !== kind) throw missing();
    if (!s.done) s.abort.abort();
    return project(s);
  }
  const r = await readRun(ctx, id);
  if (!r || r.kind !== kind) throw missing();
  if (!r.done) await userCoord(ctx).setFlag(cancelFlag(id), new Date().toISOString());
  return project(r);
}

export function cancelReview(ctx: Pick<ServiceContext, "dataRoot">, id: string): Promise<ReviewRun> {
  return cancelRun(ctx, id, LEDGER_KIND, "复盘");
}

/** 这个数据目录某一组正在写 / 刚写完的(新的在前;别的进程写的也在) */
export async function runsOf(ctx: Pick<ServiceContext, "dataRoot">, kind: string, group: string): Promise<ReviewRun[]> {
  sweep();
  return (await allRuns(ctx)).filter((r) => r.kind === kind && r.group === group).sort((a, b) => b.started_at.localeCompare(a.started_at)).map(project);
}

/** 测试用:等后台跑完 */
export async function reviewFinished(id: string): Promise<ReviewRun> {
  const s = sessions.get(id);
  if (!s) throw new Error(`没有这次复盘 ${id}`);
  await s.finished;
  return project(s);
}

/** 测试用:停掉并清空本进程里的复盘 */
export function resetReviews(): void {
  for (const s of sessions.values()) s.abort.abort();
  sessions.clear();
}

/** 测试用:忘掉本进程里的复盘但不停(模拟换了一个进程来查、来停) */
export function forgetLocalReviews(): void {
  sessions.clear();
}

// ---------------------------------------------------------------- 视图
export interface SavedReview {
  id: string; date: string; settled: boolean | null; ai: string; started_at: string; finished_at: string; created_at: string;
  sections: StageState[]; gaps: string[]; conditions: Condition[]; conditions_note: string;
  /** 从旧版导入的(原文照搬,数字没按新版规则核对) */
  imported: boolean;
  /** 这一版生成以后,它用到的数据哪儿补全、更新过(按存下的数据指纹和现在的快照比;没变、旧版没指纹都是空的) */
  data_changes: ReviewDataChange[];
}
export interface ReviewViewResult {
  date: string;
  sections: { id: ReviewSectionId; label: string; desc: string }[];
  metrics: { key: string; label: string; unit: string; kind: string; eps: number }[];
  directions: { key: Direction; label: string }[];
  /** 这一天存下的各版,新的在前 */
  versions: SavedReview[];
  /** 最近写过复盘的日子(新的在前,最多 30 天) */
  dates: { date: string; count: number }[];
  /** 内存里这一天正在写 / 刚写完的(刚写完的保留半小时,页面靠它拿到报错) */
  runs: ReviewRun[];
}

const descOf = new Map(SECTIONS.map((d) => [d.id, d.desc]));

/** 台账里的一版 → 页面用的形状;分段的显示名和说明按种类传进来,数据变化由调用方比好了传进来 */
export function savedOf(r: LedgerRecord, label: ReadonlyMap<string, string> = ANY_LABEL, desc: ReadonlyMap<string, string> = descOf, changes: ReviewDataChange[] = []): SavedReview | null {
  if (!Array.isArray(r.sections)) return null;
  return {
    id: r.id, date: String(r.date), settled: typeof r.settled === "boolean" ? r.settled : null, ai: String(r.ai ?? ""),
    started_at: String(r.started_at ?? ""), finished_at: String(r.finished_at ?? ""), created_at: String(r.created_at ?? ""),
    sections: (r.sections as Record<string, unknown>[]).map((x) => ({
      id: String(x.id), label: String(x.label ?? label.get(String(x.id)) ?? x.id), desc: desc.get(String(x.id)) ?? "",
      status: x.status as StageStatus, text: String(x.text ?? ""), ...(x.error ? { error: String(x.error) } : {}),
      evidence_count: Number(x.evidence_count ?? 0),
      ...(x.audit ? { audit: x.audit as Audit } : {}),
      cited: Array.isArray(x.cited) ? (x.cited as { id: string; line: string }[]) : [],
      unknown_cites: Array.isArray(x.unknown_cites) ? (x.unknown_cites as string[]) : [],
    })),
    gaps: Array.isArray(r.gaps) ? (r.gaps as string[]) : [],
    conditions: Array.isArray(r.conditions) ? (r.conditions as Condition[]) : [],
    conditions_note: String(r.conditions_note ?? ""),
    imported: typeof r.migrated_from === "string" && r.migrated_from.startsWith("va:"),
    data_changes: changes,
  };
}

/** 一版写完的时刻(没有就用存进来的时刻)。旧版导入的存进来时刻是导入那天,所以按写完时刻排,不按录入先后 */
export const writtenAt = (r: LedgerRecord): number => {
  const t = Date.parse(String(r.finished_at || r.created_at || ""));
  return Number.isFinite(t) ? t : 0;
};

export async function shortlineReview(ctx: ServiceContext, query: Record<string, string>, _signal: AbortSignal): Promise<ReviewViewResult> {
  const date = query.date ?? "";
  if (!validDate(date)) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD");
  sweep();
  const records = (await ledgerList(ctx, LEDGER_KIND))[LEDGER_KIND] ?? [];
  // 数据变没变只读快照、不取数:看一个旧版本不能触发联网;同一天的几版多半用的是同一批快照,共用一份
  const memo: ChangeMemo = new Map();
  const versions = records.filter((r) => r.date === date).sort((a, b) => writtenAt(b) - writtenAt(a) || String(b.created_at).localeCompare(String(a.created_at)))
    .map((r) => savedOf(r, ANY_LABEL, descOf, dataChanges(ctx.dataRoot, r.data_fingerprint, { date, dayed: false }, memo))).filter((x): x is SavedReview => !!x);
  const counts = new Map<string, number>();
  for (const r of records) counts.set(String(r.date), (counts.get(String(r.date)) ?? 0) + 1);
  return {
    date,
    sections: SECTIONS.map((d) => ({ id: d.id, label: LABEL.get(d.id)!, desc: d.desc })),
    metrics: VERIFY_METRICS.map((m) => ({ key: m.key, label: m.label, unit: m.unit, kind: m.kind, eps: m.eps })),
    directions: DIRECTIONS.map((k) => ({ key: k, label: DIRECTION_LABELS[k] })),
    versions,
    dates: [...counts].map(([d, count]) => ({ date: d, count })).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30),
    runs: await runsOf(ctx, LEDGER_KIND, date),
  };
}

export async function shortlineReviewAct(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal): Promise<ReviewRun> {
  if (body.action === "start") return startReview(ctx, body, signal);
  if (body.action === "cancel") return cancelReview(ctx, String(body.id ?? ""));
  throw new ServiceError("bad_request", "只支持 action=start / cancel");
}

/** 分段正文格式不对时的重写要求 */
export function formatRetryMessage(message: string): string {
  return `${message}\n\n${renderPrompt("finance.review.format-retry")}`;
}
