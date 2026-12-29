// 看票：让一位人物用自己的眼光看一只股票。资料由程序取好，他按自己的看票顺序说话。
// 两件事分开：这只票是不是他做的那一类（对路 / 再看看 / 不对路），由程序从他逐步看的结果和打法适配推出，不由模型给结论；
// 他这会儿对大盘什么态度（出手、等信号、防守），取自他当天的看盘，同一天对哪只票都一样，不在每只票上重判一遍。
// 原来两件事混在一起：很多人的头两步是看大盘，弱市里这两步不过，什么票都成了「不碰」，最强的票 8 个人看 8 个不碰。
// 没带提问的存在 mentor-public（mentor_shared.ts），各位看过哪些票另记一份「看过的票」。
import { z } from "zod";
import { sha256Text } from "../fsutil.ts";
import { lightChatTurn } from "../light_chat.ts";
import { promptRefsWithPrefix,renderPrompt } from "../prompt_catalog.ts";
import { brainLabelOf, checkLlmShape, ServiceError, type ServiceContext } from "../service.ts";
import { userStore } from "../user_store.ts";
import type { DailyBar } from "./contract/stock.ts";
import { limitPctOf } from "./debate_shortline.ts";
import { attitudeOf,type Attitude } from "./mentor_board.ts";
import { savedDates,versionsOf,type JournalEntry } from "./mentor_journal.ts";
import { defendModes,personaBrief,readMentorPersona,stockSteps,type MentorPersona } from "./mentor_persona.ts";
import { addSharedTake,sharedTakes,stillFresh } from "./mentor_shared.ts";
import { readJsonDoc,updateJsonDoc } from "./mentor_store.ts";
import { limitStreak,stockFactsFor,stockFactsText,type StockFacts,type StockFactsDeps } from "./mentor_stock_facts.ts";
export { limitStreak };
import { aiOnce,onceName } from "./mentor_once.ts";
import { datedWords } from "./mentor_day_words.ts";
import { parseJson,speak,styleRules,unverifiedNumbers } from "./mentor_voice.ts";

const say = z.string().trim().min(2).max(300);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const stockTakeSchema = z.object({
  line: z.string().trim().min(6).max(80),
  /** 这只票在他眼里的身份，用他自己的叫法 */
  role: z.string().trim().min(2).max(16),
  eyes: z.array(z.object({ step: z.string().trim().min(1).max(20), see: say, say, ok: z.enum(["过关", "存疑", "不过"]) })).min(1).max(5),
  marks: z.array(z.object({ date: day, note: z.string().trim().min(1).max(20) })).max(5).default([]),
  modes: z.array(z.object({ modeId: z.string(), fit: z.enum(["条件齐", "差一步", "不适用"]), why: say })).min(1).max(10),
  want: say,
  drop: say,
  like: z.object({ date: day, stock: z.string().trim().min(1).max(20), why: say }).nullish(),
  talk: z.string().trim().min(50).max(600),
});
export type StockTake = z.infer<typeof stockTakeSchema>;
/** 这只票是不是他做的那一类。只说票，不说他这会儿出不出手 */
export type Appetite = "对路" | "再看看" | "不对路";
/** 他写这份看票时对大盘的态度：取自他最近一篇看盘，程序带上，不由模型写 */
export interface TakeStance { date: string; slot: string; attitude: Attitude; line: string }
export interface StockTakeEntry {
  id: string; mentorId: string; symbol: string; name: string; date: string; slot: string; generatedAt: string;
  appetite: Appetite; take: StockTake; unverified: string[]; gaps: string[]; bars: DailyBar[];
  stance?: TakeStance;
  /** 市场公认归他的席位，近 20 个交易日在这只票的龙虎榜上出现过 */
  ownSeats?: { date: string; seat: string; net: number | null }[];
  question?: string; edition: string; promptRefs: string[]; model?: string;
}
export interface StockTakeDeps extends StockFactsDeps { run?: typeof lightChatTurn }

