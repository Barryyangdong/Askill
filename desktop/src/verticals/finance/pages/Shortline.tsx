import { WorkspaceJourney } from "@/components/WorkspaceJourney";
import { useEffect } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import type { PageTab } from "@/components/ui/PageTabs";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { cn } from "@/lib/utils";
import { useMarketRefresh, useReviewDay } from "@/shortline/useReviewDay";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { ThemeWorkspace } from "@/shortline/ThemeWorkspace";
import { ReviewBoard } from "@/shortline/ReviewBoard";
import { ReviewTab } from "@/shortline/ReviewTab";
import { WeeklyReviewTab } from "@/shortline/WeeklyReviewTab";
import { StatsFeed } from "@/shortline/StatsFeed";
import type { StatsChapterId } from "@/shortline/statsBoard";
import { navTitle } from "@/lib/nav";
import { reviewNavigation } from "@/lib/reviewNavigation";
import { usePageTradingDay } from "@/lib/tradingDay";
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

  const ctx = head?.context;
  const viewProps = day && !headBusy ? { day } : null;
  // Default market queries resolve their own trading date. Only a user-selected date
  // needs the calendar check before choosing the current or historical view.
  const marketReady = !date || Boolean(day);
  const themeView = tab === "themes";
  const reviewActions = <>
    {/* 日期、「同日盘中」「回到默认」已由顶栏交易日条接管（◀ ▶ / 盘中｜收盘 / 最新） */}
    <button type="button" onClick={() => void refresh()} disabled={busy}
      className="inline-flex h-7 items-center gap-1 rounded border border-line-strong px-2 text-caption text-2 transition-colors hover:bg-layer hover:text-1 disabled:opacity-50"
      aria-label="刷新" title="重新取当前分页"><RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} />{!themeView && "刷新"}</button>
  </>;

  return (
    <div className={themeView ? "theme-review-page" : undefined}>
      {themeView ? <header className="theme-review-toolbar">
        <h1>题材</h1>
        <div className="theme-review-actions">
          {viewProps && !bad && !noDay && new URLSearchParams(location.search).get("themeView") !== "manage" && <ImmersiveEntry route={THEME_ROUTE} group="题材" description="题材看板（全屏）"
            title="全屏看板：总览 / 轮动 / 详情 / 消息 4 个场景，←/→ 切换，J/K 换题材，空格自动巡航" />}
          {reviewActions}
        </div>
      </header> : <>
        <WorkspaceJourney date={day} />
        <PageHeader title={navTitle(tab === "today" ? "/shortline" : `/shortline/${tab}`)} subtitle={headBusy && !day ? "正在确定复盘日…" : !date ? ctx?.review_reason : undefined} actions={reviewActions} />
      </>}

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

      {bad ? <BadDay why={bad} onReset={date ? resetDay : null} />
        : noDay ? <p role="status" className="panel p-6 text-body text-2">没拿到复盘日（{noDay}），先不取数。在顶栏交易日条上选一个日期再看，或点右上角刷新重试。</p>
        : tab === "today" && marketReady ? <ReviewBoard day={day} date={date} recentDay={live ? null : defaultDay ?? td.latest} mode={live ? "live" : "close"} panels={panels}
            onThemes={tag => pickTab("themes", false, tag)} onVerify={() => pickTab("verify", true)}
            actions={<ImmersiveEntry />} />
        : !viewProps ? <p role="status" className="panel p-6 text-body text-3">正在确定复盘日…</p>
        : tab === "themes" ? <ThemeWorkspace key={day} {...viewProps} />
        : tab === "review" ? <ReviewTab key={day} {...viewProps} />
        : tab === "weekreview" ? <WeeklyReviewTab key={day} {...viewProps} />
        : statistics ? <StatsFeed key={day} {...viewProps} chapter={tab as StatsChapterId} onChapter={pickChapter}
            actions={<ImmersiveEntry route={STATS_ROUTE} group="历史与统计" description="历史与统计看板（全屏）"
              title="全屏看板：总览 / 近 5 天 / 情绪历史 / 涨停样本 / 结构变化 5 个场景，←/→ 切换，空格自动巡航" />} />
        : tab === "verify" ? <ReviewTab key={day} {...viewProps} jumpToPlan focusPlan={Boolean(location.state?.focusVerifyPlan)} />
        : null}

      <Disclaimer />
    </div>
  );
}
