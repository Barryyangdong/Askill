/**
 * 总览场景（场景 0）的摘要视图：结论、天梯、题材强度、晋级漏斗、赚钱与亏钱、昨日涨停反馈。
 * 都是 1–6 场景里某个面板的摘要（同一份数据，换一种排法），放大时打开的是那个面板的完整内容。
 * 排布和样式对照设计稿 Main.dc.html。
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { exchangeHeadline } from "@/lib/marketReview";
import { DataState } from "@/components/ui/DataState";
import { MarketBadge } from "@/components/ui/MarketBadge";
import { StockLink } from "@/components/StockLink";
import type { Panel } from "@/shortline/api";
import { finite, hhmm, rate, safeArray, signed } from "@/shortline/format";
import type { BoardLadderResult, EventLedger, LadderFell, LadderLevel, LadderStock, LedgerEvent, ThemeNode } from "@/shortline/types";
import { signClass } from "@/components/ui/numFormat";
import { cn } from "@/lib/utils";
import type { ReviewData } from "../pages/DailyReview";
import { CONCLUSION_RULES, conclusionParts, type ConclusionPart } from "../review/conclusion";
import { useConclusionInput } from "../review/blocks/ConclusionLine";
import { InfoTip } from "../review/blocks/InfoTip";
import { promotionFunnel } from "../review/funnel";
import { percentileOf, previousValue } from "../review/percentile";
import { historyReading, useLimitSeries, useReviewHistory } from "../review/useReviewExtras";
import { phaseOf } from "@/components/ReviewSentimentRhythm";
import type { PanelToday } from "../review/panels";
import { RollNum } from "./RollNum";
import { marketTone, type MarketTone } from "./sceneState";

export interface OverviewProps { data: ReviewData; today: PanelToday; rhythmScore?: number | null }

/** 一块还在取 / 没取到：统一的骨架和原因；取到了才画内容 */
function Ready<T>({ p, skeleton = "text", rows = 4, children }: { p: Panel<T>; skeleton?: "text" | "table" | "chart" | "metric"; rows?: number; children: (r: T) => ReactNode }) {
  if (p.state === "loading") return <div className="p-3"><DataState loading skeleton={skeleton} rows={rows} /></div>;
  if (!p.result) return <div className="p-3"><DataState error={`${p.why || "原因不明"}。不代表没有`} errorTitle="这次没取到" /></div>;
  return <>{children(p.result)}</>;
}
const Unavailable = ({ why }: { why?: string }) => <div className="p-3"><DataState status="empty" emptyText={`这一项没算出来${why ? `：${why}` : ""}`} /></div>;

/** 容器里放得下几行（整行整行地放，不出现半截） */
function useFitRows(ref: RefObject<HTMLElement | null>, rowHeight: number, reserve = 0): number {
  const [rows, setRows] = useState(4);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const read = () => setRows(Math.max(1, Math.floor((el.clientHeight - reserve) / rowHeight)));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, rowHeight, reserve]);
  return rows;
}

/* ---------- 结论 ---------- */

export function useMarketTone(data: ReviewData): MarketTone {
  const head = exchangeHeadline(data.breadth) ?? data.breadth;
  return marketTone(head?.upShare ?? null, head?.label ?? null);
}

function heroPart(p: ConclusionPart, input: ReturnType<typeof useConclusionInput>["input"]) {
  if (p.key === "limitUp") return <>涨停 <RollNum value={input.limitUp} colorBy="up" /></>;
  if (p.key === "highest") return <>最高 <RollNum value={input.highest} /> 板</>;
  return p.text;
}

