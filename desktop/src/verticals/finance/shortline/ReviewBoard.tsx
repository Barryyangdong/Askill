import { ReviewSelection, SelectionChip } from "@/components/MarketSelection";
import "./reviewDetails.css";
import { TopicExplorer } from "../review/feed/MarketOverview";
/**
 * 盘面复盘（/shortline）的非全屏模式：一条可以快速扫读的信息流。
 * ┌ 盘中说明条（顶栏切到「盘中」时：当天盘中读数 + 回落到最近收盘日的说明）
 * ├ 一句话（这一天怎么了，程序按规则拼，见 review/dayLine.ts）+ 指标带（每格独立加载）
 * ├ 吸顶条：滚过页头后出现摘要行（一句话的短版 + 4 个核心读数 + 进度）；章节导航滚动联动
 * ├ 6 章：每章先一句话读数 + 关键读数，再按优先级排面板（核心整行 / 重要两列 + 窄侧列 / 明细折成一行），章末给往深处看的去处
 * └ 收尾：看完盘面接着去哪（AI 解读、明日验证、沉浸式）
 *
 * 面板从哪来：面板注册表（review/panelRegistry.ts）。每章有哪几块、放哪一列、默认折不折读 FEED_UNITS，
 * 优先级取自块里的注册表面板，章节读数读注册表的 sectionReadout()——和沉浸式看板是同一张表。
 * 这里只管「这一块在信息流里怎么画」（views：拆开的今日情绪、换了高度的图）；没单独写画法的块沿用
 * review/sections.tsx 的合成版式（composedRender，键同样是 FEED_UNITS 的 id），再没有就按注册表逐个画面板组件，
 * 所以新登记的面板不会漏画。分组只有 FEED_UNITS 一份，两边不再各自维护。
 * 接线：日期（date / recentDay）和时段（mode）都从 props 进来，换日期不需要整树重挂。
 */
import { useEffect, type MouseEvent, type ReactNode } from "react";
import { ClipboardCheck, Maximize2, Sparkles } from "lucide-react";
import { useAiPage } from "../../../core/ai/pageContext";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { DataState } from "@/components/ui/DataState";
import { ReviewMarketCharts, hasMarketCharts } from "@/components/ReviewMarketCharts";
import { ReviewSentimentRhythm, rhythmQuery } from "@/components/ReviewSentimentRhythm";
import { useTradingDay } from "@/lib/tradingDay";
import type { PageContext } from "@/lib/backend";
import { reviewSession } from "../review/tense";
import { useMarketReview, type DetailKey, type ReviewData } from "../pages/DailyReview";
import type { ReviewMode } from "@/lib/dailyReviewData";
import { composedRender } from "../review/sections";
import type { ReviewSectionId } from "../review/panelRegistry";
import { coreReadings, panelChanges, readingChange, type FeedSectionId } from "../review/readingRules";
import { fullFeed, marketGroups, type FeedLayout } from "./customize/feedLayout";
import { FEED_PANELS, sectionReadout, type FeedPanelMeta } from "../review/panelRegistry";
import { hasVerify, panelsLocal, reviewPanel, type PanelToday } from "../review/panels";
import { PanelVariantContext } from "../review/panelVariant";
import { MetricBand } from "../review/blocks/MetricBand";
import { BreadthCard, ExchangeBreakdown } from "../review/blocks/BreadthCard";
import { IndexQuotes } from "../review/blocks/IndexQuotes";
import { LadderBoard } from "../review/blocks/LadderBoard";
import { LianbanTable } from "../review/blocks/Lianban";
import { FeedBar, type NavChapter } from "../review/feed/FeedBar";
import { FeedChapter, type ChapterMore, type FeedItem } from "../review/feed/FeedChapter";
import { FeedNext, type NextStop } from "../review/feed/FeedNext";
import { useEnterImmersive } from "../immersive/entry";
import { FeedHero } from "../review/feed/FeedHero";
import { DayLineShort } from "../review/feed/DayLine";
import { dayLine } from "../review/dayLine";
import { LivePulse } from "../review/feed/LivePulse";
import { useFeedReadings } from "../review/feed/useFeedReadings";
import { createPortal } from "react-dom";
import { DayComparison } from "../review/DayComparison";
import type { Panel } from "./api";
import { ConsecPremiumCard, CycleCard, MoneyEffectCard } from "./EmotionCards";
import { BoardSystemSection, Ledger, LossEffectSection, Matrix, SealQualitySection, ThemeTreeView, Themes } from "./FactsPanels";
import { FirstBoardPanel } from "./FirstBoardPanel";
import { ReviewCheckSummary } from "./ReviewCheckSummary";
import { todaySummary } from "./summary";
import type { TodayPanels } from "./TodayTab";
import type { ConsecPremium, MoneyEffect } from "./types";
import "../review/review.css";

