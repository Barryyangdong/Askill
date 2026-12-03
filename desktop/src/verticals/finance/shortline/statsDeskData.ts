/**
 * 历史与统计的取数：四个后端视图（近 5 天 / 情绪历史 / 涨停样本 / 结构变化）。信息流和全屏看板共用，走同一份缓存（useView 里的 reviewCache）。
 * enabled = 哪几章要取：信息流滚到附近才取（情绪历史、涨停样本第一次要逐日拉数据，可能几十秒）；看板一进来四章都取。
 * 时间窗只有一个（近 10 / 20 / 30 / 60 个交易日）：情绪历史和涨停样本同一个窗口，记在本机；
 * 近 5 天固定 5 个交易日、结构变化固定「最近 10 天 vs 之前 20 天」，各自在章节规则里写明。
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { useAiPage } from "../../../core/ai/pageContext";
import { useShortlineView, type ViewState } from "./useView";
import type { StatsChapterId } from "./statsBoard";
import type { StatsData } from "./statsReadings";
import type { HistoryResult, SamplesResult, StructureResult, WeeklyResult } from "./viewTypes";
import { weeklySummary } from "./WeeklyTab";
import { historySummary } from "./HistoryTab";
import { samplesSummary } from "./SamplesTab";
import { structureSummary } from "./StructureTab";

export interface StatsDesk {
  day: string;
  weekly: ViewState<WeeklyResult>;
  history: ViewState<HistoryResult>;
  samples: ViewState<SamplesResult>;
  structure: ViewState<StructureResult>;
  reloadStructure: () => void;
  /** 情绪历史和涨停样本共用的时间窗（交易日数） */
  days: number; setDays: (n: number) => void;
  data: StatsData;
}

/** 情绪历史后端最多 60 天、涨停样本最少 10 天：两边都能取的几档 */
export const STATS_WINDOWS = [10, 20, 30, 60];
export const STATS_WINDOW_KEY = "askill:stats-window";
const DEFAULT_WINDOW = 30;

export function readStatsWindow(): number {
  try {
    const v = Number(localStorage.getItem(STATS_WINDOW_KEY));
    return STATS_WINDOWS.includes(v) ? v : DEFAULT_WINDOW;
  } catch { return DEFAULT_WINDOW; }
}

const doneOf = <T,>(st: ViewState<T>): T | null => (st.state === "done" ? st.data : null);

export function useStatsDesk({ day, refreshNonce, onBusy, enabled }: {
  day: string; refreshNonce: number; onBusy?: (busy: boolean) => void; enabled: Record<StatsChapterId, boolean>;
}): StatsDesk {
  const [days, setDaysState] = useState(readStatsWindow);
  const setDays = useCallback((n: number) => {
    setDaysState(n);
    try { localStorage.setItem(STATS_WINDOW_KEY, String(n)); } catch { /* 存不了就只管这一次 */ }
  }, []);
  // 四章各报各的忙：合起来才是页面「刷新」按钮转不转
  const busy = useRef<Record<string, boolean>>({});
  const report = useCallback((key: string) => (b: boolean) => {
    busy.current[key] = b;
    onBusy?.(Object.values(busy.current).some(Boolean));
  }, [onBusy]);
  const busyOf = useMemo(() => ({ weekly: report("weekly"), history: report("history"), samples: report("samples"), structure: report("structure") }), [report]);
  const [weekly] = useShortlineView<WeeklyResult>("shortline_weekly", enabled.weekly ? day : null, undefined, refreshNonce, busyOf.weekly);
  const [history] = useShortlineView<HistoryResult>("shortline_history", enabled.history ? day : null, days, refreshNonce, busyOf.history);
  const [samples] = useShortlineView<SamplesResult>("shortline_samples", enabled.samples ? day : null, days, refreshNonce, busyOf.samples);
  const [structure, reloadStructure] = useShortlineView<StructureResult>("shortline_structure", enabled.structure ? day : null, undefined, refreshNonce, busyOf.structure);
  const data: StatsData = useMemo(() => ({ weekly: doneOf(weekly), history: doneOf(history), samples: doneOf(samples), structure: doneOf(structure) }),
    [weekly, history, samples, structure]);
  return { day, weekly, history, samples, structure, reloadStructure, days, setDays, data };
}

/** 给 AI 的页面上下文：取到了哪几章就交哪几章（各章的摘要沿用原来四个分页的写法） */
export function useStatsAiPage(desk: StatsDesk): void {
  const { data, day, days } = desk;
  const parts = [
    data.weekly && weeklySummary(data.weekly),
    data.history && historySummary(data.history),
    data.samples && samplesSummary(data.samples),
    data.structure && structureSummary(data.structure),
  ].filter(Boolean) as string[];
  useAiPage(parts.length ? {
    key: `shortline:stats:${day}:${days}`,
    title: `历史与统计 ${day}`,
    context: parts.join("\n\n"),
    suggestions: ["复盘日的情绪在这段时间里算热还是冷，哪几项在两头", "哪种打法相对「全体涨停」基准真的多赚，样本够不够", "最近的涨停结构和之前比变了吗"],
  } : null);
}