const KIND = "mentor-stock";
const WAIT_MS = 11 * 60_000, LISTED = 30;
/** 一次看票最多写多少 token：成品 JSON 约 1.5 千 token，留足余量 */
export const STOCK_TAKE_MAX_TOKENS = 4000;
const bad = (message: string): never => { throw new ServiceError("bad_request", message); };
const key = (mentorId: string, symbol: string) => `${mentorId}/${symbol}`;
/** 改版前存下的看票用的是「对胃口 / 不碰」，读出来统一成现在的叫法。那时的「不碰」里混着对大盘的判断，所以公开的地方不再摆改版前的 */
const WAS: Record<string, Appetite> = { 对胃口: "对路", 不碰: "不对路" };
export const readTake = (e: StockTakeEntry): StockTakeEntry => WAS[e.appetite as string] ? { ...e, appetite: WAS[e.appetite as string]! } : e;
const rowsOf = (v: unknown): StockTakeEntry[] => Array.isArray(v) ? (v as StockTakeEntry[]).filter(r => r?.take && r.symbol).map(readTake) : [];

/** 看票之后这只票怎么走的：下一个交易日的开盘、收盘，和到最新一天的累计，都相对看票那天的收盘。程序按日 K 算，不经过模型 */
export interface TakeAfter { nextDate: string; open: number; close: number; limit: "up" | "down" | null; days: number; lastDate: string; total: number }
export function afterOf(bars: DailyBar[], date: string, symbol: string): TakeAfter | null {
  const at = bars.findIndex(b => b.date === date);
  if (at < 0 || at >= bars.length - 1 || !(bars[at]!.close > 0)) return null;
  const base = bars[at]!.close, next = bars[at + 1]!, last = bars.at(-1)!, limit = limitPctOf(symbol) ?? 10;
  const pct = (v: number, from = base) => Number(((v / from - 1) * 100).toFixed(2)), day = pct(next.close);
  return { nextDate: next.date, open: pct(next.open), close: day, limit: next.close === next.high && day >= limit - 0.3 ? "up" : next.close === next.low && day <= -(limit - 0.3) ? "down" : null,
    days: bars.length - 1 - at, lastDate: last.date, total: pct(last.close) };
}

/**
 * 这票是不是他做的那一类，由程序按他逐步看的结果定，不让模型自己说。逐步看的只有看票的那几步，打法适配也只看票：
 * 不对路 = 没有一张打法做这类票，或有两步不过，或有不过而没有一步过关；
 * 对路 = 没有一步不过、至少一步过关，而且有一张打法在这只票上条件齐；其余是再看看。
 * 「对路」要有打法条件齐托底：真模型小测里一只缩量一字板，他看的三步两步过关、打法还差一步（「缺的是带不出跟风」），
 * 按原来「多半过关就算」的规则成了对路，和他自己说的「开板再看」对不上。
 */
export function appetiteOf(take: Pick<StockTake, "modes" | "eyes">): Appetite {
  const passed = take.eyes.filter(e => e.ok === "过关").length, killed = take.eyes.filter(e => e.ok === "不过").length;
  if (take.modes.every(m => m.fit === "不适用") || killed > 1 || (killed && !passed)) return "不对路";
  return !killed && passed > 0 && take.modes.some(m => m.fit === "条件齐") ? "对路" : "再看看";
}

/** 身份里提到首板、但说的是「首板之后」「二连板」这类：不算把连板票叫成首板 */
const STREAK_AWARE = /[二两三四五六七八九十\d]\s*连?板|连板|首板(?:后|次日|之后|第二天)/;
const casesOf = (persona: MentorPersona) => persona.modes.flatMap(m => m.cases.map(c => ({ date: c.date, stock: c.stock })));
/** 席位对照：营业部全称里「证券股份有限公司 / 证券营业部」这类写法不统一，只比去掉公司尾巴后的主干 */
const seatCore = (s: string) => s.replace(/股份有限公司|有限责任公司|有限公司|证券营业部|营业部|\s/g, "");
export const ownSeatsOf = (persona: MentorPersona, facts: Pick<StockFacts, "seats">) => {
  const mine = new Set(persona.card.seats.map(seatCore));
  return facts.seats.filter(s => mine.has(seatCore(s.seat))).map(({ date, seat, net }) => ({ date, seat, net }));
};

