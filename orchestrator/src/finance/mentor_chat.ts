// 聊两句：和人物的模拟视角说话。带上他的档案、当天盘面、最近的手记，聊到某只票就带上那只票的资料。
// 聊天记录只存在本机，一位人物一份，最多留 60 条；问答里不带用户的持仓和成交。
import { z } from "zod";
import { lightChatTurn } from "../light_chat.ts";
import { renderPrompt } from "../prompt_catalog.ts";
import { checkLlmShape,ServiceError,type ServiceContext } from "../service.ts";
import { personaBrief,readMentorPersona } from "./mentor_persona.ts";
import { readJsonDoc,updateJsonDoc } from "./mentor_store.ts";
import { recentJournalText } from "./mentor_stock.ts";
import { stockFactsFor,stockFactsText,type StockFacts,type StockFactsDeps } from "./mentor_stock_facts.ts";
import { readMentorViewFrames } from "./mentor_view_frames.ts";
import { parseJson,speak,styleRules,unverifiedNumbers } from "./mentor_voice.ts";

export interface ChatLine { id: string; from: "me" | "mentor"; text: string; at: string; stock?: { symbol: string; name: string }; unverified?: string[] }
export interface ChatDeps extends StockFactsDeps { run?: typeof lightChatTurn }

// 走结构化输出：轻量对话的通用开发者指令要求「简洁、带资料引用」，会把口气压平
const replySchema = z.object({ say: z.string() });
const KIND = "mentor-chat", KEPT = 60, CARRIED = 12, MAX_MESSAGE = 500, MAX_REPLY = 900;
/** 一句回话最多写多少 token：回话上限 900 字，外面再包一层 JSON */
export const CHAT_MAX_TOKENS = 1500;
const docId = (mentorId: string) => `${mentorId}/talk`;
const bad = (message: string): never => { throw new ServiceError("bad_request", message); };
const linesOf = (v: unknown): ChatLine[] => Array.isArray(v) ? (v as ChatLine[]).filter(l => l && typeof l.text === "string" && (l.from === "me" || l.from === "mentor")) : [];

export async function readMentorChat(ctx: ServiceContext, mentorId: string) { return { lines: linesOf(await readJsonDoc<unknown>(ctx, KIND, docId(mentorId))) }; }
export async function clearMentorChat(ctx: ServiceContext, mentorId: string) {
  await updateJsonDoc<unknown, null>(ctx, KIND, docId(mentorId), () => ({ value: [], result: null }));
  return { lines: [] as ChatLine[] };
}

const marketText = async (ctx: ServiceContext, deps: ChatDeps): Promise<string> => {
  try {
    const { selected } = await (deps.readFrames ?? readMentorViewFrames)(ctx, {}, AbortSignal.timeout(25_000), deps.now ? { now: deps.now } : {});
    return selected?.facts.length ? [`＝＝ ${selected.date} ${selected.slot} 盘面 ＝＝`, ...selected.facts.map(f => `· ${f.label}：${f.text}`)].join("\n") : "＝＝ 盘面 ＝＝\n今天的盘面没取到，问到就说手上没有。";
  } catch { return "＝＝ 盘面 ＝＝\n今天的盘面没取到，问到就说手上没有。"; }
};

export async function talkToMentor(ctx: ServiceContext, mentorId: string, input: Record<string, unknown>, deps: ChatDeps = {}) {
  const persona = readMentorPersona(ctx.repoRoot, mentorId);
  if (!persona) return bad("这位人物还没有人格档案，聊不了。");
  const message = typeof input.message === "string" ? input.message.trim() : "";
  if (!message) return bad("先说点什么。");
  if (message.length > MAX_MESSAGE) return bad(`一次最多 ${MAX_MESSAGE} 字。`);
  const llm = checkLlmShape(input.llm);
  if (!llm) return bad("请先到「接入 AI」连接成功，再和他聊。");
  if (input.symbol !== undefined && (typeof input.symbol !== "string" || !/^\d{6}$/.test(input.symbol))) return bad("股票代码要写成 6 位。");
  const before = (await readMentorChat(ctx, mentorId)).lines;
  // 没点名股票时：话里带了 6 位代码就用它，否则接着上一句在聊的那只
  const symbol = (input.symbol as string | undefined) ?? /(?<!\d)[03689]\d{5}(?!\d)/.exec(message)?.[0] ?? before.slice(-4).filter(l => l.stock).at(-1)?.stock?.symbol;
  const [market, facts] = await Promise.all([
    symbol ? Promise.resolve("") : marketText(ctx, deps),
    symbol ? stockFactsFor(ctx, symbol, deps).catch((e: unknown): StockFacts | string => e instanceof ServiceError ? e.message : "这只票的资料没取到。") : Promise.resolve(undefined),
  ]);
  const today = new Date(deps.now ?? Date.now()).toISOString().slice(0, 10);
  const journal = await recentJournalText(ctx, mentorId, typeof facts === "object" ? facts.date : today);
  const context = ["＝＝ 人格档案 ＝＝", personaBrief(persona), ...(journal ? ["", journal] : []), "",
    ...(typeof facts === "object" ? [stockFactsText(facts)] : typeof facts === "string" ? [`＝＝ ${symbol} ＝＝\n${facts}`] : [market])].join("\n");
  const history = before.slice(-CARRIED);
  const text = await speak(ctx, {
    llm, session: "mentor-chat", context, what: "回话", timeoutMs: 180_000, maxTokens: CHAT_MAX_TOKENS, outputSchema: z.toJSONSchema(replySchema) as Record<string, unknown>, ...(deps.run ? { run: deps.run } : {}),
    message: renderPrompt("finance.persona.chat", {
      name: persona.name, style: styleRules(persona), message,
      history: history.length ? "【前面聊到】\n" + history.map(l => `${l.from === "me" ? "对方" : persona.name}：${l.text}`).join("\n") : "这是第一句。",
    }),
    accept: reply => {
      const t = replySchema.parse(parseJson(reply)).say.replace(/^["「]|["」]$/g, "").replace(/\*\*/g, "").trim();
      if (t.length < 2) throw new Error("回话是空的");
      if (t.length > MAX_REPLY) throw new Error("回话太长，压到 260 字以内");
      return t;
    },
    spoken: t => t,
  });
  const at = new Date().toISOString(), stock = typeof facts === "object" ? { symbol: facts.symbol, name: facts.name } : undefined;
  const loose = unverifiedNumbers(text, context + "\n" + message + "\n" + history.map(l => l.text).join("\n"));
  const added: ChatLine[] = [{ id: at + "-me", from: "me", text: message, at, ...(stock && { stock }) }, { id: at + "-mentor", from: "mentor", text, at, ...(stock && { stock }), ...(loose.length && { unverified: loose }) }];
  const lines = await updateJsonDoc<unknown, ChatLine[]>(ctx, KIND, docId(mentorId), cur => { const next = [...linesOf(cur), ...added].slice(-KEPT); return { value: next, result: next }; });
  return { lines, reply: added[1]! };
}
