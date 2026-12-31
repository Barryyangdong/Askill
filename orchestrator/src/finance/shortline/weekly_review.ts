/**
 * AI 周报:一周(周一起)的情绪走势 / 题材轮动 / 验证回看 各写一段,最后汇总并写下周看什么。
 * VA v2.0.0 没有这个(它的「Agent 周报」是近 5 天热度页,已移植成 ./weekly.ts);这里沿用日复盘(./review.ts)那套:
 * 每段只看自己的资料包、用新会话写,写完程序核对数字和证据编号,后台跑完存台账 `shortline_weekly_review`,每次一版。
 *
 * 资料包:
 * - 情绪走势:本周和上周每个交易日的 `cn_shortline_daily`(和情绪历史、明日验证同一份缓存),两周各自的平均、最高最低由程序先算好;
 * - 题材轮动:按题材线数(./review_lines.ts 的 weekByLine),和复盘页、题材页、日复盘说的是同一条主线。
 *   题材线排不出来时才用 `cn_shortline_themes` 每天的前几个和后几个标签,加 `cn_shortline_structure` 的最高标;
 * - 验证回看:本周每天的明日验证对账(./verification.ts 算好的结果),由程序写成带编号的证据行。
 * 情绪走势、题材轮动两段用到的数据和日复盘一样记数据指纹(./review_fingerprint.ts),数据后来补全、更新过,打开这一版时提示。
 * 🔴 只放市场数据。个人交易(交易日志)不进 AI,周报页上「本周我的交易」只在本机算、只在页面上显示。
 * 同一周写的几版按周一归在一起;日复盘和周报合起来最多同时跑两份(见 review.ts 的 ensureCapacity)。
 */
import crypto from "node:crypto";
import { localClock } from "../../notify.ts";
import { promptRefs, promptRefsWithPrefix, renderPrompt } from "../../prompt_catalog.ts";
import { ServiceError, ledgerList, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ, pool } from "../schedule.ts";
import { isCnTradingDay } from "../cn_trading_days.ts";
import { tradeWindow, validDate } from "./history.ts";
import {
  SERIES_FIELDS, agentOf, aiName, ensureCapacity, fetchSource, launchRun, renderDossier, runsOf, safeNote, savedOf, cancelRun, summaryInputs, sectionFrame, summaryFrame, synthEvidence, valueText,
  type AgentInput, type Capacity, type Dossier, type Evidence, type Fetched, type ReviewRun, type RunSpec, type SavedReview, type Session, type SourceDef, type StageShape, type StageState,
} from "./review.ts";
import { FIELD_LABELS, WEEKLY_SECTIONS, type WeeklySectionId } from "./review_defs.ts";
import { dataChanges, type ChangeMemo } from "./review_fingerprint.ts";
import { weekByLine } from "./review_lines.ts";
import { dayLines } from "./theme_line_day.ts";
import { shortlineVerify, type ItemResult } from "./verification.ts";

export const LEDGER_KIND = "shortline_weekly_review";
/** 周报里只用公开数据的段(验证回看、汇总带个人的明日验证,不在里面) */
export const WEEKLY_SHARED: readonly WeeklySectionId[] = ["trend", "themes"];
const FETCH_CONCURRENCY = 3;
/** 每天的题材:前几个(涨停多的)和后几个(端点把「昨日有、今天没再涨停」的排在后面) */
const THEME_HEAD = 6;
const THEME_TAIL = 2;
const THEME_FIELDS = ["topic_count", "topic_concentration", "topic_state", "topic_limit_up", "topic_highest", "topic_continuation_rate"];
const LEADER_FIELDS = ["leader_name", "leader_boards", "leader_sector"];
/** 往回列多少个交易日找本周和上周(两周最多 10 个,留余量给节假日调休) */
const WINDOW_DAYS = 12;

