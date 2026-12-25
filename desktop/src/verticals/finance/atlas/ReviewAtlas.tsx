import {
  Activity, ChartCandlestick, ChartColumn, ChartColumnIncreasing, ChartNoAxesCombined,
  ChartPie, ChartSpline, CircleDollarSign, Gauge, Compass, FileWarning, Globe, Grid2X2,
  Landmark, Layers, ListFilter, ListTree, Newspaper, Radio, ShieldAlert, TrendingDown,
  TrendingUp, Trophy, Unplug, Waypoints, Zap, type LucideIcon,
} from "lucide-react";
import { PANEL_META } from "../review/panelRegistry";
import { reviewPanel, type PanelToday } from "../review/panels";
import { dayQuery } from "@/components/ReviewBoardMetrics";
import { brokenPoolQuery } from "@/components/ReviewBrokenPool";
import { trendQuery } from "@/components/ReviewDragon";
import { abnormalQuery, type AbnormalKind as AlertKind } from "@/components/ReviewAbnormalAlerts";
import { rhythmQuery } from "@/components/ReviewSentimentRhythm";
import { useShortlineView } from "../shortline/useView";
import type { VerifyResult } from "../shortline/viewTypes";
import { arrange, type Lens } from "./model";
import { useQuery } from "@tanstack/react-query";
import { minutesQuery, sessionTimes } from "@/components/ReviewMarketCharts";
import { dragonQuery } from "@/components/ReviewDragon";
import { tradingDayActions } from "@/lib/tradingDay";
import { newsReviewQuery } from "../news/NewsReviewPanel";
import { useLimitSeries } from "../review/useReviewExtras";
import type { FeedReadings } from "../review/readingRules";
import type { TodayPanels } from "@/shortline/TodayTab";
import type { ReviewData } from "../pages/DailyReview";
import type { Panel } from "@/shortline/api";
import { Atlas, type AtlasControls } from "./Atlas";
import { count, hm, money, ratio, signed, stock, tone, topicRows, type Market, type Row } from "./model";
import { cyclePoints, reviewTopics } from "./review";
import { sectorName } from "@/shortline/sectorName";

const reviewIcons: Record<string, LucideIcon> = {
  intraday: Activity, indices: ChartCandlestick, breadth: ChartColumn, limits: ChartNoAxesCombined,
  amounts: ChartColumnIncreasing, turnover: ListFilter, rhythm: Activity, cycle: ChartSpline,
  moneyEffect: CircleDollarSign, consecPremium: Layers, feedback: Trophy, lossEffect: TrendingDown,
  ladder: ListTree, promotion: ListFilter, firstboard: Zap, lianban: Layers, seal: ChartPie,
  brokenPool: Unplug, themeTree: Grid2X2, tiers: Waypoints, timing: ChartColumn, flow: CircleDollarSign,
  dragonTrend: TrendingUp, dragonSeats: Landmark, events: Zap, newsPairing: Newspaper,
  abnormalNear: ShieldAlert, abnormalDisclosures: FileWarning, abnormalMonitor: Radio, trendTable: Compass,
  boardSystem: Layers, boardMetrics: ChartNoAxesCombined, margin: Landmark, valuation: Gauge, global: Globe,
};

const read = <T extends { date: string }>(p: Panel<T>, day: string) =>
  p.state === "done" && p.result?.date === day ? p.result : null;
type Alerts = NonNullable<ReturnType<typeof abnormalQuery.peek>>;
/** 严重异动一格：先写那天的涨跌幅；停牌、没取到涨跌幅的写监控期或偏离，不留一排「—」 */
export function alertLens(title: string, kind: AlertKind, day: string, data: Alerts | undefined, pending: boolean): Lens {
  const mine = data?.date === day ? data : null;
  const list = mine?.blocks[kind];
  const rows = (list ?? []).map((t): Row => {
    const known = t.end ? "监控至 " + t.end.slice(5) : t.deviation != null ? "偏离 " + signed(t.deviation) : t.title ? "已公告" : "—";
    return {
      label: t.name,
      stock: stock(t),
      note: t.title ?? t.rule,
      ...(t.suspended ? { value: "停牌" } : t.pct == null ? { value: known } : { value: signed(t.pct), tone: tone(t.pct) }),
    };
  });
  const empty = list ? "当日无记录" : pending ? "正在取数…" : mine?.gaps[kind] ?? "严重异动这次没取到";
  return { title, rows, caption: "", empty };
}
const missing = (p: Panel<unknown>) => (p.state === "loading" ? "正在取数…" : p.why || "当日未返回这一项");

