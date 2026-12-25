/**
 * 题材轮动矩阵（题材页左栏、题材看板的轮动格）：近 5 / 10 个交易日，每条题材线每天几只涨停，龙头是谁、连续了几天、是新出现还是回流。
 * 版式借鉴 GitHub 上几个短线看板的「题材热度矩阵」（只借展示思路，没有搬代码）；题材线怎么并见 orchestrator 的 theme_lines.ts。
 * 🔴 某天没取到画成「—」，不画成 0：那天可能这条线照样有涨停。
 */
import "./themeRotationRail.css";
import { ChevronDown, ChevronRight, SlidersHorizontal } from "lucide-react";
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { phaseOf } from "@/components/ReviewSentimentRhythm";
import { cn } from "@/lib/utils";
import { DataState } from "@/components/ui/DataState";
import { MenuButton, type MenuEntry } from "@/components/ui/OverflowMenu";
import { SearchInput } from "@/components/ui/SearchInput";
import { Tabs } from "@/components/ui/Tabs";
import type { Panel } from "./api";
import { errorSummary, needsDetail } from "./errorSummary";
import { columnLeaders, heatAlpha, heatInk, heatLevel } from "./rotationHeat";
import { finite, safeArray } from "./format";
import type { RotationDay } from "./types";
import { isFading, type LineHit, type LineRow } from "../../../../../orchestrator/src/finance/shortline/theme_lines.ts";
import { WAITING, type LineMatrix } from "./themeMatrix";
import { leadNote, rowNote, shortStatus } from "./themeReadings";
import { isImeComposing } from "../../../core/lib/hotkeys";

const mmdd = (d: string) => d.slice(5);

export interface ThemeCell { date: string; tag: string }
interface MatrixSelection { selected?: {date: string; tag?: string} | null; onSelect?: (cell: ThemeCell) => void }
interface MatrixContext {
  scores?: Record<string,number|null>;
  expectation?: (tag:string,date:string,id?:string)=>string|undefined;
  managedOutlook?: { name:string; id?:string };
  /** 搜题材名、股票名或代码（theme_lines 的 search） */
  search?: (text: string) => LineHit[];
}
type Metric = "count" | "rank" | "height";
type Order = "today" | "active" | "top3";
const ORDERS: [Order, string][] = [["today", "当日涨停只数"], ["active", "窗口内有涨停的天数"], ["top3", "进当日前三的天数"]];

function OutlookRow({ tag, id, dates, expectation, stats }: {tag:string; id?:string; dates:string[]; stats: boolean; expectation: NonNullable<MatrixContext["expectation"]>}) {
  return <tr className="border-b border-border/50 bg-muted/20 text-xs">
    <th scope="row" className="sticky left-0 bg-card px-1 py-2 text-left font-normal text-muted-foreground">{id ? tag+" · " : ""}次日预期</th>
    {dates.map(d=><td key={d} className="max-w-36 break-words px-1 py-1">{expectation(tag,d,id) || "—"}</td>)}{stats && <td colSpan={4}/>}
  </tr>;
}

/**
 * 一格：色块深浅 = 涨停只数（rotationHeat 5 档），不画边框；排名放悬停提示里；
 * 只有当日（窗口最后一天）只数最多的格子描一圈。
 */
function Cell({ v, rank, max, height, metric, heatmap, cell, selected, onSelect, top }: MatrixSelection & { v: number | null; rank: number | null; height:number|null; metric:Metric; heatmap:boolean; max: number; cell: ThemeCell; top?: boolean }) {
  if (v == null) return <td className="heat-cell heat-gap" title="这天没取到或说不准，按缺数处理（不是 0）">—</td>;
  if (v === 0) return <td className="heat-cell heat-gap">·</td>;
  const level = heatmap ? heatLevel(v, max) : 0;
  const active = selected?.date === cell.date && selected?.tag === cell.tag;
  const contents = metric === "height" ? (height == null ? "—" : height + "板") : metric === "rank" ? (rank == null ? "—" : String(rank)) : v;
  const hint = `${cell.date.slice(5)} ${cell.tag}：涨停 ${v} 只${rank != null ? ` · 当日第 ${rank} 名` : ""}${height != null ? ` · 最高 ${height} 板` : ""}`;
  const classes = cn("heat-block num", level && heatInk(level) === "light" ? "text-white" : heatmap ? "text-1" : "text-up",
    rank != null && rank <= 3 && "font-semibold", top && "heat-top", active && "heat-active");
  // 热力：只用涨色的透明度分 5 档，只数越多越深
  const style = level ? { backgroundColor: `hsl(var(--up) / ${heatAlpha(level)})` } : undefined;
  return (
    <td className="heat-cell">
      {onSelect && cell.date ? <button type="button" className={classes} style={style} data-date={cell.date} aria-pressed={active}
        aria-label={`${cell.date} ${cell.tag}，${v} 只涨停，查看样本`} title={hint} onClick={() => onSelect(cell)}>{contents}</button>
        : <span className={classes} style={style} title={hint}>{contents}</span>}
    </td>
  );
}

