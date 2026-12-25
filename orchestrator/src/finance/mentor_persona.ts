// 操盘人格档案：把一位短线选手的周期观、模式、原则、禁区和表达方式放进同一份结构。
// 档案里的每一条都带 refs，指向原帖在本机原料里的编号；原帖正文不在档案里。
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const text = z.string().trim().min(2).max(1200);
const refs = z.array(z.number().int().min(0)).min(1).max(40);
const id = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

const stage = z.object({ id, name: text, signs: z.array(text).min(1).max(8), stance: text, position: text, refs });
const modeCase = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), stock: text, what: text, outcome: text, refs });
/** attack = 出手的打法；defend = 止损、减仓、空仓等待这类收手的打法。防守的卡条件齐了不算「打法对上了」，也不往偏攻那头排 */
export const MODE_SIDES = ["attack", "defend"] as const;
const mode = z.object({
  id, side: z.enum(MODE_SIDES).default("attack"), title: text, stages: z.array(id).min(1), setup: text, pick: text, entry: text, exit: text, size: text, invalid: text,
  mistakes: z.array(text).max(6), cases: z.array(modeCase).max(8), refs,
});
const line = z.object({ text, refs });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const short = (max: number) => z.string().trim().min(1).max(max);

/** 签名走势：他最常出手的位置画成一条分时线，线上的点是他动手的地方 */
export const SIGNATURES = ["halfway", "board", "relay", "dip", "reseal", "trend", "auction"] as const;
const card = z.object({
  /** hot = 现在还在场上、有近两年的公开发言或席位；classic = 留下了完整打法的老一辈 */
  tier: z.enum(["hot", "classic"]),
  /** 头像用的一个字，取自他的名字 */
  glyph: z.string().regex(/^\p{Script=Han}$|^[A-Z0-9]$/u),
  /** 识别色（色相 0–359）。避开行情的红绿 */
  hue: z.number().int().min(0).max(359),
  signature: z.enum(SIGNATURES),
  tagline: short(30),
  tags: z.array(short(8)).min(2).max(4),
  /** 他现在在做什么，一句话；老一辈写活跃的年代 */
  status: short(40),
  /** 业绩口径：只收自述或第三方说法，页面原样标出是谁说的 */
  claims: z.array(z.object({ text: short(60), by: z.enum(["自述", "第三方"]) })).max(3).default([]),
  /** 市场公认的龙虎榜席位（营业部全称）。席位归属是市场说法，不是交易所披露 */
  seats: z.array(short(60)).max(8).default([]),
});
/**
 * 看一只票时的顺序：先看什么、怎么判断、看到什么扭头就走。
 * scope 说这一步看的是什么：market = 大盘、情绪、周期（同一天对哪只票都一样，在看盘里判，看票时不重判）；
 * stock = 这只票自己（看票时逐步判的就是这几步）；self = 自己的账户、仓位、计划（模拟视角没有账户，不判）。
 */
export const LOOK_SCOPES = ["market", "stock", "self"] as const;
const look = z.object({
  order: z.array(z.object({ step: short(12), scope: z.enum(LOOK_SCOPES).default("stock"), ask: short(120), pass: short(120), kill: short(120) })).min(3).max(6),
  loves: z.array(short(60)).min(2).max(6),
  hates: z.array(short(60)).min(2).max(6),
});
const voice = z.object({
  traits: z.array(text).min(2).max(10),
  /** 本人说过的短句，原文照录，单句不超过 20 字 */
  lines: z.array(z.object({ text: short(20), refs })).max(10).default([]),
  /** 常用词：他会这么叫，别人不一定 */
  words: z.array(short(12)).min(3).max(20),
  /** 他不会说的话、不会用的腔调 */
  never: z.array(short(40)).min(2).max(8),
  /** 仿写样例：同一种场面，他会怎么开口。不是原话 */
  samples: z.array(z.object({ scene: short(40), say: z.string().trim().min(10).max(260) })).min(4).max(8),
});
/** 近期观点：只给有近两年公开发言的人，一条一个日期 */
const now = z.array(z.object({ date: day, view: short(120), refs })).max(12);

export const personaSchema = z.object({
  id, name: text, edition: z.literal("persona-3"),
  card, look, now: now.default([]),
  basis: z.object({ quotes: z.number().int().positive(), from: z.string(), to: z.string(), holdoutFrom: z.string().optional() }),
  portrait: text,
  cycle: z.object({ note: text, stages: z.array(stage).min(2).max(8) }),
  modes: z.array(mode).min(2).max(10),
  principles: z.array(line).min(3).max(20),
  taboos: z.array(line).min(2).max(15),
  evolution: z.array(z.object({ period: text, change: text, refs })).max(12),
  // 由程序从交割单统计出来的实际做法；conflict 写明它和哪句自述对不上
  behavior: z.array(z.object({ topic: text, observed: text, sample: text, conflict: text.optional() })).max(12).default([]),
  voice,
  gaps: z.array(text).max(20),
}).superRefine((persona, ctx) => {
  const stages = new Set(persona.cycle.stages.map(s => s.id));
  persona.modes.forEach((m, i) => m.stages.forEach(s => {
    if (!stages.has(s)) ctx.addIssue({ code: "custom", path: ["modes", i, "stages"], message: "模式引用了档案里没有的周期阶段：" + s });
  }));
  if (new Set(persona.modes.map(m => m.id)).size !== persona.modes.length) ctx.addIssue({ code: "custom", path: ["modes"], message: "模式 id 重复" });
  if (!persona.look.order.some(o => o.scope === "stock")) ctx.addIssue({ code: "custom", path: ["look", "order"], message: "看票顺序里至少要有一步是看这只票自己的" });
  if (!persona.modes.some(m => m.side === "attack")) ctx.addIssue({ code: "custom", path: ["modes"], message: "至少要有一张出手的打法" });
});
export type MentorPersona = z.infer<typeof personaSchema>;

