/**
 * 盘面复盘的取数层（盘面信息流、沉浸式共用）。
 * 版面在 review/sections.tsx，各块是 review/blocks/ 下的独立组件；
 * 这里只负责按所选日取哪一份数据（当日整屏 / 收盘归档 / 历史按日取）。
 * 2026-12：「市场解读」（前端直连模型、数字不核对、不存版本）和早已不挂路由的「市场快照」页删掉，AI 解读统一走 /shortline/review。
 * section 里的 snapshot / report 两个取值和 standalone 分支暂留（盘面线的文件也引用 ReviewData），没有调用方。
 *
 * 日期与时段从 props 进来（day / recentDay / mode），换日期不再靠父组件 key 整树重挂：
 * 取数 effect 依赖所选日，旧日子晚回来的结果按序号丢弃；展开 / 折叠状态由 review/useFold 保留。
 */
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PageResult } from "@/lib/backend";
import type { GlobalIndex } from "@/lib/api";
import { ReviewTiersCard } from "@/components/ReviewTiersCard";
import { allowsPublishedHistory, parseBreadth, parseReview, type Breadth, type MarketReview } from "@/lib/marketReview";
import { historicalBreadthQuery } from "@/lib/historicalBreadth";
import { dailyIndicesQuery, dailyMarketQuery, dailyTiersQuery, peekArchivedMarket, type ReviewMode } from "@/lib/dailyReviewData";
import { archivedOverview, partsOf, useMarketOverview, type OverviewParts } from "@/lib/dailyMarketOverview";
import { errorText } from "@/lib/query/client";
import { refreshQueries } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { HistoricalFundsCards, FundsCards, verifiedEnvelope } from "../review/blocks/FundsCards";
import { ReviewSections, type ReviewSectionId, type SectionRenderer, type SectionSlots } from "../review/sections";
import { isModeRejected, resolveTense } from "../review/tense";

export type { ReviewSectionId };

export function closedReviewPage(base: PageResult, details: PageResult[]) {
  const day = base.context.review_date;
  const blocks = [base, ...details].flatMap(page => page.blocks.map(block => {
    if (block.status === "missing" || block.status === "failed") return block;
    if (day && page.context.review_date === day && !page.context.live && (
      block.business_date === day || (allowsPublishedHistory(block.id) && block.status === "partial" &&
        block.business_date && /^\d{4}-\d{2}-\d{2}$/.test(block.business_date) && block.business_date < day)
    )) return block;
    return { ...block, status: "missing" as const, envelope: {}, error: "缺少该复盘日核验过的数据。" };
  }));
  return { ...base, context: { ...base.context, realtime_matches_review_day: true }, mixed_ages: false, blocks };
}

/** 交给版面的数据：当日整屏、收盘归档、历史按日取三种来源归一成一份 */
export interface ReviewData {
  section: "snapshot" | "overview" | "report";
  /** live = 当日整屏；archived = 本机收盘归档；historical = 只能按日取的几块 */
  variant: "live" | "archived" | "historical";
  /** 按日取数的那几块用的日子（所选日 / 确认过的默认日）；还没确认时为 null */
  day: string | null;
  bizDay: string | null;
  page: PageResult | null;
  R: MarketReview;
  breadth: Breadth | null;
  breadthError: string;
  ovDone: boolean;
  /** 首屏三组查询（涨跌停与连板 / 涨跌面 / 指数与成交额）各自的进度；指标带每格和各面板按自己依赖的那组显示 */
  parts: OverviewParts;
  /** 用户要的是盘中，这一页只有收盘口径，已回落到最近收盘日（页面给说明条，不报错） */
  fellBack: boolean;
  pageErr: string | null;
  indicatorsDone: boolean;
  indicatorsError: string;
  fundsDone: boolean;
  liveAvailable: boolean;
  tiersCard: ReactNode;
  fundsCards: ReactNode;
  global: { indices: GlobalIndex[]; error: string | null; done: boolean };
  standalone: boolean;
  onRetry: () => void;
  /** 只重取没回来的那几组（已回来的走缓存），给单格 / 单面板的「重试」用 */
  onRetryParts: () => void;
  /**
   * 明细按需取：涨停分档（tiers）、昨日涨停 / 两融 / 估值（indicators）、行业资金 / 成交额榜 / 龙虎榜（funds）。
   * 信息流里这几块默认折叠或在页面靠后的位置，面板挂载时调一次 demand 才去取，不和首屏抢连接。
   * 没开 lazyDetails 的页面（市场快照、沉浸式）一进来就全取，demand 是空操作。
   */
  demand: (key: DetailKey) => void;
}
export type DetailKey = "tiers" | "indicators" | "funds";

