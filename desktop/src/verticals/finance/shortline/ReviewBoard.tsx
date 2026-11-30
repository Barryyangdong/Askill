/**
 * 盘面复盘（/shortline）的非全屏模式：一条可以快速扫读的信息流。
 * ┌ 盘中说明条（顶栏切到「盘中」时：当天盘中读数 + 回落到最近收盘日的说明）
 * ├ 结论区（程序按规则拼）+ 指标带（每格独立加载）
 * ├ 吸顶条：滚过结论区后出现摘要行（结论短句 + 4 个核心读数 + 进度）；章节导航滚动联动
 * └ 6 章：每章先一句话读数 + 关键读数，再按优先级排面板（核心整行 / 重要两列 + 窄侧列 / 明细折成一行）
 *
 * 面板从哪来：沿用 review/sections.tsx 的 6 段配置（REVIEW_SECTIONS 的 block），按 `${章节}.${block.key}` 到
 * review/feedMeta.ts 查优先级、列、折叠等元数据；今日情绪那几块（原来整块塞进插槽）在这里拆成单块面板。
 * 接线：日期（date / recentDay）和时段（mode）都从 props 进来，换日期不需要整树重挂。
 */
import { useEffect, type ReactNode } from "react";
import { useAiPage } from "../../../core/ai/pageContext";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { DataState } from "@/components/ui/DataState";
import { ReviewMarketCharts } from "@/components/ReviewMarketCharts";
import { ReviewSentimentRhythm } from "@/components/ReviewSentimentRhythm";
import { useTradingDay } from "@/lib/tradingDay";
import { useMarketReview, type DetailKey, type ReviewData } from "../pages/DailyReview";
import type { ReviewMode } from "@/lib/dailyReviewData";
import { REVIEW_SECTIONS, type ReviewSectionId, type SectionDef } from "../review/sections";
import { coreReadings, feedPanelMeta, panelChanges, readingChange, chapterReadout, type FeedSectionId } from "../review/feedMeta";
import { MetricBand } from "../review/blocks/MetricBand";
import { BreadthCard, ExchangeBreakdown } from "../review/blocks/BreadthCard";
import { IndexQuotes } from "../review/blocks/IndexQuotes";
import { LadderBoard } from "../review/blocks/LadderBoard";
import { LianbanTable } from "../review/blocks/Lianban";
import { FeedBar, type NavChapter } from "../review/feed/FeedBar";
import { FeedChapter, type FeedItem } from "../review/feed/FeedChapter";
import { ConclusionParts, FeedHero, conclusionOf } from "../review/feed/FeedHero";
import { LivePulse } from "../review/feed/LivePulse";
import { useFeedReadings } from "../review/feed/useFeedReadings";
import { useFold } from "../review/useFold";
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
  /** 业务日（后端确认过的复盘日）；用于今日情绪那几块和次日验证 */
  day: string | null;
  /** 用户选的日子（地址里的 ?date=）；不给 = 默认复盘日 */
  date?: string;
  /** 默认复盘日（最近已收盘交易日） */
  recentDay: string | null;
  /** 盘中 / 收盘；盘面只有收盘口径，传「盘中」时回落到最近收盘日并给说明条 */
  mode?: ReviewMode;
  refreshNonce: number;
  panels: TodayPanels;
  onThemes: (tag?: string) => void;
  onVerify: () => void;
  /** 吸顶条右侧附加的操作（如「沉浸式」入口） */
  actions?: ReactNode;
};

