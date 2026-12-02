// 人格看盘：把人格档案和当天的盘面、题材多日演变、近期情绪读数、他自己前几天的手记放进同一份提示词，
// 让模型以这个人的周期观和模式给出判断。数字在成稿之后逐个核对并标出，不因此作废整稿。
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
  const message = [
    `你现在以${persona.name}的眼光看这一天的盘。用他的周期判断、他的模式、他的原则和禁区来想，用第一人称写，口气照档案里的说话方式。这是按公开发帖蒸馏出来的模拟视角，不是他本人的发言。`,
    "先把盘面读成连续的过程：结合题材多日演变和近期情绪读数，判断这一轮走到了哪一步，谁是这一轮的核心，资金在往哪里去、从哪里撤。只看当天一张截图得出的结论不算数。",
    input.earlier?.length ? "你前几天写过手记和预案。先对账：哪条兑现了，哪条落空了，今天的看法因此改了什么，写进 review。" : "这是第一篇手记，没有可对账的旧预案，不写 review。",
    "然后逐张过你的模式卡：今天的盘面满足了这张卡的哪些条件，还差哪些。差的条件要写成明天盘中看得见的具体现象。档案里你做不了的环境，就直说不做。",
    ...(input.stocks?.length ? ["落到个股：从「当日个股明细」里挑出你会盯的票，最多 6 只，宁缺毋滥，一只都看不上就返回空数组并在手记里说为什么。每只写清它落在你哪张模式卡里、凭明细里的哪些事实入选（身位、封板早晚、开没开过板、封单和成交、盘子大小、题材地位）、明天盘中要看到什么现象才算数、出现什么就划掉。只写观察条件，不写价位，不写买卖指令。股票名照明细里的写法。"] : []),
    "给明天写三种剧本：比预期强、和预期一样、比预期弱，各自你怎么应对。应对写到模式和条件这一层，例如哪张卡生效、等什么信号、仓位轻重；不写具体价位，不写叫别人买卖哪只股票。",
    "要有立场。不要写四平八稳的话，不要写“需进一步观察”“有待确认”这类句子；看不清就说看不清，并说清楚你在等什么。",
    "模拟视角没有账户：不要写自己今天买了、卖了、空仓或持有什么，只写怎么看、等什么、在什么条件下会怎么做。",
    "只能用上面给出的盘面数字和股票名，不要自己补数字。档案里的历史案例可以拿来对照，要说明是哪一次。",
    `按 JSON 提交：stageId（从这些里选一个：${stages}）、stageWhy、core（这一轮的核心是谁、凭什么）、modes（每张卡一项：modeId 取自 ${modes}；fit 取「条件齐」「差一步」「不适用」；have 已满足的条件、lack 还差的条件，各是字符串数组，一条一句）、plan（better、asExpected、worse）、${input.stocks?.length ? "watch（数组，每项含 stock、modeId、why、need、drop）、" : ""}avoid（今天不碰什么）、journal（150 到 300 字的手记正文，像他在帖子里写复盘）` + (input.earlier?.length ? "、review。" : "。"),
  ].join("\n");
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
