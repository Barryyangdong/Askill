/**
 * 盘面指标带：8 格，每格 = 标签 / 数值 / 较昨日变化 / 20 日分位小条。
 * 变化量着色按「转热红、转冷绿」（和情绪历史同一套），不是按数值正负：跌停多了、炸板率高了都是转冷。
 * 分位：情绪历史给了的直接用后端分位；成交额、跌停用同一算法按近 20 日补算（review/percentile.ts）。
 *
 * 每格独立加载：数值谁先到用谁（整屏那一组 → 今日情绪那几块 → 情绪历史 → 涨跌停序列），不等别的格、也不等别的组。
 * 「较昨日」和分位是后补的（近 5 日 → 近 20 日），没到之前数值照常显示。
 * 一格等了 8 秒还没数：写「比平时慢」并给重试；所有来源都回来了仍没有数：写「没取到」并给重试，不留骨架。
 */
import { BandTrace } from "./BandTrace";
import { useEffect, useState, type ReactNode } from "react";
import { exchangeHeadline, yiText, BREADTH_RULE } from "@/lib/marketReview";
import { formatNum } from "@/components/ui/numFormat";
import { Num } from "@/components/ui/Num";
import { Skeleton } from "@/components/ui/DataState";
import { cn } from "@/lib/utils";
import type { ReviewData } from "../../pages/DailyReview";
import { CHANGE_DEFS, type ChangeKey } from "../readingRules";
import { percentileOf, previousValue } from "../percentile";
import { historyReading, useLimitSeries, useReviewHistory } from "../useReviewExtras";

type Kind = "count" | "rate" | "pct" | "amount";
interface Cell {
  key: string; label: string; hint?: string;
  value: ReactNode;
  /** 当日值已经有了 */
  has: boolean;
  /** 还有来源没回来（没数时画骨架；有数时不管） */
  pending: boolean;
  /** 「较昨日」对应的判定（只看变化时用） */
  change?: ChangeKey;
  cur: number | null; prev: number | null; kind: Kind;
  /** 数值变高算转热吗；null = 变化不着色 */
  higherHotter: boolean | null;
  percentile: number | null;
  sub?: ReactNode;
  href?: string;
  trace?: (number | null | undefined)[];
}

function deltaText(cur: number, prev: number, kind: Kind): string {
  const d = cur - prev;
  if (kind === "rate") return `${formatNum(d * 100, { digits: 1, signed: true })}点`;
  if (kind === "pct") return `${formatNum(d, { digits: 2, signed: true })}点`;
  if (kind === "amount") return prev ? `${formatNum((cur / prev - 1) * 100, { digits: 1, signed: true })}%` : "—";
  return formatNum(d, { digits: Number.isInteger(d) ? 0 : 1, signed: true });
}

function BandDelta({ c, waiting }: { c: Cell; waiting: boolean }) {
  if (c.cur == null || c.prev == null) return waiting
    ? <span className="skeleton inline-block h-2.5 w-14 align-middle" aria-label="较昨日还在取" />
    : <span className="text-3">较昨日 —</span>;
  const d = c.cur - c.prev;
  const flat = Math.abs(d) < 1e-9;
  const hot = flat || c.higherHotter == null ? null : (d > 0) === c.higherHotter;
  return <span className={cn("num", hot == null ? "text-2" : hot ? "text-up" : "text-down")}>
    {deltaText(c.cur, c.prev, c.kind)}{flat ? "" : d > 0 ? " ▲" : " ▼"}
  </span>;
}

/** 20 日分位：标签行右侧写数，格子底部一条 2px 细条；两头（≥85% / ≤15%）细条用正文色 */
function PercentileTag({ p }: { p: number | null }) {
  if (p == null) return null;
  return <span className="num shrink-0 text-micro text-3" title={`近 20 个交易日分位 ${Math.round(p * 100)}%（比这么多比例的日子高或持平）`}>分位 {Math.round(p * 100)}</span>;
}
function PercentileLine({ p }: { p: number | null }) {
  if (p == null) return null;
  const extreme = p >= 0.85 || p <= 0.15;
  return <span className="band-pct-line" aria-hidden="true"><span className={cn("band-pct-fill", extreme && "band-pct-extreme")} style={{ width: `${Math.max(2, Math.round(p * 100))}%` }} /></span>;
}

/** 今日情绪那几块（复盘页已经取了）里现成的当日读数：比 20 日情绪历史到得早，先用它 */
export interface BandFallback {
  limitUp?: number | null; highest?: number | null; brokenRate?: number | null;
  moneyMedian?: number | null; promotion12?: number | null;
  /** 这几块还在取 */
  pending?: boolean;
}

/** 等了 slowAfter 毫秒还没数 */
function useWaited(active: boolean, slowAfter = 8000) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) { setSlow(false); return; }
    const timer = window.setTimeout(() => setSlow(true), slowAfter);
    return () => window.clearTimeout(timer);
  }, [active, slowAfter]);
  return slow;
}