/** 结论区：一行大字（涨跌面 · 涨停 · 最高板）+ 一行补充（较昨日的变化），淡色光晕随当天强弱变色 */
export function OverviewConclusion({ data }: OverviewProps) {
  const { input, loading } = useConclusionInput(data);
  const parts = conclusionParts(input);
  const hero = parts.filter(p => p.key === "breadth" || p.key === "limitUp" || p.key === "highest");
  const rest = parts.filter(p => p.key === "promotion12" || p.key === "brokenRate");
  const diff = input.limitUp != null && input.limitUpPrev != null ? input.limitUp - input.limitUpPrev : null;
  return (
    <div className="imm-hero-body">
      <p className="imm-kicker">今日结论 · 程序按规则生成 <InfoTip label="结论行的规则">{CONCLUSION_RULES}</InfoTip></p>
      <p className="imm-hero-line">
        {hero.length === 0
          ? (loading ? <span className="skeleton inline-block h-8 w-72 align-middle" aria-label="加载中" /> : <span className="text-page font-normal text-3">还没有可以下结论的读数</span>)
          : hero.map((p, i) => <span key={p.key} className="whitespace-nowrap">
              {i > 0 && <span className="imm-hero-sep" aria-hidden="true"> · </span>}{heroPart(p, input)}
            </span>)}
      </p>
      <p className="imm-hero-sub">
        {diff != null && <span className="whitespace-nowrap">涨停较昨日 <span className={cn("num", diff > 0 ? "text-up" : diff < 0 ? "text-down" : "text-2")}>{diff > 0 ? "+" : ""}{diff}</span></span>}
        {rest.map(p => <span key={p.key} className="whitespace-nowrap">
          <span className="num">{p.text}</span>
          {p.trend && <span className={cn("ml-0.5", p.hotter ? "text-up" : "text-down")} aria-label={p.trend === "up" ? "比前一交易日高" : "比前一交易日低"}>{p.trend === "up" ? "↑" : "↓"}</span>}
        </span>)}
        {hero.length > 0 && diff == null && rest.length === 0 && <span>较昨日的变化还没取到</span>}
      </p>
    </div>
  );
}

/* ---------- 指标带（7 格） ---------- */

interface Metric { key: string; label: string; value: ReactNode; sub: ReactNode; bar: number | null; ready: boolean }
const share = (v: number | null | undefined) => (v == null ? null : Math.max(0, Math.min(1, v)));
const delta = (cur: number | null, prev: number | null) => (cur == null || prev == null ? "较昨日 —" : `${cur - prev > 0 ? "+" : ""}${cur - prev} 较昨日`);

/**
 * 总览的指标带：上涨家数 / 涨停 / 跌停 / 最高连板 / 情绪读数 / 昨涨停今中位 / 1进2。
 * 读数和盘面指标带同源（情绪历史 20 日、涨跌停 15 日，同一份缓存）；底部细条 = 近 20 日分位或比率。
 * 成交额、炸板率在「市场全景」的完整指标带里（放大这一格就是它）。
 */
