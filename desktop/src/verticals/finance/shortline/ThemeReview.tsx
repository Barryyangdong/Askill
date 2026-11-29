import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { ThemeExpectations, findExpectation } from "./ThemeDayContext";
import { DataState } from "@/components/ui/DataState";
import { Tabs } from "@/components/ui/Tabs";
import { InfoTip } from "../review/blocks/InfoTip";
import "../review/review.css";
import { loadNotes } from "@/lib/notes";
import { readRhythm } from "@/components/ReviewSentimentRhythm";
import { ThemePriceChart, useThemePrices } from "./ThemePriceChart";
import { Num } from "@/components/ui/Num";
import { ThemeNews } from "./ThemeNews";
import { hhmm } from "./format";
import { cn } from "@/lib/utils";
import { readDailyTiers } from "@/lib/dailyReviewData";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { JourneyLink } from "@/components/JourneyLink";
import { backend } from "@/lib/backend";
import { LOADING, loadBlocks, panelOf, type BlockQuery, type Panel } from "./api";
import { createReviewCache, reviewTtl } from "./reviewCache";
import { ROTATION_CALIBER, ThemeRotationSection, type ThemeCell } from "./ThemeRotationPanel";
import type { BoardLadderResult, ThemeRotationResult, ThemesResult } from "./types";
import type { ViewTabProps } from "./WeeklyTab";
import { useThemeHistoryMembers } from "./themeHistoryMembers";
import { StockLink } from "@/components/StockLink";
import { isImeComposing, useHotkey } from "../../../core/lib/hotkeys";
import "./themeReviewDesk.css";

const rotationIds = ["rotation"];
const themeIds = ["themes", "firstboard"];
const ladderIds = ["ladder"];
const extendedRotation = createReviewCache<Panel<ThemeRotationResult>>(10);

function readExtendedRotation(day: string, refresh: boolean) {
  return extendedRotation.read(day, refresh, async () => {
    const { envelope, cached, fetched_at } = await backend.fetch("cn_shortline_theme_rotation", {args:{date:day,days:10},refresh});
    const status = envelope.status === "ok" || envelope.status === "partial" ? envelope.status : "failed";
    const panel = panelOf<ThemeRotationResult>({id:"rotation",title:"题材轮动",note:ROTATION_CALIBER,status,envelope:{...envelope},cached,fetched_at});
    if (panel.state !== "done" || panel.result?.date !== day || !panel.result.rotation?.available)
      throw new Error("未取得该日的十日轮动");
    return panel;
  }, panel => reviewTtl(day, panel.state === "done" && panel.status === "ok"));
}

function useMarketPanel<T extends { date: string }>(query: BlockQuery, ids: string[], date: string | undefined, nonce: number): Panel<T> {
  const [record, setRecord] = useState<{date: string; nonce: number; panel: Panel<T>} | null>(null);
  const lastNonce = useRef(nonce);
  useEffect(() => {
    const refresh = lastNonce.current !== nonce;
    lastNonce.current = nonce;
    if (!date) return;
    let current = true;
    void loadBlocks(query, ids, date, refresh).then(blocks => {
      if (!current) return;
      let panel = blocks[ids[0]!] as Panel<T>;
      if (panel.state === "done" && panel.result && panel.result.date !== date) {
        panel = { ...panel, result: null, status: "missing", why: "数据日期与所选交易日不一致" };
      }
      setRecord({date, nonce, panel});
    });
    return () => { current = false; };
  }, [query, ids, date, nonce]);
  return record?.date === date && record?.nonce === nonce ? record.panel : LOADING;
}

export type ThemeCatalogEntry = { id?: string; name: string; path?: string; description?: string; members: {code: string; name?: string; role?: string}[] };
type DetailProps = {
  cell: ThemeCell; themes: Panel<ThemesResult>; ladder: Panel<BoardLadderResult>; reviewDay: string;
  managed?: ThemeCatalogEntry; linked?: boolean;
};
type HistoryMembers = ReturnType<typeof useThemeHistoryMembers>;

function detailData({ cell, themes, ladder, managed }: DetailProps) {
  const tree = themes.state === "done" && themes.result?.date === cell.date ? themes.result.tree : null;
  const node = !managed && tree?.available ? tree.themes?.find(t => t.tag === cell.tag) : null;
  const book = ladder.state === "done" && ladder.result?.date === cell.date ? ladder.result.ladder : null;
  const levels = book?.available ? book.levels ?? [] : [];
  const stocks = levels.flatMap(level => level.stocks);
  const reasons = new Map(stocks.map(stock => [stock.code, stock.reason]));
  const byCode = new Map((node?.members ?? []).map(stock => [stock.code, stock]));
  const custom = new Set(managed?.members.map(s => s.code));
  for (const stock of stocks) {
    if ((managed ? custom.has(stock.code) : stock.tags?.includes(cell.tag)) && !byCode.has(stock.code)) byCode.set(stock.code, stock);
  }
  const members = [...byCode.values()].sort((a, b) => b.boards - a.boards || a.code.localeCompare(b.code));
  const all = [...members.map(s => ({code:s.code, name:s.name})), ...(managed?.members ?? []).filter(s => !byCode.has(s.code))];
  return {tree, node, reasons, byCode, members, all};
}