// ---------------------------------------------------------------- 日期
const DAY_MS = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const isWeekday = (d: string) => weekday(d) !== 0 && weekday(d) !== 6;
/** from..to(含两头)里的工作日 */
const weekdaysFrom = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWeekday(d)) out.push(d);
  return out;
};
/** 那天所在那周的周一 */
export const weekStart = (d: string) => addDays(d, -((weekday(d) + 6) % 7));

/**
 * 从交易日列表(升序,末尾是 end 本身)里分出本周和上周:本周 = end 所在那周、不晚于 end 的;上周 = 前一周的。
 * end 落在周末时不算进来(周末不开市;交易日列表只保证 end 之前的是交易日)。
 */
export function splitWeeks(window: string[], end: string): { thisWeek: string[]; lastWeek: string[] } {
  const ws = weekStart(end);
  const prev = addDays(ws, -7);
  const days = [...new Set(window)].filter((d) => validDate(d) && d <= end && (d !== end || isWeekday(d))).sort();
  return { thisWeek: days.filter((d) => d >= ws), lastWeek: days.filter((d) => d >= prev && d < ws) };
}

// ---------------------------------------------------------------- 验证回看:对账结果 → 证据行
const evId = (...parts: (string | number)[]) => `ev-${crypto.createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 12)}`;
const unitOf = (r: Pick<ItemResult, "kind" | "unit">) => (r.kind === "rate" ? "小数" : r.unit);
const verdict = (r: Pick<ItemResult, "verified">) => (r.verified === true ? "成立" : r.verified === false ? "不成立" : "判不了");

export interface DayCheck { set_date: string; date: string; provisional: boolean; results: ItemResult[] }

/**
 * 一天的对账写成证据:每条条件四五行(判断方向 / 前一晚读数 / 当天读数 / 实际方向 / 对账结果)。
 * 数是 verification.ts 算的,这里只换写法;取不到的读数不写(写成空值会被当成 0)。
 */
export function verifyEvidence(c: DayCheck): Evidence[] {
  const out: Evidence[] = [];
  for (const r of c.results) {
    const key = `${c.set_date} ${r.late ? "事后补记" : "晚写"}·${r.label}`;
    const id = (field: string) => evId(c.set_date, c.date, r.metric, field);
    out.push({ id: id("direction"), field: "判断方向", value: r.direction_label, unit: "text", period: c.set_date, record_key: key, ...(r.reason ? { note: `理由:${safeNote(r.reason)}` } : {}) });
    if (r.prev_value !== null) out.push({ id: id("prev"), field: "前一晚读数", value: r.prev_value, unit: unitOf(r), period: c.set_date, record_key: key });
    if (r.cur_value !== null) out.push({ id: id("cur"), field: "当天读数", value: r.cur_value, unit: unitOf(r), period: c.date, record_key: key });
    if (r.actual_label) out.push({ id: id("actual"), field: "实际方向", value: r.actual_label, unit: "text", period: c.date, record_key: key });
    const why = [
      r.late ? "下一场开盘竞价后才写或改,不计入战绩" : "",
      c.provisional ? "对账那天还没收盘,暂定,不计入战绩" : "",
      r.verified === null ? "读数没取到" : "",
      r.baseline_note,
    ].filter(Boolean).join(";");
    out.push({ id: id("verdict"), field: "对账结果", value: verdict(r), unit: "text", period: c.date, record_key: key, ...(why ? { note: why } : {}) });
  }
  return out;
}

/** 本周合计:只数算战绩的(事后写的、暂定的不计入,和明日验证页的战绩同一口径) */
export function weekTally(checks: DayCheck[]): { total: number; excluded: number; decided: number; hit: number } {
  let total = 0, excluded = 0, decided = 0, hit = 0;
  for (const c of checks) {
    for (const r of c.results) {
      total++;
      if (r.late || c.provisional) { excluded++; continue; }
      if (r.verified === null) continue;
      decided++;
      if (r.verified) hit++;
    }
  }
  return { total, excluded, decided, hit };
}