export function ReviewAtlas({
  today,
  data,
  panels,
  day,
  r,
  ...controls
}: AtlasControls & {
  today: PanelToday;
  data: ReviewData;
  panels: TodayPanels;
  day: string;
  r: FeedReadings;
}) {
  const minutes = useQuery({ ...minutesQuery.options(day), enabled: !!day });
  const trend = useLimitSeries(day || null);
  const dragon = useQuery({ ...dragonQuery.options(day), enabled: !!day });
  const news = useQuery({ ...newsReviewQuery.options(day), enabled: !!day && controls.active });
  const cycle = read(panels.cycle, day)?.cycle;
  const facts = read(panels.facts, day);
  const ladder = read(panels.ladder, day)?.ladder;
  const levels = ladder?.available ? (ladder.levels ?? []) : [];
  const topics = reviewTopics(read(panels.themes, day)?.tree?.themes ?? []);
  const chart = minutes.data?.day === day ? minutes.data : null;
  const prices = (chart?.points ?? []).map((p, i) => ({
    label: sessionTimes[i]!,
    y: p.price,
    extra: chart?.baseline && p.price != null ? signed((p.price / chart.baseline - 1) * 100) : undefined,
  }));
  const limits = (trend.value ?? []).filter((v) => v.date <= day);
  const days = cycle?.available ? (cycle.series ?? []).filter((v) => v.date <= day) : [];
  const rows = levels
    .filter((l) => l.stocks.length)
    .map((l) => ({ label: l.boards + " 板", value: l.stocks.length + " 家", members: l.stocks.map(stock) }));
  const promotion = levels
    .filter((l) => l.boards > 1 && l.base != null)
    .reverse()
    .map((l) => ({
      label: l.boards - 1 + " 进 " + l.boards,
      note: count(l.promoted) + " / " + l.base,
      value: ratio(l.rate),
      weight: l.rate ?? undefined,
      members: l.stocks.map(stock),
    }));
  const flow = data.R.flow?.date === day ? data.R.flow : null;
  const industry = (flow?.rows ?? []).filter((f) => f.net != null).sort((a, b) => Math.abs(b.net!) - Math.abs(a.net!));
  const capital: Row[] = industry.map((s) => ({
    label: s.name,
    value: money(s.net),
    note: flow?.source,
    topic: s.name,
    tone: tone(s.net),
    weight: Math.abs(s.net!),
  }));
  const dragonRows = dragon.data?.date === day ? dragon.data.rows : [];
  const funds: Row[] = dragonRows.map((s) => ({
    stock: { name: s.name, code: s.symbol },
    label: s.name,
    value: money(s.total?.net),
    note: s.span === 3 ? "龙虎榜 · 3日" : "龙虎榜",
    tone: tone(s.total?.net),
    weight: s.total?.net == null ? undefined : Math.abs(s.total.net),
  }));
  funds.sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
  const events = facts?.events;
  const eventRows: Row[] = (
    events?.events ?? [...(events?.loss_events ?? []), ...(events?.gain_events ?? []), ...(events?.split_events ?? [])]
  ).map((e) => ({
    stock: stock(e),
    label: e.name,
    note: e.tag,
    value: e.ret == null ? hm(e.first_seal) : signed(e.ret),
    tone: tone(e.ret),
  }));
  const headlines: Row[] =
    news.data?.day === day
      ? news.data.themes.flatMap((t) =>
          t.news.slice(0, 2).map((n) => ({
            topic: t.name,
            label: n.title,
            value: n.time.slice(5, 16),
            note: t.name,
            members: t.members.map(stock),
          })),
        )
      : [];
  const stocks = levels.flatMap((l) => l.stocks).filter((s) => hm(s.first_seal) !== "—");
  const periods = ["09:25", "09:35", "10:00", "10:30", "11:00", "13:00", "13:30", "14:00", "14:30", "15:01"];
  const seals = periods.slice(0, -1).map((start, i) => {
    const end = periods[i + 1]!;
    const members = stocks.filter((s) => hm(s.first_seal) >= start && hm(s.first_seal) < end);
    return { label: start, value: members.length + " 家", weight: members.length, members: members.map(stock) };
  });
  const m: Market = {
    day,
    stamp: day,
    topics,
    metrics: [
      { label: "涨停", text: count(r.limitUp), tone: "up", trace: limits.map((v) => v.up) },
      { label: "跌停", text: count(r.limitDown), tone: "down", trace: limits.map((v) => v.down) },
      { label: "最高板", text: count(r.highest), trace: days.map((v) => v.highest_consec) },
      { label: "炸板率", text: ratio(r.brokenRate), warn: true, trace: days.map((v) => v.broken_rate) },
      { label: "昨涨停中位", text: signed(r.moneyMedian), tone: tone(r.moneyMedian) },
      { label: "1 进 2", text: ratio(r.promotion12) },
      { label: "昨涨停跌超 5%", text: count(r.deepLoss) },
      { label: "上涨 / 下跌", text: count(r.up) + " / " + count(r.down) },
      { label: "成交额", text: money(r.amount) },
    ],
    panels: [
      {
        title: "上证分时",
        caption: chart?.complete ? "收盘" : "已取分钟",
        points: prices,
        kind: "line",
        rows: [],
        empty: minutes.isPending ? "正在取分时…" : "未取得当日上证分时",
      },
      {
        title: "题材地图",
        caption: "涨停家数 · 色阶为最高板 · 可重复归属",
        kind: "topics",
        rows: topicRows(topics),
        empty: missing(panels.themes),
      },
      {
        title: "连板天梯",
        caption: "连板 " + count(r.consecCount) + " 家",
        kind: "ladder",
        rows,
        empty: missing(panels.ladder),
      },
      {
        title: "情绪周期",
        caption: cycle?.trend || "窗口相对分",
        kind: "line",
        points: cyclePoints(cycle, day),
        empty: missing(panels.cycle),
        rows: (cycle?.series ?? [])
          .filter((s) => s.date <= day)
          .reverse()
          .map((s) => ({
            label: s.date,
            note: "涨停 " + s.limit_up + " · 最高 " + s.highest_consec + " 板",
            value: "炸板 " + ratio(s.broken_rate),
          })),
      },
      {
        title: "首封分布",
        caption: "收盘涨停样本 · 时段起点",
        kind: "bars",
        points: stocks.length ? seals.map((s) => ({ label: s.label, y: s.weight })) : [],
        unit: " 家",
        rows: stocks.length ? seals : [],
        empty: "没有可用的首封时间",
      },
      { title: "晋级率", caption: "晋级 / 昨日基数", rows: promotion, empty: missing(panels.ladder) },
      {
        title: "涨跌停回顾",
        caption: "柱高为涨停家数",
        kind: "bars",
        unit: " 家",
        points: limits.map((l) => ({ label: l.date.slice(5), day: l.date, y: l.up, extra: "跌停 " + count(l.down) })),
        rows: [...limits]
          .reverse()
          .map((l) => ({ label: l.date, note: "涨停 " + count(l.up), value: "跌停 " + count(l.down) })),
        empty: trend.done ? "未取得历史序列" : "正在取历史…",
      },
    ],
    status: "题材为来源归类 · 按日切换可对照历史",
  };

  const [chartTile, map, stairs, period, times, promote, comparison] = m.panels;
  const chartDays = useQuery({ ...rhythmQuery.options(day), enabled: !!day }).data;
  const abnormal = useQuery({ ...abnormalQuery.options(day), enabled: !!day });
  const pool = useQuery({ ...brokenPoolQuery.options(day), enabled: !!day }).data;
  const dragonDays = useQuery({ ...trendQuery.options(day), enabled: !!day }).data;
  const metrics = useQuery({ ...dayQuery.options(day), enabled: !!day }).data?.series.find((s) => s.date === day)
    ?.values?.["all:all"];
  const [verify] = useShortlineView<VerifyResult>("shortline_verify", day, undefined);
  const checks =
    verify.state === "done" && verify.data.date === day && verify.data.check.available
      ? verify.data.check
      : null;
  const first = read(panels.firstboard, day);
  const seal = facts?.seal_quality;
  const { trend: tr, margin, valuation, turnover } = data.R;
  const indices = tr?.indices.filter((t) => t.date === day) ?? [];
  const cell = (title: string, rows: Row[], caption = "", empty = "当日未取得该项读数"): Lens => ({
    title,
    rows,
    caption,
    empty,
  });
  const metric = (label: string, value: string, weight?: number | null): Row => ({
    label,
    value,
    weight: weight ?? undefined,
  });
  const price = (label: string, pct?: number | null): Row => ({ label, value: signed(pct), tone: tone(pct) });
  const alerts = (title: string, kind: AlertKind) => alertLens(title, kind, day, abnormal.data, abnormal.isPending);
  const summaries: Record<string, Lens> = {
    intraday: chartTile!,
    themeTree: map!,
    ladder: stairs!,
    cycle: period!,
    timing: times!,
    promotion: promote!,
    limits: comparison!,
    indices: cell(
      "主要指数",
      indices.map((i) => price(i.name, i.chg)),
    ),
    breadth: {
      ...cell("涨跌分布", [metric("上涨", count(r.up)), metric("下跌", count(r.down))]),
      kind: "bars",
      distribution: data.breadth?.date === day ? { up: data.breadth.up, down: data.breadth.down } : undefined,
      points:
        data.breadth?.date === day
          ? data.breadth.buckets.map((b) => ({ label: b.label, y: b.count, tone: tone(b.key) }))
          : [],
    },
    rhythm: {
      ...cell("市场情绪节奏", []),
      kind: "line",
      points: (chartDays?.series ?? [])
        .filter((s) => s.date <= day)
        .map((p) => ({ label: p.date.slice(5), day: p.date, y: p.score, extra: "上涨 " + count(p.up) })),
    },
    moneyEffect: cell("昨涨停表现", [
      price("中位涨幅", r.moneyMedian),
      metric("红盘率", ratio(r.moneyRedRate), r.moneyRedRate),
    ]),
    consecPremium: cell("连板溢价", [
      price("中位涨幅", r.premiumMedian),
      price("平均涨幅", read(panels.emotion, day)?.consec_premium?.avg),
    ]),
    feedback: cell(
      "强势股反馈",
      (facts?.feedback?.details ?? []).map((t) => ({ ...price(t.name, t.ret), stock: stock(t), note: t.result })),
    ),
    lossEffect: cell("昨涨停亏损", [metric("跌超 5%", count(r.deepLoss)), metric("跌停", count(r.yztLimitDown))]),
    firstboard: cell(
      "首板明细",
      (first?.stocks ?? []).map((t) => ({ label: t.name, value: hm(t.first_seal), stock: stock(t) })),
      "首封时间",
    ),
    boardMetrics: cell(
      "打板指标",
      metrics
        ? [
            metric("最高板", count(metrics.highest)),
            metric("涨停", count(metrics.up)),
            metric("炸板", count(metrics.broken)),
          ]
        : [],
      "全部 · 全阶段",
    ),
    lianban: cell(
      "连板股成交",
      levels
        .filter((l) => l.boards > 1)
        .flatMap((l) => l.stocks.map((t) => ({ ...metric(t.name, money(t.amount), t.amount), stock: stock(t) }))),
    ),
    seal: cell("封板质量", [
      metric("未炸板", count(seal?.never_broken)),
      metric("回封", count(seal?.reopened)),
      metric("尾盘封板", count(seal?.late_seal)),
    ]),
    boardSystem: cell(
      "涨跌幅制度",
      Object.entries(facts?.by_board?.boards ?? {}).map(([k, b]) => metric(k, b.limit_up + " 家涨停", b.limit_up)),
    ),
    brokenPool: cell(
      "炸板池",
      pool?.date === day ? pool.rows.map((t) => ({ ...price(t.name, t.pct), stock: stock(t), topic: t.topic })) : [],
      "收盘",
      pool?.date === day ? "当天未列出炸板股" : "未取得当日炸板池",
    ),
    newsPairing: cell(
      "消息复盘",
      headlines,
      "按时间关联，非因果",
      news.isPending ? "正在匹配消息" : news.isError ? "当日快讯未取到" : "未匹配到当日快讯",
    ),
    tiers: cell(
      "涨停行业分布",
      (facts?.themes?.themes ?? []).map((t) => ({
        ...metric(sectorName(t.sector), count(t.limit_up), t.limit_up),
        members: t.names.map(stock),
      })),
    ),
    flow: cell("行业资金流向", capital, "净额绝对值排序"),
    turnover: cell(
      "成交额前 20",
      turnover?.date === day
        ? turnover.rows.map((t) => ({ ...metric(t.name, money(t.amount), t.amount), stock: stock(t) }))
        : [],
    ),
    dragonTrend: {
      ...cell("龙虎榜成交趋势", []),
      kind: "line",
      unit: " 亿",
      points: (dragonDays?.series ?? [])
        .filter((s) => s.date <= day)
        .map((t) => ({
          label: t.date.slice(5),
          day: t.date,
          y: t.total?.turnover == null ? null : Number((t.total.turnover / 1e8).toFixed(2)),
        })),
    },
    dragonSeats: cell("龙虎榜席位", funds, "净额绝对值排序"),
    abnormalNear: alerts("严重异动预警", "near"),
    abnormalMonitor: alerts("异动监控中", "monitor"),
    abnormalDisclosures: alerts("严重异动公告", "disclosures"),
    events: cell("关键盘面事件", eventRows),
    checks: {
      ...cell(
        "昨天写的验证",
        checks?.results.length
          ? [metric("事前成立", checks.summary.decided ? checks.summary.hit + " / " + checks.summary.decided : "待核"),
             metric("事后", count(checks.results.filter(t => t.late).length)),
             metric("未判", count(checks.summary.undecidable))]
          : [],
        checks?.provisional ? "结果暂定 · 不计入战绩" : "只计事前可判条件",
        checks ? "昨天没写验证" : "核验结果待取",
      ),
      private: true,
    },
    trendTable: cell("指数中长期位置", [
      metric("20 日线上", count(r.aboveMa20) + " / " + count(r.indexTotal)),
      metric("60 日线上", count(r.aboveMa60) + " / " + count(r.indexTotal)),
    ]),
    amounts: {
      ...cell("两市成交趋势", r.amount == null ? [] : [metric("成交", money(r.amount))]),
      kind: "bars",
      unit: " 亿",
      points: (tr?.amounts ?? [])
        .filter((t) => t.date <= day)
        .map((t) => ({ label: t.date.slice(5), day: t.date, y: Math.round(t.total / 1e8) })),
    },
    margin: cell(
      "两融余额",
      margin?.date && margin.date <= day
        ? [metric(margin.date, money(margin.balance)), metric("融资", money(margin.financing))]
        : [],
    ),
    valuation: cell(
      "沪深 300 估值",
      valuation?.date && valuation.date <= day
        ? [
            metric("市盈率", count(valuation.pe)),
            metric("股息率", count(valuation.dy) + (valuation.dy == null ? "" : "%")),
          ]
        : [],
    ),
    global: cell(
      "全球指数",
      data.global.indices.map((t) => price(t.name, t.change_pct)),
      "",
      "海外指数只有最近一天的，这一天没有存。",
    ),
  };
  m.panels = arrange(
    PANEL_META,
    [
      "intraday",
      "indices",
      "breadth",
      "limits",
      "amounts",
      "turnover",
      "rhythm",
      "cycle",
      "moneyEffect",
      "consecPremium",
      "feedback",
      "lossEffect",
      "ladder",
      "promotion",
      "firstboard",
      "lianban",
      "seal",
      "brokenPool",
      "themeTree",
      "tiers",
      "timing",
      "flow",
      "dragonTrend",
      "dragonSeats",
      "events",
      "newsPairing",
      "abnormalNear",
      "abnormalDisclosures",
      "abnormalMonitor",
      "checks",
      "trendTable",
      "boardSystem",
      "boardMetrics",
      "margin",
      "valuation",
      "global",
    ],
    summaries,
    ["promotion"],
  );
  return (
    <Atlas
      {...controls}
      market={m}
      icon={(id) => reviewIcons[id]}
      choose={(p) => {
        if (p.day) tradingDayActions.setDate(p.day);
      }}
      detail={(id) => {
        const Component = reviewPanel(id)?.component;
        return Component ? <Component today={today} data={data} variant="feed" /> : null;
      }}
    />
  );
}
