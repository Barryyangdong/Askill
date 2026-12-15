/**
 * 盯盘 · 题材那一组读数的取数：题材榜、资金流、题材天梯、龙头、风向标、开仓读数、竞价榜（视图 shortline_watch_themes），
 * 选中题材 / 个股的成分股与分时日 K（同一视图的 detail 动作），一批个股的市值与所属题材（stocks 动作），
 * 持仓管理读数（shortline_watch_positions，只在本机），自选题材（shortline_watch_picks）。
 * 多久再问听后端的 poll_ms；页面切走时停。后端各块按自己的间隔取数，这里问得再勤也不会多打源站。
 * 题材读数的轮询见 taggedPoll.ts：常备着时 GET 带指纹，没变回 304 沿用上一份。
 */
import { useEffect, useMemo } from "react";
import { PUSHED_FALLBACK_MS, subscribeView, usePushed } from "@/lib/viewStream";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { ApiError, callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { lastSeen } from "@/lib/query/lastSeen";
import { storageGet, storageSet } from "@/lib/storage";
import { cleanReason } from "../api";
import { taggedPoll } from "./taggedPoll";
import type { FlowSource, PicksView, PositionsView, StockDetail, StocksView, ThemeDetail, ThemePick, ThemesPart, WatchThemesView } from "../watchTypes";

const THEMES_PATH = "/view/shortline_watch_themes";
const why = (e: unknown) => cleanReason(e instanceof Error ? e.message : String(e)) || "原因不明";
const post = <T,>(path: string, body: unknown, signal?: AbortSignal) => callBackend<T>(path, { method: "POST", signal, body: JSON.stringify(body) });

export interface WatchThemes { view: WatchThemesView | null; error: string | null }
export const NO_THEMES: WatchThemes = { view: null, error: null };
export const ALL_PARTS: ThemesPart[] = ["themes", "flow", "ladder", "dragon", "vane", "gate", "auction"];
export const pollThemes = taggedPoll<WatchThemesView>("shortline_watch_themes");

// ---------------------------------------------------------------- 资金流数据源（记在本机浏览器，所有资金流面板共用）

const FLOW_SOURCE_KEY = "Askill-watch-flow-source";
/** 默认按候补顺序（腾讯 → 东财）自动取；手动选过某个源的沿用 */
export const parseFlowSource = (raw: string | null | undefined): FlowSource => (raw === "tencent" || raw === "eastmoney" || raw === "sina" ? raw : "auto");
export const useFlowSource = create<{ source: FlowSource; set: (s: FlowSource) => void }>(set => ({
  source: parseFlowSource(storageGet(FLOW_SOURCE_KEY)),
  set: source => { storageSet(FLOW_SOURCE_KEY, source); set({ source }); },
}));

/**
 * 题材读数的轮询。parts = 屏上面板用到的那几块（少算少传）；allThemes = 全部题材面板在屏上时把二级题材全给（默认只给最热的 300 个）。
 * parts 为空就不问。和盘中面板一样：有变更推送时马上取、轮询放慢成兜底；打开时先摆出浏览器记住的上一次。
 */
export function useWatchThemes(enabled: boolean, parts: readonly ThemesPart[], allThemes = false): WatchThemes {
  const source = useFlowSource(s => s.source);
  const list = ALL_PARTS.filter(p => parts.includes(p));
  const queryKey = queryKeys.market.watch("themes", list.join(","), source, allThemes);
  // 上一次看到的这几块：打开时先摆出来（lastSeen.ts）
  const remembered = useMemo(() => lastSeen<WatchThemesView>(queryKey), [list.join(","), source, allThemes]); // eslint-disable-line react-hooks/exhaustive-deps
  // 后台算好新的一轮时后端推通知，马上取；有推送时轮询只当兜底（viewStream.ts）
  const pushedNow = usePushed("shortline_watch_themes");
  const on = enabled && list.length > 0;
  const read = useQuery({
    queryKey,
    enabled: on,
    queryFn: async ({ signal }) => {
      const query = { parts: list.join(","), flow_source: source, ...(allThemes ? { themes_limit: "0" } : {}) };
      const v = await pollThemes(`${query.parts}|${source}|${allThemes ? 0 : ""}`, query, { action: "poll", parts: list, flow_source: source, ...(allThemes ? { themes_limit: 0 } : {}) }, signal);
      remembered.save(v);
      return v;
    },
    ...remembered.initial(),
    staleTime: 0, retry: false, placeholderData: keepPreviousData,
    refetchOnWindowFocus: true, refetchIntervalInBackground: false,
    refetchInterval: query => (query.state.status === "error" ? 30_000 : pushedNow ? PUSHED_FALLBACK_MS : Math.max(2_000, query.state.data?.poll_ms ?? 15_000)),
  });
  const { refetch } = read;
  useEffect(() => (on ? subscribeView("shortline_watch_themes", () => { void refetch({ cancelRefetch: false }); }) : undefined), [on, refetch]);
  const view = read.data ?? null, error = read.isError ? why(read.error) : null;
  return useMemo(() => ({ view, error }), [view, error]);
}

export interface DetailRead<T> { data: T | null; error: string | null; loading: boolean }
/** 选中的题材或个股：成分股、分时、日 K、逐分钟主力净流入。一次请求约 1 秒；交易时段 30 秒重取 */
type ReplayClock = { date: string | null; clock: string } | null;
export function useWatchDetail(kind: "theme" | "stock", code: string | null | undefined, enabled = true, live = true, replay: ReplayClock = null): DetailRead<ThemeDetail | StockDetail> {
  const archived = !live && kind === "theme";
  const query = archived && replay?.date && code ? new URLSearchParams({ date: replay.date, time: replay.clock, from: "09:15", topic: code }).toString() : "";
  const read = useQuery({
    queryKey: archived ? queryKeys.market.watch("archived-detail", query) : queryKeys.market.watch("detail", kind, code ?? ""),
    enabled: enabled && Boolean(code) && (!archived || !!query),
    queryFn: ({ signal }) => archived
      ? callBackend<ThemeDetail>("/view/shortline_watch_trace?" + query, { signal })
      : post<ThemeDetail | StockDetail>(THEMES_PATH, { action: "detail", kind, code }, signal),
    // 服务刚好在重启的那几秒会失败：马上再试两次，还不行就每 10 秒试一次，不让「没取到」挂一分钟
    staleTime: 20_000, retry: 2, retryDelay: 1_500, placeholderData: keepPreviousData,
    refetchOnWindowFocus: false, refetchIntervalInBackground: false,
    refetchInterval: query => (query.state.status === "error" ? 10_000 : live ? 30_000 : false),
  });
  // 换了代码、上一份还在占位时不拿它冒充
  const data = !read.isPlaceholderData && read.data && read.data.code === code ? read.data : null;
  return { data, error: read.isError ? why(read.error) : null, loading: read.isFetching && !data };
}
export const useThemeDetail = (code: string | null | undefined, enabled = true, live = true, replay: ReplayClock = null) => useWatchDetail("theme", code, enabled, live, replay) as DetailRead<ThemeDetail>;
export const useStockDetail = (code: string | null | undefined, enabled = true, live = true) => useWatchDetail("stock", code, enabled, live) as DetailRead<StockDetail>;

/** 一批个股的市值和所属题材（自选股面板）。只传代码，不带股数、成本 */
export function useWatchStocks(codes: readonly string[], enabled = true): DetailRead<StocksView> {
  const list = [...new Set(codes.filter(c => /^\d{6}$/.test(c)))].sort().slice(0, 200);
  const read = useQuery({
    queryKey: queryKeys.market.watch("stocks", list.join(",")),
    enabled: enabled && list.length > 0,
    queryFn: ({ signal }) => post<StocksView>(THEMES_PATH, { action: "stocks", codes: list }, signal),
    staleTime: 0, retry: 2, retryDelay: 1_500, placeholderData: keepPreviousData,
    refetchOnWindowFocus: true, refetchIntervalInBackground: false,
    refetchInterval: query => (query.state.status === "error" ? 10_000 : 15_000),
  });
  return { data: read.data ?? null, error: read.isError ? why(read.error) : null, loading: read.isFetching && !read.data };
}

// ---------------------------------------------------------------- 持仓管理（只在本机）

export interface WatchPositions { view: PositionsView | null; error: string | null }
export const NO_POSITIONS: WatchPositions = { view: null, error: null };
/**
 * 持仓管理读数。只在本机计算和显示：这份结果不登记进任何给 AI 的页面上下文（AGENTS.md 6.2）。
 * 轮询它还有一个作用：后端只有在这个视图被问到时才会产生「持仓状态变化」事件（语音盯盘的持仓那一类靠它）。
 */
export function useWatchPositions(enabled: boolean): WatchPositions {
  const read = useQuery({
    queryKey: queryKeys.market.watch("positions"),
    enabled,
    queryFn: ({ signal }) => post<PositionsView>("/view/shortline_watch_positions", { action: "poll" }, signal),
    staleTime: 0, retry: false,
    refetchOnWindowFocus: true, refetchIntervalInBackground: false,
    refetchInterval: query => (query.state.status === "error" ? 30_000 : 15_000),
  });
  const view = read.data ?? null, error = read.isError ? why(read.error) : null;
  return useMemo(() => ({ view, error }), [view, error]);
}

// ---------------------------------------------------------------- 自选题材（存服务端，自选题材、题材全览两个面板共用）

const PICKS_PATH = "/view/shortline_watch_picks";
export const PICKS_MAX = 40;
interface PicksStore {
  themes: ThemePick[];
  version: number;
  loaded: boolean;
  error: string | null;
  hydrate: () => void;
  reload: () => Promise<void>;
  toggle: (pick: ThemePick) => void;
  remove: (code: string) => void;
  move: (code: string, dir: -1 | 1) => void;
}
let picksAsked = false;
export const useThemePicks = create<PicksStore>((set, get) => {
  const apply = (v: PicksView) => set({ themes: v.themes, version: v.version, loaded: true, error: null });
  const save = (themes: ThemePick[]) => {
    const before = get().themes;
    set({ themes, error: null });
    void post<PicksView>(PICKS_PATH, { action: "save", themes, version: get().version }).then(apply, async e => {
      if (e instanceof ApiError && e.code === "conflict") {
        // 别处改过：读回最新的，把这一次的改动再做一遍
        try {
          const cur = await callBackend<PicksView>(PICKS_PATH);
          apply(await post<PicksView>(PICKS_PATH, { action: "save", themes, version: cur.version }));
          return;
        } catch (again) { e = again; }
      }
      set({ themes: before, error: `自选题材没存上：${why(e)}` });
    });
  };
  return {
    themes: [], version: 0, loaded: false, error: null,
    hydrate: () => { if (picksAsked) return; picksAsked = true; void get().reload(); },
    reload: () => callBackend<PicksView>(PICKS_PATH).then(apply, e => set({ loaded: true, error: `自选题材没取到：${why(e)}` })),
    toggle: pick => {
      const { themes } = get();
      if (themes.some(t => t.code === pick.code)) save(themes.filter(t => t.code !== pick.code));
      else if (themes.length >= PICKS_MAX) set({ error: `自选题材最多 ${PICKS_MAX} 个，先去掉几个。` });
      else save([...themes, { code: pick.code, name: pick.name }]);
    },
    remove: code => save(get().themes.filter(t => t.code !== code)),
    move: (code, dir) => {
      const list = [...get().themes];
      const i = list.findIndex(t => t.code === code), j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j]!, list[i]!];
      save(list);
    },
  };
});
