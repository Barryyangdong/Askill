// 盘面手记：按人格档案看某个交易日的盘。只用公开行情写成，同一份盘面一位人物写一次；重写存成新的一版，旧版不动。
// 数据包只放盘面事实、连板天梯个股明细、题材多日轮动、之前的情绪读数和他自己之前的手记；
// 自己的成交、持仓和交易日志不进这里。
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { sha256Text } from "../fsutil.ts";
import { userStore } from "../user_store.ts";
import { addSharedJournal,sharedJournalDates,sharedJournals } from "./mentor_shared.ts";
// 只为登记「mentor-journal」这种文档：少了它，单独用到手记的进程读不了以前按用户存的那些
import "./mentor_store.ts";
import { aiOnce,onceName } from "./mentor_once.ts";
import { lightChatTurn } from "../light_chat.ts";
import { localClock } from "../notify.ts";
import { brainLabelOf, checkLlmShape, fetchEndpoint, ServiceError, type ServiceContext } from "../service.ts";
import { readMentorPersona,type MentorPersona } from "./mentor_persona.ts";
import { PERSONA_PROMPT_REFS,buildPersonaReadingPrompt,checkPersonaReading,personaReadingSchema,readingText as spokenReading,type PersonaReading,type PersonaReadingInput } from "./mentor_persona_reading.ts";
import { rotationText,savedLines } from "./mentor_theme_lines.ts";
import { parseJson,speak,type Llm } from "./mentor_voice.ts";
import { readMentorViewFrames,type ViewFrame } from "./mentor_view_frames.ts";
import { dailySeries,READINGS,validDate } from "./shortline/history.ts";
import { isWeekend } from "./shortline/intraday.ts";

export interface JournalEntry {
  id: string; mentorId: string; date: string; slot: string; asOf: string; frameId: string; generatedAt: string;
  reading: PersonaReading; unverified: string[]; gaps: string[]; edition: string;
  /** 溯源(旧版手记没有):这一版用到的提示词版本与写稿的大脑标识(不含地址和 key) */
  promptRefs?: string[]; model?: string;
  /** 这一版复盘的是哪一份更早的手记(只认最近一份的预案) */
  reviewOf?: { date: string; id: string };
  /** 「明日关注」里每只票在原始天梯里唯一匹配到的代码 */
  watchCodes?: Record<string, string>;
}
export interface JournalDeps {
  run?: typeof lightChatTurn;
  readFrames?: typeof readMentorViewFrames;
  fetch?: typeof fetchEndpoint;
  series?: typeof dailySeries;
  now?: Date;
}

const DAYS_LISTED = 20;
const RECENT_DAYS = 10;
const EARLIER_DAYS = 3;
const SECOND_BOARD_LIMIT = 20, FIRST_BOARD_LIMIT = 16;
/** 一篇手记最多写多少 token：成品 JSON 约 2 千 token（各字段上限加起来约 4 千字），留足余量 */
export const JOURNAL_MAX_TOKENS = 5000;
const pending = new Map<string, Promise<{ entry: JournalEntry; versions: number }>>();
/** 别的进程在写同一篇时最多等多久(一稿两次尝试、每次至多五分钟) */
const JOURNAL_WAIT_MS = 11 * 60_000;
const bad = (message: string): never => { throw new ServiceError("bad_request", message); };
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function personaOf(ctx: ServiceContext, mentorId: string): MentorPersona | undefined {
  try { return readMentorPersona(ctx.repoRoot, mentorId); } catch { return undefined; }
}
/** 列表页只需要知道有没有档案，不必把档案读一遍。 */
export function hasMentorPersona(repoRoot: string, mentorId: string) {
  return /^[a-z0-9-]+$/.test(mentorId) && fs.existsSync(path.join(repoRoot, "knowledge", "mentors", "personas", mentorId + ".json"));
}

/** 手记存在数据目录下的 mentor-public（mentor_shared.ts）；以前存在个人存储里的那些（种类 `mentor-journal`）照常读出来 */
const JOURNAL = "mentor-journal";
const dayKey = (mentorId: string, date: string) => `${mentorId}/${date}`;
const validRows = (rows: unknown, mentorId: string, date: string): JournalEntry[] =>
  Array.isArray(rows) ? (rows as JournalEntry[]).filter(r => r && r.date === date && r.mentorId === mentorId && !!r.reading) : [];
