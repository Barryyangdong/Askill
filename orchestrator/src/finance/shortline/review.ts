/**
 * AI 复盘:情绪周期 / 主线 / 龙头与空间 / 资金 各写一段,最后汇总(定性、要点、昨天写的验证、自选)并给明日验证提建议。
 * 2026-12-07 从按数据目录分的五段(情绪 / 资金 / 题材 / 龙虎榜 / 龙头)改成按收盘后要回答的问题分段:
 * 原来资料包只有当天的汇总读数(盘面页上全有),各段互相看不见,写出来只是把数再念一遍。现在资料包补了
 * 近 10 个交易日的读数、题材 5 日轮动、连板天梯(谁断了板、去哪了)、题材对应的快讯、昨天写的明日验证的对账和自选,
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
 *   一段都没写成不存;用户中途停了,写好的那几段照存(调过的模型已经花了,丢掉等于白写)。
 * - 每一版记下资料包用到的数据指纹(每个取数单元的证据值摘要、状态、取到的时刻、条数,见 ./review_fingerprint.ts);
 *   之后数据补全、更新过,打开这一版时提示可以重写一版(只读快照比,不取数)。
 * 🔴 资料包只放取数层的确定性数字(和辩论同一条契约);股票名、题材名这类外部文字只在证据行里出现,剥控制字符、限长。
 * 分段跑、核对、存台账这套(launchRun 起)AI 周报(./weekly_review.ts)也用:两边只在资料包和各段提示词上不同。
 * 只用公开数据的段(情绪周期、主线、龙头、资金)同一份资料包、同一个模型写过,再写一版时直接用上一次写好的(./review_shared.ts),
 * 写进新的一版、照样核对;汇总段带自选和明日验证,每次重写。
 */
import crypto from "node:crypto";
import path from "node:path";
import { ChatError } from "../../chat.ts";
import { coordination, type Coordination, type Release } from "../../coordination.ts";
import type { LedgerRecord } from "../../ledger.ts";
import { localClock } from "../../notify.ts";
import { claimTokens } from "../../number_fidelity.ts";
import { ServiceError, agentTurnFor, fetchEndpoint, ledgerCheck, ledgerInsertMany, ledgerList, type ServiceContext, type TurnControls } from "../../service.ts";
import { SCHEDULE_TZ, failedNote, pool } from "../schedule.ts";
import { newsReview, type NewsReview } from "../news/review.ts";
import { nextOpenWord } from "../cn_trading_days.ts";
import { openDayWords } from "../mentor_day_words.ts";
import { tradeWindow, validDate } from "./history.ts";
import { shortlineVerify, todayIsTradingDay } from "./verification.ts";
import { auditClaims, reasonProblem, scaledOfEvidence, scaledOfText, shortlineClaims, type Audit, type ScaledValue } from "./review_numbers.ts";
import { promptRefsWithPrefix, renderPrompt } from "../../prompt_catalog.ts";
import { CITED_MAX, FIELD_LABELS, LEGACY_REVIEW_SECTIONS, MAX_CONDITIONS, REVIEW_SECTIONS, SECTION_TEXT_MAX, type ReviewSectionId } from "./review_defs.ts";
import { DIRECTIONS, DIRECTION_LABELS, VERIFY_METRICS, type Direction } from "./verify_metrics.ts";
import { splitGaps } from "./review_gaps.ts";
import { declareDocKind, userStore } from "../../user_store.ts";
import { nowIso } from "../../fsutil.ts";
import type { ReviewDataChange } from "../contract/shortline.ts";
import { readShared, sharable, writeShared, type SharedPlace } from "./review_shared.ts";
import { gateText, reviewLineOk } from "./review_gate.ts";
import { highestByLine, rotationByLine, themesByLine } from "./review_lines.ts";
import { latestUniverse } from "./theme_universe.ts";
import { dayLines } from "./theme_line_day.ts";
import { sectorName } from "./sector_name.ts";
import { capRows, dataChanges, periodEnd, printOf, statusOf, upTo, validRows, type Cap, type ChangeMemo, type DataPrint, type PrintStatus } from "./review_fingerprint.ts";

export const LEDGER_KIND = "shortline_review";
/**
 * 复盘、周报各段:照着资料包写,走模型 API 时不要思考过程(按输出计费,比成品长得多);一段成品几百字,汇总段带 json,上限留足。
 * 本机 CLI 大脑不受影响(apiDefaults 只给模型 API)。
 */
export const REVIEW_CONTROLS = { apiDefaults: { thinkingEnabled: false }, maxTokens: 3000 } as const;
/**
 * 日复盘里只用公开数据的四段先想一步再写(低档思考,也只对模型 API 生效)。同一天实测:事实和对应关系明显更准,
 * 每段多想几百到四千 token、多等 3 到 17 秒;同一份资料包再写一版时直接用上次写好的,不重复花。汇总段不开。
 * 想的和写的共用一个输出上限:3000 时龙头段被想的占满、正文写空过,所以放宽。上限只拦失控,平时用不到。
 */
export const PUBLIC_SECTION_CONTROLS: TurnControls = { apiDefaults: { thinkingEnabled: true, reasoningEffort: "low" }, maxTokens: 8000 };
/** 日复盘里只用公开数据的段(汇总段带自选和明日验证,不在里面) */
export const SHARED_SECTIONS: readonly ReviewSectionId[] = ["cycle", "mainline", "leader", "capital"];
/** 测试注入的大脑:只给 turn 时不复用(认不出模型);带上 brain 才按模型复用 */
export type AgentInput = TurnFn | { turn: TurnFn; brain: string };
/**
 * `preamble` 是这种稿自己的开场(顶替通用对话开场:那份讲的是对话模式和研究运行,跟写复盘无关)。
 * 合规删行由 runStage 自己做(skipGate):验证建议写在一行 json 里,按行删会把整组建议一起删掉,也看不出哪一段被删过。
 */
export const agentOf = async (ctx: ServiceContext, body: Record<string, unknown>, preamble: string, given?: AgentInput): Promise<{ turn: TurnFn; brain: string }> =>
  !given ? await agentTurnFor(ctx, body, { ...REVIEW_CONTROLS, preambleText: preamble, skipGate: true }) : typeof given === "function" ? { turn: given, brain: "" } : given;
/** 一段资料包的上限:太长会把角色指令挤掉;超了按来源分额度、各从自己的尾部裁,并在缺口里说(见 renderDossier) */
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
  /** 按 cap 只列一部分的是哪一份名单(整份都截的不用写):天梯每档是谁全列,截的只是昨天涨停、今天没接上的 */
  capped?: string;
  /** 只给当天的来源:复盘旧日子时不取,说明一句 */
  todayOnly?: true;
  /** 一条证据都没拿到时改取这个(口径不同,缺口里说明) */
  fallback?: SourceDef;
  /** 只要这几个字段(其余证据不进资料包;周报每天只看几项,全放会挤爆资料包) */
  keep?: string[];
  /**
   * 不是一个端点、由程序拼出来的来源(近 10 日读数、题材对应快讯、昨天写的验证对账):取不到只记缺口,不挡开工。
   * 背后逐份取的端点能记指纹的(近 10 日读数每天一份),自己交出 prints。
   */
  custom?: (ctx: ServiceContext, date: string, signal: AbortSignal) => Promise<{ evidence: Evidence[]; gaps: string[]; prints?: DataPrint[]; readings?: DayReadings }>;
}

/** 近几个交易日的情绪读数(和今天比、给明日验证定阈值) */
const SERIES_DAYS = 10;
const SERIES_NAME = `近 ${SERIES_DAYS} 个交易日的情绪读数`;
/** 一版最多记几个取数单元的指纹(和台账 data_fingerprint 的上限一致;日复盘约 25 个,周报最多 20 个) */
const MAX_PRINTS = 80;

export const SOURCES: Record<string, SourceDef> = {
  emotion: { key: "emotion", endpoint: "cn_shortline_emotion", title: "情绪四项", args: (d) => ({ date: d }) },
  cycle: { key: "cycle", endpoint: "cn_shortline_cycle", title: "情绪周期(近 10 个交易日)", args: (d) => ({ date: d }) },
  facts: { key: "facts", endpoint: "cn_shortline_facts", title: "盘面事实", args: (d) => ({ date: d }), cap: { fields: ["event", "event_ret"], head: 10 }, capped: "关键个股" },
  themes: {
    key: "themes", endpoint: "cn_shortline_themes", title: "当日题材", args: (d) => ({ date: d }), cap: { head: 6 }, items: "个题材",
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
    cap: { fields: ["ladder_fell", "ladder_fell_ret"], head: 15 }, capped: "昨天涨停、今天没接上的",
  },
  rotation: {
    key: "rotation", endpoint: "cn_shortline_theme_rotation", title: "题材轮动(近 5 个交易日每个题材每天的涨停只数、连续几天)", args: (d) => ({ date: d }), items: "个题材",
    // 按今天涨停只数排:前 8 个是今天的方向,后 4 个是昨天还在、今天没有的;名次和天数都能从每天的只数看出来,不放
    cap: { head: 8, tail: 4 }, keep: ["rotation_topic_limit_up", "rotation_topic_status"],
  },
  turnover: { key: "turnover", endpoint: "cn_shortline_turnover_top", title: "成交额前十", args: (d) => ({ date: d, top: 10 }), keep: ["turnover_amount", "change_pct"] },
  trend: {
    key: "trend", endpoint: "em_market_trend", title: "主要指数与两市成交额", args: (d) => ({ days: 60, end: d }), cap: { fields: ["market_amount_total"], head: 0, tail: 10 }, capped: "逐日成交额",
    // 端点每个指数给 13 项,全放一项就占一万五千字,把成交额前十和行业资金流整个挤出去(2026-12-21 实测);这一段只问成交和今天的涨跌,点位和均线不放
    keep: ["index_change_pct", "market_amount_total", "market_amount_ma20"],
  },
  margin: { key: "margin", endpoint: "em_market_margin", title: "两融余额(T 日数据 T+1 才发布)", args: () => ({ days: 10 }), keep: ["market_margin_balance", "market_financing_net_buy"] },
  board_flow: {
    // 和复盘页「行业资金流向」读同一份、候补也一样(page_queries.ts 的 board_flow):申万一级,按日期取,往日也有。
    // 原来单独读东财前 20 名:只给当天、只看得到流入一侧,写出来的行业和页面上的对不上
    key: "board_flow", endpoint: "cn_review_industry_close", title: "行业资金流(申万一级,收盘净额最高和最低各 8 个,正数净流入、负数净流出)", args: (d) => ({ date: d }), items: "个行业",
    keep: ["board_net_sw_close"],
    fallback: {
      key: "board_flow", endpoint: "em_board_fund_flow", title: "行业资金流(一级行业,东财主力净额,正数净流入、负数净流出)", name: "行业资金流（东财主力净额）",
      args: () => ({ board_type: "industry1", top_n: 50 }), cap: { head: 10, tail: 8 }, todayOnly: true, items: "个行业",
      keep: ["board_main_net_today", "board_change_pct_today"],
    },
  },
  dragon: { key: "dragon", endpoint: "em_daily_dragon_tiger", title: "龙虎榜(按净买额排)", args: (d) => ({ trade_date: d }), cap: { head: 12, tail: 8 }, items: "条" },
  series: { key: "series", endpoint: "cn_shortline_daily", title: `${SERIES_NAME}(和今天比用)`, args: (d) => ({ date: d }), custom: (ctx, d, sg) => fetchSeries(ctx, d, sg) },
  news: { key: "news", endpoint: "news_review", title: "题材对应的快讯(程序按题材标签和点名个股配对,只说明先后)", args: (d) => ({ date: d }), custom: (ctx, d, sg) => newsReview(ctx, { date: d }, sg).then((r) => newsLines(r, d)) },
  verify: { key: "verify", endpoint: "shortline_verify", title: "昨天写的明日验证,用今天的读数对账", args: (d) => ({ date: d }), custom: (ctx, d, sg) => fetchVerify(ctx, d, sg) },
};
/** 汇总段里「自选」的来源:不取数,从前面取到的连板天梯、首板、龙虎榜、成交额前十里挑出自选股(见 watchHits) */
const WATCH_SOURCE: SourceDef = { key: "watch", endpoint: "watch", title: "当前自选在复盘日出现在哪(只有自选,不含持仓和成交)", args: () => ({}) };

/** 龙头段里「今天的主线」:不取数,从已取到的题材轮动里挑今天涨停最多的几个(见 mainlineBrief) */
const BRIEF_SOURCE: SourceDef = { key: "brief", endpoint: "brief", title: "今天涨停最多的几条题材线(判断最高标属于哪条线用)", args: () => ({}) };
const BRIEF_TOPICS = 4;

// ---------------------------------------------------------------- 程序拼出来的来源
/** 每天的六项情绪读数:昨日涨停只数、晋级基数这些分母不放(周报两周十天也只取这几项) */
export const SERIES_FIELDS = ["limit_up_count", "ladder_highest", "broken_rate", "money_effect_median_ret", "loss_deep5_count", "promotion_rate"];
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

/**
 * 六项读数今天在近 10 日里排第几、比中位高还是低,由程序排好,放在这一块最前面。
 *
 * 稿子里最常说的就是「和近 10 个交易日比偏高还是偏低」,资料里只有逐天的数:2026-12-25 重写同一天的稿,
 * 昨日涨停股中位数 1.78% 被写成「高于近 10 日中位水平」,其实近 10 日中位是 1.86%。
 * 少于 8 天有数的不排(天数太少,排名没意思);今天没有数的也不排。
 * 昨天是多少一起写上,不用再去逐天的行里找是哪一天;昨天那天没取到就不写,不拿前天的顶。
 */
