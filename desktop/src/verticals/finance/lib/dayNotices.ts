/**
 * 一批股票某一天的公告（巨潮）：题材页的成分股公告、个股页的当日公告共用。
 * 服务器只回存好的；还没有的写在 pending、在后台取，这里过几秒自动再要一次（带 stale 的内容 cachedQuery 会自己再取）。
 */
import type { DayNotices } from "../../../../../orchestrator/src/finance/contract/batch.ts";
import { backend } from "@/lib/backend";
import { cachedQuery, FINAL_TTL, isFinal } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";

export const dayNoticesQuery = cachedQuery<DayNotices, { day: string; codes: readonly string[] }>({
  key: ({ day, codes }) => queryKeys.market.stock("notices", day, codes.join(",")),
  id: ({ day, codes }) => day + ":" + codes.join(","),
  fetch: ({ day, codes }, { signal, refresh }) => backend.dayNotices(day, codes, refresh, signal),
  ttl: value => isFinal(value) ? FINAL_TTL : value.missing.length ? 60_000 : 30 * 60_000,
  acrossPeriods: true,
  remember: () => true,
  rememberValue: value => !value.missing.length,
});
