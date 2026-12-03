/**
 * 全站的 queryKey 都从这里取，失效（invalidate）和刷新按前缀找得到。
 *
 * 根前缀：
 * - `mkt`：公开行情与复盘读数（盘面、情绪、题材、盯盘、统计……）。页面右上角「刷新」只重取屏上的 `mkt` 查询，并让后端也不用缓存。
 * - `app`：本机设置、通知、AI 接入等与行情无关的状态。
 * - `own`：个人台账、交易日志、持仓（只在本机，绝不进 AI 上下文；写入后按前缀失效，不做乐观更新）。
 * - `kb`：资料、研究、游资大厅等内容。
 */
export const MARKET = "mkt" as const;

export const queryKeys = {
  market: {
    all: [MARKET] as const,
    /** 盘面 / 市场快照的整屏或分组查询 */
    page: (query: string, mode: string, day: string) => [MARKET, "page", query, mode, day] as const,
    closedPage: (query: string, day: string) => [MARKET, "page-closed", query, day] as const,
    indices: () => [MARKET, "indices"] as const,
    tiers: (day: string) => [MARKET, "tiers", day] as const,
    breadthHistory: (day: string) => [MARKET, "breadth-history", day] as const,
    ranking: (endpoint: string, day: string) => [MARKET, "ranking", endpoint, day] as const,
    /** 情绪复盘页的查询（shortline / shortline_facts / …），按块与日子 */
    shortlinePage: (query: string, ids: readonly string[], day: string | undefined) => [MARKET, "shortline-page", query, [...ids], day ?? null] as const,
    /** 情绪复盘其余分页的后端视图 */
    view: (id: string, day: string, days?: number) => [MARKET, "view", id, day, days ?? null] as const,
    /** 复盘面板（龙虎榜、断板池、异动提醒……）的单独端点 */
    panel: (name: string, ...args: unknown[]) => [MARKET, "panel", name, ...args] as const,
    theme: (name: string, ...args: unknown[]) => [MARKET, "theme", name, ...args] as const,
    /** 盯盘：轮询、竞价与盘中路径（watchAll = 这一组的前缀） */
    watchAll: () => [MARKET, "watch"] as const,
    watch: (name: string, ...args: unknown[]) => [MARKET, "watch", name, ...args] as const,
    quotes: (codes: readonly string[]) => [MARKET, "quotes", [...codes].sort().join(",")] as const,
    stock: (name: string, ...args: unknown[]) => [MARKET, "stock", name, ...args] as const,
  },
  app: {
    notify: () => ["app", "notify"] as const,
    any: (name: string, ...args: unknown[]) => ["app", name, ...args] as const,
  },
  own: {
    all: ["own"] as const,
    any: (name: string, ...args: unknown[]) => ["own", name, ...args] as const,
  },
  kb: {
    all: ["kb"] as const,
    any: (name: string, ...args: unknown[]) => ["kb", name, ...args] as const,
  },
};