export function withSeriesRank(series: Fetched, date: string): Fetched {
  const groups = new Map<string, Evidence[]>();
  for (const e of series.evidence) {
    if (typeof e.value !== "number" || !Number.isFinite(e.value)) continue;
    const key = `${e.field}\u0000${e.record_key ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const yesterday = (series.prints?.map((p) => p.day) ?? series.evidence.map(periodEnd)).filter((d) => d < date).sort().at(-1);
  const ranks = [...groups.values()].flatMap((rows) => {
    const now = rows.find((e) => periodEnd(e) === date), last = rows.find((e) => periodEnd(e) === yesterday);
    if (!now || rows.length < SERIES_DAYS - 2) return [];
    const nums = rows.map((e) => Number(e.value)).sort((a, b) => b - a), today = Number(now.value), n = nums.length;
    // toFixed 去掉浮点尾巴:(1.78+1.94)/2 会算成 1.8599999999999999
    const median = Number((n % 2 ? nums[(n - 1) / 2]! : (nums[n / 2 - 1]! + nums[n / 2]!) / 2).toFixed(6));
    const show = (value: number) => valueText({ ...now, value });
    const rank = nums.filter((v) => v > today).length + 1, tied = nums.filter((v) => v === today).length > 1;
    const side = today > median ? "高于" : today < median ? "低于" : "正好是";
    const text = `今天 ${show(today)},${last ? `昨天 ${show(Number(last.value))},` : ""}从高到低${tied ? "并列" : ""}第 ${rank}(共 ${n} 天),${side}近 ${n} 日中位 ${show(median)};最高 ${show(nums[0]!)},最低 ${show(nums[n - 1]!)}`;
    const name = [now.record_key, FIELD_LABELS[now.field] ?? now.field].filter(Boolean).join(" ");
    return [synthEvidence(date, "series_rank", name, text, "text", "程序按下面逐天的读数排的")];
  });
  return ranks.length ? { ...series, evidence: [...ranks, ...series.evidence] } : series;
}

/** 隔了多久写成人话,和「收盘消息复盘」面板一个写法:给分钟数的话,隔个周末就是「3608分钟」,抄进正文谁也看不懂 */
const spanText = (min: number): string => min < 1 ? "同一分钟" : min < 60 ? `${min} 分钟`
  : min < 1440 ? `${Math.floor(min / 60)} 小时 ${min % 60} 分` : `${Math.floor(min / 1440)} 天 ${Math.floor(min % 1440 / 60)} 小时`;
const NEWS_TITLE = 60;

/** 收盘消息复盘(news/review.ts)的配对结果:涨停居前的几个题材各配几条快讯;配不上的写明 */
export function newsLines(r: NewsReview, date: string): { evidence: Evidence[]; gaps: string[] } {
  const evidence: Evidence[] = [];
  const top = r.themes.slice(0, NEWS_THEMES);
  for (const t of top) {
    if (!t.news.length) continue;
    for (const n of t.news.slice(0, NEWS_PER_THEME)) {
      // 标题里没提到这个题材的(「微软收跌4%」配到网络安全),把正文里提到它的那句也给上,不然看不出为什么配上
      const title = n.title.length > NEWS_TITLE ? `${n.title.slice(0, NEWS_TITLE)}…` : n.title;
      const after = t.first_seal !== null && n.time > `${date} ${t.first_seal}` ? "(在首只封板之后)" : "";
      evidence.push(synthEvidence(date, "theme_news", t.name, `${n.time.slice(5, 16)}${after} ${title}${n.quote ? `(正文提到:${n.quote})` : ""}`, "text",
        `程序按${n.via === "题材" ? "题材标签" : "点名个股"}配对;只说明先后,不说明消息导致涨停`));
    }
    if (t.lead_min !== null) evidence.push(synthEvidence(date, "theme_news_lead", t.name, spanText(t.lead_min), "text", `最早一条对应快讯 ${t.earliest!.slice(5, 16)},首只封板 ${t.first_seal!.slice(0, 5)}`));
  }
  const none = top.filter((t) => !t.news.length).map((t) => t.name);
  // 配不上的题材合成一句:一行行「未找到」只会占地方
  return { evidence, gaps: [...r.notes.map((n) => `题材对应的快讯:${n}`), ...(none.length ? [`题材对应的快讯:${none.join("、")} 没找到对应消息`] : [])] };
}

/** 昨天写的明日验证用今天的读数对账:汇总要回看昨天的判断对不对 */
async function fetchVerify(ctx: ServiceContext, date: string, signal: AbortSignal): Promise<{ evidence: Evidence[]; gaps: string[]; readings: DayReadings }> {
  const v = await shortlineVerify(ctx, { date }, signal);
  const c = v.check;
  const readings: DayReadings = Object.fromEntries(v.readings.map((r) => [r.metric, r.base_value]));
  if (!c.available) return { evidence: [], gaps: [`昨天写的验证:${c.reason}`], readings };
  if (!c.results.length) return { evidence: [], gaps: [`昨天写的验证:${c.set_date} 晚上没写条件`], readings };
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
  return { evidence, gaps, readings };
}

/** 这一份取全了没有:没定稿、有没取到的都不算;只是资料包放不下、截过的算取全(没截的那份在 watchRows) */
const isWhole = (f: Fetched | undefined): f is Fetched =>
  !!f && (f.watchRows ?? f.evidence).length > 0 && f.settled !== false && !f.gaps.some((g) => !(f.watchRows && g.includes("资料包只放了")));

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
  const listed = all.length > codes.length ? `自选一共 ${all.length} 只,这里核对了前 ${codes.length} 只` : undefined;
  const missing: string[] = [];
  for (const k of ["board_ladder", "firstboard", "dragon", "turnover"]) {
    const f = fetched.get(k);
    const rows = f?.watchRows ?? f?.evidence ?? [];
    if (!isWhole(f)) missing.push(SOURCES[k]!.title.split("(")[0]!);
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
  return { source: WATCH_SOURCE, evidence, gaps, listed, settled: null };
}

/**
 * 龙头段要说最高标在不在主线上,原来的资料里却没有主线是谁,模型只能凭题材串猜。
 * 从已经取到的题材轮动里挑今天涨停最多的几个题材给它(用原证据编号,不另取数)。
 */
export function mainlineBrief(rotation: Fetched | undefined, date: string): Fetched {
  const today = (rotation?.evidence ?? []).filter((e) => e.field === "rotation_topic_limit_up" && periodEnd(e) === date && typeof e.value === "number" && e.value > 0)
    .sort((a, b) => Number(b.value) - Number(a.value)).slice(0, BRIEF_TOPICS);
  const names = new Set(today.map((e) => e.record_key));
  const status = (rotation?.evidence ?? []).filter((e) => e.field === "rotation_topic_status" && names.has(e.record_key));
  return { source: BRIEF_SOURCE, evidence: [...today, ...status], gaps: today.length ? [] : ["今天的主线:题材轮动没取到,判断不了最高标在不在主线上"], settled: null };
}

/**
 * 资金段要说成交额前十里涨跌各几只。原来只给逐只的涨跌幅、让模型自己数:数错过(2026-12-21 那份把 5 涨 5 跌写成 4 涨 6 跌),
 * 数出来的数也没有出处可核对。改成程序数好放在这一块最前面(资料包放不下时先截后面的);
 * 有一只没有涨跌幅就不数 —— 名单不全时不给只数,提示词让它也别自己数。
 * 哪几只涨、哪几只跌一起写在说明里:只给只数时,它把 3 涨 5 跌的八只说成「收红与收绿各半」,还自己数「光模块三家、GPU 两家」(2026-12-25)。
 */
export function withTurnoverTally(turnover: Fetched, date: string): Fetched {
  const today = turnover.evidence.filter((e) => periodEnd(e) === date);
  const listed = today.filter((e) => e.field === "turnover_amount").length;
  const rows = today.filter((e) => e.field === "change_pct"), moves = rows.map((e) => e.value);
  if (!listed || moves.length !== listed || !moves.every((v): v is number => typeof v === "number" && Number.isFinite(v))) return turnover;
  const up = moves.filter((v) => v > 0).length, down = moves.filter((v) => v < 0).length, flat = listed - up - down;
  const note = (keep: (v: number) => boolean) => {
    const names = rows.filter((e) => keep(Number(e.value))).map((e) => /^(.+?)\(\d{6}\)/.exec(String(e.note ?? ""))?.[1]?.trim() ?? "");
    return `程序按下面 ${listed} 只的涨跌幅数的${names.length && names.every(Boolean) ? `:${names.join("、")}` : ""}`;
  };
  const tally = [synthEvidence(date, "turnover_top_up", "", up, "只", note((v) => v > 0)), synthEvidence(date, "turnover_top_down", "", down, "只", note((v) => v < 0)),
    ...(flat ? [synthEvidence(date, "turnover_top_flat", "", flat, "只", note((v) => v === 0))] : [])];
  return { ...turnover, evidence: [...tally, ...turnover.evidence] };
}

/** 申万那份最高、最低各给几个行业 */
const SW_SIDE = 8;

/**
 * 行业资金逐行写成「行业名 = 净额」(来源给的是代码,名字在说明里)。
 * 申万那份只有最高、最低各 8 个。最高的 8 个里已经有净流出的,说明其余全是净流出,净流入的一共几个就数得出来;反过来一样。
 */
export function withIndustryNames(flow: Fetched, date: string): Fetched {
  const rows = flow.evidence.map((e) => {
    const m = /^(.+?)(?:\s+(排名 \d+))?$/.exec(String(e.note ?? "").trim());
    if (!m) return e;
    const { note: _, ...rest } = e;
    return { ...rest, record_key: m[1]!.trim(), ...(m[2] ? { note: m[2] } : {}) };
  });
  const nets = rows.filter((e) => e.field === "board_net_sw_close" && periodEnd(e) === date && typeof e.value === "number");
  const tally = nets.length !== 2 * SW_SIDE ? [] : ([["board_net_in_count", (v: number) => v > 0], ["board_net_out_count", (v: number) => v < 0]] as const).flatMap(([field, keep]) => {
    const side = nets.filter((e) => keep(Number(e.value)));
    return side.length < SW_SIDE ? [synthEvidence(date, field, "", side.length, "个", side.map((e) => e.record_key).join("、"))] : [];
  });
  return { ...flow, evidence: [...tally, ...rows] };
}

/** 股票属于哪个申万一级行业:date = 哪天的成分股,names = 那份里全部一级行业的名字 */
export interface SectorBook { date: string; names: ReadonlySet<string>; of: (code: string) => string | null }
/** 收盘后存的题材名单里,一级就是申万一级行业;取不晚于那天的最近一份,没有就是空 */
export function sectorBook(dataRoot: string, date: string): SectorBook | null {
  const book = latestUniverse(dataRoot, date), level1 = book?.themes.filter((t) => t.kind === "industry1") ?? [];
  if (!book || !level1.length) return null;
  const of = new Map(level1.flatMap((t) => t.members.map((m) => [m.slice(-6), t.name] as const)));
  return { date: book.date, names: new Set(level1.map((t) => t.name)), of: (code) => of.get(code) ?? null };
}

/** 成交额前十今天的名称、行业、涨跌幅;有一只没有涨跌幅或认不出名字就整份不用(和 withTurnoverTally 一样不拿不全的名单凑) */
function topTraded(turnover: Fetched, book: SectorBook, date: string): { name: string; pct: number; sector: string | null }[] {
  const today = turnover.evidence.filter((e) => periodEnd(e) === date);
  const rows = today.filter((e) => e.field === "change_pct").flatMap((e) => {
    const m = /^(.+?)\((\d{6})\)/.exec(String(e.note ?? ""));
    return m && typeof e.value === "number" && Number.isFinite(e.value) ? [{ name: m[1]!.trim(), pct: e.value, sector: book.of(m[2]!) }] : [];
  });
  return rows.length === today.filter((e) => e.field === "turnover_amount").length ? rows : [];
}

/**
 * 成交额前十各属哪个申万一级行业、每个行业几只,由程序对好,紧跟在涨跌只数后面。
 * 资金段要说前十是不是一类票,资料里原来没有个股的行业,只能凭印象归类、自己数(「光模块三家、GPU 两家」)。
 * 前两个行业明显多出来的写上合起来几只:只列各自几只时,稿子写成「行业上只有电子 5 只」,漏了排第二的通信 3 只(2026-12-21)。
 */
export function withTopSectors(turnover: Fetched, book: SectorBook | null, date: string): Fetched {
  const top = book ? topTraded(turnover, book, date) : [], known = top.filter((s) => s.sector);
  if (!book || !known.length) return turnover;
  const list = (rows: typeof top) => `${rows.length} 只(${rows.map((s) => s.name).join("、")})`;
  const groups = [...new Set(known.map((s) => s.sector!))].map((sector) => ({ sector, rows: known.filter((s) => s.sector === sector) })).sort((a, b) => b.rows.length - a.rows.length);
  const lost = top.filter((s) => !s.sector), [first, second, third] = groups;
  const pair = second && third && second.rows.length > third.rows.length ? `;前两个行业合起来 ${first!.rows.length + second.rows.length} 只` : "";
  const line = synthEvidence(date, "turnover_top_sectors", "", [...groups.map((g) => `${g.sector} ${list(g.rows)}`), ...(lost.length ? [`没对上行业的 ${list(lost)}`] : [])].join("、") + pair, "text",
    `申万一级行业,程序按 ${book.date} 的成分股对的`);
  const at = turnover.evidence.findIndex((e) => !e.field.startsWith("turnover_top_"));
  return { ...turnover, evidence: [...turnover.evidence.slice(0, at), line, ...turnover.evidence.slice(at)] };
}

/**
 * 成交额前十的涨跌和它们所在行业的资金净额是一致还是相反,由程序对好,放在行业资金最前面。
 * 行业资金只有最高、最低各 8 个。最高的 8 个里已经有净流出的,不在里面的也一定是净流出(反过来一样);两边都满 8 个时不知道,只说比不了。
 * 候补来源(东财)那份放进资料时只留了两端,中间的行业不知道是进是出,不比。
 */
export function withTopVersusFlow(flow: Fetched, turnover: Fetched | undefined, book: SectorBook | null, date: string): Fetched {
  const nets = new Map(flow.evidence.filter((e) => e.field === "board_net_sw_close" && periodEnd(e) === date && typeof e.value === "number").map((e) => [String(e.record_key), e]));
  if (!book || !turnover || nets.size !== 2 * SW_SIDE || ![...nets.keys()].every((k) => book.names.has(k))) return flow;
  const side = (sign: number) => [...nets.values()].filter((e) => Math.sign(Number(e.value)) === sign).length, beyond = side(1) < SW_SIDE ? -1 : side(-1) < SW_SIDE ? 1 : 0;
  const top = topTraded(turnover, book, date).filter((s) => s.sector), of = (s: { sector: string | null }) => Number(nets.get(s.sector!)?.value ?? beyond);
  if (!top.length) return flow;
  const matched = top.filter(of), rest = top.filter((s) => !of(s));
  const parts = [...new Set(matched.map((s) => s.sector!))].map((sector) => {
    const e = nets.get(sector), v = Number(e?.value ?? beyond);
    return `${sector}净流${v > 0 ? "入" : "出"}${e ? ` ${valueText({ ...e, value: Math.abs(v) })}` : `(不在最多的 ${SW_SIDE} 个里)`},${matched.filter((s) => s.sector === sector).map((s) => s.pct ? `${s.name}${s.pct > 0 ? "涨" : "跌"} ${trimmed(Math.abs(s.pct), 2)}%` : `${s.name}平盘`).join("、")}`;
  });
  // 平盘的不算一致也不算相反
  const moved = (sign: number) => matched.filter((s) => s.pct && Math.sign(s.pct) * Math.sign(of(s)) === sign), same = moved(1), against = moved(-1);
  const [few, many] = same.length < against.length ? [same, against] : [against, same], word = (rows: typeof top) => rows === same ? "一致" : "相反";
  const verdict = !many.length ? "" : few.length ? `${few.map((s) => s.name).join("、")}和行业资金方向${word(few)},其余 ${many.length} 只${word(many)}:` : `涨跌和行业资金方向${word(many)}:`;
  const outside = rest.length ? [`${matched.length ? "其余" : "前十里"} ${rest.length} 只所在的${[...new Set(rest.map((s) => s.sector!))].join("、")}不在今天净流入、净流出最多的各 ${SW_SIDE} 个行业里,比不了`] : [];
  return { ...flow, evidence: [synthEvidence(date, "turnover_vs_flow", "", verdict + [...parts, ...outside].join(";"), "text", "程序按申万一级行业对的"), ...flow.evidence] };
}

/** 「000001 指数涨跌幅」「300308 成交额」这种用代码打头的行,换成名字打头(说明开头就写着「名字(代码)」);代码留在说明里,编号不动。页面「查看依据」列的也是这几行 */
export function withNames(f: Fetched): Fetched {
  return { ...f, evidence: f.evidence.map((e) => {
    const m = /^(.+?)\((\d{6})\)/.exec(String(e.note ?? ""));
    return m && e.record_key && keyText(e.record_key) === m[2] ? { ...e, record_key: m[1]!.trim() } : e;
  }) };
}

/** 一格里的行业名:整格就是它,或者后面跟着「当日最早封板」 */
const SECTOR_CELL = /(^|｜)([^｜；\s]+)(?=$|｜|；| 当日最早封板)/g;
/** 行业写全名:东财的池子最多给四个字,资料里写着「计算机设 5只」,照抄进正文读者看不懂 */
export function withSectorNames(f: Fetched): Fetched {
  const full = (s: string) => s.replace(SECTOR_CELL, (_, lead: string, name: string) => lead + sectorName(name));
  return { ...f, evidence: f.evidence.map((e) => ({ ...e, ...(e.record_key ? { record_key: sectorName(e.record_key) } : {}),
    ...(typeof e.value === "string" ? { value: full(e.value) } : {}), ...(e.note ? { note: full(String(e.note)) } : {}) })) };
}

/**
 * 两市成交额比前一个交易日、比近 20 日均值多还是少、差多少,由程序减好,放在逐天的数前面。
 *
 * 资金段第一句就要说这个。原来只有逐天的数,它要么把算式写进正文(「13598.87-13466.43=132.44亿元」),要么只说「略多」(2026-12-25)。
 * 今天没有数就不写;前一个交易日、均值哪个没有就少写哪个。
 */
export function withAmountChange(trend: Fetched, date: string): Fetched {
  const real = (e: Evidence | undefined): e is Evidence => !!e && typeof e.value === "number" && Number.isFinite(e.value) && e.value > 0;
  const days = trend.evidence.filter((e) => e.field === "market_amount_total" && DATE_RE.test(periodEnd(e)) && real(e)).sort((a, b) => periodEnd(a).localeCompare(periodEnd(b)));
  const now = days.at(-1), before = days.at(-2), avg = trend.evidence.find((e) => e.field === "market_amount_ma20" && real(e));
  if (!now || periodEnd(now) !== date) return trend;
  const gap = (base: Evidence, name: string) => {
    const diff = Number(now.value) - Number(base.value);
    return diff ? `比${name}${diff > 0 ? "多" : "少"} ${valueText({ ...base, value: Math.abs(diff) })}(${trimmed((Math.abs(diff) / Number(base.value)) * 100, 2)}%)` : `和${name}一样`;
  };
  const parts = [...(before && before.unit === now.unit ? [gap(before, `前一个交易日 ${periodEnd(before)} `)] : []), ...(avg && avg.unit === now.unit ? [gap(avg, "近 20 日均值")] : [])];
  if (!parts.length) return trend;
  const at = trend.evidence.findIndex((e) => e.field === "market_amount_total");
  const line = synthEvidence(date, "market_amount_change", "", parts.join(","), "text", "程序按下面的两市成交额减的");
  return { ...trend, evidence: [...trend.evidence.slice(0, at), line, ...trend.evidence.slice(at)] };
}

/**
 * 昨天涨停的票今天几只在涨,由程序换成只数,紧跟在上涨比例后面。
 *
 * 只有比例时写出来是「昨日涨停这批今天上涨 74%」,读的人会当成涨了 74%(2026-12-25)。
 * 每一只都取到了涨跌、换算出来又刚好是整数才写。
 */
export function withPositiveCount(emotion: Fetched, date: string): Fetched {
  const num = (field: string): number | null => {
    const v = emotion.evidence.find((e) => e.field === field && periodEnd(e) === date)?.value;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const sample = num("money_effect_sample"), rate = num("money_effect_positive_rate");
  if (!sample || rate === null || num("money_effect_coverage_rate") !== 1) return emotion;
  const up = Math.round(sample * rate);
  if (Math.abs(up / sample - rate) > 0.0006) return emotion;
  const line = synthEvidence(date, "money_effect_positive_count", "", up, "只", `昨天涨停的 ${sample} 只里今天收涨的,程序按上涨比例换算`);
  return { ...emotion, evidence: emotion.evidence.flatMap((e) => (e.field === "money_effect_positive_rate" && periodEnd(e) === date ? [e, line] : [e])) };
}

/**
 * 每个题材的梯队由程序按三项读数推好:首板几只、2 板几只、更高的板几只。
 *
 * 主线段要说「梯队全不全(首板、2 板、更高的板各有没有)」,资料里只有涨停只数、2 板以上只数、最高板三个数:
 * 2026-12-25 重写同一天的稿四遍,「十一只首板加一只 3 板」被写成过「梯队是全的」和「三层里的前两层」。
 * 天梯对得上时逐只看是几板,每一档几只、空了哪一档都数得出来;对不上才按那三个数推:
 * 2 板以上只有 1 只而最高板在 3 板以上 → 2 板这一档是空的;不止 1 只时 2 板几只定不下来,照实写分不出。三项缺一项、或对不上的题材不写。
 */
export function withThemeTiers(themes: Fetched, date: string, ladder?: Fetched): Fetched {
  const members = ladder && themeMembers(themes, ladder, date), boards = ladder && boardsByCode(ladder, date);
  const read = new Map<string, Map<string, number>>();
  for (const e of themes.evidence) {
    if (periodEnd(e) !== date || !e.record_key || typeof e.value !== "number" || !Number.isFinite(e.value)) continue;
    if (!read.has(e.record_key)) read.set(e.record_key, new Map());
    read.get(e.record_key)!.set(e.field, e.value);
  }
  /** 逐只对出来的:只在那三个数推不准时用,而且要和题材自己的 2 板以上只数、最高板都对得上 */
  const counted = (tag: string): string | null => {
    const multi = read.get(tag)?.get("topic_consec_boards") ?? 0, top = read.get(tag)?.get("topic_highest") ?? 0;
    const tiers = (members?.get(tag) ?? []).map((m) => boards?.get(m.code));
    if (multi < 2 || top < 3 || !tiers.length || !tiers.every((t): t is number => t !== undefined) || Math.max(...tiers) !== top || tiers.filter((t) => t >= 2).length !== multi) return null;
    const n = (t: number) => tiers.filter((x) => x === t).length, all = Array.from({ length: top }, (_, i) => i + 1), empty = all.filter((t) => !n(t));
    return `${all.filter(n).map((t) => `${t === 1 ? "首板" : `${t} 板`} ${n(t)} 只`).join("、")}${empty.length ? `,${empty.map((t) => (t === 1 ? "首板" : `${t} 板`)).join("、")}${empty.length > 1 ? "这几档" : "这一档"}是空的` : top > 2 ? ",每一档都有" : ""}`;
  };
  const tiersOf = (tag: string): string | null => {
    const r = read.get(tag), up = r?.get("topic_limit_up"), multi = r?.get("topic_consec_boards"), top = r?.get("topic_highest");
    if (up === undefined || multi === undefined || top === undefined || !up || multi > up || (multi > 0) !== (top >= 2)) return null;
    const first = up - multi;
    if (!multi) return `首板 ${first} 只,没有 2 板以上的`;
    if (top === 2) return `首板 ${first} 只、2 板 ${multi} 只,没有更高的板`;
    if (multi === 1) return first ? `首板 ${first} 只、2 板 0 只、${top} 板 1 只,2 板这一档是空的` : `只有 1 只 ${top} 板,首板和 2 板都没有`;
    return `首板 ${first} 只、2 板以上 ${multi} 只(最高 ${top} 板,其中 2 板几只资料里分不出)`;
  };
  const evidence = themes.evidence.flatMap((e) => {
    if (e.field !== "topic_highest" || periodEnd(e) !== date || !e.record_key) return [e];
    const one = counted(e.record_key), text = one ?? tiersOf(e.record_key);
    return text ? [e, synthEvidence(date, "topic_tiers", e.record_key, text, "text", one ? "程序拿这个题材今天涨停的票去连板天梯里一只只对的" : "程序按这个题材的涨停只数、2 板以上只数、最高板推的")] : [e];
  });
  return { ...themes, evidence };
}

/**
 * 「前一日涨停当天仍涨停比例」那条写明说的是昨天涨停的那几只、今天剩几只。
 *
 * 只给一个比例时,模型刚写完「昨天 3 只」,接着就把这 33.3% 说成「前天那批」(2026-12-25);昨天只有 1 只的题材写成 100% 也没有意思。
 * 只数由程序推:昨天几只取自题材轮动里同一天的(哪天算昨天,以题材那份自己写的「昨日 = 日期」为准;轮动缺这一天时不拿更早的顶),
 * 乘上比例要刚好是整数。对不上就只写明是昨天那批。只加说明文字,编号和数值不动。
 */
export function withYesterdayBase(themes: Fetched, rotation: Fetched | undefined, date: string): Fetched {
  const yesterday = themes.evidence.map((e) => /昨日 = (\d{4}-\d{2}-\d{2})/.exec(String(e.note ?? ""))?.[1]).find(Boolean);
  const before = new Map<string, number>();
  for (const e of rotation?.evidence ?? []) {
    if (e.field === "rotation_topic_limit_up" && yesterday && periodEnd(e) === yesterday && typeof e.value === "number") before.set(e.record_key ?? "", e.value);
  }
  const noteOf = (tag: string, rate: number) => {
    const base = before.get(tag) ?? 0, still = Math.round(rate * base);
    return base > 0 && Math.abs(still / base - rate) < 0.001 ? `昨天涨停的 ${base} 只里,今天仍涨停 ${still} 只` : "说的是昨天涨停的那批";
  };
  return { ...themes, evidence: themes.evidence.map((e) => e.field === "topic_continuation_rate" && periodEnd(e) === date && e.record_key && typeof e.value === "number"
    ? { ...e, note: noteOf(e.record_key, e.value) } : e) };
}

/** 连板天梯个股那条文字的最后一节是涨停原因;取数层没取到原因时写的是这两句,不当原因用 */
const NO_REASON = new Set(["原因没取到", "同花顺不收录北交所"]);
const codeIn = (e: Evidence) => /(\d{6})/.exec(String(e.record_key ?? ""))?.[1] ?? "";
/** 上榜理由说的是几天的数:""= 今天一天,否则是几日累计。规则和复盘龙虎榜页一样(取数层 review_dragon.py 的 _span) */
const listSpan = (e: Evidence): "" | "三日累计" | "多日累计" => {
  const reason = String(e.record_key ?? "").replace(/^\d{6}\|/, "");
  if (/连续.{0,3}[三3]个?交易日/.test(reason) || reason.startsWith("异常期间")) return "三日累计";
  return /累计|异常波动期间|连续/.test(reason) ? "多日累计" : "";
};

/**
 * 龙虎榜每条标上这只票今天的涨停原因;几日累计的榜写明不是今天一天的数。
 *
 * 主线段要说「这条线上的票是净买还是净卖」,得拿题材名单和龙虎榜按代码对:2026-12-25 重写同一天的稿,
 * 拓尔思在数据安全名单里、龙虎榜净买 1.72 亿元,正文却写成「数据安全名单里没查到净买额」。
 * 改成程序按代码对好:今天涨停的票,在它龙虎榜净买额那条的说明里写上涨停原因(取自连板天梯,题材也是按这串原因归的组);
 * 没涨停的票没有涨停原因,不标。只加说明文字,编号和数值不动。
 */
export function withDragonReasons(dragon: Fetched, ladder: Fetched | undefined, date: string): Fetched {
  const reasons = new Map<string, string>();
  for (const e of ladder?.watchRows ?? ladder?.evidence ?? []) {
    if (e.field !== "ladder_stock" || periodEnd(e) !== date) continue;
    const reason = String(e.value ?? "").split("｜").pop()?.trim() ?? "";
    if (codeIn(e) && reason && !NO_REASON.has(reason)) reasons.set(codeIn(e), reason);
  }
  const mark = (e: Evidence): Evidence => {
    if (e.field !== "dragon_tiger_market_net_buy" || periodEnd(e) !== date) return e;
    const reason = reasons.get(codeIn(e)), span = listSpan(e);
    const more = [span ? `这是${span}的净额,不是今天一天的` : "", reason ? `今天涨停,涨停原因:${reason}` : ""].filter(Boolean);
    return more.length ? { ...e, note: [e.note, ...more].filter(Boolean).join(";") } : e;
  };
  return { ...dragon, evidence: dragon.evidence.map(mark), ...(dragon.watchRows ? { watchRows: dragon.watchRows.map(mark) } : {}) };
}

/** 今天涨停的票各是几板:天梯按档排,每档的票跟在那一档的只数后面(资料包里按板位给几只的那份截过,用取数层给的整张) */
function boardsByCode(ladder: Fetched, date: string): Map<string, number> {
  const out = new Map<string, number>();
  let tier = 0;
  for (const e of ladder.watchRows ?? ladder.evidence) {
    if (periodEnd(e) !== date) continue;
    if (e.field === "ladder_tier_count") tier = Number(/^(\d+)板$/.exec(String(e.record_key ?? ""))?.[1] ?? 0);
    if (e.field === "ladder_stock" && tier && codeIn(e)) out.set(codeIn(e), tier);
  }
  return out;
}

/**
 * 今天涨停的票按涨停原因里的标签归到各题材(一只票可以归进几个);题材线认它并进来的每个标签,一只票只归一次。
 * 只留归出来的只数和这个题材的涨停只数一致的:标签对不上时宁可不说,不拿归错的名单去推。
 */
function themeMembers(themes: Fetched, ladder: Fetched, date: string): Map<string, { name: string; code: string }[]> {
  const all = (ladder.watchRows ?? ladder.evidence).flatMap((e) => {
    if (e.field !== "ladder_stock" || periodEnd(e) !== date || !codeIn(e)) return [];
    const parts = String(e.value ?? "").split("｜");
    return [{ name: parts[0]!.trim(), code: codeIn(e), tags: new Set(parts.at(-1)!.split("+").map((x) => x.trim())) }];
  });
  return new Map(themes.evidence.flatMap((e) => {
    if (e.field !== "topic_limit_up" || periodEnd(e) !== date || !e.record_key) return [];
    const tags = themes.lineTags?.get(e.record_key) ?? [e.record_key], own = all.filter((s) => tags.some((t) => s.tags.has(t)));
    return own.length && own.length === e.value ? [[e.record_key, own] as const] : [];
  }));
}

/** 把程序对好的一条插在某个题材的涨停个股后面 */
const afterMembers = (themes: Fetched, date: string, lineOf: (tag: string) => Evidence | null): Fetched => ({ ...themes, evidence: themes.evidence.flatMap((e) => {
  const line = e.field === "topic_members" && periodEnd(e) === date && e.record_key ? lineOf(e.record_key) : null;
  return line ? [e, line] : [e];
}) });

/** 给涨停最多的前几个题材写重合:两条线常常只差一两只(2026-12-21 机器人 21 只、网络安全 20 只),第二条和后面的重不重也要说得清 */
const OVERLAP_OF = 2;

/**
 * 今天涨停最多的两个题材各和其他题材重合几只,由程序对好。
 *
 * 判断「今天是一条线还是几条线」靠的就是这个:一只票会挂几个标签。没有这一条时,「同一批票还挂上了网络安全 8 只、AI安全 8 只」这种话
 * 十四稿里写过三稿,其实和数据安全只重合 3 只(2026-12-21)。
 */
export function withThemeOverlap(themes: Fetched, ladder: Fetched | undefined, date: string): Fetched {
  if (!isWhole(ladder)) return themes;
  const groups = themeMembers(themes, ladder, date);
  const tags = themes.evidence.filter((e) => e.field === "topic_limit_up" && periodEnd(e) === date && e.record_key && typeof e.value === "number")
    .sort((a, b) => Number(b.value) - Number(a.value)).map((e) => e.record_key!);
  const overlap = (top: string): string => {
    const codes = new Set(groups.get(top)?.map((m) => m.code)), same: string[] = [], apart: string[] = [];
    for (const tag of codes.size ? tags : []) {
      const other = tag === top ? undefined : groups.get(tag);
      if (!other) continue;
      const n = other.filter((m) => codes.has(m.code)).length;
      if (n) same.push(`${tag} ${other.length} 只里重合 ${n} 只`); else apart.push(tag);
    }
    return [same.join("、"), apart.length ? `和${apart.join("、")}不重合` : ""].filter(Boolean).join(";");
  };
  const texts = new Map(tags.slice(0, OVERLAP_OF).map((tag) => [tag, overlap(tag)]));
  return afterMembers(themes, date, (tag) => texts.get(tag)
    ? synthEvidence(date, "topic_overlap", tag, texts.get(tag), "text", "程序按今天涨停的票对的;一只票可以挂几个题材,各题材的只数不能相加") : null);
}

/** 一个题材最多列几只上榜的票(按净额大小);多的只报总数 */
const DRAGON_PER_THEME = 6;

/**
 * 每个题材今天涨停的票里哪几只上了龙虎榜、是净买还是净卖,由程序按代码对好。
 *
 * 主线段要把龙虎榜和题材串起来说。在龙虎榜那条后面标涨停原因还不够:2026-12-25 让模型先想再写,写了两遍,
 * 两遍都把三六零(AI安全+网络安全+纳米AI)算进数据安全这条线;数据安全里净卖的安恒信息排在榜单中间、资料包没放下,也就没人提。
 * 天梯、龙虎榜有一份没取全就不写(没上榜和没取到分不开)。
 * 同一只票常上几张榜(12-25 天融信当天净买 1.45 亿、三日累计 2.52 亿):今天那张写在前面,几日累计的写明是累计;区间会重叠,不相加,也不和一天的数比大小。
 */
export function withThemeDragon(themes: Fetched, ladder: Fetched | undefined, dragon: Fetched | undefined, date: string): Fetched {
  if (!isWhole(ladder) || !isWhole(dragon)) return themes;
  const nets = new Map<string, Evidence[]>();
  for (const e of dragon.watchRows ?? dragon.evidence) {
    if (e.field !== "dragon_tiger_market_net_buy" || periodEnd(e) !== date || typeof e.value !== "number" || !Number.isFinite(e.value) || !codeIn(e)) continue;
    nets.set(codeIn(e), [...(nets.get(codeIn(e)) ?? []), e]);
  }
  const groups = themeMembers(themes, ladder, date);
  const net = (e: Evidence) => `${listSpan(e)}${Number(e.value) < 0 ? "净卖" : "净买"} ${valueText({ ...e, value: Math.abs(Number(e.value)) })}`;
  // 今天一天的在前;几条理由上的是同一张榜时数一样,只留一个
  for (const [code, rows] of nets) nets.set(code, rows.filter((e, i) => rows.findIndex((o) => net(o) === net(e)) === i).sort((a, b) => Number(!!listSpan(a)) - Number(!!listSpan(b))));
  const head = (code: string) => nets.get(code)![0]!, size = (code: string) => Math.abs(Number(head(code).value));
  return afterMembers(themes, date, (tag) => {
    const all = groups.get(tag);
    if (!all?.length) return null;
    const on = all.filter((m) => nets.has(m.code)).sort((a, b) => Number(!!listSpan(head(a.code))) - Number(!!listSpan(head(b.code))) || size(b.code) - size(a.code));
    const shown = on.slice(0, DRAGON_PER_THEME).map((m) => {
      const [first, ...more] = nets.get(m.code)!;
      const rest = more.map((e) => `${listSpan(e) ? "" : "另一张榜"}${net(e)}`).join("、");
      return `${m.name}${net(first!)}${rest ? `(${rest})` : ""}`;
    });
    const buy = on.filter((m) => Number(head(m.code).value) >= 0).length, sell = on.length - buy;
    const sides = on.length < 2 ? "" : !sell ? ",都是净买" : !buy ? ",都是净卖" : `,净买 ${buy} 只、净卖 ${sell} 只`;
    const text = on.length ? `共 ${on.length} 只${sides}${on.length > shown.length ? `,净额最大的 ${shown.length} 只` : ""}:${shown.join("、")}` : `今天涨停的 ${all.length} 只都没上龙虎榜`;
    return synthEvidence(date, "topic_dragon", tag, text, "text", `程序拿这个题材今天涨停的 ${all.length} 只和当天全部龙虎榜按代码对的;几只净买几只净卖,按每只写在最前面的那个数算;不在这里的票不是这个题材的`);
  });
}

/** 取数层按昨日板位分组的五种结果(shortline_facts.py 的 RESULT_ORDER);跌停的不算在「跌超5%」里,这里合在一起说 */
const FEEDBACK_RESULTS = ["晋级涨停", "收红", "小跌", "跌超5%", "跌停"];

/**
 * 昨天涨停的票按昨天的板位看今天,由程序合成两行:每一档今天怎么样;没收涨的都在哪几档。放在盘面事实最前面,换掉原来那二十来行。
 *
 * 情绪段要回答「亏钱集中在哪批票」,资料里是每一档五种结果各一行,得自己拼:2026-12-21 没收涨的 13 只全是昨天的首板,
 * 稿子写成「亏钱的一头没在昨天涨停这批票上」,还补了一句「其余板位没放进资料包」(昨天最高就是 3 板)。
 * 每一档五种结果要加得回这一档的只数,有一处对不上就原样留着。
 */
export function withYesterdayByTier(facts: Fetched, date: string): Fetched {
  const mine = (e: Evidence) => e.field.startsWith("feedback_") && periodEnd(e) === date, rows = facts.evidence.filter(mine);
  const tiers = new Map<string, { total: number; counts: (number | undefined)[] }>();
  for (const e of rows) if (e.field === "feedback_tier_total" && typeof e.value === "number") tiers.set(String(e.record_key), { total: e.value, counts: [] });
  for (const e of rows) {
    if (e.field !== "feedback_count") continue;
    const [tier = "", result = ""] = String(e.record_key).split("|"), at = FEEDBACK_RESULTS.indexOf(result), cell = tiers.get(tier);
    if (!cell || at < 0 || typeof e.value !== "number") return facts;
    cell.counts[at] = e.value;
  }
  const boards = (tier: string) => (tier === "首板" ? 1 : Number(/^(\d+)板$/.exec(tier)?.[1] ?? 0));
  const groups = [...tiers].map(([tier, { total, counts }]) => {
    const [again = NaN, up = NaN, slip = NaN, deep = NaN, limit = NaN] = counts;
    return { name: boards(tier) > 1 ? `${boards(tier)} 板` : tier, boards: boards(tier), total, again, up, down: slip + deep + limit, deep: deep + limit };
  }).sort((a, b) => b.boards - a.boards);
  if (!groups.length || groups.some((g) => g.again + g.up + g.down !== g.total)) return facts;
  // 昨天炸板的(只有没用上定稿记录那天才有这一档)不是涨停股,单说,不算进「没收涨的」
  const sealed = groups.filter((g) => g.boards), lost = sealed.filter((g) => g.down).sort((a, b) => b.down - a.down), deep = lost.filter((g) => g.deep).sort((a, b) => b.deep - a.deep);
  if (!sealed.length) return facts;
  const sum = (list: typeof groups, of: (g: (typeof groups)[number]) => number) => list.reduce((n, g) => n + of(g), 0);
  const was = (g: (typeof groups)[number]) => (g.boards > 1 ? ` ${g.name}` : g.name);
  const how = (g: (typeof groups)[number]) => [g.again ? `再涨停 ${g.again} 只` : "", g.up ? `${g.again ? "其余" : ""}收涨 ${g.up} 只` : "", g.down ? `没收涨 ${g.down} 只` : ""].filter(Boolean).join("、");
  const byTier = groups.map((g) => `${g.boards ? "" : "另外,"}${g.name} ${g.total} 只里${how(g)}`).join(";");
  const deepText = !deep.length ? ",没有跌超 5% 的" : `,其中跌超 5% 的 ${sum(deep, (g) => g.deep)} 只${lost.length > 1 ? `(${deep.map((g) => `${g.name} ${g.deep} 只`).join("、")})` : ""}`;
  const losers = !lost.length ? `一只都没有,昨天涨停的 ${sum(sealed, (g) => g.total)} 只今天全部收涨`
    : `${sum(lost, (g) => g.down)} 只${lost.length === 1 ? `,全是昨天的${was(lost[0]!)}` : `:${lost.map((g) => `昨天${was(g)}的 ${g.total} 只里 ${g.down} 只`).join("、")}`}${deepText}`;
  const lines = [
    synthEvidence(date, "feedback_losers", "", losers, "text", "平盘也算没收涨;程序按昨天的板位数的"),
    synthEvidence(date, "feedback_by_tier", "", byTier, "text", `程序数的,各档都在这里${sealed[0]!.boards > 1 ? `:昨天最高 ${sealed[0]!.boards} 板` : ":昨天全是首板"}`),
  ];
  return { ...facts, evidence: [...lines, ...facts.evidence.filter((e) => !mine(e))] };
}

/**
 * 「板位结构连续」那条后面写上各档几只。
 *
 * 稿子说「4 板到 1 板各档都有票」时引的是这一条,原文里没有板位,核对时对不上数(2026-12-25 两遍都被标成没给来源)。
 * 各档只数从连板天梯抄(情绪那份只列 2 板以上,没有首板);只改这段文字,编号不动。天梯没取到就原样。
 */
export function withTierCounts(emotion: Fetched, ladder: Fetched | undefined, date: string): Fetched {
  const rows = (ladder?.watchRows ?? ladder?.evidence ?? [])
    .filter((e) => e.field === "ladder_tier_count" && periodEnd(e) === date && typeof e.value === "number" && /^\d+板$/.test(String(e.record_key ?? "")));
  if (!rows.length) return emotion;
  const tiers = rows.sort((a, b) => parseInt(String(b.record_key), 10) - parseInt(String(a.record_key), 10)).map((e) => `${e.record_key} ${e.value} 只`).join("、");
  return { ...emotion, evidence: emotion.evidence.map((e) => e.field === "ladder_note" && periodEnd(e) === date && typeof e.value === "string" ? { ...e, value: `${e.value};各档:${tiers}` } : e) };
}

/** 昨天 2 板以上的票分在这两档里(取数层晋级分档:首板是「1进2」,不算在内) */
const MULTI_BOARD_TIERS = ["2进3", "3板以上晋级"] as const;

/** 昨天 2 板以上一共几只、今天几只晋级:两档加起来。两档缺一项,或和「前一日 2 板以上只数」(另一份名单)对不上,就没有 */
function multiBoardTally(emotion: Fetched | undefined, date: string): { base: number; promoted: number } | null {
  const today = (emotion?.evidence ?? []).filter((e) => periodEnd(e) === date);
  const num = (field: string, key?: string): number | null => {
    const v = today.find((e) => e.field === field && (key === undefined || e.record_key === key))?.value;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  let base = 0, promoted = 0;
  for (const tier of MULTI_BOARD_TIERS) {
    const b = num("promotion_base", tier), p = num("promotion_promoted", tier);
    if (b === null || p === null || p > b) return null;
    base += b; promoted += p;
  }
  const sample = num("consec_premium_sample");
  return !base || (sample !== null && sample !== base) ? null : { base, promoted };
}

/**
 * 昨天 2 板以上、今天断板的有几只,当天最弱的是谁(并列都写)。
 * 天梯的名单按档位顺序给:跟在「N 板 该档只数」后面的没接上的票,昨天是 N-1 板。每一档没接上的只数要等于该档基数减晋级只数、
 * 每只都要有当天涨跌幅(停牌的没有),有一处对不上就没有。
 */
function weakestDropped(ladder: Fetched, date: string): { count: number; text: string } | null {
  const rows = (ladder.watchRows ?? ladder.evidence).filter((e) => periodEnd(e) === date);
  const tierNum = (e: Evidence) => Number(/^(\d+)板$/.exec(String(e.record_key ?? ""))?.[1] ?? NaN);
  const count = (field: string, tier: number) => {
    const v = rows.find((e) => e.field === field && tierNum(e) === tier)?.value;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const ret = new Map(rows.filter((e) => e.field === "ladder_fell_ret").map((e) => [codeIn(e), e.value]));
  const dropped: { name: string; code: string; was: number; ret: number }[] = [];
  const perTier = new Map<number, number>();
  let tier = NaN;
  for (const e of rows) {
    if (e.field === "ladder_tier_count") tier = tierNum(e);
    if (e.field !== "ladder_fell" || !(tier >= 3)) continue;
    const r = ret.get(codeIn(e)), name = String(e.value ?? "").split("（")[0]!.trim();
    if (typeof r !== "number" || !Number.isFinite(r) || !name || !codeIn(e)) return null;
    dropped.push({ name, code: codeIn(e), was: tier - 1, ret: r });
    perTier.set(tier, (perTier.get(tier) ?? 0) + 1);
  }
  for (const [t, n] of perTier) {
    const base = count("ladder_tier_base", t), promoted = count("ladder_tier_promoted", t);
    if (base === null || promoted === null || base - promoted !== n) return null;
  }
  if (!dropped.length) return null;
  const low = Math.min(...dropped.map((d) => d.ret));
  return { count: dropped.length, text: `${dropped.filter((d) => d.ret === low).map((d) => `${d.name}（${d.code}）昨天 ${d.was} 板`).join("、")},今天涨跌幅 ${low}%` };
}

/**
 * 「昨天 2 板以上的票今天怎么样」由程序合成一行,放在连板天梯最前面:几只晋级、几只断板,断板里今天最弱的是谁。
 *
 * 龙头段要说这几个数。让模型自己加、自己挑:2026-12-25 重写同一天的稿,晋级写出过「6 只」和「9 只」(把含首板的整体晋级只数当成了它),
 * 最弱的十几遍里几乎每遍都挑排在名单最前面的那只(2026-12-21 写成昨天 3 板的汇源通信 +1.78%,其实是茂硕电源 +0.12%)。
 * 分成三条给,它又把编号标串(「4 只断板」标到晋级那条、「0.12%」标到断板只数那条);合成一行,只有一个编号。
 * 两份名单的断板只数对不上时不说最弱的是谁;提示词让它这一行没写的就不说,不要自己加、自己挑。
 */
export function withMultiBoards(ladder: Fetched, emotion: Fetched | undefined, date: string): Fetched {
  const tally = multiBoardTally(emotion, date), weak = weakestDropped(ladder, date);
  if (!tally && !weak) return ladder;
  const dropped = tally ? tally.base - tally.promoted : weak!.count;
  const counts = !tally ? `断板 ${dropped} 只` : !dropped ? `一共 ${tally.base} 只,全部晋级` : !tally.promoted ? `一共 ${tally.base} 只,全部断板` : `一共 ${tally.base} 只,${tally.promoted} 只晋级、${dropped} 只断板`;
  const line = synthEvidence(date, "multi_board_today", "", `${counts}${weak?.count === dropped ? `;断板里今天最弱的是${weak.text}` : ""}`, "text",
    "晋级和断板的只数、断板里最弱的是谁,都由程序按昨天和今天的涨停名单数好、挑好了");
  return { ...ladder, evidence: [line, ...ladder.evidence] };
}

/**
 * 连板天梯每只票写明它在哪一档。
 *
 * 取数层给的板位写法是「10天6板」这种(几天里几个板),连板数只体现在它排在哪一档下面:
 * 2026-12-21 的最高标国光电器连板 4 板、写法是「10天6板」,模型写「最高标 4 板」时引它这条对不上数,
 * 还写出过「资料里 4 板那只的题材串没有给出」。改成「4板(10天6板)」;写法本来就是「N板」的不动。只改这段文字,编号不动。
 * 昨天涨停、今天没接上的也一样:同一天的西安饮食写着「昨日 13天8板」,其实昨天只是首板(排在 2 板那一档下面),
 * 不写明就会被当成昨天的高位股。改成「昨日 1板(13天8板)」。
 */
export function withLadderTiers(ladder: Fetched, date: string): Fetched {
  const mark = (rows: Evidence[]): Evidence[] => {
    let tier = "";
    return rows.map((e) => {
      if (periodEnd(e) !== date) return e;
      if (e.field === "ladder_tier_count") tier = /^\d+板$/.test(String(e.record_key ?? "")) ? String(e.record_key) : "";
      const fell = e.field === "ladder_fell";
      if ((e.field !== "ladder_stock" && !fell) || !tier || typeof e.value !== "string") return e;
      const parts = e.value.split("｜"), lead = fell ? "昨日 " : "", boards = fell ? `${Number.parseInt(tier, 10) - 1}板` : tier, label = parts[1]?.slice(lead.length);
      if (!label || !parts[1]!.startsWith(lead) || label === boards) return e;
      parts[1] = `${lead}${boards}(${label})`;
      return { ...e, value: parts.join("｜") };
    });
  };
  return { ...ladder, evidence: mark(ladder.evidence), ...(ladder.watchRows ? { watchRows: mark(ladder.watchRows) } : {}) };
}

/**
 * 首板只留只数,不逐只列:龙头段只问 2 板以上的和昨天的高位股,2026-12-21 那 77 只首板占掉它四成多的字。
 * 题材梯队、龙虎榜对原因、自选这几步都要用整张名单,用完了才去;一只 2 板以上的都没有时留着,最高标就在里面。
 */
export function withoutFirstBoards(ladder: Fetched, date: string): Fetched {
  const stock = (e: Evidence) => e.field === "ladder_stock" && periodEnd(e) === date, first = (e: Evidence) => stock(e) && /^[^｜]*｜1板(?=$|｜|\()/.test(String(e.value));
  if (!ladder.evidence.some((e) => stock(e) && !first(e))) return ladder;
  return { ...ladder, evidence: ladder.evidence.filter((e) => !first(e)).map((e) => e.field === "ladder_tier_count" && e.record_key === "1板" && periodEnd(e) === date
    ? { ...e, note: [e.note, "首板只给只数,没有逐只列"].filter(Boolean).join(";") } : e) };
}

/**
 * 最高连板比前一日高了、平了还是低了,由程序比好。
 *
 * 龙头段要说空间有没有变,资料里只有今天的最高板:2026-12-21 今天 4 板、前一日 3 板,模型几遍都写成「空间停在原处」。
 * 前一日的最高板从天梯各档的基数推:「N 板 晋级基数」是前一日 N-1 板的只数,有基数的最高一档减一就是前一日的最高板
 * (前一日的最高标今天断板了,那一档今天 0 只、基数照样在)。前一日涨停池没取到(一档基数都没有)、今天最高板没取到就不写。
 */
export function withHighestChange(ladder: Fetched, date: string): Fetched {
  const rows = (ladder.watchRows ?? ladder.evidence).filter((e) => periodEnd(e) === date);
  const today = rows.find((e) => e.field === "ladder_highest")?.value;
  const tiers = rows.filter((e) => e.field === "ladder_tier_base" && typeof e.value === "number" && e.value > 0)
    .map((e) => Number(/^(\d+)板$/.exec(String(e.record_key ?? ""))?.[1] ?? NaN)).filter((n) => Number.isFinite(n));
  if (typeof today !== "number" || !Number.isInteger(today) || today < 1 || !tiers.length) return ladder;
  const prev = Math.max(...tiers) - 1;
  if (prev < 1) return ladder;
  const diff = today - prev;
  const text = `今天 ${today} 板,前一日 ${prev} 板,${diff > 0 ? `高 ${diff} 板` : diff < 0 ? `低 ${-diff} 板` : "持平"}`;
  const change = synthEvidence(date, "ladder_highest_change", "", text, "text", "程序拿今天的最高连板和前一日涨停池里的最高连板比的");
  return { ...ladder, evidence: [change, ...ladder.evidence] };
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
    id: "leader", sources: ["board_ladder", "brief", "emotion"], desc: "最高标是谁、在不在主线上、昨天的高位股今天怎么样、梯队有没有断层",
    prompt: () => renderPrompt("finance.review.section-leader"),
  },
  {
    id: "capital", sources: ["trend", "margin", "turnover", "board_flow"], desc: "成交比昨天多还是少、融资在加还是在减、最活跃的票和行业是涨是跌",
    prompt: () => renderPrompt("finance.review.section-capital"),
  },
  {
    // 汇总除了前面几段的正文,还有自己的小资料包:昨天写的验证的对账、自选、近 10 日读数(给明日验证定阈值)
    id: "summary", sources: ["verify", "watch", "series"], desc: "一句话定性、三条要点、昨天写的验证对不对、自选、明天看什么",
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
/** 明日验证清单里各项读数在复盘日的值(没取到的是 null) */
export type DayReadings = Readonly<Record<string, number | null>>;
export interface Fetched {
  watchRows?: Evidence[]; source: SourceDef; evidence: Evidence[]; gaps: string[]; settled: boolean | null;
  /** 名单只列了一部分时,一共几条、列了哪些:写在资料包那一块的标题后面。同一件事在 gaps 里也有一句,那是给页面「取材范围」看的 */
  listed?: string | undefined;
  /** 只有「昨天写的验证」这一份带:复盘日各项读数,筛明日验证建议用 */
  readings?: DayReadings;
  /** 这个来源背后各个取数单元的指纹(存这一版时一起存,见 review_fingerprint.ts);程序拼的、没去取的没有 */
  prints?: DataPrint[];
  /** 只有按题材线数过的「当日题材」带:线名 → 并进来的涨停原因标签(review_lines.ts) */
  lineTags?: ReadonlyMap<string, readonly string[]>;
}
export interface Dossier {
  text: string; count: number; values: number[];
  /** 同一批出处带上单位量级:核对正文用它(严格比,不再七种倍率乱试) */
  scaled: ScaledValue[];
  /** 每条证据自己的数:正文标了哪条就只和哪条比 */
  byId: Map<string, ScaledValue[]>;
  lines: Map<string, string>; gaps: string[];
}
export { shortlineClaims, type Audit, type ScaledValue };

export function safeNote(v: unknown): string {
  const t = String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return t.length > MAX_NOTE ? `${t.slice(0, MAX_NOTE)}…` : t;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PARTIAL_SHOWN = 3;

/**
 * 「不完整」后面写清少的是哪几样(取不到的读数要写明原因)。取数层把每一样写在 missing 里:
 * 「北证50(899050) 没取到:新浪 ReadTimeout;东财 RuntimeError…」。冒号后面是排障用的报错,不给人看也不给模型;「源字段 xx 缺失」全是内部名字,不写。
 * 原来只认 degraded 一处:2026-12-21 那份只剩一句「主要指数与两市成交额:不完整」,看不出少的只是北证50。
 */
export function partialNote(env: unknown): string {
  const e = (env && typeof env === "object" ? env : {}) as { extra?: { degraded?: unknown }; missing?: unknown };
  const each = (Array.isArray(e.missing) ? e.missing : []).map((m: { reason?: unknown } | null) => (typeof m?.reason === "string" && !m.reason.startsWith("源字段") ? m.reason : ""))
    .map((r) => r.replace(/(没取到|未取得)[:：].*$/s, "$1").replace(/[（(]\d{6}[)）]/g, "").trim());
  const all = [...new Set([typeof e.extra?.degraded === "string" ? e.extra.degraded : "", ...each].filter(Boolean).map((r) => safeNote(r)))];
  if (!all.length) return "";
  return `(${all.slice(0, PARTIAL_SHOWN).join(";")}${all.length > PARTIAL_SHOWN ? `;一共 ${all.length} 处` : ""})`;
}

/**
 * 一个来源的证据:去掉复盘那天之后的,再按 cap 只留前后几条记录。被去掉的数一律写进缺口 —— 悄悄少一半证据,
 * 写出来照样像一篇完整的复盘。挑法本身(upTo、capRows)和数据指纹共用:查看时按同一套挑法比。
 */
export function selectEvidence(src: Pick<SourceDef, "title" | "cap" | "capped">, raw: Evidence[], date: string): { kept: Evidence[]; gaps: string[]; listed?: string } {
  const gaps: string[] = [];
  const inRange = upTo(raw, date);
  if (raw.length && !inRange.length) return { kept: [], gaps: [`${src.title}:只有 ${date} 之后的数据,不用`] };
  if (inRange.length < raw.length) gaps.push(`${src.title}:去掉了 ${raw.length - inRange.length} 条 ${date} 之后的数据`);
  const cap = src.cap, c = capRows(inRange, cap);
  if (!cap || c.kept >= c.total) return { kept: c.rows, gaps };
  const some = [cap.head ? `前 ${cap.head} 条` : "", cap.tail ? `后 ${cap.tail} 条` : ""].filter(Boolean).join("和"), what = src.capped ?? "";
  gaps.push(`${src.title}:${what}共 ${c.total} 条记录,资料包只放了${some},其余 ${c.total - c.kept} 条没放进来`);
  return { kept: c.rows, gaps, listed: `${what}一共 ${c.total} 条,这里列了${some}` };
}

const unitText = (u: unknown) => {
  const s = String(u ?? "");
  if (!s || ["n/a", "text", "date"].includes(s)) return "";
  return s;
};
/** 四舍五入到 d 位、去掉末尾的 0 */
const trimmed = (n: number, d: number) => String(Number(n.toFixed(d)));

/**
 * 证据值的写法。封板时间是 6 位 HHMMSS 文字(「133925」),写成 13:39:25:模型照这个写,
 * 核对正文时两边按同一种写法取数;不转的话模型写对了的时刻全被记成「没有交代出处」(VA 复盘实跑 2026-10-10,题材段 9 个)。
 */
export function valueText(e: Evidence): string {
  // 金额换成亿 / 万、比值换成百分数:让模型照抄就对,不用它自己换算(核对时仍按原值和原单位)
  if (typeof e.value === "number" && Number.isFinite(e.value)) {
    if (e.unit === "小数") return `${trimmed(e.value * 100, 2)}%`;
    if (e.unit === "元" && Math.abs(e.value) >= 1e8) return `${trimmed(e.value / 1e8, 2)}亿元`;
    if (e.unit === "元" && Math.abs(e.value) >= 1e4) return `${trimmed(e.value / 1e4, 2)}万元`;
    if (e.unit === "万元" && Math.abs(e.value) >= 1e4) return `${trimmed(e.value / 1e4, 2)}亿元`;
    return `${safeNote(e.value)}${unitText(e.unit)}`;
  }
  const v = safeNote(e.value).replace(/(首封 )(\d{2})(\d{2})(\d{2})(?!\d)/, "$1$2:$3:$4");
  return `${/HHMMSS/.test(String(e.note ?? "")) && /^\d{6}$/.test(v) ? `${v.slice(0, 2)}:${v.slice(2, 4)}:${v.slice(4)}` : v}${unitText(e.unit)}`;
}

/** 记录名里给程序分类用的前缀(stock|300750、industry|BK1205)不给人看 */
const keyText = (k: unknown) => safeNote(k).replace(/^(?:stock|industry|concept|index|margin|amount)\|/, "").replace(/\|/g, " · ");
const fieldText = (f: string) => FIELD_LABELS[f] ?? f;

/** 一条证据在「查看依据」里的写法(资料包里省掉复盘日当天的日期和重复的说明) */
export function evidenceLine(e: Evidence, opts: { note?: boolean; omitPeriod?: string } = {}): string {
  const key = e.record_key ? `${keyText(e.record_key)} ` : "";
  const note = opts.note !== false && e.note ? ` — ${safeNote(e.note)}` : "";
  const period = e.period && e.period === opts.omitPeriod ? "" : ` (${e.period ?? "日期不明"})`;
  return `${key}${fieldText(e.field)} = ${valueText(e)}${period} [${e.id}]${note}`;
}

/** 2026-12-24 以前存下的依据行写的是英文字段名:读出来时换成中文 */
const labelledLine = (line: string) => line.replace(/(^|\s)([a-z][a-z0-9_]+)(?= = )/, (m, sp: string, f: string) => (FIELD_LABELS[f] ? `${sp}${FIELD_LABELS[f]}` : m));

/**
 * 资料包里写成文字的数也是出处:上榜理由「日涨幅达到15%」、首封时间「13:39:25」(见 valueText)、缺口「其余 52 条没放进来」。
 * 模型看得到、照着写,只收数值字段的话这些全被记成「没有交代出处」(VA 复盘实跑 2026-10-10,龙虎榜段几乎都是这种)。
 * 用和核对正文同一个取数规则(claimTokens),两边对得上;日期、代码、证据编号照样不算数。
 */
const textNumbers = (t: string) => (t ? claimTokens(t).map((x) => x.n) : []);

/** 总额度分给几个来源:小的用多少给多少,省下的让给大的 */
export function allot(sizes: readonly number[], total: number): number[] {
  const out = sizes.map(() => 0);
  let left = total;
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[a]! - sizes[b]!);
  order.forEach((i, k) => { out[i] = Math.min(sizes[i]!, Math.floor(left / (order.length - k))); left -= out[i]!; });
  return out;
}

/**
 * 把几个来源拼成一段的资料包。省篇幅(意思不变):同一来源里同一字段的同一句说明只写第一次;日期是复盘日当天的不写。
 * 「查看依据」用的原行(lines)保留完整写法。
 * 放不下时按来源分额度、各从自己的尾部裁:一刀切尾部的话,排在后面的来源会整个没有。
 * 🔴 出处(values / scaled / byId / lines)只登记真放进去的行 —— 模型没看到的数,写出来也不能算有来源。
 * 名单只列了一部分的,在标题后面写明;gaps 两种话都留着给页面用,给模型的只有真没取到的(dossierBlocks)。
 */
export function renderDossier(parts: Fetched[], date: string): Dossier {
  const out: string[] = [];
  const values: number[] = [];
  const scaled: ScaledValue[] = [];
  const byId = new Map<string, ScaledValue[]>();
  const lines = new Map<string, string>();
  const gaps: string[] = [];
  let count = 0;
  const blocks = parts.map((p) => {
    gaps.push(...p.gaps);
    const seen = new Set<string>();
    return {
      title: p.source.title, listed: p.listed ?? "",
      rows: p.evidence.map((e) => {
        const k = `${e.field}\u0000${safeNote(e.note)}`;
        const line = `- ${evidenceLine(e, { note: !seen.has(k), omitPeriod: date })}`;
        seen.add(k);
        return { e, line };
      }),
    };
  }).filter((b) => b.rows.length);
  const heading = (b: (typeof blocks)[number]) => b.title.length + b.listed.length + 8;
  const size = (b: (typeof blocks)[number]) => heading(b) + b.rows.reduce((n, r) => n + r.line.length + 1, 0);
  const quota = allot(blocks.map(size), MAX_DOSSIER);
  blocks.forEach((b, i) => {
    let used = heading(b);
    const fit = b.rows.findIndex((r) => (used += r.line.length + 1) > quota[i]!);
    const rows = fit < 0 ? b.rows : b.rows.slice(0, fit), cut = b.rows.length - rows.length;
    if (cut) gaps.push(`${b.title}:资料包放不下,后 ${cut} 条没进这一段`);
    if (!rows.length) return;
    const listed = [b.listed, cut ? `篇幅有限,末尾 ${cut} 条没列` : ""].filter(Boolean).join(";");
    out.push(`### ${b.title}${listed ? ` — ${listed}` : ""}`);
    values.push(...textNumbers(listed));
    scaled.push(...scaledOfText(listed));
    for (const { e, line } of rows) {
      count++;
      const own: ScaledValue[] = [];
      if (typeof e.value === "number" && Number.isFinite(e.value)) { values.push(e.value); own.push(scaledOfEvidence(e.value, e.unit)); }
      else { values.push(...textNumbers(valueText(e))); own.push(...scaledOfText(valueText(e))); }
      const words = [safeNote(e.record_key), safeNote(e.note)];
      values.push(...words.flatMap(textNumbers));
      own.push(...words.flatMap(scaledOfText));
      scaled.push(...own);
      byId.set(e.id, own);
      lines.set(e.id, evidenceLine(e));
      out.push(line);
    }
  });
  const { missing } = splitGaps(gaps);
  values.push(...missing.flatMap(textNumbers));
  scaled.push(...missing.flatMap(scaledOfText));
  return { text: out.join("\n"), count, values, scaled, byId, lines, gaps };
}

