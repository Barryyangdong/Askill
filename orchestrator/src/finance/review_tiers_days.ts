/**
 * 涨停分档的批量读:题材页要近 10 天的,一次给齐,不用一天发一个请求。
 * 只读已经定稿存下的(和单日视图 review_tiers 同一份),从不现算;没存下的日子不在回包里,
 * 页面对那几天照旧走单日视图。
 */
import { ServiceError, type ServiceContext } from "../service.ts";
import { registerView } from "../views.ts";
import { daySettled, final, readComplete, settleHmOf } from "./review_archive.ts";
import { validDate } from "./shortline/history.ts";

export const TIERS_DAYS_MAX = 20;

export async function reviewTiersDays(ctx: ServiceContext, query: Record<string, string>, now = new Date()): Promise<{ days: unknown[] }> {
  const dates = [...new Set((query.dates ?? "").split(",").filter(Boolean))];
  if (!dates.length || dates.length > TIERS_DAYS_MAX || !dates.every(validDate)) throw new ServiceError("bad_query", `请给 1 到 ${TIERS_DAYS_MAX} 个有效日期。`);
  const settled = dates.filter((date) => daySettled(date, now, settleHmOf("review_tiers")));
  return {
    days: settled.flatMap((date) => {
      const saved = readComplete(ctx, "review_tiers", { date });
      return saved === undefined ? [] : [final(saved)];
    }),
  };
}

registerView({ id: "review_tiers_days", label: "涨停分档 · 多日", run: (ctx, q) => reviewTiersDays(ctx, q) });
