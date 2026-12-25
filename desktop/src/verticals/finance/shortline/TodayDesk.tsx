/**
 * 盯盘的几块面板画法：指标带、情绪路径、昨日复盘、验证条件、昨日梯队名单、竞价最强、收盘进度。
 * 看板和全屏看板都从 watch/panelViews.tsx 用它们。
 * （原来这里还是今日页的「信息流」形态，2026-12-10 去掉了：盯盘只有看板和全屏看板。）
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
import { historyReading, RECENT_DAYS, useReviewHistory } from "../review/useReviewExtras";
import { weekdayOf } from "./ReviewBoard";
import { ladderStats, sealedText } from "./LiveTab";
import { BandCell } from "./LiveNames";
import { topBoardText } from "./nameLists";
import { sectorName } from "./sectorName";
import { reading } from "./format";
import type { IntradayResult, LadderWatchRow, LiveNameKind, ReplayFrame, WatchView } from "./watchTypes";
import type { TodayStage } from "./todayBoard";
import { marketShut, nowReading, sessionRows, stageOf } from "./todayReadings";

export type { TodayStage };
export { stageOf };

interface BandItem { label: string; value: ReactNode; sub?: ReactNode; kind?: LiveNameKind }

/** 盘中指标带：此刻（或最新一张时点快照）的全市场读数 + 昨日涨停股此刻的强弱（3 秒一刷，数值变化闪一下）。炸板、跌停、最高板点开看是哪几只 */
export function LiveBand({ v, r, replayFrame }: { v: WatchView | null; r: IntradayResult | null; replayFrame?: ReplayFrame }) {
  if (!replayFrame && v?.trading_day && v.phase === "pre_open") {
    return <p className="p-3 text-caption text-2" role="status">等待今日行情。09:15 起采集竞价报价，09:30 起更新盘中情绪指标。</p>;
  }
  const { live, label, median, up_rate, names, at } = nowReading(v, r);
  const ls = v?.ladder ? ladderStats(sessionRows(v)!) : null;
  // 部分历史日只保留分钟帧，没有当日定时快照。上方已显示全市场家数，这里补充同帧指数，保留昨涨停股反馈。
  const indices = !live && replayFrame?.breadth ? replayFrame.indices?.slice(0, 5) : null;
  const top = topBoardText(names?.consec, live?.highest_board);
  // 收盘后涨停池还会变，17:00 才定稿；休市日看的是上一交易日，早定稿了
  const settling = v?.trading_day !== false && v?.phase === "closed" && v.clock < "17:00";
  const p12Note = replayFrame || !v || stageOf(v.phase, v.trading_day) !== "closed" ? "盘中暂算" : settling ? "17:00 才定稿" : "收盘";
  const market: BandItem[] = indices?.length ? indices.map(index => ({
    label: index.name, value: <Num value={index.price} />, sub: <Num value={index.pct} unit="%" signed colorBy="sign" />,
  })) : [
    { label: "涨停", value: <Num value={live?.limit_up} digits={0} colorBy="up" flash />, sub: label },
    { label: "炸板", kind: "broken", value: <Num value={live?.broken} digits={0} flash />, sub: live?.broken_rate != null ? <>炸板率 <Num value={live.broken_rate * 100} digits={0} unit="%" /></> : undefined },
    { label: "跌停", kind: "limit_down", value: <Num value={live?.limit_down} digits={0} colorBy="down" flash />, sub: names?.limit_down?.prev_limit != null ? `昨涨停 ${names.limit_down.prev_limit} 只` : undefined },
    { label: "最高板", kind: "consec", value: <Num value={live?.highest_board} digits={0} unit=" 板" flash />,
      sub: live?.consec_count != null ? `${top && `${top} · `}连板 ${live.consec_count} 只` : top || undefined },
    { label: "1进2", value: <Num value={live?.promotion_1to2 == null ? null : live.promotion_1to2 * 100} digits={0} unit="%" flash />, sub: p12Note },
  ];
  const cells: BandItem[] = [
    ...market,
    { label: "昨涨停 · 中位", value: <Num value={median} unit="%" signed colorBy="sign" flash />, sub: up_rate != null ? `红盘 ${Math.round(up_rate * 100)}%` : undefined },
    { label: replayFrame || v?.trading_day !== false ? "昨涨停 · 此刻" : "昨涨停 · 收盘", value: ls && ls.sample ? <><Num value={ls.up} digits={0} colorBy="up" flash /><span className="mx-0.5 text-3">/</span><Num value={ls.down} digits={0} colorBy="down" flash /></> : "—",
      sub: ls ? `${sealedText(ls)} · 取到 ${ls.sample}/${ls.total}` : v ? undefined : "没有逐只报价" },
  ];
  return (
    <div className="panel metric-strip today-band" role="group" aria-label="盘中指标带">
      {cells.map(c => <BandCell key={c.label} label={c.label} value={c.value} sub={c.sub} kind={c.kind} names={c.kind && names?.[c.kind]} at={at} />)}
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
    <Panel title="情绪路径" meta={<>{r && !r.today && <span className="num mr-2">{r.date.slice(5)}</span>}<span className="text-1">●</span> 昨涨停中位 <span className="ml-2 text-up">●</span> 涨停家数</>} dense
      actions={onDetail && r && <button type="button" onClick={onDetail} className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">
        各时点读数 <span className="num text-3">{slots.filter(s => s.snapshot).length}/{slots.length}</span></button>}>
      {!r ? <div className="p-3"><DataState loading skeleton="chart" /></div>
        : !option ? <p className="p-3 text-body text-3">{r.trading_day === false ? "今天休市，不存时点快照。" : r.today ? "还没有存到时点快照。后台在 09:25 / 09:35 / 10:00 / 11:30 / 14:00 / 15:00 自动存。" : "这一天没存到时点快照。"}</p>
        : <EChart option={option} height={180} />}
    </Panel>
  );
}

