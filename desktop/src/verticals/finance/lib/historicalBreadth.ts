import { backend, withSignal } from "./backend.ts";
import { dataDay, parseBreadth, type Breadth } from "./marketReview.ts";
import { cachedQuery } from "./query/cached.ts";
import { queryKeys } from "./query/keys.ts";

/** 历史日的收盘涨跌分布：完整的分桶算定稿，本机归档 7 天；不完整的 1 分钟后重取 */
export const historicalBreadthQuery = cachedQuery<Breadth, string>({
  key: day => queryKeys.market.breadthHistory(day),
  id: day => day,
  persist: {
    namespace: "historical-breadth", limit: 20, archive: true, project: value => value,
    valid: value => Boolean(value?.date && Array.isArray(value.buckets) && Array.isArray(value.exchanges)),
  },
  fetch: async (day, { signal, refresh }) => {
    const { envelope } = await withSignal(signal, () => backend.fetch("cn_market_breadth_history", { args: { date: day }, ...(refresh && { refresh }) }));
    if (!["ok", "partial"].includes(envelope.status) || !envelope.evidence.length) {
      throw new Error(`${day} 暂未取得收盘涨跌分布。`);
    }
    if (dataDay(envelope) !== day || envelope.evidence.some(row => row.period?.slice(0, 10) !== day)) {
      throw new Error("涨跌分布的证据日期与所选复盘日不一致。");
    }
    const breadth = parseBreadth(envelope);
    if (!breadth || breadth.up === null || breadth.down === null) throw new Error("当日涨跌家数暂未取得。");
    return breadth;
  },
  ttl: value => value.buckets.length === (value.fromDailyBars ? 21 : 23) ? 7 * 86_400_000 : 60_000,
});

export function peekHistoricalBreadth(day: string) {
  const snapshot = historicalBreadthQuery.peek(day);
  return snapshot?.date === day ? snapshot : undefined;
}

export function readHistoricalBreadth(day: string, refresh = false) {
  return historicalBreadthQuery.read(day, refresh);
}