export function OverviewMetrics({ data, today, rhythmScore }: OverviewProps) {
  const { day, refreshNonce, R, breadth } = data;
  const history = useReviewHistory(day, refreshNonce);
  const limits = useLimitSeries(day, refreshNonce);
  const hr = (key: string) => historyReading(history.value, day, key);
  const head = exchangeHeadline(breadth) ?? breadth;
  const lim = limits.value ?? [];
  const li = lim.findIndex(p => p.date === day);
  const zt = hr("limit_up"), top = hr("highest_board"), me = hr("money_effect"), p12 = hr("promotion_1to2");
  const S = R.short;
  const limitUp = S?.zt ?? zt.value ?? (li >= 0 ? lim[li]!.up : null);
  const limitUpPrev = zt.prev ?? (li >= 0 ? previousValue(lim, li, p => p.up) : null);
  const limitDown = S?.dt ?? (li >= 0 ? lim[li]!.down : null);
  const limitDownPrev = li >= 0 ? previousValue(lim, li, p => p.down) : null;
  const limitDownPct = li >= 0 ? percentileOf(limitDown, lim.slice(Math.max(0, li - 20), li).map(p => p.down)) : null;
  const ladder = today.panels.ladder.state === "done" ? today.panels.ladder.result?.ladder : null;
  const levels = safeArray<LadderLevel>(ladder?.levels);
  const highest = ladder?.highest ?? S?.maxBoards ?? top.value;
  const topStock = highest != null ? safeArray<LadderStock>(levels.find(l => l.boards === highest)?.stocks)[0] : undefined;
  const second = levels.find(l => l.boards === 2);
  const emotion = today.panels.emotion.state === "done" ? today.panels.emotion.result : null;
  const median = me.value ?? emotion?.money_effect?.median ?? S?.yesterday?.median ?? null;
  const promo = p12.value ?? second?.rate ?? S?.promotion?.find(t => t.from === 1)?.rate ?? null;
  const pending = !data.ovDone;
  const cells: Metric[] = [
    { key: "up", label: "上涨家数", ready: Boolean(head) || !pending, bar: share(head?.upShare),
      value: <RollNum value={head?.up} colorBy="up" />, sub: head ? `下跌 ${head.down ?? "—"} 家` : "—" },
    { key: "zt", label: "涨停", ready: limitUp != null || !pending, bar: share(zt.percentile),
      value: <RollNum value={limitUp} colorBy="up" />, sub: delta(limitUp, limitUpPrev) },
    { key: "dt", label: "跌停", ready: limitDown != null || !pending, bar: share(limitDownPct),
      value: <RollNum value={limitDown} colorBy="down" />, sub: delta(limitDown, limitDownPrev) },
    { key: "top", label: "最高连板", ready: highest != null || !pending, bar: share(top.percentile),
      value: <><RollNum value={highest} />{highest != null && <span className="ml-1 text-title font-normal text-2">板</span>}</>,
      sub: topStock ? <StockLink code={topStock.code} name={topStock.name} meta={{ boards: topStock.boards, reason: topStock.reason, date: day }} className="font-normal text-2" /> : "—" },
    { key: "mood", label: "情绪读数", ready: rhythmScore != null || history.done, bar: rhythmScore == null ? null : share(rhythmScore / 100),
      value: <RollNum value={rhythmScore} />, sub: rhythmScore == null ? "—" : `${phaseOf(rhythmScore)} · 升温 ≥ 60` },
    { key: "me", label: "昨涨停今中位", ready: median != null || history.done, bar: share(me.percentile),
      value: <RollNum value={median} digits={2} signed unit="%" colorBy="sign" />,
      sub: emotion?.money_effect?.positive_rate != null ? `翻红率 ${rate(emotion.money_effect.positive_rate)}` : "—" },
    { key: "p12", label: "1进2", ready: promo != null || history.done, bar: share(promo),
      value: <RollNum value={promo == null ? null : promo * 100} unit="%" />,
      sub: second?.base != null ? `${second.promoted ?? "—"} / ${second.base}` : "—" },
  ];
  return (
    <div className="imm-metrics" role="group" aria-label="收盘指标带">
      {cells.map(c => (
        <div key={c.key} className="imm-metric">
          <span className="imm-metric-label">{c.label}</span>
          {c.ready
            ? <><span className="imm-metric-value">{c.value}</span><span className="num imm-metric-sub">{c.sub}</span></>
            : <><span className="skeleton h-6 w-16" /><span className="skeleton h-3 w-20" /></>}
          <span className="imm-metric-bar" aria-hidden="true"><span style={{ width: `${c.bar == null ? 0 : Math.max(2, Math.round(c.bar * 100))}%` }} /></span>
        </div>
      ))}
    </div>
  );
}

/* ---------- 连板天梯（摘要） ---------- */