function useMarketDetail(query: "review_indicators" | "review_funds", enabled: boolean, mode: ReviewMode,
  day: string | undefined, live: boolean | undefined) {
  const read = useQuery({ ...dailyMarketQuery.options({ view: mode, query, day: day ?? "" }), enabled: enabled && Boolean(day) });
  const detail = read.data;
  const matches = detail?.context.review_date === day && Boolean(detail?.context.live) === Boolean(live);
  const error = read.isError ? errorText(read.error)
    : detail && !matches ? "市场时段已变化，请刷新复盘日后再查看明细。" : "";
  return { data: matches ? detail! : null, error };
}

/** 历史日（没有当日整屏）：收盘涨跌分布与涨停分档按日取 */
function useHistoricalDay(day: string | null, archived: PageResult | undefined, enabled: boolean) {
  const client = useQueryClient();
  const breadthEnv = day ? verifiedEnvelope(archived, "breadth", day) : undefined;
  const snapshot = useMemo(() => parseBreadth(breadthEnv), [breadthEnv]);
  // 当日归档里有涨跌分布就不再取
  const breadth = useQuery({ ...historicalBreadthQuery.options(day ?? ""), enabled: enabled && Boolean(day) && !snapshot });
  const tiersOptions = dailyTiersQuery.options(day ?? "");
  const tiers = useQuery({ ...tiersOptions, enabled: enabled && Boolean(day) && !archived });
  const tiersError = tiers.isError ? errorText(tiers.error)
    : tiers.data && tiers.data.date !== day ? "返回的分档日期与所选复盘日不一致。" : "";
  return {
    breadth: (breadth.data?.date === day ? breadth.data : null) ?? snapshot,
    breadthError: breadth.isError ? errorText(breadth.error) : "",
    tiers: tiers.data?.date === day ? tiers.data : null, tiersError,
    tiersBusy: tiers.isFetching || (!!day && !tiers.data && !tiersError),
    retryTiers: () => { void refreshQueries(client, { queryKey: tiersOptions.queryKey, exact: true }); },
  };
}

type ControllerProps = {
  section: "snapshot" | "overview" | "report";
  /** 用户选的日子；不给 = 后端解析的默认那天 */
  selectedDay?: string;
  /** 这一屏应该是哪一天（所选日 / 默认复盘日）；业务日对不上时退回历史按日取 */
  expectedDay?: string | null;
  archived?: PageResult;
  /** 盘中 / 收盘：盘面默认收盘，快照页默认盘中 */
  mode?: ReviewMode;
  enabled?: boolean;
  historicalBreadth?: Breadth | null;
  /** 明细（分档 / 指标 / 资金）等面板要了再取 */
  lazyDetails?: boolean;
  /** 本机日历估的复盘日（useReviewDay）：业务日还没回来时明细先按它取，不等盘面三组回来 */
  hintDay?: string | null;
};

