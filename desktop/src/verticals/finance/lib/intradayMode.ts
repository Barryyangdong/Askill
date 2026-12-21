/** 分时模式是独立的确定性模拟账户。报告只在工作台读取，不登记页面上下文。 */
import { callBackend } from "./backend";

/** 模式页里盘中版的编号（旧地址 wujiang-intraday 在路由里改到这里） */
export const INTRADAY_ID = "intraday";
export const LEGACY_INTRADAY_ID = "wujiang-intraday";
export const INTRADAY_NAME = "乌江望月 · 盘中版";
export const GROUPS = ["容量", "试仓", "回流", "接力"] as const;
export const ADD_TYPES = [
  { key: "晋级", name: "试仓晋级" },
  { key: "小加", name: "观察仓小加" },
  { key: "净增", name: "重仓追加" },
] as const;

export interface IntradaySettings {
  start: string;
  end: string;
  capital: number;
  scales: number[]; // 顺序与 GROUPS 一致。0 为关闭，1 沿用战法原始预算
  cap: number;
  target: number;
  addCap: number;
  add: boolean;
  addTypes?: boolean[];
  slippageBps?: number;
  review: number;
  slots: number;
}

export interface IntradayDay {
  date: string;
  equity: number;
  ret: number;
  position_pct: number;
  cash: number;
  fees: number;
  holdings: Record<string, number>;
}

type Stock = { date: string; code: string; name: string; at: number };
export interface IntradayReport {
  version: string;
  summary: {
    ret: number; dd: number; final: number; entries: number; avg: number; fees: number; missing: number;
    contribution?: Record<string, number>;
  };
  curve: IntradayDay[];
  trades: (Stock & {
    buy: boolean; qty: number; remaining: number; price: number; why: string; fee: number; group: string; addKind?: string;
  })[];
  signals: (Stock & {
    budget: number; rule: string; group: string; conviction?: string;
    theme?: string; rank?: number; gap?: number; pct?: number; vsVwap?: number;
  })[];
  decisions?: (Stock & { action: string; reason: string })[];
  skips: { date: string; code: string; rule: string; why: string }[];
  coverage: {
    date: string; checked: number; missing: number; signals: number;
    universe?: number; industryAsOf?: string; missingCodes?: string[];
  }[];
  warnings: string[];
  asOf?: string;
  source?: string;
  feed?: { day: string; cutoff: number; quotes: number; universe: number; minutes: number; missing_minutes: number };
}

export type IntradayKind = "run" | "live" | "solo" | "prepare";
export interface Pending {
  kind: IntradayKind;
  solo?: number;
  run_id: string;
  started_at: string;
  version: number;
  progress?: { done: number; total: number; day: string };
}
export interface IntradayRun extends Pending {
  finished_at: string;
  settings: IntradaySettings;
  result: IntradayReport;
}
export interface IntradayState {
  version: number;
  settings: IntradaySettings | null;
  last_run: IntradayRun | null;
  last_live: IntradayRun | null;
  last_solo: IntradayRun | null;
  running: Pending | null;
  error: string | null;
  errorKind?: IntradayKind;
}

const request = <T>(body: Record<string, unknown>, signal?: AbortSignal) =>
  callBackend<T>("/view/tactics", { method: "POST", body: JSON.stringify(body), signal });

type Status = { version: string; days: string[]; warnings: string[] };
export const intradayApi = {
  async status(signal?: AbortSignal) {
    const { result } = await request<{result: Status}>({ action: "intraday_status" }, signal);
    return result;
  },
  async read(previous?: IntradayState, signal?: AbortSignal) {
    const result = await request<IntradayState | { running: Pending }>({
      action: "intraday_get", ...(previous?.running && { poll: true }),
    }, signal);
    if ("version" in result) return result;
    if (!previous) throw new Error("分时账户信息不完整，请重新读取");
    return { ...previous, running: result.running };
  },
  submit(action: IntradayKind | "save", settings: IntradaySettings, version: number, solo?: number) {
    return request<IntradayState>({ action: "intraday_" + action, settings, base_version: version, solo });
  },
  cancel(run_id: string) {
    return request<IntradayState>({ action: "intraday_cancel", run_id });
  },
};
