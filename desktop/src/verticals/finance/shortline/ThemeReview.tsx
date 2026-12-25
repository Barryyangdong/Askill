import { CohortButton } from "@/shortline/CohortReview";
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ThemeExpectations } from "./ThemeDayContext";
import { DataState } from "@/components/ui/DataState";
import { SearchInput } from "@/components/ui/SearchInput";
import { Tabs } from "@/components/ui/Tabs";
import { useRevealRows } from "@/components/ui/useRevealRows";
import { InfoTip } from "../review/blocks/InfoTip";
import "../review/review.css";
import { THEME_PRICE_LIMIT, ThemePriceChart, useThemePrices } from "./ThemePriceChart";
import { Num } from "@/components/ui/Num";
import { ThemeNews, hasThemeNews } from "./ThemeNews";
import { hhmm } from "./format";
import { cn } from "@/lib/utils";
import { JourneyLink } from "@/components/JourneyLink";
import { ThemeRotationSection, type ThemeCell } from "./ThemeRotationPanel";
import { ROTATION_CALIBER } from "./themeMatrix";
import type { ViewTabProps } from "./WeeklyTab";
import type { FeedLayout } from "./customize/feedLayout";
import { openStock, useStockDrawer, type StockMeta } from "@/lib/stockDrawer";
import { queryClient } from "@/lib/query/client";
import { coolStock, warmStock } from "@/lib/stockCharts";
import { isImeComposing, useHotkey } from "../../../core/lib/hotkeys";
import { detailData, useThemeDesk, type DetailProps, type HistoryMembers, type MemberSample, type ThemeCatalogEntry } from "./themeDeskData";
import { LazyMount } from "../review/feed/LazyMount";
import { THEME_CHAPTERS, type ThemeChapterId } from "./themeBoard";
import { landscapeReadout, rowNote, shortStatus, themeChapterReadout, type ThemeChapterInput, type ThemeReadout } from "./themeReadings";
import type { LineBook, LineHit } from "../../../../../orchestrator/src/finance/shortline/theme_lines.ts";
import { DriversList, LandscapeBand, ThemeReadingsBand, ThemeTiers } from "./themeBoardPanels";
import { ThemeChapter, ThemeFeedNav, useChapterSpy, type ChapterState } from "./ThemeFeed";
import "./themeReviewDesk.css";
import "./themeBoard.css";

export type { ThemeCatalogEntry } from "./themeDeskData";

type MemberMetric = "height" | "seal" | "opens" | "fund" | "amount" | "cap" | "close" | "change" | "return10" | "return20";
interface MemberColumn { key: MemberMetric; title: string; hint?: string }
/** 当天的涨停样本：都涨停了，收盘价和涨跌幅说明不了什么，看的是封得早不早、封得牢不牢、量有多大 */
const DAY_COLUMNS: MemberColumn[] = [
  { key: "height", title: "板位" }, { key: "seal", title: "首封", hint: "第一次封板的时间" }, { key: "opens", title: "开板", hint: "封板以后打开过几次" },
  { key: "fund", title: "封单", hint: "收盘时封在涨停价上的买单金额" }, { key: "amount", title: "成交额" }, { key: "cap", title: "流通值", hint: "流通市值" },
  { key: "return10", title: "10日" }, { key: "return20", title: "20日" },
];
/** 自管题材、标准行业、历史活跃股：名单里不都是涨停的，看涨跌幅 */
const LIST_COLUMNS: MemberColumn[] = [
  { key: "height", title: "板位" }, { key: "seal", title: "首封" }, { key: "close", title: "收盘" }, { key: "change", title: "涨跌幅" },
  { key: "return10", title: "10日" }, { key: "return20", title: "20日" },
];
/** 首封「093000」→ 930，用来排序 */
const sealOrder = (t?: string | null) => { const v = Number(String(t ?? "").replace(/\D/g, "").slice(0, 4)); return Number.isFinite(v) && v > 0 ? v : null; };
const SAMPLE_VALUE: Partial<Record<MemberMetric, (s: MemberSample) => number | null | undefined>> = {
  height: s => s.boards, seal: s => sealOrder(s.first_seal), opens: s => s.broken_times, fund: s => s.seal_fund, amount: s => s.amount, cap: s => s.float_cap,
};
const layerName = (boards: number) => boards > 1 ? `${boards} 板` : "首板";