/** 他这几天自己写过的最近一篇看盘：看票要和他对大势的看法接得上，他对大盘的态度也从这里来 */
export async function recentJournal(ctx: ServiceContext, mentorId: string, asOf: string): Promise<JournalEntry | undefined> {
  const date = (await savedDates(ctx, mentorId)).find(d => d <= asOf && Date.parse(asOf) - Date.parse(d) <= 5 * 86_400_000);
  return date ? (await versionsOf(ctx, mentorId, date)).at(-1) : undefined;
}
/** 聊天用：只要手记正文 */
export const recentJournalText = async (ctx: ServiceContext, mentorId: string, asOf: string): Promise<string> => journalText(await recentJournal(ctx, mentorId, asOf), asOf);
/** asOf 是眼下看的那一天:手记是更早写的,里面的「今天」「昨天」先换成日期 */
export const journalText = (last: JournalEntry | undefined, asOf: string): string => {
  if (!last) return "";
  const text = `${last.reading.journal}\n不碰：${last.reading.avoid}`;
  return `＝＝ 你 ${last.date} 的手记 ＝＝\n${last.date < asOf ? datedWords(text, last.date) : text}`;
};
export const stanceOf = (persona: MentorPersona, last: JournalEntry | undefined): TakeStance | undefined =>
  last?.reading.line ? { date: last.date, slot: last.slot, attitude: attitudeOf(last.reading, defendModes(persona)), line: last.reading.line } : undefined;

const quoted = (names: string[]) => names.map(n => `「${n}」`).join("");
export function buildStockPrompt(persona: MentorPersona, facts: StockFacts, question: string, journal: string, stance?: TakeStance) {
  const cases = casesOf(persona);
  const market = persona.look.order.filter(o => o.scope === "market").map(o => o.step), self = persona.look.order.filter(o => o.scope === "self").map(o => o.step);
  const own = ownSeatsOf(persona, facts);
  const context = ["＝＝ 人格档案 ＝＝", personaBrief(persona), ...(journal ? ["", journal] : []), "", stockFactsText(facts),
    ...(own.length ? ["", "＝＝ 龙虎榜上市场认作你席位的进出 ＝＝", ...own.map(s => `${s.date} ${s.seat} 净额 ${s.net === null ? "缺" : (s.net / 1e8).toFixed(2) + " 亿"}`)] : [])].join("\n");
  const message = renderPrompt("finance.persona.stock", {
    name: persona.name, stock: `${facts.name}（${facts.symbol}，资料到 ${facts.date} ${facts.slot}）`,
    question_line: question ? `朋友顺口问了一句：「${question}」，talk 里要接住这句话。` : "",
    style: styleRules(persona), steps: stockSteps(persona).map(o => o.step).join(" → "),
    skipped_line: [market.length ? `${quoted(market)}看的是大盘` : "", self.length ? `${quoted(self)}是他自己账户和仓位的事` : ""].filter(Boolean).join("，") + (market.length || self.length ? "，这里都不判。" : ""),
    mood_line: stance ? `他 ${stance.date.slice(5)} ${stance.slot} 对大盘的态度已经在手记里说了：「${stance.line}」` : "",
    modes: persona.modes.map(m => `${m.id}=${m.title}`).join("；"),
    cases: cases.length ? cases.map(c => `${c.date} ${c.stock}`).join("；") : "（档案里没有，不写 like）",
  });
  return { context, message };
}

