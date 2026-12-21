/**
 * 交易日志的栏目(按用户会问的话起名)。地址里的键沿用旧的,别处有链接到 /journal/plans、/journal/modes:
 * records = 最近做了什么,profile = 个人报告,review = 哪里亏的,plans = 按计划了吗,modes = 我的打法。旧的 /journal/risk 落到「按计划了吗」。
 */
export type JournalTab = "records" | "review" | "profile" | "plans" | "modes";
export const JOURNAL_TABS: readonly JournalTab[] = ["records", "review", "profile", "plans", "modes"];
const ALIASES: Record<string, JournalTab> = { risk: "plans" };
const isTab = (v: string | null | undefined): v is JournalTab => (JOURNAL_TABS as readonly (string | null | undefined)[]).includes(v);

/** 地址里有栏目就用它;只写 /journal 就回到上次看的栏目,第一次来是「最近做了什么」 */
export function journalTab(raw: string | undefined, last: string | null): JournalTab {
  if (raw) return isTab(raw) ? raw : ALIASES[raw] ?? "records";
  return isTab(last) ? last : "records";
}