function tallyEvidence(ws: string, end: string, t: ReturnType<typeof weekTally>): Evidence[] {
  const period = `${ws}..${end}`;
  const row = (field: string, value: number, note?: string): Evidence => ({ id: evId("tally", ws, end, field), field, value, unit: "条", period, ...(note ? { note } : {}) });
  return [
    row("本周条件条数", t.total, "本周每晚写给下一场的明日验证条件(按对账日落在本周算)"),
    row("不计入战绩的条数", t.excluded, "开盘竞价后才写或改的、对账日还没收盘的"),
    row("计入战绩且能判的条数", t.decided, "读数取不到的判不了,不算判错"),
    row("其中成立的条数", t.hit),
  ];
}

// ---------------------------------------------------------------- 情绪走势:两周比高低
/**
 * 六项读数本周、上周各自的平均和最高最低在哪天,由程序算好,放在逐天的数前面。
 * 「哪天高、哪天低」「和上周比高了还是低了」是这一段必写的两句,原来只给十天的数让模型自己比;日复盘这样写反过(1.78% 写成高于中位 1.86%)。
 */
export function weekCompare(rows: readonly Evidence[], week: readonly string[], lastWeek: readonly string[]): Evidence[] {
  const last = week.at(-1)!;
  return SERIES_FIELDS.flatMap((field) => {
    const all = rows.filter((e) => e.field === field && typeof e.value === "number" && Number.isFinite(e.value));
    const of = (days: readonly string[]) => days.flatMap((d) => { const e = all.find((x) => x.period === d); return e ? [{ date: d, n: Number(e.value) }] : []; });
    const now = of(week), before = of(lastWeek), sample = all[0];
    if (!now.length || !sample) return [];
    const show = (n: number) => valueText({ ...sample, value: n });
    // 按显示的位数取整再比:正文照抄的和拿来比高低的是同一个数
    const k = 10 ** (sample.unit === "小数" ? 3 : sample.unit === "%" ? 2 : 1);
    // 加一点再取整:0.2775 存出来是 0.27749999,直接取整会少一位
    const avg = (xs: { n: number }[]) => { const v = xs.reduce((a, x) => a + x.n, 0) / xs.length; return Math.sign(v) * Math.round(Math.abs(v) * k + 1e-6) / k; };
    const say = (name: string, xs: { date: string; n: number }[]) => {
      if (xs.length === 1) return `${name}只有 ${xs[0]!.date} 一天,${show(xs[0]!.n)}`;
      const hi = Math.max(...xs.map((x) => x.n)), lo = Math.min(...xs.map((x) => x.n)), on = (n: number) => xs.filter((x) => x.n === n).map((x) => x.date).join("、");
      return hi === lo ? `${name} ${xs.length} 天都是 ${show(hi)}` : `${name} ${xs.length} 天平均 ${show(avg(xs))},最高是 ${on(hi)} 的 ${show(hi)},最低是 ${on(lo)} 的 ${show(lo)}`;
    };
    const side = now.length > 1 && before.length > 1 ? `;本周平均${avg(now) > avg(before) ? "比上周高" : avg(now) < avg(before) ? "比上周低" : "和上周一样"}` : "";
    const name = [sample.record_key, FIELD_LABELS[field] ?? field].filter(Boolean).join(" ");
    return [synthEvidence(last, "week_compare", name, `${say("本周", now)}${before.length ? `;${say("上周", before)}` : ""}${side}`, "text", "程序按下面逐天的读数算的", `${week[0]}..${last}`)];
  });
}

// ---------------------------------------------------------------- 各段写什么
// 提示词在 prompts/finance/weekly/;资料框、缺口、角色标题和交付格式与日复盘共用(prompts/finance/review/)
/** 各段共用的写法与读法边界;汇总段的篇幅要求不同 */
const rules = (summary: boolean) => renderPrompt("finance.weekly.rules", {
  length_rule: renderPrompt(summary ? "finance.weekly.length-summary" : "finance.weekly.length-section"),
});

