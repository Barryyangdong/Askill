/**
 * 盯盘 · 题材那一组读数的取数：题材榜、资金流、题材天梯、龙头、风向标、开仓读数、竞价榜（视图 shortline_watch_themes），
 * 选中题材的成分股与分时日 K（同一视图的 details 动作，几格合成一次，见 detailLoad.ts），一批个股的市值与所属题材（stocks 动作），
 * 持仓管理读数（shortline_watch_positions，只在本机），自选题材（shortline_watch_picks）。
 * 多久再问听后端的 poll_ms；页面切走时停。后端各块按自己的间隔取数，这里问得再勤也不会多打源站。
 * 题材读数的轮询见 taggedPoll.ts：常备着时 GET 带指纹，没变回 304 沿用上一份。
 */
import { useEffect, useMemo } from "react";
import { PUSHED_FALLBACK_MS, subscribeView, usePushed } from "@/lib/viewStream";
import { hashKey, keepPreviousData, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { create } from "zustand";
import { beijingText } from "../../../../core/lib/beijingTime.ts";
import { ApiError, callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { lastSeen, type LastSeen } from "@/lib/query/lastSeen";
import { mayFetchNow, pollEvery, refetchOnPush } from "@/lib/query/pollRules";
import { storageGet, storageSet } from "@/lib/storage";
import { cleanReason } from "../api";
import { taggedPoll } from "./taggedPoll";
import { DETAIL_EVERY_MS, detailDelay, detailLoader, PUSH_MIN_AGE_MS, type DetailsReply } from "./detailLoad";
import type { FlowSource, PicksView, PositionsView, StocksView, ThemeDetail, ThemePick, ThemesPart, WatchThemesView } from "../watchTypes";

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
    refetchInterval: pollEvery<WatchThemesView>(query => (pushedNow ? PUSHED_FALLBACK_MS : Math.max(2_000, query.state.data?.poll_ms ?? 15_000))),
  });
  const client = useQueryClient(), hash = hashKey(queryKey);
  useEffect(() => (on ? subscribeView("shortline_watch_themes", () => refetchOnPush(client, queryKey)) : undefined), [on, client, hash]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = read.data ?? null, error = read.isError ? why(read.error) : null;
  return useMemo(() => ({ view, error }), [view, error]);
}

export interface DetailRead<T> { data: T | null; error: string | null; loading: boolean;
  /** 摆着的是上一次的：正在更新、或没更新上（写明几点的）；平常是 null */
  note: string | null }
type ReplayClock = { date: string | null; clock: string } | null;

/** 连着回「正在取」的次数（按查询键） */
const pendings = new Map<string, number>();
/** 跑一次取数，记下回的是不是「正在取」 */
async function counted<T>(key: QueryKey, run: () => Promise<T>): Promise<T> {
  const hash = hashKey(key);
  try {
    const v = await run();
    if ((v as { updating?: unknown }).updating === true) pendings.set(hash, (pendings.get(hash) ?? 0) + 1); else pendings.delete(hash);
    return v;
  } catch (e) { pendings.delete(hash); throw e; }
}
const delayOf = (every: number) => pollEvery<unknown>((q) => detailDelay(q.state, pendings.get(q.queryHash) ?? 0, every));

const loadDetail = detailLoader((body, signal) => post<DetailsReply>(THEMES_PATH, body, signal));
const seenDetails = new Map<string, LastSeen<ThemeDetail>>();
/** 浏览器记住的上一次（只认当天）：打开先摆出来，再换新 */
function seenDetail(key: QueryKey): LastSeen<ThemeDetail> {
  const id = hashKey(key);
  let s = seenDetails.get(id);
  if (!s) { s = lastSeen<ThemeDetail & { date?: string | null }>(key, ({ updating: _u, ...rest }) => rest); seenDetails.set(id, s); }
  return s;
}

/** 摆着的是不是上一次的：超过两拍没换就写明 */
export function detailNote(o: { updatedAt: number; failed: boolean; fetching: boolean; updating: boolean }, now = Date.now()): string | null {
  const at = beijingText(o.updatedAt, "time");
  if (o.failed) return `没更新上，先看 ${at} 的`;
  if (now - o.updatedAt > 2 * PUSHED_FALLBACK_MS && o.fetching) return `更新中，先看 ${at} 的`;
  return o.updating ? "更新中" : null;
}

