// 人格看盘：把人格档案和当天的盘面、题材多日演变、近期情绪读数、他自己前几天的手记放进同一份提示词，
// 让模型以这个人的周期观和模式给出判断。数字在成稿之后逐个核对并标出，不因此作废整稿。
import { promptRefsWithPrefix,renderPrompt } from "../prompt_catalog.ts";
import { z } from "zod";
import { personaBrief,type MentorPersona } from "./mentor_persona.ts";
import { datedWords,openDayWords } from "./mentor_day_words.ts";
import { nextOpenWord } from "./cn_trading_days.ts";
import { aheadOf,isLiveSlot } from "./mentor_slot.ts";
import { styleRules,unverifiedNumbers } from "./mentor_voice.ts";

// 该写一段话的地方，模型有时交一个列表；照收，接成一段
const HIT_WORDS: Record<string, string> = { 超预期: "better", 符合: "asExpected", 不及: "worse", 都没对上: "none", 三套都没对上: "none" };
const copy = z.preprocess(v => Array.isArray(v) && v.every(x => typeof x === "string") ? v.map(x => x.replace(/[。；]$/, "")).join("；") : v, z.string().trim().min(2).max(900));
// 模型常把条件写成一整句；一句也收，当成只有一条
const points = z.preprocess(v => typeof v === "string" ? (v.trim() ? [v] : []) : v, z.array(copy).max(6));
export const personaReadingSchema = z.object({
  /** 他看完盘脱口而出的一句话，大厅和页头摆的就是它 */
  line: z.string().trim().min(6).max(80),
  stageId: z.string(),
  stageWhy: copy,
  core: copy,
  modes: z.array(z.object({
    modeId: z.string(),
    fit: z.enum(["条件齐", "差一步", "不适用"]),
    have: points,
    lack: points,
  })).min(1).max(10),
  // 他会盯的具体股票：落在哪张模式卡里、凭什么、往后要看到什么才算数、出现什么就划掉
  watch: z.array(z.object({ stock: z.string().trim().min(2).max(20), modeId: z.string(), why: copy, need: copy, drop: copy })).max(6).default([]),
  plan: z.object({ better: copy, asExpected: copy, worse: copy }),
  avoid: copy,
  journal: z.string().trim().min(60).max(900),
  review: copy.optional(),
  // 上一篇手记的三套预案里今天走的是哪一套（他自己的对账结论，三套都没对上是 none）。原来只能从 review 的文字里找
  // 「比预期强那套兑现了」这类固定说法：拿 114 篇带对账的收盘手记试，判得出的只有 46 篇，而且偏向判「落空」（39 比 7）
  // 附带的一项：照提示词里的中文说法写的认下来；别的写法当没写（回到按文字对账），不为它退回整篇
  reviewHit: z.preprocess(v => typeof v === "string" ? HIT_WORDS[v.trim().replace(/那套$/, "")] ?? v : v, z.enum(["better", "asExpected", "worse", "none"]).optional().catch(undefined)),
});
export type PersonaReading = z.infer<typeof personaReadingSchema>;

export interface PersonaReadingInput {
  persona: MentorPersona;
  date: string;
  slot: string;
  /** 当天盘面事实，一条一句，程序算好的 */
  facts: string[];
  /** 当日个股明细，一只一行：几板、首封时间、开板次数、封单、成交、流通市值、涨停原因 */
  stocks?: string[];
  /** 题材多日轮动的文字表 */
  themeRotation?: string;
  /** 近若干日情绪读数，旧的在前 */
  recentDays?: Array<{ date: string; text: string }>;
  /** 他自己前几天写的手记，旧的在前；有了才能对账和接着写 */
  earlier?: Array<{ date: string; journal: string; plan?: PersonaReading["plan"] }>;
}

export function buildPersonaReadingPrompt(input: PersonaReadingInput): { context: string; message: string } {
  const { persona } = input;
  const stages = persona.cycle.stages.map(s => `${s.id}=${s.name}`).join("；");
  const modes = persona.modes.map(m => `${m.id}=${m.title}`).join("；");
  const context = [
    "＝＝ 人格档案 ＝＝", personaBrief(persona, { cases: false }),
    "", `＝＝ ${input.date} ${input.slot} 盘面 ＝＝`, ...input.facts.map(f => "· " + f),
    ...(input.stocks?.length ? ["", "＝＝ 当日个股明细 ＝＝", ...input.stocks] : []),
    ...(input.themeRotation ? ["", "＝＝ 题材多日演变 ＝＝", input.themeRotation] : []),
    ...(input.recentDays?.length ? ["", "＝＝ 近期每日情绪读数 ＝＝", ...input.recentDays.map(d => `${d.date}：${d.text}`)] : []),
    ...(input.earlier?.length ? ["", "＝＝ 你前几天的手记 ＝＝", ...input.earlier.map(e =>
      `${e.date}：${datedWords(e.journal, e.date)}` + (e.plan ? `｜当时的预案：超预期 ${e.plan.better}；符合 ${e.plan.asExpected}；不及 ${e.plan.worse}` : ""))] : []),
  ].join("\n");
  // 「走的是哪一套」只在收盘那篇里问：盘中那篇今天还没走完
  const settle = input.slot === "收盘" && !!input.earlier?.some(e => e.plan);
  // 盘中写的往后看的是今天剩下的，收盘后写的是下一个交易日
  const ahead = aheadOf(input.slot, input.date), live = isLiveSlot(input.slot), noon = input.slot === "11:30";
  const message = renderPrompt("finance.persona.reading", {
    name: persona.name, style: styleRules(persona), ahead,
    now_note: live ? renderPrompt("finance.persona.live-note", { moment: noon ? "午休，今天只走完了上午" : `盘中 ${input.slot}，今天还没走完`, ahead })
      : ahead === "明天" ? "" : renderPrompt("finance.persona.break-note", { ahead }),
    moment: live ? noon ? "午休时" : "盯着盘" : "收盘后", span: live ? noon ? "上午这个盘" : "到这会儿的盘" : "今天这个盘", post: live ? "说盘" : "写复盘",
    review_note: renderPrompt(input.earlier?.length ? "finance.persona.review-due" : "finance.persona.review-none") + (settle ? renderPrompt("finance.persona.review-hit") : ""),
    stocks_block: input.stocks?.length ? "\n" + renderPrompt("finance.persona.stocks", { ahead }) : "",
    stages, modes,
    watch_field: input.stocks?.length ? renderPrompt("finance.persona.watch-field", { ahead }) : "",
    ending: input.earlier?.length ? settle ? "、review、reviewHit。" : "、review。" : "。",
  });
  return { context, message };
}