/**
 * 盘前：昨日复盘五个数（情绪历史里那一天的读数）。`hold`：此刻情绪头一次还在取，先不去要 ——
 * 往日的涨停池和它排的是同一条取数队，刚启动时抢在前面，指标带要多空等二十秒
 */
export function YesterdaySummary({ day, hold = false }: { day: string | null; hold?: boolean }) {
  const h = useReviewHistory(hold ? null : day, RECENT_DAYS);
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
  const items = r?.checks?.items ?? [];
  return (
    <Panel title="今日待验证" meta={r?.checks?.set_date ? `${r.checks.set_date} 晚上写的` : undefined}
      actions={<JourneyLink to="/shortline/verify" className="text-caption text-2 underline-offset-2 hover:text-1 hover:underline">写 / 改条件</JourneyLink>}>
      {!r?.checks ? <DataState loading rows={3} />
        : !items.length ? <DataState status="empty" emptyText={r.trading_day === false ? "今天休市，没有要验证的。下一个交易日的条件在「明日验证」里写。" : "昨晚没写验证条件。"}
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
  if (!v || (v.preparing && !v.ladder)) return <Panel title="昨日梯队"><DataState loading rows={4} /></Panel>;
  if (!v.ladder) return <Panel title="昨日梯队"><DataState status="empty" emptyText="昨日梯队这次没取到。" /></Panel>;
  const groups = new Map<number, LadderWatchRow[]>();
  for (const row of sessionRows(v)!) groups.set(row.boards, [...(groups.get(row.boards) ?? []), row]);
  const levels = [...groups.entries()].sort((a, b) => b[0] - a[0]);
  return (
    <Panel title="昨日梯队" meta={`${v.ladder.sample_date} 涨停 ${v.ladder.rows.length} 只 · 最高 ${v.ladder.highest} 板`} dense>
      <div className="today-ladder">
        {levels.map(([boards, rows]) => {
          const list = sortByPct ? [...rows].sort((a, b) => (b.pct ?? -99) - (a.pct ?? -99)) : rows;
          return <div key={boards} className="today-ladder-row">
            <span className="flex items-center gap-1.5"><MarketBadge kind="board" n={boards} /><span className="num text-caption text-3">{rows.length}</span></span>
            <ul className="flex flex-wrap gap-1">{list.map(r => <li key={r.code} className="ladder-chip" title={`${r.name} ${r.code} · ${sectorName(r.sector)}`}>
              <StockLink code={r.code} name={r.name} meta={{ boards: r.boards }} className="stock-name truncate" />
              {r.pct != null && r.today && <Num value={r.pct} unit="%" signed colorBy="sign" className="text-micro" />}
            </li>)}</ul>
          </div>;
        })}
      </div>
    </Panel>
  );
}

/** 竞价：昨日梯队按竞价涨幅从高到低；休市日按上一个交易日收盘涨幅 */
export function AuctionTop({ v }: { v: WatchView | null }) {
  const shut = marketShut(v);
  const rows = (sessionRows(v) ?? []).filter(r => r.today && r.pct != null).sort((a, b) => b.pct! - a.pct!).slice(0, 10);
  return (
    <Panel title="竞价最强 10 只" meta={`昨日涨停股 · 按${shut && v?.quote_day ? ` ${v.quote_day.slice(5)} 收盘` : "此刻"}涨幅`} dense>
      {!v || (v.preparing && !v.ladder) ? <div className="p-3"><DataState loading rows={5} /></div> : !rows.length ? <p className="p-3 text-body text-3">{shut ? "这几只的收盘价还没取到。" : "竞价行情还没取到。"}</p> : (
        <ol className="divide-y divide-line">{rows.map((r, i) => <li key={r.code} className="flex h-9 items-center gap-3 px-3 text-body">
          <span className="num w-4 text-caption text-3">{i + 1}</span>
          <MarketBadge kind="board" n={r.boards} />
          <span className="min-w-0 flex-1 truncate"><StockLink code={r.code} name={r.name} meta={{ boards: r.boards }} className="stock-name" /></span>
          <span className="text-caption text-3">{sectorName(r.sector)}</span>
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
  const clock = v?.clock ?? "", shut = marketShut(v);
  // 休市日看的是上一个交易日：那天的池子、榜单早定稿了
  const after = (hhmm: string) => shut || clock >= hhmm;
  return [
    { label: "15:00 收盘快照", state: close?.state === "saved" ? "done" : shut || close?.state === "upcoming" ? "waiting" : "pending",
      note: close?.state === "saved" ? `${close.snapshot?.clock ?? ""} 存好` : close?.reason ?? (!shut ? "等收盘后自动存" : r ? "那天没存上" : "正在取") },
    // 和后端涨停池定稿时刻同值（orchestrator settle_clock.ts 的 POOL_FINAL_HM）：之前上游还在改池子，各页读数可能差一两只
    { label: "涨停池与情绪四项", state: after("17:00") ? "done" : after("15:00") ? "pending" : "waiting", note: after("17:00") ? "已定稿，各页读同一份名单" : after("15:00") ? "收盘后池子还在变，17:00 定稿" : "收盘后 17:00 定稿" },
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