function useDetail(charts: boolean, code: string | null | undefined, enabled: boolean, live: boolean, replay: ReplayClock): DetailRead<ThemeDetail> {
  const archived = !live;
  const query = archived && replay?.date && code ? new URLSearchParams({ date: replay.date, time: replay.clock, from: "09:15", topic: code }).toString() : "";
  const queryKey = archived ? queryKeys.market.watch("archived-detail", query) : queryKeys.market.watch(charts ? "detail-charts" : "detail", "theme", code ?? "");
  const on = enabled && Boolean(code) && (!archived || !!query);
  const polling = on && !archived;
  const pushedNow = usePushed("shortline_watch_themes");
  const read = useQuery({
    queryKey,
    enabled: on,
    queryFn: ({ signal }) => (archived ? callBackend<ThemeDetail>("/view/shortline_watch_trace?" + query, { signal })
      : counted(queryKey, () => loadDetail(code!, charts, signal)).then(v => { if (v.members || v.minute || v.kline) seenDetail(queryKey).save(v); return v; })),
    ...(polling ? seenDetail(queryKey).initial() : {}),
    // 重试、退避、被拒了停，都走全站那一套（query/client.ts、query/pollRules.ts）
    staleTime: PUSH_MIN_AGE_MS, placeholderData: keepPreviousData,
    refetchOnWindowFocus: false, refetchIntervalInBackground: false,
    refetchInterval: archived ? false : delayOf(pushedNow ? PUSHED_FALLBACK_MS : DETAIL_EVERY_MS),
  });
  const { refetch } = read;
  const client = useQueryClient(), hash = hashKey(queryKey);
  // 后台算好新的一轮时推通知：手上的够旧了才取。同一刻收到的各格合成一次请求
  useEffect(() => (polling ? subscribeView("shortline_watch_themes", () => {
    const q = client.getQueryCache().get(hash);
    if (mayFetchNow(q) && Date.now() - (q?.state.dataUpdatedAt ?? 0) >= PUSH_MIN_AGE_MS) void refetch({ cancelRefetch: false });
  }) : undefined), [polling, client, hash, refetch]);
  // 换了代码、上一份还在占位时不拿它冒充
  const data = !read.isPlaceholderData && read.data && read.data.code === code ? read.data : null;
  return {
    data, error: read.isError && !data ? why(read.error) : null, loading: read.isFetching && !data,
    note: data && polling ? detailNote({ updatedAt: read.dataUpdatedAt, failed: read.isError, fetching: read.isFetching, updating: data.updating === true }) : null,
  };
}
/** 一个题材的成分股和读数。屏上几格同时要的合成一次请求；不取走势 */
export const useThemeDetail = (code: string | null | undefined, enabled = true, live = true, replay: ReplayClock = null) => useDetail(false, code, enabled, live, replay);
/** 同上，另带分时和日 K（题材分时、题材日 K 两块图用） */
export const useThemeCharts = (code: string | null | undefined, enabled = true, live = true, replay: ReplayClock = null) => useDetail(true, code, enabled, live, replay);

const STOCKS_EVERY_MS = 15_000;
/** 一批个股的市值和所属题材（自选股面板）。只传代码，不带股数、成本 */
export function useWatchStocks(codes: readonly string[], enabled = true): Omit<DetailRead<StocksView>, "note"> {
  const list = [...new Set(codes.filter(c => /^\d{6}$/.test(c)))].sort().slice(0, 200);
  const queryKey = queryKeys.market.watch("stocks", list.join(","));
  const read = useQuery({
    queryKey,
    enabled: enabled && list.length > 0,
    queryFn: ({ signal }) => counted(queryKey, () => post<StocksView>(THEMES_PATH, { action: "stocks", codes: list }, signal)),
    staleTime: 0, placeholderData: keepPreviousData,
    refetchOnWindowFocus: true, refetchIntervalInBackground: false,
    refetchInterval: delayOf(STOCKS_EVERY_MS),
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
    refetchInterval: pollEvery(15_000),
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