/** 各段该有的样子(见 ./review.ts 的 shapeProblems);周报分项要求 250 字、汇总 300 字,上限放宽一倍 */
const SECTION_SHAPE: StageShape = { tags: ["结论"], max: 550 };
const SUMMARY_SHAPE: StageShape = { tags: ["定性", "要点", "存疑", "看点"], max: 650 };

interface SectionDef { id: WeeklySectionId; desc: string; prompt: () => string }
const SECTIONS: SectionDef[] = [
  {
    id: "trend", desc: "涨停家数、最高板、炸板率、赚钱效应、亏钱效应、晋级率逐日走势,和上周比",
    prompt: () => renderPrompt("finance.weekly.section-trend"),
  },
  {
    id: "themes", desc: "有没有走了几天的主线、每天的头部题材、集中度、最高标换没换人",
    prompt: () => renderPrompt("finance.weekly.section-themes"),
  },
  {
    id: "verify", desc: "本周明日验证的对账:几条成立、哪些读数判断得准",
    prompt: () => renderPrompt("finance.weekly.section-verify"),
  },
  {
    id: "summary", desc: "这一周最重要的几点、分项之间的矛盾、下周看什么",
    prompt: () => renderPrompt("finance.weekly.section-summary"),
  },
];
const LABEL = new Map<string, string>(WEEKLY_SECTIONS.map((s) => [s.id, s.label]));
const DESC = new Map<string, string>(SECTIONS.map((d) => [d.id, d.desc]));

/** closed:本周到 end 为止休市的工作日(交易日历取到时才列;取不到就不说) */
export interface WeekInfo { ws: string; days: string[]; lastWeek: string[]; closed: string[] }

export function messageFor(week: WeekInfo) {
  return (s: Session, st: StageState): string => {
    const def = SECTIONS.find((x) => x.id === st.id)!;
    const last = week.days[week.days.length - 1]!;
    const head = [
      renderPrompt("finance.weekly.range", { week_start: week.ws, days: week.days.join("、") }),
      // 不说的话 AI 会把节假日当成「资料包里没有那几天的数」
      week.closed.length ? renderPrompt("finance.weekly.closed-note", { closed: week.closed.join("、") }) : "",
      // 只有情绪走势那段带上周的数;其余各段说清只看本周,免得 AI 写「没有上周的数、没法比」
      def.id === "summary" ? "" : def.id !== "trend" ? renderPrompt("finance.weekly.this-week-only")
        : week.lastWeek.length ? renderPrompt("finance.weekly.last-week", { last_week: week.lastWeek.join("、") }) : renderPrompt("finance.weekly.no-last-week"),
      renderPrompt("finance.weekly.evidence-dated"),
      s.settled === false ? renderPrompt("finance.weekly.unsettled-note", { last }) : "",
      [7, 8, 9, 10, 11].every((n) => isCnTradingDay(addDays(week.ws, n)) === false) ? renderPrompt("finance.weekly.next-week-closed") : "",
    ].join("");
    if (def.id === "summary") return summaryFrame(head, summaryInputs(s), undefined, def.prompt(), rules(true));
    return sectionFrame(head, s.dossiers.get(def.id)!, def.prompt(), rules(false));
  };
}

/** 周报用到的提示词(存台账时记下 promptRef):周报自己的 + 和日复盘共用的资料框几份 */
export const WEEKLY_PROMPT_REFS = (): string[] => [
  ...promptRefsWithPrefix("finance.weekly."),
  ...promptRefs(["finance.review.delivery", "finance.review.dossier", "finance.review.format-retry", "finance.review.gaps", "finance.review.role",
    "finance.review.summary-failed", "finance.review.summary-seen", "finance.review.summary-skipped"]),
];

// ---------------------------------------------------------------- 取数
// 数据指纹里按 title 叫(不带日期):查看时同名的几天并成一句,前面写是哪几天
const daySource = (key: string, endpoint: string, title: string, d: string, extra: Partial<SourceDef> = {}): SourceDef =>
  ({ key: `${key}|${d}`, endpoint, title: `${title} ${d}`, name: title, args: () => ({ date: d }), ...extra });

