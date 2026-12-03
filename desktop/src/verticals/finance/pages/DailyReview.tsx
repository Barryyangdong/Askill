/**
 * 盘面复盘的取数层与三个入口（盘面 / 市场解读 / 市场快照）。
 * 版面在 review/sections.tsx（一份 6 段配置，三处共用），各块是 review/blocks/ 下的独立组件；
 * 这里只负责：按所选日取哪一份数据（当日整屏 / 收盘归档 / 历史按日取）、AI 复盘的流程，和三种页面外壳。
 *
 * 日期与时段从 props 进来（day / recentDay / mode），换日期不再靠父组件 key 整树重挂：
 * 取数 effect 依赖所选日，旧日子晚回来的结果按序号丢弃；展开 / 折叠状态由 review/useFold 保留。
 */
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PageResult } from "@/lib/backend";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { RefreshCw, SquareTerminal } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { noRemoteImages } from "../../../core/ai/noRemoteImages";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { Panel } from "@/components/ui/Panel";
import { Notice } from "@/components/ui/Notice";
import { Button } from "@/components/ui/Button";
import { ApiError, type GlobalIndex } from "@/lib/api";
import { hasLlm, chatStream } from "@/lib/llm";
import { SaveNoteButton } from "@/components/ui/SaveNoteButton";
import { ReviewTiersCard } from "@/components/ReviewTiersCard";
import { TIER_PROMPT_RULES, tiersSummary } from "@/lib/reviewTiers";
import { allowsPublishedHistory, parseBreadth, parseReview, reviewLines, type Breadth, type MarketReview } from "@/lib/marketReview";
import { historicalBreadthQuery } from "@/lib/historicalBreadth";
import { dailyIndicesQuery, dailyMarketQuery, dailyTiersQuery, peekArchivedMarket, type ReviewMode } from "@/lib/dailyReviewData";
import { archivedOverview, partsOf, useMarketOverview, type OverviewParts } from "@/lib/dailyMarketOverview";
import { errorText } from "@/lib/query/client";
import { refreshQueries } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";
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
};

