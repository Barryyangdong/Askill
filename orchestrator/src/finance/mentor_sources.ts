// 档案里每个编号的出处：标题、日期、网址。随仓库发布，只有出处，没有原帖正文。
// 由 scripts/mentor_sources.mts 从本机原料索引里抽出档案用到的那些编号生成。
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const sourcesSchema = z.object({
  total: z.number().int().nonnegative(),
  links: z.record(z.string(), z.object({ date: z.string(), title: z.string().default(""), url: z.url({ protocol: /^https?$/ }) })),
});
export type MentorSources = z.infer<typeof sourcesSchema>;

export function readMentorSources(repoRoot: string, mentorId: string): MentorSources | null {
  if (!/^[a-z0-9-]+$/.test(mentorId)) return null;
  const file = path.join(repoRoot, "knowledge", "mentors", "sources", mentorId + ".json");
  if (!fs.existsSync(file)) return null;
  try { return sourcesSchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))); } catch { return null; }
}

/** 档案里用到的全部编号 */
export function collectRefs(node: unknown, into = new Set<number>()): Set<number> {
  if (Array.isArray(node)) { for (const item of node) collectRefs(item, into); return into; }
  if (!node || typeof node !== "object") return into;
  for (const [key, value] of Object.entries(node)) {
    if (key === "refs" && Array.isArray(value)) { for (const n of value) if (Number.isInteger(n)) into.add(n as number); }
    else collectRefs(value, into);
  }
  return into;
}