function BandCell({ c, deltaWaiting, onRetry }: { c: Cell; deltaWaiting: boolean; onRetry: () => void }) {
  const waiting = !c.has && c.pending;
  const slow = useWaited(waiting);
  const retry = <button type="button" className="band-retry" onClick={event => { event.preventDefault(); onRetry(); }}>重试</button>;
  const body = <>
    <p className="truncate text-micro text-2" title={c.hint}>{c.label}</p>
    {waiting ? <div className="mt-1.5" role="status" aria-busy="true">
      <Skeleton shape="metric" />
      {slow ? <p className="mt-1 flex items-center gap-1.5 text-micro text-3">比平时慢{retry}</p> : <span className="sr-only">加载中</span>}
    </div> : <>
      <div className={cn("mt-1 truncate text-metric font-semibold leading-tight", c.has ? "text-1" : "text-4")}>{c.has ? c.value : "—"}</div>
      <div className="mt-0.5 flex items-baseline justify-between gap-2 text-caption">
        {c.has
          ? <span className="min-w-0 truncate">{c.sub && c.cur == null ? c.sub : <BandDelta c={c} waiting={deltaWaiting} />}</span>
          : <span className="flex min-w-0 items-center gap-1.5 text-micro text-3">没取到{retry}</span>}
        <PercentileTag p={c.percentile} />
      </div>
      <PercentileLine p={c.percentile} />
      {c.has && c.trace && <BandTrace label={c.label} values={c.trace} />}
    </>}
  </>;
  return c.href
    ? <a href={c.href} className="metric-strip-cell relative block hover:bg-layer" data-cell={c.key}>{body}</a>
    : <div className="metric-strip-cell relative" data-cell={c.key} data-state={waiting ? "loading" : c.has ? "ready" : "empty"}>{body}</div>;
}

/** 这一格和前一交易日比是否显著变化（阈值同 readingRules.CHANGE_DEFS） */
function cellChanged(c: Cell): boolean {
  if (!c.change || c.cur == null || c.prev == null) return false;
  const def = CHANGE_DEFS[c.change];
  const delta = def.kind === "relative" ? (c.prev === 0 ? 0 : c.cur / c.prev - 1) : c.cur - c.prev;
  return Math.abs(delta) >= def.eps - 1e-12;
}

