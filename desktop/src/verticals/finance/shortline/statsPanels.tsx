/**
 * 历史与统计：注册表里每个面板怎么画（信息流和看板共用同一份组件；看板格里组件的卡片底色、标题由格子收掉）。
 * 每章的取数状态（加载中 / 没取到 / 上一次的内容）由 ViewSlot 统一给，面板只管取到以后的样子。
 */
import type { ReactNode } from "react";
import { safeArray } from "./format";
import { GapsAndSource, ViewSlot, WindowPicker } from "./ViewBits";
import type { ViewState } from "./useView";
import type { StatsChapterId } from "./statsBoard";
import type { StatsDesk } from "./statsDeskData";
import { WeeklyHeat, WeeklyLineage } from "./WeeklyTab";
import { DiffView, HISTORY_WINDOWS, SeriesTable, StatsView } from "./HistoryTab";
import { HistoryTrends } from "./HistoryTrends";
import { SAMPLE_WINDOWS, SampleCaveat, SamplesExcluded, SamplesWindow, SealCurve, StrategyGrid } from "./SamplesTab";
import { DriftView, RegimeView, ShiftView, StructureVerdict } from "./StructureTab";
import type { HistoryResult, SamplesResult, SealBucket, StructureResult, WeeklyResult } from "./viewTypes";

const LABEL: Record<StatsChapterId, string> = { weekly: "近 5 天热度", history: "情绪历史", samples: "涨停样本", structure: "结构变化" };
const SLOW: Partial<Record<StatsChapterId, string>> = {
  history: "第一次取要逐日拉东财数据,可能要几十秒", samples: "第一次取要逐日拉东财数据,可能要几十秒",
};

export function chapterState(desk: StatsDesk, chapter: StatsChapterId): ViewState<unknown> {
  return desk[chapter] as ViewState<unknown>;
}

function slot<T>(desk: StatsDesk, chapter: StatsChapterId, render: (d: T) => ReactNode): ReactNode {
  return <ViewSlot st={desk[chapter] as ViewState<T>} label={LABEL[chapter]} slow={SLOW[chapter]}>{render}</ViewSlot>;
}

/** 面板 id → 画法 */
export const STATS_VIEWS: Record<string, (desk: StatsDesk) => ReactNode> = {
  heat: desk => slot<WeeklyResult>(desk, "weekly", r => <WeeklyHeat r={r} />),
  lineage: desk => slot<WeeklyResult>(desk, "weekly", r => <WeeklyLineage r={r} />),
  position: desk => slot<HistoryResult>(desk, "history", r => <StatsView c={r.context} />),
  diff: desk => slot<HistoryResult>(desk, "history", r => <DiffView d={r.diff} />),
  trends: desk => slot<HistoryResult>(desk, "history", r => <HistoryTrends r={r} />),
  series: desk => slot<HistoryResult>(desk, "history", r => <SeriesTable r={r} />),
  caveat: desk => <SampleCaveat text={desk.data.samples?.sample_caveat} />,
  seal: desk => slot<SamplesResult>(desk, "samples", r => r.available
    ? <div className="space-y-2"><SamplesWindow r={r} /><SealCurve curve={safeArray<SealBucket>(r.seal_curve)} /></div>
    : <div className="panel p-4 text-body text-2">这个窗口统计不了:{r.reason || "原因不明"}</div>),
  strategies: desk => slot<SamplesResult>(desk, "samples", r => r.available
    ? <div className="space-y-2"><StrategyGrid r={r} /><SamplesExcluded r={r} /></div>
    : <SamplesExcluded r={r} />),
  verdict: desk => slot<StructureResult>(desk, "structure", r => <StructureVerdict r={r} />),
  shift: desk => slot<StructureResult>(desk, "structure", r => <ShiftView r={r} />),
  drift: desk => slot<StructureResult>(desk, "structure", r => <DriftView r={r} />),
  regime: desk => slot<StructureResult>(desk, "structure", r => <RegimeView r={r} onChanged={desk.reloadStructure} />),
};

/** 每章最后的缺口与来源（看板里放在这一章最后一个面板的底部） */
export function ChapterGaps({ desk, chapter }: { desk: StatsDesk; chapter: StatsChapterId }) {
  const r = desk.data[chapter];
  if (!r) return null;
  return <GapsAndSource gaps={safeArray<string>(r.gaps)} source={r.source} />;
}
/** 看板里放缺口与来源的那一格（每章一格） */
export const GAPS_TILE: Record<string, StatsChapterId> = { lineage: "weekly", series: "history", strategies: "samples", regime: "structure" };

/** 章节头右侧的窗口选择（情绪历史、涨停样本） */
export function ChapterTools({ desk, chapter }: { desk: StatsDesk; chapter: StatsChapterId }) {
  if (chapter === "history") return <WindowPicker value={desk.historyDays} options={HISTORY_WINDOWS} onChange={desk.setHistoryDays} label="情绪历史看多少个交易日" />;
  if (chapter === "samples") return <WindowPicker value={desk.sampleDays} options={SAMPLE_WINDOWS} onChange={desk.setSampleDays} label="涨停样本看多少个交易日" />;
  return null;
}

/** 明细折起来时的一行摘要 */
export function foldSummaryOf(id: string, desk: StatsDesk): string {
  if (id === "series") {
    const rows = safeArray<{ status: string }>(desk.data.history?.series);
    return rows.length ? `取到 ${rows.filter(r => r.status !== "missing").length}/${rows.length} 天` : "";
  }
  return "";
}
