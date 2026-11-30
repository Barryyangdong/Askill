/**
 * 盘面的时态回落。
 *
 * 后端的复盘查询（review / review_limits / review_breadth / review_trend / review_indicators / review_funds）
 * 只有收盘口径：声明里 `modes: []`，带 mode=live 去取会被拒（「这一页不支持看法 "live"」）。
 * 只有市场快照（market_snapshot）和盘中脉搏（review_pulse）认 live。
 *
 * 所以顶栏切到「盘中」时，盘面不把 live 传给这些查询，而是回落到最近已收盘的交易日，
 * 页面上另给一条说明（盘中读数 + 去今日页 / 切到收盘），不整屏报错。
 */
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

/** 回落说明条的文案 */
export function fallbackNotice(day: string | null, liveNow: boolean | null): { title: string; detail: string } {
  const which = day ? `${day.slice(5)} 收盘` : "最近一个收盘日";
  return {
    title: `盘面按收盘口径复盘，下面是 ${which}的数据`,
    detail: liveNow === false ? "现在不在交易时段，没有盘中读数。" : "当天盘中的涨停、炸板和涨跌家数在上面这一行；逐笔盯盘去今日页。",
  };
}
