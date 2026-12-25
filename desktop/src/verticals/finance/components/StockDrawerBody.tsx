/**
 * 个股抽屉的正文（外壳在 StockDrawer.tsx，按需加载这一块）：平时的完整内容、盯盘回放时的精简内容。
 * 顺序：页头（名称、代码、现价、涨跌、板位、题材）→ 走势（分时 / 日 K，和个股页同一套图；盯盘回放时画到回放那一刻）→ 短线档案摘要（和个股页同一份）→ 游资怎么看 → 所属题材 → 页脚（多空辩论、深度研究、完整个股页、加入自选）。
 * 抽屉回答「这是谁」，个股页回答「它怎么走到今天」（见 lib/stockPage.ts 文件头）。板位、涨停原因自己取档案，不再靠打开它的列表传进来：
 * 从 ⌘K、自选、直接链接打开也有；列表传进来的（那一天的板位、原因）只在档案还没回来时先顶着。
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowUpRight, Check, Plus, X } from "lucide-react";

import { useQuery } from "@tanstack/react-query";
import { errorText } from "@/lib/query/client";
import { pollEvery } from "@/lib/query/pollRules";
import { quoteQuery } from "@/lib/stockQueries";
import { journeyHref } from "@/lib/workspaceJourney";
import { useDrawerReplayAt, stockPageHref, type StockMeta } from "@/lib/stockDrawer";
import { aShareCode, dailyQuery, themesQuery } from "@/lib/stockCharts";
import { dayReading, quoteAfter, quoteSessionDay, usesLiveQuote } from "@/lib/stockPage";
import { addWatch, loadWatch } from "@/lib/watchlist";
import { sessionPhaseNow } from "@/lib/tradingCalendar";
import { useTradingDay } from "@/lib/tradingDay";
import { useThemeCatalog } from "@/shortline/themeCatalog";
import { watchHref } from "@/lib/researchTools";
import { StockDrawerFooter } from "./StockDrawerFooter";
import { StockDrawerPrice } from "./StockDrawerPrice";
import { ToolLauncher } from "./ToolLauncher";
import { IconButton } from "./ui/IconButton";
import { Toolbar, ToolbarSeparator } from "./ui/Toolbar";
import { DrawerCharts } from "./StockDrawerCharts";
import { formatCombo } from "../../../core/lib/hotkeys";
import { StockTakesCard } from "@/mentor/StockTakesCard";
import { DossierSummary, hasDossier, useStockDossier } from "@/stock/Dossier";

/** 游资的看法说的是最新一天的盘：翻到往日时不摆，免得拿后来的话对过去的图；复盘当天点开照常有 */
export const takesShown = (day: string | undefined, latest: string): boolean => !day || day >= latest;

/** 所属题材先列几条，其余点「全部」展开 */
export const THEMES_SHOWN = 10;
type ThemeSourceRow = { name: string; level: 1 | 2; parent: string | null };
/**
 * 所属题材合在一起（同名只留一条，先来的说法为准）：从哪个页面点进来带的题材 → 近期涨停时的题材（短线档案）→
 * 自己在题材管理里加的 → 题材全集里成分股有它的（盯盘「全部题材」同一份名单）。
 */
export function drawerThemes(src: { context: readonly string[]; recent: readonly string[]; own: readonly string[]; all: readonly ThemeSourceRow[] }): { name: string; sub: string }[] {
  const out = new Map<string, string>();
  const put = (name: string, sub: string) => { if (name && !out.has(name)) out.set(name, sub); };
  for (const n of src.context) put(n, "");
  for (const n of src.recent) put(n, "近期涨停");
  for (const n of src.own) put(n, "我的题材");
  for (const t of src.all) put(t.name, t.level === 1 ? "行业" : t.parent ?? "");
  return [...out].map(([name, sub]) => ({ name, sub }));
}

