import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Check, Loader2, Plus, Search } from "lucide-react";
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
import { formatNum, signClass } from "./ui/numFormat";
import { announcementsQuery } from "../shortline/ThemeNews";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { refreshQueries } from "@/lib/query/cached";
import { backend, type RunListItem } from "../lib/backend";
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
import { TAB_KEYS, TAB_LABEL, landingSymbol, landingTab, latestRunOf, limitGap, readLastStock, type StockRoute, type StockTab } from "../lib/stockPage";
import { sessionPhaseNow } from "../lib/tradingCalendar";
import { DossierChips, DossierSummary, DossierTab, useStockDossier } from "../stock/Dossier";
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
      {asOf && <p className="text-3">{asOf} 披露 · 巨潮资讯按日查询，未保留当时快照</p>}
      {!asOf ? <p role="status" className="text-3">图表交易日还没取到；在图上点一天，或用 [ ] 翻到要看的交易日。</p>
        : result === null ? <p role="status" className="text-3">正在读取公告…</p>
        : result === "error" ? <p role="alert" className="text-1 err-icon">公告没取到。 <button type="button" className="underline decoration-line-strong underline-offset-2" onClick={retry}>重试</button></p>
        : result.length === 0 ? <p className="text-3">来源没返回这一天的公告。</p>
        : result.slice(0, 20).map((r, i) => <a key={`${r.url}:${i}`} href={/^https:\/\//.test(r.url) ? r.url : undefined} target="_blank" rel="noopener noreferrer" className="block border-b border-line pb-2 text-2 hover:text-1"><time className="mb-0.5 block num text-3">{r.date}</time>{r.title}</a>)}
      {!historical && <Link className="block text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/intel/filings?symbol=${symbol}`}>该股全部公告与新闻 →</Link>}
    </>}
  </div>;
}

export function StockPage({ route }: { route: StockRoute }) {
  const [params, setParams] = useSearchParams();
  const recents = useRecents();
  const [last] = useState(() => readLastStock(storageGet(LAST_KEY)));
  const requested = normalizeMarketSymbol(params.get("symbol"));

  // ── 自选（台账）
  const [watch, setWatch] = useState<string[]>([]);
  const [watchState, setWatchState] = useState<"loading" | "ready" | "error">("loading");
  const [watchRetry, setWatchRetry] = useState(0);
  const [watchBusy, setWatchBusy] = useState(false);
  const [watchMessage, setWatchMessage] = useState("");
  useEffect(() => {
    let active = true;
    setWatchState("loading");
    void backend.ledger().then(l => {
      if (!active) return;
      if (l.issues?.watch?.length) throw new Error("自选记录读取不完整");
      const codes = (l.records.watch ?? []).map(r => normalizeMarketSymbol(r.symbol)).filter((s): s is string => !!s);
      setWatch([...new Set(codes)]);
      setWatchState("ready");
    }).catch(() => { if (active) setWatchState("error"); });
    return () => { active = false; };
  }, [watchRetry]);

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
  const asOf = urlDate ?? (td.pinned && !td.isLatest ? td.date : undefined);
  const futureDate = !!asOf && asOf > today;
  const backToLatest = () => { setQuery({ date: null }); td.goLatest(); };
  const dossier = useStockDossier(symbol, asOf);
  const inSession = !asOf && sessionPhaseNow(td.calendar) === "trading";
  const [chartMode, setChartMode] = useState<"minute" | "kline" | null>(null);
  const showMinute = market === "CN" && (chartMode ?? (inSession ? "minute" : "kline")) === "minute" && !asOf;
  const [chartDays, setChartDays] = useState<Record<string, string | undefined>>({});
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
  const q = quotes.quotes[symbol];
  const name = q?.name || recents.find(r => r.kind === "stock" && r.id === symbol)?.label || "";
  const stockName = name && name !== symbol ? name : "";
  useEffect(() => { if (symbol) pushRecent({ kind: "stock", id: symbol, label: stockName || symbol, sub: symbol }); }, [symbol, stockName]);

  const addWatch = async () => {
    if (!symbol || watchState !== "ready" || watchBusy) return;
    setWatchBusy(true);
    try {
      await addWatchSymbol(symbol);
      setWatchMessage(`${symbol} 已加入自选`);
      setWatchRetry(n => n + 1);
    } catch { setWatchMessage(`${symbol} 加入自选失败，请重试。`); }
    finally { setWatchBusy(false); }
  };

  // ── 研究和辩论的近况（指标带用）：研究归档一次取 30 条；辩论读本机已同步的记录
  const [runs, setRuns] = useState<RunListItem[] | null>(null);
  const [, setRunsErr] = useState(false);
  const [researchBusy, setResearchBusy] = useState(false);
  const [debateBusy, setDebateBusy] = useState(false);
  useEffect(() => {
    let off = false;
    backend.runs(30).then(r => { if (!off) { setRuns(r); setRunsErr(false); } }, () => { if (!off) setRunsErr(true); });
    return () => { off = true; };
  }, [researchBusy]);
  const lastRun = runs && symbol ? latestRunOf(runs, symbol) : null;
  // 辩论记录在台账里：先读一次，辩论跑完再读（只取标题和时间，不碰成交、持仓）
  const [, setNotesRead] = useState(0);
  useEffect(() => { hydrateNotes().then(() => setNotesRead(n => n + 1), () => {}); }, [debateBusy]);
  const lastDebate = symbol ? loadNotes().filter(n => n.kind === "多空辩论" && n.title === `多空辩论 · ${symbol}`).sort((a, b) => b.ts - a.ts)[0] : undefined;

  // ── 栏目第一次点开才挂载
  const [mounted, setMounted] = useState<Set<StockTab>>(() => new Set([tab]));
  useEffect(() => { setMounted(previous => previous.has(tab) ? previous : new Set([...previous, tab])); }, [tab]);

  // ── 给 AI 的上下文（研究、辩论栏目各自登记）
  const [earn, setEarn] = useState<EarningsBriefResult | null>(null);
  const [events, setEvents] = useState<EventStudyData | null>(null);
  useAiPage({
    key: `stock:${symbol || "none"}`,
    title: symbol ? `个股 · ${stockName || symbol}` : "个股",
    context: (symbol
      ? `正在看：${stockName ? `${stockName}（${symbol}）` : symbol}`
        + (asOf ? `，回看 ${asOf}` : q?.price != null ? `，最新快照 ${q.price}${q.change_pct != null ? `（${q.change_pct > 0 ? "+" : ""}${q.change_pct}%）` : ""}` : "")
      : "还没选股票。")
      // 🔴 只拼正在看的这只的结果：慢请求回来时可能已经换了票
      + (earn && earn.symbol === symbol.toUpperCase() ? `\n\n个股财报(${earn.symbol}):\n${earningsSummary(earn).join("\n")}` : "")
      + (events && events.symbol === symbol ? `\n\n${eventContextText(events.result)}` : ""),
    suggestions: tab === "fundamentals"
      ? ["过去几次财报后的表现", "下一份财报要看什么", "有哪些值得留意的事件"]
      : ["这只最近的走势怎么样", "最近有什么公告", "下一份财报要看什么"],
  }, tab === "chart" || tab === "fundamentals");

  const origin = workspaceReturn(params.get("returnTo"));
  const observationState = origin?.split("?")[0] === "/shortline/themes" ? { themeOrigin: origin } : undefined;
  const inWatch = watch.includes(symbol);
  const recentStocks = recents.filter(r => r.kind === "stock" && r.id !== symbol).slice(0, 6);

  const gap = limitGap(q);
  const band: Metric[] = [
    ...(asOf ? [{ key: "day", label: "回看日", value: <span className="num">{asOf}</span>, delta: <button type="button" className="sp-link" onClick={backToLatest}>回到最新</button> }]
      : [
        { key: "price", label: "最新价", value: <span className={`num ${signClass(q?.change_pct)}`}>{q?.price != null ? q.price : "—"}</span>,
          delta: <span className={`num ${signClass(q?.change_pct)}`}>{q?.change_pct != null ? formatNum(q.change_pct, { signed: true, unit: "%" }) : quotes.error ? "没取到" : quotes.settled === quoteCodes.join(",") ? "没有报价" : "取数中"}</span> },
        { key: "amount", label: "成交额", value: <span className="num">{formatNum(q?.amount_yuan, { scale: "auto", digits: 2 })}</span>, delta: <span>换手 <span className="num">{formatNum(q?.turnover_pct, { unit: "%" })}</span></span> },
        { key: "limit", label: "距涨停", hint: "涨停价 ÷ 现价 − 1；距跌停 = 1 − 跌停价 ÷ 现价", value: <span className="num">{formatNum(gap.up, { unit: "%" })}</span>,
          delta: <span>距跌停 <span className="num">{formatNum(gap.down, { unit: "%" })}</span></span> },
      ]),
  ];
  // 深度研究、多空辩论的近况写在栏目名旁边
  const tabLabel = (key: StockTab) => key === "research" && lastRun && !researchBusy ? `${TAB_LABEL.research} · ${shortDay(lastRun.started_at)}`
    : key === "debate" && lastDebate && !debateBusy ? `${TAB_LABEL.debate} · ${shortDay(lastDebate.ts)}` : TAB_LABEL[key];
  const watchStocks = watch.filter(code => code !== symbol).slice(0, 12);

  return <div className="sp-page">
    <header className="sp-head">
      <div className="sp-identity">
        {symbol ? <>
          <h1>{stockName || dossier.data?.name || symbol}</h1>
          {(stockName || dossier.data?.name) && <span className="font-mono text-caption text-3">{symbol}</span>}
          {market && market !== "CN" && <span className="sp-tag">{MARKET_CN[market]}</span>}
          <span className="sp-status" title={asOf ? "回看：图表、档案和公告截到这一天" : "行情快照，不是逐笔实时"}>
            <i data-state={asOf ? "history" : quotes.error ? "error" : quotes.polling ? "live" : "idle"} aria-hidden="true" />
            {asOf ? <>回看 <span className="num">{asOf}</span></>
              : quotes.updatedAt != null ? <>快照 <span className="num">{beijingText(quotes.updatedAt, "time")}</span>{!quotes.polling && " · 未轮询"}</>
              : quotes.error ? "报价没取到" : "取数中"}
          </span>
        </> : <h1>个股</h1>}
      </div>
      <div className="sp-actions">
        <SymbolSearch value={input} onChange={setInput} onPick={m => select(m.symbol, true)} onEnter={() => select(input)}
          placeholder="切换股票 / 代码 / 拼音" ariaLabel="选择个股" title="A 股、港股（00700）和美股（AAPL）都可以" className="sp-search" />
        {symbol && <button type="button" className="sp-btn" disabled={watchState !== "ready" || watchBusy || inWatch} onClick={() => void addWatch()} aria-label={inWatch ? "已加入自选" : "加入自选"}>
          {inWatch ? <><Check size={14} strokeWidth={1.75} /><span className="sp-btn-text">已加入自选</span></> : watchBusy ? "保存中…" : <><Plus size={14} strokeWidth={1.75} /><span className="sp-btn-text">加入自选</span></>}
        </button>}
      </div>
    </header>
    {symbol && !invalidDate && !futureDate && market === "CN" && <section aria-label="短线身份" className="sp-identity-line">
      <DossierChips d={dossier.data} />
      {dossier.data ? <p className="text-body text-1">{dossier.data.sentence}</p>
        : dossier.isError ? <p className="text-caption text-3">短线档案没取到。</p>
        : <p role="status" className="text-caption text-3">正在串近 20 个交易日的涨停、题材和龙虎榜…</p>}
    </section>}
    {(recentStocks.length > 0 || watchStocks.length > 0) && <nav aria-label="快速切换" className="sp-recent">
      {recentStocks.length > 0 && <span className="text-3">最近</span>}
      {recentStocks.map(r => <button key={r.id} type="button" onClick={() => select(r.id)}>{r.label !== r.id ? r.label : r.id}</button>)}
      {watchStocks.length > 0 && <span className="text-3 sp-recent-sep">自选</span>}
      {watchStocks.map(code => <button key={`w-${code}`} type="button" onClick={() => select(code)}>{quotes.quotes[code]?.name || code}</button>)}
    </nav>}
    {watchMessage && <p role="status" className="text-caption text-2">{watchMessage}</p>}
    {watchState === "error" && <p role="alert" className="text-caption text-1 err-icon">自选没读到。 <button type="button" className="sp-link" onClick={() => setWatchRetry(n => n + 1)}>重试自选</button></p>}

    {invalidDate || futureDate ? <p role="alert" className="text-body text-1 err-icon">回看日无效或晚于今天。 <button type="button" className="sp-link" onClick={backToLatest}>回到最新</button></p>
      : !symbol ? <StartPage watch={watchState === "ready" ? watch : []} loading={watchState === "loading"} quotes={quotes.quotes} onPick={code => select(code)} />
      : <>
        <MetricStrip aria-label="这只的关键读数" items={band} className="sp-band" />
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
            <section data-panel="events" aria-label="当日公告" className="panel min-w-0">
              <h2 className="sp-panel-head">当日公告</h2>
              <Events key={`${symbol}:${asOf ?? chartDays[symbol] ?? ""}`} symbol={symbol} asOf={asOf ?? chartDays[symbol]} historical={!!asOf} />
            </section>
            <section data-panel="plan" aria-label="我的观察" className="panel min-w-0">
              <h2 className="sp-panel-head">我的观察<Link className="sp-head-link" state={observationState} to={`/observations?symbol=${symbol}`}>建立观察计划<span aria-hidden="true"> →</span></Link></h2>
              <div className="p-3">
                {asOf ? <p className="text-caption text-3">观察记录是当前台账，没有留存回看日那天的状态。</p>
                  : watchState === "ready" ? <ThesisPanel key={symbol} symbol={symbol} name={stockName || undefined} />
                  : <p role="status" className="text-caption text-3">{watchState === "error" ? "个人台账没读到，重试后再编辑观察条件。" : "正在读取个人台账…"}</p>}
              </div>
            </section>
            {market === "CN" && <MyTrades symbol={symbol} />}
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
            <EarningsBriefCard symbol={symbol} onData={setEarn} />
            {/* 事件回看：A 股看业绩预告、增减持等，港股、美股看业绩公布 */}
            <EventStudyCard symbol={symbol} onData={setEvents} />
          </>}
        </div>

        <div hidden={tab !== "research"}>
          {mounted.has("research") && <StockResearch symbol={symbol} name={stockName} picked={picked.current.has(symbol)} active={tab === "research"}
            explicit={!!requested} onSymbol={code => setQuery({ symbol: code }, false)} onBusy={setResearchBusy} />}
        </div>

        <div hidden={tab !== "debate"}>
          {mounted.has("debate") && <Debate symbol={symbol} active={tab === "debate"} onBusy={setDebateBusy} />}
        </div>
      </>}
    <Disclaimer />
  </div>;
}

/** 没选股票时：三步起步，主操作是搜一只；有自选就直接列出来点 */
function StartPage({ watch, loading, quotes, onPick }: { watch: string[]; loading: boolean; quotes: Record<string, { name?: string }>; onPick: (code: string) => void }) {
  return <section className="panel sp-start" aria-label="从一只股票开始">
    <h2>从一只股票开始</h2>
    <ol className="sp-steps">
      <li><b className="num">01</b><strong>搜一只</strong><p>页头输入代码、名称或拼音；任何页面按 ⌘K 也能直达。A 股、港股、美股都行。</p></li>
      <li><b className="num">02</b><strong>先看走势和公告</strong><p>K 线、当日公告、财报和事件回看，不用接 AI。</p></li>
      <li><b className="num">03</b><strong>要深挖再开研究或辩论</strong><p>六阶段研究和多空辩论用你接入的模型，报告里的数字都能追到出处。</p></li>
    </ol>
    <button type="button" className="sp-btn" data-primary="" onClick={() => document.querySelector<HTMLInputElement>('input[aria-label="选择个股"]')?.focus()}>
      <Search size={14} strokeWidth={1.75} />搜一只股票
    </button>
    {loading ? <p role="status" className="text-caption text-3">正在读取自选…</p> : watch.length > 0 && <div className="sp-recent">
      <span className="text-3">自选</span>
      {watch.slice(0, 12).map(code => <button key={code} type="button" onClick={() => onPick(code)}>{quotes[code]?.name || code}</button>)}
    </div>}
  </section>;
}