/** 按用户存的那些一次读齐：日期 → 正文。要看好几天的先读这一份，别一天查一次库 */
export async function ownJournals(ctx: ServiceContext, mentorId: string): Promise<Map<string, string>> {
  const docs = await userStore(ctx.dataRoot).docs.readAll(JOURNAL, mentorId);
  return new Map(docs.map(d => [d.id.slice(mentorId.length + 1), d.body] as const).filter(([date]) => validDate(date)));
}
/** 某天的各版，先写的在前。`own` = 已经读齐的 `ownJournals`，不给就只查这一天 */
export async function versionsOf(ctx: ServiceContext, mentorId: string, date: string, own?: ReadonlyMap<string, string>): Promise<JournalEntry[]> {
  const body = own ? own.get(date) : (await userStore(ctx.dataRoot).docs.get(JOURNAL, dayKey(mentorId, date)))?.body;
  const mine = validRows(body === undefined ? null : JSON.parse(body), mentorId, date);
  return [...mine, ...validRows(sharedJournals(ctx, mentorId, date), mentorId, date)].sort((a, b) => a.generatedAt.localeCompare(b.generatedAt));
}
/** 有手记的交易日，新的在前。 */
export async function savedDates(ctx: ServiceContext, mentorId: string, own?: ReadonlyMap<string, string>): Promise<string[]> {
  const mine = own ? [...own.keys()] : (await userStore(ctx.dataRoot).docs.list(JOURNAL, mentorId)).map(d => d.id.slice(mentorId.length + 1)).filter(n => validDate(n));
  return [...new Set([...mine, ...sharedJournalDates(ctx, mentorId)])].sort().reverse();
}

/** 某人物的手记：按日期倒序，最近 20 个有手记的交易日，每天给最新一版和版数。 */
export async function listMentorJournal(ctx: ServiceContext, mentorId: string) {
  const persona = personaOf(ctx, mentorId);
  if (!persona) return { available: false as const };
  const days: { date: string; versions: number; latest: JournalEntry }[] = [], own = await ownJournals(ctx, mentorId);
  for (const date of await savedDates(ctx, mentorId, own)) {
    if (days.length >= DAYS_LISTED) break;
    const all = await versionsOf(ctx, mentorId, date, own);
    if (all.length) days.push({ date, versions: all.length, latest: all[all.length - 1]! });
  }
  return {
    available: true as const,
    persona: {
      name: persona.name, edition: persona.edition,
      stages: persona.cycle.stages.map(s => ({ id: s.id, name: s.name })),
      modes: persona.modes.map(m => ({ id: m.id, title: m.title })),
      // 止损、减仓、空仓等待这类防守打法的编号：页面按它算态度（条件齐的只有防守打法 = 在防守）
      defend: persona.modes.filter(m => m.side === "defend").map(m => m.id),
    },
    days,
  };
}

// ---------------------------------------------------------------- 连板天梯 → 个股明细

interface LadderStock {
  code?: unknown; name?: unknown; boards?: unknown; label?: unknown; first_seal?: unknown; last_seal?: unknown;
  broken_times?: unknown; seal_fund?: unknown; amount?: unknown; float_cap?: unknown; turnover?: unknown; reason?: unknown;
}
interface LadderFell { code?: unknown; name?: unknown; prev_label?: unknown; outcome?: unknown; ret?: unknown }
interface LadderLevel { boards?: unknown; stocks?: unknown; fell?: unknown }
const clock = (v: unknown) => typeof v === "string" && /^\d{6}$/.test(v) ? v.slice(0, 2) + ":" + v.slice(2, 4) : "";
const yi = (v: unknown) => finite(v) ? (v / 1e8).toFixed(2) + " 亿" : "缺";

