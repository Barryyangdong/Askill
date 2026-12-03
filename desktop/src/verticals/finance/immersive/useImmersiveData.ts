/**
 * 沉浸式复盘的取数：和盘面页（pages/Shortline.tsx 的 ReviewWorkspace）同一套口径、同一批接口，
 * 所以走的是同一份缓存 —— 从盘面进来不会再取一遍。
 * 日期 / 时态来自全局交易日（usePageTradingDay，和地址 ?date=&mode= 双向同步）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { LOADING, badDayReason, loadBlocks, loadEmotion, type DayHead, type Panel } from "@/shortline/api";
import type { TodayPanels } from "@/shortline/TodayTab";
import type { EmotionResult } from "@/shortline/types";
import { usePageTradingDay } from "@/lib/tradingDay";

const ALL_LOADING: TodayPanels = { emotion: LOADING, facts: LOADING, themes: LOADING, firstboard: LOADING, cycle: LOADING, ladder: LOADING };

/** blocks = false：只要复盘日（题材以外的看板，如历史与统计），不取盘面那几块 */
export function useImmersiveDay({ blocks = true }: { blocks?: boolean } = {}) {
  const td = usePageTradingDay();
  // 跟着最新 → 不带日期（后端默认复盘日）；钉了某天 → 那天
  const date = td.pinned ? td.date : undefined;
  const live = td.mode === "intraday" && !date;

  const [head, setHead] = useState<DayHead | null>(null);
  const [defaultDay, setDefaultDay] = useState<string | null>(null);
  const [panels, setPanels] = useState<TodayPanels>(ALL_LOADING);
  const [headBusy, setHeadBusy] = useState(true);
  const [refreshNonce, setRefreshNonce] = useState(0);
  // 换日期 / 刷新时旧请求可能晚回来：只认最后一次
  const headSeq = useRef(0);
  const blockSeq = useRef(0);
  const refreshBlocks = useRef(false);

  const loadHead = useCallback(async (refresh: boolean) => {
    const my = ++headSeq.current;
    ++blockSeq.current;
    setHeadBusy(true);
    setPanels(ALL_LOADING);
    const r = await loadEmotion({ date, refresh });
    if (my !== headSeq.current) return;
    if (r.defaultDay) setDefaultDay(r.defaultDay);
    setPanels(p => ({ ...p, emotion: r.emotion as Panel<EmotionResult> }));
    setHead(r.head);
    setHeadBusy(false);
  }, [date]);
  useEffect(() => { void loadHead(false); return () => { ++headSeq.current; ++blockSeq.current; }; }, [loadHead]);

  const day = head?.day ?? null;
  const bad = date && defaultDay && date > defaultDay
    ? `所选日期晚于最近已收盘交易日 ${defaultDay}`
    : headBusy ? null : badDayReason(panels.emotion);
  const noDay = head && !headBusy && !bad && !day ? head.contextError ?? "没拿到复盘日" : null;
  const blocked = bad ?? noDay;

  useEffect(() => {
    if (!head || headBusy || !blocks) return;
    const refresh = refreshBlocks.current;
    refreshBlocks.current = false;
    if (blocked || !day) {
      const none = { state: "done", status: "missing", result: null, why: blocked ?? "没拿到复盘日", settled: null, cached: false, fetched_at: null } as const;
      setPanels(p => ({ ...p, facts: none, themes: none, firstboard: none, cycle: none, ladder: none }));
      return;
    }
    const my = ++blockSeq.current;
    const put = (got: Record<string, Panel<unknown>>) => { if (my === blockSeq.current) setPanels(p => ({ ...p, ...got } as TodayPanels)); };
    void loadBlocks("shortline_facts", ["facts"], day, refresh).then(put);
    void loadBlocks("shortline_themes", ["themes", "firstboard"], day, refresh).then(put);
    void loadBlocks("shortline_cycle", ["cycle"], day, refresh).then(put);
    void loadBlocks("shortline_ladder", ["ladder"], day, refresh).then(put);
    // head 换了才重取（blocked / day 都由 head 推出）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [head, headBusy]);

  const refresh = () => { refreshBlocks.current = true; void loadHead(true); setRefreshNonce(n => n + 1); };

  return {
    td, date, live, day, panels, headBusy, blocked, refreshNonce, refresh,
    /** 盘面那一屏的入参：钉了日子等后端确认过再取（非交易日不白取一遍） */
    marketReady: !date || Boolean(day),
    recentDay: live ? null : defaultDay ?? td.latest,
    mode: live ? "live" as const : "close" as const,
  };
}
export type ImmersiveDay = ReturnType<typeof useImmersiveDay>;
