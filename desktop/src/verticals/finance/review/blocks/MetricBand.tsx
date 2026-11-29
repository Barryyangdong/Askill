/**
 * 盘面指标带：8 格，每格 = 标签 / 数值 / 较昨日变化 / 20 日分位小条。
 * 变化量着色按「转热红、转冷绿」（和情绪历史同一套），不是按数值正负：跌停多了、炸板率高了都是转冷。
 * 分位：情绪历史给了的直接用后端分位；成交额、跌停用同一算法按近 20 日补算（review/percentile.ts）。
 */
import type { ReactNode } from "react";
import { exchangeHeadline, yiText, BREADTH_RULE } from "@/lib/marketReview";
import { formatNum } from "@/components/ui/numFormat";
import { Num } from "@/components/ui/Num";
import { Skeleton } from "@/components/ui/DataState";
import { cn } from "@/lib/utils";
import type { ReviewData } from "../../pages/DailyReview";
import { percentileOf, previousValue } from "../percentile";
import { historyReading, useLimitSeries, useReviewHistory } from "../useReviewExtras";

type Kind = "count" | "rate" | "pct" | "amount";
interface Cell {
  key: string; label: string; hint?: string;
  value: ReactNode; ready: boolean;
  cur: number | null; prev: number | null; kind: Kind;
  /** 数值变高算转热吗；null = 变化不着色 */
  higherHotter: boolean | null;
  percentile: number | null;
  sub?: ReactNode;
  href?: string;
}

function deltaText(cur: number, prev: number, kind: Kind): string {
  const d = cur - prev;
  if (kind === "rate") return `${formatNum(d * 100, { digits: 1, signed: true })}点`;
  if (kind === "pct") return `${formatNum(d, { digits: 2, signed: true })}点`;
  if (kind === "amount") return prev ? `${formatNum((cur / prev - 1) * 100, { digits: 1, signed: true })}%` : "—";
  return formatNum(d, { digits: Number.isInteger(d) ? 0 : 1, signed: true });
}

function BandDelta({ c }: { c: Cell }) {
  if (c.cur == null || c.prev == null) return <span className="text-3">较昨日 —</span>;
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
  return <span className="num shrink-0 text-micro text-3" title={`近 20 个交易日分位 ${Math.round(p * 100)}%(比这么多比例的日子高或持平)`}>分位 {Math.round(p * 100)}</span>;
}
function PercentileLine({ p }: { p: number | null }) {
  if (p == null) return null;
  const extreme = p >= 0.85 || p <= 0.15;
  return <span className="band-pct-line" aria-hidden="true"><span className={cn("band-pct-fill", extreme && "band-pct-extreme")} style={{ width: `${Math.max(2, Math.round(p * 100))}%` }} /></span>;
}

