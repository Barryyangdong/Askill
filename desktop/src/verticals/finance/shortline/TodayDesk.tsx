/**
 * 今日页（/watch）的信息流，按交易阶段排章（面板清单和每阶段的章节在 todayBoard.ts，和全屏看板同一份）：
 * - 盘前：昨日复盘 → 今日待验证（验证条件 · 昨日梯队）→ 行情与异动
 * - 竞价：竞价（昨日涨停股竞价强弱 · 竞价最强）→ 行情与异动（实时连板天梯 · 行情池；按竞价涨幅再列一遍的昨日梯队和竞价最强、行情池重复，不排）
 * - 盘中：盘中读数（指标带 · 涨跌分布与量能）→ 行情与异动（实时连板天梯 · 行情池 · 异动流）→ 题材与排名（题材涨停 · 综合排名 · 昨日风向标）→ 情绪路径与验证
 * - 收盘后：收盘定稿（进度 + 「开始复盘」+ 指标带 · 涨跌分布与量能）→ 题材与排名 → 情绪路径与验证 → 行情与异动
 * 交易阶段来自盯盘轮询（v.phase），也可以由外部传入（接全局交易日条时用）。
 * 状态行只在页头「此刻」下面画一次；缺口、报价覆盖、时点快照、口径收进「数据」抽屉（onOpenData，见 WatchDataDrawer.tsx）。
 * 股票名一律点开全站个股抽屉（StockLink）。
 */
import { useMemo, type ReactNode } from "react";
import { ArrowRight, Check, Circle, Loader2 } from "lucide-react";
import { JourneyLink } from "@/components/JourneyLink";
import { DataState } from "@/components/ui/DataState";
import { EChart } from "@/components/ui/EChart";
import { MarketBadge } from "@/components/ui/MarketBadge";
import { StockLink } from "@/components/StockLink";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { usePalette } from "@/components/ui/chartPalette";
import { cn } from "@/lib/utils";
import { historyReading, useReviewHistory } from "../review/useReviewExtras";
import { weekdayOf } from "./ReviewBoard";
import { latestSnapshot, type IntradayState } from "./IntradayTab";
import { ladderStats, TodayStatusBar } from "./LiveTab";
import { EMPTY_WATCH, WatchDataProvider, liveWatchData, type WatchData } from "./watch/WatchData";
import { WatchPanelView } from "./watch/panelViews";
import { boardReadout } from "./watchBoard";
import { useWatchBoard } from "./useWatchBoard";
import { reading } from "./format";
import type { WatchPoll } from "./useWatchPoll";
import type { IntradayResult, LadderWatchRow, WatchView } from "./watchTypes";
import { FeedBar, type NavChapter } from "../review/feed/FeedBar";
import { FlowChapter, FlowHero } from "../review/feed/Flow";
import { STAGE_TEXT, TODAY_FEED, todayChapter, todayPanelsOf, type TodayChapterId, type TodayStage } from "./todayBoard";
import { TODAY_HERO_RULE, TODAY_RULES, stageOf, themesChapterReadout, todayChapterReadout, todayConclusion, todayCore } from "./todayReadings";

export type { TodayStage };
export { stageOf };

