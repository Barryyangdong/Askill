/**
 * 盯盘面板的画法：注册表（todayBoard.ts 的 TODAY_PANELS）里每个 id 在这里接一个组件。
 * 信息流、看板、全屏看板三种形态都用这一份；数据一律从 useWatchData 拿（实时或回放帧），
 * 回放不支持的面板由 WatchPanelView 统一换成「这块不支持回放」，面板自己不用判断。
 *
 * 加新面板：todayBoard.ts 登记一条 → 在 PANEL_VIEWS 里加一行。最小示例见 docs/handoff/worklog/benchmark-batch3-frame-done.md。
 */
import type { ComponentType, ReactNode } from "react";
import {
  Activity, ArrowLeftRight, BarChart3, CalendarDays, CandlestickChart, CheckSquare, Clock, Compass, Crown, DoorOpen, Flag, Gavel, LayoutGrid, Layers, LineChart, List,
  ListOrdered, Radio, Route, Signal, Star, Table2, TrendingUp, Users, Volume2, Wallet, Wind, Zap,
} from "lucide-react";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { DataState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { BreadthPanel } from "../BreadthPanel";
import { Auction, Checks, PathTable } from "../IntradayTab";
import { LiveTab, TodayStatusBar } from "../LiveTab";
import { AuctionTop, ClosedProgress, LadderNames, LiveBand, PathChart, PlanList, YesterdaySummary } from "../TodayDesk";
import { todayPanelMeta, type WatchPanelIcon } from "../todayBoard";
import { ReplayUnsupported, replaySupport, useWatchData, type WatchData } from "./WatchData";
import { KlinePanel, MinutePanel } from "./ChartPanels";
import { GatePanel, PlanLivePanel, PositionsPanel, WatchStocksPanel } from "./DeskPanels";
import { FlowPanel } from "./FlowPanel";
import { LinkedAlerts, MarketMoodStrip, LinkedLiveLadder, LinkedPool, LinkedRanks, LinkedThemeLimits, LinkedVane } from "./LinkedPanels";
import { AuctionRankPanel, DragonPanel, ThemeLadderPanel, VaneMarketPanel, VaneTodayPanel } from "./LeaderPanels";
import { AllThemesPanel, MembersPanel, ThemeOverviewPanel, WatchThemesPanel } from "./ThemesPanels";
import { VoicePanel } from "./VoicePanel";

export const PANEL_ICONS: Record<WatchPanelIcon, ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean | "true" }>> = {
  activity: Activity, bar: BarChart3, calendar: CalendarDays, check: CheckSquare, clock: Clock, flag: Flag, gavel: Gavel, layers: Layers,
  list: List, radio: Radio, rank: ListOrdered, route: Route, table: Table2, trend: TrendingUp, wind: Wind, zap: Zap,
  candle: CandlestickChart, compass: Compass, crown: Crown, door: DoorOpen, flow: ArrowLeftRight, grid: LayoutGrid, line: LineChart, members: Users,
  speaker: Volume2, stairs: Signal, star: Star, wallet: Wallet,
};

/** 持仓管理：隐私模式在这里读，交给面板（面板从父组件收 hide）。🔴 这块不登记任何给 AI 的上下文 */
function PositionsTile({ d }: { d: WatchData }) {
  const { on: hide } = usePrivacyMode();
  return <PositionsPanel positions={d.positions} hide={hide} replay={d.mode === "replay"} />;
}

export type WatchVariant = "feed" | "board";
type View = (d: WatchData, variant: WatchVariant) => ReactNode;

/** 时点快照还没到：没取到写原因，还在取画骨架 */
function waiting(d: WatchData, title: string, variant: WatchVariant): ReactNode {
  const body = d.intraday.state === "failed" ? <DataState error={d.intraday.why} errorTitle={`${title}没取到`} /> : <DataState loading rows={3} source={title} />;
  return variant === "feed" ? <Panel title={title}>{body}</Panel> : body;
}
/** 前一个交易日：轮询里的梯队样本日，回放时用快照记下的前一日 */
const prevDay = (d: WatchData): string | null =>
  d.poll.data?.ladder?.sample_date ?? d.r?.auction?.prev_date ?? d.r?.slots.find(s => s.snapshot)?.snapshot?.prev_date ?? d.r?.checks.set_date ?? null;

