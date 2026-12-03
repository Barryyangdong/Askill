/**
 * 历史与统计的取数：四个后端视图（近 5 天 / 情绪历史 / 涨停样本 / 结构变化）。信息流和全屏看板共用，走同一份缓存（useView 里的 reviewCache）。
 * enabled = 哪几章要取：信息流滚到附近才取（情绪历史、涨停样本第一次要逐日拉数据，可能几十秒）；看板一进来四章都取。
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
  historyDays: number; setHistoryDays: (n: number) => void;
  sampleDays: number; setSampleDays: (n: number) => void;
  data: StatsData;
}

const doneOf = <T,>(st: ViewState<T>): T | null => (st.state === "done" ? st.data : null);

export function useStatsDesk({ day, refreshNonce, onBusy, enabled }: {
  day: string; refreshNonce: number; onBusy?: (busy: boolean) => void; enabled: Record<StatsChapterId, boolean>;
}): StatsDesk {
  const [historyDays, setHistoryDays] = useState(30);
  const [sampleDays, setSampleDays] = useState(30);
  // 四章各报各的忙：合起来才是页面「刷新」按钮转不转
  const busy = useRef<Record<string, boolean>>({});
  const report = useCallback((key: string) => (b: boolean) => {
    busy.current[key] = b;
    onBusy?.(Object.values(busy.current).some(Boolean));
  }, [onBusy]);
  const busyOf = useMemo(() => ({ weekly: report("weekly"), history: report("history"), samples: report("samples"), structure: report("structure") }), [report]);
  const [weekly] = useShortlineView<WeeklyResult>("shortline_weekly", enabled.weekly ? day : null, undefined, refreshNonce, busyOf.weekly);
  const [history] = useShortlineView<HistoryResult>("shortline_history", enabled.history ? day : null, historyDays, refreshNonce, busyOf.history);
  const [samples] = useShortlineView<SamplesResult>("shortline_samples", enabled.samples ? day : null, sampleDays, refreshNonce, busyOf.samples);
  const [structure, reloadStructure] = useShortlineView<StructureResult>("shortline_structure", enabled.structure ? day : null, undefined, refreshNonce, busyOf.structure);
  const data: StatsData = useMemo(() => ({ weekly: doneOf(weekly), history: doneOf(history), samples: doneOf(samples), structure: doneOf(structure) }),
    [weekly, history, samples, structure]);
  return { day, weekly, history, samples, structure, reloadStructure, historyDays, setHistoryDays, sampleDays, setSampleDays, data };
}

/** 给 AI 的页面上下文：取到了哪几章就交哪几章（各章的摘要沿用原来四个分页的写法） */
export function useStatsAiPage(desk: StatsDesk): void {
  const { data, day, historyDays, sampleDays } = desk;
  const parts = [
    data.weekly && weeklySummary(data.weekly),
    data.history && historySummary(data.history),
    data.samples && samplesSummary(data.samples),
    data.structure && structureSummary(data.structure),
  ].filter(Boolean) as string[];
  useAiPage(parts.length ? {
    key: `shortline:stats:${day}:${historyDays}:${sampleDays}`,
    title: `历史与统计 ${day}`,
    context: parts.join("\n\n"),
    suggestions: ["复盘日的情绪在近一个月里算热还是冷，哪几项在两头", "哪种打法相对「全体涨停」基准真的多赚，样本够不够", "最近的涨停结构和之前比变了吗"],
  } : null);
}