export function checkStockTake(raw: unknown, persona: MentorPersona, facts: StockFacts, context: string) {
  const take = stockTakeSchema.parse(raw);
  const ids = new Set(persona.modes.map(m => m.id)), steps = stockSteps(persona).map(o => o.step), days = new Set(facts.bars.map(b => b.date));
  // 模式卡编号对不上档案的那张丢掉，不为它重写；一张都不剩才退回
  const dropped = take.modes.filter(m => !ids.has(m.modeId)).map(m => "模式不在档案里：" + m.modeId);
  take.modes = take.modes.filter(m => ids.has(m.modeId));
  if (!take.modes.length) throw new Error("模式卡一张都对不上档案，modeId 只能取：" + [...ids].join("、"));
  // 看大盘、看自己账户的那几步不在这里判：写了就丢掉；名字对不上他的步骤、或丢完一步不剩才退回
  const all = new Set(persona.look.order.map(o => o.step));
  for (const e of take.eyes) if (!all.has(e.step)) throw new Error(`「${e.step}」不是他的看票步骤，只能取：${steps.join("、")}`);
  const outside = take.eyes.filter(e => !steps.includes(e.step)).map(e => e.step);
  take.eyes = take.eyes.filter(e => steps.includes(e.step));
  if (!take.eyes.length) throw new Error(`eyes 只判这只票自己的那几步：${steps.join("、")}`);
  // 身份和日 K 对不上的退回：真模型小测里一只连着两天一字板的票被叫成「首板」，身位说错后面的话都跟着错
  const streak = limitStreak(facts.bars, facts.symbol);
  if (streak >= 2 && take.role.includes("首板") && !STREAK_AWARE.test(take.role)) throw new Error(`role 写成了「${take.role}」，可它到 ${facts.date} 已经连着 ${streak} 天收在涨停价，不是首板。照日 K 改对身份，相关的话一起改`);
  if (outside.length) dropped.push("不在这里判的步骤：" + outside.join("、"));
  // 圈错日子、比错案例不值得整稿重写，丢掉那一条就行
  const marks = take.marks.length;
  take.marks = take.marks.filter((m, i, all) => days.has(m.date) && all.findIndex(x => x.date === m.date) === i).sort((a, b) => a.date.localeCompare(b.date));
  if (take.marks.length < marks) dropped.push(`圈的日子不在日 K 里或重复：${marks - take.marks.length} 个`);
  if (take.like && !casesOf(persona).some(c => c.date === take.like!.date && c.stock === take.like!.stock)) { dropped.push("比的案例不在档案里：" + take.like.date + " " + take.like.stock); delete take.like; }
  if (!take.like) delete take.like;
  return { take, unverified: unverifiedNumbers(takeText(take), context), dropped };
}
const takeText = (t: StockTake) => [t.line, t.role, ...t.eyes.flatMap(e => [e.see, e.say]), ...t.marks.map(m => m.note), ...t.modes.map(m => m.why), t.want, t.drop, t.like?.why ?? "", t.talk].join("\n");

const pending = new Map<string, Promise<StockTakeEntry>>();

async function generate(ctx: ServiceContext, mentorId: string, persona: MentorPersona, symbol: string, question: string, llm: NonNullable<ReturnType<typeof checkLlmShape>>, deps: StockTakeDeps) {
  const facts = await stockFactsFor(ctx, symbol, deps);
  const journal = await recentJournal(ctx, mentorId, facts.date), stance = stanceOf(persona, journal);
  const { context, message } = buildStockPrompt(persona, facts, question, journalText(journal, facts.date), stance);
  const brain = await brainLabelOf(ctx, llm);
  const { take, unverified } = await speak(ctx, {
    llm, session: "mentor-stock", context, message, what: "看票", outputSchema: z.toJSONSchema(stockTakeSchema) as Record<string, unknown>,
    maxTokens: STOCK_TAKE_MAX_TOKENS, ...(deps.run ? { run: deps.run } : {}),
    accept: reply => checkStockTake(parseJson(reply), persona, facts, context),
    spoken: v => takeText(v.take), repaired: v => v.dropped,
  });
  const generatedAt = new Date().toISOString(), own = ownSeatsOf(persona, facts);
  const entry: StockTakeEntry = {
    id: sha256Text(JSON.stringify([mentorId, symbol, generatedAt, take.talk])).slice(0, 32), mentorId, symbol, name: facts.name, date: facts.date, slot: facts.slot, generatedAt,
    appetite: appetiteOf(take), take, unverified, gaps: facts.gaps, bars: facts.bars, ...(stance ? { stance } : {}), ...(own.length ? { ownSeats: own } : {}), ...(question ? { question } : {}),
    edition: persona.edition, promptRefs: promptRefsWithPrefix("finance.persona."), ...(brain ? { model: brain } : {}),
  };
  // 没带提问的只用了公开行情，存一份按公开行情写的；带了提问的只记在「看过的票」里
  if (!question) addSharedTake(ctx, symbol, mentorId, entry);
  return entry;
}

