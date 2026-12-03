/**
 * 历史与统计的信息流（非全屏模式）：近 5 天 → 情绪历史 → 涨停样本 → 结构变化，一条上下滚动的信息流。
 * ┌ 页头：统计结论一句话（程序按规则拼，规则在 ⓘ 里）
 * ├ 吸顶条：章节导航（滚动联动，每章一句短读数和状态点）+ 核心读数 + 「沉浸式 F」
 * └ 每章：一句话读数 + 关键读数，然后是面板（明细表默认折成一行）
 * 地址仍是 /shortline/weekly|history|samples|structure：打开时直接滚到那一章，点目录换章也写回地址（刷新、分享都能回到那一章）。
 * 情绪历史、涨停样本第一次要逐日拉数据：滚到附近才取。面板清单来自 statsBoard.ts，和全屏看板同一份。
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { FeedBar, type NavChapter } from "../review/feed/FeedBar";
import { FlowChapter, FlowHero, FlowPanel } from "../review/feed/Flow";
import { STATS_CHAPTERS, statsPanelsOf, type StatsChapterId, type StatsPanelMeta } from "./statsBoard";
import { STATS_HERO_RULE, STATS_RULES, statsConclusion, statsCore, statsReadouts } from "./statsReadings";
import { useStatsAiPage, useStatsDesk, type StatsDesk } from "./statsDeskData";
import { ChapterGaps, ChapterTools, STATS_VIEWS, foldSummaryOf } from "./statsPanels";
import { weekdayOf } from "./ReviewBoard";

const ALL_ON: Record<StatsChapterId, boolean> = { weekly: true, history: true, samples: true, structure: true };

/** 滚到附近（上下 600px 内）才取那一章；没有 IntersectionObserver（服务端渲染）就全取 */
function useNearChapters(initial: StatsChapterId): Record<StatsChapterId, boolean> {
  const [on, setOn] = useState<Record<StatsChapterId, boolean>>(() => typeof IntersectionObserver === "undefined" ? ALL_ON
    : { weekly: true, history: initial === "history", samples: initial === "samples", structure: initial === "structure" });
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const nodes = STATS_CHAPTERS.map(c => document.getElementById(`review-${c.id}`)).filter((n): n is HTMLElement => Boolean(n));
    const io = new IntersectionObserver(entries => {
      const near = entries.filter(e => e.isIntersecting).map(e => (e.target as HTMLElement).dataset.chapter as StatsChapterId);
      if (near.length) setOn(prev => near.every(id => prev[id]) ? prev : { ...prev, ...Object.fromEntries(near.map(id => [id, true])) });
    }, { root: nodes[0]?.closest("main") ?? null, rootMargin: "600px 0px" });
    nodes.forEach(n => io.observe(n));
    return () => io.disconnect();
  }, []);
  // 地址换到某一章（目录点击、侧栏进来）：那一章马上取
  useEffect(() => { setOn(prev => prev[initial] ? prev : { ...prev, [initial]: true }); }, [initial]);
  return on;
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

export function StatsFeed({ day, chapter, onChapter, refreshNonce, onBusy, actions }: {
  day: string;
  /** 地址里的那一章（打开时滚过去） */
  chapter: StatsChapterId;
  onChapter?: (id: StatsChapterId) => void;
  refreshNonce: number;
  onBusy?: (busy: boolean) => void;
  /** 吸顶条右侧的操作（沉浸式入口） */
  actions?: ReactNode;
}) {
  const enabled = useNearChapters(chapter);
  const desk = useStatsDesk({ day, refreshNonce, onBusy, enabled });
  useStatsAiPage(desk);
  const readouts = useMemo(() => statsReadouts(desk.data), [desk.data]);
  const conclusion = useMemo(() => statsConclusion(desk.data), [desk.data]);
  const loading = STATS_CHAPTERS.some(c => desk[c.id].state === "loading");

  const nav: NavChapter<StatsChapterId>[] = STATS_CHAPTERS.map(c => {
    const st = desk[c.id];
    return { id: c.id, title: c.title, short: readouts[c.id].short,
      state: st.state === "loading" ? "loading" : st.state === "failed" || !readouts[c.id].sentence ? "missing" : "ready" };
  });
  const meta = <><span className="num">截至 {day}</span><span className="ml-1">{weekdayOf(day)}</span><span className="feed-sep" aria-hidden="true">·</span>收盘口径</>;

  return (
    <div className="review-feed flow-feed stats-feed">
      <FlowHero kicker="统计结论" rule={STATS_HERO_RULE} meta={meta} line={conclusion.line} loading={loading} mood={conclusion.mood}
        sub="统计都是已经发生的市场现象，不是策略回测，也不构成买卖建议。" />
      <FeedBar<StatsChapterId> chapters={nav} core={statsCore(desk.data)} extra={actions} label="历史与统计目录" group="历史与统计"
        target={chapter === "weekly" ? null : chapter} onPick={onChapter}
        conclusion={conclusion.line ? <span className="num truncate">{conclusion.line}</span> : <span className="text-3">历史与统计 · {day}</span>} />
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
