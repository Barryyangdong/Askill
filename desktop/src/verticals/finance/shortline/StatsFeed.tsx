/**
 * 历史与统计的信息流（非全屏模式）：近 5 天 → 情绪历史 → 涨停样本 → 结构变化，一条上下滚动的信息流。
 * ┌ 页头：统计结论一句话（程序按规则拼，规则在 ⓘ 里）
 * ├ 吸顶条：章节导航（滚动联动，标明缺口与旧数据）+ 统计截止日、共享窗口、核心读数
 * └ 每章：一句话读数 + 关键读数，然后是面板（明细表默认折成一行）
 * 地址仍是 /shortline/weekly|history|samples|structure：打开时直接滚到那一章（history 是这一页的入口，停在页顶），点目录换章也写回地址。
 * 四章进页就同时取；面板清单来自 statsBoard.ts，和全屏看板同一份。
 */
import { Fragment, useMemo, useState, type ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { reviewDayGuess, useTradingDayStore } from "@/lib/tradingDay";
import { shortlineViewQuery } from "./useView";
import { FeedBar, type NavChapter } from "../review/feed/FeedBar";
import { FlowChapter, FlowHero, FlowPanel } from "../review/feed/Flow";
import { STATS_CHAPTERS, STATS_PANELS, statsPanelMeta, statsPanelsOf, type StatsChapterId, type StatsPanelMeta } from "./statsBoard";
import type { FeedLayout } from "./customize/feedLayout";
import { STATS_HERO_RULE, STATS_RULES, statsConclusion, statsCore, statsReadouts } from "./statsReadings";
import { readStatsWindow, useStatsAiPage, useStatsDesk, type StatsDesk } from "./statsDeskData";
import { ChapterGaps, ChapterTools, STATS_VIEWS, foldSummaryOf } from "./statsPanels";
import { weekdayOf } from "./ReviewBoard";

/** 四章进页就同时取（不再等滚到附近）：后台有复盘数据仓备着，往日的统计秒回；没备齐的各章自己标「正在取」 */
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

interface StatsGroup {
  id: string;
  chapter: StatsChapterId;
  title: string;
  panels: StatsPanelMeta[];
}

/** 只合并相邻的同章面板。首段沿用旧链接，后续段用首个面板区分，目录和键盘都按屏幕顺序走。 */
function groupPanels(panels: StatsPanelMeta[]): StatsGroup[] {
  const groups: StatsGroup[] = [];
  for (const panel of panels) {
    const chapter = panel.chapter;
    const last = groups.at(-1);
    if (last?.chapter === chapter) { last.panels.push(panel); continue; }
    const title = STATS_CHAPTERS.find(c => c.id === chapter)!.title;
    const part = groups.filter(g => g.chapter === chapter).length + 1;
    groups.push({
      id: part === 1 ? chapter : `${chapter}-${panel.id}`, chapter, panels: [panel],
      title: part === 1 ? title : `${title} · ${part}`,
    });
  }
  return groups;
}

/** 一章的面板：相邻的 half 两两并排，其余整行；明细（priority 3）折成一行 */
function ChapterPanels({ desk, panels, wide }: { desk: StatsDesk; panels: StatsPanelMeta[]; wide?: string[] }) {
  const rows: StatsPanelMeta[][] = [];
  const half = (p: StatsPanelMeta) => p.place === "half" && !wide?.includes(p.id);
  for (const p of panels) {
    const last = rows[rows.length - 1];
    if (half(p) && last?.length === 1 && half(last[0]!)) last.push(p);
    else rows.push([p]);
  }
  const panel = (p: StatsPanelMeta) => <FlowPanel key={p.id} id={`stats:${p.id}`} title={p.title} priority={p.priority} summary={foldSummaryOf(p.id, desk)}>{STATS_VIEWS[p.id]!(desk)}</FlowPanel>;
  return <>{rows.map((row, i) => row.length === 2 ? <div key={i} className="flow-cols">{row.map(panel)}</div> : <Fragment key={i}>{panel(row[0]!)}</Fragment>)}</>;
}

export function StatsFeed({ day, chapter, onChapter, actions, panelLayout }: {
  day: string;
  panelLayout?: FeedLayout;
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

  const visible = useMemo(() => {
    const panels = [...new Set(panelLayout?.order)].flatMap(id => statsPanelMeta(id) ?? []);
    return panels.length ? panels : STATS_PANELS;
  }, [panelLayout?.order]);
  const [peek, setPeek] = useState<StatsChapterId | null>(null);
  const hidden = !visible.some(p => p.chapter === chapter);
  const preview = hidden && peek === chapter;
  const groups = groupPanels(preview ? [...statsPanelsOf(chapter), ...visible] : visible);
  // /shortline/history 就是「历史与统计」这一页的入口地址：打开停在页顶（分页入口、标题、结论都在），只有点目录里的「情绪历史」才滚过去。
  // 同一章拆成多段时，路由只有章名。记住用户点的具体一段，避免地址更新又把页面拉回首段。
  const [picked, setPicked] = useState<string | null>(null);
  const target = groups.some(g => g.chapter === chapter && g.id === picked) ? picked
    : chapter === "weekly" || chapter === "history" || hidden ? null : chapter;
  const nav: NavChapter<string>[] = groups.map(c => {
    const st = desk[c.chapter];
    const gaps = st.state === "done" ? st.data.gaps?.length : 0;
    const short = st.state === "loading" ? "读取中" : st.state === "failed" ? "未取到"
      : st.stale ? "上次读数" : gaps ? gaps + " 条缺口" : readouts[c.chapter].sentence ? "" : "暂无统计";
    return { id: c.id, title: c.title, short,
      state: st.state === "loading" ? "loading" : st.state === "failed" || !readouts[c.chapter].sentence ? "missing" : "ready" };
  });
  const meta = <><span className="num">截至 {day}</span><span className="ml-1">{weekdayOf(day)}</span><span className="feed-sep" aria-hidden="true">·</span>收盘口径</>;

  return (
    <div className="review-feed flow-feed stats-feed">
      {panelLayout?.overview !== false && <FlowHero kicker="统计结论" rule={STATS_HERO_RULE} meta={meta} line={conclusion.line} loading={loading} mood={conclusion.mood}
        sub="统计都是已经发生的市场现象，不是策略回测，也不构成买卖建议。" />}
      {hidden && <div role="status" className="flex items-center gap-2 px-3 py-2 text-caption text-2">
        「{STATS_CHAPTERS.find(c => c.id === chapter)!.title}」{preview ? "仅本次显示" : "已在当前布局中隐藏"}
        <button type="button" className="font-medium text-accent hover:underline" aria-expanded={preview}
          onClick={() => setPeek(preview ? null : chapter)}>{preview ? "收起" : "临时查看"}</button>
      </div>}
      <FeedBar<string> chapters={nav} core={statsCore(desk.data)} extra={actions} label="历史与统计目录" group="历史与统计"
        target={target} onPick={id => { setPicked(id); onChapter?.(groups.find(g => g.id === id)!.chapter); }}
        conclusion={<span className="num truncate">截至 {day} · 收盘口径<span className="ml-3 text-caption font-normal text-3">情绪与涨停样本 · 近 {desk.days} 个交易日</span></span>} />
      {groups.map((c, i) => (
        <FlowChapter key={c.id} id={c.id} index={i} title={c.title} readout={readouts[c.chapter]} rule={STATS_RULES[c.chapter]}
          pending={desk[c.chapter].state === "loading"} tools={c.id === c.chapter && (c.chapter === "history" || c.chapter === "samples") ? <ChapterTools desk={desk} chapter={c.chapter} /> : undefined}>
          <ChapterPanels desk={desk} panels={c.panels} wide={panelLayout?.wide} />
          {c.id === c.chapter && <ChapterGaps desk={desk} chapter={c.chapter} />}
        </FlowChapter>
      ))}
    </div>
  );
}