async function dayChecks(ctx: ServiceContext, days: string[], signal: AbortSignal, now: Date): Promise<{ checks: DayCheck[]; gaps: string[] }> {
  const gaps: string[] = [];
  const got = await pool(days, 2, async (d) => {
    try {
      const v = await shortlineVerify(ctx, { date: d }, signal, now);
      // 🔴 对不了账 ≠ 没有条件:日 K 没取到时列不出前一晚,这时说「本周没有条件」就是错话(审计 2026-10-11 Codex 范围 2 第 9 条)
      if (!v.check.available) { gaps.push(`明日验证 ${d}:没法对账(${safeNote(v.check.reason).slice(0, 120)})`); return null; }
      return v.check.results.length ? { set_date: v.check.set_date, date: d, provisional: v.check.provisional, results: v.check.results } : null;
    } catch (e) {
      if (signal.aborted) throw e;
      gaps.push(`明日验证 ${d}:没算出来(${safeNote(e instanceof Error ? e.message : String(e)).slice(0, 120)})`);
      return null;
    }
  });
  return { checks: got.filter((x): x is DayCheck => !!x), gaps: gaps.sort() };
}

/**
 * 开一份周报:确认接了 AI → 列出本周和上周的交易日 → 取资料包 → 后台一段段写。立即返回当前状态。
 * `turn` 只给测试注入。
 */
export async function startWeeklyReview(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, now = new Date(), turn?: AgentInput): Promise<ReviewRun> {
  const end = typeof body.date === "string" ? body.date : "";
  if (!validDate(end)) throw new ServiceError("bad_request", "date 要写成 YYYY-MM-DD");
  const today = localClock(now, SCHEDULE_TZ).day;
  if (end > today) throw new ServiceError("bad_request", `${end} 还没到`);
  const ws = weekStart(end);
  const cap = await ensureCapacity(ctx, LEDGER_KIND, ws, `${ws} 起这一周的周报`);
  try {
    return await prepareWeekly(ctx, body, end, ws, today, signal, now, cap, turn);
  } finally {
    await cap.release();
  }
}

