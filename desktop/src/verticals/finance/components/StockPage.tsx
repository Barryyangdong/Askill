import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { watchHref } from "@/lib/researchTools";
import { useSearchParams } from "react-router-dom";
import { Check, Loader2, Plus, ChevronRight } from "lucide-react";
import "../pages/stockPage.css";
import { useAiPage } from "../../../core/ai/pageContext";
import { JourneyLink as Link } from "./JourneyLink";
import { SymbolSearch } from "./SymbolSearch";
import { KlineCard } from "./KlineCard";
import { EarningsBriefCard } from "./EarningsBriefCard";
import { EventStudyCard, type EventStudyData } from "./EventStudyCard";
import { StockResearch } from "./StockResearch";
import { Debate } from "./StockDebate";
import { ThesisPanel } from "./ui/ThesisPanel";
import { Tabs } from "./ui/Tabs";
import { SegmentedToggle } from "./ui/SegmentedToggle";
import { MetricStrip, type Metric } from "./ui/MetricStrip";
import { Disclaimer } from "./ui/Disclaimer";
import { hhmm } from "../shortline/format";
import type { BoardLadderResult, LadderStock } from "../shortline/types";
import { useMarketPanel } from "../shortline/themeLineData";
import { IconButton } from "./ui/IconButton";
import { InfoButton } from "./ui/InfoButton";
import { StatusChip } from "./ui/StatusChip";
import { ToolbarGroup } from "./ui/Toolbar";
import { PageHeader } from "./ui/PageHeader";
import { formatNum, signClass } from "./ui/numFormat";
import { announcementsQuery } from "../shortline/ThemeNews";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { refreshQueries } from "@/lib/query/cached";
import { usePrivacyMode } from "../hooks/usePrivacyMode";
import { verdictLabel } from "../lib/verdicts";
import { type LedgerRecord, type RunListItem } from "../lib/backend";
import { ledgerQuery, runsQuery } from "../lib/query/personal";
import type { QueryClient } from "@tanstack/react-query";
import { dossierQuery, klineQuery, quoteQuery } from "../lib/stockQueries";
import { prefetchStockCharts } from "../lib/stockCharts";
import { addWatch as addWatchSymbol } from "../lib/watchlist";
import { readWorkspaceContext } from "../lib/workspaceContext";
import { workspaceReturn } from "../lib/workspaceJourney";
import { marketOfSymbol, normalizeMarketSymbol, type MarketCode } from "../lib/marketSymbol";
import { useLiveQuotes } from "../hooks/useLiveQuotes";
import { useTradingDay } from "../lib/tradingDay";
import { pushRecent, useRecents } from "../lib/recents";
import { hydrateNotes, loadNotes } from "../lib/notes";
import { storageGet, storageSet } from "../lib/storage";
import { earningsSummary, type EarningsBriefResult } from "../lib/earningsBrief";
import { eventContextText } from "../lib/eventStudyView";
import { TAB_KEYS, TAB_LABEL, dayReading, landingSymbol, landingTab, latestRunOf, limitGap, limitGapText, lookBackDay, priceDigits, readLastStock, type StockRoute, type StockTab } from "../lib/stockPage";
import { latestClosedDay, sessionPhaseNow } from "../lib/tradingCalendar";
import { StockTakesCard } from "../mentor/StockTakesCard";
import { DossierChips, DossierSummary, DossierTab, missingText, useStockDossier } from "../stock/Dossier";
import { StockNews } from "../stock/StockNews";
import { MyTrades } from "../stock/MyTrades";
import { MinutePanel } from "../stock/MinutePanel";
import { beijingText, beijingToday } from "../../../core/lib/beijingTime.ts";

/**
 * 个股页：一只票的档案页（定位、场景、和别的页面的关系见 lib/stockPage.ts 文件头）。六个栏目，前三个是程序读数、后三个是深挖：
 * 走势（盘中默认分时、其余默认 K 线；右侧短线档案摘要、当日公告、我的观察、我的交易）· 短线档案 · 消息 · 财报和事件 · 深度研究 · 多空辩论。
 *
 * - 首屏：名称 + 短线标签（近 20 日涨停、题材位置、龙虎榜）+ 一句话，再是三格读数（价、成交额、距涨跌停）。
 *   深度研究、多空辩论的近况写在栏目名旁边，不占首屏读数。
 * - 🔴 我的交易只在本机显示：不登记进页面上下文，AI 拿不到；隐私模式遮金额。
 * - 进门落到上次看的那只和上次的栏目（本机记住）；地址里带 ?symbol= / ?tab= 时以地址为准。
 *   /research、/debate 是同一页落在对应栏目，旧链接照常能用。
 * - 交易日跟顶栏：[ ] 翻到哪天，走势图和公告就截到哪天（地址里的 ?date= 是站内链接带来的回看日，先听它的）。
 *   回看时不显示最新报价，免得把复盘日之后的数混进来。
 * - 研究和辩论第一次点开才挂载，之后切走只藏起来：跑到一半切栏目不会中断。
 */

