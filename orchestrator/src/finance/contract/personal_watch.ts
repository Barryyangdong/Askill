/** GET /view/personal_watch?date=YYYY-MM-DD 和 POST 返回相同结构。时间戳为 ISO，交易日按北京时间。 */
export interface PersonalWatchRule {
  name: string;
  codes: string[]; // 不带市场前缀的 6 位 A 股代码，保存时固定
  theme: string; // 题材代码
  min_sealed: number;
  min_up: number;
}
export interface PersonalWatchPlan extends PersonalWatchRule {
  id: string;
  version: number;
  previous: string | null;
  theme_name: string;
  created_at: string;
  stopped_at: string | null;
}
export type PersonalWatchAction =
  | ({ action: "save"; id?: string } & PersonalWatchRule) // 传 id 替换上一个版本。复制时不传
  | { action: "stop"; id: string };
export interface PersonalWatchStock {
  code: string;
  name: string;
  price: number | null;
  last_close: number | null;
  up: boolean | null;
  time: string | null; // 行情 HH:MM:SS
  source: string | null;
  reason: string | null;
}
export interface PersonalWatchSnapshot {
  at: string;
  scanned_at: string | null;
  universe_date: string | null;
  met: boolean | null;
  sealed: number | null; // 有效报价中在涨停价上的家数，覆盖不完整时为已确认的下限
  sealed_codes: string[];
  theme_total: number | null;
  theme_valid: number;
  up: number | null;
  stocks: PersonalWatchStock[];
  reason: string | null;
}
export interface PersonalWatchDay {
  plan: PersonalWatchPlan;
  date: string;
  latest: PersonalWatchSnapshot;
  first_span_seconds?: number | null; // 首次满足至首次失效或最近核对的交易时段，缺报不推算
  first: PersonalWatchSnapshot | null; // 首次观测到同时满足
  lost: PersonalWatchSnapshot | null; // 首次满足后首次观测到不再满足
  close: PersonalWatchSnapshot | null; // 收盘快照，缺读数时 met 为 null
  gaps: { from: string; to: string; reason: string }[];
  samples: number;
  transitions?: PersonalWatchSnapshot[]; // 最近 10 次切换，含再满足与再次失效
  changes: number; // 状态切换次数，不含首次有效读数
}
export interface PersonalWatchView {
  today: string;
  date: string;
  dates: string[]; // 有记录的日期，倒序
  plans: PersonalWatchPlan[]; // 当前开启
  records: PersonalWatchDay[]; // 所选日，含已停用和旧版本
  themes: { code: string; name: string; members: number }[];
  universe_date: string | null;
  notice: string | null;
  max_plans: number;
  max_codes: number;
}
/** GET /view/personal_watch?theme=题材代码 仅返回选定题材的成分表。 */
export interface PersonalWatchMembers {
  theme: string;
  name: string;
  date: string;
  stocks: { code: string; name: string }[];
}
/** GET /view/personal_watch?summary=1 默认列今日启用计划，传 date 时只列所选日实际采集的版本。 */
export interface PersonalWatchSummary {
  today: string;
  date: string;
  rows: { id: string; name: string; at: string | null; met: boolean | null; closed: boolean;
    first?: string | null; lost?: string | null; version?: number }[];
}
