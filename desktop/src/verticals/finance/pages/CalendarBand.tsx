import { dayLabel, GROUP_LABEL, groupOf, type CalendarEvent, type CalendarResult, type EventGroup } from "@/lib/calendar";
import "./calendarBand.css";

type Day = { date: string; items: CalendarEvent[] };
type Props = {
  window: CalendarResult["window"]; groups: EventGroup[]; days: Day[];
  selected: string; onSelect: (date: string) => void; gaps: number;
};

/** 按北京时间的日期边界排格，周末也有公告。服务端窗口含首尾两日。 */
export function CalendarBand({ window: range, groups, days, selected, onSelect, gaps }: Props) {
  const start = Date.parse(range.from + "T00:00:00Z");
  const stop = Date.parse(range.to + "T00:00:00Z");
  if (!Number.isFinite(start) || !Number.isFinite(stop) || stop < start) return null;
  const byDay = new Map(days.map(d => [d.date, d.items]));
  const dates = Array.from({ length: Math.min(91, 1 + Math.round((stop - start) / 86400000)) }, (_, i) =>
    new Date(start + i * 86400000).toISOString().slice(0, 10));
  const peak = Math.max(1, ...days.map(d => d.items.length));
  const total = days.reduce((n, d) => n + d.items.length, 0);
  const title = selected ? dayLabel(selected, range.from).main : "全部日期";
  return <section className="cal-band" aria-label="事件分布">
    <header>
      <span><strong>{title}</strong> <span className="num">{selected ? byDay.get(selected)?.length : total} 条</span></span>
      <span className="cal-meta">{selected
        ? <button onClick={() => onSelect("")} type="button">恢复全部日期</button>
        : <>{days.length} 天有记录 · 选日期看明细</>}</span>
    </header>
    <div className="cal-days" data-range={range.days}>
      {dates.map(date => {
        const events = byDay.get(date) ?? [];
        const counts = groups.map(g => ({ g, n: events.filter(e => groupOf(e) === g).length })).filter(x => x.n > 0);
        const detail = counts.map(x => GROUP_LABEL[x.g] + " " + x.n).join(" / ");
        const label = dayLabel(date, range.from);
        const first = date.endsWith("-01") || date === range.from;
        const text = label.main + " · " + (detail || "暂无记录");
        return <button key={date} type="button" aria-pressed={selected === date} disabled={!events.length} data-first={first || undefined}
          title={text} aria-label={text} onClick={() => onSelect(selected === date ? "" : date)}>
          <span className="cal-total num">{events.length || "·"}</span>
          <span className="cal-bar" aria-hidden="true">
            {counts.map(({ n, g }) => <span key={g} data-event={g} style={{ height: `${n * 100 / peak}%` }} />)}
          </span>
          <span className="cal-day num">{first ? date.slice(5, 7) + "/" : ""}{date.slice(-2)}</span>
        </button>;
      })}
    </div>
    {gaps > 0 && <p className="text-caption text-warn">{gaps} 处资料缺失，分布仅统计已取得的事件。</p>}
  </section>;
}
