/**
 * 事件日历的界面数据(后端见 orchestrator/src/finance/events.ts)。
 * 只列来源给的日期和事实;取不到的在 gaps 里,不当成"没有事件"。
 */
export type EventKind = "disclosure" | "lockup" | "dividend" | "earnings" | "macro" | "criterion" | "review" | "action";

export interface CalendarEvent {
  date: string;
  kind: EventKind;
  symbol: string | null;
  name: string;
  title: string;
  detail: string[];
  source: string;
  fetched_at: string | null;
  estimated?: boolean;
  ref?: string;
}

export interface CalendarResult {
  window: { from: string; to: string; days: number };
  generated_at: string;
  symbols: { symbol: string; name: string; origin: ("自选" | "持有")[] }[];
  events: CalendarEvent[];
  overdue: CalendarEvent[];
  gaps: string[];
}

export type EventGroup = "company" | "ledger" | "macro";

/**
 * 发给 AI 的事件:只因为在持仓里才进日历的股票(不在自选里),它的公司事件不给 ——
 * Vibe AStock 不把持仓发给 AI(见 brand.ts PERSONAL_TRADES_TO_AI)。自己写的论点、判据、待办和宏观照常给。
 */
export function aiVisibleEvents(r: Pick<CalendarResult, "symbols">, events: readonly CalendarEvent[], sendHoldings: boolean): CalendarEvent[] {
  if (sendHoldings) return [...events];
  const heldOnly = new Set(r.symbols.filter((s) => !s.origin.includes("自选")).map((s) => s.symbol));
  return events.filter((e) => !(e.symbol && heldOnly.has(e.symbol) && KIND_META[e.kind].group === "company"));
}

/**
 * 发给 AI 的「没取到」清单:后端的缺口原文会带上股票名和代码(「平安银行 000001 解禁:没取到」),
 * 只在持仓里的股票不能借这条口子进 AI。提到这些代码的整条换成一句不带名字的说明。
 */
export function aiVisibleGaps(r: Pick<CalendarResult, "symbols" | "gaps">, sendHoldings: boolean): string[] {
  if (sendHoldings) return [...r.gaps];
  const heldOnly = r.symbols.filter((s) => !s.origin.includes("自选")).map((s) => s.symbol);
  const kept = r.gaps.filter((g) => !heldOnly.some((s) => g.includes(s)));
  const dropped = r.gaps.length - kept.length;
  return dropped ? [...kept, `另有 ${dropped} 条来源没取到（涉及持仓，不列出）`] : kept;
}

export const KIND_META: Record<EventKind, { label: string; group: EventGroup }> = {
  disclosure: { label: "定期报告", group: "company" },
  earnings: { label: "财报日", group: "company" },
  dividend: { label: "除权除息", group: "company" },
  lockup: { label: "解禁", group: "company" },
  criterion: { label: "我的判据", group: "ledger" },
  review: { label: "我的论点", group: "ledger" },
  action: { label: "我的待办", group: "ledger" },
  macro: { label: "宏观", group: "macro" },
};

export const GROUP_LABEL: Record<EventGroup, string> = { company: "公司事件", ledger: "我的台账", macro: "宏观" };

/** 按日期分组,保持后端排好的顺序 */
export function groupByDate(events: CalendarEvent[]): { date: string; items: CalendarEvent[] }[] {
  const out: { date: string; items: CalendarEvent[] }[] = [];
  for (const e of events) {
    const last = out.at(-1);
    if (last && last.date === e.date) last.items.push(e);
    else out.push({ date: e.date, items: [e] });
  }
  return out;
}

const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** 「10月12日 周一 · 4 天后」。today 是后端给的窗口起点(北京时间日期),不拿浏览器时区猜 */
export function dayLabel(date: string, today: string): { main: string; rel: string } {
  const d = new Date(`${date}T00:00:00Z`);
  const t = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || Number.isNaN(t.getTime())) return { main: date, rel: "" };
  const diff = Math.round((d.getTime() - t.getTime()) / 86_400_000);
  const rel = diff === 0 ? "今天" : diff === 1 ? "明天" : diff > 1 ? `${diff} 天后` : `${-diff} 天前`;
  return { main: `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${WEEK[d.getUTCDay()]}`, rel };
}