/** 名字下面那行小字里状态的样子：退下的绿、回流和新出现的提醒色；一直在的灰（heat-run：窄的地方不写，五个格子已经看得出来） */
function statusTone(t: LineRow): string {
  if (!t.today) return "text-down heat-run";
  return t.status.includes("回流") || t.status.includes("首次") ? "text-warn" : "heat-run";
}

function Row({ t, note, max, dates, metric, stats, leaders, ...selection }: MatrixSelection & { t: LineRow; note?: string; max: number; dates: string[]; metric: Metric; heatmap: boolean; stats: boolean; leaders?: Set<string> }) {
  const series = safeArray<number | null>(t.series), ranks = safeArray<number | null>(t.ranks);
  const { selected, onSelect } = selection;
  const preferred = selected?.date ?? dates.at(-1);
  const current = selected?.tag === t.tag;
  const gone = note == null && (!t.today || isFading(t));
  const lead = note ?? (gone ? `昨天 ${t.prev ?? "—"} 只` : leadNote(t));
  // 窄的地方不写这一段：退下的看分组标题和格子就知道，连着几天的看左边几格
  const rest = gone ? `，今天${t.today ? `只剩 ${t.today} 只` : "没有"}` : note == null ? `${lead && " · "}${shortStatus(t.status)}` : "";
  return (
    <tr data-topic={t.tag} className={cn("heat-row", current && "heat-row-current")}>
      <th scope="row" className="heat-name sticky left-0 z-10 text-left font-normal">
        {onSelect && preferred ? <button type="button" data-topic-name="" data-review-day={preferred} className="heat-topic" aria-pressed={current}
          aria-label={`查看题材 ${t.tag}（${preferred}）`} title={t.tag} onClick={() => onSelect({date:preferred,tag:t.tag})}>{t.tag}</button> : <span className="heat-topic">{t.tag}</span>}
        {(lead || rest) && <small className="heat-note num" title={lead + rest}>{lead}{rest && <span className={statusTone(t)}>{rest}</span>}</small>}
      </th>
      {series.map((v, i) => <Cell key={i} v={finite(v)} rank={finite(ranks[i])} height={finite(t.highest?.[i])} metric={metric} max={max} cell={{date: dates[i] ?? "", tag: t.tag}}
        top={i === series.length - 1 && !!leaders?.has(t.tag)} {...selection} />)}
      {stats && <><td className="whitespace-nowrap px-2 text-caption text-2">{t.today ? shortStatus(t.status) : "今天没有"}</td>
        <td className="px-2 text-center text-caption num text-3">{t.active_days}</td>
        <td className="px-2 text-center text-caption num text-3">{t.top3_days}</td>
        <td className="max-w-56 truncate px-2 text-caption text-3" title={safeArray<string>(t.members).join("、")}>{safeArray<string>(t.members).join("、") || "—"}</td></>}
    </tr>
  );
}