function stockLine(s: LadderStock, boards: number): string {
  const label = typeof s.label === "string" && s.label && s.label !== boards + "板" ? `（${s.label}）` : "";
  const first = clock(s.first_seal), last = clock(s.last_seal);
  return [
    `${String(s.name ?? "")} ${String(s.code ?? "")}`,
    `${boards}板${label}`,
    `首封 ${first || "缺"}，末封 ${last || "缺"}`,
    finite(s.broken_times) ? `开板 ${s.broken_times} 次` : "开板次数缺",
    `封单 ${yi(s.seal_fund)}`, `成交 ${yi(s.amount)}`, `流通 ${yi(s.float_cap)}`,
    finite(s.turnover) ? `换手 ${s.turnover.toFixed(1)}%` : "换手缺",
    typeof s.reason === "string" && s.reason.trim() ? s.reason.trim() : "涨停原因缺",
  ].join("｜");
}
/** 跌得深又不在跌停名单里的写明白：2026-12-31 收盘有一篇把跌 9.19%、跌 10.04% 的两只都写成了「跌停」 */
function fellLine(f: LadderFell): string {
  const outcome = String(f.outcome ?? "没接上");
  return `${String(f.name ?? "")} ${String(f.code ?? "")}｜昨日 ${String(f.prev_label ?? "连板")}，今日${outcome}` +
    (finite(f.ret) ? `，涨幅 ${f.ret.toFixed(2)}%${f.ret <= -7 && outcome !== "跌停" ? "（没跌停）" : ""}` : "");
}

/**
 * 天梯结果 → 一只一行。3 板及以上全收（连同没接上的）；2 板不超过 20 只就全收，更多时只收 09:35 前首封且全天没开过板的、
 * 按封单与成交之比取前 20 只；首板按首封从早到晚取前 16 只。筛过的那一批前面说明筛法。
 * 原来 2 板一律只收早盘封死的、首板一只不收：2026-12-24 候选只剩三只（一只 3 板、两只一字 2 板，换手的 2 板和 54 只首板都不在），
 * 二十三位「盯着的票」全是这三只，做首板、做换手板的人没有自己那一类票可盯。
 */
export function ladderStockLines(result: unknown): { lines: string[]; reason: string } {
  const ladder = (result as { ladder?: { available?: unknown; reason?: unknown; levels?: unknown } } | undefined)?.ladder;
  if (!ladder || ladder.available !== true || !Array.isArray(ladder.levels))
    return { lines: [], reason: typeof ladder?.reason === "string" && ladder.reason ? ladder.reason : "天梯没算出来" };
  const levels = (ladder.levels as LadderLevel[]).filter(l => finite(l.boards)).sort((a, b) => Number(b.boards) - Number(a.boards));
  const lines: string[] = [];
  for (const level of levels) {
    const boards = Number(level.boards);
    const stocks = (Array.isArray(level.stocks) ? level.stocks : []) as LadderStock[];
    if (boards >= 3) {
      for (const s of stocks) lines.push(stockLine(s, finite(s.boards) ? s.boards : boards));
      for (const f of (Array.isArray(level.fell) ? level.fell : []) as LadderFell[]) lines.push(fellLine(f));
    } else if (boards === 2 && stocks.length > SECOND_BOARD_LIMIT) {
      const picked = stocks.filter(s => sealedAt(s) < "093500" && s.broken_times === 0).sort((a, b) => sealRatio(b) - sealRatio(a)).slice(0, SECOND_BOARD_LIMIT);
      if (!picked.length) continue;
      lines.push(`以下是 2 板共 ${stocks.length} 只里的一部分：09:35 前首封且全天没开过板的，按封单与成交之比取前 ${picked.length} 只`);
      for (const s of picked) lines.push(stockLine(s, 2));
    } else if (boards === 2 || boards === 1) {
      const picked = [...stocks].sort(earliestSeal).slice(0, boards === 1 ? FIRST_BOARD_LIMIT : SECOND_BOARD_LIMIT);
      if (picked.length < stocks.length) lines.push(`以下是${boards === 1 ? "首板" : "2 板"}共 ${stocks.length} 只里的一部分：按首封从早到晚取前 ${picked.length} 只`);
      for (const s of picked) lines.push(stockLine(s, boards));
    }
  }
  return { lines, reason: lines.length ? "" : "当天的连板天梯里没有个股" };
}
const sealRatio = (s: LadderStock) => finite(s.seal_fund) && finite(s.amount) && s.amount > 0 ? s.seal_fund / s.amount : -1;
/** 首封时刻（HHMMSS）；缺的排在最后 */
const sealedAt = (s: LadderStock) => typeof s.first_seal === "string" && /^\d{6}$/.test(s.first_seal) ? s.first_seal : "999999";
const earliestSeal = (a: LadderStock, b: LadderStock) => sealedAt(a).localeCompare(sealedAt(b)) || sealRatio(b) - sealRatio(a);

