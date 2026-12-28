/**
 * 名单里的票怎样才算数：高于昨收（缺省）、涨 3% 以上、涨 5% 以上、在涨停价上。
 * 涨幅按两位小数的百分数比（和行情软件显示的一致）。
 */
export type PersonalWatchBar = "up" | "pct3" | "pct5" | "sealed";
/** GET /view/personal_watch?date=YYYY-MM-DD 和 POST 保存、停止返回相同结构。时间戳为 ISO，交易日按北京时间。 */
export interface PersonalWatchRule {
  name: string;
  codes: string[]; // 不带市场前缀的 6 位 A 股代码，保存时固定
  theme: string; // 题材代码
  min_sealed: number;
  /** 名单里至少几只达到 bar */
  min_up: number;
  /** 不写 = "up"（高于昨收） */
  bar?: PersonalWatchBar;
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
  | { action: "stop"; id: string }
  | { action: "probe"; codes: string[]; theme?: string; bar?: PersonalWatchBar } // 按草稿现算一次，不保存
  | { action: "names"; codes: string[] }; // 只查名称（自选里只存了代码），不保存
export interface PersonalWatchStock {
  code: string;
  name: string;
  price: number | null;
  last_close: number | null;
  /** 这只票算不算数：达到规则的 bar（缺省是高于昨收）；判断不了为 null */
  up: boolean | null;
  /** 这只票当时是不是在涨停价上；没有涨停价可比时为 null。旧记录没有这一项 */
  sealed?: boolean | null;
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
  up: number | null; // 名单里达到 bar 的只数
  stocks: PersonalWatchStock[];
  reason: string | null;
  /** 这一份是 09:25 竞价结果（09:25–09:30 之间核对的那一轮）：价是开盘价，涨停 = 竞价涨停 */
  auction?: true;
}
export interface PersonalWatchDay {
  plan: PersonalWatchPlan;
  date: string;
  latest: PersonalWatchSnapshot;
  first_span_seconds?: number | null; // 首次满足至首次失效或最近核对的交易时段，缺报不推算
  first: PersonalWatchSnapshot | null; // 首次观测到同时满足
  lost: PersonalWatchSnapshot | null; // 首次满足后首次观测到不再满足
  close: PersonalWatchSnapshot | null; // 收盘快照，缺读数时 met 为 null
  /** 09:25 竞价结果那一轮的读数；那天竞价时段没核对到（规则是之后建的、程序没开着）就没有这一项 */
  auction?: PersonalWatchSnapshot | null;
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
  /**
   * 看今天时，当前开启的规则按最近一轮全市场扫描现算的读数（键为规则 id）。
   * 不靠后台留存：刚保存、午休、收盘后、休市都有数；时间看各自的 scanned_at。看往日时为空。
   */
  live: Record<string, PersonalWatchSnapshot>;
  /** live 是不是交易时段里的新读数；false = 上一轮扫描留下的（午休、收盘后、休市） */
  live_fresh: boolean;
  /** 这一屏出现的股票代码对应的名称（题材里在涨停价上的那些只有代码） */
  names: Record<string, string>;
  universe_date: string | null;
  notice: string | null;
  /** 最多同时开几条，到了就不能再新建 */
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
/** GET /view/personal_watch?catalog=1 新建时挑题材用：全部题材和各自此刻在涨停价上的家数（没取全时是已确认的下限）。 */
export interface PersonalWatchCatalog {
  date: string | null; // 成分表日期
  as_of: string | null; // 行情扫描时间
  themes: { code: string; name: string; members: number; sealed: number | null }[];
}
/** POST { action: "probe" } 的返回：草稿按最近一轮扫描现算的读数，和名单落在哪些题材里。 */
export interface PersonalWatchProbe {
  snapshot: PersonalWatchSnapshot;
  /** 名单里的票落在哪些题材，按重合只数从多到少，最多 8 个 */
  overlap: { code: string; name: string; members: number; hit: number; sealed: number | null }[];
  names: Record<string, string>;
}
/** POST { action: "names" } 的返回：查得到名称的那些代码 */
export interface PersonalWatchNames { names: Record<string, string> }
/** 当天发生过的事：首次满足、之后首次不再满足、收盘结果。数字是那一刻的读数。 */
export interface PersonalWatchEvent {
  kind: "first" | "lost" | "close";
  /** 这件事发生在 09:25 竞价结果那一轮（只会出现在 first 上） */
  auction?: true;
  at: string;
  met: boolean | null;
  sealed: number | null;
  up: number | null;
}
/** GET /view/personal_watch?summary=1 默认列今日启用的规则，传 date 时只列所选日实际采集的版本。 */
export interface PersonalWatchSummary {
  today: string;
  date: string;
  /** 本机服务此刻的时间：页面按它算一件事是不是刚发生，不靠打开页面那台设备的钟（手机远程看时两边可能差几分钟） */
  now?: string;
  rows: { id: string; name: string; at: string | null; met: boolean | null; closed: boolean;
    /** 收盘核对之前就停掉（或调整成了新的一版）：读数停在那一刻，不再更新 */
    stopped?: boolean;
    first?: string | null; lost?: string | null; version?: number;
    /** 首次满足之后最近的一次变化：met = 再次满足，否则是不再满足。没变过是 null；收盘那一轮才变的由收盘结果来说 */
    changed?: { at: string; met: boolean } | null;
    theme_name?: string; total?: number; min_sealed?: number; min_up?: number; bar?: PersonalWatchBar;
    sealed?: number | null; up?: number | null; events?: PersonalWatchEvent[] }[];
}