export function MetricBand({ data }: { data: ReviewData }) {
  const { day, refreshNonce, R, breadth: B, ovDone } = data;
  const history = useReviewHistory(day, refreshNonce);
  const limits = useLimitSeries(day, refreshNonce);
  const S = R.short, T = R.trend;
  const h = history.value;
  const hr = (key: string) => historyReading(h, day, key);
  const headline = exchangeHeadline(B) ?? B;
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
  const limitUp = S?.zt ?? zt.value ?? (li >= 0 ? lim[li]!.up : null);
  const limitUpPrev = zt.prev ?? (li >= 0 ? previousValue(lim, li, p => p.up) : null);
  const highest = S?.maxBoards ?? top.value;
  const promotion12 = p12.value ?? S?.promotion?.find(t => t.from === 1)?.rate ?? null;
  const loading = !ovDone;

  const cells: Cell[] = [
    { key: "breadth", label: "上涨 / 下跌", hint: BREADTH_RULE, ready: Boolean(headline) || ovDone,
      value: headline ? <><Num value={headline.up} digits={0} colorBy="up" /><span className="mx-0.5 text-3">/</span><Num value={headline.down} digits={0} colorBy="down" /></> : "—",
      cur: null, prev: null, kind: "count", higherHotter: null, percentile: null,
      sub: headline ? <span className="text-2">上涨 {headline.upShare == null ? "—" : `${(headline.upShare * 100).toFixed(1)}%`}{headline.label && <> · <span className="text-1">{headline.label}</span></>}</span> : undefined },
    { key: "amount", label: "成交额", ready: amount != null || ovDone,
      value: <span className="num">{amount == null ? "—" : yiText(amount).replace(" 亿", "")}<span className="ml-0.5 text-caption font-normal text-3">{amount == null ? "" : "亿"}</span></span>,
      cur: twoMarket, prev: T?.partial ? null : twoMarketPrev, kind: "amount", higherHotter: true, percentile: amountPct,
      hint: `${headline?.amount != null ? "沪深京三所成交额" : "沪深两市成交额"}；变化和分位按沪深两市成交额算（上证 + 深证综指），盘中没收完不比` },
    { key: "limitUp", label: "涨停", ready: limitUp != null || ovDone || zt.value != null,
      value: <Num value={limitUp} digits={0} colorBy="up" />, cur: limitUp, prev: limitUpPrev, kind: "count", higherHotter: true, percentile: zt.percentile },
    { key: "limitDown", label: "跌停", ready: limitDown != null || ovDone,
      value: <Num value={limitDown} digits={0} colorBy="down" />, cur: limitDown, prev: limitDownPrev, kind: "count", higherHotter: false, percentile: limitDownPct },
    { key: "broken", label: "炸板率", hint: "真炸板率 = 炸板未回封 ÷(涨停 + 炸板未回封);封板率 = 涨停 ÷(涨停 + 炸板)", ready: br.value != null || history.done,
      value: <Num value={br.value == null ? null : br.value * 100} digits={1} unit="%" />, cur: br.value, prev: br.prev, kind: "rate", higherHotter: false, percentile: br.percentile,
      sub: S?.sealRate != null ? <span className="text-3">封板率 {(S.sealRate * 100).toFixed(1)}%</span> : undefined },
    { key: "highest", label: "最高连板", ready: highest != null || ovDone, href: "#review-ladder",
      value: <Num value={highest} digits={0} unit=" 板" />, cur: highest, prev: top.prev, kind: "count", higherHotter: true, percentile: top.percentile },
    { key: "money", label: "昨涨停今中位", hint: "昨天涨停的那批今天逐只算涨跌幅的中位数(赚钱效应)", ready: me.value != null || history.done,
      value: <Num value={me.value ?? S?.yesterday?.median} unit="%" signed colorBy="sign" />, cur: me.value, prev: me.prev, kind: "pct", higherHotter: true, percentile: me.percentile },
    { key: "p12", label: "1进2", hint: "昨天首板今天又涨停的比例", ready: promotion12 != null || history.done,
      value: <Num value={promotion12 == null ? null : promotion12 * 100} digits={0} unit="%" />, cur: promotion12, prev: p12.prev, kind: "rate", higherHotter: true, percentile: p12.percentile },
  ];

  return (
    <div className="review-band-wrap mb-2">
    <div className="panel metric-strip review-band" role="group" aria-label="收盘指标带">
      {cells.map(c => {
        const body = <>
          <p className="truncate text-micro text-2" title={c.hint}>{c.label}</p>
          {(!c.ready && loading) ? <div className="mt-1.5"><Skeleton shape="metric" /></div> : <>
            <div className="mt-1 truncate text-metric font-semibold leading-tight text-1">{c.value}</div>
            <div className="mt-0.5 flex items-baseline justify-between gap-2 text-caption">
              <span className="min-w-0 truncate">{c.sub && c.cur == null ? c.sub : <BandDelta c={c} />}</span>
              <PercentileTag p={c.percentile} />
            </div>
            <PercentileLine p={c.percentile} />
          </>}
        </>;
        return c.href
          ? <a key={c.key} href={c.href} className="metric-strip-cell relative block hover:bg-layer">{body}</a>
          : <div key={c.key} className="metric-strip-cell relative">{body}</div>;
      })}
    </div>
    </div>
  );
}