// ---------------------------------------------------------------- 取数（都走现有端点，只认当天的收盘定稿）

interface CloseExtra { date?: unknown; settled?: unknown; text?: unknown; result?: unknown }
async function closeExtra(ctx: ServiceContext, endpoint: string, date: string, fetch: typeof fetchEndpoint, signal: AbortSignal, live = false): Promise<CloseExtra | string> {
  let why = "没取到";
  for (const mode of live ? ["fresh"] as const : ["cache_only", "fresh"] as const) {
    try {
      const r = await fetch(ctx, { endpoint, args: { date }, consistency: { mode }, signal, ...(mode === "fresh" && { timeout_ms: 40_000 }) });
      const env = r.envelope as { status?: unknown; extra?: CloseExtra };
      if ((env.status === "ok" || env.status === "partial") && env.extra?.date === date && (live || env.extra.settled === true)) return env.extra;
      why = env.status === "failed" ? "来源没返回" : "还不是这个交易日的收盘定稿";
    } catch (e) {
      if (signal.aborted) return "超时";
      if (mode === "fresh" && e instanceof Error && e.message) why = e.message.slice(0, 60);
    }
  }
  return why;
}

function readingText(values: Record<string, number | null>): string {
  return READINGS.flatMap(r => {
    const v = values[r.key];
    if (!finite(v)) return [];
    return [r.label + " " + (r.kind === "rate" ? (v * 100).toFixed(1) + "%" : v + r.unit)];
  }).join("，");
}

async function earlierJournals(ctx: ServiceContext, mentorId: string, date: string, tradingDays: string[] | null) {
  const allowed = tradingDays?.slice(-EARLIER_DAYS);
  const floor = new Date(Date.parse(date + "T00:00:00Z") - 7 * 86_400_000).toISOString().slice(0, 10);
  const days = (await savedDates(ctx, mentorId))
    .filter(d => d < date && (allowed ? allowed.includes(d) : d >= floor)).slice(0, EARLIER_DAYS).reverse();
  const out: { id:string; date: string; journal: string; plan: JournalEntry["reading"]["plan"] }[] = [];
  for (const d of days) {
    const last = (await versionsOf(ctx, mentorId, d)).at(-1);
    if (last) out.push({ id:last.id, date: d, journal: last.reading.journal, plan: last.reading.plan });
  }
  return out;
}

