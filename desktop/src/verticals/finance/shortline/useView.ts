/**
 * 情绪复盘的其余分页(近 5 天 / 情绪历史 / 明日验证 / 涨停样本 / 结构变化 / AI 复盘 / AI 周报)各取一个后端视图。
 * 换日期、换窗口就是另一个 queryKey(旧请求由 TanStack Query 撤掉);
 * 页面右上角「刷新」经 refreshQueries 让屏上的视图带 refresh=1 重取一次。
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, withSignal, type ShortlineViewId } from "@/lib/backend";
import { cachedQuery, refreshQueries, reviewTtl } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { cleanReason } from "./api";
import type { HistoryResult, SamplesResult, WeeklyResult } from "./viewTypes";

type Statistics = HistoryResult | SamplesResult | WeeklyResult;
const STATISTICS = new Set<ShortlineViewId>(["shortline_weekly", "shortline_history", "shortline_samples"]);

function hasReadings(view: Statistics) {
  if ("series" in view) {
    return view.series.some(row => row.status !== "missing" && Object.values(row.values).some(Number.isFinite));
  }
  if ("available" in view) {
    return view.available && view.days_used > 0 && (view.seal_curve.some(bucket => bucket.sample > 0)
      || view.strategies.some(strategy => strategy.overall.sample > 0));
  }
  return view.days.some(row => [row.limit_up, row.highest_board, row.broken_rate].some(Number.isFinite));
}

type ViewParams = { id: ShortlineViewId; day: string; days: number | undefined };

/**
 * 统计类视图(近 5 天 / 情绪历史 / 涨停样本)有读数才算新鲜(有缺口 30 秒,收稳的历史日 30 分钟);
 * 明日验证、结构变化、AI 复盘这类会被写动作改掉的视图不留新鲜期,每次打开都重读。
 */
export const shortlineViewQuery = cachedQuery<unknown, ViewParams>({
  key: ({ id, day, days }) => queryKeys.market.view(id, day, days),
  id: ({ id, day, days }) => JSON.stringify([id, day, days]),
  fetch: ({ id, day, days }, { signal, refresh }) => withSignal(signal, () => backend.shortlineView(id, { date: day, days, refresh })),
  // 统计类是公开行情读数,浏览器记住上一次;明日验证(自己的判据)、AI 复盘这些不记
  remember: ({ id }) => STATISTICS.has(id),
  ttl: (value, { id, day }) => {
    if (!STATISTICS.has(id)) return 0;
    const view = value as Statistics;
    if (view.date !== day || !Array.isArray(view.gaps) || !hasReadings(view)) return 0;
    return view.gaps.length ? 30_000 : reviewTtl(day);
  },
});

export function readShortlineView<T>(id: ShortlineViewId, day: string, days: number | undefined, refresh: boolean): Promise<T> {
  return shortlineViewQuery.read({ id, day, days }, refresh) as Promise<T>;
}

/** `stale`:重读没取到,`data` 是上一次取到的内容 */
export type ViewState<T> = { state: "loading" } | { state: "done"; data: T; stale?: string } | { state: "failed"; why: string };

/** 查询结果 → 分页的三态:已有内容时重读失败只另记一句(写作中的进度不消失、轮询不停) */
export function viewStateOf<T>(query: { data: T | undefined; error: unknown; isError: boolean }): ViewState<T> {
  const why = query.isError ? cleanReason(query.error instanceof Error ? query.error.message : String(query.error)) : "";
  if (query.data !== undefined) return why ? { state: "done", data: query.data, stale: why } : { state: "done", data: query.data };
  return why ? { state: "failed", why } : { state: "loading" };
}

export interface ViewOptions<T> {
  /** 写作中等需要跟进度的视图：按最新内容决定多久再读一次（false = 不再读） */
  refetchInterval?: (data: T | undefined) => number | false;
}

/**
 * 一个分页的后端视图。`day` 为 null 时不取。
 * 返回 [三态, 重读]：重读用在写完(保存条件、登记事件)以后，不带 refresh，旧内容留着直到新的回来。
 */
export function useShortlineView<T>(id: ShortlineViewId, day: string | null, days: number | undefined, options: ViewOptions<T> = {}) {
  const client = useQueryClient();
  const params = { id, day: day ?? "", days };
  const query = useQuery({
    ...shortlineViewQuery.options(params),
    enabled: Boolean(day),
    ...(options.refetchInterval ? { refetchInterval: (q: { state: { data: unknown } }) => options.refetchInterval!(q.state.data as T | undefined) } : {}),
  });
  const reload = () => { void client.invalidateQueries({ queryKey: shortlineViewQuery.key(params), exact: true }); };
  /** 「重试」：让后端也不用缓存，重取这一个视图 */
  const refresh = () => { void refreshQueries(client, { queryKey: shortlineViewQuery.key(params), exact: true }); };
  return [viewStateOf<T>({ data: query.data as T | undefined, error: query.error, isError: query.isError }), reload, refresh] as const;
}
