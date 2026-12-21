import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { calendarQuery } from "@/lib/query/personal";
import { privateDisplay } from "@/lib/privacy";
import { badgeOf, dayLabel, type CalendarEvent } from "@/lib/calendar";

/** 论点、待办的原记录在本页用 CalendarTargets 按编号定位（提醒条件本身已经在下面的列表里） */
export function reviewDayHref(e: Pick<CalendarEvent, "kind" | "ref" | "date">): string | null {
  const kind = ({ review: "thesis", action: "action" } as Record<string, string>)[e.kind];
  return kind && e.ref ? `/observations?${new URLSearchParams({ tab: "mine", kind, object: e.ref, due: e.date })}` : null;
}

/**
 * 「提醒 · 我设的」里的「我的复核日」：论点复核、待办到期（原来在事件日历里）。
 * 提醒条件的复核日在下面的条件卡片里，这里不重复列。只列自己写的日期，不打分。
 */
export function ReviewDays({ hide }: { hide: boolean }) {
  const cal = useQuery(calendarQuery(30));
  const data = cal.data;
  const mine = (list: readonly CalendarEvent[] | undefined) => (list ?? []).filter((e) => e.kind === "review" || e.kind === "action");
  const overdue = mine(data?.overdue);
  const upcoming = mine(data?.events);
  if (cal.isError) return <p role="status" className="mb-4 text-caption text-3">我的复核日这次没取到，稍后刷新再看。</p>;
  if (!data || (!overdue.length && !upcoming.length)) return null;
  const today = data.window.from;
  const row = (e: CalendarEvent, late: boolean, i: number) => {
    const href = reviewDayHref(e);
    const text = privateDisplay(hide, e.title);
    return <li key={`${e.kind}-${e.ref ?? ""}-${e.date}-${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-body">
      <span className={late ? "num w-24 shrink-0 text-caption text-warn" : "num w-24 shrink-0 text-caption text-3"}>{e.date.slice(5)} {late ? "已过" : dayLabel(e.date, today).rel}</span>
      <span className="w-14 shrink-0 text-micro text-3">{badgeOf(e)}</span>
      <span className="min-w-0 flex-1">{e.symbol && <span className="mr-1.5 font-medium">{e.name || e.symbol}</span>}{href ? <Link className="link" to={href}>{text}</Link> : text}</span>
    </li>;
  };
  return <section aria-label="我的复核日" className="panel mb-4 px-4 py-3">
    <h2 className="mb-1 text-body font-semibold text-1">我的复核日<span className="num ml-2 font-normal text-3">{overdue.length + upcoming.length}</span></h2>
    <ul className="divide-y divide-line">
      {overdue.map((e, i) => row(e, true, i))}
      {upcoming.map((e, i) => row(e, false, i))}
    </ul>
  </section>;
}