/** 盘中指标带：最新一张时点快照的全市场读数 + 昨日涨停股此刻的强弱（3 秒一刷，数值变化闪一下） */
export function LiveBand({ v, r }: { v: WatchView | null; r: IntradayResult | null }) {
  const snap = latestSnapshot(r);
  const live = snap?.live;
  const ls = v?.ladder ? ladderStats(v.ladder.rows) : null;
  const cells: { label: string; value: ReactNode; sub?: ReactNode }[] = [
    { label: "涨停", value: <Num value={live?.limit_up} digits={0} colorBy="up" flash />, sub: snap && live ? `${snap.slot} 快照` : "待 09:35 快照" },
    { label: "炸板", value: <Num value={live?.broken} digits={0} flash />, sub: live?.broken_rate != null ? <>炸板率 <Num value={live.broken_rate * 100} digits={0} unit="%" /></> : undefined },
    { label: "跌停", value: <Num value={live?.limit_down} digits={0} colorBy="down" flash /> },
    { label: "最高板", value: <Num value={live?.highest_board} digits={0} unit=" 板" flash />, sub: live?.consec_count != null ? `连板 ${live.consec_count} 只` : undefined },
    { label: "1进2", value: <Num value={live?.promotion_1to2 == null ? null : live.promotion_1to2 * 100} digits={0} unit="%" flash />, sub: "盘中暂算" },
    { label: "昨涨停 · 中位", value: <Num value={snap?.cohort.median} unit="%" signed colorBy="sign" flash />, sub: snap ? `红盘 ${Math.round(snap.cohort.up_rate * 100)}%` : undefined },
    { label: "昨涨停 · 此刻", value: ls && ls.sample ? <><Num value={ls.up} digits={0} colorBy="up" flash /><span className="mx-0.5 text-3">/</span><Num value={ls.down} digits={0} colorBy="down" flash /></> : "—",
      sub: ls ? `封住 ${ls.sealed ?? "—"} · 取到 ${ls.sample}/${ls.total}` : v ? undefined : "没有逐只报价" },
  ];
  return (
    <div className="panel metric-strip today-band" role="group" aria-label="盘中指标带">
      {cells.map(c => <div key={c.label} className="metric-strip-cell">
        <p className="truncate text-micro text-2">{c.label}</p>
        <p className="mt-1 truncate text-metric font-semibold leading-tight text-1">{c.value}</p>
        {c.sub && <p className="mt-0.5 truncate text-caption text-3">{c.sub}</p>}
      </div>)}
    </div>
  );
}

/** 情绪路径：各时点昨日涨停股中位涨幅（线）和全市场涨停家数（柱），只标最新值 */
export function PathChart({ r, onDetail }: { r: IntradayResult | null; onDetail?: () => void }) {
  const palette = usePalette();
  const slots = r?.slots ?? [];
  const option = useMemo(() => {
    if (!slots.some(s => s.snapshot)) return null;
    const med = slots.map(s => s.snapshot?.cohort.median ?? null);
    const zt = slots.map(s => s.snapshot?.live?.limit_up ?? null);
    const lastIdx = med.reduce((at, v, i) => (v == null ? at : i), -1);
    return {
      grid: { left: 8, right: 40, top: 18, bottom: 22 },
      tooltip: { trigger: "axis" },
      xAxis: { type: "category", data: slots.map(s => s.slot) },
      yAxis: [
        { type: "value", position: "right", splitNumber: 3, axisLabel: { formatter: (v: number) => `${v}%` } },
        { type: "value", show: false },
      ],
      series: [
        { type: "bar", name: "涨停家数", yAxisIndex: 1, barMaxWidth: 16, data: zt, itemStyle: { color: palette.rise, opacity: 0.35 } },
        { type: "line", name: "昨涨停中位", data: med, connectNulls: false, symbol: "circle", symbolSize: 4, lineStyle: { color: palette.strong, width: 1.5 }, itemStyle: { color: palette.strong },
          label: { show: true, position: "top", fontSize: 11, color: palette.strong, formatter: (p: { dataIndex: number; value: number }) => p.dataIndex === lastIdx ? `${p.value > 0 ? "+" : ""}${p.value}%` : "" } },
      ],
    };
  }, [slots, palette]);
  return (
    <Panel title="情绪路径" meta={<><span className="text-1">●</span> 昨涨停中位 <span className="ml-2 text-up">●</span> 涨停家数</>} dense
      actions={onDetail && r && <button type="button" onClick={onDetail} className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">
        各时点读数 <span className="num text-3">{slots.filter(s => s.snapshot).length}/{slots.length}</span></button>}>
      {!r ? <div className="p-3"><DataState loading skeleton="chart" /></div>
        : !option ? <p className="p-3 text-body text-3">{r.today ? "还没有存到时点快照。后台在 09:25 / 09:35 / 10:00 / 11:30 / 14:00 / 15:00 自动存。" : "这一天没存到时点快照。"}</p>
        : <EChart option={option} height={180} />}
    </Panel>
  );
}