type MemberMetric = "height" | "seal" | "close" | "change" | "return10" | "return20";
const memberColumns: { key: MemberMetric; title: string }[] = [
  { key: "height", title: "板位" }, { key: "seal", title: "首封" }, { key: "close", title: "收盘" }, { key: "change", title: "涨跌幅" },
  { key: "return10", title: "10日" }, { key: "return20", title: "20日" },
];
const COLS = memberColumns.length + 1;
/** 首封「093000」→ 930，用来排序 */
const sealOrder = (t?: string | null) => { const v = Number(String(t ?? "").replace(/\D/g, "").slice(0, 4)); return Number.isFinite(v) && v > 0 ? v : null; };

export function ThemeMembers(props: DetailProps & { history?: HistoryMembers }) {
  const { cell, themes, ladder, reviewDay, managed, linked, history } = props;
  const origin = {date:reviewDay, theme:cell.tag, sampleDate:cell.date, themeId:managed?.id};
  const {tree,node,byCode,reasons,members,all:todayMembers} = useMemo(() => detailData(props), [cell.tag,cell.date,themes,ladder,managed]);
  const historicalByCode = new Map(history?.members.map(stock => [stock.code, stock]));
  const all = history ? history.members : todayMembers;
  const [focus, setFocus] = useState("");
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<{key: MemberMetric; ascending: boolean}>({key: linked ? "change" : "height", ascending: false});
  const roles = new Map(managed?.members.map(stock => [stock.code, stock.role]));
  const isCore = (code: string) => linked && (roles.get(code) === "龙头" || roles.get(code) === "领涨");
  const filtered = all.filter(s => (s.code + (s.name ?? "")).includes(filter.trim()))
    .sort((a,b) => Number(isCore(b.code)) - Number(isCore(a.code)));
  const grouped = linked && !!managed && filtered.some(s => isCore(s.code));
  // 成分股不分页：整表在容器里滚动（表头吸顶）
  const visible = filtered;
  const quote = useThemePrices(cell.date, linked ? visible : []);
  const valueFor = (code: string) => sort.key === "height" ? byCode.get(code)?.boards
    : sort.key === "seal" ? sealOrder(byCode.get(code)?.first_seal) : quote.byCode[code]?.[sort.key];
  const sorted = [...visible].sort((a, b) => {
    if (grouped && isCore(a.code) !== isCore(b.code)) return Number(isCore(b.code)) - Number(isCore(a.code));
    if (quote.loading && sort.key !== "height" && sort.key !== "seal") return 0;
    const x = valueFor(a.code), y = valueFor(b.code);
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return sort.ascending ? x - y : y - x;
  });
  const highest = members[0]?.boards ?? 0;
  const firstSeal = members.map(s => s.first_seal).filter((s): s is string => Boolean(s)).sort()[0];
  const loading = themes.state === "loading" || ladder.state === "loading";
  const errors = [themes, ladder].flatMap(p => p.state === "done" && p.why ? [p.why] : []);
  const tableRef = useRef<HTMLTableElement>(null);
  const detailId = useId();
  const activeIndex = sorted.findIndex(s => s.code === focus);

  function memberButton(code: string) {
    return tableRef.current?.querySelector<HTMLButtonElement>(`[data-member="${code}"]`);
  }

  function showAdjacent(index: number) {
    const stock = sorted[index];
    if (!stock) return;
    setFocus(stock.code);
    memberButton(stock.code)?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!focus) return;
    const table = tableRef.current;
    const row = table?.querySelector(`[data-member="${focus}"]`)?.closest("tr");
    if (!table || !row) return;
    // 滚动的是谁：表格自己的滚动框（非联动模式），或者题材详情整栏（联动模式里表格不单独滚）
    const own = table.parentElement;
    const ownScrolls = own && own.scrollHeight > own.clientHeight + 1 && getComputedStyle(own).overflowY !== "visible";
    const desk = row.closest<HTMLElement>(".theme-detail-scroll");
    const scroller = ownScrolls ? own : desk ?? own;
    if (!scroller) return;
    // 行内展开的那一行（涨停原因 + 日 K）也要露出来
    const expand = row.nextElementSibling?.classList.contains("theme-member-expand") ? row.nextElementSibling : null;
    const item = row.getBoundingClientRect();
    const bottom = Math.max(item.bottom, expand?.getBoundingClientRect().bottom ?? 0);
    const viewport = scroller.getBoundingClientRect();
    const top = Math.max(viewport.top, table.tHead?.getBoundingClientRect().bottom ?? viewport.top);
    let next = scroller.scrollTop;
    if (item.top < top) next -= top - item.top;
    else if (bottom > viewport.bottom) next += Math.min(bottom - viewport.bottom, item.top - top);
    // 详情整栏滚动时：走势对照要么整张在、要么整张滚走（子 Tab 吸顶），别停在只露出图底一条的位置
    const tabs = scroller === desk ? desk.querySelector<HTMLElement>(".theme-subtabs") : null;
    if (tabs && next > 0 && next < tabs.offsetTop) next = tabs.offsetTop;
    if (next !== scroller.scrollTop) scroller.scrollTop = next;
  }, [focus, activeIndex]);

  function resetScroll() {
    setFocus("");
    tableRef.current?.parentElement?.scrollTo({top: 0});
  }

  return <section className={cn("glass min-w-0 space-y-2 p-3", linked && "theme-stock-pane")} aria-label="所选交易日题材样本">
    <header className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
      <h3>题材内股票 <span className="text-muted-foreground">· {cell.tag}</span></h3>
      <time className="text-xs tabular-nums text-muted-foreground">{cell.date}</time>
    </header>
    {history && <p role="status" className="text-xs text-muted-foreground">{history.loading ? "正在回看各交易日的涨停归因…" : `覆盖 ${history.availableDays.length} 个交易日 · ${all.length} 只历史涨停股`}{!history.loading && history.missingDays.length>0 && <span className="ml-2 text-warning" title={history.missingDays.join("、")}>{history.missingDays.length} 日源数据有缺口</span>}</p>}
    {!all.length && (history || !node) ? !history?.loading && <p role="status" className="text-sm">{history ? "该窗口内暂无明确归到此题材的涨停股。" : loading ? "正在读取当日题材样本…" : errors.join(" · ") || tree?.reason || "当日事件树和连板天梯均未收录这个题材的成分明细。"}</p>
      : <>
        {history ? null : linked ? <p className="text-xs text-muted-foreground">{managed && !managed.id?.startsWith("source:") ? "自管成分名单" : managed?.id?.startsWith("source:标准行业分类|") ? "当日标准行业成分" : "当日涨停归因样本"} · {all.length} 只{!managed && " · 同花顺涨停原因标签"}</p>
          : <p className="text-xs text-muted-foreground">{node ? <>{node.state} · 事件树统计涨停 {node.limit_up} 只 · 最高 {node.highest} 板</>
          : <>当日连板天梯匹配 {members.length} 只</>}{managed && <> · {managed.id?.startsWith("source:") ? "来源" : "管理"}名单 {managed.members.length} 只</>}</p>
        }
        {!!all.length && <>
          <input type="search" aria-label="搜索题材内股票" placeholder="股票名称或代码" value={filter}
            onChange={e => { setFilter(e.target.value); resetScroll(); }}
            className="w-full rounded border border-border bg-background px-2.5 py-1.5 text-xs" />
          {filtered.length > 20 && <p className="text-xs text-3">共 {filtered.length} 只 · 按{memberColumns.find(c => c.key === sort.key)?.title}{sort.ascending ? "升序" : "降序"}</p>}
          <div className={cn(linked ? "theme-stock-scroll" : "max-h-[68dvh] overflow-auto")}>
            <table ref={tableRef} className="theme-member-table w-full min-w-[19.75rem] border-separate border-spacing-0 text-left text-body">
              <caption className="sr-only">{linked ? "点击股票行查看日 K，上下方向键切换。列标题可排序。" : "题材内股票，列标题可排序"}</caption>
              <thead className="sticky top-0 z-10 bg-panel text-caption text-3"><tr>
                <th scope="col" className="border-b border-line px-1.5 py-1.5 font-medium">股票</th>
                {memberColumns.map(({key,title}) => <th scope="col" key={key} className="border-b border-line px-1.5 py-1.5 text-right font-medium"
                  aria-sort={key === sort.key ? (sort.ascending ? "ascending" : "descending") : undefined}>
                  <button type="button" className="whitespace-nowrap hover:text-1" aria-label={"按" + title + "排序"}
                    onClick={() => setSort(prev => ({key, ascending: key === prev.key && !prev.ascending}))}>
                    {title}{sort.key === key && <span aria-hidden="true">{sort.ascending ? "↑" : "↓"}</span>}
                  </button>
                </th>)}
              </tr></thead>
              <tbody>{sorted.flatMap((stock, index) => {
                const sample = byCode.get(stock.code), price = quote.byCode[stock.code];
                const role = roles.get(stock.code);
                const historical = historicalByCode.get(stock.code);
                const expanded = linked && focus === stock.code;
                const pendingPrice = linked && quote.loading && !price;
                const href = "/workbench?symbol=" + stock.code + "&date=" + cell.date;
                const label = stock.name || stock.code;
                const reason = reasons.get(stock.code) || (ladder.state === "loading" ? "正在读取当日涨停原因…" : "当日涨停原因原文未取得");
                return [
                  grouped && (index === 0 || isCore(stock.code) !== isCore(sorted[index - 1]!.code)) &&
                    <tr key={isCore(stock.code) ? "core" : "other"} className="bg-muted/70">
                      <th colSpan={COLS} scope="row" className="px-2 py-1.5 text-left text-caption font-medium text-2">{isCore(stock.code) ? "核心股票" : "其他成分股"}</th>
                    </tr>,
                  <tr key={stock.code} onClick={linked ? () => {
                    setFocus(stock.code);
                    memberButton(stock.code)?.focus({ preventScroll: true });
                  } : undefined}
                    className={cn("align-middle [&>td]:border-b [&>td]:border-line", linked && "theme-member-row cursor-pointer", expanded && "theme-member-current")}>
                    <td className="min-w-[4.3rem] px-1.5 py-1.5">
                      {linked ? <button type="button" aria-label={"查看" + label + "详情"} aria-expanded={expanded} aria-controls={detailId} data-member={stock.code}
                        className="stock-name block text-left hover:underline"
                        onKeyDown={e => {
                          if (isImeComposing(e) || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
                          e.preventDefault();
                          showAdjacent(index + (e.key === "ArrowDown" ? 1 : -1));
                        }}>{label}</button>
                        : <StockLink code={stock.code} name={label} className="stock-name" meta={{ boards: sample?.boards, reason: reasons.get(stock.code) ?? null, themes: [cell.tag], date: cell.date }} />}
                      <small className="block font-mono text-micro text-3">{stock.code}</small>
                      {historical && <small className="block whitespace-nowrap text-micro text-muted-foreground" title={`最近涨停 ${historical.lastHit}，窗口内 ${historical.hitDays} 个交易日涨停`}>{historical.lastHit.slice(5)} · {historical.hitDays}日</small>}
                      {linked && role && <span className="rounded-xs bg-selected px-1 text-micro text-1">{role}</span>}
                    </td>
                    <td className="whitespace-nowrap px-1.5 text-right">
                      <span className={cn("num", sample && sample.boards > 1 ? "font-semibold text-1" : "text-2", sample && sample.boards === highest && highest > 1 && "text-up")}>
                        {sample?.label || (sample ? sample.boards + "板" : "—")}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-1.5 text-right num text-2">{hhmm(sample?.first_seal)}</td>
                    <td className="whitespace-nowrap px-1.5 text-right">{pendingPrice ? <span className="skeleton inline-block h-2.5 w-9 align-middle" aria-label="读取中" /> : <Num value={price?.close} />}</td>
                    {[price?.change,price?.return10,price?.return20].map((v,i) => <td key={i}
                      className="whitespace-nowrap px-1.5 text-right">{pendingPrice ? <span className="skeleton inline-block h-2.5 w-11 align-middle" aria-label="读取中" /> : <Num value={v} unit="%" signed colorBy="sign" />}</td>)}
                  </tr>,
                  linked && expanded && <tr key={stock.code + "-expand"} className="theme-member-expand"><td colSpan={COLS} id={detailId}>
                    <div className="flex items-center gap-2 px-2 pt-2 text-caption">
                      <StockLink code={stock.code} name={label} className="stock-name" meta={{ boards: sample?.boards, reason: reasons.get(stock.code) ?? null, themes: [cell.tag], date: cell.date }} />
                      <span className="min-w-0 flex-1 truncate text-2">首封 {hhmm(sample?.first_seal)}{highest>1 && sample?.boards===highest && " · 样本最高板"}{firstSeal && sample?.first_seal===firstSeal && " · 最早首封"}</span>
                      <button type="button" aria-label="上一只股票" disabled={index===0} onClick={(e)=>{e.stopPropagation();showAdjacent(index-1);}} className="rounded p-1 text-2 hover:bg-layer disabled:opacity-40"><ChevronLeft size={14}/></button>
                      <button type="button" aria-label="下一只股票" disabled={index===sorted.length-1} onClick={(e)=>{e.stopPropagation();showAdjacent(index+1);}} className="rounded p-1 text-2 hover:bg-layer disabled:opacity-40"><ChevronRight size={14}/></button>
                      <JourneyLink context={origin} to={href} className="text-2 underline-offset-2 hover:text-1 hover:underline">个股工作台</JourneyLink>
                      <button type="button" aria-label="收起个股详情" onClick={(e) => { e.stopPropagation(); setFocus(""); memberButton(stock.code)?.focus({ preventScroll:true }); }} className="rounded p-1 text-2 hover:bg-layer"><X size={14}/></button>
                    </div>
                    <p className="break-words px-2 pb-1 pt-1 text-caption text-2">{reason}</p>
                    <div className="theme-member-detail-body" key={stock.code}><ThemePriceChart day={cell.date} name={label} symbol={stock.code} members={all} /></div>
                  </td></tr>,
                  !linked && <tr key={stock.code + "-detail"}><td colSpan={COLS} className="bg-layer px-2 py-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                      <b>{label}</b><span>首封 {hhmm(sample?.first_seal)}</span>
                      {sample && highest > 1 && sample.boards === highest && <span className="text-warning">样本最高板</span>}
                      {sample && firstSeal && sample.first_seal === firstSeal && <span className="text-1">最早首封</span>}{role && <span>{role}</span>}
                    </div>
                    <p className="mt-1 break-words text-xs text-muted-foreground">{reason}</p>
                  </td></tr>,
                ];
              })}</tbody>
            </table>
          </div>
        </>}
        {!!all.length && !filtered.length && <p role="status" className="text-sm">没有匹配的股票。</p>}
        {!history && node && members.length !== node.limit_up && <p className="text-xs text-muted-foreground">当日事件树、天梯及管理名单共匹配 {members.length} 只涨停股。</p>}
        {history ? <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">样本口径</summary><p className="mt-1">按窗口内各交易日的涨停原因匹配同名题材，按股票代码合并。收盘价与区间涨幅以所选样本日为准。</p></details>
          : tree?.source_note && !managed && (linked ? <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">样本口径</summary><p className="mt-1">{tree.source_note}</p></details>
          : <p className="text-xs text-muted-foreground">{tree.source_note}</p>)}
      </>}
  </section>;
}