/** 当日整屏（或收盘归档）的取数与 AI 复盘流程 */
function useDailyMarket({ section, selectedDay, expectedDay, archived, mode: initialMode, enabled = true, historicalBreadth, lazyDetails = false }: ControllerProps) {
  const client = useQueryClient();
  const [wanted, setWanted] = useState<Record<DetailKey, boolean>>({ tiers: !lazyDetails, indicators: !lazyDetails, funds: !lazyDetails });
  const demand = useCallback((key: DetailKey) => setWanted(prev => prev[key] ? prev : { ...prev, [key]: true }), []);
  const overview = section === "overview";
  const standalone = section === "snapshot";
  // 时态从外面（全局交易日）给就跟着外面；快照页自己切
  const [chosenMode, setChosenMode] = useState<ReviewMode>(standalone ? "live" : "close");
  const mode = initialMode ?? chosenMode;
  const fullQuery = standalone ? "market_snapshot" : "review";
  const [reviewText, setReview] = useState<{ mode: ReviewMode; text: string }>({ mode, text: "" });
  /** 换时态后旧复盘不再显示 */
  const review = reviewText.mode === mode ? reviewText.text : "";
  /** 这份复盘是按哪个业务日的数据写的：刷新后业务日可能变，保存和显示都按写的那天（审计第三轮 C4） */
  const [reviewDay, setReviewDay] = useState<string | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewErr, setReviewErr] = useState<string | null>(null);
  const [needConfig, setNeedConfig] = useState(false);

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
  const indicators = useMarketDetail("review_indicators", enabled && overview && !archived && dayMatches && wanted.indicators,
    mode, bizDay ?? undefined, ctx?.live);
  const funds = useMarketDetail("review_funds", enabled && overview && !archived && dayMatches && wanted.funds,
    mode, bizDay ?? undefined, ctx?.live);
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
  const tiersWanted = enabled && Boolean(bizDay) && dayMatches && wanted.tiers;
  const tiersOptions = dailyTiersQuery.options(bizDay ?? "");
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
    if (archived || reviewLoading) return;
    if (view !== mode) { setChosenMode(view); return; }
    const filters = { predicate: (q: { queryKey: readonly unknown[] }) => q.queryKey[0] === queryKeys.market.all[0]
      && (q.queryKey[1] === "page" || q.queryKey[1] === "tiers" || q.queryKey[1] === "indices") };
    if (refresh) void refreshQueries(client, filters);
    else void client.refetchQueries({ ...filters, type: "active" });
  };
  /** 单格 / 单面板的「重试」：已回来的组走缓存，没回来的那组重发 */
  const retryParts = () => { if (!reviewLoading) groups.retryMissing(); };

  const switchMode = (m: ReviewMode) => {
    if (m === mode || pageFetching || reviewLoading) return;
    setChosenMode(m);
  };

  const runReview = async () => {
    // Ref also covers a refresh click before React commits the pending flags.
    if (!dataReady || !bizDay || reviewLoading) return;
    setReviewErr(null);
    setNeedConfig(false);
    if (!hasLlm()) { setNeedConfig(true); return; }
    setReviewLoading(true);
    setReview({ mode, text: "" });
    setReviewDay(bizDay);
    const prompt =
      "请根据这一屏的客观数据（含业务日与各块读法护栏）做一次市场复盘。\n" +
      "按这个顺序写：① 市场处在什么状态（涨跌面、成交量与均值比、指数在中长期均线的什么位置）；② 短线情绪（涨停 / 跌停 / 炸板、昨日涨停今日表现、晋级）；" +
      "③ 中长线（各指数 20 / 60 / 250 日涨跌、离一年高点、两融变化、估值和国债收益率的差）；④ 资金去了哪（行业资金、成交额居前、龙虎榜）。\n" +
      "🔴 硬要求：① 标了【缺口】的块**不要就它下任何结论**，如实说这块没取到；" +
      "② 引用数字时带上它的读法护栏（【读法·xx】那几行），不要把口径丢掉；标了「此刻快照」的块和业务日不是同一天，要说明；" +
      "③ 只做客观陈述与多视角分析，不预测涨跌、不推荐任何标的、不构成投资建议；" +
      TIER_PROMPT_RULES;
    try {
      await chatStream([{ role: "user", content: prompt }], `大盘数据：${dataSummary}`, {
        onDelta: (t) => setReview((r) => ({ ...r, text: r.text + t })),
      });
    } catch (e) {
      setReviewErr(e instanceof ApiError ? e.message : "复盘失败");
    } finally {
      setReviewLoading(false);
    }
  };

  /**
   * 喂给 AI 的那份数据:整屏结构化事实 + 每块的读法护栏与状态 + 数据日。
   * 🔴 只给数字不给读法，等于让模型替上游打包票;块没取到写【缺口】,空着会被读成"今天没有"。
   */
  const dataSummary = (() => {
    if (overview) return "";
    const lines: string[] = [];
    if (!dataReady) lines.push("【加载中】本轮数据尚未全部返回。不要据此作整屏复盘，等待加载结束。");
    if (ovDone && (pageErr || !pageMeta)) lines.push(`【缺口】这一屏没取到${pageErr ? `（${pageErr}）` : ""}，业务日和各块数据都不可用，不要下结论。`);
    if (ctx?.review_date) lines.push(`【业务日】${ctx.review_date}（${ctx.review_reason ?? ctx.session_phase}）`);
    if (pageMeta?.mixed_ages) {
      // 只说"跨了业务日"是**不可操作**的 —— 把各块的取数时刻一并给出，模型才能限定"这条是几点的"。
      const stamps = pageMeta.blocks
        .filter((b) => b.fetched_at)
        .map((b) => `${b.title} ${b.fetched_at!.slice(0, 16).replace("T", " ")}`)
        .join("；");
      lines.push(`⚠️ 这一屏的数据来自不同业务日，跨日比较要当心。各块取数时刻：${stamps || "未记录"}`);
    }
    if (pageMeta) lines.push(...reviewLines(pageMeta, R));
    // 拿不到价的那条**不写进去** —— 让模型看到 null 比不给还糟
    const gi = globalIdx.filter((i) => i.price !== null && i.change_pct !== null);
    lines.push(gi.length
      ? `【海外指数·腾讯快照，非逐笔实时】${gi.map((i) => `${i.name} ${i.price}（${i.change_pct! > 0 ? "+" : ""}${i.change_pct}%）；取数时间 ${i.fetched_at ?? "未知"}；价格证据 ${i.evidence_id ?? "未提供"}${i.note ? `；读法 ${i.note}` : ""}`).join("；")}`
      : `【海外指数】${standalone ? globalErr ?? (globalDone ? "未取得可用数据" : "仍在加载") : "缺少该复盘日的收盘归档"}；没有可引用的数据，不就此下结论。`);
    const missingGlobal = globalIdx.filter((i) => i.price === null || i.change_pct === null);
    if (missingGlobal.length) lines.push(`【海外指数缺口】${missingGlobal.map((i) => i.name).join("、")}报价不完整，不据此下结论。`);
    // 分档只认业务日那天的;没取到写缺口,别让模型以为「今天没有集中的行业」
    if (bizDay && tiersErr) lines.push(`【缺口·涨停分档】没取到(${tiersErr}),不分档、不据此下结论`);
    lines.push(...tiersSummary(bizDay && tiers?.date === bizDay ? tiers : null));
    // 取数层写的读法护栏 + 哪些块没取到 / 换了备源 —— 都要让模型知道
    for (const b of pageMeta?.blocks ?? []) {
      if (b.note) lines.push(`【读法·${b.title}】${b.note}`);
      if (b.via_fallback) lines.push(`【备用来源·${b.title}】${b.via_fallback.note}`);
      if (b.status === "failed" || b.status === "missing") lines.push(`【缺口】${b.title} 这次没取到，不要就它下结论`);
      else if (b.status === "partial") lines.push(`【不完整】${b.title} 只取到一部分`);
    }
    return lines.join("\n");
  })();

  // 右上角那个 AI 按钮聊的就是这一页（登记处见 core/ai/pageContext）
  useAiPage({
    key: `market:${section}:${bizDay ?? "pending"}`,
    title: section === "report" ? "市场解读" : "市场快照",
    context: `大盘数据：${dataSummary}`,
    suggestions: ["市场现在处在什么状态", "短线情绪怎么样", "各指数离均线和一年高点多远"],
  }, enabled && section !== "overview" && (!expectedDay || expectedDay === bizDay));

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
    report: { review, reviewDay, reviewLoading, reviewErr, needConfig, runReview, dataReady, bizDay },
  };
}

