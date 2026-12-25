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
  /** 宏观条目里程序按题材词表认出来的题材;limit_up = catalyst_date 那天这个题材的涨停只数(和题材页同一条线;那天没有涨停 = null) */
  themes?: { name: string; limit_up: number | null }[];
  /** 宏观条目是不是固定名单里的大事(国内数据、重要会议、美联储议息等);只按标题匹配,不打分 */
  major?: boolean;
}

export interface CalendarResult {
  window: { from: string; to: string; days: number };
  generated_at: string;
  symbols: { symbol: string; name: string; origin: ("自选" | "持有")[] }[];
  events: CalendarEvent[];
  overdue: CalendarEvent[];
  gaps: string[];
  /** 宏观条目题材的涨停只数看的是哪天;没取到 = null */
  catalyst_date?: string | null;
  /** 有的来源还在后台取（没取到过的先写「正在取」，过期的先用旧的）：过几秒再要一次 */
  stale?: boolean;
}

/**
 * 时间轴分五类:我的票(公司事件)、题材催化(宏观里能对上题材的会议 / 政策 / 数据)、宏观要事、其余宏观、我的复核日。
 * 宏观条目按内容分到后三类之一,其余类别按 kind。
 */
export type EventGroup = "company" | "catalyst" | "macro" | "other" | "ledger";
export function groupOf(e: CalendarEvent): EventGroup {
  if (e.kind !== "macro") return KIND_META[e.kind].group;
  if (e.themes?.length) return "catalyst";
  return e.major ? "macro" : "other";
}

/**
 * 发给 AI 的事件:只因为在持仓里才进日历的股票(不在自选里),它的公司事件不给 ——
 * Vibe AStock 不把持仓发给 AI(见 brand.ts PERSONAL_TRADES_TO_AI)。自己写的论点、判据、待办和宏观照常给。
 */
export function aiVisibleEvents(r: Pick<CalendarResult, "symbols">, events: readonly CalendarEvent[], sendHoldings: boolean): CalendarEvent[] {
  if (sendHoldings) return [...events];
  const heldOnly = new Set(r.symbols.filter((s) => !s.origin.includes("自选")).map((s) => s.symbol));
  return events.filter((e) => !(e.symbol && heldOnly.has(e.symbol) && groupOf(e) === "company"));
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

/** 没有逐只事件来源的几只：基金、债券、港股。不是这次没取到，是本来就没有，和「没查到的」分开说 */
export const uncoveredSymbols = (r: Pick<CalendarResult, "symbols">) =>
  r.symbols.filter((s) => s.symbol.endsWith(".HK") || /^[15]\d{5}$/.test(s.symbol));

export const KIND_META: Record<EventKind, { label: string; group: EventGroup }> = {
  disclosure: { label: "定期报告", group: "company" },
  earnings: { label: "财报日", group: "company" },
  dividend: { label: "除权除息", group: "company" },
  lockup: { label: "解禁", group: "company" },
  criterion: { label: "观察条件", group: "ledger" },
  review: { label: "论点复核", group: "ledger" },
  action: { label: "我的待办", group: "ledger" },
  macro: { label: "宏观", group: "macro" },
};

export const GROUP_LABEL: Record<EventGroup, string> = { company: "我的票", catalyst: "题材催化", macro: "宏观要事", other: "其余宏观", ledger: "我的复核日" };
/** 每类的徽章字:宏观条目按分到哪类写 */
export function badgeOf(e: CalendarEvent): string {
  const g = groupOf(e);
  if (g === "catalyst") return "催化";
  if (g === "macro") return "要事";
  return KIND_META[e.kind].label;
}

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