function navigateMatrix(event: KeyboardEvent<HTMLTableElement>) {
  const source = event.target;
  if (!(source instanceof HTMLButtonElement) || isImeComposing(event) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const row = source.closest<HTMLTableRowElement>("tr[data-topic]");
  if (!row || !["ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  const table = event.currentTarget;
  const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tr[data-topic]"));
  let next: HTMLButtonElement | null | undefined;
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const nextRow = rows[rows.indexOf(row) + (event.key === "ArrowDown" ? 1 : -1)];
    if (nextRow) {
      next = Array.from(nextRow.querySelectorAll<HTMLButtonElement>("button[data-date]")).find(b => b.dataset.date === source.dataset.date)
        ?? nextRow.querySelector<HTMLButtonElement>("button[data-topic-name]");
    }
  } else {
    const date = source.dataset.date ?? source.dataset.reviewDay;
    if (!date) return;
    const cells = Array.from(row.querySelectorAll<HTMLButtonElement>("button[data-date]"));
    next = event.key === "ArrowRight"
      ? cells.find(cell => (cell.dataset.date ?? "") > date)
      : cells.reverse().find(cell => (cell.dataset.date ?? "") < date);
  }
  if (!next) return;
  next.focus({ preventScroll: true });
  next.click();
  // Keep focus visible within the matrix without moving the surrounding workspace.
  const scroller = table.parentElement;
  if (!scroller) return;
  const rect = next.getBoundingClientRect(), view = scroller.getBoundingClientRect();
  const top = view.top + (table.tHead?.offsetHeight ?? 0);
  if (rect.top < top) scroller.scrollTop += rect.top - top;
  else if (rect.bottom > view.bottom) scroller.scrollTop += rect.bottom - view.bottom;
  if (next.hasAttribute("data-date")) {
    const left = view.left + (row.cells[0]?.offsetWidth ?? 0);
    if (rect.left < left) scroller.scrollLeft += rect.left - left;
    else if (rect.right > view.right) scroller.scrollLeft += rect.right - view.right;
  }
}

/** 分四组：今天成气候的、昨天成片今天退下来的（退得多的在前）、公司自己的事、零星一只的 */
export function matrixGroups(rows: readonly LineRow[], order: Order = "today") {
  const sorted = order === "today" ? [...rows]
    : [...rows].sort((a, b) => order === "active" ? b.active_days - a.active_days || b.today - a.today : b.top3_days - a.top3_days || b.today - a.today);
  const real = sorted.filter(r => !r.minor && !r.event), gone = real.filter(r => !r.today || isFading(r));
  if (order === "today") gone.sort((a, b) => (b.prev ?? 0) - (a.prev ?? 0));
  return { active: real.filter(r => r.today > 0 && !isFading(r)), gone, events: sorted.filter(r => !r.minor && r.event), minor: sorted.filter(r => r.minor && r.today > 0) };
}

function MatrixView({ r, search, scores, expectation, managedOutlook, ...selection }: MatrixSelection & MatrixContext & { r: LineMatrix }) {
  const [filter,setFilter]=useState("");
  const query = useDeferredValue(filter.trim());
  const [order,setOrder]=useState<Order>("today");
  const [metric,setMetric]=useState<Metric>("count");
  const [heatmap, setHeatmap] = useState(true);
  const [showMarket,setShowMarket]=useState(true);
  const [showOutlook,setShowOutlook]=useState(false);
  const [stats, setStats] = useState(false);
  const [open, setOpen] = useState(false);
  const rot = r.rotation;
  const scroll = useRef<HTMLDivElement>(null);
  const latest = rot.dates?.at(-1);
  const dayCount = rot.dates?.length;
  const rows = useMemo(() => safeArray<LineRow>(rot.themes), [rot.themes]);
  const groups = useMemo(() => matrixGroups(rows, order), [rows, order]);
  const hits = useMemo(() => query && search ? search(query) : null, [query, search]);
  const picked = selection.selected?.tag;
  // 选中的正好是收起来的那一条：展开，不然左栏里看不到自己选了谁
  const showMinor = open || groups.minor.some(t => t.tag === picked);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!latest || !element) return;
    const chosen = element.querySelector<HTMLElement>('button[data-date][aria-pressed="true"]');
    if (!chosen) { element.scrollLeft = element.scrollWidth; return; }
    const rect = chosen.getBoundingClientRect(), view = element.getBoundingClientRect();
    const left = view.left + (chosen.closest("tr")?.cells[0]?.offsetWidth ?? 0);
    const top = view.top + (chosen.closest("table")?.tHead?.offsetHeight ?? 0);
    if(rect.left < left) element.scrollLeft += rect.left-left;
    else if(rect.right > view.right) element.scrollLeft += rect.right-view.right;
    if(rect.top < top) element.scrollTop += rect.top-top;
    else if(rect.bottom > view.bottom) element.scrollTop += rect.bottom-view.bottom;
  }, [latest, dayCount, picked, selection.selected?.date]);
  if (!rot.available) return <p className="p-3 text-body text-3">题材轮动没算出来：{rot.reason || "原因不明"}</p>;
  const dates = safeArray<string>(rot.dates), days = safeArray<RotationDay>(rot.days);
  const shown = hits ? hits.map(h => h.row) : rows;
  const max = Math.max(1, ...shown.flatMap(t => t.series.map(v => finite(v) ?? 0)));
  const leaders = columnLeaders(groups.active.map(t => ({ tag: t.tag, values: t.series })), dates.length - 1);
  const partial = safeArray<string>(rot.partial_days);
  // 还在取的和真没取到的分开写：前者过一会儿自己补上，后者要点刷新
  const waiting = days.filter(d => !d.available && d.reason === WAITING).length;
  const missing = days.filter(d => !d.available && d.reason !== WAITING).map(d => d.date);
  const cols = dates.length + (stats ? 5 : 1);
  const line = (t: LineRow, note?: string) => [
    <Row key={t.tag} t={t} note={note} max={max} dates={dates} metric={metric} heatmap={heatmap} stats={stats} leaders={leaders} {...selection} />,
    showOutlook && expectation && <OutlookRow key={"outlook:"+t.tag} tag={t.tag} dates={dates} expectation={expectation} stats={stats}/>];
  const heading = (text: ReactNode) => <tr><td colSpan={cols} className="heat-group"><span>{text}</span></td></tr>;
  const options: MenuEntry[] = [
    { type: "label", key: "order", label: "排序" },
    ...ORDERS.map(([key, label]) => ({ type: "radio" as const, key, label, checked: order === key, keepOpen: true, onSelect: () => setOrder(key) })),
    { type: "separator", key: "sep" }, { type: "label", key: "show", label: "显示" },
    { type: "check", key: "heat", label: "热度底色", checked: heatmap, keepOpen: true, onSelect: () => setHeatmap(!heatmap) },
    ...(scores ? [{ type: "check" as const, key: "market", label: "市场阶段", checked: showMarket, keepOpen: true, onSelect: () => setShowMarket(!showMarket) }] : []),
    ...(expectation ? [{ type: "check" as const, key: "outlook", label: "历史预期", checked: showOutlook, keepOpen: true, onSelect: () => setShowOutlook(!showOutlook) }] : []),
    { type: "check", key: "stats", label: "展开统计列", checked: stats, keepOpen: true, onSelect: () => setStats(!stats) },
  ];
  return (
    <div className="theme-rotation-rail flex min-h-0 flex-1 flex-col">
      <div className="heat-tools">
        {search && <SearchInput size="sm" label="搜索题材或股票" placeholder="搜题材、股票名或代码" value={filter} onChange={setFilter} className="min-w-0 flex-1" />}
        <Tabs variant="segment" size="sm" label="矩阵读数" value={metric} onChange={setMetric}
          options={[{ key: "count", label: "只数" }, { key: "rank", label: "排名" }, { key: "height", label: "最高板" }]} />
        <MenuButton label="显示选项" icon={<SlidersHorizontal />} items={options} />
      </div>
      {(waiting > 0 || missing.length > 0 || partial.length > 0) && <p role="status" className="heat-warn">
        {waiting > 0 && `还有 ${waiting} 天的名单在取，取到了会自己补上。`}
        {missing.length > 0 && `${missing.map(mmdd).join("、")} 没取到，那几列画「—」，不是 0。`}
        {partial.length > 0 && `${partial.map(mmdd).join("、")} 有涨停股缺原因，只数是下限。`}
      </p>}
      <div ref={scroll} className="theme-matrix-scroll min-h-0 flex-1 overflow-auto">
        <table aria-label="题材与交易日矩阵" data-compact={!stats || undefined} data-long={dates.length > 5 || undefined} onKeyDown={navigateMatrix} className="heat-table w-full text-body">
          <thead className="sticky top-0 z-20 bg-panel">
            <tr className="text-left text-micro text-3">
              <th scope="col" className="sticky left-0 z-10 whitespace-nowrap bg-panel font-medium">题材<span className="block text-micro font-normal text-3">全市场涨停</span></th>
              {dates.map((d, i) => {
                const day = days[i], now = selection.selected?.date === d;
                return (
                  <th key={d} scope="col" aria-current={now ? "date" : undefined} className={cn("whitespace-nowrap px-1 py-1.5 text-center font-medium num", now && "heat-day-current")} title={day && !day.available ? day.reason : undefined}>
                    {mmdd(d)}
                    <span className="block text-micro font-normal text-3">{day?.available ? `${day.limit_up ?? "—"}` : day?.reason === WAITING ? WAITING : "没取到"}</span>
                    {day?.available && !!day.unknown && <span className="block text-micro font-normal text-warn">缺原因 {day.unknown}</span>}
                  </th>
                );
              })}
              {stats && <><th className="px-2 font-medium">状态</th>
              <th className="px-2 text-center font-medium">有涨停天数</th>
              <th className="px-2 text-center font-medium">进前三天数</th>
              <th className="px-2 font-medium">今天板数最高的</th></>}
            </tr>
            {showMarket && scores && <tr className="text-caption">
              <th scope="row" className="sticky left-0 z-10 bg-panel text-left font-normal text-3">市场阶段</th>
              {dates.map(d => {
                const score = scores[d];
                const phase = score == null ? null : phaseOf(score);
                return <td key={d} className="whitespace-nowrap px-1 py-1 text-center" title={phase ? `短线王情绪节奏 · ${score} 分` : "市场情绪未取得"}>
                  <span className={cn(phase==="升温" ? "text-up" : phase==="退潮" ? "text-down" : phase==="震荡" ? "text-2" : "text-3")}>{phase ?? "—"}</span>
                  {score != null && <small className="sr-only">{score} 分</small>}
                </td>;
              })}{stats && <td colSpan={4} className="px-2 text-caption text-3">短线王情绪节奏</td>}
            </tr>}
          </thead>
          <tbody>
            {showOutlook && expectation && managedOutlook && <OutlookRow tag={managedOutlook.name} id={managedOutlook.id} dates={dates} expectation={expectation} stats={stats}/>}
            {hits ? hits.length
              ? hits.flatMap(h => line(h.row, [h.hit, h.of ? `在「${h.of}」里` : "", h.hit || h.of ? "" : rowNote(h.row) || "今天没有"].filter(Boolean).join(" · ")))
              : <tr><td colSpan={cols} className="py-3 text-center text-3">这 {dates.length} 天的涨停股里没有匹配的题材或股票</td></tr>
            : <>
              {!groups.active.length && <tr><td colSpan={cols} className="py-3 text-center text-3">今天没有 2 只以上的题材</td></tr>}
              {groups.active.flatMap(t => line(t))}
              {groups.gone.length > 0 && heading("昨天有 2 只以上，今天没了或只剩 1 只")}
              {groups.gone.flatMap(t => line(t))}
              {groups.events.length > 0 && heading("公司自己的事和属性，不算方向")}
              {groups.events.flatMap(t => line(t))}
              {groups.minor.length > 0 && heading(<button type="button" aria-expanded={showMinor} onClick={() => setOpen(!showMinor)}>
                {showMinor ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}只有 1 只的 {groups.minor.length} 条</button>)}
              {showMinor && groups.minor.flatMap(t => line(t))}
            </>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 题材轮动这一块（还在取 / 没取到 / 取到了） */
export function ThemeRotationSection({ p, onRetry, ...rest }: MatrixSelection & MatrixContext & { p: Panel<LineMatrix>; onRetry?: () => void }) {
  const raw = p.state === "done" && !p.result ? p.why || "原因不明" : "";
  const summary = errorSummary(raw);
  return <section aria-label="题材轮动矩阵" className="flex min-h-0 min-w-0 flex-1 flex-col p-2">
    {p.state === "loading" ? <DataState loading skeleton="table" rows={8} source="题材轮动" />
      : p.result ? <MatrixView r={p.result} {...rest} />
      : <div>
        <DataState error={summary} errorTitle="题材轮动没取到" onRetry={onRetry} />
        <p className="pl-5 text-caption text-3">不代表没有。</p>
        {needsDetail(raw, summary) && <details className="mt-1 pl-5 text-caption text-3"><summary className="cursor-pointer">详情</summary><p className="mt-1 break-all font-mono text-micro">{raw}</p></details>}
      </div>}
  </section>;
}
