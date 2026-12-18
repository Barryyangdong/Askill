// 看票：让一位人物用自己的眼光看一只股票。资料由程序取好，他按自己的看票顺序说话；
// 「对他胃口 / 再看看 / 不碰」由程序从模式适配推出，不由模型给结论。
// 没带提问的存在 mentor-public（mentor_shared.ts），各位看过哪些票另记一份「看过的票」。
import { z } from "zod";
import { sha256Text } from "../fsutil.ts";
import { lightChatTurn } from "../light_chat.ts";
import { promptRefsWithPrefix,renderPrompt } from "../prompt_catalog.ts";
import { brainLabelOf, checkLlmShape, ServiceError, type ServiceContext } from "../service.ts";
import { userStore } from "../user_store.ts";
import type { DailyBar } from "./contract/stock.ts";
import { savedDates,versionsOf } from "./mentor_journal.ts";
import { personaBrief,readMentorPersona,type MentorPersona } from "./mentor_persona.ts";
import { addSharedTake,sharedTakes,stillFresh } from "./mentor_shared.ts";
import { readJsonDoc,updateJsonDoc } from "./mentor_store.ts";
import { stockFactsFor,stockFactsText,type StockFacts,type StockFactsDeps } from "./mentor_stock_facts.ts";
import { aiOnce,onceName } from "./mentor_once.ts";
import { parseJson,speak,styleRules,unverifiedNumbers } from "./mentor_voice.ts";

