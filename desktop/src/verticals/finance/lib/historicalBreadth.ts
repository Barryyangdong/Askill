import { backend, withSignal } from "./backend.ts";
import { dataDay, parseBreadth, type Breadth } from "./marketReview.ts";
import { cachedQuery, readReply } from "./query/cached.ts";
import { queryKeys } from "./query/keys.ts";

/** 历史日的收盘涨跌分布：通达信盘后包的 21 档算定稿，本机归档 7 天；东财顶上的 23 档（不含 ST）30 分钟后再看盘后包到了没有；不完整的 1 分钟后重取 */
export const historicalBreadthQuery = cachedQuery<Breadth, string>({
  key: day => queryKeys.market.breadthHistory(day),
  id: day => day,
  persist: {
    namespace: "historical-breadth", limit: 20, archive: true, project: value => value,
    // 没写分布数了哪些票的是旧口径（东财分布、不含 ST，和家数对不上）：作废重取
    valid: value => Boolean(value?.date && value.scope && Array.isArray(value.buckets) && Array.isArray(value.exchanges)),
  },
  fetch: async (day, { signal, refresh }) => {
    const reply = await withSignal(signal, () => backend.fetch("cn_market_breadth_history", { args: { date: day }, ...(refresh && { refresh }) }));
    return readReply(reply, ({ envelope }) => {
      if (!["ok", "partial"].includes(envelope.status) || !envelope.evidence.length) {
        throw new Error(`${day} 暂未取得收盘涨跌分布。`);
      }
      if (dataDay(envelope) !== day || envelope.evidence.some(row => row.period?.slice(0, 10) !== day)) {
        throw new Error("涨跌分布的证据日期与所选复盘日不一致。");
      }
      const breadth = parseBreadth(envelope);
      if (!breadth || breadth.up === null || breadth.down === null) throw new Error("当日涨跌家数暂未取得。");
      return breadth;
    });
  },
  ttl: value => value.fromDailyBars ? (value.buckets.length === 21 ? 7 * 86_400_000 : 60_000) : value.buckets.length === 23 ? 30 * 60_000 : 60_000,
});

export function peekHistoricalBreadth(day: string) {
  const snapshot = historicalBreadthQuery.peek(day);
  return snapshot?.date === day ? snapshot : undefined;
}

export function readHistoricalBreadth(day: string, refresh = false) {
  return historicalBreadthQuery.read(day, refresh);
}