export type MarketProps = { day?: string; recentDay?: string | null; mode?: ReviewMode };

/**
 * 盘面数据：所选日是最近复盘日（或没选）→ 当日整屏；更早的日子 → 本机收盘归档，没有归档就按日取能取的几块。
 * 返回一份 ReviewData 给版面，外加 AI 复盘的状态。
 */
export function useMarketReview({ day, recentDay, mode, section, lazyDetails }: MarketProps & { section: ReviewData["section"]; lazyDetails?: boolean }) {
  const past = day && recentDay && day !== recentDay ? day : null;
  const archived = useMemo(() => past ? (section === "report" ? peekArchivedMarket(past, "review") : archivedOverview(past)) ?? undefined : undefined,
    // 归档是本机缓存的快照，只在换日时重读
    [past, section]);
  const historicalOnly = Boolean(past && !archived);
  // 复盘的几个查询只有收盘口径：顶栏切到「盘中」时不把 live 传过去（后端会拒），回落到最近收盘日
  const tense = resolveTense(section, mode);
  const daily = useDailyMarket({
    section, selectedDay: day, expectedDay: day ?? recentDay, archived, mode: mode === undefined ? undefined : tense.mode, enabled: !historicalOnly, lazyDetails,
  });
  // 业务日和所选日对不上（比如默认日变了）：退回按日取
  const mismatch = !historicalOnly && (day ?? recentDay) && daily.bizDay && (day ?? recentDay) !== daily.bizDay ? (day ?? recentDay)! : null;
  const histDay = past ?? mismatch;
  const historical = historicalOnly || Boolean(mismatch);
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

/** AI 复盘的那张卡：只在「市场解读」里出现 */
function ReportCard({ review, reviewDay, reviewLoading, reviewErr, needConfig, runReview, dataReady, bizDay }: ReturnType<typeof useDailyMarket>["report"]) {
  return (
    <Panel title="市场解读" actions={
      <Button variant="primary" size="sm" onClick={runReview} disabled={reviewLoading || !dataReady || !bizDay}
        loading={reviewLoading} icon={<SquareTerminal />}>
        {!dataReady ? "等待本轮数据…" : !bizDay ? "请先重试获取业务日" : review ? "重新复盘" : `让 Agent 复盘${bizDay ? ` ${bizDay}` : ""}`}
      </Button>} className="mb-4">
      {needConfig && (
        <Notice className="text-body text-2">
          Agent 还没有可用模型。<Link context={{date:bizDay??undefined}} to="/settings" className="text-1 underline underline-offset-2">先为 Agent 选择模型</Link>，之后再出复盘。
        </Notice>
      )}
      {reviewErr && <Notice tone="error" className="text-body text-1">{reviewErr}</Notice>}
      {review ? (
        <>
          <div className="prose prose-sm dark:prose-invert max-w-none text-foreground"><ReactMarkdown remarkPlugins={[remarkGfm]} components={noRemoteImages}>{review}</ReactMarkdown></div>
          {!reviewLoading && reviewDay !== bizDay && (
            <p className="mt-3 text-xs text-warning">这份复盘是按 {reviewDay ?? "业务日未知"} 的数据写的，这一屏已经换成 {bizDay ?? "业务日未知"}；要按现在的数据请点「重新复盘」。</p>
          )}
          {!reviewLoading && reviewErr && <p role="status" className="mt-3 text-xs text-warning">生成中断，以上是未完成的片段；可重新复盘。</p>}
          {!reviewLoading && !reviewErr && <div className="mt-3"><SaveNoteButton context={{date:reviewDay??undefined}} kind="复盘" title={`每日复盘 ${reviewDay ?? "（业务日未知）"}`} content={review} /></div>}
        </>
      ) : !needConfig && !reviewErr && !reviewLoading ? (
        <p className="text-body text-2">
          快速复盘会把这一屏已经取到的客观数据、缺口与读法护栏交给所选模型整理；它不会启动完整研究工具链。
          需要完整的多阶段流程，请进入<Link context={{date:bizDay??undefined}} to="/research" className="text-1 underline-offset-2 hover:underline">个股研究</Link>。
        </p>
      ) : null}
    </Panel>
  );
}

/** 市场解读：AI 按这一屏写复盘。历史日没有整屏归档时说明原因，不给按钮 */
export function MarketInterpretation(props: MarketProps) {
  const { daily, historical, data } = useMarketReview({ ...props, section: "report" });
  if (historical) return <p className="mb-4 text-body text-2">{data.day} 缺少生成市场报告所需的整屏历史快照。</p>;
  return <ReportCard {...daily.report} />;
}

/** 市场快照（/watch/market）：同一份版面，外加时段切换、全球指数和刷新 */
export function DailyReview() {
  const { data, daily } = useMarketReview({ section: "snapshot" });
  const { ctx, bizDay, dataReady, mode, switchMode, loadPage, report: { reviewLoading } } = daily;
  return (
    <div>
      {/* 标题里的日期用 **Core 算出的业务日**,不用浏览器本地"今天"。业务日还没拿到就先不写日期,别先写一个再改。 */}
      <PageHeader title="市场快照" subtitle={`${bizDay ? `${bizDay}${ctx?.live ? "（盘中）" : ""} · ` : ""}涨跌面 · 趋势量能 · 资金`} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {ctx?.live_available && (
          <SegmentedToggle<ReviewMode> label="看哪一天" value={ctx.live ? "live" : "close"} disabled={!dataReady || reviewLoading}
            onChange={switchMode} options={[{ key: "live", label: "今天 · 盘中" }, { key: "close", label: "上一个交易日 · 完整" }]} />
        )}
        <button onClick={() => loadPage(true, mode)} disabled={reviewLoading || !dataReady}
          className="inline-flex h-7 items-center gap-1.5 rounded border border-line-strong px-2.5 text-caption text-2 hover:text-1 disabled:opacity-50" title="不用缓存，重新取这一屏">
          <RefreshCw className={cn("h-3.5 w-3.5", !dataReady && "animate-spin")} /> 刷新
        </button>
        {!dataReady && <span role="status" className="text-caption text-3">数据分批返回中…</span>}
      </div>
      <ReviewSections data={data} />
      <Disclaimer />
    </div>
  );
}