const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
export const weekdayOf = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? "" : WEEKDAY[d.getUTCDay()]!;
};

const OFF = { available: false } as const;

/** 信息流里能直接去的复盘分页 */
export type ReviewStop = "themes" | "review" | "weekly" | "history" | "samples" | "structure";
/** 每章往深处看的去处（风险与验证那一章自己有「明日验证」那一块，不再重复） */
const CHAPTER_MORE: Partial<Record<FeedSectionId, { tab: ReviewStop; label: string; hint: string }>> = {
  market: { tab: "weekly", label: "近 5 天", hint: "这一周的情绪热度和龙头谱系" },
  emotion: { tab: "history", label: "情绪历史", hint: "六项读数的走势，和这一天在历史上的位置" },
  relay: { tab: "samples", label: "涨停样本", hint: "首板几点封板、按打法分开的样本统计" },
  themes: { tab: "themes", label: "题材", hint: "每个题材的成分股、轮动和消息" },
  background: { tab: "structure", label: "结构变化", hint: "市场结构有没有移位、制度有没有变" },
};

/** 天梯仍在布局中，但折叠章节或尚未懒挂载时，先展开并定位到天梯的容器。 */
function revealLadder(e: MouseEvent<HTMLDivElement>) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !(e.target as Element).closest('a[href="#review-ladder"]')) return;
  const slot = e.currentTarget.querySelector<HTMLElement>('[data-panel="relay.ladder"]');
  if (!slot || (!slot.closest("[hidden]") && slot.querySelector("#review-ladder"))) return;
  e.preventDefault();
  slot.closest(".feed-chapter")?.querySelector<HTMLButtonElement>('.feed-chapter-title button[aria-expanded="false"]')?.click();
  requestAnimationFrame(() => {
    if (!slot.isConnected) return;
    slot.tabIndex = -1;
    slot.focus({ preventScroll: true });
    slot.scrollIntoView({ block: "center" });
  });
}

/** 面板挂载时才去取它要的明细（分档 / 指标 / 资金）：折叠着或还没滚到的面板不发请求 */
function Demand({ data, need, children }: { data: ReviewData; need: DetailKey[]; children: ReactNode }) {
  const key = need.join(",");
  useEffect(() => { key.split(",").forEach(k => data.demand(k as DetailKey)); }, [key, data.demand]);
  return <>{children}</>;
}

/** 一块今日情绪的数据：还在取画骨架（8 秒后「比平时慢」），没取到写原因；外壳和标题由信息流的面板统一画 */
function Body<T>({ p, name, skeleton = "text", children }: { p: Panel<T>; name: string; skeleton?: "text" | "table" | "chart" | "metric"; children: (r: T) => ReactNode }) {
  if (p.state === "loading") return <DataState loading skeleton={skeleton} rows={3} source={name} />;
  if (!p.result) return <DataState error={`${p.why || "原因不明"}。不代表没有`} errorTitle={`${name}这次没取到`} />;
  return <>{children(p.result)}</>;
}

type BoardProps = {
  panelLayout?: FeedLayout;
  heading?: HTMLElement | null;
  /** 复盘日查询的日历和选择原因，独立于下方分组行情的加载状态。 */
  context?: PageContext | null;
  /** 业务日（后端确认过的复盘日）；用于今日情绪那几块和明日验证 */
  day: string | null;
  /** 用户选的日子（地址里的 ?date=）；不给 = 默认复盘日 */
  date?: string;
  /** 默认复盘日（最近已收盘交易日） */
  recentDay: string | null;
  /** 盘中 / 收盘；盘面只有收盘口径，传「盘中」时回落到最近收盘日并给说明条 */
  mode?: ReviewMode;
  panels: TodayPanels;
  onThemes: (tag?: string) => void;
  onVerify: () => void;
  /** 去复盘的另一个分页（章末的去处、句尾的 AI 解读） */
  onTab?: (tab: ReviewStop) => void;
  /** 吸顶条右侧附加的操作（如「沉浸式」入口） */
  actions?: ReactNode;
  comparisonSlot?: HTMLElement | null;
};