interface ThemeReviewProps extends ViewTabProps {
  longWindow?: boolean; onWindowChange?: (long:boolean)=>void;
  selectedTheme?: string; selectedThemeId?: string; selectedDate?: string;
  onActiveTheme?: (name:string,id:string|undefined,date:string)=>void;
  onSelectTheme?: (name:string,id?:string,sampleDate?:string) => void; onManageTheme?: (name:string,id?:string,sampleDate?:string) => void;
  managedThemes?: ThemeCatalogEntry[];
}

function useCatalogTrend(entry: ThemeCatalogEntry | undefined, dates: string[], revision: number) {
  const daysKey = dates.join(",");
  const memberKey = entry?.members.map(s => s.code).sort().join(",") ?? "";
  const id = entry?.id;
  const name = entry?.name;
  const signature = JSON.stringify([id, name, daysKey, memberKey, revision]);
  const [result, setResult] = useState<{key: string; series: (number|null)[]; highest: (number|null)[]}>();
  const last = useRef(revision);
  useEffect(() => {
    if (!id) return;
    let active = true;
    const force = last.current !== revision;
    last.current = revision;
    const codes = new Set(memberKey.split(","));
    void Promise.all(daysKey.split(",").map(async date => {
      try {
        const day = await readDailyTiers(date, force);
        if (day.date !== date || day.total == null || (!day.groups.length && day.total > 0)) return null;
        const stocks = day.groups.flatMap(group => group.stocks.filter(stock =>
          id.startsWith("source:东财涨停行业|") ? group.industry === name :
          id.startsWith("source:同花顺涨停题材|") ? stock.tags.includes(name || "") :
          codes.has(normalizeMarketSymbol(stock.symbol) ?? "")));
        const heights = stocks.flatMap(s => s.boards == null ? [] : [s.boards]);
        if (!stocks.length && id.startsWith("source:同花顺涨停题材|") && day.gaps?.length) return null;
        return { count: stocks.length, max: heights.length ? Math.max(...heights) : null };
      } catch { return null; }
    })).then(points => {
      if (active) setResult({key:signature, series: points.map(p => p?.count ?? null), highest:points.map(p => p?.max ?? null)});
    });
    return () => { active = false; };
  }, [id, name, daysKey, memberKey, revision, signature]);
  return result?.key === signature ? result : undefined;
}