/** 盘前：昨日复盘五个数（情绪历史里那一天的读数） */
export function YesterdaySummary({ day }: { day: string | null }) {
  const h = useReviewHistory(day);
  const read = (k: string) => historyReading(h.value, day, k);
  const zt = read("limit_up"), top = read("highest_board"), br = read("broken_rate"), me = read("money_effect"), p12 = read("promotion_1to2");
  const cells = [
    { label: "涨停", value: <Num value={zt.value} digits={0} colorBy="up" /> },
    { label: "最高连板", value: <Num value={top.value} digits={0} unit=" 板" /> },
    { label: "炸板率", value: <Num value={br.value == null ? null : br.value * 100} digits={1} unit="%" /> },
    { label: "1进2", value: <Num value={p12.value == null ? null : p12.value * 100} digits={0} unit="%" /> },
    { label: "昨涨停今 · 中位", value: <Num value={me.value} unit="%" signed colorBy="sign" /> },
  ];
  return (
    <Panel title="昨日复盘" meta={day ? `${day} ${weekdayOf(day)}` : undefined} dense
      actions={day && <JourneyLink to={`/shortline?date=${day}`} className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">看完整复盘</JourneyLink>}>
      {!h.done && !h.value ? <div className="p-3"><DataState loading skeleton="metric" /></div>
        : h.error && !h.value ? <div className="p-3"><DataState error={h.error} errorTitle="昨日读数没取到" /></div>
        : <div className="metric-strip">{cells.map(c => <div key={c.label} className="metric-strip-cell">
            <p className="truncate text-micro text-2">{c.label}</p>
            <p className="mt-1 text-metric font-semibold text-1">{c.value}</p>
          </div>)}</div>}
    </Panel>
  );
}

/** 盘前：昨晚写的验证条件（只列条件，盘中才有读数） */
export function PlanList({ r }: { r: IntradayResult | null }) {
  const items = r?.checks.items ?? [];
  return (
    <Panel title="今日待验证" meta={r?.checks.set_date ? `${r.checks.set_date} 晚上写的` : undefined}
      actions={<JourneyLink to="/shortline/verify" className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">写 / 改条件</JourneyLink>}>
      {!r ? <DataState loading rows={3} />
        : !items.length ? <DataState status="empty" emptyText="昨晚没写验证条件。"
            emptyAction={<JourneyLink to="/shortline/verify" className="inline-flex h-7 items-center rounded border border-line-strong px-2.5 text-caption text-1 hover:bg-layer">去写</JourneyLink>} />
        : <ul className="divide-y divide-line">{items.map(it => <li key={it.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-body">
            <span className="text-1">{it.label}</span>
            <span className="text-2">预期{it.direction_label}</span>
            <span className="num text-caption text-3">昨 {reading(it.base_value, it.kind, it.unit)}</span>
            {it.close_only && <span className="text-caption text-3">收盘后判断</span>}
            {it.reason && <span className="w-full truncate text-caption text-3" title={it.reason}>{it.reason}</span>}
          </li>)}</ul>}
    </Panel>
  );
}

/** 昨日梯队（按板位分组的名单；盘前没有当日行情，只列名字） */
export function LadderNames({ v, sortByPct }: { v: WatchView | null; sortByPct?: boolean }) {
  if (!v) return <Panel title="昨日梯队"><DataState loading rows={4} /></Panel>;
  if (!v.ladder) return <Panel title="昨日梯队"><DataState status="empty" emptyText="昨日梯队这次没取到。" /></Panel>;
  const groups = new Map<number, LadderWatchRow[]>();
  for (const row of v.ladder.rows) groups.set(row.boards, [...(groups.get(row.boards) ?? []), row]);
  const levels = [...groups.entries()].sort((a, b) => b[0] - a[0]);
  return (
    <Panel title="昨日梯队" meta={`${v.ladder.sample_date} 涨停 ${v.ladder.rows.length} 只 · 最高 ${v.ladder.highest} 板`} dense>
      <div className="today-ladder">
        {levels.map(([boards, rows]) => {
          const list = sortByPct ? [...rows].sort((a, b) => (b.pct ?? -99) - (a.pct ?? -99)) : rows;
          return <div key={boards} className="today-ladder-row">
            <span className="flex items-center gap-1.5"><MarketBadge kind="board" n={boards} /><span className="num text-caption text-3">{rows.length}</span></span>
            <ul className="flex flex-wrap gap-1">{list.map(r => <li key={r.code} className="ladder-chip" title={`${r.name} ${r.code} · ${r.sector}`}>
              <StockLink code={r.code} name={r.name} meta={{ boards: r.boards }} className="stock-name truncate" />
              {r.pct != null && r.today && <Num value={r.pct} unit="%" signed colorBy="sign" className="text-micro" />}
            </li>)}</ul>
          </div>;
        })}
      </div>
    </Panel>
  );
}

/** 竞价：昨日梯队按竞价涨幅从高到低 */
export function AuctionTop({ v }: { v: WatchView | null }) {
  const rows = (v?.ladder?.rows ?? []).filter(r => r.today && r.pct != null).sort((a, b) => b.pct! - a.pct!).slice(0, 10);
  return (
    <Panel title="竞价最强 10 只" meta="昨日涨停股 · 按此刻涨幅" dense>
      {!v ? <div className="p-3"><DataState loading rows={5} /></div> : !rows.length ? <p className="p-3 text-body text-3">竞价行情还没取到。</p> : (
        <ol className="divide-y divide-line">{rows.map((r, i) => <li key={r.code} className="flex h-9 items-center gap-3 px-3 text-body">
          <span className="num w-4 text-caption text-3">{i + 1}</span>
          <MarketBadge kind="board" n={r.boards} />
          <span className="min-w-0 flex-1 truncate"><StockLink code={r.code} name={r.name} meta={{ boards: r.boards }} className="stock-name" /></span>
          <span className="text-caption text-3">{r.sector}</span>
          <Num value={r.pct} unit="%" signed colorBy="sign" flash className="w-16 text-right" />
        </li>)}</ol>
      )}
    </Panel>
  );
}

type Step = { label: string; state: "done" | "pending" | "waiting"; note: string };

/** 收盘定稿进度：15:00 快照、涨停池定稿、盘后榜单（龙虎榜 / 两融通常 18:00 后齐） */
export function closeSteps(v: WatchView | null, r: IntradayResult | null): Step[] {
  const close = r?.slots.find(s => s.slot === "15:00");
  const clock = v?.clock ?? "";
  const after = (hhmm: string) => clock >= hhmm;
  return [
    { label: "15:00 收盘快照", state: close?.state === "saved" ? "done" : close?.state === "upcoming" ? "waiting" : "pending",
      note: close?.state === "saved" ? `${close.snapshot?.clock ?? ""} 存好` : close?.reason ?? "等收盘后自动存" },
    { label: "涨停池与情绪四项", state: after("15:30") ? "done" : "pending", note: after("15:30") ? "收盘池已出，可以复盘" : "15:30 前后定稿" },
    { label: "龙虎榜、两融", state: after("18:00") ? "done" : "waiting", note: after("18:00") ? "已发布" : "通常 18:00 后齐，复盘里会标「还没出」" },
  ];
}

export function ClosedProgress({ v, r }: { v: WatchView | null; r: IntradayResult | null }) {
  const day = v?.trading_day === false || v?.phase === "weekend" ? v?.quote_day : v?.date;
  const steps = closeSteps(v, r);
  const ready = steps[1]!.state === "done";
  return (
    <Panel className="today-close" dense>
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3 p-4">
        <div className="min-w-0">
          <p className="text-micro text-2">收盘定稿</p>
          <p className="mt-1 text-title font-semibold text-1">{day ? `${day} ${weekdayOf(day)}` : "—"}{v?.trading_day === false && <span className="ml-2 text-caption font-normal text-3">今天休市，看上一个交易日</span>}</p>
        </div>
        <ol className="flex flex-1 flex-wrap gap-x-6 gap-y-2">
          {steps.map(s => <li key={s.label} className="flex items-start gap-2 text-body">
            {s.state === "done" ? <Check className="mt-0.5 h-3.5 w-3.5 text-2" strokeWidth={2} aria-label="已完成" />
              : s.state === "pending" ? <Loader2 className="mt-0.5 h-3.5 w-3.5 animate-spin text-warn" aria-label="进行中" />
              : <Circle className="mt-0.5 h-3.5 w-3.5 text-3" strokeWidth={1.75} aria-label="等待" />}
            <span><span className={s.state === "done" ? "text-1" : "text-2"}>{s.label}</span><span className="block text-caption text-3">{s.note}</span></span>
          </li>)}
        </ol>
        {day && <JourneyLink to={`/shortline?date=${day}`} className={cn("inline-flex h-8 shrink-0 items-center gap-1.5 rounded px-4 text-body font-medium",
          ready ? "bg-accent text-white hover:bg-accent/90" : "border border-line-strong text-1 hover:bg-layer")}>
          开始复盘 <ArrowRight className="h-3.5 w-3.5" />
        </JourneyLink>}
      </div>
    </Panel>
  );
}

/** 一章里的内容：按注册表（todayBoard.ts）这一阶段排进这一章的面板逐个画（画法在 watch/panelViews.tsx，三种形态同一份）；相邻两块并排 */
function chapterBody(stage: TodayStage, id: TodayChapterId, replaying: boolean): ReactNode {
  const panels = todayPanelsOf(stage, id);
  // 行情池和异动流在信息流里是同一块（LiveTab：左行情池、右异动流）；回放时「各时点读数」接在情绪路径一章后面
  const ids = [...panels.map(p => p.id).filter(x => x !== "alerts"), ...(replaying && id === "path" ? ["slots"] : [])];
  const nodes = ids.map(x => <WatchPanelView key={x} id={x} variant="feed" />);
  const pairs = (id === "plan" || id === "auction" || id === "path") && panels.length === 2;
  return pairs ? <><div className="flow-cols" data-ratio={id === "auction" ? "wide" : undefined}>{nodes.slice(0, 2)}</div>{nodes.slice(2)}</> : <>{nodes}</>;
}

/**
 * 今日页的主体（信息流）：页头「此刻」一句话 + 状态行，吸顶条按阶段列几章（滚动联动、每章一句短读数），
 * 下面按阶段排章：盘前 昨日复盘 → 今日待验证 → 行情与异动；竞价 竞价 → 昨日梯队 → 行情与异动；
 * 盘中 盘中读数 → 行情与异动 → 情绪路径与验证；收盘后 收盘定稿 → 情绪路径与验证 → 行情与异动。
 * 数据：页面给 data（watch/WatchData.tsx 的统一数据源，实时或回放帧）；不给（测试、嵌入）就用 poll / intraday 两个属性拼一份实时的。
 * stage 不给就按数据源里的阶段；actions = 吸顶条右侧的「沉浸式 Shift+F」；onOpenData 打开「数据与口径」抽屉。
 */
export function TodayDesk({ poll: pollProp, intraday: intradayProp, data: given, stage: forced, actions, onOpenData }: {
  poll?: WatchPoll; intraday?: IntradayState; data?: WatchData; stage?: TodayStage; actions?: ReactNode; onOpenData?: () => void;
}) {
  const liveStage = forced ?? (pollProp?.data ? stageOf(pollProp.data.phase, pollProp.data.trading_day) : null);
  // 盘中四个面板共用的一条轮询（盘前、竞价的信息流里没有这些面板，不问）；页面给了 data 时由页面取
  const ownBoard = useWatchBoard(!given && (liveStage === "live" || liveStage === "closed"));
  const data = useMemo<WatchData>(() => given ?? liveWatchData(pollProp ?? EMPTY_WATCH.poll, intradayProp ?? EMPTY_WATCH.intraday, ownBoard, liveStage, onOpenData),
    [given, pollProp, intradayProp, ownBoard, liveStage, onOpenData]);
  const { poll, intraday, r, board } = data;
  const v = poll.data;
  const replay = data.replay;
  const stage = given ? forced ?? data.stage : liveStage;
  const conclusion = useMemo(() => stage ? todayConclusion(stage, v, r) : null, [stage, v, r]);
  if (!stage) return poll.error ? <DataState error={poll.error} errorTitle="今天的行情没取到" onRetry={poll.refresh} /> : <DataState loading skeleton="table" rows={8} source="行情池与报价" />;
  const chapters = TODAY_FEED[stage];
  const readouts = Object.fromEntries(chapters.map(c => [c, c === "themes" ? boardReadout(board.view)
    : c === "gate" || c === "desk" ? themesChapterReadout(c, data.themes.view) : todayChapterReadout(c, v, r)])) as Record<TodayChapterId, ReturnType<typeof todayChapterReadout>>;
  const pendingOf = (c: TodayChapterId) => replay ? intraday.state === "loading" && c !== "market" && c !== "themes" && c !== "gate" && c !== "desk"
    : c === "market" ? !v : c === "themes" ? !board.view && !board.error : c === "gate" || c === "desk" ? !data.themes.view && !data.themes.error : intraday.state === "loading";
  const nav: NavChapter<TodayChapterId>[] = chapters.map(c => ({ id: c, title: todayChapter(c).title, short: readouts[c].short,
    state: readouts[c].sentence ? "ready" : pendingOf(c) ? "loading" : "missing" }));
  const status = v && !replay && <TodayStatusBar v={v} paused={!poll.live} error={poll.error} onRetry={poll.refresh} onOpenData={onOpenData ?? data.onOpenData} />;
  return (
    <WatchDataProvider value={data}>
    <div className="review-feed flow-feed today-page" data-stage={stage} data-replay={replay ? "true" : undefined}>
      <p className="sr-only">交易阶段：{STAGE_TEXT[stage]}</p>
      <FlowHero kicker={replay ? "回放" : "此刻"} rule={TODAY_HERO_RULE} line={conclusion?.parts.join(" · ") ?? ""} loading={intraday.state === "loading" || (!v && !replay)} mood={conclusion?.mood}
        meta={replay ? <><span className="num">{replay.date ?? ""}</span>{replay.date && <span className="ml-1">{weekdayOf(replay.date)}</span>}<span className="feed-sep" aria-hidden="true">·</span>回放到 <span className="num">{replay.clock}</span></>
          : v ? <><span className="num">{v.date}</span><span className="ml-1">{weekdayOf(v.date)}</span><span className="feed-sep" aria-hidden="true">·</span>{v.phase_label}</> : null}>
        {status}
      </FlowHero>
      <FeedBar<TodayChapterId> chapters={nav} core={todayCore(v, r)} extra={actions} label="今日目录" group="盯盘"
        conclusion={conclusion?.parts.length ? <span className="num truncate">{conclusion.parts.slice(0, 3).join(" · ")}</span> : <span className="text-3">盯盘</span>} />
      {chapters.map((c, i) => (
        <FlowChapter key={c} id={c} index={i} title={todayChapter(c).title} readout={readouts[c]} rule={TODAY_RULES[c]} pending={pendingOf(c)}>
          {chapterBody(stage, c, Boolean(replay))}
        </FlowChapter>
      ))}
    </div>
    </WatchDataProvider>
  );
}
