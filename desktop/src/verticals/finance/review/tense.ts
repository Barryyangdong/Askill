/**
 * 盘面的时态回落。
 *
 * 后端的复盘查询（review / review_limits / review_breadth / review_trend / review_indicators / review_funds）
 * 只有收盘口径：声明里 `modes: []`，带 mode=live 去取会被拒（「这一页不支持看法 "live"」）。
 * 只有市场快照（market_snapshot）和盘中脉搏（review_pulse）认 live。
 *
 * 所以顶栏切到「盘中」时，盘面不把 live 传给这些查询，而是回落到最近已收盘的交易日，
 * 页头说明实际复盘日。交易时段才另列今日的盘中读数。
 */
import type { PageContext } from "@/lib/backend";

export type ReviewTense = "live" | "close";
export type ReviewPage = "snapshot" | "overview" | "report";

export interface ResolvedTense {
  /** 真正拿去取数的时态 */
  mode: ReviewTense;
  /** 用户要的是盘中、但这一页只有收盘数据，所以回落了 */
  fellBack: boolean;
}

/** 这一页认不认 live */
export const supportsLive = (page: ReviewPage) => page === "snapshot";

export function resolveTense(page: ReviewPage, requested: ReviewTense | undefined): ResolvedTense {
  if (requested === "live" && !supportsLive(page)) return { mode: "close", fellBack: true };
  return { mode: requested ?? (page === "snapshot" ? "live" : "close"), fellBack: false };
}

/** 后端拒绝时态的报错（万一别处仍把 live 传了过去）：认出来按回落处理，不当成取数失败 */
export function isModeRejected(message: string | null | undefined): boolean {
  return Boolean(message && /不支持看法|bad_mode/.test(message));
}

/** 复盘日以服务端为准。指定历史日不解释今天的时段，也不混入今天的盘中数据。 */
export function reviewSession(ctx: PageContext | null | undefined, shown: string | null, pinned: boolean, fellBack: boolean) {
  const quiet = { note: "", warning: false, pulse: false };
  if (pinned || !shown || !ctx || ctx.live) return quiet;
  if (ctx.review_date && ctx.review_date !== shown) return { ...quiet, warning: true, note: "复盘日期不一致，请刷新核对" };
  if (ctx.session_phase === "unknown") return { ...quiet, warning: true, note: ctx.review_reason || "当前交易时段未确认" };
  if (ctx.is_today_trading_day === false || ctx.session_phase === "non_trading_day") {
    return { ...quiet, note: shown === ctx.last_trading_day ? "休市，显示最近交易日" : ctx.review_reason ?? "" };
  }
  if (ctx.session_phase === "post_close" || ctx.session_phase === "closed") {
    return { ...quiet, note: shown === ctx.last_trading_day ? "" : ctx.review_reason ?? "" };
  }
  const pulse = fellBack && (ctx.session_phase === "trading" || (!ctx.session_phase && Boolean(ctx.live_available || ctx.intraday)));
  const previous = ctx.previous_trading_day === shown;
  if (previous && ctx.session_phase === "pre_open") return { ...quiet, note: "盘前，显示上一交易日" };
  if (previous && ctx.session_phase === "trading") return { ...quiet, note: "今日未收盘，显示上一交易日", pulse };
  return { ...quiet, note: ctx.review_reason ?? "", pulse };
}
