import { CohortButton } from "@/shortline/CohortReview";
import { WorkspaceJourney } from "@/components/WorkspaceJourney";
import { useEffect, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import type { PageTab } from "@/components/ui/PageTabs";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { IconButton } from "@/components/ui/IconButton";
import { Switch } from "@/components/ui/Switch";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { Tooltip } from "@/components/ui/Tooltip";
import { useFeedStudio } from "@/shortline/customize/FeedStudio";
import { useFold } from "../review/useFold";
import { useMarketRefresh, useReviewDay } from "@/shortline/useReviewDay";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { ThemeWorkspace, prefetchThemes } from "@/shortline/ThemeWorkspace";
import { ONLY_CHANGES_KEY, ReviewBoard } from "@/shortline/ReviewBoard";
import { ReviewTab } from "@/shortline/ReviewTab";
import { WeeklyReviewTab } from "@/shortline/WeeklyReviewTab";
import { StatsFeed, prefetchStats } from "@/shortline/StatsFeed";
import { shortlinePageQuery } from "@/shortline/api";
import { PageActionSlotContext } from "@/shortline/pageActionSlot";
import { rhythmQuery } from "@/components/ReviewSentimentRhythm";
import { dailyMarketQuery } from "@/lib/dailyReviewData";
import { whenIdle } from "@/lib/query/idle";
import type { StatsChapterId } from "@/shortline/statsBoard";
import { navTitle } from "@/lib/nav";
import { reviewNavigation } from "@/lib/reviewNavigation";
import { reviewDayGuess, usePageTradingDay, useTradingDayStore } from "@/lib/tradingDay";
import { ImmersiveEntry } from "@/immersive/entry";
import { THEME_ROUTE } from "@/immersive/themeRoute";
import { STATS_ROUTE } from "@/immersive/statsRoute";

type Section = "today" | "themes" | "review" | "weekly" | "verify";
type Tab = Section | "weekreview" | "market-report" | "history" | "samples" | "structure";

const REPORTS: PageTab<Tab>[] = [
  { key: "review", label: "日报" }, { key: "weekreview", label: "周报" },
];
/** 历史与统计：四个旧分页合成一条信息流（StatsFeed），旧地址各自滚到那一章 */
const STATISTICS: Tab[] = ["weekly", "history", "samples", "structure"];
/** 已删掉的分页：旧链接换到现在承接它的分页（市场解读 → 日报） */
const MOVED: Record<string, Tab> = { "market-report": "review" };
const isTab = (v: string | undefined): v is Tab => v === "today" || v === "themes" || v === "verify"
  || REPORTS.some(option => option.key === v) || STATISTICS.includes(v as Tab);

/**
 * 复盘（跟着最新、收盘口径）要预取的公开读数：页头（定复盘日 + 情绪四项）、盘面三组、今日情绪那几块、情绪节奏。
 * 和 useReviewDay / ReviewBoard 同一批查询、同一份缓存；复盘日用本机日历估，估不出只预取不带日子的页头和盘面。
 * 全站预取（鼠标停在侧栏入口上）调它。
 */
export function prefetchReview(client: QueryClient) {
  void client.prefetchQuery(shortlinePageQuery.options({ query: "shortline", ids: ["emotion"], date: undefined }));
  for (const query of ["review_limits", "review_breadth", "review_trend"] as const) {
    void client.prefetchQuery(dailyMarketQuery.options({ view: "close", query, day: "" }));
  }
  const day = reviewDayGuess(undefined, useTradingDayStore.getState());
  if (!day) return;
  for (const [query, ids] of [["shortline_facts", ["facts"]], ["shortline_themes", ["themes", "firstboard"]], ["shortline_cycle", ["cycle"]], ["shortline_ladder", ["ladder"]]] as const) {
    void client.prefetchQuery(shortlinePageQuery.options({ query, ids: [...ids], date: day }));
  }
  void client.prefetchQuery(rhythmQuery.options(day));
}

/** 选的日子不能复盘:整页一句话说清,不在每一块里各报一遍 */
function BadDay({ why, onReset }: { why: string; onReset: (() => void) | null }) {
  return (
    <div className="panel p-6 text-body">
      <p role="status" className="font-medium text-1">{why}，这一天没有可复盘的盘面。</p>
      <p className="mt-1 text-2">换一个交易日再看{onReset && <>，或 <button type="button" onClick={onReset} className="text-1 underline underline-offset-2">回到默认的复盘日</button></>}。</p>
    </div>
  );
}


/**
 * 情绪复盘:短线情绪的温度、钱亏在哪、钱在哪些题材。
 * 看哪一天、盘中还是收盘由全局交易日（顶栏交易日条，useTradingDay）说了算；它和地址里的 `?date=&mode=` 双向同步，旧链接照常用。
 * 跟着「最新」时不带日期去取，用后端算的业务日（盘中看上一个交易日，收盘后看当天）。
 * 🔴 屏上的日期一律用后端回来的那天,不用浏览器本地"今天"。
 */
export function Shortline() {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const requested = params.get('date');
  const backToInbox = () => {
    const origin = location.state?.inboxReturn;
    // Only the state attached by an inbox message authorizes history back.
    // External links have no such state and must not navigate off the app.
    if (origin?.source === 'inbox-message' && typeof origin.key === 'string') navigate(-1);
    else navigate('/inbox');
  };
  // 换日子不再整页重挂：盘面按日重取、丢弃旧日结果（useMarketReview），表头按序号只认最后一次
  return <>{params.get('reminder') && <p role="note" className="mb-3 text-body text-2">{params.get('reminder')==='premarket'?`提醒日 ${params.get('reminderDay')??'未记录'}；前一交易日样本 ${requested}`:`收盘摘要业务日 ${requested}；此页展示历史情绪，完整摘要请返回原消息。`} <button type="button" onClick={backToInbox} className="text-primary underline">返回提醒</button></p>}<ReviewWorkspace /></>;
}
function ReviewWorkspace() {
  const { tab: rawTab } = useParams();
  const moved = rawTab ? MOVED[rawTab] : undefined;
  const tab: Tab = moved ?? (isTab(rawTab) ? rawTab : "today");
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  // 旧地址换成新分页的地址（保留 ?date= 等上下文），后退不再回到已删的分页
  useEffect(() => {
    if (moved) navigate({ pathname: `/shortline/${moved}`, search: location.search }, { replace: true, state: location.state });
  }, [moved, navigate, location.search, location.state]);
  const td = usePageTradingDay();
  const reports = REPORTS.some(option => option.key === tab);
  const statistics = STATISTICS.includes(tab);
  // 跟着最新 → 不带日期（后端默认复盘日）；钉了某天 → 那天
  const date = td.pinned ? td.date : undefined;
  const live = td.mode === "intraday" && !date;

  const { head, defaultDay, day, panels, headBusy, bad, noDay } = useReviewDay({ date, blocks: tab === "today" });
  // 只有未指定日期、默认复盘日解析失败时才查定稿归档，永远不替换用户选定的日期。
  // 刷新:屏上(当前分页)的行情查询都带 refresh=1 重取;按钮转不转看还有没有行情查询在取
  const { busy, refresh } = useMarketRefresh();

  // 回到默认复盘日：交给全局交易日（顺带清掉 sampleDate / 提醒上下文，见 paramsForTradingDay）
  const resetDay = () => td.goLatest();
  const pickTab = (t: Tab, focusVerifyPlan = false, theme?: string) => {
    if (t === tab) return;
    const { to, replace, state } = reviewNavigation(t === "today" ? "/shortline" : `/shortline/${t}`, params.toString(), location.state,
      { theme, focusVerifyPlan, day });
    navigate(to, { replace, state });
  };
  // 历史与统计是一条信息流：点目录换章只改地址里的章节（替换当前记录，后退不在章节之间来回跳）
  const pickChapter = (t: StatsChapterId) => {
    if (t === tab) return;
    const { to, state } = reviewNavigation(`/shortline/${t}`, params.toString(), location.state, { day });
    navigate(to, { replace: true, state });
  };

  // 进复盘以后空闲里顺手把统计和题材的公开读数取好：点过去直接有数
  const client = useQueryClient();
  useEffect(() => {
    if (!day || bad || noDay) return;
    return whenIdle(() => {
      if (!STATISTICS.includes(tab)) prefetchStats(client, day);
      if (tab !== "themes") prefetchThemes(client, day);
    });
  }, [client, day, bad, noDay, tab]);

  const ctx = head?.context;
  // 复盘日先用本机日历估的（useReviewDay），不等页头回来：各分页的查询和页头同时发出
  const viewProps = day ? { day } : null;
  // Default market queries resolve their own trading date. Only a user-selected date
  // needs the calendar check before choosing the current or historical view.
  const marketReady = !date || Boolean(day);
  const themeView = tab === "themes";
  // 「只看变化」的开关在页头工具栏里，状态交给信息流（章节条一行只留章节）
  const [onlyChanges, setOnlyChanges] = useFold(ONLY_CHANGES_KEY, false);
  const boardShown = tab === "today" && marketReady && !bad && !noDay;
  const themeShown = themeView && viewProps && !bad && !noDay && params.get("themeView") !== "manage";
  const studio = useFeedStudio(boardShown ? "market" : themeShown ? "theme" : statistics && viewProps && !bad && !noDay ? "stats" : null);
  // 历史与统计的深链接会跳过页头，进入章节后仍能从吸顶目录打开同一份草稿。
  const stickyCustomize = <span className="ps-sticky">{studio.button}</span>;
  const [reviewSlot, setReviewSlot] = useState<HTMLDivElement | null>(null);
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  const refreshButton = <IconButton label="刷新" hint="重新取当前分页" icon={<RefreshCw />} busy={busy} disabled={busy} onClick={() => void refresh()} />;
  /* 日期、「同日盘中」「回到默认」已由顶栏交易日条接管（◀ ▶ / 盘中｜收盘 / 最新） */
  const reviewActions = <>
    {studio.button}
    {boardShown && <ToolbarGroup>
      {day && <CohortButton day={day}/>}
      <Tooltip label="只看变化" hint="只显示与前一交易日相比有显著变化的读数和面板"><Switch on={onlyChanges} onChange={setOnlyChanges}>只看变化</Switch></Tooltip>
    </ToolbarGroup>}
    <ToolbarGroup>{refreshButton}</ToolbarGroup>
    {boardShown && <ToolbarGroup><ImmersiveEntry primary /></ToolbarGroup>}
    {/* 历史与统计的全屏看板入口：和盘面、题材一样是页头的主按钮（原来是章节条右角的一个小图标） */}
    {statistics && viewProps && !bad && !noDay && <ToolbarGroup>
      <ImmersiveEntry primary route={STATS_ROUTE} group="历史与统计" description="历史与统计看板（全屏）"
        title="全屏看板：总览 / 近 5 天 / 情绪历史 / 涨停样本 / 结构变化 5 个场景，←/→ 切换，空格自动巡航" />
    </ToolbarGroup>}
    {/* AI 解读（日报 / 周报 / 次日验证）的主操作「让 AI 复盘」「写周报」画到这里（shortline/pageActionSlot.tsx） */}
    {(reports || tab === "verify") && <div ref={setActionSlot} className="toolbar-group review-run-slot" style={{ gap: 10 }} />}
  </>;

  return (
    <div className={themeView ? "theme-review-page" : undefined}>
      {themeView
        /* 题材页是固定高度的两栏工作台：页头同一套（标题 + 一条工具栏：刷新、主按钮「沉浸式」），只是下边距收紧（themeReviewDesk.css） */
        ? <PageHeader title="题材" actionsLabel="题材工具" actions={<>
            {studio.button}
            <ToolbarGroup>{refreshButton}</ToolbarGroup>
            {viewProps && !bad && !noDay && new URLSearchParams(location.search).get("themeView") !== "manage" && <ToolbarGroup>
              <ImmersiveEntry primary route={THEME_ROUTE} group="题材" description="题材看板（全屏）"
                title="全屏看板：总览 / 轮动 / 详情 / 消息 4 个场景，←/→ 切换，J/K 换题材，空格自动巡航" />
            </ToolbarGroup>}
          </>} />
        : <>
        <WorkspaceJourney date={day} />
        <PageHeader className={boardShown ? "market-header" : undefined} status={boardShown ? <div className="market-heading" ref={setReviewSlot} /> : undefined} title={tab === "today" ? "市场复盘" : navTitle(`/shortline/${tab}`)} subtitle={headBusy && !day ? "正在确定复盘日…" : !date ? ctx?.review_reason : undefined} actions={reviewActions} actionsLabel="复盘工具" />
      </>}

      {studio.dialog}
      {head?.contextError && !noDay && (
        <p className="mb-3 text-caption alert-error">
          没拿到交易日历：{head.contextError}。{date ? "按你选的日期去取。" : "在顶栏交易日条上选一个日期再看。"}
        </p>
      )}
      {reports && (
        <div className="mb-4">
          <SegmentedToggle label="报告类型" value={tab} options={REPORTS} onChange={pickTab} />
        </div>
      )}

      <PageActionSlotContext.Provider value={reports || tab === "verify" ? actionSlot : null}>
      {bad ? <BadDay why={bad} onReset={date ? resetDay : null} />
        : noDay ? <p role="status" className="panel p-6 text-body text-2">没拿到复盘日（{noDay}），先不取数。在顶栏交易日条上选一个日期再看，或点右上角刷新重试。</p>
        : tab === "today" && marketReady ? <ReviewBoard actions={stickyCustomize} panelLayout={studio.layout} heading={reviewSlot} day={day} date={date} recentDay={live ? null : defaultDay ?? td.latest} mode={live ? "live" : "close"} panels={panels}
            onThemes={tag => pickTab("themes", false, tag)} onVerify={() => pickTab("verify", true)} onlyChanges={onlyChanges} />
        : !viewProps ? <p role="status" className="panel p-6 text-body text-3">正在确定复盘日…</p>
        : tab === "themes" ? <ThemeWorkspace panelLayout={studio.layout} key={day} {...viewProps} />
        : tab === "review" ? <ReviewTab key={day} {...viewProps} />
        : tab === "weekreview" ? <WeeklyReviewTab key={day} {...viewProps} />
        : statistics ? <StatsFeed actions={stickyCustomize} panelLayout={studio.layout} key={day} {...viewProps} chapter={tab as StatsChapterId} onChapter={pickChapter} />
        : tab === "verify" ? <ReviewTab key={day} {...viewProps} jumpToPlan focusPlan={Boolean(location.state?.focusVerifyPlan)} />
        : null}
      </PageActionSlotContext.Provider>

      <Disclaimer />
    </div>
  );
}
