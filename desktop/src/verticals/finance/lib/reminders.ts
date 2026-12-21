/**
 * 「我的 · 提醒」（/observations）的两个页签：收到的（原 /inbox 收件箱）、我设的（原观察条件）。
 * 纯函数，单测可跑。
 */
export type ReminderTab = "received" | "mine";
export const REMINDER_TABS: readonly { key: ReminderTab; label: string }[] = [
  { key: "received", label: "收到的" },
  { key: "mine", label: "我设的" },
];
/** 顶栏铃铛、旧 /inbox 去的地方 */
export const INBOX_PATH = "/observations?tab=received";
/** 「我设的」：提醒条件、复核日 */
export const MINE_PATH = "/observations?tab=mine";

/** 这些参数都指向某一条提醒条件或某个复核日（旧链接、提醒里的「打开」），一律落到「我设的」 */
const MINE_PARAMS = ["id", "due", "new", "symbol", "criteria", "object", "message", "kind"];

/** 地址说了算；没写就回到上次看的页签；第一次来看「收到的」 */
export function reminderTab(params: URLSearchParams, last: string | null): ReminderTab {
  const raw = params.get("tab");
  if (raw === "received" || raw === "mine") return raw;
  if (MINE_PARAMS.some((k) => params.has(k))) return "mine";
  return last === "mine" ? "mine" : "received";
}