const MARKET_CN: Record<MarketCode, string> = { CN: "A 股", HK: "港股", US: "美股" };
const LAST_KEY = "askill-stock-page";
const NO_QUOTES: string[] = [];

const shortDay = (ts: string | number | null | undefined) => {
  if (ts == null) return "";
  const d = new Date(ts);
  return Number.isFinite(d.getTime()) ? beijingText(d, "md") : "";
};

function Events({ symbol, asOf, historical }: { symbol: string; asOf?: string; historical?: boolean }) {
  type EventRow = { date: string; title: string; url: string };
  const supported = /^\d{6}$/.test(symbol);
  const client = useQueryClient();
  const options = announcementsQuery.options({ day: asOf ?? "", code: symbol });
  const read = useQuery({ ...options, enabled: supported && Boolean(asOf) });
  const result: EventRow[] | "error" | null = read.isError ? "error" : read.data ? read.data.map(r => ({ ...r, url: r.link })) : null;
  // 「重试」：后端也不用缓存
  const retry = () => { void refreshQueries(client, { queryKey: options.queryKey, exact: true }); };
  return <div className="space-y-2 p-3 text-caption">
    {!supported ? <p className="text-3">这个市场还没有逐股公告来源。</p> : <>
      {!asOf ? <p role="status" className="text-3">图表交易日还没取到；在图上点一天，或用 [ ] 翻到要看的交易日。</p>
        : result === null ? <p role="status" className="text-3">正在读取公告…</p>
        : result === "error" ? <p role="alert" className="text-1 err-icon">公告没取到。 <button type="button" className="underline decoration-line-strong underline-offset-2" onClick={retry}>重试</button></p>
        : result.length === 0 ? <p className="text-3">来源没返回这一天的公告。</p>
        : result.slice(0, 20).map((r, i) => <a key={`${r.url}:${i}`} href={/^https:\/\//.test(r.url) ? r.url : undefined} target="_blank" rel="noopener noreferrer" className="block border-b border-line pb-2 text-2 hover:text-1"><time className="mb-0.5 block num text-3">{r.date}</time>{r.title}</a>)}
      {!historical && <Link className="block text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/intel/filings?symbol=${symbol}`}>该股全部公告与新闻 →</Link>}
    </>}
  </div>;
}

/** 用户台账只参与本机显示，不放进个股 AI 上下文。 */
export function StockFocus({symbol,records,hide}:{symbol:string;records:Record<string,LedgerRecord[]>;hide:boolean}) {
  // 更新时间缺了（旧版导入、手工改过的记录）也不能让整页报错：缺的排在最后
  const rows=(kind:string)=>(records[kind]??[]).filter(r=>r.symbol===symbol).sort((a,b)=>String(b.updated_at??"").localeCompare(String(a.updated_at??"")));
  const idea=rows("thesis").find(t=>!t.status||t.status==="active");
  const watch=rows("watch")[0];
  const all=rows("criterion");
  const pending=all.filter(r=>!r.status||r.status==="pending").sort((a,b)=>String(a.due||"~").localeCompare(String(b.due||"~")));
  const first=pending[0];
  const last=all.find(r=>r.status==="met"||r.status==="broken");
  const reason=idea?.statement||idea?.title||watch?.note||first?.statement;
  if(!reason&&!all.length&&!watch)return null;
  const label=(value:unknown)=>value?(hide?"••••":String(value)):"待补充";
  const href=(r?:LedgerRecord)=>r?`/observations?id=${encodeURIComponent(r.id)}`:`/observations?symbol=${symbol}`;
  return <section aria-label="关注跟踪" className="sp-focus mb-2 grid gap-3 rounded-lg border border-line bg-layer px-3 py-2 text-caption md:grid-cols-[2fr_1fr_1fr]">
    <div className="min-w-0"><span className="text-3">关注理由</span><p className="truncate text-1" title={label(reason)}>{label(reason)}</p></div>
    <Link to={href(last)} className="min-w-0"><span className="text-3">最近判定 · 反证 {all.filter(r=>r.type==="falsifier"&&r.status==="broken").length}</span>
      <p className="truncate text-1">{last?`${last.judged_at||""} ${verdictLabel(last.type,last.status)} · ${label(last.statement)}`:"暂无判定"}</p></Link>
    <Link to={href(first)} className="min-w-0"><span className="text-3">下次复核 · 待核 {pending.length}</span>
      <p className="truncate text-1">{first?`${first.first_hit?"已触达 · ":""}${first.due||"未设日期"} · ${label(first.statement)}`:"建立观察条件 →"}</p></Link>
  </section>;
}

export function StockPage({ route }: { route: StockRoute }) {
  const [params, setParams] = useSearchParams();
  const recents = useRecents();
  const [last] = useState(() => readLastStock(storageGet(LAST_KEY)));
  const requested = normalizeMarketSymbol(params.get("symbol"));

  // ── 自选（台账）：和外壳同一份台账查询（lib/query/personal.ts），只在内存里；外壳读过的直接用，不再等第二遍
  const client = useQueryClient();
  const ledger = useQuery(ledgerQuery);
  const [watchBusy, setWatchBusy] = useState(false);
  const [watchMessage, setWatchMessage] = useState("");
  const { on: hide } = usePrivacyMode();
  const watchIssue = !!ledger.data?.issues?.watch?.length;
  const watchState: "loading" | "ready" | "error" = ledger.data && !watchIssue ? "ready" : ledger.isError || watchIssue ? "error" : "loading";
  const watch = useMemo(() => watchState !== "ready" ? [] as string[]
    : [...new Set((ledger.data?.records.watch ?? []).map(r => normalizeMarketSymbol(r.symbol)).filter((s): s is string => !!s))], [ledger.data, watchState]);
  const retryWatch = () => { void ledger.refetch(); };

  // ── 这一页看的是哪只
  const symbol = landingSymbol(requested, last.symbol, recents, watchState === "ready" ? watch : []);
  const market = marketOfSymbol(symbol);
  const tab = landingTab(params.get("tab"), route, last.tab);
  const [input, setInput] = useState("");
  /** 从下拉候选里选过的代码：港美股字母代码不用再确认一次公司名 */
  const picked = useRef(new Set<string>());
  const setQuery = useCallback((patch: Record<string, string | null>, replace = true) => setParams(previous => {
    const next = new URLSearchParams(previous);
    for (const [k, v] of Object.entries(patch)) { if (v === null) next.delete(k); else next.set(k, v); }
    return next;
  }, { replace }), [setParams]);
  // 没带代码进来、落到了上次看的那只：把它写进地址，刷新、分享、后退都还是这只
  //（带着研究运行编号进来时不写：研究栏目会按那次运行把股票切过去）
  const runLink = params.has("run");
  useEffect(() => { if (!requested && symbol && !runLink) setQuery({ symbol }); }, [requested, symbol, runLink, setQuery]);
  useEffect(() => { if (symbol) storageSet(LAST_KEY, JSON.stringify({ symbol, tab })); }, [symbol, tab]);
  const select = (raw: string, fromList = false) => {
    const code = normalizeMarketSymbol(raw);
    if (!code) { setWatchMessage("没认出这个代码：A 股 6 位、港股 5 位（00700）、美股字母代码，或在下拉里选。"); return; }
    if (fromList) picked.current.add(code);
    setWatchMessage(""); setInput("");
    if (code !== symbol) setQuery({ symbol: code, run: null, job: null, group: null, firstSymbol: null, groupSymbol: null }, false);
  };
  const pickTab = (next: StockTab) => setQuery({ tab: next === "chart" && route === "workbench" ? null : next, run: next === "research" ? params.get("run") : null });

  // ── 交易日：地址里的回看日优先，其次顶栏翻到的那天
  const td = useTradingDay();
  const dayKey = td.pinned ? td.date : "latest";
  const seenDay = useRef(dayKey);
  useEffect(() => {
    // 顶栏翻了日子：地址里带进来的回看日让位给顶栏
    if (seenDay.current === dayKey) return;
    seenDay.current = dayKey;
    if (params.has("date")) setQuery({ date: null });
  }, [dayKey, params, setQuery]);
  const urlDate = readWorkspaceContext(JSON.stringify({ date: params.get("date") })).date;
  const invalidDate = params.has("date") && !urlDate;
  const today = beijingToday();
  // 带的就是此刻这个交易日（盯盘带着今天、收盘后当天的题材样本带着当天）不算回看，照常看此刻
  const asOf = lookBackDay(urlDate ?? (td.pinned && !td.isLatest ? td.date : undefined), td.calendar);
  const futureDate = !!asOf && asOf > today;
  const backToLatest = () => { setQuery({ date: null }); td.goLatest(); };
  const dossier = useStockDossier(symbol, asOf);
  const inSession = !asOf && sessionPhaseNow(td.calendar) === "trading";
  const [chartMode, setChartMode] = useState<"minute" | "kline" | null>(null);
  const showMinute = market === "CN" && (chartMode ?? (inSession ? "minute" : "kline")) === "minute" && !asOf;
  const [chartDays, setChartDays] = useState<Record<string, string | undefined>>({});
  // 当日公告看哪天：回看日 → 图上回看到的那天 → 交易日条上的最新交易日。不等 K 线回来，公告和图同时取
  const eventsDay = asOf ?? chartDays[symbol] ?? (td.calendar.latest ? td.date : undefined);
  const onChartDay = useCallback((code: string, day: string | undefined) => {
    setChartDays(previous => previous[code] === day ? previous : { ...previous, [code]: day });
  }, []);

  // ── 行情：一个轮询同时管页头这只和自选列表；回看时不取最新报价
  const live = !asOf && !invalidDate;
  const quoteList = live ? [...new Set([symbol, ...(watchState === "ready" ? watch : [])].filter(Boolean))] : NO_QUOTES;
  const quoteKey = quoteList.join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const quoteCodes = useMemo(() => quoteList, [quoteKey]);
  const quotes = useLiveQuotes(quoteCodes, quoteCodes.length > 0);
  // 轮询的第一轮回来之前，先摆抽屉 / 预取 / 上次记住的这只报价（只读缓存，不另发请求）
  const seeded = useQuery({ ...quoteQuery.options(symbol), enabled: false });
  const q = live ? (quotes.quotes[symbol] ?? seeded.data ?? undefined) : undefined;
  // 回看日的收盘价：和下面那张不复权日线是同一份（同一个查询键，不另取）
  const pastRead = useQuery({ ...klineQuery.options({ symbol, period: "day", adjust: "none" }), enabled: !!asOf && !futureDate && !!symbol });
  const pastView = pastRead.data?.ok ? pastRead.data.view : null;
  const past = useMemo(() => dayReading(pastView?.series.dates.map((date, i) => ({ date, close: pastView.series.close[i] ?? 0 })), asOf), [pastView, asOf]);
  const pastDay = asOf ? dossier.data?.days.find(d => d.date === asOf) : undefined;
  const pastBoards = pastDay?.boards ? `${pastDay.boards}板` : null;
  const name = q?.name || recents.find(r => r.kind === "stock" && r.id === symbol)?.label || "";
  const stockName = name && name !== symbol ? name : "";
  useEffect(() => { if (symbol) pushRecent({ kind: "stock", id: symbol, label: stockName || symbol, sub: symbol }); }, [symbol, stockName]);

  const addWatch = async () => {
    if (!symbol || watchState !== "ready" || watchBusy) return;
    setWatchBusy(true);
    try {
      await addWatchSymbol(symbol);
      setWatchMessage(`${symbol} 已加入自选`);
      retryWatch();
    } catch { setWatchMessage(`${symbol} 加入自选失败，请重试。`); }
    finally { setWatchBusy(false); }
  };

  // ── 研究和辩论的近况（指标带用）：研究归档一次取 30 条；辩论读本机已同步的记录
  const [researchBusy, setResearchBusy] = useState(false);
  const [debateBusy, setDebateBusy] = useState(false);
  const runsRead = useQuery(runsQuery());
  // 研究跑完（busy 从真变假）再读一次归档
  const researchWas = useRef(researchBusy);
  useEffect(() => { if (researchWas.current !== researchBusy) { researchWas.current = researchBusy; void runsRead.refetch(); } }, [researchBusy, runsRead]);
  const runs: RunListItem[] | null = runsRead.data ?? null;
  const lastRun = runs && symbol ? latestRunOf(runs, symbol) : null;
  // 辩论记录在台账里：用同一份台账灌笔记缓存，辩论跑完再读（只取标题和时间，不碰成交、持仓）
  const [, setNotesRead] = useState(0);
  useEffect(() => { if (ledger.data) hydrateNotes(Promise.resolve(ledger.data)).then(() => setNotesRead(n => n + 1), () => {}); }, [ledger.data]);
  const debateWas = useRef(debateBusy);
  useEffect(() => { if (debateWas.current !== debateBusy) { debateWas.current = debateBusy; void client.refetchQueries({ queryKey: ledgerQuery.queryKey, exact: true }); } }, [debateBusy, client]);
  const lastDebate = symbol ? loadNotes().filter(n => n.kind === "多空辩论" && n.title === `多空辩论 · ${symbol}`).sort((a, b) => b.ts - a.ts)[0] : undefined;

  // ── 栏目第一次点开才挂载
  const [mounted, setMounted] = useState<Set<StockTab>>(() => new Set([tab]));
  useEffect(() => { setMounted(previous => previous.has(tab) ? previous : new Set([...previous, tab])); }, [tab]);

  // ── 给 AI 的上下文（研究、辩论栏目各自登记）
  const [earnResult, setEarn] = useState<EarningsBriefResult | null>(null);
  const [eventResult, setEvents] = useState<EventStudyData | null>(null);
  const earn = earnResult?.as_of===asOf ? earnResult : null;
  const events = eventResult?.asOf===asOf ? eventResult : null;
  useAiPage({
    key: `stock:${symbol || "none"}${asOf?`:${asOf}`:""}`,
    title: symbol ? `个股 · ${stockName || symbol}` : "个股",
    context: (symbol
      ? `正在看：${stockName ? `${stockName}（${symbol}）` : symbol}`
        + (asOf ? `，回看 ${asOf}，仅引用该日或此前已公开的信息。缺少历史记录的内容请标明无法核实。` : q?.price != null ? `，最新快照 ${q.price}${q.change_pct != null ? `（${q.change_pct > 0 ? "+" : ""}${q.change_pct}%）` : ""}` : "")
      : "还没选股票。")
      // 🔴 只拼正在看的这只的结果：慢请求回来时可能已经换了票
      + (earn && earn.symbol === symbol.toUpperCase() ? `\n\n个股财报(${earn.symbol}):\n${earningsSummary(earn).join("\n")}` : "")
      + (events && events.symbol === symbol ? `\n\n${eventContextText(events.result)}` : ""),
    suggestions: asOf ? ["回看日之前有哪些已披露的财报", "已出现的事件有哪些", "哪些资料缺失"] : tab === "fundamentals"
      ? ["过去几次财报后的表现", "下一份财报要看什么", "有哪些值得留意的事件"]
      : ["这只最近的走势怎么样", "最近有什么公告", "下一份财报要看什么"],
  }, !invalidDate && !futureDate && (tab === "chart" || tab === "fundamentals"));

  const origin = workspaceReturn(params.get("returnTo"));
  const observationState = origin?.split("?")[0] === "/shortline/themes" ? { themeOrigin: origin } : undefined;
  const inWatch = watch.includes(symbol);
  const recentStocks = recents.filter(r => r.kind === "stock" && r.id !== symbol).slice(0, 6);

  const gap = limitGap(q);
  const atLimit = limitGapText(gap);
  const sign = signClass(q?.change_pct);
  const diff = q?.price != null && q.last_close != null ? q.price - q.last_close : null;
  const digits = priceDigits(q?.price);
  const band: Metric[] = [
    ...(asOf ? [
        { key: "price", label: `${asOf.slice(5)} 收盘`, hint: "不复权，和下面的日线是同一份", value: <span className={`num ${signClass(past?.pct)}`}>{past ? formatNum(past.close, { digits: 2 }) : "—"}</span>,
          delta: !past ? (pastRead.isPending ? "取数中" : "这天的收盘价没取到") : past.date !== asOf ? <>日线里没有这一天，是 <span className="num">{past.date.slice(5)}</span> 的收盘</>
            : <span className={`num ${signClass(past.pct)}`}>{formatNum(past.pct, { signed: true, unit: "%" })}{past.prev != null && <span className="ml-2">{formatNum(past.close - past.prev, { signed: true, digits: 2 })}</span>}</span> },
        ...(market === "CN" ? [{ key: "limit", label: "涨停", value: pastDay?.limit_up ? <span className="text-up">{pastBoards ?? "已涨停"}</span> : pastDay && !pastDay.missing ? "没涨停" : "—",
          delta: pastDay?.limit_up ? <>{pastDay.label && pastDay.label !== pastBoards && `${pastDay.label}，`}首封 <span className="num">{pastDay.first_seal?.slice(0, 5) ?? "—"}</span>，开板 <span className="num">{pastDay.broken_times ?? "—"}</span> 次</>
            : pastDay?.missing ? `这天的${missingText(pastDay)}` : dossier.data ? <>近 {dossier.data.window.length} 个交易日涨停 <span className="num">{dossier.data.limit_up_count}</span> 次</> : dossier.isError ? "短线档案没取到" : "取数中" }] : []),
        { key: "day", label: "回看日", value: <span className="num">{asOf.slice(0, 4) === today.slice(0, 4) ? asOf.slice(5) : asOf}</span>, delta: <button type="button" className="sp-link" onClick={backToLatest}>回到最新</button> },
      ]
      : [
        { key: "price", label: "最新价", value: <span className={`num ${sign}`}>{q?.price != null ? q.price.toFixed(digits) : "—"}</span>,
          delta: <span className={`num ${sign}`}>{q?.change_pct != null ? <>{formatNum(q.change_pct, { signed: true, unit: "%" })}{diff != null && <span className="ml-2">{formatNum(diff, { signed: true, digits })}</span>}</> : quotes.error ? "没取到" : quotes.settled === quoteCodes.join(",") ? "没有报价" : "取数中"}</span> },
        { key: "amount", label: "成交额", value: <span className="num">{formatNum(q?.amount_yuan, { scale: "auto", digits: 2 })}</span>, delta: <span>换手 <span className="num">{formatNum(q?.turnover_pct, { unit: "%" })}</span></span> },
        // 已经封在涨停价 / 跌停价上就直说，不写「距涨停 0.00%」
        atLimit.up ? { key: "limit", label: "涨跌停", value: <span className="text-up">{atLimit.up}</span>, delta: <span>涨停价 <span className="num">{formatNum(q?.limit_up, { digits: 2 })}</span></span> }
          : atLimit.down ? { key: "limit", label: "涨跌停", value: <span className="text-down">{atLimit.down}</span>, delta: <span>跌停价 <span className="num">{formatNum(q?.limit_down, { digits: 2 })}</span></span> }
          : { key: "limit", label: "距涨停", hint: "涨停价 ÷ 现价 − 1；距跌停 = 1 − 跌停价 ÷ 现价", value: <span className="num">{formatNum(gap.up, { unit: "%" })}</span>,
            delta: <span>距跌停 <span className="num">{formatNum(gap.down, { unit: "%" })}</span></span> },
      ]),
  ];
  // 深度研究、多空辩论的近况写在栏目名旁边
  const tabLabel = (key: StockTab) => asOf ? TAB_LABEL[key] : key === "research" && lastRun && !researchBusy ? `${TAB_LABEL.research} · ${shortDay(lastRun.started_at)}`
    : key === "debate" && lastDebate && !debateBusy ? `${TAB_LABEL.debate} · ${shortDay(lastDebate.ts)}` : TAB_LABEL[key];
  const watchStocks = watch.filter(code => code !== symbol && !recentStocks.some(r => r.id === code)).slice(0, 12);

  return <div className="sp-page" data-research={tab === "research" || tab === "debate" || undefined}>
    <PageHeader className="sp-head" titleClassName="sp-identity" actionsLabel="个股工具" actionsClassName="sp-actions"
      title={symbol ? (stockName || dossier.data?.name || symbol) : "个股"}
      status={symbol ? <>
            
            {(stockName || dossier.data?.name) && <span className="sp-code num">{symbol}</span>}
            {market && market !== "CN" && <span className="sp-tag">{MARKET_CN[market]}</span>}
            <StatusChip className="sp-status" detailLabel="报价状态"
              tone={asOf || quotes.error ? "warn" : quotes.polling ? "live" : "idle"}
              text={asOf ? "回看" : quotes.updatedAt != null ? "快照" : quotes.error ? "报价没取到" : "取数中"}
              meta={asOf ?? (quotes.updatedAt != null ? beijingText(quotes.updatedAt, "time") : undefined)}>
              {asOf ? <>
                <p>回看 <span className="num">{asOf}</span>：图表、档案和公告截到这一天，不显示最新报价。</p>
                <p><button type="button" className="sp-link" onClick={backToLatest}>回到最新</button></p>
              </> : <>
                <p>{"行情快照，不是逐笔实时"}</p>
                {quotes.updatedAt != null && <p className="text-3">{"快照"} <span className="num">{beijingText(quotes.updatedAt, "time")}</span>{!quotes.polling && " · 未轮询"}</p>}
                {quotes.error && <p className="text-warn">报价没取到，稍后自动重试。</p>}
              </>}
            </StatusChip>
          </> : undefined}
      actions={<>
        <SymbolSearch value={input} onChange={setInput} onPick={m => select(m.symbol, true)} onEnter={() => select(input)}
          placeholder={symbol ? "切换股票 / 代码 / 拼音" : "名称、代码、拼音"} ariaLabel="选择个股" title="A 股、港股（00700）和美股（AAPL）都可以" className="sp-search" />
        {symbol && <ToolbarGroup>
          <IconButton label={inWatch ? "查看自选" : "加入自选"} to={inWatch ? watchHref(symbol) : undefined} icon={inWatch ? <Check /> : <Plus />} busy={watchBusy} primary={!inWatch}
            disabled={watchState !== "ready" || watchBusy} onClick={inWatch ? undefined : () => void addWatch()}>
            <span className="sp-btn-text">{inWatch ? "查看自选" : watchBusy ? "保存中…" : "加入自选"}</span>
          </IconButton>
        </ToolbarGroup>}
      </>} />
    {symbol && !invalidDate && !futureDate && market === "CN" && <section aria-label="短线身份" className="sp-identity-line">
      <DossierChips d={dossier.data} onInspect={tab === "dossier" ? undefined : () => pickTab("dossier")} />
      {dossier.isError ? <p role="status" className="text-caption text-warn">{dossier.data ? "档案更新失败，保留上次读数。" : "短线档案没取到。"} <button type="button" className="sp-link" onClick={() => void dossier.refetch()}>重试</button></p>
        : !dossier.data && <p role="status" className="text-caption text-3">正在读取短线档案…</p>}
    </section>}
    {(recentStocks.length > 0 || watchStocks.length > 0) && <nav aria-label="快速切换" className="sp-recent">
      {recentStocks.length > 0 && <span className="text-3">最近</span>}
      {recentStocks.map(r => <button key={r.id} type="button" onClick={() => select(r.id)}>{r.label !== r.id ? r.label : r.id}</button>)}
      {watchStocks.length > 0 && <span className="text-3 sp-recent-sep">自选</span>}
      {watchStocks.map(code => <button key={`w-${code}`} type="button" onClick={() => select(code)}>{quotes.quotes[code]?.name || code}</button>)}
    </nav>}
    {watchMessage && <p role="status" className="text-caption text-2">{watchMessage}</p>}
    {watchState === "error" && <p role="alert" className="text-caption text-1 err-icon">自选没读到。 <button type="button" className="sp-link" onClick={retryWatch}>重试自选</button></p>}

    {invalidDate || futureDate ? <p role="alert" className="text-body text-1 err-icon">回看日无效或晚于今天。 <button type="button" className="sp-link" onClick={backToLatest}>回到最新</button></p>
      : !symbol ? <StartPage day={asOf ?? (td.verified ? latestClosedDay(td.calendar) ?? undefined : undefined)} calendarFailed={td.calendarState === "failed"} onPick={code => select(code, true)} />
      : <>
        <MetricStrip aria-label="这只的关键读数" items={band} className="sp-band" />
        {live && ledger.data && watchState==="ready" && !ledger.data.issues?.criterion?.length && !ledger.data.issues?.thesis?.length &&
          <StockFocus symbol={symbol} records={ledger.data.records} hide={hide}/>}
        <Tabs variant="nav" label="个股栏目" value={tab} onChange={pickTab} options={TAB_KEYS.map(key => ({
          key, label: tabLabel(key),
          badge: (key === "research" && researchBusy) || (key === "debate" && debateBusy) ? <Loader2 className="ml-1 inline h-3 w-3 animate-spin" aria-label="进行中" /> : undefined,
        }))} />

        <div hidden={tab !== "chart"} className="sp-grid">
          <section data-panel="chart" aria-label="行情图表" className="sp-main min-w-0">
            {market === "CN" && !asOf && <div className="mb-2"><SegmentedToggle label="图表" value={showMinute ? "minute" : "kline"} onChange={v => setChartMode(v)}
              options={[{ key: "minute", label: "分时" }, { key: "kline", label: "K 线" }]} /></div>}
            {showMinute ? <MinutePanel symbol={symbol} live={inSession} />
              : <KlineCard key={`${symbol}:${asOf ?? "latest"}`} symbol={symbol} asOf={asOf} onChartDay={asOf ? undefined : onChartDay}
                  limitUpDays={dossier.data?.days.filter(d => d.limit_up).map(d => ({ date: d.date, label: d.label }))} />}
          </section>
          <div className="sp-side">
            {market === "CN" && <section data-panel="dossier" aria-label="短线档案" className="panel min-w-0">
              <h2 className="sp-panel-head">短线档案<button type="button" className="sp-head-link" onClick={() => pickTab("dossier")}>完整档案 →</button></h2>
              <DossierSummary symbol={symbol} date={asOf} />
            </section>}
            {market === "CN" && !asOf && <section data-panel="mentors" aria-label="游资怎么看" className="panel min-w-0">
              <h2 className="sp-panel-head">游资怎么看</h2>
              <StockTakesCard symbol={symbol} />
            </section>}
            <section data-panel="events" aria-label="当日公告" className="panel min-w-0">
              <h2 className="sp-panel-head">当日公告{eventsDay && <span className="num text-caption font-normal text-3">{eventsDay}</span>}
                <InfoButton label="当日公告的来源">{eventsDay ? `${eventsDay} 披露 · ` : ""}巨潮资讯按日查询，未保留当时快照。</InfoButton></h2>
              <Events key={`${symbol}:${eventsDay ?? ""}`} symbol={symbol} asOf={eventsDay} historical={!!asOf} />
            </section>
            <section data-panel="plan" aria-label="我的观察" className="panel min-w-0">
              <h2 className="sp-panel-head">我的观察<Link className="sp-head-link" state={observationState} to={`/observations?symbol=${symbol}`}>建立观察条件<span aria-hidden="true"> →</span></Link></h2>
              <div className="p-3">
                {asOf ? <p className="text-caption text-3">观察记录是当前台账，没有留存回看日那天的状态。</p>
                  : watchState === "ready" ? <ThesisPanel key={symbol} symbol={symbol} name={stockName || undefined} />
                  : <p role="status" className="text-caption text-3">{watchState === "error" ? "个人台账没读到，重试后再编辑观察条件。" : "正在读取个人台账…"}</p>}
              </div>
            </section>
            {market === "CN" && live && <MyTrades symbol={symbol} />}
          </div>
        </div>

        <div hidden={tab !== "dossier"}>
          {mounted.has("dossier") && <DossierTab symbol={symbol} date={asOf} />}
        </div>

        <div hidden={tab !== "news"}>
          {mounted.has("news") && <StockNews symbol={symbol} asOf={asOf} />}
        </div>

        <div hidden={tab !== "fundamentals"} className="sp-stack">
          {mounted.has("fundamentals") && <>
            {/* 估值和市值放在这里：短线首屏不看，财报前后再看 */}
            <MetricStrip aria-label="估值" items={[
              { key: "pe", label: "市盈率（TTM）", value: <span className="num">{asOf ? "—" : formatNum(q?.pe_ttm)}</span>, delta: <span>市值 <span className="num">{!asOf && q?.mcap_yi != null ? `${formatNum(q.mcap_yi, { digits: 0 })}亿` : "—"}</span></span> },
            ]} />
            {/* 财报前瞻与复盘：下一份财报日、预期与预告，过去几次财报后的当天涨跌；数字全由 calc 算 */}
            {asOf ? <EarningsBriefCard symbol={symbol} asOf={asOf} onData={setEarn} /> : <EarningsBriefCard symbol={symbol} onData={setEarn} />}
            {/* 事件回看：A 股看业绩预告、增减持等，港股、美股看业绩公布 */}
            {asOf ? <EventStudyCard key={asOf} symbol={symbol} asOf={asOf} onData={setEvents} /> : <EventStudyCard symbol={symbol} onData={setEvents} />}
          </>}
        </div>

        {asOf && (tab==="research"||tab==="debate") && <p role="status" className="panel p-4 text-body text-2">研究和辩论按发起时的资料生成，无法还原 {asOf} 当时的完整证据。<button type="button" className="sp-link ml-2" onClick={backToLatest}>切换至最新资料，继续{tab === "debate" ? "辩论" : "研究"}</button></p>}
        <div hidden={!!asOf || tab !== "research"}>
          {mounted.has("research") && (live || researchBusy) && <StockResearch symbol={symbol} name={stockName} picked={picked.current.has(symbol)} active={live && tab === "research"}
            explicit={!!requested} onSymbol={code => setQuery({ symbol: code }, false)} onBusy={setResearchBusy} />}
        </div>

        <div hidden={!!asOf || tab !== "debate"}>
          {mounted.has("debate") && (live || debateBusy) && <Debate symbol={symbol} active={live && tab === "debate"} onBusy={setDebateBusy} name={stockName || dossier.data?.name || undefined} />}
        </div>
      </>}
    <Disclaimer />
  </div>;
}

const ladderBlocks = ["ladder"];

/** 首访没有最近访问或自选时，按最近已收盘日展示真实的天梯。切换日期及权限沿用复盘查询。 */
export function StartPage({ day, calendarFailed, onPick }: { day?: string; calendarFailed: boolean; onPick: (code: string) => void }) {
  const read = useMarketPanel<BoardLadderResult>("shortline_ladder", ladderBlocks, day);
  const ladder = read.state === "done" ? read.result?.ladder : undefined;
  const rows = ladder?.available ? ladder.levels?.flatMap(level => level.stocks) : undefined;
  return <section className="sp-start" aria-label="个股入口">
    <div className="flex flex-wrap items-baseline gap-3">
      <h2>{rows ? "涨停池" : "从一只股票开始"}</h2>
      {day && <span className="num text-caption text-2">{day}{read.state === "done" && read.settled === false && " · 未定稿"}</span>}
      {read.state === "done" && read.status === "partial" && <span className="text-caption text-warn">数据不全</span>}
    </div>
    {!day && calendarFailed ? <p role="status">交易日历未核实，涨停池暂不可用。</p>
      : read.state === "loading" ? <p role="status" className="text-caption text-3">正在读取涨停池…</p>
      : !rows ? <p role="status" className="text-body text-2">{ladder?.reason || read.why || "未取得涨停池。"} <button type="button" onClick={read.retry} className="sp-link">重试</button></p>
      : <StockPool rows={rows} onPick={onPick}/>}
  </section>;
}

export function StockPool({ rows, onPick }: { rows: LadderStock[]; onPick: (code: string) => void }) {
  const ordered = [...rows].sort((a,b) => b.boards - a.boards || (a.first_seal?.replaceAll(":", "") || "99").localeCompare(b.first_seal?.replaceAll(":", "") || "99") || a.code.localeCompare(b.code));
  return <div className="sp-pool">
    {[true, false].map(chain => {
      const entries = ordered.filter(stock => chain ? stock.boards > 1 : stock.boards === 1);
      const title = chain ? "连板股" : "首板股";
      return <section className="panel" key={title} aria-label={title}>
        <div className="sp-pool-line">
          <h3>{title} <span className="num text-3">{entries.length}</span></h3>
          <span>连板</span><span>首封</span><span>开板</span>
        </div>
        {entries.map(stock => <button key={stock.code} type="button" className="sp-pool-line" onClick={() => onPick(stock.code)}>
          <span><strong>{stock.name}</strong> <span className="num text-caption text-3">{stock.code}</span></span>
          <span className="num text-up">{stock.boards} 板</span>
          <span className="num">{hhmm(stock.first_seal?.replaceAll(":", ""))}</span>
          <span className="num">{stock.broken_times ?? "—"}</span>
          <ChevronRight size={14} aria-hidden="true"/>
        </button>)}
        {!entries.length && <p className="py-5 text-caption text-3">当日暂无{title}</p>}
      </section>;
    })}
  </div>;
}

/**
 * 预取个股页首屏的公开读数（侧栏入口悬停时调；不传代码就按本机记住的上次看的那只）：
 * 报价、日 K（前复权）、短线档案、抽屉同款分时和日线。只取公开行情，不碰自选、持仓、观察条件。
 */
export function prefetchStockPage(client: QueryClient, symbol?: string): void {
  const code = normalizeMarketSymbol(symbol ?? readLastStock(storageGet(LAST_KEY)).symbol ?? null);
  if (!code) return;
  void client.prefetchQuery(quoteQuery.options(code));
  void client.prefetchQuery(klineQuery.options({ symbol: code, period: "day", adjust: "qfq" }));
  if (/^\d{6}$/.test(code)) void client.prefetchQuery(dossierQuery.options({ symbol: code }));
  prefetchStockCharts(client, code);
}