/** 当日整屏（或收盘归档）的取数与 AI 复盘流程 */
function useDailyMarket({ section, selectedDay, expectedDay, archived, mode: initialMode, enabled = true, historicalBreadth, lazyDetails = false, hintDay }: ControllerProps) {
  const client = useQueryClient();
  const [wanted, setWanted] = useState<Record<DetailKey, boolean>>({ tiers: !lazyDetails, indicators: !lazyDetails, funds: !lazyDetails });
  const demand = useCallback((key: DetailKey) => setWanted(prev => prev[key] ? prev : { ...prev, [key]: true }), []);
  const overview = section === "overview";
  const standalone = section === "snapshot";
  // 时态从外面（全局交易日）给就跟着外面；快照页自己切
  const [chosenMode, setChosenMode] = useState<ReviewMode>(standalone ? "live" : "close");
  const mode = initialMode ?? chosenMode;
  const fullQuery = standalone ? "market_snapshot" : "review";

  // 海外指数只在快照页取
  const global = useQuery({ ...dailyIndicesQuery.options(), enabled: enabled && standalone && !archived });
  const globalIdx = global.data ?? [];
  const globalErr = global.isError ? (global.error instanceof Error ? global.error.message : "全球指数获取失败") : null;
  const globalDone = !standalone || Boolean(archived) || !global.isPending || global.isError;

  // 盘面按组显示；每组的业务日和时段由服务端给出，合并时核对。市场报告继续从完整查询取得同一轮快照。
  // 默认要「今天·盘中」:盘中打开就是此刻的市场;盘前 / 收盘后 / 休市日后端不理会 live,照常给完整的一天
  const live = !archived && enabled;
  const groups = useMarketOverview(mode, selectedDay, live && overview);
  const full = useQuery({ ...dailyMarketQuery.options({ view: mode, query: fullQuery, day: selectedDay ?? "" }), enabled: live && !overview });
  const basePage: PageResult | null = archived ?? (overview ? groups.page : full.isError ? null : full.data ?? null);
  // 不吞:取不到这一屏 = 业务日与缺口保护都没了,必须让用户看见
  const pageErr = archived ? null : overview ? groups.error : full.isError ? errorText(full.error) : null;
  const ovDone = Boolean(archived) || (overview ? groups.done : full.isSuccess || full.isError);
  const parts: OverviewParts = archived ? partsOf("done") : overview ? groups.parts : partsOf(ovDone ? "done" : "loading");
  const pageFetching = !archived && (overview ? groups.fetching : full.isFetching);

  /** 这一屏在看哪一天 —— **只认 Core 给的业务日**（拿不到就是 null，不拿本地日期顶上） */
  const bizDay = basePage ? basePage.context.review_date ?? basePage.context.last_trading_day : null;
  const ctx = basePage?.context;
  const dayMatches = Boolean(bizDay && (!expectedDay || expectedDay === bizDay));
  // 业务日还没回来时，明细（指标 / 资金 / 分档）先按所选日或本机估的复盘日去取，和盘面三组同时发出；
  // 只在收盘口径的盘面上这么做（收盘明细按日取，日子对上就是同一个查询）。业务日回来对不上时以业务日为准
  const planDay = bizDay ?? (overview && mode === "close" && !archived ? selectedDay ?? hintDay ?? null : null);
  const planMatches = bizDay ? dayMatches : Boolean(planDay && (!expectedDay || expectedDay === planDay));
  const indicators = useMarketDetail("review_indicators", enabled && overview && !archived && planMatches && wanted.indicators,
    mode, planDay ?? undefined, ctx?.live);
  const funds = useMarketDetail("review_funds", enabled && overview && !archived && planMatches && wanted.funds,
    mode, planDay ?? undefined, ctx?.live);
  const pageMeta = useMemo(() => {
    if (!basePage || standalone) return basePage;
    const details = [indicators.data, funds.data].filter((entry): entry is PageResult => Boolean(entry));
    return closedReviewPage(basePage, details);
  }, [basePage, standalone, indicators.data, funds.data]);

  const R = useMemo(() => parseReview(pageMeta), [pageMeta]);

  /**
   * 涨停分档:要等业务日,按业务日取。复盘按钮只在业务日那天的分档取完(成功或失败)后才可用,
   * 不会拿上一轮、别的日子的分档去复盘。
   */
  const tiersWanted = enabled && Boolean(planDay) && planMatches && wanted.tiers;
  const tiersOptions = dailyTiersQuery.options(planDay ?? "");
  const tiersRead = useQuery({ ...tiersOptions, enabled: tiersWanted });
  const tiers = tiersWanted ? tiersRead.data ?? null : null;
  const tiersErr = tiersWanted && tiersRead.isError ? errorText(tiersRead.error) : "";
  const tiersLoading = tiersWanted && tiersRead.isFetching;
  // 业务日没拿到(这一屏失败)就没有分档可等;页面那块结束即可
  const tiersReady = bizDay ? !tiersWanted || (!tiersRead.isFetching && (tiersRead.isSuccess || tiersRead.isError)) : ovDone;
  const dataReady = globalDone && ovDone && tiersReady && !pageFetching;
  const indicatorsDone = overview ? Boolean(archived || indicators.data || indicators.error) : ovDone;
  const fundsDone = overview ? Boolean(archived || funds.data || funds.error) : ovDone;

  /** 刷新这一屏：屏上的盘面、明细、分档、海外指数都带 refresh=1 重取（view 和当前不同 = 切时态） */
  const loadPage = (refresh = false, view: ReviewMode = mode) => {
    if (archived) return;
    if (view !== mode) { setChosenMode(view); return; }
    const filters = { predicate: (q: { queryKey: readonly unknown[] }) => q.queryKey[0] === queryKeys.market.all[0]
      && (q.queryKey[1] === "page" || q.queryKey[1] === "tiers" || q.queryKey[1] === "indices") };
    if (refresh) void refreshQueries(client, filters);
    else void client.refetchQueries({ ...filters, type: "active" });
  };
  /** 单格 / 单面板的「重试」：已回来的组走缓存，没回来的那组重发 */
  const retryParts = () => { groups.retryMissing(); };

  const switchMode = (m: ReviewMode) => {
    if (m === mode || pageFetching) return;
    setChosenMode(m);
  };


  const tiersCard = (
    <ReviewTiersCard data={bizDay && tiers?.date === bizDay ? tiers : null} loading={tiersLoading || (!bizDay && !ovDone)} error={tiersErr}
      bizDay={bizDay} onRefresh={() => { if (bizDay) void refreshQueries(client, { queryKey: tiersOptions.queryKey, exact: true }); }} />
  );
  const { flow: F, turnover: TV } = R;
  const fundsCards = <FundsCards flow={F} turnover={TV} page={pageMeta} flowDone={fundsDone} turnoverDone={fundsDone} flowError={funds.error} turnoverError={funds.error} />;

  return {
    mode, switchMode, loadPage, retryParts, demand, bizDay, ctx, dayMatches, pageMeta, R, ovDone, parts, pageErr, dataReady,
    indicatorsDone, fundsDone, indicatorsError: indicators.error, tiersCard, fundsCards,
    breadth: historicalBreadth ?? R.breadth,
    global: { indices: globalIdx, error: globalErr, done: globalDone },
  };
}