const say = z.string().trim().min(2).max(300);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const stockTakeSchema = z.object({
  line: z.string().trim().min(6).max(80),
  eyes: z.array(z.object({ step: z.string().trim().min(1).max(20), see: say, say, ok: z.enum(["过关", "存疑", "不过"]) })).min(2).max(5),
  marks: z.array(z.object({ date: day, note: z.string().trim().min(1).max(20) })).max(5).default([]),
  modes: z.array(z.object({ modeId: z.string(), fit: z.enum(["条件齐", "差一步", "不适用"]), why: say })).min(1).max(10),
  want: say,
  drop: say,
  like: z.object({ date: day, stock: z.string().trim().min(1).max(20), why: say }).nullish(),
  talk: z.string().trim().min(50).max(600),
});
export type StockTake = z.infer<typeof stockTakeSchema>;
export type Appetite = "对胃口" | "再看看" | "不碰";
export interface StockTakeEntry {
  id: string; mentorId: string; symbol: string; name: string; date: string; slot: string; generatedAt: string;
  appetite: Appetite; take: StockTake; unverified: string[]; gaps: string[]; bars: DailyBar[];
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
const rowsOf = (v: unknown): StockTakeEntry[] => Array.isArray(v) ? (v as StockTakeEntry[]).filter(r => r?.take && r.symbol) : [];

/**
 * 这票对不对他胃口，由程序按他逐条看的结果定，不让模型自己说：
 * 不碰 = 没有一张卡沾边，或有两条不过，或有不过而没有一条过关；对胃口 = 没有不过，且条件齐或多半过关；其余是再看看
 */
export function appetiteOf(take: Pick<StockTake, "modes" | "eyes">): Appetite {
  const passed = take.eyes.filter(e => e.ok === "过关").length, killed = take.eyes.filter(e => e.ok === "不过").length;
  if (take.modes.every(m => m.fit === "不适用") || killed > 1 || (killed && !passed)) return "不碰";
  return !killed && (take.modes.some(m => m.fit === "条件齐") || passed * 2 > take.eyes.length) ? "对胃口" : "再看看";
}

const casesOf = (persona: MentorPersona) => persona.modes.flatMap(m => m.cases.map(c => ({ date: c.date, stock: c.stock })));
/** 席位对照：营业部全称里「证券股份有限公司 / 证券营业部」这类写法不统一，只比去掉公司尾巴后的主干 */
const seatCore = (s: string) => s.replace(/股份有限公司|有限责任公司|有限公司|证券营业部|营业部|\s/g, "");
export const ownSeatsOf = (persona: MentorPersona, facts: Pick<StockFacts, "seats">) => {
  const mine = new Set(persona.card.seats.map(seatCore));
  return facts.seats.filter(s => mine.has(seatCore(s.seat))).map(({ date, seat, net }) => ({ date, seat, net }));
};

/** 他这几天自己写过的手记：看票要和他对大势的看法接得上 */
export async function recentJournalText(ctx: ServiceContext, mentorId: string, asOf: string): Promise<string> {
  const date = (await savedDates(ctx, mentorId)).find(d => d <= asOf && Date.parse(asOf) - Date.parse(d) <= 5 * 86_400_000);
  const last = date ? (await versionsOf(ctx, mentorId, date)).at(-1) : undefined;
  return last ? `＝＝ 你 ${date} 的手记 ＝＝\n${last.reading.journal}\n不碰：${last.reading.avoid}` : "";
}

export function buildStockPrompt(persona: MentorPersona, facts: StockFacts, question: string, journal: string) {
  const cases = casesOf(persona);
  const own = ownSeatsOf(persona, facts);
  const context = ["＝＝ 人格档案 ＝＝", personaBrief(persona), ...(journal ? ["", journal] : []), "", stockFactsText(facts),
    ...(own.length ? ["", "＝＝ 龙虎榜上市场认作你席位的进出 ＝＝", ...own.map(s => `${s.date} ${s.seat} 净额 ${s.net === null ? "缺" : (s.net / 1e8).toFixed(2) + " 亿"}`)] : [])].join("\n");
  const message = renderPrompt("finance.persona.stock", {
    name: persona.name, stock: `${facts.name}（${facts.symbol}，资料到 ${facts.date} ${facts.slot}）`,
    question_line: question ? `朋友顺口问了一句：「${question}」，talk 里要接住这句话。` : "",
    style: styleRules(persona), steps: persona.look.order.map(o => o.step).join(" → "),
    modes: persona.modes.map(m => `${m.id}=${m.title}`).join("；"),
    cases: cases.length ? cases.map(c => `${c.date} ${c.stock}`).join("；") : "（档案里没有，不写 like）",
  });
  return { context, message };
}

export function checkStockTake(raw: unknown, persona: MentorPersona, facts: StockFacts, context: string) {
  const take = stockTakeSchema.parse(raw);
  const ids = new Set(persona.modes.map(m => m.id)), steps = persona.look.order.map(o => o.step), days = new Set(facts.bars.map(b => b.date));
  // 模式卡编号对不上档案的那张丢掉，不为它重写；一张都不剩才退回
  const dropped = take.modes.filter(m => !ids.has(m.modeId)).map(m => "模式不在档案里：" + m.modeId);
  take.modes = take.modes.filter(m => ids.has(m.modeId));
  if (!take.modes.length) throw new Error("模式卡一张都对不上档案，modeId 只能取：" + [...ids].join("、"));
  for (const e of take.eyes) if (!steps.includes(e.step)) throw new Error(`「${e.step}」不是他的看票步骤，只能取：${steps.join("、")}`);
  // 圈错日子、比错案例不值得整稿重写，丢掉那一条就行
  const marks = take.marks.length;
  take.marks = take.marks.filter((m, i, all) => days.has(m.date) && all.findIndex(x => x.date === m.date) === i).sort((a, b) => a.date.localeCompare(b.date));
  if (take.marks.length < marks) dropped.push(`圈的日子不在日 K 里或重复：${marks - take.marks.length} 个`);
  if (take.like && !casesOf(persona).some(c => c.date === take.like!.date && c.stock === take.like!.stock)) { dropped.push("比的案例不在档案里：" + take.like.date + " " + take.like.stock); delete take.like; }
  if (!take.like) delete take.like;
  return { take, unverified: unverifiedNumbers(takeText(take), context), dropped };
}
const takeText = (t: StockTake) => [t.line, ...t.eyes.flatMap(e => [e.see, e.say]), ...t.marks.map(m => m.note), ...t.modes.map(m => m.why), t.want, t.drop, t.like?.why ?? "", t.talk].join("\n");

const pending = new Map<string, Promise<StockTakeEntry>>();

async function generate(ctx: ServiceContext, mentorId: string, persona: MentorPersona, symbol: string, question: string, llm: NonNullable<ReturnType<typeof checkLlmShape>>, deps: StockTakeDeps) {
  const facts = await stockFactsFor(ctx, symbol, deps);
  const { context, message } = buildStockPrompt(persona, facts, question, await recentJournalText(ctx, mentorId, facts.date));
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
    appetite: appetiteOf(take), take, unverified, gaps: facts.gaps, bars: facts.bars, ...(own.length ? { ownSeats: own } : {}), ...(question ? { question } : {}),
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

const brief = (e: StockTakeEntry) => ({ id: e.id, mentorId: e.mentorId, symbol: e.symbol, name: e.name, date: e.date, slot: e.slot, generatedAt: e.generatedAt, appetite: e.appetite, line: e.take.line });

/** 他看过的票：每只给最近一次，新的在前 */
export async function listStockTakes(ctx: ServiceContext, mentorId: string) {
  const docs = await userStore(ctx.dataRoot).docs.list(KIND, mentorId);
  const rows = await Promise.all(docs.slice(0, 200).map(async d => (await takesOf(ctx, mentorId, d.id.slice(mentorId.length + 1))).at(-1)));
  return { takes: rows.flatMap(r => r ? [brief(r)] : []).sort((a, b) => b.generatedAt.localeCompare(a.generatedAt)).slice(0, LISTED) };
}
/** 某只票他看过的各版，新的在前 */
export async function stockTakes(ctx: ServiceContext, mentorId: string, symbol: string) {
  if (!/^\d{6}$/.test(symbol)) return bad("股票代码要写成 6 位。");
  return { takes: (await takesOf(ctx, mentorId, symbol)).reverse() };
}
