/**
 * 把这一屏已经取到的数据归一成信息流用的一份读数（FeedReadings）。纯函数：章节读数、折叠摘要、「只看变化」都读它。
 * 同一项读数有几个来源时按「谁先到用谁」的顺序取：整屏查询 → 今日情绪那几块 → 情绪历史 → 涨跌停序列。
 */
import { exchangeHeadline, type Breadth, type MarketReview } from "../../lib/marketReview.ts";
import type { HistoryResult } from "@/shortline/viewTypes";
import type { BoardLadderResult, CycleResult, EmotionResult, FactsResult, FirstBoardResult, ThemesResult } from "@/shortline/types";
import { EMPTY_READINGS, type FeedReadings } from "../readingRules.ts";
import { historyReading, previousValue } from "../percentile.ts";

/** 涨跌停序列的一天（同 ReviewMarketCharts 的 readLimits） */
export interface LimitPoint { date: string; up: number | null; down: number | null }

export interface ReadingSources {
  day: string | null;
  R: MarketReview;
  breadth: Breadth | null;
  history: HistoryResult | null;
  limits: LimitPoint[] | null;
  emotion?: EmotionResult | null;
  facts?: FactsResult | null;
  themes?: ThemesResult | null;
  firstboard?: FirstBoardResult | null;
  cycle?: CycleResult | null;
  ladder?: BoardLadderResult | null;
}

const first = <T,>(...values: (T | null | undefined)[]): T | null => {
  for (const v of values) if (v != null && !(typeof v === "number" && !Number.isFinite(v))) return v;
  return null;
};
const on = <T extends { available?: boolean }>(v: T | null | undefined): T | null => (v && v.available !== false ? v : null);

export function collectReadings(src: ReadingSources): FeedReadings {
  const { day, R, breadth: B, history: h, limits } = src;
  const S = R.short, T = R.trend;
  const hr = (key: string) => historyReading(h, day, key);
  const head = exchangeHeadline(B) ?? B;
  const e = src.emotion ?? null, f = src.facts ?? null;
  const money = on(e?.money_effect), promo = on(e?.promotion), gap = on(e?.ladder_gap), premium = on(e?.consec_premium);
  const seal = on(f?.seal_quality), loss = on(f?.loss_effect), ledger = on(f?.events);
  const ladder = src.ladder?.ladder.available ? src.ladder.ladder : null;
  const tree = on(src.themes?.tree);
  const cycle = on(src.cycle?.cycle);

  const lim = limits ?? [];
  const li = lim.findIndex(p => p.date === day);
  const zt = hr("limit_up"), top = hr("highest_board"), br = hr("broken_rate"), me = hr("money_effect"), p12 = hr("promotion_1to2"), deep = hr("deep_loss");
  const tier12 = promo?.tiers?.["1进2"];
  const s12 = S?.promotion?.find(t => t.from === 1);

  const amounts = T?.amounts ?? [];
  const ai = amounts.findIndex(a => a.date === (T?.amountDate ?? ""));
  const sh = T?.indices.find(i => i.code === "000001" || i.name.includes("上证")) ?? T?.indices[0] ?? null;
  const idx = T?.indices ?? [];
  const above = (pick: (i: typeof idx[number]) => number | null) => idx.length ? idx.filter(i => i.close != null && pick(i) != null && i.close >= pick(i)!).length : null;

  const topLevel = ladder?.levels?.filter(l => l.stocks.length).sort((a, b) => b.boards - a.boards)[0];
  const highest = first(S?.maxBoards, ladder?.highest, gap?.highest, top.value);
  const themeRows = tree?.themes ?? [];
  const leader = themeRows.length ? [...themeRows].sort((a, b) => b.limit_up - a.limit_up)[0]! : null;
  const turnover = R.turnover?.rows[0] as { name?: string; amount?: number | null } | undefined;

  return {
    ...EMPTY_READINGS,
    day,
    up: head?.up ?? null, down: head?.down ?? null, upShare: head?.upShare ?? null, breadthLabel: head?.label || null,
    amount: first(head && "amount" in head ? head.amount : null, B?.amount, T?.lastAmount),
    amountCmp: T?.partial ? null : T?.lastAmount ?? null,
    amountPrev: ai > 0 ? amounts[ai - 1]!.total : null,
    indexName: sh?.name ?? null, indexPct: sh?.chg ?? null,
    limitUp: first(S?.zt, promo?.limit_up_count, ladder?.total_limit_up, zt.value, li >= 0 ? lim[li]!.up : null),
    limitUpPrev: first(zt.prev, promo?.prev_limit_up_count, li >= 0 ? previousValue(lim, li, p => p.up) : null),
    limitDown: first(S?.dt, li >= 0 ? lim[li]!.down : null, loss?.market_limit_down),
    limitDownPrev: li >= 0 ? previousValue(lim, li, p => p.down) : null,
    moneyMedian: first(me.value, money?.median, S?.yesterday?.median), moneyMedianPrev: me.prev,
    moneyRedRate: first(money?.positive_rate, S?.yesterday?.upShare),
    premiumMedian: premium?.median ?? null,
    cycleDay: cycle?.day_n ?? null, cycleRising: cycle?.rising ?? null,
    deepLoss: first(deep.value, loss?.deep_loss_5_count), deepLossPrev: deep.prev,
    highest, highestPrev: top.prev,
    highestName: topLevel && topLevel.boards === highest ? topLevel.stocks.map(s => s.name).slice(0, 2).join("、") || null : null,
    consecCount: first(ladder?.consec_count, S?.lianban), firstCount: first(src.firstboard?.available ? src.firstboard.first_count : null, S?.ladder.find(l => l.boards === 1)?.count),
    promotion12: first(p12.value, tier12?.rate, s12?.rate), promotion12Prev: p12.prev,
    promotion12Base: first(tier12?.base, s12?.base), promotion12Promoted: first(tier12?.promoted, s12?.promoted),
    brokenRate: first(br.value, seal?.broken_rate, S?.sealRate == null ? null : 1 - S.sealRate), brokenRatePrev: br.prev,
    sealRate: S?.sealRate ?? null, brokenCount: first(S?.zb, seal?.broken_pool),
    topTheme: leader?.tag ?? null, topThemeCount: leader?.limit_up ?? null,
    themeCount: first(tree?.tag_count, themeRows.length || null), themeConcentration: tree?.concentration ?? null,
    turnoverTopName: turnover?.name ?? null, turnoverTopAmount: turnover?.amount ?? null,
    eventsLoss: ledger ? ledger.loss_events?.length ?? 0 : null,
    eventsSplit: ledger ? ledger.split_events?.length ?? 0 : null,
    eventsGain: ledger ? ledger.gain_events?.length ?? 0 : null,
    yztLimitDown: loss?.limit_down_count ?? null,
    volVsMa20: T?.vsMa20 ?? null,
    aboveMa20: above(i => i.ma20), aboveMa60: above(i => i.ma60), aboveMa250: above(i => i.ma250), indexTotal: idx.length || null,
    indexR20: sh?.r20 ?? null,
  };
}
