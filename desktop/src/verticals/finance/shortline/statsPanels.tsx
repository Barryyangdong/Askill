/**
 * 历史与统计：注册表里每个面板怎么画（信息流和看板共用同一份组件；看板格里组件的卡片底色、标题由格子收掉）。
 * 每章的取数状态（加载中 / 没取到 / 上一次的内容）由 ViewSlot 统一给，面板只管取到以后的样子。
 */
import type { ReactNode } from "react";
import { safeArray } from "./format";
import { GapsAndSource, ViewSlot, WindowPicker } from "./ViewBits";
import type { ViewState } from "./useView";
import type { StatsChapterId } from "./statsBoard";
import { STATS_WINDOWS, type StatsDesk } from "./statsDeskData";
import { WeeklyHeat, WeeklyLineage } from "./WeeklyTab";
import { DiffView, SeriesTable, StatsView } from "./HistoryTab";
import { HistoryTrends } from "./HistoryTrends";
import { SampleCaveat, SamplesExcluded, SamplesWindow, SealCurve, StrategyGrid } from "./SamplesTab";
import { DriftView, RegimeView, ShiftView, StructureVerdict } from "./StructureTab";
import type { HistoryResult, SamplesResult, SealBucket, StructureResult, WeeklyResult } from "./viewTypes";

const LABEL: Record<StatsChapterId, string> = { weekly: "近 5 天热度", history: "情绪历史", samples: "涨停样本", structure: "结构变化" };
const SLOW: Partial<Record<StatsChapterId, string>> = {
  history: "第一次取要逐日拉东财数据，可能要几十秒", samples: "第一次取要逐日拉东财数据，可能要几十秒",
};

export function chapterState(desk: StatsDesk, chapter: StatsChapterId): ViewState<unknown> {
  return desk[chapter] as ViewState<unknown>;
}

/** 一章的取数状态 + 取到以后的样子（看板的紧凑画法也走它，见 immersive/statsTiles.tsx） */
export function statsSlot<T>(desk: StatsDesk, chapter: StatsChapterId, render: (d: T) => ReactNode): ReactNode {
  return <ViewSlot st={desk[chapter] as ViewState<T>} label={LABEL[chapter]} slow={SLOW[chapter]}>{render}</ViewSlot>;
}

/** 面板 id → 画法 */
export const STATS_VIEWS: Record<string, (desk: StatsDesk) => ReactNode> = {
  heat: desk => statsSlot<WeeklyResult>(desk, "weekly", r => <WeeklyHeat r={r} />),
  lineage: desk => statsSlot<WeeklyResult>(desk, "weekly", r => <WeeklyLineage r={r} />),
  position: desk => statsSlot<HistoryResult>(desk, "history", r => <StatsView c={r.context} />),
  diff: desk => statsSlot<HistoryResult>(desk, "history", r => <DiffView d={r.diff} />),
  trends: desk => statsSlot<HistoryResult>(desk, "history", r => <HistoryTrends r={r} />),
  series: desk => statsSlot<HistoryResult>(desk, "history", r => <SeriesTable r={r} />),
  caveat: desk => <SampleCaveat text={desk.data.samples?.sample_caveat} />,
  seal: desk => statsSlot<SamplesResult>(desk, "samples", r => r.available
    ? <div className="space-y-2"><SamplesWindow r={r} /><SealCurve curve={safeArray<SealBucket>(r.seal_curve)} /></div>
    : <div className="panel p-4 text-body text-2">这个窗口统计不了：{r.reason || "原因不明"}</div>),
  strategies: desk => statsSlot<SamplesResult>(desk, "samples", r => r.available
    ? <div className="space-y-2"><StrategyGrid r={r} /><SamplesExcluded r={r} /></div>
    : <SamplesExcluded r={r} />),
  verdict: desk => statsSlot<StructureResult>(desk, "structure", r => <StructureVerdict r={r} />),
  shift: desk => statsSlot<StructureResult>(desk, "structure", r => <ShiftView r={r} />),
  drift: desk => statsSlot<StructureResult>(desk, "structure", r => <DriftView r={r} />),
  regime: desk => statsSlot<StructureResult>(desk, "structure", r => <RegimeView r={r} onChanged={desk.reloadStructure} />),
};

/** 每章最后的缺口与来源（看板里挂在这一章用到这个窗口的那一格底部） */
export function ChapterGaps({ desk, chapter }: { desk: StatsDesk; chapter: StatsChapterId }) {
  const r = desk.data[chapter];
  if (!r) return null;
  return <GapsAndSource gaps={safeArray<string>(r.gaps)} source={r.source} />;
}
/**
 * 看板里放缺口与来源的那一格（每章一格）。结构变化的缺口说的是「窗口里哪几天不算在内」，挂在用这个窗口算的「市场结构有没有移位」上；
 * 原来挂在这一章最后一格「制度事件」底下，看着像制度事件没取到，而制度事件是自己登记的、不取数。
 */
export const GAPS_TILE: Record<string, StatsChapterId> = { lineage: "weekly", series: "history", strategies: "samples", shift: "structure" };

/** 章节头右侧的窗口选择（情绪历史、涨停样本）：两章同一个时间窗，换哪边两章一起换 */
export function ChapterTools({ desk, chapter }: { desk: StatsDesk; chapter: StatsChapterId }) {
  if (chapter !== "history" && chapter !== "samples") return null;
  return <WindowPicker value={desk.days} options={STATS_WINDOWS} onChange={desk.setDays} label="统计看多少个交易日（情绪历史和涨停样本共用）" />;
}

/** 明细折起来时的一行摘要 */
export function foldSummaryOf(id: string, desk: StatsDesk): string {
  if (id === "series") {
    const rows = safeArray<{ status: string }>(desk.data.history?.series);
    return rows.length ? `取到 ${rows.filter(r => r.status !== "missing").length}/${rows.length} 天` : "";
  }
  return "";
}