/** 记进这个人自己的「看过的票」 */
async function keep(ctx: ServiceContext, entry: StockTakeEntry): Promise<StockTakeEntry> {
  await updateJsonDoc<unknown, null>(ctx, KIND, key(entry.mentorId, entry.symbol), cur => {
    const all = rowsOf(cur);
    return all.some(r => r.id === entry.id) ? { result: null } : { value: [...all, entry].slice(-20), result: null };
  });
  return entry;
}

export async function lookAtStock(ctx: ServiceContext, mentorId: string, input: Record<string, unknown>, deps: StockTakeDeps = {}): Promise<StockTakeEntry> {
  const persona = readMentorPersona(ctx.repoRoot, mentorId);
  if (!persona) return bad("这位人物还没有人格档案，看不了票。");
  const symbol = input.symbol, question = input.question ?? "";
  if (typeof symbol !== "string" || !/^\d{6}$/.test(symbol)) return bad("请选一只 A 股股票（6 位代码）。");
  if (typeof question !== "string" || question.length > 200) return bad("想问的话请控制在 200 字以内。");
  const llm = checkLlmShape(input.llm);
  if (!llm) return bad("请先到「接入 AI」连接成功，再让他看票。");
  const ready = question.trim() ? undefined : sharedTakes<StockTakeEntry>(ctx, symbol, mentorId).filter(e => e.edition === persona.edition && stillFresh(e, deps.now ?? new Date())).at(-1);
  if (ready && input.again !== true) return keep(ctx, ready);
  const id = JSON.stringify([ctx.dataRoot, mentorId, symbol, question.trim(), llm.provider, llm.model, llm.baseURL]);
  let task = pending.get(id);
  if (!task) {
    const since = new Date().toISOString();
    const theirs = async () => (question.trim() ? await takesOf(ctx, mentorId, symbol) : sharedTakes<StockTakeEntry>(ctx, symbol, mentorId))
      .filter(r => r.generatedAt >= since && (r.question ?? "") === question.trim()).at(-1);
    task = aiOnce(ctx.dataRoot, onceName("stock", id), WAIT_MS, () => generate(ctx, mentorId, persona, symbol, question.trim(), llm, deps), theirs).finally(() => pending.delete(id));
    pending.set(id, task);
  }
  return keep(ctx, await task);
}

const takesOf = async (ctx: ServiceContext, mentorId: string, symbol: string) => rowsOf(await readJsonDoc<unknown>(ctx, KIND, key(mentorId, symbol)));

const brief = (e: StockTakeEntry) => ({ id: e.id, mentorId: e.mentorId, symbol: e.symbol, name: e.name, date: e.date, slot: e.slot, generatedAt: e.generatedAt, appetite: e.appetite, line: e.take.line, ...(e.take.role ? { role: e.take.role } : {}) });

/** 他看过的票：每只给最近一次，新的在前 */
export async function listStockTakes(ctx: ServiceContext, mentorId: string) {
  const last = (await userStore(ctx.dataRoot).docs.readAll(KIND, mentorId)).map(d => rowsOf(JSON.parse(d.body)).at(-1));
  return { takes: last.flatMap(r => r ? [brief(r)] : []).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt)).slice(0, LISTED) };
}
/** 某只票他看过的各版，新的在前 */
export async function stockTakes(ctx: ServiceContext, mentorId: string, symbol: string) {
  if (!/^\d{6}$/.test(symbol)) return bad("股票代码要写成 6 位。");
  return { takes: (await takesOf(ctx, mentorId, symbol)).reverse() };
}