async function gather(ctx: ServiceContext, mentorId: string, persona: MentorPersona, frame: ViewFrame, deps: JournalDeps, now: Date) {
  const date = frame.date, gaps: string[] = [];
  const fetch = deps.fetch ?? fetchEndpoint, series = deps.series ?? dailySeries;
  const signal = AbortSignal.timeout(90_000);
  const input: PersonaReadingInput = { persona, date, slot: frame.slot, facts: frame.facts.map(f => f.label + "：" + f.text) };

  if (frame.kind === "close") {
    const ladder = await closeExtra(ctx, "cn_shortline_board_ladder", date, fetch, signal);
    if (typeof ladder === "string") gaps.push(`连板天梯没取到（${ladder}），这篇不落到个股，也缺题材多日演变。`);
    else {
      const { lines, reason } = ladderStockLines(ladder.result);
      if (lines.length) input.stocks = lines;
      else gaps.push(`连板天梯里没有可用的个股明细（${reason}），这篇不落到个股。`);
      const lineup = savedLines(ctx.dataRoot, date, ladder.result);
      if ("why" in lineup) gaps.push(`题材没排出来（${lineup.why}），缺题材多日演变。`);
      else if (lineup.days.length < 2) gaps.push("前几个交易日的涨停名单没有，缺题材多日演变。");
      else input.themeRotation = rotationText(lineup);
    }
  } else if (date === localClock(now, "Asia/Shanghai").day) {
    // 当天盘中写的：名单取写的这一刻的，没有未来数据；往日的盘中截面不补，补了就带进截面之后的事。
    const ladder = await closeExtra(ctx, "cn_shortline_board_ladder", date, fetch, signal, true);
    const lines = typeof ladder === "string" ? [] : ladderStockLines(ladder.result).lines;
    if (lines.length) input.stocks = [`以下是 ${localClock(now, "Asia/Shanghai").hm} 的连板名单，还没收盘，会变`, ...lines];
    else gaps.push("盘中的连板名单没取到，这篇不落到个股。");
  } else {
    gaps.push("往日的盘中时点没有当时的连板名单，这篇不落到个股。");
  }

  let tradingDays: string[] | null = null;
  try {
    const { series: rows, gaps: notes } = await series(ctx, date, RECENT_DAYS + 1, false, signal, now);
    const before = rows.filter(r => r.date < date);
    if (before.length) tradingDays = before.map(r => r.date);
    const days = before.filter(r => r.status !== "missing").map(r => ({ date: r.date, text: readingText(r.values) })).filter(d => d.text);
    if (days.length) input.recentDays = days;
    if (!days.length) gaps.push(`之前 ${RECENT_DAYS} 个交易日的情绪读数没取到${notes[0] ? `（${notes[0]}）` : ""}。`);
    else if (days.length < RECENT_DAYS) gaps.push(`之前 ${RECENT_DAYS} 个交易日的情绪读数只取到 ${days.length} 天。`);
  } catch (e) {
    gaps.push(`之前 ${RECENT_DAYS} 个交易日的情绪读数没取到（${signal.aborted ? "超时" : e instanceof Error ? e.message.slice(0, 60) : "没取到"}）。`);
  }

  const earlier = await earlierJournals(ctx, mentorId, date, tradingDays);
  // 只有最近一份手记给出预案。更早的只作背景，不拿最新版替换已引用的原稿。
  const review=earlier.at(-1);
  if (earlier.length) input.earlier=earlier.map(e=>({date:e.date,journal:e.journal,...(e===review?{plan:e.plan}:{})}));
  const reviewOf=review ? {date:review.date,id:review.id} : undefined;
  return { input, reviewOf, gaps: [...new Set([...gaps, ...frame.gaps])] };
}

// ---------------------------------------------------------------- 生成

async function generate(ctx: ServiceContext, mentorId: string, persona: MentorPersona, frame: ViewFrame, llm: Llm, deps: JournalDeps, now: Date) {
  const { input, gaps, reviewOf } = await gather(ctx, mentorId, persona, frame, deps, now);
  const { context, message } = buildPersonaReadingPrompt(input);
  const brain = await brainLabelOf(ctx, llm);
  // 本机订阅 Agent 写一稿常要两三分钟；默认两分钟会在快写完时被截断
  const checked = await speak(ctx, {
    llm, session: "mentor-journal", context, message, what: "手记", outputSchema: z.toJSONSchema(personaReadingSchema) as Record<string, unknown>,
    maxTokens: JOURNAL_MAX_TOKENS, ...(deps.run ? { run: deps.run } : {}),
    accept: reply => checkPersonaReading(parseJson(reply), input),
    spoken: c => spokenReading(c.reading), repaired: c => c.dropped,
  });
  const generatedAt = new Date().toISOString();
  // 只固定原始天梯中唯一匹配的代码，不用当前同名证券倒推历史。把代码写进名字的（「京北方 002987」）只留名字：正文里提到它靠名字点开
  const watchCodes: Record<string, string> = {};
  for (const watch of checked.reading.watch) {
    const hits = new Map((input.stocks ?? []).flatMap(line => {
      const m = /^(.+?) (\d{6})(?:\.[A-Z]+)?｜/.exec(line);
      return m && [m[1], m[2], m[1] + " " + m[2]].includes(watch.stock) ? [[m[2]!, m[1]!] as const] : [];
    }));
    if (hits.size === 1) for (const [code, name] of hits) { watch.stock = name; watchCodes[name] = code; }
  }
  const entry: JournalEntry = {
    ...(reviewOf && { reviewOf }), watchCodes,
    id: sha256Text(JSON.stringify([mentorId, frame.id, generatedAt, checked.reading.journal])).slice(0, 32),
    mentorId, date: frame.date, slot: frame.slot, asOf: frame.asOf, frameId: frame.id, generatedAt,
    reading: checked.reading, unverified: checked.unverified, gaps, edition: persona.edition,
    promptRefs: PERSONA_PROMPT_REFS(), ...(brain ? { model: brain } : {}),
  };
  addSharedJournal(ctx, mentorId, frame.date, entry);
  const versions = (await versionsOf(ctx, mentorId, frame.date)).length;
  return { entry, versions };
}