export function ReviewBoard({ panelLayout, heading, context, day, date, recentDay, mode, panels, onThemes, onVerify, onTab, actions, comparisonSlot }: BoardProps) {
  const { data } = useMarketReview({ day: date, recentDay, mode, section: "overview", lazyDetails: true, hintDay: day });
  const { readings, pending, band, comparisonLoading } = useFeedReadings(data, panels);
  const td = useTradingDay();
  const enterImmersive = useEnterImmersive();

  // 右上角 AI 聊的就是这一页（原来由今日情绪那一块登记）
  useAiPage(day ? {
    key: `shortline:today:${day}`,
    title: `情绪复盘 ${day}`,
    context: todaySummary(day, panels),
    suggestions: [
      "这一天短线情绪在什么温度?依据是哪几项读数",
      "亏钱效应集中在哪个板位?和封板质量对得上吗",
      "哪些题材在延续、哪些接力断档?证据够不够",
      "梯队断层说明了什么,还缺什么证据才能下判断",
    ],
  } : null, Boolean(day));

  const partDone = (key: keyof typeof data.parts) => data.parts[key].state !== "loading";
  const partError = (key: keyof typeof data.parts) => data.parts[key].error ?? "";
  const { emotion, facts, themes, firstboard, cycle, ladder } = panels;

  /** 信息流里单独写了画法的块（键 = 注册表 FEED_UNITS 的 id）；值为 null = 这一天不画 */
  const views: Record<string, ReactNode> = {
    // 指标带放在页头
    "market.band": null,
    "market.charts": data.day ? <ReviewMarketCharts day={data.day} height={164} /> : null,
    "market.indices": data.variant === "historical" ? null : <IndexQuotes layout="list" indices={data.R.trend?.indices ?? []} done={partDone("trend")} error={partError("trend")} onRetry={data.onRetryParts} />,
    "market.breadth": <BreadthCard part="chart" breadth={data.breadth} page={data.page} done={partDone("breadth")}
      error={data.breadthError || (data.breadth ? "" : partError("breadth"))} onRetry={data.onRetryParts} />,
    "market.exchanges": <ExchangeBreakdown breadth={data.breadth} done={partDone("breadth")}
      error={data.breadthError || (data.breadth ? "" : partError("breadth"))} onRetry={data.onRetryParts} />,
    "market.live": data.liveAvailable && !data.fellBack ? <Link to="/watch" className="feed-inline-link">看今日盘中</Link> : null,
    "emotion.rhythm": data.day ? <ReviewSentimentRhythm key={data.day} day={data.day} height={148} /> : null,
    "emotion.cycle": <Body p={cycle} name="涨停池周期位置">{c => <CycleCard cy={c.cycle ?? OFF} />}</Body>,
    "emotion.money": <Body p={emotion} name="昨日涨停股表现" skeleton="metric">{r => <MoneyEffectCard me={r.money_effect ?? (OFF as MoneyEffect)} />}</Body>,
    "emotion.premium": <Body p={emotion} name="昨日连板股溢价" skeleton="metric">{r => <ConsecPremiumCard cp={r.consec_premium ?? (OFF as ConsecPremium)} />}</Body>,
    "emotion.matrix": <Body p={facts} name="分板位反馈" skeleton="table">{f => <Matrix fm={f.feedback} />}</Body>,
    "emotion.loss": <Body p={facts} name="亏损分布">{f => <LossEffectSection le={f.loss_effect} />}</Body>,
    "relay.ladder": <LadderBoard p={ladder} />,
    "relay.firstboard": <Body p={firstboard} name="首板明细" skeleton="table">{fb => <FirstBoardPanel key={fb.date} fb={fb} />}</Body>,
    "relay.lianban": <Demand data={data} need={["indicators"]}><LianbanTable short={data.R.short} page={data.page} flat /></Demand>,
    "relay.seal": <Body p={facts} name="封板质量" skeleton="metric">{f => <SealQualitySection sq={f.seal_quality} />}</Body>,
    "relay.system": <Body p={facts} name="不同涨跌幅制度">{f => <BoardSystemSection bb={f.by_board} />}</Body>,
    "themes.tree": <Body p={themes} name="当日题材">{t => <ThemeTreeView t={t.tree} onOpenThemes={onThemes} />}</Body>,
    "themes.timing": <Body p={facts} name="首封时段分布" skeleton="chart">{f => <Themes ts={f.themes} />}</Body>,
    "risk.events": <Body p={facts} name="关键盘面事件">{f => <Ledger el={f.events} />}</Body>,
    "risk.check": day ? <ReviewCheckSummary day={day} onOpen={onVerify} /> : null,
  };
  /** 没单独写画法的块里，哪几块要用按需取的明细 */
  const needs: Record<string, DetailKey[]> = {
    "themes.tiers": ["tiers"], "themes.funds": ["funds"], "themes.dragon": ["funds"], "background.charts": ["indicators"],
  };
  const today: PanelToday = { day, panels, onThemes, onVerify };
  /** 单独写了画法的块有没有现成数据（本机缓存 / 这一屏已取到的）：有就直接画，不等滚到附近；其余按块里的注册表面板判断 */
  const arrived = (p: Panel<unknown>) => p.state === "done";
  const localOf: Record<string, () => boolean> = {
    "market.charts": () => Boolean(data.day && hasMarketCharts(data.day)),
    "emotion.rhythm": () => Boolean(data.day && rhythmQuery.has(data.day)),
    "emotion.cycle": () => arrived(cycle), "emotion.money": () => arrived(emotion), "emotion.premium": () => arrived(emotion),
    "emotion.matrix": () => arrived(facts), "emotion.loss": () => arrived(facts), "relay.seal": () => arrived(facts), "relay.system": () => arrived(facts),
    "themes.timing": () => arrived(facts), "risk.events": () => arrived(facts),
    "relay.ladder": () => arrived(ladder), "relay.firstboard": () => arrived(firstboard), "themes.tree": () => arrived(themes),
    "relay.lianban": () => Boolean(data.R.short),
    "risk.check": () => Boolean(day && hasVerify(day)),
  };
  const eagerOf = (unit: FeedPanelMeta) => Boolean(unit.lazy) && (localOf[unit.id]?.() ?? panelsLocal(unit.panels, { data, today }));
  const nodeOf = (unit: FeedPanelMeta): ReactNode => {
    if (unit.id in views) return views[unit.id];
    // 沿用 6 段版面里同一块的合成版式（并排的图、带摘要的龙虎榜）
    const composed = composedRender(unit.id);
    const node = composed ? composed(data, {}) : unit.panels.length
      ? <PanelVariantContext.Provider value="feed">{unit.panels.map(id => { const View = reviewPanel(id)!.component; return <View key={id} data={data} today={today} variant="feed" />; })}</PanelVariantContext.Provider>
      : null;
    if (node == null || node === false) return null;
    return needs[unit.id] ? <Demand data={data} need={needs[unit.id]!}>{node}</Demand> : node;
  };
  const arrangement = panelLayout ?? fullFeed("market");
  const chapters = marketGroups(arrangement.order).map(section => {
    const ids = section.anchor === "market" ? ["market.notices", ...section.ids, "market.live"] : section.ids;
    const items: FeedItem[] = ids.flatMap(key => {
      const unit = FEED_PANELS[key]!;
      const node = nodeOf(unit);
      return node == null || node === false ? [] : [{ meta: unit, node, eager: eagerOf(unit) }];
    });
    return { section, items };
  });
  const nav: NavChapter<string>[] = chapters.map(({ section, items }) => {
    const id = section.id as FeedSectionId;
    const readout = sectionReadout(id, readings);
    const changed = readout.stats.some(s => s.change && readingChange(s.change, readings).significant)
      || items.some(it => panelChanges(it.meta.watch, readings).length > 0);
    return { id: section.anchor, title: section.title, short: readout.short,
      state: readout.sentence ? (changed ? "changed" : "ready") : pending[id] ? "loading" : "missing" };
  });

  const shown = data.day ?? day;
  const live = Boolean(data.page?.context.live);
  const ctx = context ?? data.page?.context;
  const session = reviewSession(ctx, shown, Boolean(date), data.fellBack);
  const confirmed = emotion.state === "done" && emotion.result?.date === shown ? emotion.result.settled : null;
  const unsettled = confirmed === false;
  const settled = !live && !unsettled && (confirmed === true || data.variant !== "live" || data.page?.context.live === false);
  const meta = shown && <>
    <span className="num">{shown}</span><span className="ml-1">{weekdayOf(shown)}</span>
    <span className="feed-sep" aria-hidden="true">·</span>
    <span className="status-dot mr-1.5 align-middle" data-live={settled ? "1" : undefined} aria-hidden="true" />
    {live ? "盘中" : unsettled ? "尚未定稿" : settled ? "收盘定稿" : "收盘"}
  </>;
  const note = session.note && <span className="review-day-note" data-warning={session.warning || undefined}>{session.note}</span>;
  const heroLoading = !readings.breadthLabel && readings.limitUp == null && (pending.market || pending.emotion);
  const line = dayLine(readings);
  // 一句话用到的几路读数还有没回来的：先占住写满的高度
  const lineSettling = (pending.market || pending.emotion || pending.relay || pending.themes || pending.risk) === true;
  // 当日题材（公开读数）：交给联动选择
  const themeRows = themes.state === "done" && themes.result?.tree?.available !== false ? themes.result?.tree?.themes ?? [] : [];
  const showLadderLink = arrangement.order.includes("relay.ladder");
  // 还不知道看哪一天（第一次用，本机没有交易日历）：图表区先占住一屏，下面的章节不先露出来、再被它顶下去
  const overview = !arrangement.overview ? null
    : !day ? <div className="mo-hold skeleton" aria-hidden="true" />
    : day === shown ? <TopicExplorer key={day} day={day} panels={panels} onThemes={onThemes} showLadderLink={showLadderLink} /> : null;
  const moreOf = (id: FeedSectionId): ChapterMore | null => {
    const more = CHAPTER_MORE[id];
    return more && onTab ? { label: more.label, hint: more.hint, onOpen: () => onTab(more.tab) } : null;
  };
  const stops: NextStop[] = [
    ...(onTab ? [{ key: "review", label: "AI 解读", icon: <Sparkles size={15} aria-hidden="true" />, onOpen: () => onTab("review"),
      hint: "让 AI 按情绪周期、主线、龙头、资金各讲一段，每个数字都和这一页核对" }] : []),
    { key: "verify", label: "明日验证", icon: <ClipboardCheck size={15} aria-hidden="true" />, onOpen: onVerify,
      hint: "把下个交易日要验证的判断写下来，到时候程序按收盘读数对账" },
    { key: "immersive", label: "沉浸式", icon: <Maximize2 size={15} aria-hidden="true" />, onOpen: enterImmersive,
      hint: "全屏把这一天过一遍，一屏一个场景，点标题放大" },
  ];

  // tabIndex=-1：点一下正文焦点就落进信息流，J / K 才换章；没点过时字母都交给键盘精灵
  return <ReviewSelection day={shown ?? ""} themes={themes.state === "done" && themes.result?.date === shown ? themeRows : []}>
  <div className="review-feed" tabIndex={-1} onClick={revealLadder}>
    {comparisonSlot && createPortal(<DayComparison key={shown} readings={readings} day={shown} live={live || unsettled}
      loading={comparisonLoading} pool={data.R.short} ladder={ladder.state === "done" ? ladder.result : null} />, comparisonSlot)}
    {session.pulse && <LivePulse today={ctx?.last_trading_day} onClose={() => td.setMode("close")} />}
    <FeedHero heading={heading} readings={readings} loading={heroLoading} settling={lineSettling} meta={meta} notice={note} map={overview}
      onTheme={onThemes} onReview={onTab && (() => onTab("review"))}>
      {arrangement.band !== false && <MetricBand data={data} extra={band} readings={readings} live={live || unsettled} showLadderLink={showLadderLink} />}
    </FeedHero>
    {!chapters.some(c => c.section.id === "market") && nodeOf(FEED_PANELS["market.notices"]!)}
    <FeedBar chapters={nav} core={coreReadings(readings)} extra={<><SelectionChip />{actions}</>}
      conclusion={line.some(p => p.short) ? <DayLineShort parts={line} /> : <span className="text-3">{shown ?? "盘面"}</span>} />
    {chapters.map(({ section, items }, index) => <FeedChapter key={section.anchor} anchor={section.anchor} wide={arrangement.wide} id={section.id as ReviewSectionId} index={index} title={section.title}
      items={items} readings={readings} onlyChanges={false} pending={pending[section.id as FeedSectionId]} more={moreOf(section.id as FeedSectionId)} />)}
    <FeedNext stops={stops} />
  </div></ReviewSelection>;
}
