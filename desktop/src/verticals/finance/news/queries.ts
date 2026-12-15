/**
 * 市场资讯页的查询定义（快讯、消息解读、我的持仓代码），进统一查询层：
 * 来回切栏目、从别的页面回来直接摆缓存里的，不再每次从「正在取」开始。
 *
 * - 快讯（news_desk）是全市场公开读数：浏览器记住上一次（remember），打开先摆出来再换新的（政策与外围的三份在 OutsidePanel.tsx）。
 * - 消息解读的版本是这个账号自己生成的：只在内存里。
 * - 持仓代码只用于本机筛「和我的票有关」：own 前缀，只在内存里，不进浏览器存储、不发给服务端、不进 AI。
 */
import type { NewsDesk } from "../../../../../orchestrator/src/finance/contract/news.ts";
import { backend } from "@/lib/backend";
import { cachedQuery, pastDay } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";

const minute = 60_000;

/** 快讯：今天 30 秒内算新鲜（页面每分钟再拉一次，服务器后台也在取）；往日的存档不再变，30 分钟、跨交易阶段 */
export const newsDeskQuery = cachedQuery<NewsDesk, string>({
  key: day => queryKeys.market.panel("news-desk", day),
  id: day => day,
  fetch: (day, { signal, refresh }) => backend.newsDesk({ day, refresh }, signal),
  remember: () => true,
  rememberValue: desk => desk.items.length > 0,
  acrossPeriods: pastDay,
  ttl: (desk, day) => desk.day !== day ? 0 : pastDay(day) ? 30 * minute : 30_000,
});

/** 消息解读已存版本：这个账号自己的，只在内存里；生成新的一版后由页面直接放进缓存 */
export const digestsKey = (day: string) => queryKeys.kb.any("news-digests", day);
export const digestsQuery = (day: string) => ({
  queryKey: digestsKey(day),
  queryFn: ({ signal }: { signal: AbortSignal }) => backend.newsDigests(day, signal).then(r => r.versions),
  staleTime: 5 * minute,
});

/** 持仓里的 A 股代码（只在本机页面上筛选、汇总公告用；取不到当没有） */
export const holdingCodesQuery = {
  queryKey: queryKeys.own.any("holding-codes"),
  queryFn: async (): Promise<string[]> => {
    try {
      const v = await backend.holdings("average");
      return v.holdings.map(h => h.symbol).filter(s => /^\d{6}$/.test(s));
    } catch { return []; }
  },
  staleTime: 5 * minute,
};
