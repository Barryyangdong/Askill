/**
 * 交易日志页取数:主视图一份(进页面取一次,写完用写动作带回来的新视图换掉),
 * 要取行情的慢视图(最大浮盈浮亏 / 判断与执行归因 / 环境分组 / 入场前行情)由用到的分页各自取。
 * 🔴 这些数据只给界面,不登记 AI 页面上下文;查询键在 `own` 下,不做本机快照。
 */
import { useCallback, useRef } from "react";
import { hashKey, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, backend } from "@/lib/backend";
import type { JournalView } from "@/lib/journal";
import { noteStale, staleRefetch } from "@/lib/query/cached";
import { pollEvery } from "@/lib/query/pollRules";
import { queryKeys } from "@/lib/query/keys";
import { serialQueue } from "@/lib/serialQueue";

export type Load<T> = { state: "loading" } | { state: "done"; data: T } | { state: "failed"; why: string };
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type JournalAction = Parameters<typeof backend.journalAct>[0];
type ExtraId = "journal_excursion" | "journal_attribution" | "journal_env" | "journal_entry";

const journalKey = queryKeys.own.any("journal");
const extraKey = (id?: ExtraId) => id ? queryKeys.own.any("journal-extra", id) : queryKeys.own.any("journal-extra");

export function useJournal() {
  const client = useQueryClient();
  const read = useQuery({
    queryKey: journalKey,
    queryFn: ({ signal }) => backend.journal(signal),
    staleTime: Infinity,
  });
  // 写动作排队:先点的先写、先回来,后回来的视图一定更新(见 serialQueue)
  const queue = useRef(serialQueue());

  // 视图换过一次就加一:慢视图跟着重取(记了一笔、改了费率,浮盈浮亏和归因都会变)
  const revision = read.dataUpdatedAt ? read.dataUpdatedAt : 0;
  const st: Load<JournalView> = read.data !== undefined ? { state: "done", data: read.data }
    : read.isError ? { state: "failed", why: errText(read.error) } : { state: "loading" };
  // 已经有内容时重读失败:内容留着,另外说一句这次没读到
  const staleWhy = read.isError && read.data !== undefined ? errText(read.error) : null;

  const reload = useCallback(() => {
    void client.refetchQueries({ queryKey: journalKey, exact: true }).then(() => client.invalidateQueries({ queryKey: extraKey() }));
  }, [client]);

  /**
   * 写一次。不做乐观更新:等后端写完,用它带回来的新视图换掉。
   * 失败照原样抛给调用方显示;「成交记上了、标注没写」也要重读,页面才看得到那几笔。
   * 写完会掐掉还在路上的重读:它读的可能是这次写之前的台账。
   */
  const mutation = useMutation({
    mutationFn: (body: JournalAction) => queue.current(() => backend.journalAct(body)),
    onSuccess: async (r) => {
      await client.cancelQueries({ queryKey: journalKey, exact: true });
      client.setQueryData(journalKey, r.view);
      void client.invalidateQueries({ queryKey: extraKey() });
    },
    onError: (e, body) => {
      if (body.action === "record" || (e instanceof ApiError && e.code === "partial")) reload();
    },
  });
  const { mutateAsync } = mutation;
  const act = useCallback(async (body: JournalAction) => (await mutateAsync(body)).result, [mutateAsync]);

  return { st, staleWhy, busy: read.isFetching, revision, reload, act };
}

/** 慢视图的查询:本机服务先给手上有的、后台补缺的(stale),补齐前过几秒再取 */
export const journalExtraQuery = <T>(id: ExtraId) => {
  const queryKey = extraKey(id), hash = hashKey(queryKey);
  return {
    queryKey,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const value = await backend.journalExtra<T>(id, signal);
      noteStale(hash, value);
      return value;
    },
    staleTime: Infinity,
    refetchInterval: pollEvery<unknown>((q) => staleRefetch(q)),
  };
};

/** 慢视图:主视图换过或点了刷新就重取;取的时候旧结果先留着(不闪成「加载中」) */
export function useJournalExtra<T>(id: ExtraId, revision: number, enabled: boolean) {
  const read = useQuery({
    ...journalExtraQuery<T>(id),
    enabled: enabled && revision > 0,
  });
  // 最近一次没取到就报没取到(和以前一样)
  const st: Load<T> = read.isError && read.errorUpdatedAt >= read.dataUpdatedAt ? { state: "failed", why: errText(read.error) }
    : read.data !== undefined ? { state: "done", data: read.data as T } : { state: "loading" };
  return { st, busy: read.isFetching };
}