/** 生成一篇手记并追加为当天的新一版。同一人物、同一截面、同一模型的并发请求只生成一次(别的服务进程在写的也算)。 */
export async function writeMentorJournal(ctx: ServiceContext, mentorId: string, input: Record<string, unknown>, deps: JournalDeps = {}) {
  const persona = personaOf(ctx, mentorId);
  if (!persona) return bad("这位人物还没有人格档案，写不了手记。");
  const text = (key: string, max: number) => {
    const v = input[key];
    if (v === undefined || v === "") return undefined;
    if (typeof v !== "string" || v.length > max) return bad("请求字段无效：" + key);
    return v;
  };
  const date = text("date", 10), frameId = text("frameId", 160);
  const now = deps.now ?? new Date(), today = localClock(now, "Asia/Shanghai").day;
  if (date !== undefined) {
    if (!validDate(date)) return bad("交易日格式不正确。");
    if (date > today) return bad(`${date} 还没到，没有盘面可看。`);
    if (isWeekend(date)) return bad(`${date} 是周末，不是交易日。`);
  }
  if (frameId && date && !frameId.startsWith(date)) return bad("截面和交易日对不上。");
  const llm = checkLlmShape(input.llm);
  if (!llm) return bad("请先到「接入 AI」连接成功，再生成手记。");

  const readFrames = deps.readFrames ?? readMentorViewFrames;
  const data = await readFrames(ctx, { date, frameId }, AbortSignal.timeout(60_000), { ...(deps.now && { now: deps.now }), ...(deps.fetch && { fetch: deps.fetch }) });
  const frame = frameId ? data.selected : [...data.frames].reverse().find(f => f.kind === "close") ?? data.selected;
  if (!frame || !frame.facts.length || frame.date > today || date && frame.date !== date)
    return bad(`${date ?? "最近"} 没有可核验的盘面：可能不是交易日，或者还没采到。`);

  // 同一份盘面他已经写过就直接给那一篇；要重写（换了大脑、不满意）带 again
  if (input.again !== true) {
    const rows = await versionsOf(ctx, mentorId, frame.date), entry = rows.filter(r => r.frameId === frame.id && r.edition === persona.edition && r.reading.line).at(-1);
    if (entry) return { entry, versions: rows.length };
  }
  const key = JSON.stringify([ctx.dataRoot, mentorId, frame.id, llm.provider, llm.model, llm.baseURL]);
  let task = pending.get(key);
  if (!task) {
    const since = new Date().toISOString();
    // 别的进程写成的那一篇:同一截面、在开始等之后写的、同一个大脑
    const theirs = async () => {
      const brain = await brainLabelOf(ctx, llm).catch(() => "");
      const rows = await versionsOf(ctx, mentorId, frame.date);
      const entry = rows.filter(r => r.frameId === frame.id && r.generatedAt >= since && (!brain || !r.model || r.model === brain)).at(-1);
      return entry ? { entry, versions: rows.length } : undefined;
    };
    task = aiOnce(ctx.dataRoot, onceName("journal", key), JOURNAL_WAIT_MS, () => generate(ctx, mentorId, persona, frame, llm, deps, now), theirs)
      .finally(() => pending.delete(key));
    pending.set(key, task);
  }
  return task;
}