export function MetricBand({ data, extra, onlyChanges = false, showLadderLink = true }: { data: ReviewData; showLadderLink?: boolean; extra?: BandFallback; onlyChanges?: boolean }) {
  const { day, R, breadth: B, parts } = data;
  const history = useReviewHistory(day);
  const limits = useLimitSeries(day);
  const S = R.short, T = R.trend;
  const h = history.value;
  const hr = (key: string) => historyReading(h, day, key);
  const headline = exchangeHeadline(B) ?? B;
  const waitingFor = (part: keyof typeof parts) => parts[part].state === "loading";
  const histWaiting = !history.done, limWaiting = Boolean(day) && !limits.done, extraWaiting = Boolean(extra?.pending);
  // 涨跌停趋势：当天和前一天，跌停补算分位
  const lim = limits.value ?? [];
  const li = lim.findIndex(p => p.date === day);
  const limitDown = S?.dt ?? (li >= 0 ? lim[li]!.down : null);
  const limitDownPrev = li >= 0 ? previousValue(lim, li, p => p.down) : null;
  const limitDownPct = li >= 0 ? percentileOf(limitDown, lim.slice(Math.max(0, li - 20), li).map(p => p.down)) : null;
  // 成交额：三所口径优先；前一日和分位用两市成交额序列
  const amounts = T?.amounts ?? [];
  const ai = amounts.findIndex(a => a.date === (T?.amountDate ?? ""));
  const amount = headline?.amount ?? T?.lastAmount ?? null;
  const twoMarket = T?.lastAmount ?? null;
  const twoMarketPrev = ai > 0 ? amounts[ai - 1]!.total : null;
  const amountPct = ai >= 0 && !T?.partial ? percentileOf(twoMarket, amounts.slice(Math.max(0, ai - 20), ai).map(a => a.total)) : null;

  const zt = hr("limit_up"), top = hr("highest_board"), br = hr("broken_rate"), me = hr("money_effect"), p12 = hr("promotion_1to2");
  const limitUp = S?.zt ?? extra?.limitUp ?? zt.value ?? (li >= 0 ? lim[li]!.up : null);
  const limitUpPrev = zt.prev ?? (li >= 0 ? previousValue(lim, li, p => p.up) : null);
  const highest = S?.maxBoards ?? extra?.highest ?? top.value;
  const broken = br.value ?? extra?.brokenRate ?? null;
  const money = me.value ?? extra?.moneyMedian ?? S?.yesterday?.median ?? null;
  const promotion12 = p12.value ?? extra?.promotion12 ?? S?.promotion?.find(t => t.from === 1)?.rate ?? null;

  const cells: Cell[] = [
    { key: "breadth", label: "上涨 / 下跌", hint: BREADTH_RULE, has: Boolean(headline), pending: waitingFor("breadth"),
      value: headline ? <><Num value={headline.up} digits={0} colorBy="up" /><span className="mx-0.5 text-3">/</span><Num value={headline.down} digits={0} colorBy="down" /></> : "—",
      cur: null, prev: null, kind: "count", higherHotter: null, percentile: null,
      sub: headline ? <span className="text-2">上涨 {headline.upShare == null ? "—" : `${(headline.upShare * 100).toFixed(1)}%`}{headline.label && <> · <span className="text-1">{headline.label}</span></>}</span> : undefined },
    { key: "amount", label: "成交额", has: amount != null, pending: waitingFor("breadth") || waitingFor("trend"), change: "amount",
      value: <span className="num">{amount == null ? "—" : yiText(amount).replace(" 亿", "")}<span className="ml-0.5 text-caption font-normal text-3">{amount == null ? "" : "亿"}</span></span>,
      cur: twoMarket, prev: T?.partial ? null : twoMarketPrev, kind: "amount", higherHotter: true, percentile: amountPct,
      hint: `${headline?.amount != null ? "沪深京三所成交额" : "沪深两市成交额"}；变化和分位按沪深两市成交额算（上证 + 深证综指），盘中没收完不比` },
    { key: "limitUp", label: "涨停", has: limitUp != null, pending: waitingFor("limits") || extraWaiting || histWaiting || limWaiting, change: "limitUp",
      value: <Num value={limitUp} digits={0} colorBy="up" />, cur: limitUp, prev: limitUpPrev, kind: "count", higherHotter: true, percentile: zt.percentile },
    { key: "limitDown", label: "跌停", has: limitDown != null, pending: waitingFor("limits") || limWaiting, change: "limitDown",
      value: <Num value={limitDown} digits={0} colorBy="down" />, cur: limitDown, prev: limitDownPrev, kind: "count", higherHotter: false, percentile: limitDownPct },
    { key: "broken", label: "炸板率", hint: "真炸板率 = 炸板未回封 ÷(涨停 + 炸板未回封);封板率 = 涨停 ÷(涨停 + 炸板)", has: broken != null, pending: histWaiting || extraWaiting, change: "brokenRate",
      value: <Num value={broken == null ? null : broken * 100} digits={1} unit="%" />, cur: broken, prev: br.prev, kind: "rate", higherHotter: false, percentile: br.percentile,
      sub: S?.sealRate != null ? <span className="text-3">封板率 {(S.sealRate * 100).toFixed(1)}%</span> : undefined },
    { key: "highest", label: "最高连板", has: highest != null, pending: waitingFor("limits") || extraWaiting || histWaiting, href: showLadderLink ? "#review-ladder" : undefined, change: "highest",
      value: <Num value={highest} digits={0} unit=" 板" />, cur: highest, prev: top.prev, kind: "count", higherHotter: true, percentile: top.percentile },
    { key: "money", label: "昨涨停今中位", hint: "昨天涨停的那批今天逐只算涨跌幅的中位数(赚钱效应)", has: money != null, pending: histWaiting || extraWaiting, change: "moneyMedian",
      value: <Num value={money} unit="%" signed colorBy="sign" />, cur: money, prev: me.prev, kind: "pct", higherHotter: true, percentile: me.percentile },
    { key: "p12", label: "1进2", hint: "昨天首板今天又涨停的比例", has: promotion12 != null, pending: histWaiting || extraWaiting || waitingFor("limits"), change: "promotion12",
      value: <Num value={promotion12 == null ? null : promotion12 * 100} digits={0} unit="%" />, cur: promotion12, prev: p12.prev, kind: "rate", higherHotter: true, percentile: p12.percentile },
  ];
  if (day) {
    const fields: Record<string,string> = { broken:"broken_rate", highest:"highest_board", money:"money_effect", p12:"promotion_1to2" };
    for (const c of cells) {
      if (c.key==="limitUp" || c.key==="limitDown") c.trace=lim.filter(p=>p.date<=day).map(p=>c.key==="limitUp"?p.up:p.down);
      else if (fields[c.key]) c.trace=h?.series?.filter(p=>p.date<=day).map(p=>p.values[fields[c.key]!]);
    }
  }
  const retry = () => { data.onRetryParts(); history.retry(); limits.retry(); };
  // 「较昨日」来自情绪历史（先 5 日后 20 日）；成交额 / 跌停的前一日在各自序列里，跟着序列走
  const deltaWaiting = (c: Cell) => c.key === "amount" ? waitingFor("trend") : c.key === "limitDown" ? limWaiting : histWaiting;
  const shown = onlyChanges ? cells.filter(c => c.key === "breadth" || cellChanged(c)) : cells;

  return (
    <div className="review-band-wrap mb-2">
    <div className="panel metric-strip review-band" role="group" aria-label="收盘指标带" data-only-changes={onlyChanges || undefined}>
      {shown.map(c => <BandCell key={c.key} c={c} deltaWaiting={deltaWaiting(c)} onRetry={retry} />)}
    </div>
    {onlyChanges && shown.length < cells.length && <p className="mt-1 text-micro text-3">只看变化：另 {cells.length - shown.length} 项读数较昨日没有显著变化，已收起。</p>}
    </div>
  );
}