export type MarketProps = { day?: string; recentDay?: string | null; mode?: ReviewMode; hintDay?: string | null };

/**
 * 盘面数据：所选日是最近复盘日（或没选）→ 当日整屏；更早的日子 → 本机收盘归档，没有归档就按日取能取的几块。
 * 返回一份 ReviewData 给版面，外加 AI 复盘的状态。
 */
export function useMarketReview({ day, recentDay, mode, section, lazyDetails, hintDay }: MarketProps & { section: ReviewData["section"]; lazyDetails?: boolean }) {
  const past = day && recentDay && day !== recentDay ? day : null;
  const archived = useMemo(() => past ? (section === "report" ? peekArchivedMarket(past, "review") : archivedOverview(past)) ?? undefined : undefined,
    // 归档是本机缓存的快照，只在换日时重读
    [past, section]);
  // 复盘的几个查询只有收盘口径：顶栏切到「盘中」时不把 live 传过去（后端会拒），回落到最近收盘日
  const tense = resolveTense(section, mode);
  const daily = useDailyMarket({
    section, selectedDay: day, expectedDay: day ?? recentDay, archived, mode: mode === undefined ? undefined : tense.mode, lazyDetails, hintDay,
  });
  // 业务日和所选日对不上（比如默认日变了）：退回按日取
  // 往日也走整屏:服务器按所选日期取(数据仓里备好的,秒回);只有业务日对不上时才退回按日取的几块
  const mismatch = (day ?? recentDay) && daily.bizDay && (day ?? recentDay) !== daily.bizDay ? (day ?? recentDay)! : null;
  // 往日走整屏后，只有本机收盘归档（缺涨跌分布等要补）或业务日对不上时才按日补取
  const histDay = (archived ? past : null) ?? mismatch;
  const historical = Boolean(mismatch);
  const hist = useHistoricalDay(histDay, archived, Boolean(histDay) && section !== "report");

  const variant: ReviewData["variant"] = historical ? "historical" : archived ? "archived" : "live";
  const dateDay = historical ? histDay : (day ?? recentDay ?? daily.bizDay) ?? null;
  const histTiersCard = <ReviewTiersCard data={hist.tiers} loading={hist.tiersBusy} error={hist.tiersError} bizDay={histDay} onRefresh={hist.retryTiers} />;
  const data: ReviewData = {
    section, variant, day: dateDay, bizDay: historical ? histDay : daily.bizDay,
    page: historical ? null : daily.pageMeta,
    R: historical ? parseReview(null) : daily.R,
    breadth: historical || archived ? hist.breadth : daily.breadth,
    breadthError: hist.breadthError,
    ovDone: historical ? Boolean(hist.breadth || hist.breadthError) : daily.ovDone,
    parts: historical ? { ...partsOf("done"), breadth: { state: hist.breadth ? "done" : hist.breadthError ? "error" : "loading", error: hist.breadthError || undefined } }
      : archived ? partsOf("done") : daily.parts,
    fellBack: tense.fellBack,
    // 时态被后端拒了（别处仍把 live 传过去）不当成取数失败：页面按回落处理
    pageErr: historical || isModeRejected(daily.pageErr) ? null : daily.pageErr,
    indicatorsDone: historical ? true : daily.indicatorsDone,
    indicatorsError: historical ? "" : daily.indicatorsError,
    fundsDone: historical ? true : daily.fundsDone,
    liveAvailable: !archived && !historical && Boolean(daily.ctx?.live_available),
    tiersCard: historical ? histTiersCard : daily.tiersCard,
    fundsCards: histDay ? <HistoricalFundsCards day={histDay} archived={archived} /> : daily.fundsCards,
    global: daily.global,
    standalone: section === "snapshot",
    onRetry: () => { void daily.loadPage(true); },
    onRetryParts: daily.retryParts,
    demand: daily.demand,
  };
  return { data, daily, historical, archived };
}

/** 盘面（复盘页的 6 段版面）：一份配置、三种数据来源 */
export function MarketOverview({ renderSection, slots, ...props }: MarketProps & { renderSection?: SectionRenderer; slots?: SectionSlots }) {
  const { data } = useMarketReview({ ...props, section: "overview" });
  return <ReviewSections data={data} renderSection={renderSection} slots={slots} />;
}



