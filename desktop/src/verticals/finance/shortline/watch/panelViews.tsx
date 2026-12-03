/**
 * 盯盘面板的画法：注册表（todayBoard.ts 的 TODAY_PANELS）里每个 id 在这里接一个组件。
 * 信息流、看板、全屏看板三种形态都用这一份；数据一律从 useWatchData 拿（实时或回放帧），
 * 回放不支持的面板由 WatchPanelView 统一换成「这块不支持回放」，面板自己不用判断。
 *
 * 加新面板：todayBoard.ts 登记一条 → 在 PANEL_VIEWS 里加一行。最小示例见 docs/handoff/worklog/benchmark-batch3-frame-done.md。
 */
import type { ComponentType, ReactNode } from "react";
import { Activity, BarChart3, CalendarDays, CheckSquare, Clock, Flag, Gavel, Layers, List, Radio, ListOrdered, Route, Table2, TrendingUp, Wind, Zap } from "lucide-react";
import { DataState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { BreadthPanel } from "../BreadthPanel";
import { Auction, Checks, PathTable } from "../IntradayTab";
import { LiveLadder } from "../LiveLadderPanel";
import { AlertTile, LiveTab, PoolTile, TodayStatusBar } from "../LiveTab";
import { RanksPanel } from "../RanksPanel";
import { ThemeLimitsPanel } from "../ThemeLimitsPanel";
import { AuctionTop, ClosedProgress, LadderNames, LiveBand, PathChart, PlanList, YesterdaySummary } from "../TodayDesk";
import { VanePanel } from "../VanePanel";
import { todayPanelMeta, type WatchPanelIcon } from "../todayBoard";
import { ReplayUnsupported, replaySupport, useWatchData, type WatchData } from "./WatchData";

export const PANEL_ICONS: Record<WatchPanelIcon, ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean | "true" }>> = {
  activity: Activity, bar: BarChart3, calendar: CalendarDays, check: CheckSquare, clock: Clock, flag: Flag, gavel: Gavel, layers: Layers,
  list: List, radio: Radio, rank: ListOrdered, route: Route, table: Table2, trend: TrendingUp, wind: Wind, zap: Zap,
};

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
  liveLadder: d => <LiveLadder v={d.poll.data} />,
  breadth: d => <BreadthPanel board={d.board} />,
  path: (d, variant) => (d.intraday.state === "failed" ? <DataState error={d.intraday.why} errorTitle="盘中读数没取到" className={variant === "feed" ? "panel px-3" : undefined} />
    : <PathChart r={d.r} onDetail={variant === "feed" ? d.onOpenData : undefined} />),
  checks: (d, variant) => (d.r ? <Checks checks={d.r.checks} date={d.r.date} closed={d.r.trading_day === false} today={d.r.today} /> : variant === "feed" ? null : waiting(d, "验证条件", variant)),
  slots: (d, variant) => (d.r ? <PathTable slots={d.r.slots} closed={d.r.trading_day === false} today={d.r.today} /> : waiting(d, "时点快照", variant)),
  status: d => (d.poll.data ? <TodayStatusBar v={d.poll.data} paused={!d.poll.live} error={d.poll.error} onRetry={d.poll.refresh} onOpenData={d.onOpenData} />
    : <DataState loading rows={1} source="行情池与报价" />),
  // 信息流里行情池和异动流是同一块（左行情池、右异动流）；看板里各占一格
  pool: (d, variant) => (variant === "feed" ? <LiveTab poll={d.poll} hideStatus onOpenData={d.onOpenData} /> : <PoolTile poll={d.poll} />),
  alerts: d => <AlertTile poll={d.poll} />,
  themes: d => <ThemeLimitsPanel board={d.board} />,
  ranks: d => <RanksPanel board={d.board} />,
  vane: d => <VanePanel board={d.board} />,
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
