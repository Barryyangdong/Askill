/** 批量读数视图的形状(前后端共用):theme_bars、day_notices、stock_feed */

/** 一根日线:日期、开、高、低、收 */
export type DayBar = [date: string, open: number, high: number, low: number, close: number];

export interface ThemeBars {
  day: string;
  /** 代码(带前缀) → 截到 day 的日线;空数组 = 那天没有这根(停牌) */
  bars: Record<string, DayBar[]>;
  /** 正在后台取的 */
  pending: string[];
  /** 刚取过、没取到的 */
  missing: string[];
  /** 用到的里面最早那份的取到时刻 */
  fetched_at: string | null;
  stale?: true;
  archive_final?: true;
}

/** 一条公告:标题和原文地址 */
export interface DayNotice { title: string; url: string }
export interface DayNotices {
  day: string;
  /** 代码 → 那天的公告;空数组 = 那天没有 */
  items: Record<string, DayNotice[]>;
  /** 还没有、正在后台取的 */
  pending: string[];
  /** 刚取过、没取到的 */
  missing: string[];
  stale?: true;
  archive_final?: true;
}

export type FeedKind = "filings" | "news";
export interface FeedEvidence { field: string; value: unknown; period?: string; as_of?: string; record_key?: string; note?: string }
export interface StockFeed {
  kind: FeedKind;
  /** 代码 → 那只的条目(取数证据,页面按单只的同一套规则整理) */
  items: Record<string, { fetched_at: string; evidence: FeedEvidence[] }>;
  names: Record<string, string>;
  /** 还没有、正在后台取的 */
  pending: string[];
  /** 没取到的和原因 */
  failed: { code: string; reason: string }[];
  stale?: true;
}