export function ThemeReviewTab({ day, refreshNonce, onBusy, selectedTheme, selectedThemeId, selectedDate, onSelectTheme, onManageTheme, onActiveTheme, managedThemes = [], longWindow=false, onWindowChange }: ThemeReviewProps) {
  // 矩阵没取到时的「重试」：只重取轮动这一块
  const [retry, setRetry] = useState(0);
  const rotation = useMarketPanel<ThemeRotationResult>("shortline_rotation", rotationIds, day, refreshNonce + retry * 1_000_000);
  const [extended,setExtended] = useState<{day:string; revision:number; panel?:Panel<ThemeRotationResult>}>();
  const rotationRefresh = useRef(refreshNonce);
  useEffect(() => {
    if (!longWindow) return;
    let active = true;
    const refresh = rotationRefresh.current !== refreshNonce;
    rotationRefresh.current = refreshNonce;
    void readExtendedRotation(day,refresh).then(panel => { if (active) setExtended({day,revision:refreshNonce,panel}); })
      .catch(() => { if (active) setExtended({day,revision:refreshNonce}); });
    return () => { active = false; };
  },[day,longWindow,refreshNonce]);
  const extendedNow = extended?.day === day && extended.revision === refreshNonce ? extended : undefined;
  const matrix = longWindow ? extendedNow?.panel ?? rotation : rotation;
  const [choice, setChoice] = useState<{reviewDay:string; cell:ThemeCell; id?:string}>();
  const [notes,setNotes] = useState(loadNotes);
  const [market,setMarket] = useState<{date:string; scores:Record<string,number|null>}>();
  const rhythmRefresh=useRef(refreshNonce);
  useEffect(() => {
    let active=true;
    const force=rhythmRefresh.current !== refreshNonce;
    rhythmRefresh.current=refreshNonce;
    void readRhythm(day,force).then(r=>{if(active && r.date===day)setMarket({date:day,scores:Object.fromEntries(r.series.map(p=>[p.date,p.score]))});})
      .catch(()=>{ if(active)setMarket(undefined); });
    return ()=>{active=false;};
  },[day,refreshNonce]);
  const rot = matrix.state === "done" ? matrix.result?.rotation : null;
  const rows = rot?.themes ?? [];
  const dates = rot?.dates?.length ? rot.dates : [day];
  const local = choice?.reviewDay === day ? choice.cell : undefined;
  const refThemes = useMarketPanel<ThemesResult>("shortline_themes", themeIds, day, refreshNonce);
  const tree = refThemes.state === "done" && refThemes.result?.tree?.available ? refThemes.result.tree.themes : [];
  const names = [...new Set([...rows.map(r => r.tag), ...(tree ?? []).map(t => t.tag), ...(selectedTheme && !selectedThemeId ? [selectedTheme] : [])])];
  const defaultManaged = !names.length && rotation.state === "done" && refThemes.state === "done" ? managedThemes[0] : undefined;
  const identity = selectedTheme ? selectedThemeId : local ? choice?.id : defaultManaged?.id;
  const managed = useMemo(() => identity ? managedThemes.find(t => t.id === identity) ?? {id:identity,name:selectedTheme || "",members:[]} : undefined,
    [identity,managedThemes,selectedTheme]);
  const name = managed?.name || selectedTheme || local?.tag || names[0] || "";
  const requestedDate = selectedDate ?? (local?.tag === name ? local.date : undefined);
  const date = requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate <= day ? requestedDate : day;
  useEffect(()=>{ if (name) onActiveTheme?.(name,identity,date); },[name,identity,date,onActiveTheme]);
  const previous = useMarketPanel<ThemesResult>("shortline_themes", themeIds, date === day ? undefined : date, refreshNonce);
  const themes = date === day ? refThemes : previous;
  const ladder = useMarketPanel<BoardLadderResult>("shortline_ladder", ladderIds, date, refreshNonce);
  const busy = rotation.state === "loading" || themes.state === "loading" || ladder.state === "loading";
  useEffect(() => { onBusy(busy); return () => onBusy(false); }, [busy, onBusy]);
  const cell = { date, tag:name };
  const props = { cell, themes, ladder, reviewDay:day, managed };
  const {node,all,reasons,members} = useMemo(() => detailData(props),[date,name,themes,ladder,managed,day]);
  const catalogTrend = useCatalogTrend(managed, dates, refreshNonce);
  const trend = managed ? catalogTrend : rows.find(r => r.tag === name);
  // 手机上逐层进入：先题材列表，点了再进详情
  type Pane = "topics" | "detail";
  const [pane,setPane] = useState<Pane>(selectedTheme ? "detail" : "topics");
  const [analysisPane,setAnalysisPane] = useState<"members" | "news" | "outlook">("members");
  const [memberScope,setMemberScope] = useState<"day" | "history">("day");
  const showHistory = memberScope === "history" && !identity;
  const history = useThemeHistoryMembers(name, [...dates.filter(d => d < date),date], showHistory, refreshNonce);
  const [directory,setDirectory] = useState(Boolean(selectedThemeId));
  const [search,setSearch] = useState("");
  const rail = useRef<HTMLElement>(null);
  const detailsScroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (detailsScroll.current) detailsScroll.current.scrollTop = 0;
  },[identity,name,date]);
  const matrixHasSelection = rows.some(r => r.tag === name);
  useEffect(() => {
    if (identity || (name && rot && (!longWindow || extendedNow?.panel) && !matrixHasSelection)) setDirectory(true);
  },[identity,name,rot,matrixHasSelection,longWindow,extendedNow?.panel]);
  const select = (c:ThemeCell,id?:string) => {
    const fromRail = rail.current?.contains(document.activeElement);
    setChoice({reviewDay:day, cell:c,id});
    setPane("detail");
    onSelectTheme?.(c.tag,id,c.date);
    if (fromRail) requestAnimationFrame(() => {
      if (rail.current && !rail.current.getClientRects().length) detailsScroll.current?.focus({preventScroll:true});
    });
  };
  // J / K（或焦点不在表格里时的 ↑ / ↓）：在矩阵里切题材，右侧跟着换；矩阵里方向键仍按格子走。
  // 🔴 J / K 只在焦点落在题材页里（题材导航、详情）时生效：焦点在页面外（body、顶栏）时敲 jd、kdxf 是在用键盘精灵搜股票，
  //    返回 false 让全局快捷键表把键原样交给精灵。焦点在成分股表里时由表格自己的行导航先处理（defaultPrevented，这里不再动）。
  const currentName = useRef(name);
  currentName.current = name;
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
  const desk = useRef<HTMLDivElement>(null);
  const inDesk = (e: KeyboardEvent) => e.target instanceof HTMLElement && Boolean(desk.current?.contains(e.target)) && !e.target.closest("[role='dialog']");
  useHotkey("j", (e) => inDesk(e) && moveRef.current(1), { description: "下一个题材（焦点在题材页里）", group: "题材" });
  useHotkey("k", (e) => inDesk(e) && moveRef.current(-1), { description: "上一个题材（焦点在题材页里）", group: "题材" });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], table")) return;
      if (moveRef.current(event.key === "ArrowDown" ? 1 : -1)) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const matches = (label:string) => label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
  const library = managedThemes.filter(t => matches(t.path || t.name));
  const marketNames = names.filter(matches);
  const index = dates.indexOf(date);
  const dateOptions = dates.includes(date) ? dates : [...dates, date].sort();
  const selectedIndex = dateOptions.indexOf(date);
  const status = date === day && trend && "status" in trend ? trend.status : node?.state;
  const pending = busy ? <DataState loading skeleton="text" rows={4} className="p-3" /> : <DataState status="empty" emptyText="该交易日暂无题材样本。" className="p-3" />;
  const readings: [string, number | string | null | undefined, string?][] = [
    ["涨停", node?.limit_up ?? trend?.series[index], "up"], ["首板", node?.first_boards], ["连板", node?.consec_boards],
    ["最高板", node?.highest ?? trend?.highest[index]], ["炸板", node?.broken], ["跌停", node?.limit_down, "down"], ["最早首封", node?.first_seal ? hhmm(node.first_seal) : null],
  ];
  return <div ref={desk} className="theme-review-desk" data-pane={pane}>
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
          {longWindow && !extendedNow?.panel && <p role="status" className="px-3 pt-2 text-caption text-3">{extendedNow ? "十日数据暂未取得，当前显示近 5 日。" : "正在补齐近 10 个交易日…"}</p>}
          <ThemeRotationSection rail p={matrix} onSelect={select} selected={identity ? {date} : cell} onRetry={() => setRetry(n => n + 1)}
            expectation={(tag,d,id)=>findExpectation(notes,tag,d,id)?.content} managedOutlook={managed}
            scores={market?.date===day ? market.scores : {}} />
        </div>
        <div hidden={!directory} className="theme-directory">
          <label className="block p-2"><input type="search" aria-label="搜索题材目录" placeholder="搜索市场题材或自管题材" value={search} onChange={e => setSearch(e.target.value)} className="h-8 w-full rounded border border-line-strong bg-selected px-2 text-body"/></label>
          <div className="theme-directory-list">
            {library.length>0 && <h3>题材库</h3>}
            {library.map(t=><button key={t.id} aria-pressed={t.id===identity} onClick={() => select({tag:t.name,date},t.id)}>{t.path || t.name}</button>)}
            {marketNames.length>0 && <h3>市场题材</h3>}
            {marketNames.map(tag=><button key={tag} aria-pressed={!identity && name===tag} onClick={() => select({tag,date})}>{tag}</button>)}
            {!library.length && !marketNames.length && <p className="p-3 text-body text-3">{search ? "没有匹配的题材" : busy ? "正在读取目录…" : "该日暂无题材"}</p>}
          </div>
        </div>
      </aside>
      <section className="theme-desk-detail panel" aria-label="题材详情">
        <header className="theme-pane-heading">
          <button type="button" className="theme-back" onClick={() => setPane("topics")} aria-label="返回题材列表"><ChevronLeft size={16}/>题材</button>
          <h2>{name || "题材详情"} {status && <small>{status}</small>}</h2>
          {name && <div className="theme-sample-picker">
            <button type="button" aria-label="上一个样本日" disabled={selectedIndex<=0} onClick={()=>select({tag:name,date:dateOptions[selectedIndex-1]!},identity)}><ChevronLeft size={15}/></button>
            <select aria-label="题材样本日" value={date} onChange={e=>select({tag:name,date:e.target.value},identity)}>{dateOptions.map(d=><option key={d} value={d}>{d.slice(5)}</option>)}</select>
            <button type="button" aria-label="下一个样本日" disabled={selectedIndex===dateOptions.length-1} onClick={()=>select({tag:name,date:dateOptions[selectedIndex+1]!},identity)}><ChevronRight size={15}/></button>
            <JourneyLink to={'/distillation?' + new URLSearchParams({view:'desk',date,theme:name})} className="theme-action">游资观点</JourneyLink>
            {onManageTheme && <button onClick={() => onManageTheme(name,identity,date)} className="theme-action" title={managed ? "管理此题材" : "加入题材管理"}>管理</button>}
          </div>}
        </header>
        <div className="theme-detail-scroll" ref={detailsScroll} tabIndex={0} aria-label="题材分析内容">
        {name ? <>
          <dl className="theme-readings" aria-label="当日题材读数">
            {readings.map(([label, v, tone]) => <div key={label}><dt>{label}</dt><dd className={cn("num", v != null && v !== 0 && tone === "up" && "text-up", v != null && v !== 0 && tone === "down" && "text-down")}>{v ?? "—"}</dd></div>)}
            <div className="theme-readings-note"><dt>口径</dt><dd>{!managed || /^source:(?:同花顺|东财)/.test(identity ?? "") ? "涨停归因" : identity?.startsWith("source:") ? "标准行业成分" : "自管名单"}</dd></div>
          </dl>
          {managed?.description && <p className="px-3 pb-2 text-body text-2">{managed.description}</p>}
          {managed && <div className="flex flex-wrap gap-1 px-3 pb-2" role="group" aria-label="题材历史涨停与板高">{dates.map((d,i) =>
            <button key={d} aria-pressed={d===date} onClick={() => select({tag:name,date:d},identity)}
              className="rounded px-2 py-1 text-left text-caption text-2 hover:bg-layer aria-pressed:bg-selected aria-pressed:text-1">
              <time className="num">{d.slice(5)}</time><span className="num block">{trend?.series[i] ?? "—"} 只 · {trend?.highest[i] ?? "—"} 板</span>
            </button>)}</div>}
          <ThemePriceChart day={date} name={name} members={all} compact/>
          <div className="theme-subtabs">
            <Tabs variant="segment" size="sm" label="题材详情视图" value={analysisPane} onChange={setAnalysisPane}
              options={[{ key: "members", label: "成分股", badge: all.length || undefined }, { key: "news", label: "题材消息" }, { key: "outlook", label: "预期与实测" }]} />
            {analysisPane === "members" && !identity && <Tabs variant="segment" size="sm" label="股票样本范围" value={memberScope} onChange={setMemberScope} className="ml-auto"
              options={[{ key: "day", label: "当日涨停" }, { key: "history", label: "历史活跃股" }]} />}
          </div>
          {analysisPane === "members" && <div className="theme-desk-members">
            <ThemeMembers key={`${date}:${identity ?? name}:${showHistory}`} {...props} linked history={showHistory ? history : undefined}/>
            {members.some(s => reasons.get(s.code)) && !showHistory && <details className="theme-drivers">
              <summary>盘面驱动线索 <span className="num text-3">{members.filter(s=>reasons.get(s.code)).length}</span></summary>
              <ul>{members.filter(s=>reasons.get(s.code)).map(s=><li key={s.code}><StockLink code={s.code} name={s.name} className="stock-name" meta={{ reason: reasons.get(s.code) ?? null, themes: [name], date }} /> <span className="text-2">{reasons.get(s.code)}</span></li>)}</ul>
              <p className="text-caption text-3">来自当日涨停原因标签，属于公开行情归因。</p>
            </details>}
          </div>}
          {analysisPane==="news" && <ThemeNews key={"news:" + date} day={date} name={name} members={all} />}
          <div hidden={analysisPane!=="outlook"} className="theme-outlook-wrap">
            <ThemeExpectations key={`outlook:${identity ?? name}:${date}`} name={name} identity={identity} date={date} dates={dates.filter(d => d <= date)} trend={trend} notes={notes} onSave={setNotes}/>
          </div>
        </> : pending}</div>
      </section>
    </div>
  </div>;
}