export async function fetchSource(ctx: ServiceContext, src: SourceDef, date: string, today: string, signal: AbortSignal): Promise<Fetched> {
  const r = await fetchOne(ctx, src, date, today, signal);
  // 候补只给当天的,往日不去试:多一条「只给当天」的缺口说的是同一件事
  if (r.evidence.length || !src.fallback || ((src.todayOnly || src.fallback.todayOnly) && date !== today)) return r;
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
      const { kept, gaps, listed } = selectEvidence(src, r.evidence, date);
      return { source: src, evidence: kept, gaps: [...r.gaps, ...gaps], listed, settled: null, ...(r.prints ? { prints: r.prints } : {}), ...(r.readings ? { readings: r.readings } : {}) };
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
    const { kept, gaps, listed } = selectEvidence(src, raw, date);
    if (env?.status === "partial") gaps.unshift(`${src.title}:不完整${partialNote(env)}`);
    // 短名单仅用于通用段落。个人匹配保留同一交易日的完整公开名单，绝不往公共缓存写用户代码。
    const watchRows = ["board_ladder", "firstboard", "dragon", "turnover"].includes(src.key)
      ? raw.filter(e => !DATE_RE.test(periodEnd(e)) || periodEnd(e) === date) : undefined;
    return { source: src, evidence: kept, gaps, listed, settled, prints: print(statusOf(env?.status), r.fetched_at, raw), ...(watchRows ? { watchRows } : {}) };
  } catch (e) {
    if (signal.aborted) throw e;
    return { source: src, evidence: [], gaps: [`${src.title}:没取到(${safeNote(e instanceof Error ? e.message : String(e)).slice(0, 120)})`], settled: null, prints: print("failed", nowIso(), []) };
  }
}