export function readMentorPersona(repoRoot: string, mentorId: string): MentorPersona | undefined {
  if (!/^[a-z0-9-]+$/.test(mentorId)) return undefined;
  const file = path.join(repoRoot, "knowledge", "mentors", "personas", mentorId + ".json");
  if (!fs.existsSync(file)) return undefined;
  return personaSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

/** 看票时逐步判的那几步：只看这只票自己的 */
export const stockSteps = (persona: MentorPersona) => persona.look.order.filter(o => o.scope === "stock");
/** 防守的打法（止损、减仓、空仓等待）的编号 */
export const defendModes = (persona: MentorPersona): Set<string> => new Set(persona.modes.filter(m => m.side === "defend").map(m => m.id));

/** 看票顺序：看盘、看票、聊天共用 */
export function lookBrief(persona: MentorPersona): string {
  return ["【看一只票的顺序】", ...persona.look.order.map((o, i) => `${i + 1}. ${o.step}：${o.ask}｜过关：${o.pass}｜扭头就走：${o.kill}`),
    "一眼喜欢：" + persona.look.loves.join("；"), "一眼不碰：" + persona.look.hates.join("；")].join("\n");
}
/** 说话方式。仿写样例放在最后，离输出最近 */
export function voiceBrief(persona: MentorPersona): string {
  const v = persona.voice;
  return ["【说话方式】" + v.traits.join("；"), "常用词：" + v.words.join("、"),
    ...(v.lines.length ? ["本人说过的短句（只学语气，别整句照抄）：" + v.lines.map(l => `「${l.text}」`).join(" ")] : []),
    "他不会这么说：" + v.never.join("；"),
    "开口样例（学句子长短、用词和态度，内容要换成眼前的事实）：", ...v.samples.map(s => `· ${s.scene}：${s.say}`)].join("\n");
}

/**
 * 交给模型的人格正文。refs 不进提示词，避免模型把编号当内容复述。
 * 做过的案例单列在最后（cases: false 时不带）：手记用不上案例；看票、聊天带上。
 * 🔴 案例之前的部分对同一个人的手记、看票、聊天逐字相同，请求又都以它开头，模型接口能把这一大段当相同前缀命中缓存；
 *    往前面插每次不同的内容就会让后面整段吃不到缓存。
 */
export function personaBrief(persona: MentorPersona, opts: { cases?: boolean } = {}): string {
  const out: string[] = [persona.name + "：" + persona.portrait, "", "【怎么看周期】" + persona.cycle.note];
  for (const s of persona.cycle.stages) out.push(`· ${s.name}｜信号：${s.signs.join("；")}｜做法：${s.stance}｜仓位：${s.position}`);
  out.push("", "【模式】");
  const stageName = new Map(persona.cycle.stages.map(s => [s.id, s.name]));
  for (const m of persona.modes) {
    out.push(`▍${m.title}（适用：${m.stages.map(s => stageName.get(s)).join("、")}）`,
      `背景：${m.setup}`, `选股：${m.pick}`, `买点：${m.entry}`, `卖点：${m.exit}`, `仓位：${m.size}`, `失效：${m.invalid}`);
    if (m.mistakes.length) out.push("犯过的错：" + m.mistakes.join("；"));
  }
  out.push("", "【原则】", ...persona.principles.map(p => "· " + p.text), "", "【不做】", ...persona.taboos.map(p => "· " + p.text));
  if (persona.evolution.length) out.push("", "【打法演变】", ...persona.evolution.map(e => `· ${e.period}：${e.change}`));
  if (persona.behavior.length) {
    out.push("", "【交割单里的实际做法】（和上面的自述不一致时，以这里为准）");
    for (const b of persona.behavior) out.push(`· ${b.topic}：${b.observed}` + (b.conflict ? ` 注意：${b.conflict}` : ""));
  }
  if (persona.now.length) out.push("", "【他最近的看法】（新的在前，比老说法优先）", ...[...persona.now].sort((a, b) => b.date.localeCompare(a.date)).map(n => `· ${n.date}：${n.view}`));
  out.push("", lookBrief(persona), "", voiceBrief(persona));
  const cases = persona.modes.flatMap(m => m.cases.map(c => `· ${c.date} ${c.stock}（${m.title}）：${c.what} → ${c.outcome}`));
  if (opts.cases !== false && cases.length) out.push("", "【做过的案例】", ...cases);
  return stripPostRefs(out.join("\n"));
}

/** 去掉正文里夹带的原帖编号（〔534〕〔571〕、[419][420]），编号只在档案里供核对。 */
export function stripPostRefs(text: string): string {
  return text.replace(/\s*(?:〔\d+(?:[、,，]\s*\d+)*〕|\[\d+(?:[、,，]\s*\d+)*\])/g, "");
}
