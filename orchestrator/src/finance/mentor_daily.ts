// 游资页共用的名单和焦点票排序。
// 网站版在这里还有午间、收盘两趟后台看盘（平台的模型写）；本机没有后台能用的模型（模型 key 只在浏览器里），
// 那两趟不搬，看盘、看票都由用户在页面上点了才写。
import fs from "node:fs";
import path from "node:path";
import type { JournalEntry } from "./mentor_journal.ts";
import { readMentorPersona, type MentorPersona } from "./mentor_persona.ts";

/** 全部内置人物：当红在前，同档按档案最近的日期 */
export function roster(repoRoot: string): MentorPersona[] {
  const dir = path.join(repoRoot, "knowledge", "mentors", "personas");
  return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(n => /^[a-z0-9-]+\.json$/.test(n)).flatMap(n => { try { return [readMentorPersona(repoRoot, n.slice(0, -5))!]; } catch { return []; } })
    .sort((a, b) => Number(b.card.tier === "hot") - Number(a.card.tier === "hot") || b.basis.to.localeCompare(a.basis.to));
}

/** 大家都在盯的票：点名的人多的在前，同样多的看谁点的（当红优先） */
export function commonWatch(entries: { persona: MentorPersona; entry: JournalEntry }[]): { symbol: string; name: string; by: string[] }[] {
  const by = new Map<string, { symbol: string; name: string; by: string[]; hot: number }>();
  for (const { persona, entry } of entries) for (const w of entry.reading.watch) {
    const symbol = entry.watchCodes?.[w.stock];
    if (!symbol) continue;
    const row = by.get(symbol) ?? { symbol, name: w.stock.replace(/\s*\d{6}$/, ""), by: [], hot: 0 };
    if (!row.by.includes(persona.id)) { row.by.push(persona.id); row.hot += persona.card.tier === "hot" ? 1 : 0; }
    by.set(symbol, row);
  }
  return [...by.values()].sort((a, b) => b.by.length - a.by.length || b.hot - a.hot || a.symbol.localeCompare(b.symbol)).map(({ hot: _hot, ...r }) => r);
}