export function ReviewBoard({ day, date, recentDay, mode, refreshNonce, panels, onThemes, onVerify, actions }: BoardProps) {
  const { data } = useMarketReview({ day: date, recentDay, refreshNonce, mode, section: "overview", lazyDetails: true });
  const { readings, pending, band } = useFeedReadings(data, panels);
  const [onlyChanges, setOnlyChanges] = useFold("feed:only-changes", false);
  const td = useTradingDay();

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

  /** 拆开或换了画法的 block：键是 `${章节}.${block.key}`，值是这个 block 在信息流里对应的面板 */
  const custom: Record<string, [string, ReactNode][]> = {
    // 指标带放在页头
    "market.band": [],
    "market.charts": data.day ? [["market.charts", <ReviewMarketCharts day={data.day} revision={refreshNonce} height={236} />]] : [],
    "market.indices": data.variant === "historical" ? [] : [["market.indices", <IndexQuotes layout="list" indices={data.R.trend?.indices ?? []} done={partDone("trend")} error={partError("trend")} onRetry={data.onRetryParts} />]],
    "market.breadth": [
      ["market.breadth", <BreadthCard part="chart" breadth={data.breadth} page={data.page} done={partDone("breadth")}
        error={data.breadthError || (data.breadth ? "" : partError("breadth"))} onRetry={data.onRetryParts} />],
      ["market.exchanges", <ExchangeBreakdown breadth={data.breadth} done={partDone("breadth")}
        error={data.breadthError || (data.breadth ? "" : partError("breadth"))} onRetry={data.onRetryParts} />],
    ],
    "market.live": data.liveAvailable && !data.fellBack ? [["market.live", <Link to="/watch" className="feed-inline-link">看今日盘中</Link>]] : [],
    "emotion.rhythm": [
      ...(data.day ? [["emotion.rhythm", <ReviewSentimentRhythm key={data.day} day={data.day} revision={refreshNonce} height={208} />] as [string, ReactNode]] : []),
      ["emotion.cycle", <Body p={cycle} name="涨停池周期位置">{c => <CycleCard cy={c.cycle ?? OFF} />}</Body>],
    ],
    "emotion.today": [
      ["emotion.money", <Body p={emotion} name="昨日涨停股表现" skeleton="metric">{r => <MoneyEffectCard me={r.money_effect ?? (OFF as MoneyEffect)} />}</Body>],
      ["emotion.premium", <Body p={emotion} name="昨日连板股溢价" skeleton="metric">{r => <ConsecPremiumCard cp={r.consec_premium ?? (OFF as ConsecPremium)} />}</Body>],
      ["emotion.matrix", <Body p={facts} name="分板位反馈" skeleton="table">{f => <Matrix fm={f.feedback} />}</Body>],
      ["emotion.loss", <Body p={facts} name="亏损分布">{f => <LossEffectSection le={f.loss_effect} />}</Body>],
    ],
    "relay.ladder": [
      ["relay.ladder", <LadderBoard p={ladder} />],
      ["relay.firstboard", <Body p={firstboard} name="首板明细" skeleton="table">{fb => <FirstBoardPanel fb={fb} />}</Body>],
    ],
    "relay.lianban": [["relay.lianban", <Demand data={data} need={["indicators"]}><LianbanTable short={data.R.short} page={data.page} flat /></Demand>]],
    "relay.seal": [
      ["relay.seal", <Body p={facts} name="封板质量" skeleton="metric">{f => <SealQualitySection sq={f.seal_quality} />}</Body>],
      ["relay.system", <Body p={facts} name="不同涨跌幅制度">{f => <BoardSystemSection bb={f.by_board} />}</Body>],
    ],
    "themes.tree": [["themes.tree", <Body p={themes} name="当日题材">{t => <ThemeTreeView t={t.tree} onOpenThemes={onThemes} />}</Body>]],
    "themes.timing": [["themes.timing", <Body p={facts} name="首封时段分布" skeleton="chart">{f => <Themes ts={f.themes} />}</Body>]],
    "risk.today": [
      ["risk.events", <Body p={facts} name="关键盘面事件">{f => <Ledger el={f.events} />}</Body>],
      ...(day ? [["risk.check", <ReviewCheckSummary day={day} refreshNonce={refreshNonce} onOpen={onVerify} />] as [string, ReactNode]] : []),
    ],
  };
  /** 没拆开的 block 里，哪几块要用按需取的明细 */
  const needs: Record<string, DetailKey[]> = {
    "themes.tiers": ["tiers"], "themes.funds": ["funds"], "themes.dragon": ["funds"], "background.charts": ["indicators"],
  };
  const itemsOf = (section: SectionDef): FeedItem[] => section.blocks.flatMap(block => {
    const id = `${section.id}.${block.key}`;
    const pairs = custom[id] ?? (() => {
      const node = block.render(data, {});
      if (node == null || node === false) return [];
      return [[id, needs[id] ? <Demand data={data} need={needs[id]}>{node}</Demand> : node] as [string, ReactNode]];
    })();
    return pairs.map(([key, node]) => ({ meta: feedPanelMeta(key, section.id as FeedSectionId), node }));
  });

  const chapters = REVIEW_SECTIONS.map(section => ({ section, items: itemsOf(section) }));
  const nav: NavChapter[] = chapters.map(({ section, items }) => {
    const id = section.id as FeedSectionId;
    const readout = chapterReadout(id, readings);
    const changed = readout.stats.some(s => s.change && readingChange(s.change, readings).significant)
      || items.some(it => panelChanges(it.meta.watch, readings).length > 0);
    return { id, title: section.title, short: readout.short,
      state: readout.sentence ? (changed ? "changed" : "ready") : pending[id] ? "loading" : "missing" };
  });

  const shown = data.day ?? day;
  const live = Boolean(data.page?.context.live);
  const settled = data.variant !== "live" || data.page?.context.live === false;
  const unsettled = emotion.state === "done" && emotion.result?.settled === false;
  const meta = shown && <>
    <span className="num">{shown}</span><span className="ml-1">{weekdayOf(shown)}</span>
    <span className="feed-sep" aria-hidden="true">·</span>
    <span className="status-dot mr-1.5 align-middle" data-live={settled && !unsettled ? "1" : undefined} aria-hidden="true" />
    {live ? "盘中" : unsettled ? "未结算 · 读数仍会变化" : settled ? "收盘定稿" : "收盘"}
  </>;
  const heroLoading = !readings.breadthLabel && readings.limitUp == null && (pending.market || pending.emotion);
  const conclusion = conclusionOf(readings);

  return <div className="review-feed" data-only-changes={onlyChanges || undefined}>
    {data.fellBack && <LivePulse day={shown} onClose={() => td.setMode("close")} />}
    <FeedHero readings={readings} loading={heroLoading} meta={meta}>
      <MetricBand data={data} extra={band} onlyChanges={onlyChanges} />
    </FeedHero>
    <FeedBar chapters={nav} core={coreReadings(readings)} onlyChanges={onlyChanges} onToggleChanges={() => setOnlyChanges(!onlyChanges)} extra={actions}
      conclusion={conclusion.length ? <ConclusionParts parts={conclusion} compact /> : <span className="text-3">{shown ?? "盘面"}</span>} />
    {chapters.map(({ section, items }, index) => <FeedChapter key={section.id} id={section.id as ReviewSectionId} index={index} title={section.title}
      items={items} readings={readings} onlyChanges={onlyChanges} pending={pending[section.id as FeedSectionId]} />)}
  </div>;
}
