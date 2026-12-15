/**
 * 历史与统计的信息流（非全屏模式）：近 5 天 → 情绪历史 → 涨停样本 → 结构变化，一条上下滚动的信息流。
 * ┌ 页头：统计结论一句话（程序按规则拼，规则在 ⓘ 里）
 * ├ 吸顶条：章节导航（滚动联动，标明缺口与旧数据）+ 统计截止日、共享窗口、核心读数
 * └ 每章：一句话读数 + 关键读数，然后是面板（明细表默认折成一行）
 * 地址仍是 /shortline/weekly|history|samples|structure：打开时直接滚到那一章，点目录换章也写回地址（刷新、分享都能回到那一章）。
 * 四章进页就同时取；面板清单来自 statsBoard.ts，和全屏看板同一份。
 */
import { Fragment, useMemo, type ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { reviewDayGuess, useTradingDayStore } from "@/lib/tradingDay";
import { shortlineViewQuery } from "./useView";
import { FeedBar, type NavChapter } from "../review/feed/FeedBar";
import { FlowChapter, FlowHero, FlowPanel } from "../review/feed/Flow";
import { STATS_CHAPTERS, statsPanelsOf, type StatsChapterId, type StatsPanelMeta } from "./statsBoard";
import { STATS_HERO_RULE, STATS_RULES, statsConclusion, statsCore, statsReadouts } from "./statsReadings";
import { readStatsWindow, useStatsAiPage, useStatsDesk, type StatsDesk } from "./statsDeskData";
import { ChapterGaps, ChapterTools, STATS_VIEWS, foldSummaryOf } from "./statsPanels";
import { weekdayOf } from "./ReviewBoard";

/** 四章进页就同时取（不再等滚到附近）：服务器有复盘数据仓备着，往日的统计秒回；没备齐的各章自己标「正在取」 */
const ALL_ON: Record<StatsChapterId, boolean> = { weekly: true, history: true, samples: true, structure: true };

/**
 * 历史与统计要预取的公开读数（近 5 天、情绪历史、涨停样本，和 useStatsDesk 同一份缓存；结构变化带着用户登记的制度事件，不预取）。
 * 进复盘时空闲里顺手调一次；全站预取（鼠标停在侧栏入口上）也调它。day 不给就用本机日历估的复盘日，估不出就不取。
 */
export function prefetchStats(client: QueryClient, day?: string | null) {
  const d = day ?? reviewDayGuess(undefined, useTradingDayStore.getState());
  if (!d) return;
  const days = readStatsWindow();
  for (const [id, n] of [["shortline_weekly", undefined], ["shortline_history", days], ["shortline_samples", days]] as const) {
    void client.prefetchQuery(shortlineViewQuery.options({ id, day: d, days: n }));
  }
}

/** 一章的面板：相邻的 half 两两并排，其余整行；明细（priority 3）折成一行 */
function ChapterPanels({ desk, panels }: { desk: StatsDesk; panels: StatsPanelMeta[] }) {
  const rows: StatsPanelMeta[][] = [];
  for (const p of panels) {
    const last = rows[rows.length - 1];
    if (p.place === "half" && last && last.length === 1 && last[0]!.place === "half") last.push(p);
    else rows.push([p]);
  }
  const panel = (p: StatsPanelMeta) => <FlowPanel key={p.id} id={`stats:${p.id}`} title={p.title} priority={p.priority} summary={foldSummaryOf(p.id, desk)}>{STATS_VIEWS[p.id]!(desk)}</FlowPanel>;
  return <>{rows.map((row, i) => row.length === 2 ? <div key={i} className="flow-cols">{row.map(panel)}</div> : <Fragment key={i}>{panel(row[0]!)}</Fragment>)}</>;
}

export function StatsFeed({ day, chapter, onChapter, actions }: {
  day: string;
  /** 地址里的那一章（打开时滚过去） */
  chapter: StatsChapterId;
  onChapter?: (id: StatsChapterId) => void;
  /** 吸顶条右侧的操作（沉浸式入口） */
  actions?: ReactNode;
}) {
  const desk = useStatsDesk({ day, enabled: ALL_ON });
  useStatsAiPage(desk);
  const readouts = useMemo(() => statsReadouts(desk.data), [desk.data]);
  const conclusion = useMemo(() => statsConclusion(desk.data), [desk.data]);
  const loading = STATS_CHAPTERS.some(c => desk[c.id].state === "loading");

  const nav: NavChapter<StatsChapterId>[] = STATS_CHAPTERS.map(c => {
    const st = desk[c.id];
    const gaps = st.state === "done" ? st.data.gaps?.length : 0;
    const short = st.state === "loading" ? "读取中" : st.state === "failed" ? "未取到"
      : st.stale ? "上次读数" : gaps ? gaps + " 条缺口" : readouts[c.id].sentence ? "" : "暂无统计";
    return { id: c.id, title: c.title, short,
      state: st.state === "loading" ? "loading" : st.state === "failed" || !readouts[c.id].sentence ? "missing" : "ready" };
  });
  const meta = <><span className="num">截至 {day}</span><span className="ml-1">{weekdayOf(day)}</span><span className="feed-sep" aria-hidden="true">·</span>收盘口径</>;

  return (
    <div className="review-feed flow-feed stats-feed">
      <FlowHero kicker="统计结论" rule={STATS_HERO_RULE} meta={meta} line={conclusion.line} loading={loading} mood={conclusion.mood}
        sub="统计都是已经发生的市场现象，不是策略回测，也不构成买卖建议。" />
      <FeedBar<StatsChapterId> chapters={nav} core={statsCore(desk.data)} extra={actions} label="历史与统计目录" group="历史与统计"
        target={chapter === "weekly" ? null : chapter} onPick={onChapter}
        conclusion={<span className="num truncate">截至 {day} · 收盘口径<span className="ml-3 text-caption font-normal text-3">情绪与涨停样本 · 近 {desk.days} 个交易日</span></span>} />
      {STATS_CHAPTERS.map((c, i) => (
        <FlowChapter key={c.id} id={c.id} index={i} title={c.title} readout={readouts[c.id]} rule={STATS_RULES[c.id]}
          pending={desk[c.id].state === "loading"} tools={c.id === "history" || c.id === "samples" ? <ChapterTools desk={desk} chapter={c.id} /> : undefined}>
          <ChapterPanels desk={desk} panels={statsPanelsOf(c.id)} />
          <ChapterGaps desk={desk} chapter={c.id} />
        </FlowChapter>
      ))}
    </div>
  );
}