// 独立分支，回放不挂载实时行情、当前题材或完整收盘档案。
export function StockDrawerBody(props: { symbol: string; meta: StockMeta; onClose: () => void }) {
  const at = useDrawerReplayAt(s => s.at);
  if (!at) return <DrawerBody {...props} />;
  return <>
    <header className="flex h-12 items-center gap-2 border-b border-line px-3">
      <h2 className="font-semibold text-1">{props.meta.name || props.symbol}</h2>
      <span className="num text-xs text-3">{props.symbol}</span>
      <IconButton className="ml-auto" label="关闭个股抽屉" icon={<X />} onClick={props.onClose} />
    </header>
    <div className="overflow-auto">
      <p className="num px-3 pt-3 text-sm text-2">回放 · {at.date} {at.clock}</p>
      {at.date && at.clock && <DrawerCharts symbol={props.symbol} day={at.date} />}
      <p className="px-3 py-2 text-caption text-3">仅显示当时可见走势，收盘前日 K 截至前一交易日。退出回放可查实时档案。</p>
    </div>
  </>;
}
function DrawerBody({ symbol, meta, onClose }: { symbol: string; meta: StockMeta; onClose: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  // 完整页面：带上下文打开的（题材页历史样本）带着那一天去个股页、能返回来源；其余是普通个股页
  const fullPage = meta.journey
    ? journeyHref(`/workbench?symbol=${encodeURIComponent(symbol)}${meta.date ? `&date=${encodeURIComponent(meta.date)}` : ""}`, location.pathname, location.search, { ...meta.journey, hash: location.hash })
    : stockPageHref(symbol);
  // 去了完整页就是同一只票的整页，抽屉收起来，不压在页面上
  const openFull = () => { onClose(); navigate(fullPage); };
  const td = useTradingDay();
  const { calendar } = td;
  const openedDay = meta.date ?? (td.pinned && !td.isLatest ? td.date : undefined);
  // 没带日子、或带的那天就是报价此刻说的那个交易日（盯盘带着今天，收盘后当天的复盘带着当天）：整个抽屉看此刻 —— 报价、盘中默认分时并订阅变更；
  // 更早的日子（往日的复盘，盘中翻看昨天的也算）是回看：价用那天的收盘（下面那张日 K 的同一份，不另取），图和档案截到那天。
  // 报价走统一查询层（lib/stockQueries.ts）：和个股页同一份，记住上一次——打开抽屉先摆上次的价，同时去取新的。
  // 交易时段里 15 秒刷一次；收盘后不刷
  const wantQuote = usesLiveQuote(openedDay, quoteSessionDay(calendar));
  const quoteRead = useQuery({ ...quoteQuery.options(symbol), enabled: wantQuote, refetchInterval: pollEvery<unknown>(() => (sessionPhaseNow(calendar) === "trading" ? 15_000 : false)) });
  const live = wantQuote && !quoteAfter(quoteRead.data?.quote_time, openedDay);
  const dossierDay = live ? undefined : openedDay;
  const dossier = useStockDossier(symbol, dossierDay);
  const boards = meta.boards ?? dossier.data?.streak ?? null;
  const quote = { q: live ? quoteRead.data ?? null : null, error: quoteRead.isError ? errorText(quoteRead.error) : null, loading: live && quoteRead.isPending };
  const code = aShareCode(symbol);
  const dailyRead = useQuery({ ...dailyQuery(code ?? ""), enabled: !live && !!code });
  const past = live ? null : dayReading(dailyRead.data?.bars, dossierDay);
  const pastDay = live ? null : dossier.data?.days.find((x) => x.date === dossierDay) ?? null;
  const [watching, setWatching] = useState(() => loadWatch().includes(symbol));
  const [watchMsg, setWatchMsg] = useState<string | null>(null);
  const { themes: catalog } = useThemeCatalog();

  const q = quote.q;
  const name = q?.name || meta.name || symbol;
  const themesQ = useQuery({ ...themesQuery(symbol), enabled: hasDossier(symbol) });
  const themeRows = useMemo(() => drawerThemes({
    context: meta.themes ?? [],
    recent: dossier.data?.themes.map((t) => t.tag) ?? [],
    own: catalog.filter((t) => t.stocks.some((s) => s.code === symbol)).map((t) => t.name),
    all: themesQ.data?.themes ?? [],
  }), [catalog, meta.themes, symbol, dossier.data, themesQ.data]);
  const themes = themeRows.map((t) => t.name);
  const [allThemes, setAllThemes] = useState(false);
  useEffect(() => setAllThemes(false), [symbol]);

  const [savingWatch, setSavingWatch] = useState(false);
  const addToWatch = async () => {
    if (savingWatch || watching) return;
    setSavingWatch(true);
    try { await addWatch(symbol); setWatching(true); setWatchMsg("已加入自选"); }
    catch (e) { setWatchMsg(e instanceof Error ? e.message : "没加上"); }
    finally { setSavingWatch(false); }
  };

  return <>
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line/70 pl-4 pr-2">
      <h2 className="min-w-0 truncate text-title font-semibold text-1">{name}</h2>
      <span className="num text-caption tracking-wide text-3">{symbol}</span>
      <Toolbar label="个股抽屉工具" className="ml-auto">
        <IconButton label="完整页面" shortcut={formatCombo("mod+enter")} icon={<ArrowUpRight />} tooltipAlign="end" onClick={openFull} />
        <ToolLauncher source="drawer" />
        <ToolbarSeparator />
        <IconButton label="关闭个股抽屉" shortcut="Esc" icon={<X />} tooltipAlign="end" onClick={onClose} />
      </Toolbar>
    </header>
    <div className="min-h-0 flex-1 overflow-auto">
      <section className="border-b border-line px-3 pb-3 pt-2">
        <StockDrawerPrice live={live} quote={q} quoteLoading={quote.loading} quoteError={quote.error}
          day={dossierDay} past={past} pastLoading={!live && !!code && dailyRead.isPending} pastLimitUp={pastDay?.limit_up} hasDaily={!!code}
          boards={boards} boardsTitle={meta.boards != null ? (meta.date ? `${meta.date} 的连板数` : undefined) : `${dossier.data?.date ?? ""} 的连板数`} />
        {themes.length > 0 && <div className="mt-2 flex flex-wrap gap-1">
          {themes.slice(0, 6).map((t) => (
            <Link key={t} to={`/shortline/themes?theme=${encodeURIComponent(t)}`} className="rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2 hover:bg-selected hover:text-1">{t}</Link>
          ))}
        </div>}
      </section>
      <DrawerCharts symbol={symbol} day={dossierDay} />
      {hasDossier(symbol) ? <section className="border-b border-line">
        <h3 className="px-3 pt-2 text-caption font-semibold text-2">短线档案</h3>
        {meta.reason && !dossier.data && <p className="px-3 pt-1.5 text-caption text-2">{meta.date ? `${meta.date.slice(5)} ` : ""}涨停原因：{meta.reason}</p>}
        <DossierSummary symbol={symbol} date={dossierDay} />
      </section> : null}
      {hasDossier(symbol) && takesShown(dossierDay, td.latest) && <section className="border-b border-line">
        <h3 className="px-3 pt-2 text-caption font-semibold text-2">游资怎么看</h3>
        <StockTakesCard symbol={symbol} />
      </section>}
      <section className="px-3 py-2">
        <h3 className="mb-1 text-caption font-semibold text-2">所属题材</h3>
        {themeRows.length
          ? <>
            <ul className="divide-y divide-line">{(allThemes ? themeRows : themeRows.slice(0, THEMES_SHOWN)).map((t) => <li key={t.name}>
              <Link to={`/shortline/themes?theme=${encodeURIComponent(t.name)}`} className="flex h-8 items-center justify-between gap-2 text-body text-1 hover:text-1">
                <span className="truncate">{t.name}</span>
                <span className="ml-auto shrink-0 text-caption text-3">{t.sub}</span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-3" strokeWidth={1.75} />
              </Link></li>)}</ul>
            {themeRows.length > THEMES_SHOWN && <button type="button" onClick={() => setAllThemes((v) => !v)} className="mt-1 h-7 text-caption text-2 hover:text-1">
              {allThemes ? "收起" : `全部 ${themeRows.length} 个`}
            </button>}
            {themesQ.data?.date && <p className="mt-1 text-micro text-3">{themesQ.data.source}，{themesQ.data.date} 的名单</p>}
          </>
          : themesQ.isPending && hasDossier(symbol)
            ? <div className="space-y-2 py-1" aria-label="读取中">{[0, 1, 2].map((i) => <span key={i} className="skeleton block h-5 w-2/3" />)}</div>
            : <p className="text-body text-3">{themesQ.data?.note ?? (themesQ.error ? `题材名单没读到：${themesQ.error instanceof Error ? themesQ.error.message : String(themesQ.error)}` : "没有记录。")}可以在题材管理里把它加进某个题材。</p>}
      </section>
    </div>
    <StockDrawerFooter symbol={symbol} meta={meta} onFull={openFull} fullTitle={formatCombo("mod+enter")}>
      {watching ? <Link to={watchHref(symbol)}><Check />查看自选</Link>
        : <button type="button" onClick={() => void addToWatch()} disabled={savingWatch}><Plus />{savingWatch ? "保存中…" : "加入自选"}</button>}
      {watchMsg && <span role="status" className={watching ? "sr-only" : "text-warn"}>{watchMsg}</span>}
    </StockDrawerFooter>
  </>;
}
