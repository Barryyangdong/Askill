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
const mode = z.object({
  id, title: text, stages: z.array(id).min(1), setup: text, pick: text, entry: text, exit: text, size: text, invalid: text,
  mistakes: z.array(text).max(6), cases: z.array(modeCase).max(8), refs,
});
const line = z.object({ text, refs });

export const personaSchema = z.object({
  id, name: text, edition: z.literal("persona-1"),
  basis: z.object({ quotes: z.number().int().positive(), from: z.string(), to: z.string(), holdoutFrom: z.string().optional() }),
  portrait: text,
  cycle: z.object({ note: text, stages: z.array(stage).min(2).max(8) }),
  modes: z.array(mode).min(2).max(10),
  principles: z.array(line).min(3).max(20),
  taboos: z.array(line).min(2).max(15),
  evolution: z.array(z.object({ period: text, change: text, refs })).max(12),
  // 由程序从交割单统计出来的实际做法；conflict 写明它和哪句自述对不上
  behavior: z.array(z.object({ topic: text, observed: text, sample: text, conflict: text.optional() })).max(12).default([]),
  voice: z.object({ traits: z.array(text).min(2).max(10) }),
  gaps: z.array(text).max(20),
}).superRefine((persona, ctx) => {
  const stages = new Set(persona.cycle.stages.map(s => s.id));
  persona.modes.forEach((m, i) => m.stages.forEach(s => {
    if (!stages.has(s)) ctx.addIssue({ code: "custom", path: ["modes", i, "stages"], message: "模式引用了档案里没有的周期阶段：" + s });
  }));
  if (new Set(persona.modes.map(m => m.id)).size !== persona.modes.length) ctx.addIssue({ code: "custom", path: ["modes"], message: "模式 id 重复" });
});
export type MentorPersona = z.infer<typeof personaSchema>;

export function readMentorPersona(repoRoot: string, mentorId: string): MentorPersona | undefined {
  if (!/^[a-z0-9-]+$/.test(mentorId)) return undefined;
  const file = path.join(repoRoot, "knowledge", "mentors", "personas", mentorId + ".json");
  if (!fs.existsSync(file)) return undefined;
  return personaSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

/** 某个周期阶段下适用的模式，供看盘时只展开当前用得上的那几张卡。 */
export function modesForStage(persona: MentorPersona, stageId: string) {
  return persona.modes.filter(m => m.stages.includes(stageId));
}

/** 交给模型的人格正文。refs 不进提示词，避免模型把编号当内容复述。 */
export function personaBrief(persona: MentorPersona): string {
  const out: string[] = [persona.name + "：" + persona.portrait, "", "【怎么看周期】" + persona.cycle.note];
  for (const s of persona.cycle.stages) out.push(`· ${s.name}｜信号：${s.signs.join("；")}｜做法：${s.stance}｜仓位：${s.position}`);
  out.push("", "【模式】");
  const stageName = new Map(persona.cycle.stages.map(s => [s.id, s.name]));
  for (const m of persona.modes) {
    out.push(`▍${m.title}（适用：${m.stages.map(s => stageName.get(s)).join("、")}）`,
      `背景：${m.setup}`, `选股：${m.pick}`, `买点：${m.entry}`, `卖点：${m.exit}`, `仓位：${m.size}`, `失效：${m.invalid}`);
    if (m.mistakes.length) out.push("犯过的错：" + m.mistakes.join("；"));
    for (const c of m.cases) out.push(`例 ${c.date} ${c.stock}：${c.what} → ${c.outcome}`);
  }
  out.push("", "【原则】", ...persona.principles.map(p => "· " + p.text), "", "【不做】", ...persona.taboos.map(p => "· " + p.text));
  if (persona.evolution.length) out.push("", "【打法演变】", ...persona.evolution.map(e => `· ${e.period}：${e.change}`));
  if (persona.behavior.length) {
    out.push("", "【交割单里的实际做法】（和上面的自述不一致时，以这里为准）");
    for (const b of persona.behavior) out.push(`· ${b.topic}：${b.observed}` + (b.conflict ? ` 注意：${b.conflict}` : ""));
  }
  out.push("", "【说话方式】" + persona.voice.traits.join("；"));
  return stripPostRefs(out.join("\n"));
}

/** 去掉正文里夹带的原帖编号（〔534〕〔571〕、[419][420]），编号只在档案里供核对。 */
export function stripPostRefs(text: string): string {
  return text.replace(/\s*(?:〔\d+(?:[、,，]\s*\d+)*〕|\[\d+(?:[、,，]\s*\d+)*\])/g, "");
}
