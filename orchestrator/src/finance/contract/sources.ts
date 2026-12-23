/**
 * 「数据源」概览(视图 source_overview)的返回形状:任务中心的「数据源」一节、网站版管理后台共用。纯类型,不许 import 别的模块。
 *
 * 原因四类:ok 取到;broken 来源坏了;incomplete 内容不全;not_available 数据还没有或超出保留期;bad_params 参数不对。
 * 只有 broken / incomplete 算故障。
 */

export interface SourceCounts { ok: number; broken: number; incomplete: number; not_available: number; bad_params: number }

/** 今天某个来源(或某个来源的某个接口)各类各几次 */
export interface SourceTodayRow extends SourceCounts {
  /** 来源编号:端点登记的 source(如 eastmoney、tencent+eastmoney+calc),或候补里的编号(如 em_push2、em_search) */
  source: string;
  /** 接口编号;空串 = 按端点登记的来源、各端点合计 */
  iface: string;
  /** 给人看的名字,如「东财」「东财 push2 · 全市场报价」 */
  label: string;
}

/** 此刻没取到的来源接口:哪个来源的哪个接口不行、为什么、冷却到几点、改用了谁 */
export interface SourceFallbackRow {
  source: string; source_label: string; iface: string; iface_label: string;
  /** broken 坏了(进冷却)/ incomplete 内容不全(不进冷却) */
  fault: "broken" | "incomplete";
  reason: string | null;
  /** 那次失败的时间(ISO) */
  at: string;
  /** 冷却到什么时候(ISO);不在冷却是 null */
  cool_until: string | null;
  fallback_to: string | null;
  fallback_label: string | null;
  /** 给人看的一行 */
  text: string;
}

/** 盘中过了报警线的来源(source_alarm.ts) */
export interface SourceAlarmRow {
  /** broken 坏了的比例过线 / incomplete 内容不全的比例过线 / cooldown 主用反复冷却、一直靠候补 */
  kind: "broken" | "incomplete" | "cooldown";
  source: string; iface: string; label: string;
  /** 这一段从几点那个小时开始(「09」)、最近过线的是几点那个小时 */
  since: string; hour: string;
  /** 此刻还在过线;false = 今天过过线、已经恢复或已经收盘 */
  active: boolean;
  /** 给人看的一行 */
  text: string;
}

/** 演练中临时关掉的来源 */
export interface SourceDrillRow { source: string; label: string; until: string; left_ms: number; text: string }

export type SelfCheckTrigger = "schedule" | "manual" | "cli";
export interface SelfCheckItem {
  id: string; label: string; ok: boolean;
  /** 给人看的一句:取到了什么、哪里不对 */
  detail: string;
  expected: string | null; got: string | null;
  ms: number;
}
export interface SelfCheckRun {
  id: string; at: string; day: string;
  /** 定时跑的时刻(北京时间 HH:MM);手动 / 命令行是 null */
  slot: string | null;
  trigger: SelfCheckTrigger;
  ok: boolean;
  items: SelfCheckItem[];
}
/** 某一项最近一次的结果;还没跑过时 ok / at 为 null */
export interface SelfCheckState {
  id: string; label: string; ok: boolean | null; at: string | null;
  detail: string; expected: string | null; got: string | null;
  trigger: SelfCheckTrigger | null; slot: string | null;
}
export interface SelfCheckSummary {
  /** 登记的每一项,按登记顺序 */
  checks: SelfCheckState[];
  /** 最近一次没通过的项(告警) */
  failing: SelfCheckState[];
  alarm: boolean;
  last_run_at: string | null;
  /** 交易日自动跑的时刻(北京时间) */
  slots: string[];
}

/** 按端点累计(本机观测,从开始记起) */
export interface SourceEndpointRow {
  endpoint: string; requests: number; success: number;
  /** 故障次数(坏了 + 内容不全) */
  failed: number;
  cached: number; broken: number; incomplete: number; not_available: number; bad_params: number;
  /** 演练时被关掉的来源造成的失败 */
  drill: number;
  consecutive_failures: number; success_rate: number | null;
  p50_ms: number | null; p95_ms: number | null; latency_samples: number;
  last_ms: number; last_at: string;
}

export interface SourceOverview {
  generated_at: string;
  /** 今天(北京时间) */
  day: string;
  today: SourceTodayRow[];
  /** 今天盘中过了报警线的(还在过线的在前);非交易日为空 */
  alarms: SourceAlarmRow[];
  fallbacks: SourceFallbackRow[];
  drills: SourceDrillRow[];
  self_check: SelfCheckSummary;
  endpoints: SourceEndpointRow[];
}