/** 打法、周期的编号只该出现在 modeId、stageId 里，他有时写进句子；换成档案里的名字（拿 277 篇看盘手记数过，有 4 篇漏了） */
function spellOut(reading: PersonaReading, persona: MentorPersona, date: string): PersonaReading {
  const names = new Map([...persona.cycle.stages.map(s => [s.id, s.name] as const), ...persona.modes.map(m => [m.id, m.title] as const)]);
  const any = new RegExp("(?<![A-Za-z0-9-])(?:" + [...names.keys()].sort((a, b) => b.length - a.length).join("|") + ")(?![A-Za-z0-9-])", "g");
  // 第二天不开市,他照习惯还会写「明天」;对账那段讲的是前几天的话,里面的「明天」不动
  const said = (t: string, key: string) => key === "review" ? t : openDayWords(t, nextOpenWord(date));
  const walk = (v: unknown, key = ""): unknown => typeof v === "string" ? /^(?:modeId|stageId|reviewHit)$/.test(key) ? v : said(v, key).replace(any, id => `「${names.get(id)!.split(/[（(：:]/)[0]!.trim()}」`) :
    Array.isArray(v) ? v.map(x => walk(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)])) : v;
  return walk(reading) as PersonaReading;
}

/**
 * 校验并修一稿手记。程序能修的直接修、不为它重写：模式卡编号不在档案里的那张丢掉，
 * 盯的票不在当日个股明细里、或挂在不存在的模式卡下的那只丢掉；丢掉了什么记在 dropped 里。
 * 修完不成立（周期阶段不在档案里、一张模式卡都不剩）才抛错退回重写。
 */
export function checkPersonaReading(raw: unknown, input: PersonaReadingInput) {
  const { persona } = input;
  const reading = spellOut(personaReadingSchema.parse(raw), persona, input.date);
  // 没有可对账的旧预案、或不是收盘那篇，就没有「走的是哪一套」，模型多写了也不留
  if (input.slot !== "收盘" || !input.earlier?.some(e => e.plan)) delete reading.reviewHit;
  if (!persona.cycle.stages.some(s => s.id === reading.stageId)) throw new Error("周期阶段不在档案里：" + reading.stageId);
  const ids = new Set(persona.modes.map(m => m.id));
  const dropped: string[] = [];
  const strayModes = reading.modes.filter(m => !ids.has(m.modeId));
  if (strayModes.length) {
    dropped.push("模式不在档案里：" + strayModes.map(m => m.modeId).join("、"));
    reading.modes = reading.modes.filter(m => ids.has(m.modeId));
  }
  if (!reading.modes.length) throw new Error("模式卡一张都对不上档案，modeId 只能取：" + [...ids].join("、"));
  const listed = (input.stocks ?? []).join("\n");
  const strangers = reading.watch.filter(w => !listed.includes(w.stock)), offCard = reading.watch.filter(w => listed.includes(w.stock) && !ids.has(w.modeId));
  if (strangers.length) dropped.push("盯的票不在当日个股明细里：" + strangers.map(w => w.stock).join("、"));
  if (offCard.length) dropped.push("盯的票挂的模式不在档案里：" + offCard.map(w => `${w.stock}（${w.modeId}）`).join("、"));
  if (strangers.length || offCard.length) reading.watch = reading.watch.filter(w => listed.includes(w.stock) && ids.has(w.modeId));
  const { context } = buildPersonaReadingPrompt(input);
  const body = [reading.line, reading.stageWhy, reading.core, reading.journal, reading.avoid, reading.review ?? "",
    reading.plan.better, reading.plan.asExpected, reading.plan.worse, ...reading.modes.flatMap(m => [...m.have, ...m.lack]), ...reading.watch.flatMap(w => [w.why, w.need, w.drop])].join("\n");
  return { reading, unverified: unverifiedNumbers(body, context), dropped };
}

/** 手记里所有要查口气的文字 */
export const readingText = (r: PersonaReading): string => [r.line, r.stageWhy, r.core, r.journal, r.avoid, r.review ?? "", ...Object.values(r.plan),
  ...r.watch.flatMap(w => [w.why, w.need, w.drop])].join("\n");

/** 人物手记用到的提示词(每一版手记记下 promptRef) */
export const PERSONA_PROMPT_REFS = (): string[] => promptRefsWithPrefix("finance.persona.");