export function ThemeMembers(props: DetailProps & { history?: HistoryMembers }) {
  const { cell, themes, ladder, reviewDay, managed, tags, history } = props;
  const {byCode,reasons,members,all:todayMembers} = useMemo(() => detailData(props), [cell.tag,cell.date,themes,ladder,managed,tags]);
  const historicalByCode = new Map(history?.members.map(stock => [stock.code, stock]));
  const all = history ? history.members : todayMembers;
  const [focus, setFocus] = useState("");
  const [filter, setFilter] = useState("");
  const listed = Boolean(managed || history);
  const columns = listed ? LIST_COLUMNS : DAY_COLUMNS;
  // 当天的样本从高板往下排；自管名单按涨跌幅；历史活跃股按最近一次涨停（名单自己的顺序），点列标题再换
  const [sort, setSort] = useState<{key: MemberMetric; ascending: boolean} | null>(history ? null : {key: managed ? "change" : "height", ascending: false});
  const roles = new Map(managed?.members.map(stock => [stock.code, stock.role]));
  const isCore = (code: string) => roles.get(code) === "龙头" || roles.get(code) === "领涨";
  const filtered = all.filter(s => (s.code + (s.name ?? "")).includes(filter.trim()));
  const grouped = !!managed && filtered.some(s => isCore(s.code));
  // 按整张表取一次，筛选时不再重取；超过一次能取的只数才按筛出来的取
  const quote = useThemePrices(cell.date, all.length > THEME_PRICE_LIMIT ? filtered : all);
  const valueFor = (code: string, key: MemberMetric) => {
    const own = SAMPLE_VALUE[key], sample = byCode.get(code);
    return own ? sample && own(sample) : quote.byCode[code]?.[key as "close" | "change" | "return10" | "return20"];
  };
  const sorted = [...filtered].sort((a, b) => {
    if (grouped && isCore(a.code) !== isCore(b.code)) return Number(isCore(b.code)) - Number(isCore(a.code));
    if (!sort || (quote.loading && !SAMPLE_VALUE[sort.key])) return 0;
    const x = valueFor(a.code, sort.key), y = valueFor(b.code, sort.key);
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return sort.ascending ? x - y : y - x;
  });
  // 按板位从高到低看的时候分层写标题；换了别的排法就不分
  const layered = !listed && sort?.key === "height" && !sort.ascending;
  const layerOf = (code: string) => Math.max(1, byCode.get(code)?.boards ?? 1);
  const { limit, tail } = useRevealRows(sorted.length);
  const highest = members[0]?.boards ?? 0;
  // 三只以上才标：一两只的线，谁都是「最早」「最大」
  const best = (value: (s: MemberSample) => number | null | undefined, low = false) => {
    if (members.length < 3) return undefined;
    const known = members.flatMap(s => { const v = value(s); return v == null ? [] : [{ code: s.code, v }]; }).sort((a, b) => low ? a.v - b.v : b.v - a.v);
    return known.length > 1 && known[0]!.v === known[1]!.v ? undefined : known[0]?.code;
  };
  const marks = [[best(s => sealOrder(s.first_seal), true), "最早封板"], [best(s => s.amount), "成交最大"]] as const;
  const loading = ladder.state === "loading";
  const error = ladder.state === "done" ? ladder.why : "";
  const tableRef = useRef<HTMLTableElement>(null);
  const activeIndex = sorted.findIndex(s => s.code === focus);

  function memberButton(code: string) {
    return tableRef.current?.querySelector<HTMLButtonElement>(`[data-member="${code}"]`);
  }

  // 点一只票 = 打开右侧个股抽屉（分时、日 K 在抽屉里），表格不展开一行把下面的票挤下去
  // journey：抽屉的「完整页面」带着样本日去个股页，并能返回这个题材、这个样本日
  const metaOf = (code: string, name?: string | null): StockMeta => ({ name: name || code, boards: byCode.get(code)?.boards, reason: reasons.get(code) ?? null, themes: [cell.tag], date: cell.date,
    journey: { date: reviewDay, theme: cell.tag, sampleDate: cell.date, themeId: managed?.id } });

  function showAdjacent(index: number) {
    const stock = sorted[index];
    if (!stock) return;
    setFocus(stock.code);
    memberButton(stock.code)?.focus({ preventScroll: true });
    // 抽屉开着时跟着换；关着就不重新打开
    useStockDrawer.getState().follow(stock.code, metaOf(stock.code, stock.name));
  }

  useLayoutEffect(() => {
    if (!focus) return;
    const table = tableRef.current;
    const row = table?.querySelector(`[data-member="${focus}"]`)?.closest("tr");
    if (!table || !row) return;
    // 滚动的是谁：题材页里是详情整栏（表格不单独滚），看板格里是表格外面那层
    const own = table.parentElement;
    const ownScrolls = own && own.scrollHeight > own.clientHeight + 1 && getComputedStyle(own).overflowY !== "visible";
    const scroller = ownScrolls ? own : row.closest<HTMLElement>(".theme-detail-scroll") ?? own;
    if (!scroller) return;
    const item = row.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    const top = Math.max(viewport.top, table.tHead?.getBoundingClientRect().bottom ?? viewport.top);
    if (item.top < top) scroller.scrollTop -= top - item.top;
    else if (item.bottom > viewport.bottom) scroller.scrollTop += Math.min(item.bottom - viewport.bottom, item.top - top);
  }, [focus, activeIndex]);

  if (!all.length) return <section className="theme-stock-pane" aria-label="所选交易日题材样本"><p role="status" className="tb-empty">{
    history?.loading || (!history && loading) ? "正在读取这天的涨停股…"
      : history ? "这几天没有归到这个题材的涨停股。" : error || (managed ? "名单里还没有股票。" : `${cell.date.slice(5)} 没有归到「${cell.tag}」的涨停股。点「历史活跃股」看这几天涨停过的。`)}</p></section>;

  const pending = (width: string) => <span className={cn("skeleton inline-block h-2.5 align-middle", width)} aria-label="读取中" />;
  const show = (key: MemberMetric, code: string): ReactNode => {
    const sample = byCode.get(code), price = quote.byCode[code], waiting = quote.loading && !price;
    if (key === "height") return <span className={cn("num", sample && sample.boards > 1 ? "font-semibold text-1" : "text-2", sample && sample.boards === highest && highest > 1 && "text-up")}>
      {sample?.label || (sample ? sample.boards + "板" : "—")}</span>;
    if (key === "seal") return <span className="num text-2">{hhmm(sample?.first_seal)}</span>;
    if (key === "opens") return <span className={cn("num", sample?.broken_times ? "text-1" : "text-3")}>{sample?.broken_times ?? "—"}</span>;
    if (key === "fund" || key === "amount" || key === "cap") {
      // 一列统一用「亿」，上下好比大小
      const v = sample ? SAMPLE_VALUE[key]!(sample) : null;
      return <Num value={v} scale="yi" digits={v != null && v < 1e8 ? 2 : 1} className="text-2" />;
    }
    if (waiting) return pending(key === "close" ? "w-9" : "w-11");
    return key === "close" ? <Num value={price?.close} /> : <Num value={price?.[key as "change" | "return10" | "return20"]} unit="%" digits={key === "change" ? 2 : 1} signed colorBy="sign" />;
  };
  return <section className="theme-stock-pane" aria-label="所选交易日题材样本">
    {history && <p role="status" className="theme-stock-note">{`看了 ${history.availableDays.length} 个交易日 · 涨停过的 ${all.length} 只`}{history.missingDays.length>0 && <span className="text-warn" title={history.missingDays.join("、")}>{history.missingDays.length} 天的涨停名单或原因不全，可能少列</span>}</p>}
    {!history && managed && <p className="theme-stock-note">{managed.id?.startsWith("source:标准行业分类|") ? "当日标准行业成分" : managed.id?.startsWith("source:") ? "当日来源名单" : "自管成分名单"} · {all.length} 只，当天涨停 {members.length} 只</p>}
    {all.length > 12 && <SearchInput size="sm" label="搜索题材内股票" placeholder="股票名称或代码" value={filter} className="theme-stock-search"
      onChange={value => { setFilter(value); setFocus(""); tableRef.current?.parentElement?.scrollTo({top: 0}); }} />}
    <div className="theme-stock-scroll">
      <table ref={tableRef} className="theme-member-table" data-list={listed || undefined}>
        <caption className="sr-only">点击股票行在右侧个股抽屉看分时和日 K，上下方向键切换。列标题可排序。</caption>
        <thead><tr>
          <th scope="col">股票</th>
          {columns.map(({key,title,hint}) => <th scope="col" key={key} data-col={key} title={hint}
            aria-sort={key === sort?.key ? (sort.ascending ? "ascending" : "descending") : undefined}>
            <button type="button" aria-label={"按" + title + "排序"} onClick={() => setSort(prev => ({key, ascending: key === prev?.key ? !prev.ascending : key === "seal"}))}>
              {title}{sort?.key === key && !(layered && key === "height") && <span aria-hidden="true">{sort.ascending ? "↑" : "↓"}</span>}
            </button>
          </th>)}
        </tr></thead>
        <tbody>{sorted.slice(0, limit).flatMap((stock, index) => {
          const role = roles.get(stock.code), historical = historicalByCode.get(stock.code);
          const current = focus === stock.code, label = stock.name || stock.code, before = sorted[index - 1];
          const layer = layered && (!before || layerOf(before.code) !== layerOf(stock.code)) ? layerOf(stock.code) : 0;
          return [
            grouped && (!before || isCore(stock.code) !== isCore(before.code)) &&
              <tr key={isCore(stock.code) ? "core" : "other"} className="theme-member-group"><th colSpan={columns.length + 1} scope="row">{isCore(stock.code) ? "核心股票" : "其他成分股"}</th></tr>,
            layer > 0 && <tr key={`layer-${layer}`} className="theme-member-group"><th colSpan={columns.length + 1} scope="row">{layerName(layer)} <span className="num">{sorted.filter(s => layerOf(s.code) === layer).length} 只</span></th></tr>,
            <tr key={stock.code} className={cn("theme-member-row", current && "theme-member-current")} onClick={() => {
              setFocus(stock.code);
              memberButton(stock.code)?.focus({ preventScroll: true });
              openStock(stock.code, metaOf(stock.code, label));
            }} onPointerEnter={() => warmStock(queryClient, stock.code)} onPointerLeave={coolStock}>
              <td>
                <span className="theme-member-name"><button type="button" aria-label={"打开" + label + "的个股抽屉"} aria-current={current ? "true" : undefined} data-member={stock.code} className="stock-name"
                  onKeyDown={e => {
                    if (isImeComposing(e) || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
                    e.preventDefault();
                    showAdjacent(index + (e.key === "ArrowDown" ? 1 : -1));
                  }}>{label}</button>
                  {role && <span className="theme-member-mark">{role}</span>}</span>
                <small className="num">{stock.code}{marks.map(([code, text]) => code === stock.code && <span key={text} className="text-2"> · {text}</span>)}{historical && <span title={`最近涨停 ${historical.lastHit}，这几天里 ${historical.hitDays} 天涨停`}> · {historical.lastHit.slice(5)} 涨停{historical.hitDays > 1 ? `，共 ${historical.hitDays} 天` : ""}</span>}</small>
              </td>
              {columns.map(({key}) => <td key={key} data-col={key}>{show(key, stock.code)}</td>)}
            </tr>,
          ];
        })}{tail(columns.length + 1)}</tbody>
      </table>
    </div>
    {!filtered.length && <p role="status" className="tb-empty">没有匹配的股票。</p>}
  </section>;
}

interface ThemeReviewProps extends ViewTabProps {
  panelLayout?: FeedLayout;
  longWindow?: boolean; onWindowChange?: (long:boolean)=>void;
  selectedTheme?: string; selectedThemeId?: string; selectedDate?: string;
  onActiveTheme?: (name:string,id:string|undefined,date:string)=>void;
  /** enter：手机上从列表点进详情 */
  onSelectTheme?: (name:string,id?:string,sampleDate?:string,enter?:boolean) => void;
  /** 这一条浏览历史是不是点进详情时加的；是的话退出详情就退这一条 */
  detailEntry?: boolean; onLeaveDetail?: () => void;
  onManageTheme?: (name:string,id?:string,sampleDate?:string) => void;
  managedThemes?: ThemeCatalogEntry[];
}

const PHONE = "(max-width: 720px)";
/** 几十行的矩阵：详情里滚动换章、右栏跟着画的时候它没变，不跟着重画 */
const Matrix = memo(ThemeRotationSection);
const isPhone = () => typeof window !== "undefined" && window.matchMedia?.(PHONE).matches;

export function ThemeReviewTab({ day, panelLayout, selectedTheme, selectedThemeId, selectedDate, onSelectTheme, detailEntry = false, onLeaveDetail, onManageTheme, onActiveTheme, managedThemes = [], longWindow=false, onWindowChange }: ThemeReviewProps) {
  const orderKey = panelLayout?.order.join(",") ?? "";
  const chapters = useMemo(() => {
    const visible = [...new Set(orderKey.split(","))].flatMap(id => THEME_CHAPTERS.find(c => c.id === id) ?? []);
    return visible.length ? visible : THEME_CHAPTERS;
  }, [orderKey]);
  const overview = panelLayout?.overview !== false;
  const [choice, setChoice] = useState<{reviewDay:string; cell:ThemeCell; id?:string}>();
  const desk_ = useThemeDesk({ day, longWindow, selectedTheme, selectedThemeId, selectedDate, managedThemes,
    local: choice?.reviewDay === day ? { cell: choice.cell, id: choice.id } : undefined });
  const { matrix, book, dates, identity, managed, name, date, busy, detailProps, detail, trend, status, notes, setNotes, scores, ladder, facts, follow, fresh, tags, within, marked, near, history, expectationOf } = desk_;
  const { all, reasons, members } = detail;
  useEffect(()=>{ if (name) onActiveTheme?.(name,identity,date); },[name,identity,date,onActiveTheme]);
  // 手机上逐层进入：先题材列表，点了再进详情
  type Pane = "topics" | "detail";
  const [pane,setPane] = useState<Pane>(selectedTheme ? "detail" : "topics");
  const [memberScope,setMemberScope] = useState<"day" | "history">("day");
  const showHistory = memberScope === "history" && !identity;
  const [directory,setDirectory] = useState(Boolean(selectedThemeId));
  // 目录有上百行：点开过才画，之后切回矩阵也留着（搜的词还在）
  const directorySeen = useRef(directory);
  if (directory) directorySeen.current = true;
  const desk = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const detailsScroll = useRef<HTMLDivElement>(null);
  const feedNav = useRef<HTMLElement>(null);
  const listTop = useRef(0);
  useEffect(() => {
    if (detailsScroll.current) detailsScroll.current.scrollTop = 0;
  },[identity,name,date,orderKey]);
  // 自管题材不在矩阵里，到目录里看得到自己选了谁
  useEffect(() => { if (identity) setDirectory(true); },[identity]);
  const select = (c:ThemeCell,id?:string) => {
    const fromRail = rail.current?.contains(document.activeElement);
    if (pane === "topics") listTop.current = desk.current?.closest("main")?.scrollTop ?? 0;
    setChoice({reviewDay:day, cell:c,id});
    setPane("detail");
    onSelectTheme?.(c.tag,id,c.date,pane === "topics" && isPhone());
    if (fromRail) requestAnimationFrame(() => {
      if (rail.current && !rail.current.getClientRects().length) detailsScroll.current?.focus({preventScroll:true});
    });
  };
  // 给矩阵的几样东西保持不变，它才认得出「没变」
  const live = useRef({ select, retry: desk_.retryRotation });
  live.current = { select, retry: desk_.retryRotation };
  const pickCell = useCallback((c: ThemeCell) => live.current.select(c), []);
  const retryMatrix = useCallback(() => live.current.retry(), []);
  const markedCell = useMemo(() => ({ date, tag: marked }), [date, marked]);
  const entered = useRef(detailEntry);
  useEffect(() => {
    if (entered.current !== detailEntry) setPane(detailEntry ? "detail" : "topics");
    entered.current = detailEntry;
  }, [detailEntry]);
  const leave = () => detailEntry && onLeaveDetail ? onLeaveDetail() : setPane("topics");
  // 手机上列表跟着整页滚：进详情从头看，返回时回到刚才点的那一行
  const shownPane = useRef(pane);
  useLayoutEffect(() => {
    if (shownPane.current === pane) return;
    shownPane.current = pane;
    const page = desk.current?.closest("main");
    if (page && isPhone()) page.scrollTop = pane === "topics" ? listTop.current : 0;
  }, [pane]);
  // J / K（或焦点不在表格里时的 ↑ / ↓）：在矩阵里切题材，右侧跟着换；矩阵里方向键仍按格子走。
  // 🔴 J / K 只在焦点落在题材页里（题材导航、详情）时生效：焦点在页面外（body、顶栏）时敲 jd、kdxf 是在用键盘精灵搜股票，
  //    返回 false 让全局快捷键表把键原样交给精灵。焦点在成分股表里时由表格自己的行导航先处理（defaultPrevented，这里不再动）。
  const currentName = useRef(marked);
  currentName.current = marked;
  const moveTopic = (step: number): boolean => {
    if (!step || !rail.current) return false;
    const list = Array.from(rail.current.querySelectorAll<HTMLTableRowElement>("tr[data-topic]"));
    if (!list.length || !list[0]!.getClientRects().length) return false;
    const at = list.findIndex(row => row.dataset.topic === currentName.current);
    const next = list[at < 0 ? 0 : Math.max(0, Math.min(list.length - 1, at + step))];
    const button = next?.querySelector<HTMLButtonElement>("button[data-topic-name]");
    if (!next || !button || next.dataset.topic === currentName.current) return true;
    button.click();
    next.scrollIntoView({ block: "nearest" });
    return true;
  };
  const moveRef = useRef(moveTopic);
  moveRef.current = moveTopic;
  const inDesk = (e: KeyboardEvent) => e.target instanceof HTMLElement && Boolean(desk.current?.contains(e.target)) && !e.target.closest("[role='dialog']");
  useHotkey("j", (e) => inDesk(e) && moveRef.current(1), { description: "下一个题材（焦点在题材页里）", group: "题材" });
  useHotkey("k", (e) => inDesk(e) && moveRef.current(-1), { description: "上一个题材（焦点在题材页里）", group: "题材" });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu'], table")) return;
      if (moveRef.current(event.key === "ArrowDown" ? 1 : -1)) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const dateOptions = dates.includes(date) ? dates : [...dates, date].sort();
  const selectedIndex = dateOptions.indexOf(date);
  const pending = busy ? <DataState loading skeleton="text" rows={4} className="p-3" /> : <DataState status="empty" emptyText="该交易日暂无题材样本。" className="p-3" />;

  // 读数：页头格局（不随所选题材变）+ 右栏每章一句话（规则在 themeReadings.ts）
  const landscape = useMemo(() => overview ? landscapeReadout(book?.rows, book?.days.at(-1)) : null, [overview, book]);
  const chapterInput: ThemeChapterInput = {
    facts, fresh, follow, members, reasons: members.filter(s => reasons.get(s.code)).length,
    expectation: expectationOf(name, date, identity) ?? null,
  };
  const readouts = Object.fromEntries(THEME_CHAPTERS.map(c => [c.id, themeChapterReadout(c.id, chapterInput)])) as Record<ThemeChapterId, ThemeReadout>;
  const navItems = Object.fromEntries(THEME_CHAPTERS.map(c => [c.id, {
    short: readouts[c.id].short,
    state: (c.id === "news" || c.id === "outlook" ? "ready" : ladder.state === "loading" ? "loading" : readouts[c.id].sentence ? "ready" : "missing") as ChapterState,
  }])) as Record<ThemeChapterId, { short: string; state: ChapterState }>;
  const spy = useChapterSpy(detailsScroll, feedNav, `${identity ?? name}:${date}:${orderKey}`, chapters);
  const pickLead = (tag: string) => select({ tag, date: day });
  const pickBranch = (tag: string) => select({ tag, date });
  const pickDay = (d: string) => select({ tag: name, date: d }, identity);
  const searchLines = useCallback((text: string) => book?.search(text) ?? [], [book]);
  // 几个标签并成的线，次日跟踪按标签认名单（后端从定稿天梯里核对）；单个标签的照旧按题材名
  const merged = !identity && tags && (tags.length > 1 || tags[0] !== name) ? tags : undefined;
  const sample = members.map(({code,name:label,boards})=>({code,name:label,boards}));

  const content: Record<ThemeChapterId, () => ReactNode> = {
    trend: () => <>
      <ThemeReadingsBand desk={desk_} />
      <ThemeTiers key={`${identity ?? name}:${date}`} desk={desk_} onPick={pickBranch} onAll={() => spy.jump("members")} />
      {managed?.description && <p className="px-3 pb-2 pt-2 text-body text-2">{managed.description}</p>}
      {managed && <div className="flex flex-wrap gap-1 px-3 py-2" role="group" aria-label="题材历史涨停与板高">{dates.map((d,i) =>
        <button key={d} aria-pressed={d===date} onClick={() => pickDay(d)}
          className="rounded px-2 py-1 text-left text-caption text-2 hover:bg-layer aria-pressed:bg-selected aria-pressed:text-1">
          <time className="num">{d.slice(5)}</time><span className="num block">{trend?.series[i] ?? "—"} 只 · {trend?.highest[i] ?? "—"} 板</span>
        </button>)}</div>}
      {(all.length > 0 || ladder.state === "loading") && <ThemePriceChart day={date} name={identity ? name : "当天涨停股"} members={all} compact/>}
    </>,
    members: () => <div className="theme-desk-members">
      <ThemeMembers key={`${date}:${identity ?? name}:${showHistory}`} {...detailProps} history={showHistory ? history : undefined}/>
    </div>,
    drivers: () => <DriversList key={`${date}:${identity ?? name}`} desk={desk_} />,
    news: () => <LazyMount root=".theme-detail-scroll" minHeight={160} margin={240} eager={hasThemeNews(date)}>
      <ThemeNews key={"news:" + date} day={date} name={name} members={all} />
    </LazyMount>,
    outlook: () => <div className="theme-outlook-wrap">
      <ThemeExpectations key={`outlook:${identity ?? name}:${date}`} name={name} identity={identity} tags={tags} date={date} dates={dates.filter(d => d <= date)} trend={trend} notes={notes} onSave={setNotes}/>
    </div>,
  };

  // 右栏的内容（梯队、走势、名单）最重：页头和左栏先画，它下一帧跟上。首屏先看到主线，换题材时按钮和标题当场翻
  const chapterBody = useDeferredValue(name ? <>
    {near && <p role="status" className="tb-near">近 {dates.length} 个交易日的涨停原因里没有「{name}」。{near.names.length > 0 && <>叫法相近的：{near.names.map(tag => <button type="button" key={tag} className="tb-line" onClick={() => pickBranch(tag)}>{tag}</button>)}</>}</p>}
    <ThemeFeedNav navRef={feedNav} chapters={chapters} active={spy.active} onJump={spy.jump} items={navItems} inDesk={inDesk} />
    {chapters.map(({ id }) => <ThemeChapter key={id} id={id} readout={readouts[id]} pending={navItems[id].state === "loading"}
      tools={id === "members" && !identity && <Tabs variant="segment" size="sm" label="股票样本范围" value={memberScope} onChange={setMemberScope}
        options={[{ key: "day", label: "当日涨停" }, { key: "history", label: "历史活跃股" }]} />}>
      {content[id]()}
    </ThemeChapter>)}
  </> : pending);

  return <div ref={desk} className="theme-review-desk" data-pane={pane}>
    {landscape && <LandscapeBand readout={landscape} loading={matrix.state === "loading"} day={day} settled={matrix.state === "done" ? matrix.result?.settled : undefined} selected={marked} onSelect={pickLead} />}
    <div className="theme-desk-columns">
      <aside ref={rail} aria-label="题材导航" className="theme-desk-rail panel">
        <div className="theme-desk-source">
          <Tabs variant="segment" size="sm" label="题材来源" value={directory ? "directory" : "matrix"}
            onChange={key => setDirectory(key === "directory")} options={[{ key: "matrix", label: "轮动矩阵" }, { key: "directory", label: "题材目录" }]} />
          {!directory && <Tabs variant="segment" size="sm" label="窗口" value={longWindow ? "10" : "5"} className="ml-auto"
            onChange={key => onWindowChange?.(key === "10")} options={[{ key: "5", label: "近 5 日" }, { key: "10", label: "近 10 日" }]} />}
          {!directory && <InfoTip label="矩阵口径"><span className="block">焦点在题材页里时 J / K 或 ↑ / ↓ 切换题材，矩阵里方向键按格子走。</span><span className="mt-1 block whitespace-pre-line">{ROTATION_CALIBER}</span></InfoTip>}
        </div>
        <div hidden={directory} className="theme-matrix-slot">
          <Matrix p={matrix} onSelect={pickCell} selected={markedCell} onRetry={retryMatrix} search={searchLines}
            expectation={expectationOf} managedOutlook={managed} scores={scores} />
        </div>
        <div hidden={!directory} className="theme-directory">
          {directorySeen.current && <ThemeDirectory library={managedThemes} book={book} identity={identity} name={name} busy={matrix.state === "loading"} onPick={(tag, id) => select({tag,date}, id)} />}
        </div>
      </aside>
      <section className="theme-desk-detail panel" aria-label="题材详情">
        <header className="theme-pane-heading">
          <button type="button" className="theme-back" onClick={leave} aria-label="返回题材列表"><ChevronLeft size={16}/>题材</button>
          <h2>{name || "题材详情"} {status && <small title={status}>{shortStatus(status)}</small>}</h2>
          {within && <button type="button" className="theme-within" onClick={() => pickBranch(within)} title={`这几只都算在「${within}」这条线里，点开看整条线`}>属于「{within}」</button>}
          {name && <div className="theme-sample-picker">
            <button type="button" aria-label="上一个样本日" disabled={selectedIndex<=0} onClick={()=>pickDay(dateOptions[selectedIndex-1]!)}><ChevronLeft size={15}/></button>
            <select aria-label="题材样本日" value={date} onChange={e=>pickDay(e.target.value)}>{dateOptions.map(d=><option key={d} value={d}>{d.slice(5)}</option>)}</select>
            <button type="button" aria-label="下一个样本日" disabled={selectedIndex===dateOptions.length-1} onClick={()=>pickDay(dateOptions[selectedIndex+1]!)}><ChevronRight size={15}/></button>
            <CohortButton day={date} initial={managed?.id ? "custom:"+managed.id : (merged ? "line:" : "theme:")+name}
              custom={managed?.id ? {id:"custom:"+managed.id,name,members:sample,definition:managed.members.map(s=>s.code)} : merged ? {id:"line:"+name,name,members:sample,tags:merged} : undefined}/>
            <JourneyLink to="/distillation" className="theme-action" title="看各位游资按自己的打法怎么看盘">游资怎么看</JourneyLink>
            {onManageTheme && <button onClick={() => onManageTheme(name,identity,date)} className="theme-action" title={managed ? "管理此题材" : "加入题材管理"}>管理</button>}
          </div>}
        </header>
        <div className="theme-detail-scroll" ref={detailsScroll} tabIndex={0} aria-label="题材分析内容">{chapterBody}</div>
      </section>
    </div>
  </div>;
}

/** 题材目录：自管题材库 + 当天全部题材线（带只数）。能搜题材名，也能搜股票名、代码找它在哪条线里 */
export function ThemeDirectory({ library, book, identity, name, busy, onPick }: {
  library: ThemeCatalogEntry[]; book: LineBook | null;
  identity?: string; name: string; busy: boolean; onPick: (tag: string, id?: string) => void;
}) {
  const [search, setSearch] = useState("");
  const q = search.trim().toLocaleLowerCase();
  const own = library.filter(t => (t.path || t.name).toLocaleLowerCase().includes(q));
  const lines = useMemo((): LineHit[] => {
    if (!book) return [];
    if (q) return book.search(q, 60);
    const today = book.rows.filter(r => r.today > 0);
    return [...today.filter(r => !r.event), ...today.filter(r => r.event)].map(row => ({ row }));
  }, [book, q]);
  return <>
    <div className="p-2"><SearchInput size="sm" label="搜索题材目录" placeholder="搜题材、股票名或代码" value={search} onChange={setSearch} className="w-full" /></div>
    <div className="theme-directory-list">
      {own.length>0 && <h3>题材库</h3>}
      {own.map(t=><button key={t.id} aria-pressed={t.id===identity} onClick={() => onPick(t.name,t.id)}><span>{t.path || t.name}</span></button>)}
      {lines.length>0 && <h3>{q ? "市场题材" : `当天的题材 · ${lines.length} 条`}</h3>}
      {lines.map(({row, hit, of})=><button key={row.tag} aria-pressed={!identity && name===row.tag} onClick={() => onPick(row.tag)}>
        <span>{row.tag}</span><small className="num">{hit || (of ? `在「${of}」里` : rowNote(row))}</small><b className="num">{row.today || "—"}</b></button>)}
      {!own.length && !lines.length && <p className="p-3 text-body text-3">{busy ? "正在读取目录…" : q ? "没有匹配的题材或股票" : "该日暂无题材"}</p>}
    </div>
  </>;
}