async function prepareWeekly(ctx: ServiceContext, body: Record<string, unknown>, end: string, ws: string, today: string, signal: AbortSignal, now: Date, cap: Capacity, turn?: AgentInput): Promise<ReviewRun> {
  const preamble = renderPrompt("finance.weekly.preamble");
  const agent = await agentOf(ctx, body, preamble, turn);
  const ai = aiName(body);

  const { window, gap } = await tradeWindow(ctx, end, WINDOW_DAYS, signal);
  const { thisWeek, lastWeek } = splitWeeks(window, end);
  if (!thisWeek.length) throw new ServiceError("no_data", `${ws} 起这一周到 ${end} 为止还没有交易日`);

  const trendSrc = [...lastWeek, ...thisWeek].map((d) => daySource("trend", "cn_shortline_daily", "每日情绪读数", d, { keep: SERIES_FIELDS }));
  const themeSrc = thisWeek.flatMap((d) => [
    daySource("themes", "cn_shortline_themes", "题材", d, { keep: THEME_FIELDS, cap: { head: THEME_HEAD, tail: THEME_TAIL }, items: "个题材" }),
    daySource("leader", "cn_shortline_structure", "最高标", d, { keep: ["ladder_highest", ...LEADER_FIELDS], cap: { fields: LEADER_FIELDS, head: 3 } }),
  ]);
  const all = [...trendSrc, ...themeSrc];
  const fetched = new Map((await pool(all, FETCH_CONCURRENCY, (src) => fetchSource(ctx, src, src.key.split("|")[1]!, today, signal))).map((f) => [f.source.key, f]));
  if (signal.aborted) throw new ServiceError("cancelled", "已取消");

  // 🔴 本周一天的情绪读数都没有就不开:多半是节假日、还没开盘或东财整片没取到
  const trendOf = (d: string) => fetched.get(`trend|${d}`)!;
  if (!thisWeek.some((d) => trendOf(d).evidence.length)) {
    throw new ServiceError("no_data", `${ws} 起这一周的情绪读数一天都没取到,先不写周报:${trendOf(thisWeek[thisWeek.length - 1]!).gaps.join(";") || "原因不明"}`);
  }
  // 最后那天(end 本身)没数据多半不是交易日(节假日):不算进本周;之前的日子来自交易日历,没数据照样列着、缺口里说
  const days = thisWeek.filter((d) => d !== end || trendOf(d).evidence.length);
  const closed = gap ? [] : weekdaysFrom(ws, end).filter((d) => !days.includes(d));
  const week: WeekInfo = { ws, days, lastWeek, closed };
  const last = days[days.length - 1]!;
  const { checks, gaps: verifyGaps } = await dayChecks(ctx, days, signal, now);
  if (signal.aborted) throw new ServiceError("cancelled", "已取消");

  const synth = (title: string, evidence: Evidence[]): Fetched => ({ source: { key: title, endpoint: "", title, args: () => ({}) }, evidence, gaps: [], settled: null });
  const verifyParts = checks.length
    ? [synth(`本周合计(${ws} 到 ${last})`, tallyEvidence(ws, last, weekTally(checks))),
      ...checks.map((c) => synth(`${c.set_date} 的条件,${c.date} 对账${c.provisional ? "(暂定)" : ""}`, verifyEvidence(c)))]
    : [];
  const trendParts = [...lastWeek, ...days].map(trendOf);
  const compare = weekCompare(trendParts.flatMap((f) => f.evidence), days, lastWeek);
  // 题材按题材线说,和复盘页、题材页、日复盘是同一条主线;排不出来才用单个标签的那几份,并说明一句
  const byTag = days.flatMap((d) => [fetched.get(`themes|${d}`)!, fetched.get(`leader|${d}`)!]);
  const lines = await dayLines(ctx, last, signal);
  let themeParts = byTag, themeGaps: string[] = [];
  if ("why" in lines) themeGaps = [`题材线:没排出来(${lines.why}),下面的题材按单个涨停原因标签数,同一条线可能被拆成几个`];
  else {
    const got = weekByLine(lines, days, synthEvidence);
    // 数据指纹照旧记每天那两份:名单后来补全、更新过,打开这一版时能说出是哪天
    themeParts = [
      { ...synth(`本周的题材线(${ws} 到 ${last})`, got.lines), gaps: got.gaps, listed: got.listed, prints: byTag.flatMap((f) => (f.prints ?? []).filter((p) => p.status !== "failed")) },
      synth("本周的最高标", got.leaders),
    ];
  }
  const parts: Record<Exclude<WeeklySectionId, "summary">, Fetched[]> = {
    trend: compare.length ? [synth("本周和上周比", compare), ...trendParts] : trendParts,
    themes: themeParts,
    verify: verifyParts,
  };

  const dossiers = new Map<string, Dossier>();
  const stages: StageState[] = SECTIONS.map((def) => {
    const label = LABEL.get(def.id)!;
    if (def.id === "summary") return { id: def.id, label, desc: def.desc, status: "pending", text: "", evidence_count: 0 };
    // 每条证据都标日期(不省略哪一天):一周的数混在一起,省了就分不清是哪天的
    const d = renderDossier(parts[def.id], "");
    if (def.id === "verify") d.gaps.push(...verifyGaps);
    if (def.id === "themes") d.gaps.unshift(...themeGaps);
    dossiers.set(def.id, d);
    if (d.count) return { id: def.id, label, desc: def.desc, status: "pending", text: "", evidence_count: d.count };
    const why = def.id === "verify" && !verifyGaps.length ? "本周没有要对账的明日验证条件" : `资料都没取到:${d.gaps.join(";") || "原因不明"}`;
    return { id: def.id, label, desc: def.desc, status: "skipped", text: "", error: `${why},这一段不写`, evidence_count: 0 };
  });
  const gaps = [...new Set([...(gap ? [gap] : []), ...[...dossiers.values()].flatMap((d) => d.gaps)])];
  // 数据指纹:进了资料包的那几天的情绪读数、题材、最高标(对账那段是程序算的,不记)
  const prints = [...parts.trend, ...parts.themes].flatMap((f) => f.prints ?? []);

  const spec: RunSpec = {
    kind: LEDGER_KIND, group: ws, noun: "周报", message: messageFor(week), preamble, shape: (id) => (id === "summary" ? SUMMARY_SHAPE : SECTION_SHAPE), conditions: false,
    summarySkip: "前面三段都没写成,不汇总", extra: { week_start: ws, days }, promptRefs: WEEKLY_PROMPT_REFS(),
    // 情绪走势、题材轮动只用公开数据,同一份资料包再写一版时直接用上一次写好的;验证回看带自己的明日验证,每次重写
    share: { root: ctx.dataRoot, kind: LEDGER_KIND, model: agent.brain, sections: WEEKLY_SHARED },
  };
  return await launchRun(ctx, spec, { date: last, settled: trendOf(last).settled, ai, ...(agent.brain ? { model: agent.brain } : {}), stages, gaps, dossiers, prints }, agent.turn, now, cap);
}

