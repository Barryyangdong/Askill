/**
 * 「我的」里的交易记录（/journal、/journal/records、/journal/analysis）和守规矩了吗（/journal/plans）。
 * records = 记录，analysis = 分析（原「个人报告」+「盈亏分析」合成一页），plans = 守规矩了吗（侧栏、顶栏单列一项）。
 * 旧地址：/journal/profile、/journal/review 落到「分析」；/journal/risk、/journal/modes（「我的打法」已删）落到「守规矩了吗」。
 */
export type JournalTab = "records" | "analysis" | "plans";
/** 交易记录页里的两个页签（守规矩了吗是另一项，不在这里切） */
export type RecordTab = Exclude<JournalTab, "plans">;
export const RECORD_TABS: readonly RecordTab[] = ["records", "analysis"];
const ALIASES: Record<string, JournalTab> = { profile: "analysis", review: "analysis", risk: "plans", modes: "plans" };
const isTab = (v: string | null | undefined): v is JournalTab => v === "records" || v === "analysis" || v === "plans";
const isRecordTab = (v: string | null | undefined): v is RecordTab => v === "records" || v === "analysis";

/**
 * 地址里有栏目就用它（旧名字 moved 标出来，页面换成新地址）；只写 /journal 就回到上次看的「记录 / 分析」，第一次来是「记录」。
 * 认不出的名字也落到「记录」。
 */
export function journalTab(raw: string | undefined, last: string | null): { tab: JournalTab; moved: boolean } {
  if (raw) return isTab(raw) ? { tab: raw, moved: false } : { tab: ALIASES[raw] ?? "records", moved: true };
  const remembered = last && !isTab(last) ? ALIASES[last] : last;
  return { tab: isRecordTab(remembered) ? remembered : "records", moved: false };
}
