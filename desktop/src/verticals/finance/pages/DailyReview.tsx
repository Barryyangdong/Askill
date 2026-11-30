/**
 * 盘面复盘的取数层与三个入口（盘面 / 市场解读 / 市场快照）。
 * 版面在 review/sections.tsx（一份 6 段配置，三处共用），各块是 review/blocks/ 下的独立组件；
 * 这里只负责：按所选日取哪一份数据（当日整屏 / 收盘归档 / 历史按日取）、AI 复盘的流程，和三种页面外壳。
 *
 * 日期与时段从 props 进来（day / recentDay / mode），换日期不再靠父组件 key 整树重挂：
 * 取数 effect 依赖所选日，旧日子晚回来的结果按序号丢弃；展开 / 折叠状态由 review/useFold 保留。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PageResult } from "@/lib/backend";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { Loader2, RefreshCw, SquareTerminal } from "lucide-react";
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
import { TIER_PROMPT_RULES, tiersSummary, type ReviewTiersResult } from "@/lib/reviewTiers";
import { allowsPublishedHistory, parseBreadth, parseReview, reviewLines, type Breadth, type MarketReview } from "@/lib/marketReview";
import { peekHistoricalBreadth, readHistoricalBreadth } from "@/lib/historicalBreadth";
import { peekArchivedMarket, peekDailyMarket, peekDailyTiers, readDailyMarket, readDailyIndices, readDailyTiers, type ReviewMode } from "@/lib/dailyReviewData";
import { archivedOverview, loadMarketOverview, partsOf, peekMarketOverview, type OverviewParts } from "@/lib/dailyMarketOverview";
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
  refreshNonce: number;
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
  day: string | undefined, live: boolean | undefined, refreshNonce: number) {
  const [data, setData] = useState<PageResult | null>(null);
  const [error, setError] = useState("");
  const previous = useRef(refreshNonce);
  useEffect(() => {
    if (!enabled || !day) return;
    let active = true;
    const refresh = previous.current !== refreshNonce;
    previous.current = refreshNonce;
    setData(refresh ? null : peekDailyMarket(mode, query, day) ?? null);
    setError("");
    void readDailyMarket(mode, refresh, query, day).then(detail => {
      if (!active) return;
      if (detail.context.review_date !== day || Boolean(detail.context.live) !== Boolean(live)) {
        setError("市场时段已变化，请刷新复盘日后再查看明细。");
        return;
      }
      setData(detail);
    }).catch(e => { if (active) setError(e instanceof Error ? e.message : String(e)); });
    return () => { active = false; };
  }, [enabled, mode, day, live, refreshNonce, query]);
  return { data: data?.context.review_date === day && Boolean(data?.context.live) === Boolean(live) ? data : null, error };
}

/** 历史日（没有当日整屏）：收盘涨跌分布与涨停分档按日取 */
function useHistoricalDay(day: string | null, refreshNonce: number, archived: PageResult | undefined, enabled: boolean) {
  const breadthEnv = day ? verifiedEnvelope(archived, "breadth", day) : undefined;
  const snapshot = useMemo(() => parseBreadth(breadthEnv), [breadthEnv]);
  const [breadth, setBreadth] = useState<{ day: string; value: Breadth } | null>(() => {
    const cached = day ? peekHistoricalBreadth(day) : undefined;
    return day && cached ? { day, value: cached } : null;
  });
  const [breadthError, setBreadthError] = useState<{ day: string; why: string } | null>(null);
  const breadthRevision = useRef(refreshNonce);
  useEffect(() => {
    if (!enabled || !day) return;
    const refresh = breadthRevision.current !== refreshNonce;
    breadthRevision.current = refreshNonce;
    if (snapshot && !refresh) return;
    let active = true;
    setBreadthError(null);
    void readHistoricalBreadth(day, refresh).then(value => { if (active) setBreadth({ day, value }); })
      .catch(error => { if (active) setBreadthError({ day, why: error instanceof Error ? error.message : String(error) }); });
    return () => { active = false; };
  }, [day, enabled, refreshNonce, snapshot]);

  const [tiers, setTiers] = useState<{ day: string; value: ReviewTiersResult } | null>(null);
  const [tiersError, setTiersError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const previous = useRef({ refreshNonce, retry });
  useEffect(() => {
    if (!enabled || !day || archived) return;
    let active = true;
    const force = previous.current.refreshNonce !== refreshNonce || previous.current.retry !== retry;
    previous.current = { refreshNonce, retry };
    const cached = force ? null : peekDailyTiers(day) ?? null;
    setBusy(!cached);
    setTiers(cached ? { day, value: cached } : null);
    setTiersError("");
    void readDailyTiers(day, force).then(value => {
      if (!active) return;
      if (value.date !== day) { setTiersError("返回的分档日期与所选复盘日不一致。"); return; }
      setTiers({ day, value });
    }).catch(e => {
      if (active) setTiersError(e instanceof Error ? e.message : String(e));
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [day, enabled, refreshNonce, retry, Boolean(archived)]);
  const current = breadth?.day === day ? breadth.value : null;
  return {
    breadth: current ?? snapshot,
    breadthError: breadthError?.day === day ? breadthError.why : "",
    tiers: tiers?.day === day ? tiers.value : null, tiersError, tiersBusy: busy || (!!day && !tiers && !tiersError),
    retryTiers: () => setRetry(n => n + 1),
  };
}

type ControllerProps = {
  section: "snapshot" | "overview" | "report";
  /** 用户选的日子；不给 = 后端解析的默认那天 */
  selectedDay?: string;
  /** 这一屏应该是哪一天（所选日 / 默认复盘日）；业务日对不上时退回历史按日取 */
  expectedDay?: string | null;
  archived?: PageResult;
  refreshNonce?: number;
  /** 盘中 / 收盘：盘面默认收盘，快照页默认盘中 */
  mode?: ReviewMode;
  enabled?: boolean;
  historicalBreadth?: Breadth | null;
  /** 明细（分档 / 指标 / 资金）等面板要了再取 */
  lazyDetails?: boolean;
};

/** 当日整屏（或收盘归档）的取数与 AI 复盘流程 */
function useDailyMarket({ section, selectedDay, expectedDay, archived, refreshNonce = 0, mode: initialMode, enabled = true, historicalBreadth, lazyDetails = false }: ControllerProps) {
  const [wanted, setWanted] = useState<Record<DetailKey, boolean>>({ tiers: !lazyDetails, indicators: !lazyDetails, funds: !lazyDetails });
  const demand = useCallback((key: DetailKey) => setWanted(prev => prev[key] ? prev : { ...prev, [key]: true }), []);
  const overview = section === "overview";
  const standalone = section === "snapshot";
  const fetchingRef = useRef(false);
  const forceTiers = useRef(false);
  /** 每一轮取数的序号：换日子后，上一天晚回来的结果直接丢掉 */
  const loadSeq = useRef(0);
  const [mode, setMode] = useState<ReviewMode>(initialMode ?? (standalone ? "live" : "close"));
  const fullQuery = standalone ? "market_snapshot" : "review";
  const [review, setReview] = useState("");
  /** 这份复盘是按哪个业务日的数据写的：刷新后业务日可能变，保存和显示都按写的那天（审计第三轮 C4） */
  const [reviewDay, setReviewDay] = useState<string | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewErr, setReviewErr] = useState<string | null>(null);
  const [needConfig, setNeedConfig] = useState(false);
  const [globalIdx, setGlobalIdx] = useState<GlobalIndex[]>([]);
  const [globalErr, setGlobalErr] = useState<string | null>(null);
  const [globalDone, setGlobalDone] = useState(false);

  // 盘面按组显示；每组的业务日和时段由服务端给出，合并时核对。
  // 市场报告继续从完整查询取得同一轮快照。
  const [basePage, setPageMeta] = useState<PageResult | null>(() => archived ?? (overview ? peekMarketOverview(mode, selectedDay) : peekDailyMarket(mode, fullQuery, selectedDay) ?? null));
  const [pageErr, setPageErr] = useState<string | null>(null);
  const [ovDone, setOvDone] = useState(Boolean(archived || (basePage && (!overview || basePage.blocks.length === 4))));
  const [parts, setParts] = useState<OverviewParts>(() => partsOf(ovDone ? "done" : "loading"));

  const loadPage = async (refresh = false, view: ReviewMode = mode) => {
    if (archived) { setGlobalDone(true); setOvDone(true); setParts(partsOf("done")); return; }
    if (fetchingRef.current || reviewLoading) return;
    fetchingRef.current = true;
    forceTiers.current = refresh;
    const my = ++loadSeq.current;
    const mine = () => my === loadSeq.current;
    const cached = refresh ? null : overview ? peekMarketOverview(view, selectedDay) : peekDailyMarket(view, fullQuery, selectedDay) ?? null;
    setOvDone(Boolean(cached && (!overview || cached.blocks.length === 4))); setPageMeta(cached); setPageErr(null);
    setParts(partsOf("loading"));
    if (standalone) {
      setGlobalDone(false); setGlobalErr(null); setGlobalIdx([]);
    } else {
      setGlobalDone(true);
    }
    const globalTask = !standalone ? Promise.resolve() : readDailyIndices(refresh).then(v => { if (mine()) setGlobalIdx(v); })
      .catch((e) => { if (mine()) setGlobalErr(e instanceof Error ? e.message : "全球指数获取失败"); })
      .finally(() => { if (mine()) setGlobalDone(true); });
    // 默认要「今天·盘中」:盘中打开就是此刻的市场;盘前 / 收盘后 / 休市日后端不理会 live,照常给完整的一天
    const pageTask = (overview
      ? loadMarketOverview(view, refresh, selectedDay, (page, error, groups) => { if (mine()) { setPageMeta(page); setPageErr(error); setParts(groups); } })
      : readDailyMarket(view, refresh, fullQuery, selectedDay).then(v => { if (mine()) setPageMeta(v); }))
      // 不吞:取不到这一屏 = 业务日与缺口保护都没了,必须让用户看见
      .catch((e) => { if (mine()) { setPageMeta(null); setPageErr(e instanceof Error ? e.message : String(e)); } })
      .finally(() => { if (mine()) { setOvDone(true); if (!overview) setParts(partsOf("done")); } });
    await Promise.allSettled([globalTask, pageTask]);
    if (mine()) fetchingRef.current = false;
  };

  // 所选日 / 归档 / 时段变了就重取（以前依赖为空，换日期只能靠父组件 key 整树重挂）
  useEffect(() => {
    if (!enabled) return;
    // 上一天那一轮作废：序号前进，锁放开
    loadSeq.current++;
    fetchingRef.current = false;
    if (archived) setPageMeta(archived);
    // 时态从外面（全局交易日）改了：跟着换，并按新时态取（state 要下一轮渲染才更新，这里直接传）
    const view = initialMode ?? mode;
    if (view !== mode) { setMode(view); setReview(""); }
    void loadPage(false, view);
    // loadPage 每次渲染都是新函数，只在这几个输入变化时重取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDay, archived, enabled, initialMode]);

  /** 单格 / 单面板的「重试」：另起一轮，已回来的组走缓存，没回来的那组接着等或重发 */
  const retryParts = () => {
    if (reviewLoading) return;
    loadSeq.current++;
    fetchingRef.current = false;
    void loadPage(false);
  };

  const switchMode = (m: ReviewMode) => {
    if (m === mode || fetchingRef.current || reviewLoading) return;
    setMode(m);
    setReview("");
    void loadPage(false, m);
  };

  /** 这一屏在看哪一天 —— **只认 Core 给的业务日**（拿不到就是 null，不拿本地日期顶上） */
  const bizDay = basePage ? basePage.context.review_date ?? basePage.context.last_trading_day : null;
  const ctx = basePage?.context;
  const dayMatches = Boolean(bizDay && (!expectedDay || expectedDay === bizDay));
  const indicators = useMarketDetail("review_indicators", enabled && overview && !archived && dayMatches && wanted.indicators,
    mode, bizDay ?? undefined, ctx?.live, refreshNonce);
  const funds = useMarketDetail("review_funds", enabled && overview && !archived && dayMatches && wanted.funds,
    mode, bizDay ?? undefined, ctx?.live, refreshNonce);
  const pageMeta = useMemo(() => {
    if (!basePage || standalone) return basePage;
    const details = [indicators.data, funds.data].filter((entry): entry is PageResult => Boolean(entry));
    return closedReviewPage(basePage, details);
  }, [basePage, standalone, indicators.data, funds.data]);

  const R = useMemo(() => parseReview(pageMeta), [pageMeta]);

  /**
   * 涨停分档:要等业务日,按业务日取。`tiersFor` 记「哪一天的已经取完(成功或失败)」——
   * 复盘按钮只在业务日那天的分档取完后才可用,不会拿上一轮、别的日子的分档去复盘。
   */
  const [tiers, setTiers] = useState<ReviewTiersResult | null>(null);
  const [tiersErr, setTiersErr] = useState("");
  const [tiersLoading, setTiersLoading] = useState(false);
  const [tiersFor, setTiersFor] = useState<string | null>(null);
  const tiersSeq = useRef(0);
  const loadTiers = async (day: string, refresh: boolean) => {
    const my = ++tiersSeq.current;
    setTiersLoading(true);
    setTiersErr("");
    setTiersFor(null);
    try {
      const r = await readDailyTiers(day, refresh);
      if (my === tiersSeq.current) setTiers(r);
    } catch (e) {
      if (my === tiersSeq.current) { setTiers(null); setTiersErr(e instanceof Error ? e.message : String(e)); }
    } finally {
      if (my === tiersSeq.current) { setTiersLoading(false); setTiersFor(day); }
    }
  };
  useEffect(() => {
    if (enabled && bizDay && dayMatches && wanted.tiers) {
      void loadTiers(bizDay, forceTiers.current);
      forceTiers.current = false;
    }
    else { tiersSeq.current++; setTiersLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bizDay, overview ? null : basePage, dayMatches, overview, enabled, wanted.tiers]);
  // 业务日没拿到(这一屏失败)就没有分档可等;页面那块结束即可
  const tiersReady = bizDay ? tiersFor === bizDay : ovDone;
  const dataReady = globalDone && ovDone && tiersReady;
  const indicatorsDone = overview ? Boolean(archived || indicators.data || indicators.error) : ovDone;
  const fundsDone = overview ? Boolean(archived || funds.data || funds.error) : ovDone;

  const seenRefresh = useRef(refreshNonce);
  useEffect(() => {
    if (!enabled || seenRefresh.current === refreshNonce || !(overview ? ovDone : dataReady) || reviewLoading || fetchingRef.current) return;
    seenRefresh.current = refreshNonce;
    void loadPage(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce, overview, ovDone, dataReady, reviewLoading, enabled]);

  const runReview = async () => {
    // Ref also covers a refresh click before React commits the pending flags.
    if (!dataReady || !bizDay || fetchingRef.current || reviewLoading) return;
    setReviewErr(null);
    setNeedConfig(false);
    if (!hasLlm()) { setNeedConfig(true); return; }
    setReviewLoading(true);
    setReview("");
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
        onDelta: (t) => setReview((r) => r + t),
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
      bizDay={bizDay} onRefresh={() => { if (bizDay) void loadTiers(bizDay, true); }} />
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

export type MarketProps = { day?: string; refreshNonce: number; recentDay?: string | null; mode?: ReviewMode };

/**
 * 盘面数据：所选日是最近复盘日（或没选）→ 当日整屏；更早的日子 → 本机收盘归档，没有归档就按日取能取的几块。
 * 返回一份 ReviewData 给版面，外加 AI 复盘的状态。
 */
export function useMarketReview({ day, recentDay, refreshNonce, mode, section, lazyDetails }: MarketProps & { section: ReviewData["section"]; lazyDetails?: boolean }) {
  const past = day && recentDay && day !== recentDay ? day : null;
  const archived = useMemo(() => past ? (section === "report" ? peekArchivedMarket(past, "review") : archivedOverview(past)) ?? undefined : undefined,
    // 归档是本机缓存的快照，只在换日 / 刷新时重读
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [past, section, refreshNonce]);
  const historicalOnly = Boolean(past && !archived);
  // 复盘的几个查询只有收盘口径：顶栏切到「盘中」时不把 live 传过去（后端会拒），回落到最近收盘日
  const tense = resolveTense(section, mode);
  const daily = useDailyMarket({
    section, selectedDay: day, expectedDay: day ?? recentDay, archived, refreshNonce, mode: mode === undefined ? undefined : tense.mode, enabled: !historicalOnly, lazyDetails,
  });
  // 业务日和所选日对不上（比如默认日变了）：退回按日取
  const mismatch = !historicalOnly && (day ?? recentDay) && daily.bizDay && (day ?? recentDay) !== daily.bizDay ? (day ?? recentDay)! : null;
  const histDay = past ?? mismatch;
  const historical = historicalOnly || Boolean(mismatch);
  const hist = useHistoricalDay(histDay, refreshNonce, archived, Boolean(histDay) && section !== "report");

  const variant: ReviewData["variant"] = historical ? "historical" : archived ? "archived" : "live";
  const dateDay = historical ? histDay : (day ?? recentDay ?? daily.bizDay) ?? null;
  const histTiersCard = <ReviewTiersCard data={hist.tiers} loading={hist.tiersBusy} error={hist.tiersError} bizDay={histDay} onRefresh={hist.retryTiers} />;
  const data: ReviewData = {
    section, variant, day: dateDay, bizDay: historical ? histDay : daily.bizDay, refreshNonce,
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
    fundsCards: histDay ? <HistoricalFundsCards day={histDay} refreshNonce={refreshNonce} archived={archived} /> : daily.fundsCards,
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
        icon={reviewLoading ? <Loader2 className="animate-spin" /> : <SquareTerminal />}>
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
  const { data, daily } = useMarketReview({ refreshNonce: 0, section: "snapshot" });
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
          className="inline-flex h-7 items-center gap-1.5 rounded border border-line-strong px-2.5 text-caption text-2 hover:text-1 disabled:opacity-50" title="不用缓存,重新取这一屏">
          <RefreshCw className={cn("h-3.5 w-3.5", !dataReady && "animate-spin")} /> 刷新
        </button>
        {!dataReady && <span role="status" className="text-caption text-3">数据分批返回中…</span>}
      </div>
      <ReviewSections data={data} />
      <Disclaimer />
    </div>
  );
}