function LadderColumn({ lv, date, prevOk }: { lv: LadderLevel; date: string; prevOk: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  const stocks = safeArray<LadderStock>(lv.stocks);
  const fell = safeArray<LadderFell>(lv.fell);
  const fit = useFitRows(list, 28);
  const total = stocks.length + fell.length;
  const room = total > fit ? Math.max(1, fit - 1) : fit;
  const shownStocks = stocks.slice(0, room);
  const shownFell = fell.slice(0, Math.max(0, room - shownStocks.length));
  const hidden = total - shownStocks.length - shownFell.length;
  const hiddenFell = fell.length - shownFell.length;
  const promo = lv.boards === 1 ? "今日首板"
    : lv.base == null ? (prevOk ? `${lv.boards - 1}进${lv.boards} —` : "昨天没取到")
    : `${lv.boards - 1}进${lv.boards} ${lv.promoted ?? "—"}/${lv.base}${lv.rate != null ? ` ${Math.round(lv.rate * 100)}%` : ""}`;
  return (
    <section className={cn("imm-ladder-col", lv.boards === 1 && "imm-ladder-col-first")} aria-label={`${lv.boards === 1 ? "首板" : `${lv.boards}板`} ${stocks.length} 只`}>
      <div className="flex items-baseline gap-2">
        <MarketBadge kind="board" n={lv.boards} className={stocks.length === 0 ? "bg-selected text-2" : undefined} />
        <RollNum value={stocks.length} className="text-page font-semibold text-1" />
      </div>
      <p className="num mb-1.5 mt-1 truncate text-micro text-3">{promo}</p>
      <div ref={list} className="imm-ladder-list">
        {total === 0 && <p className="text-micro text-3">空缺 · 这一层今天没有，高度出现断层</p>}
        {shownStocks.map(s => (
          <div key={s.code} className="imm-chip">
            <StockLink code={s.code} name={s.name} meta={{ boards: s.boards, reason: s.reason, themes: safeArray<string>(s.tags), date }} className="text-body font-normal" />
            <span className="num shrink-0 text-micro text-3">{hhmm(s.first_seal)}</span>
          </div>
        ))}
        {shownFell.map(f => (
          <div key={`fell-${f.code}`} className="imm-chip imm-chip-fell" title={`昨天 ${f.prev_label} · 今天${f.outcome}${f.ret != null ? ` ${signed(f.ret)}` : ""}`}>
            <span className="truncate line-through">{f.name}</span>
            <span className="num shrink-0 text-micro">{f.outcome === "没涨停" ? signed(f.ret) : f.outcome}</span>
          </div>
        ))}
        {hidden > 0 && <p className="mt-auto truncate pt-1 text-micro text-3">另 {hidden} 只{hiddenFell > 0 && hiddenFell === hidden ? "断板" : ""}</p>}
      </div>
    </section>
  );
}

export function OverviewLadder({ today }: OverviewProps) {
  return <Ready p={today.panels.ladder} skeleton="table" rows={6}>{r => <LadderColumns r={r} />}</Ready>;
}
function LadderColumns({ r }: { r: BoardLadderResult }) {
  const lad = r.ladder;
  const levels = safeArray<LadderLevel>(lad?.levels);
  if (!lad?.available) return <Unavailable why={lad?.reason} />;
  if (!levels.length) return <div className="p-3"><DataState status="empty" emptyText="这一天没有涨停股" /></div>;
  const top = Math.max(...levels.map(l => l.boards));
  const cols: LadderLevel[] = [];
  for (let k = top; k >= 1; k--) cols.push(levels.find(l => l.boards === k) ?? { boards: k, stocks: [], fell: [], base: null, promoted: null, rate: null });
  return <div className="imm-ladder">{cols.map(lv => <LadderColumn key={lv.boards} lv={lv} date={r.date} prevOk={lad.prev_available !== false} />)}</div>;
}
export function ladderMeta(p: Panel<BoardLadderResult>): string | undefined {
  const r = p.state === "done" ? p.result : null;
  const lad = r?.ladder;
  if (!lad?.available) return undefined;
  return `涨停 ${lad.total_limit_up ?? "—"} · 连板 ${lad.consec_count ?? "—"}${r?.prev_date ? ` · 对比 ${r.prev_date.slice(5)}` : ""}`;
}

/* ---------- 题材强度 ---------- */

export function OverviewThemes({ today }: OverviewProps) {
  const box = useRef<HTMLDivElement>(null);
  const fit = useFitRows(box, 30, 12);
  return <div ref={box} className="imm-fill"><Ready p={today.panels.themes} rows={6}>{r => {
    const themes = safeArray<ThemeNode>(r.tree?.themes);
    if (r.tree?.available === false) return <Unavailable why={r.tree.reason} />;
    const rows = [...themes].sort((a, b) => b.limit_up - a.limit_up).slice(0, Math.min(fit, 10));
    const max = Math.max(1, ...rows.map(t => t.limit_up));
    return (
      <div className="imm-bars" data-few={rows.length < 4 || undefined}>
        {rows.length === 0 && <p className="text-body text-3">没有可聚合的题材</p>}
        {rows.map(t => (
          <div key={t.tag} className="imm-bar-row imm-theme-row">
            <span className="truncate text-1" title={t.tag}>{t.tag}</span>
            <span className="imm-track"><span className="imm-fill-up" style={{ width: `${Math.round(t.limit_up / max * 100)}%`, opacity: 0.4 + 0.5 * (t.limit_up / max) }} /></span>
            <RollNum value={t.limit_up} className="text-right font-semibold text-1" />
            <span className="truncate text-micro text-3">{t.state}{t.highest >= 2 ? ` · 最高 ${t.highest} 板` : ""}</span>
          </div>
        ))}
      </div>
    );
  }}</Ready></div>;
}

/* ---------- 晋级漏斗 ---------- */

export function OverviewFunnel({ today }: OverviewProps) {
  return <Ready p={today.panels.ladder} rows={5}>{r => {
    if (!r.ladder?.available) return <Unavailable why={r.ladder?.reason} />;
    const all = promotionFunnel(safeArray<LadderLevel>(r.ladder.levels), 7);
    const steps = all.filter(s => s.boards > 1);
    const name = (k: number) => (k === 1 ? "首板" : `${k}板`);
    return (
      <div className="imm-funnel">
        {steps.length === 0 && <p className="text-body text-3">今天没有连板，漏斗画不出来</p>}
        {steps.map(s => (
          <div key={s.boards} className="imm-bar-row imm-funnel-row">
            <span className="whitespace-nowrap text-1">{name(s.boards - 1)} → {s.label}</span>
            <span className="imm-track imm-track-lg"><span className="imm-fill-accent" style={{ width: `${s.rate == null ? 0 : Math.max(Math.round(s.rate * 100), 2)}%` }} /></span>
            <span className="num text-right text-micro text-3">{s.base == null ? "—" : `${s.promoted ?? "—"}/${s.base}`}</span>
            <span className="num text-right font-semibold text-1">{s.rate == null ? "—" : `${Math.round(s.rate * 100)}%`}</span>
          </div>
        ))}
        {/* 行高固定、靠上排；行少时下面留白，补一行今天各层的只数 */}
        {all.length > 1 && steps.length <= 4 && <p className="imm-funnel-note num">今日各层 · {all.map(s => `${s.label} ${s.count}`).join(" · ")}</p>}
      </div>
    );
  }}</Ready>;
}

/* ---------- 赚钱与亏钱 ---------- */

function EventColumn({ title, list, kind, date }: { title: string; list: LedgerEvent[]; kind: "gain" | "split" | "loss"; date: string }) {
  const box = useRef<HTMLDivElement>(null);
  const fit = useFitRows(box, 26);
  return (
    <section className="imm-event-col">
      <p className="flex items-baseline gap-2 text-caption text-2"><span className="truncate">{title}</span><span className="num ml-auto shrink-0 text-micro text-3">{list.length} 起</span></p>
      <div ref={box} className="imm-event-list">
        {list.length === 0 && <p className="text-body text-3">无</p>}
        {list.slice(0, fit).map((e, i) => (
          <div key={`${e.code}-${e.tag}-${i}`} className="imm-event-row">
            <StockLink code={e.code} name={e.name} meta={{ boards: e.boards || null, date }} className="text-body font-normal" />
            {kind === "loss"
              ? <span className={cn("num shrink-0", signClass(e.ret))}>{signed(e.ret)}</span>
              : <span className={cn("num shrink-0", kind === "gain" ? "text-up" : "text-2")}>{e.boards > 0 ? `${e.boards}板` : signed(e.ret)}</span>}
            <span className="ml-auto truncate text-micro text-3">{kind === "split" && e.broken_times > 0 ? `炸 ${e.broken_times} 次` : e.tag}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function OverviewEvents({ today }: OverviewProps) {
  return <Ready p={today.panels.facts} rows={5}>{f => {
    const el: EventLedger | undefined = f.events;
    if (!el || el.available === false) return <Unavailable why={el?.reason} />;
    const all = safeArray<LedgerEvent>(el.events);
    const LOSS = ["高位断板", "连板断板", "炸板", "高标跌停", "跌停"], GAIN = ["最高标", "题材首封"];
    const loss = el.loss_events ?? all.filter(e => LOSS.includes(e.tag));
    const gain = el.gain_events ?? all.filter(e => GAIN.includes(e.tag));
    const split = el.split_events ?? all.filter(e => !LOSS.includes(e.tag) && !GAIN.includes(e.tag));
    return (
      <div className="imm-events">
        <EventColumn title="钱赚在哪 · 最高标与题材首封" list={gain} kind="gain" date={f.date} />
        <EventColumn title="分歧最大 · 反复开板后回封" list={split} kind="split" date={f.date} />
        <EventColumn title="钱亏在哪 · 断板与炸板" list={loss} kind="loss" date={f.date} />
      </div>
    );
  }}</Ready>;
}

/* ---------- 昨日涨停今日反馈 ---------- */

export function OverviewFeedback({ today }: OverviewProps) {
  const facts = today.panels.facts;
  const timeline = facts.state === "done" ? safeArray<{ slot: string; count: number }>(facts.result?.themes?.timeline) : [];
  const max = Math.max(1, ...timeline.map(x => finite(x.count) ?? 0));
  return <Ready p={today.panels.emotion} skeleton="metric">{r => {
    const me = r.money_effect;
    if (!me?.available) return <Unavailable why={me?.reason} />;
    return (
      <div className="imm-feedback">
        <div className="flex gap-6">
          <div className="imm-stat"><RollNum value={me.median} digits={2} signed unit="%" colorBy="sign" className="text-metric font-semibold" /><span>中位数</span></div>
          <div className="imm-stat"><span className="num text-metric font-semibold text-1">{rate(me.positive_rate)}</span><span>翻红率</span></div>
          <div className="imm-stat"><span className="num text-metric font-semibold text-1">{rate(me.limit_up_again_rate)}</span><span>再度涨停</span></div>
        </div>
        <p className="text-micro text-3">首封时段分布{facts.state === "loading" ? " · 加载中" : timeline.length === 0 ? " · 没取到" : ""}</p>
        <div className="imm-slots" role="img" aria-label={`首封时段分布：${timeline.map(x => `${x.slot} ${x.count} 只`).join("，")}`}>
          {timeline.map(x => (
            <div key={x.slot} className="imm-slot" data-peak={(finite(x.count) ?? 0) === max && max > 0 ? "1" : undefined}>
              <span className="num text-caption text-2">{x.count}</span>
              <span className="imm-slot-bar" style={{ height: `${Math.max(2, Math.round((finite(x.count) ?? 0) / max * 72))}%` }} />
              <span className="num text-micro text-3">{x.slot}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }}</Ready>;
}
export function feedbackMeta(today: PanelToday): string | undefined {
  const e = today.panels.emotion;
  const n = e.state === "done" ? e.result?.money_effect?.sample : undefined;
  return n == null ? undefined : `样本 ${n} 只`;
}
