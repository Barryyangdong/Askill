/**
 * 盯盘页头的数据状态条（纯函数）：盘中写交易阶段和北京时间；收盘后、休市写「最近交易日 … 收盘定格」；回放写回放到哪一刻。
 * 另：三种形态的名字和「记住上次用哪种」的读写。
 */
import type { WatchView } from "../watchTypes.ts";

export type WatchForm = "feed" | "board";
export const WATCH_FORMS: { key: WatchForm; label: string }[] = [{ key: "feed", label: "信息流" }, { key: "board", label: "看板" }];
export const FORM_STORAGE_KEY = "Askill-watch-form";
/** 地址里的 ?form= 优先，其次是上次用的，默认信息流 */
export function resolveForm(param: string | null | undefined, saved: string | null | undefined): WatchForm {
  if (param === "board" || param === "feed") return param;
  return saved === "board" ? "board" : "feed";
}

export interface WatchStatus {
  /** live = 正在交易时段刷新；settled = 收盘定格；idle = 盘前、午休等；replay = 回放；loading = 还没取到 */
  kind: "live" | "settled" | "idle" | "replay" | "loading" | "error";
  text: string;
}

export function watchStatus(v: Pick<WatchView, "date" | "clock" | "phase" | "phase_label" | "trading_day" | "quote_day" | "detecting"> | null,
  opts: { replay?: { date: string | null; clock: string } | null; error?: string | null; paused?: boolean } = {}): WatchStatus {
  if (opts.replay) return { kind: "replay", text: `回放 ${opts.replay.date ?? ""} ${opts.replay.clock}`.replace(/\s+/g, " ").trim() };
  if (!v) return opts.error ? { kind: "error", text: `行情没取到：${opts.error}` } : { kind: "loading", text: "正在取行情" };
  if (v.trading_day === false || v.phase === "weekend") return { kind: "settled", text: `最近交易日 ${v.quote_day ?? "—"} 收盘定格` };
  if (v.phase === "closed") return { kind: "settled", text: `最近交易日 ${v.date} 收盘定格` };
  const clock = v.clock.slice(0, 8);
  if (opts.paused) return { kind: "idle", text: `${v.phase_label} ${clock} · 页面在后台，已暂停刷新` };
  if (opts.error) return { kind: "error", text: `${v.phase_label} ${clock} · 这次没取到，显示上一次的` };
  return { kind: v.detecting ? "live" : "idle", text: `${v.phase_label} ${clock}` };
}
