import { backend, withSignal, type Envelope } from "./backend.ts";
import { dataDay, parseBoardFlow, parseTurnover } from "./marketReview.ts";
import { cachedQuery, readReply } from "./query/cached.ts";
import { queryKeys } from "./query/keys.ts";

/** 历史日的收盘排名（行业资金榜 / 成交额榜）：完整的本机归档 7 天，不完整的 1 分钟后重取 */
function datedRanking<T extends {date: string | null; rows: unknown[]}>(
  endpoint: string, description: string, parse: (env: Envelope) => T | null, args: Record<string, unknown> = {},
) {
  const query = cachedQuery<{ data: T; complete: boolean }, string>({
    key: day => queryKeys.market.ranking(endpoint, day),
    id: day => day,
    persist: {
      namespace: endpoint, limit: 15, archive: true, project: value => value,
      valid: value => !!value?.data?.date && Array.isArray(value.data.rows) && value.data.rows.length > 0,
    },
    fetch: async (day, { signal, refresh }) => {
      const reply = await withSignal(signal, () => backend.fetch(endpoint, {args: {...args, date: day}, ...(refresh && {refresh})}));
      return readReply(reply, ({envelope}) => {
        if (!["ok", "partial"].includes(envelope.status) || !envelope.evidence.length) {
          throw new Error(`${day} 暂无${description}收盘数据。`);
        }
        if (dataDay(envelope) !== day || envelope.evidence.some(item => item.period?.slice(0, 10) !== day)) {
          throw new Error(`${description}的证据日期与所选复盘日不一致。`);
        }
        const value = parse(envelope);
        if (!value?.rows.length) throw new Error(`${day} 的${description}未返回可展示的排名。`);
        return {data: value, complete: envelope.status === "ok"};
      });
    },
    ttl: result => result.complete ? 7 * 86_400_000 : 60_000,
  });
  return {
    query,
    peek(day: string) {
      const value = query.peek(day)?.data;
      return value?.date === day ? value : undefined;
    },
    async read(day: string, refresh: boolean) {
      return (await query.read(day, refresh)).data;
    },
  };
}

export const historicalFlow = datedRanking("cn_review_industry_close", "行业资金榜", parseBoardFlow);
export const historicalTurnover = datedRanking("cn_shortline_turnover_top", "成交额榜", parseTurnover, {top: 20});