// ---------------------------------------------------------------- 核对
/**
 * 正文数字核对。🔴 用严格规则(见 review_numbers.ts):计数整数相等、万 / 亿不互换、正负号一致、全角和中文数字照样核,
 * 标了证据编号的只和那条比,算式的运算数也要有来源。只给数字(旧调用方)时按「单位不明」处理。
 */
export function auditText(text: string, known: readonly (number | ScaledValue)[], byId?: ReadonlyMap<string, readonly ScaledValue[]>): Audit {
  return auditClaims(text, known.map((k) => (typeof k === "number" ? { v: k, scale: null } : k)), byId).audit;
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

/** 建议没采用的几种原因(写进说明,数清楚各几条) */
interface Dropped { shape: number; gate: number; threshold: number; unsourced: number; impossible: number; against: number }
const METRIC_BY_KEY = new Map(VERIFY_METRICS.map((m) => [m.key, m]));

/**
 * 这个方向下一个交易日有没有可能出现。对账按「变动超过 eps 才算升降」:只数和比率不会低于 0、比率不会高于 1,
 * 今天的读数离边界不到 eps,这个方向就永远对不上(跌超 5% 的今天 0 家,写「下降」的那条采用了也只会判不成立)。
 * 今天的读数没取到、或是没有边界的涨跌幅,不拦。
 */
export function reachable(metric: string, direction: Direction, today: number | null | undefined): boolean {
  const m = METRIC_BY_KEY.get(metric);
  if (!m || m.kind === "pct" || today == null || !Number.isFinite(today)) return true;
  if (direction === "down") return today - m.eps > 1e-9;
  if (direction === "up" && m.kind === "rate") return today + m.eps < 1 - 1e-9;
  return true;
}

/**
 * 这条建议写的是不是「推翻今天判断」的方向(「如果跌超5%家数增加,说明修复定性被推翻」)。
 * 明日验证按「写的方向出现了 = 成立」记战绩:照这种记下的,第二天判断对了反而算没成立。网站版 12-21 那天写过的 27 份汇总里 13 份带着这种。
 * 只看第一个「如果」说的:「回升说明修复确认;再降则推翻」写的方向是支持的。
 */
const againstToday = (reason: string) => /推翻|不成立|落空|证伪|站不住|被否/.test(reason.split(/[;；。]|(?!^)如果/)[0]!);

/**
 * 汇总段最后那个 json 代码块:拆出来、逐条校验;不合格的只丢那一条并说明。正文里不再显示这个代码块。
 * 理由和正文一样要过红线和数字核对:用户采用以后它就是自己的条件,不能带着没来源的数。
 * 给了 `pool`(资料包和前面各段的数)才核对数字;给了 `today`(复盘日各项读数)才筛掉不可能出现的方向。
 */
export function parseConditions(text: string, pool?: readonly ScaledValue[], today?: DayReadings): { body: string; conditions: Condition[]; note: string; dropped: Dropped } {
  const dropped: Dropped = { shape: 0, gate: 0, threshold: 0, unsourced: 0, impossible: 0, against: 0 };
  const blocks = [...text.matchAll(/```(?:json)?[ \t]*\n?([\s\S]*?)```/g)];
  const m = blocks[blocks.length - 1];
  if (!m) return { body: text.trim(), conditions: [], note: "AI 没给明日验证建议", dropped };
  // 建议在页面上有自己的一块;正文里又写一行「明日验证:…」的去掉,不说两遍
  const body = (text.slice(0, m.index) + text.slice(m.index! + m[0].length)).replace(/^明日验证(?:建议)?[:：].*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  const bad = { body, conditions: [], note: "AI 给的明日验证建议格式不对,没采用", dropped };
  let raw: unknown;
  try { raw = JSON.parse(m[1]!); } catch { return bad; }
  if (!Array.isArray(raw)) return bad;
  const out: Condition[] = [];
  for (const x of raw) {
    const o = (x && typeof x === "object" && !Array.isArray(x) ? x : {}) as Record<string, unknown>;
    const metric = typeof o.metric === "string" ? o.metric.trim() : "";
    const direction = typeof o.direction === "string" ? o.direction.trim() : "";
    if (!METRIC_KEYS.has(metric) || !(DIRECTIONS as string[]).includes(direction) || out.some((c) => c.metric === metric) || out.length >= MAX_CONDITIONS) { dropped.shape++; continue; }
    const reason = (typeof o.reason === "string" ? o.reason : "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\[\s*ev-[^\]]*\]/g, "").trim().slice(0, 200);
    if (!reviewLineOk(reason)) { dropped.gate++; continue; }
    const why = pool ? reasonProblem(reason, pool) : null;
    if (why) { dropped[why]++; continue; }
    if (today && !reachable(metric, direction as Direction, today[metric])) { dropped.impossible++; continue; }
    if (againstToday(reason)) { dropped.against++; continue; }
    out.push({ metric, direction: direction as Direction, reason });
  }
  const note = [
    dropped.shape ? `另有 ${dropped.shape} 条建议不在读数清单里、方向不对、重复或超出 ${MAX_CONDITIONS} 条,没采用` : "",
    dropped.threshold ? `${dropped.threshold} 条的理由写了具体门槛(对账只看升、降、持平),没采用` : "",
    dropped.unsourced ? `${dropped.unsourced} 条的理由里有资料里没有的数,没采用` : "",
    dropped.gate ? `${dropped.gate} 条的理由带买卖建议口吻,没采用` : "",
    dropped.impossible ? `${dropped.impossible} 条写的方向下一个交易日不可能出现(今天的读数已经到头),没采用` : "",
    dropped.against ? `${dropped.against} 条写的是推翻今天判断的方向(记下来的话,判断对了反而算没成立),没采用` : "",
  ].filter(Boolean).join(";");
  return { body, conditions: out, note, dropped };
}

/** 交来的是不是一篇中文正文(去掉证据编号和网址再数字数;和辩论同一判据) */
export function formatOk(text: string): boolean {
  if (!text.trim()) return false;
  const prose = text.replace(/\bev-[A-Za-z0-9_-]+\b|https?:\/\/\S+|```[\s\S]*?```/g, "");
  const han = (prose.match(/\p{Script=Han}/gu) ?? []).length;
  const latin = (prose.match(/[a-z]/gi) ?? []).length;
  return han > 0 && han >= latin * 0.2;
}

/** 一段该长什么样:要有的标签行、正文字数上限(不算证据编号和代码块;比提示词要求的宽一倍,只拦明显写跑了的) */
export interface StageShape { tags: readonly string[]; max: number }
const SECTION_SHAPE: StageShape = { tags: ["结论"], max: 400 };
const SUMMARY_SHAPE: StageShape = { tags: ["定性", "要点", "回看", "自选", "存疑"], max: 600 };

const CITE_LIST = String.raw`ev-[0-9a-f]{6,}(?:\s*[,，、;；]\s*ev-[0-9a-f]{6,})*`;
/** 每段、汇总、周报用到的行标签;和页面认的是同一套(desktop 的 reviewDigest.ts) */
const LINE_TAGS = "定性|结论|要点|存疑|看点|回看|自选";
/** 忘了填编号、照格式留下的占位:「昨天的 50 只[x]」「[ev]」「[ev-编号]」。空的 [] 不算:那是「不提验证建议」 */
const BLANK_CITE = /[[【]\s*(?:[xX?？]+|(?:ev-?)?(?:[xX]+|编号|…|\.{3})|ev|证据编号)\s*[\]】]/g;
/**
 * 编号本身对、只是括号写错的(`[ev-2e7e7b23b140}`、`【ev-…】`)直接改正,不为它重写一次;加粗符号页面按标签行显示,去掉。
 * 占位的括号去掉,那个数照样核对有没有来源。标签写重的也在这里收拾(2026-12-25 三遍里有一遍):「自选:自选:无。」「回看:昨天没写验证,回看:无。」,页面会把后半句当成内容摆出来。
 */
export const tidyText = (text: string): string => text.trim().replace(/\*\*/g, "")
  .replace(new RegExp(String.raw`[[【(（{]\s*(${CITE_LIST})\s*[\]】)）}]`, "g"), "[$1]")
  .replace(BLANK_CITE, "")
  .replace(new RegExp(String.raw`^(${LINE_TAGS})[:：]\s*(?:\1[:：]\s*)+`, "gm"), "$1:")
  .replace(/^(回看|自选|存疑)[:：].*\1[:：]\s*无[。.]?[^\S\n]*$/gm, "$1:无");

/** 写法上的毛病(空 = 合格):给重写那一次用,一条说一件事 */
export function shapeProblems(text: string, shape: StageShape): string[] {
  const body = text.replace(/```[\s\S]*?```/g, "").trim();
  const out: string[] = [];
  const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const missing = shape.tags.filter((t) => !lines.some((l) => new RegExp(`^${t}[:：]\\s*\\S`).test(l)));
  if (missing.length) out.push(`缺「${missing.join(":」「")}:」开头的行`);
  const size = body.replace(/\[[^\]\n]*\]/g, "").replace(/\s/g, "").length;
  if (size > shape.max) out.push(`正文 ${size} 字,太长`);
  if (/ev-/.test(body.replace(new RegExp(String.raw`\[${CITE_LIST}\]`, "g"), ""))) out.push("证据编号没有写成 [ev-编号] 的样子");
  if (/[?？]\s*不[,，是对]|等等[,，]|让我(?:再|重新)|重新算一/.test(body)) out.push("把自己的演算过程写进了正文");
  return out;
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
  /** 前面各段自己算出来、运算数都有来源的结果:汇总可以接着用 */
  proven: ScaledValue[];
  /** 复盘日各项读数(明日验证清单那几项):筛建议用;周报没有 */
  readings?: DayReadings;
  abort: AbortController;
  finishedAt: number | null;
  finished: Promise<void>;
  /** 进度变了:排一次落盘(节流) */
  changed: () => void;
}
/** 落盘的那份:页面要看的状态 + 归属(哪种稿、哪一组)和写完的时刻 */
interface StoredRun extends Omit<ReviewRun, "outcome"> { kind: string; group: string; finishedAt: number | null }
export type TurnFn = (message: string, session: string, signal?: AbortSignal, own?: TurnControls) => Promise<string>;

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
  /** 这种稿的开场(系统提示);也算进共用段的键,换了开场就不用旧稿 */
  preamble: string;
  /** 各段该有的样子 */
  shape: (id: string) => StageShape;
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
  /** 共用的那几段单独的思考档位和输出上限;不给 = 和别的段一样 */
  shareControls?: TurnControls;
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

/** 标着在写、但没人占着的(那个进程没了)改成失败 */
function failOrphan(ctx: Pick<ServiceContext, "dataRoot">, id: string): Promise<StoredRun | null> {
  return userStore(ctx.dataRoot).docs.update(RUN_KIND, id, (cur) => {
    const x = parseRun(cur);
    if (!x || x.done) return { result: x };
    for (const st of x.stages) if (st.status === "running" || st.status === "pending") { st.status = "failed"; st.error = ORPHANED; }
    x.done = true;
    x.finishedAt = Date.now();
    x.finished_at = x.finished_at ?? new Date().toISOString();
    return { body: JSON.stringify(x), result: x };
  });
}

/** 读一份落盘的稿:过期的删掉当没有;写它的进程没了的改成失败 */
async function readRun(ctx: Pick<ServiceContext, "dataRoot">, id: string, now = Date.now()): Promise<StoredRun | null> {
  const docs = userStore(ctx.dataRoot).docs;
  let r: StoredRun | null;
  try { r = parseRun((await docs.get(RUN_KIND, id))?.body); } catch { return null; }
  if (!r) return null;
  if (expired(r, now)) { await docs.remove(RUN_KIND, id).catch(() => false); return null; }
  return r.done || await userCoord(ctx).held(runHold(id)) ? r : failOrphan(ctx, id);
}

/**
 * 这个使用者落盘的全部稿(顺手清掉过期的);本进程里的用内存里那份(比落盘的新)。
 * 页面每次读进度都走这里:正文一次读齐、谁占着一次问齐,不按稿数往返。
 */
async function allRuns(ctx: Pick<ServiceContext, "dataRoot">): Promise<StoredRun[]> {
  const scope = scopeOf(ctx), now = Date.now();
  const docs = userStore(ctx.dataRoot).docs;
  const rows = (await docs.readAll(RUN_KIND)).flatMap(({ id, body }) => {
    const mine = sessions.get(id);
    if (mine && mine.scope === scope) return [{ id, run: storedOf(mine), mine: true }];
    const run = parseRun(body);
    return run ? [{ id, run, mine: false }] : [];
  });
  const stale = new Set(rows.filter((r) => !r.mine && expired(r.run, now)).map((r) => r.id));
  if (stale.size) await docs.removeMany(RUN_KIND, [...stale]).catch(() => 0);
  const writing = rows.filter((r) => !r.mine && !r.run.done);
  const held = writing.length ? await userCoord(ctx).heldAmong(writing.map((r) => runHold(r.id))) : new Set<string>();
  const out: StoredRun[] = [];
  for (const { id, run, mine } of rows) {
    if (stale.has(id)) continue;
    const kept = mine || run.done || held.has(runHold(id)) ? run : await failOrphan(ctx, id);
    if (kept) out.push(kept);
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
 * 开场(preamble,系统提示)各段一样;分项段:写法与读法边界(各段一样)→ 角色(同一段每天一样)→ 日期 → 资料包 → 缺口 → 交付格式;
 * 汇总段:角色(篇幅要求里说的「上面的格式」指它)→ 写法 → 日期 → 前面各段 → 资料包 → 缺口 → 交付格式。
 */
export function messageFor(s: Session, st: StageState): string {
  const def = SECTIONS.find((x) => x.id === st.id)!;
  const ahead = nextOpenWord(s.date);
  const head = renderPrompt("finance.review.head", {
    date: s.date, unsettled_note: s.settled === false ? renderPrompt("finance.review.unsettled-note") : "",
    // 周五、节前写的那篇:不说的话「明天看涨停家数」指的是休市那天
    break_note: ahead === "明天" ? "" : renderPrompt("finance.review.break-note", { ahead }),
  });
  if (def.id === "summary") return summaryFrame(head, summaryInputs(s), s.dossiers.get("summary"), def.prompt(), rules(true));
  return sectionFrame(head, s.dossiers.get(def.id)!, def.prompt(), rules(false));
}

/** 资料框和没取到的那几项(没有资料就都不放);「只放了前几条」这种取材说明不给模型(见 review_gaps.ts) */
const dossierBlocks = (d: { text: string; gaps: string[]; count?: number } | undefined): string[] => {
  if (!d || !(d.count ?? 1)) return [];
  const { missing } = splitGaps(d.gaps);
  return [renderPrompt("finance.review.dossier", { dossier: d.text }), missing.length ? renderPrompt("finance.review.gaps", { gaps: missing.join("\n") }) : ""];
};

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

/** 一稿核对完的样子;problems 不空就值得重写一次,usable 为假(不是中文正文)不能用 */
interface Draft {
  body: string; usable: boolean; problems: string[]; cut: boolean;
  audit: Audit; proven: ScaledValue[]; cited: { id: string; line: string }[]; unknown: string[];
  conditions?: { list: Condition[]; note: string };
}

function examine(s: Session, st: StageState, raw: string): Draft {
  const summary = st.id === "summary";
  const text = openDayWords(tidyText(raw), nextOpenWord(s.date));
  // 汇总段除了自己的小资料包,还接着用前面各段的:数字和编号对照全部资料包
  const dossiers = summary ? [...s.dossiers.values()] : [s.dossiers.get(st.id)!];
  const pool_ = [...dossiers.flatMap((d) => d.scaled), ...(summary ? s.proven : [])];
  const problems = shapeProblems(text, s.spec.shape(st.id));
  let body = text;
  let conditions: Draft["conditions"];
  if (summary && s.spec.conditions) {
    const p = parseConditions(text, pool_, s.readings);
    body = p.body;
    conditions = { list: p.conditions, note: p.note };
    if (p.dropped.threshold) problems.push("验证建议的理由写了具体门槛,只写方向");
    if (p.dropped.unsourced) problems.push("验证建议的理由里有资料里没有的数");
    if (p.dropped.gate) problems.push("验证建议的理由带买卖建议口吻");
  }
  const gated = gateText(body);
  body = gated.text;
  if (gated.redacted) problems.push(`有 ${gated.redacted} 行带买卖建议口吻或点位,只写已经发生的现象`);
  const cut = body.length > SECTION_TEXT_MAX;
  if (cut) body = body.slice(0, SECTION_TEXT_MAX);
  const byId = new Map(dossiers.flatMap((d) => [...d.byId]));
  const c = citationsOf(body, new Map(dossiers.flatMap((d) => [...d.lines])));
  const a = auditClaims(body, pool_, byId);
  const usable = formatOk(text);
  return { body, usable, problems: usable ? problems : ["不是中文正文", ...problems], cut, audit: a.audit, proven: a.proven, cited: c.cited, unknown: c.unknown, ...(conditions ? { conditions } : {}) };
}

async function runStage(s: Session, st: StageState, ask: TurnFn): Promise<void> {
  const summary = st.id === "summary";
  const own = s.spec.share?.sections.includes(st.id) ? s.spec.shareControls : undefined;
  const turn = async (message: string, session: string, signal: AbortSignal): Promise<string> => {
    try { return await ask(message, session, signal, own); }
    catch (e) {
      // 想得太长把输出上限占满了:这一段改成不想、直接写,不让整段没了
      if (!own || signal.aborted || !(e instanceof ChatError && e.code === "reply_truncated")) throw e;
      return await ask(message, `${session}-direct`, signal);
    }
  };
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
    const shareKey = `${s.spec.preamble}\n${message}`;
    // 上一次用同一份公开资料包、同一个模型写过这一段:直接用,下面照样核对
    const reused = place ? readShared(place, s.date, st.id, shareKey) : null;
    let draft = examine(s, st, reused ?? await turn(message, key, signal));
    if (signal.aborted) throw new ServiceError("cancelled", "已停止");
    if (!reused && draft.problems.length) {
      // 全段只有这一次重写机会:格式、超长、触发红线、建议理由带门槛都并在一起说
      let again: Draft | null = null;
      try { again = examine(s, st, await turn(formatRetryMessage(message, draft.problems), `${key}-format-retry`, signal)); }
      catch (e) {
        // 重写没成,但第一稿能看:用第一稿,不把整段弄没
        if (signal.aborted || !draft.usable || e instanceof ServiceError || (e instanceof ChatError && e.code === "agent_shutdown_failed")) throw e;
      }
      if (signal.aborted) throw new ServiceError("cancelled", "已停止");
      if (again && again.usable && (!draft.usable || again.problems.length <= draft.problems.length)) draft = again;
      if (!draft.usable) throw new ServiceError("bad_output_format", "模型没有交回可用的中文正文,已重试一次");
      if (draft.problems.length) s.gaps.push(`「${st.label}」重写过一次仍有毛病:${draft.problems.join(";")}`);
    }
    if (draft.cut) s.gaps.push(`「${st.label}」正文超过 ${SECTION_TEXT_MAX} 字,存的时候截掉了后面`);
    st.text = draft.body;
    st.audit = draft.audit;
    st.cited = draft.cited;
    st.unknown_cites = draft.unknown;
    if (draft.conditions) { s.conditions = draft.conditions.list; s.conditions_note = draft.conditions.note; }
    s.proven.push(...draft.proven);
    st.status = "done";
    // 只存核对干净、没截断、没被红线删过行的段
    if (place && !reused && !draft.problems.length && !draft.cut && !st.audit.bad_math.length && !draft.unknown.length) writeShared(place, s.date, st.id, shareKey, draft.body);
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
  if (!s.stages.some((x) => x.status === "done")) return;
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
  await save(ctx, s);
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
export async function launchRun(ctx: ServiceContext, spec: RunSpec, init: { date: string; settled: boolean | null; ai: string; model?: string; stages: StageState[]; gaps: string[]; dossiers: Map<string, Dossier>; prints?: DataPrint[]; readings?: DayReadings }, turn: TurnFn, now: Date, cap: Capacity): Promise<ReviewRun> {
  const giveBack = cap.adopt();
  let resolveFinished!: () => void;
  const s: Session = {
    id: `r${now.getTime().toString(36)}${crypto.randomBytes(4).toString("hex")}`, scope: scopeOf(ctx),
    ...init, started_at: now.toISOString(), finished_at: null,
    conditions: [], conditions_note: "",
    done: false, saved_id: null, save_error: null, proven: [],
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
  }).then(async () => {
    clearInterval(watch);
    // 存完再标完成:页面看到「完成」时 saved_id / save_error 已经有了
    s.done = true;
    s.finishedAt = Date.now();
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
  // 🔴 休市日直接拒绝:以前要等情绪数据取不到才报「没取到」,看着像数据源坏了
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (weekday === 0 || weekday === 6 || (date === today && await todayIsTradingDay(ctx, today, signal) === false)) {
    throw new ServiceError("bad_request", `${date === today ? "今天" : `${date} `}休市,没有新的复盘`);
  }
  const cap = await ensureCapacity(ctx, LEDGER_KIND, date, `${date} 的复盘`);
  try {
    return await prepareReview(ctx, body, date, today, signal, now, cap, turn);
  } finally {
    await cap.release();
  }
}

async function prepareReview(ctx: ServiceContext, body: Record<string, unknown>, date: string, today: string, signal: AbortSignal, now: Date, cap: Capacity, turn?: AgentInput): Promise<ReviewRun> {
  // 没接 AI 就别白取一遍数
  const preamble = renderPrompt("finance.review.preamble");
  const agent = await agentOf(ctx, body, preamble, turn);
  const ai = aiName(body);

  const used = [...new Set(SECTIONS.flatMap((d) => d.sources))].filter((k) => k !== "watch" && k !== "brief");
  const fetched = new Map((await pool(used, FETCH_CONCURRENCY, (k) => fetchSource(ctx, SOURCES[k]!, date, today, signal))).map((f) => [f.source.key, f]));
  // 题材按题材线数,和复盘首屏、题材页说的主线是同一条;排不出来就照旧按单个标签,并说明一句
  const lines = await dayLines(ctx, date, signal), rotation = fetched.get("rotation"), byTag = fetched.get("themes");
  if ("why" in lines) {
    if (byTag?.evidence.length) fetched.set("themes", { ...byTag, gaps: [...byTag.gaps, `题材线:没排出来(${lines.why}),下面的题材按单个涨停原因标签数,同一条线可能被拆成几个`] });
  } else {
    if (rotation) fetched.set("rotation", rotationByLine(rotation, lines, synthEvidence));
    if (byTag) fetched.set("themes", themesByLine(byTag, lines, synthEvidence));
  }
  const brief = mainlineBrief(fetched.get("rotation"), date);
  fetched.set("brief", "why" in lines ? brief : { ...brief, evidence: [...highestByLine(lines, synthEvidence), ...brief.evidence] });
  const turnover = fetched.get("turnover");
  const sectors = sectorBook(ctx.dataRoot, date);
  if (turnover) fetched.set("turnover", withTopSectors(withTurnoverTally(turnover, date), sectors, date));
  const trend = fetched.get("trend");
  if (trend) fetched.set("trend", withNames(withAmountChange(trend, date)));
  const flow = fetched.get("board_flow");
  if (flow) fetched.set("board_flow", withTopVersusFlow(withIndustryNames(flow, date), turnover, sectors, date));
  if (turnover) fetched.set("turnover", withNames(fetched.get("turnover")!));
  for (const key of ["facts", "firstboard"]) {
    const f = fetched.get(key);
    if (f) fetched.set(key, withSectorNames(f));
  }
  const counted = fetched.get("emotion");
  if (counted) fetched.set("emotion", withTierCounts(withPositiveCount(counted, date), fetched.get("board_ladder"), date));
  const facts = fetched.get("facts");
  if (facts) fetched.set("facts", withYesterdayByTier(facts, date));
  const series = fetched.get("series");
  if (series) fetched.set("series", withSeriesRank(series, date));
  const themes = fetched.get("themes");
  const dragon = fetched.get("dragon");
  if (themes) {
    const board = fetched.get("board_ladder"), own = withYesterdayBase(withThemeTiers(themes, date, board), fetched.get("rotation"), date);
    fetched.set("themes", withThemeOverlap(withThemeDragon(own, board, dragon, date), board, date));
  }
  if (dragon) fetched.set("dragon", withDragonReasons(dragon, fetched.get("board_ladder"), date));
  const ladder = fetched.get("board_ladder");
  if (ladder) fetched.set("board_ladder", withoutFirstBoards(withLadderTiers(withHighestChange(withMultiBoards(ladder, counted, date), date), date), date));
  // 自选放在最后对:连板数、几日累计、涨停原因这些说明都写好了,自选那几行才带得上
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
    kind: LEDGER_KIND, group: date, noun: "复盘", message: messageFor, preamble, shape: (id) => (id === "summary" ? SUMMARY_SHAPE : SECTION_SHAPE), conditions: true, summarySkip: "前面几段都没写成,不汇总", extra: {}, promptRefs: REVIEW_PROMPT_REFS(),
    share: { root: ctx.dataRoot, kind: LEDGER_KIND, model: agent.brain, sections: SHARED_SECTIONS }, shareControls: PUBLIC_SECTION_CONTROLS,
  };
  const readings = fetched.get("verify")?.readings;
  return await launchRun(ctx, spec, { date, settled: emotion.settled, ai, ...(agent.brain ? { model: agent.brain } : {}), stages, gaps, dossiers, prints, ...(readings ? { readings } : {}) }, agent.turn, now, cap);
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
      cited: Array.isArray(x.cited) ? (x.cited as { id: string; line: string }[]).map((c) => ({ ...c, line: labelledLine(c.line) })) : [],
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

/** 不合格的那段重写一次:原提示词在前(接着吃前缀缓存),最后说清上一稿哪里不对 */
export function formatRetryMessage(message: string, problems: readonly string[]): string {
  return `${message}\n\n${renderPrompt("finance.review.format-retry", { problems: problems.map((x) => `- ${x}`).join("\n") })}`;
}