// ---------------------------------------------------------------- 视图
export interface SavedWeekly extends SavedReview { week_start: string; days: string[] }
export interface WeeklyReviewViewResult {
  date: string;
  /** 这一天所在那周的周一 */
  week_start: string;
  sections: { id: WeeklySectionId; label: string; desc: string }[];
  /** 这一周存下的各版,新的在前 */
  versions: SavedWeekly[];
  /** 最近写过周报的周(新的在前,最多 12 周) */
  weeks: { week_start: string; count: number }[];
  runs: ReviewRun[];
}

export async function shortlineWeeklyReview(ctx: ServiceContext, query: Record<string, string>, _signal: AbortSignal): Promise<WeeklyReviewViewResult> {
  const date = query.date ?? "";
  if (!validDate(date)) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD");
  const ws = weekStart(date);
  const records = (await ledgerList(ctx, LEDGER_KIND))[LEDGER_KIND] ?? [];
  // 数据变没变只读快照、不取数(同日复盘);一周的几版共用一份
  const memo: ChangeMemo = new Map();
  const versions = records.filter((r) => r.week_start === ws).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .flatMap((r): SavedWeekly[] => {
      const v = savedOf(r, LABEL, DESC, dataChanges(ctx.dataRoot, r.data_fingerprint, { date: String(r.date), dayed: true }, memo));
      return v ? [{ ...v, week_start: ws, days: Array.isArray(r.days) ? (r.days as unknown[]).filter((x): x is string => typeof x === "string") : [] }] : [];
    });
  const counts = new Map<string, number>();
  for (const r of records) if (typeof r.week_start === "string") counts.set(r.week_start, (counts.get(r.week_start) ?? 0) + 1);
  return {
    date, week_start: ws,
    sections: SECTIONS.map((d) => ({ id: d.id, label: LABEL.get(d.id)!, desc: d.desc })),
    versions,
    weeks: [...counts].map(([w, count]) => ({ week_start: w, count })).sort((a, b) => b.week_start.localeCompare(a.week_start)).slice(0, 12),
    runs: await runsOf(ctx, LEDGER_KIND, ws),
  };
}

export async function shortlineWeeklyReviewAct(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal): Promise<ReviewRun> {
  if (body.action === "start") return startWeeklyReview(ctx, body, signal);
  if (body.action === "cancel") return cancelRun(ctx, String(body.id ?? ""), LEDGER_KIND, "周报");
  throw new ServiceError("bad_request", "只支持 action=start / cancel");
}
