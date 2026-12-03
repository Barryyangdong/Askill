// 人格看盘：把人格档案和当天的盘面、题材多日演变、近期情绪读数、他自己前几天的手记放进同一份提示词，
// 让模型以这个人的周期观和模式给出判断。数字在成稿之后逐个核对并标出，不因此作废整稿。
import { promptRefsWithPrefix, renderPrompt } from "../prompt_catalog.ts";
import { z } from "zod";
import { personaBrief, type MentorPersona } from "./mentor_persona.ts";

const copy = z.string().trim().min(2).max(900);
// 模型常把条件写成一整句；一句也收，当成只有一条
const points = z.preprocess(v => typeof v === "string" ? (v.trim() ? [v] : []) : v, z.array(copy).max(6));
export const personaReadingSchema = z.object({
  stageId: z.string(),
  stageWhy: copy,
  core: copy,
  modes: z.array(z.object({
    modeId: z.string(),
    fit: z.enum(["条件齐", "差一步", "不适用"]),
    have: points,
    lack: points,
  })).min(1).max(10),
  // 他会盯的具体股票：落在哪张模式卡里、凭什么、明天要看到什么才算数、出现什么就划掉
  watch: z.array(z.object({ stock: z.string().trim().min(2).max(20), modeId: z.string(), why: copy, need: copy, drop: copy })).max(6).default([]),
  plan: z.object({ better: copy, asExpected: copy, worse: copy }),
  avoid: copy,
  journal: z.string().trim().min(60).max(900),
  review: copy.optional(),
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
    "＝＝ 人格档案 ＝＝", personaBrief(persona),
    "", `＝＝ ${input.date} ${input.slot} 盘面 ＝＝`, ...input.facts.map(f => "· " + f),
    ...(input.stocks?.length ? ["", "＝＝ 当日个股明细 ＝＝", ...input.stocks] : []),
    ...(input.themeRotation ? ["", "＝＝ 题材多日演变 ＝＝", input.themeRotation] : []),
    ...(input.recentDays?.length ? ["", "＝＝ 近期每日情绪读数 ＝＝", ...input.recentDays.map(d => `${d.date}：${d.text}`)] : []),
    ...(input.earlier?.length ? ["", "＝＝ 你前几天的手记 ＝＝", ...input.earlier.map(e =>
      `${e.date}：${e.journal}` + (e.plan ? `｜当时的预案：超预期 ${e.plan.better}；符合 ${e.plan.asExpected}；不及 ${e.plan.worse}` : ""))] : []),
  ].join("\n");
  const message = renderPrompt("finance.persona.reading", {
    name: persona.name,
    review_note: renderPrompt(input.earlier?.length ? "finance.persona.review-due" : "finance.persona.review-none"),
    stocks_block: input.stocks?.length ? "\n" + renderPrompt("finance.persona.stocks") : "",
    stages, modes,
    watch_field: input.stocks?.length ? renderPrompt("finance.persona.watch-field") : "",
    ending: input.earlier?.length ? "、review。" : "。",
  });
  return { context, message };
}

/** 成稿里的数字逐个到资料里找；找不到的列出来给读者看，不删稿。日期、序号这类不算。 */
export function unverifiedNumbers(text: string, source: string): string[] {
  const known = new Set((source.match(/\d+(?:\.\d+)?/g) ?? []).map(n => String(Number(n))));
  const out = new Set<string>();
  for (const m of text.matchAll(/(?<![\d.A-Za-z])\d+(?:\.\d+)?(?![\dA-Za-z])/g)) {
    const n = String(Number(m[0]));
    if (Number(n) <= 3 && !m[0].includes(".")) continue; // 一两个、三种这类口语数量
    if (!known.has(n)) out.add(m[0]);
  }
  return [...out];
}

export function checkPersonaReading(raw: unknown, input: PersonaReadingInput) {
  const reading = personaReadingSchema.parse(raw);
  const { persona } = input;
  if (!persona.cycle.stages.some(s => s.id === reading.stageId)) throw new Error("周期阶段不在档案里：" + reading.stageId);
  const ids = new Set(persona.modes.map(m => m.id));
  for (const m of reading.modes) if (!ids.has(m.modeId)) throw new Error("模式不在档案里：" + m.modeId);
  for (const w of reading.watch) if (!ids.has(w.modeId)) throw new Error("模式不在档案里：" + w.modeId);
  const listed = (input.stocks ?? []).join("\n");
  const strangers = reading.watch.filter(w => !listed.includes(w.stock)).map(w => w.stock);
  if (strangers.length) throw new Error("盯的票不在当日个股明细里：" + strangers.join("、"));
  const { context } = buildPersonaReadingPrompt(input);
  const body = [reading.stageWhy, reading.core, reading.journal, reading.avoid, reading.review ?? "",
    reading.plan.better, reading.plan.asExpected, reading.plan.worse, ...reading.modes.flatMap(m => [...m.have, ...m.lack]), ...reading.watch.flatMap(w => [w.why, w.need, w.drop])].join("\n");
  return { reading, unverified: unverifiedNumbers(body, context) };
}

/** 人物手记用到的提示词(每一版手记记下 promptRef) */
export const PERSONA_PROMPT_REFS = (): string[] => promptRefsWithPrefix("finance.persona.");