/** 面板 id → 画法。新面板在这里加一行 */
export const PANEL_VIEWS: Record<string, View> = {
  yesterday: d => <YesterdaySummary day={prevDay(d)} />,
  plan: (d, variant) => (d.r || d.intraday.state === "loading" ? <PlanList r={d.r} /> : waiting(d, "验证条件", variant)),
  auction: (d, variant) => (d.r ? <Auction snap={d.r.auction} reason={d.r.auction_reason} basisLabel={d.r.basis_labels.open} /> : waiting(d, "昨日涨停股 · 竞价强弱", variant)),
  auctionTop: d => <AuctionTop v={d.poll.data} />,
  ladderNames: d => <LadderNames v={d.poll.data} sortByPct={d.stage === "auction"} />,
  close: d => <ClosedProgress v={d.poll.data} r={d.r} />,
  band: (d, variant) => (d.poll.data || d.r ? <LiveBand v={d.poll.data} r={d.r} /> : variant === "feed" && d.mode === "live" ? null : waiting(d, "盘中读数", "board")),
  liveLadder: d => <LinkedLiveLadder v={d.poll.data} />,
  breadth: d => <><MarketMoodStrip vane={d.themes.view?.vane?.data ?? null} /><BreadthPanel board={d.board} /></>,
  path: (d, variant) => (d.intraday.state === "failed" ? <DataState error={d.intraday.why} errorTitle="盘中读数没取到" className={variant === "feed" ? "panel px-3" : undefined} />
    : <PathChart r={d.r} onDetail={variant === "feed" ? d.onOpenData : undefined} />),
  checks: (d, variant) => (d.r ? <Checks checks={d.r.checks} date={d.r.date} closed={d.r.trading_day === false} today={d.r.today} /> : variant === "feed" ? null : waiting(d, "验证条件", variant)),
  slots: (d, variant) => (d.r ? <PathTable slots={d.r.slots} closed={d.r.trading_day === false} today={d.r.today} /> : waiting(d, "时点快照", variant)),
  status: d => (d.poll.data ? <TodayStatusBar v={d.poll.data} paused={!d.poll.live} error={d.poll.error} onRetry={d.poll.refresh} onOpenData={d.onOpenData} />
    : <DataState loading rows={1} source="行情池与报价" />),
  // 信息流里行情池和异动流是同一块（左行情池、右异动流）；看板里各占一格
  pool: (d, variant) => (variant === "feed" ? <LiveTab poll={d.poll} hideStatus onOpenData={d.onOpenData} /> : <LinkedPool poll={d.poll} />),
  alerts: d => <LinkedAlerts poll={d.poll} />,
  themes: d => <LinkedThemeLimits board={d.board} />,
  ranks: d => <LinkedRanks board={d.board} />,
  vane: d => <LinkedVane board={d.board} />,
  // 第四批：题材读数（shortline_watch_themes）、持仓（只在本机）、图表、计划对照、语音
  allThemes: d => <AllThemesPanel themes={d.themes} />,
  members: d => <MembersPanel themes={d.themes} />,
  flow: d => <FlowPanel themes={d.themes} />,
  themeLadder: d => <ThemeLadderPanel themes={d.themes} />,
  watchStocks: () => <WatchStocksPanel />,
  watchThemes: d => <WatchThemesPanel themes={d.themes} />,
  minute: d => <MinutePanel themes={d.themes} />,
  kline: d => <KlinePanel themes={d.themes} />,
  themeOverview: d => <ThemeOverviewPanel themes={d.themes} />,
  dragon: d => <DragonPanel themes={d.themes} />,
  auctionRank: d => <AuctionRankPanel themes={d.themes} />,
  vaneToday: d => <VaneTodayPanel themes={d.themes} />,
  vaneMarket: d => <VaneMarketPanel themes={d.themes} />,
  gate: d => <GatePanel themes={d.themes} />,
  positions: d => <PositionsTile d={d} />,
  planLive: d => <PlanLivePanel r={d.r} />,
  voice: () => <VoicePanel />,
};

/** 按 id 画一个面板（不是 hook，看板格的 render 函数里也能用）。回放不支持的原地写明 */
export function renderWatchPanel(id: string, d: WatchData, variant: WatchVariant): ReactNode {
  const meta = todayPanelMeta(id);
  const view = PANEL_VIEWS[id];
  if (!meta || !view) return <p className="p-3 text-body text-3" role="status">这个面板在当前版本里没有了。</p>;
  const { supported, reason } = replaySupport(id, d);
  if (!supported) return <ReplayUnsupported title={meta.title} reason={reason} />;
  return view(d, variant);
}

/** 组件写法：数据从上下文拿 */
export function WatchPanelView({ id, variant }: { id: string; variant: WatchVariant }) {
  const d = useWatchData(id);
  return <>{renderWatchPanel(id, d, variant)}</>;
}
