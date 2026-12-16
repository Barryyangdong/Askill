/**
 * 盯盘页头的数据状态条（纯函数）：盘中写交易阶段和北京时间；收盘后、休市写「最近交易日 … 收盘定格」；回放写回放到哪一刻。
 */
import type { WatchView } from "../watchTypes.ts";

/** 封盘判定按页面分：盯盘（看板）和全屏看板。「feed」是去掉了的信息流，旧的封盘规则里可能还写着它，照旧认 */
export type WatchForm = "feed" | "board";

export interface WatchStatus {
  /** live = 正在交易时段刷新；settled = 收盘定格；idle = 盘前、午休等；replay = 回放；loading = 还没取到 */
  kind: "live" | "settled" | "idle" | "replay" | "loading" | "error";
  text: string;
}

export function watchStatus(v: Pick<WatchView, "date" | "clock" | "phase" | "phase_label" | "trading_day" | "quote_day" | "detecting"> | null,
  opts: { replay?: { date: string | null; clock: string } | null; error?: string | null; paused?: boolean } = {}): WatchStatus {
  if (opts.replay) return { kind: "replay", text: `回放 ${opts.replay.date ?? ""} ${opts.replay.clock}`.replace(/\s+/g, " ").trim() };
  if (!v) return opts.error ? { kind: "error", text: `行情没取到：${opts.error}` } : { kind: "loading", text: "正在取行情" };
  if (opts.error && !opts.paused) return { kind: "error", text: `${v.phase_label} ${v.clock.slice(0, 8)} · 这次没取到，显示上一次的` };
  if (v.trading_day === false || v.phase === "weekend") return { kind: "settled", text: `最近交易日 ${v.quote_day ?? "—"} 收盘定格` };
  if (v.phase === "closed") return { kind: "settled", text: `最近交易日 ${v.date} 收盘定格` };
  const clock = v.clock.slice(0, 8);
  if (opts.paused) return { kind: "idle", text: `${v.phase_label} ${clock} · 页面在后台，已暂停刷新` };
  return { kind: v.detecting ? "live" : "idle", text: `${v.phase_label} ${clock}` };
}

/** 状态芯片上的那一句（不超过十来个字）和状态点的颜色；完整说明在点开的详情里 */
export interface WatchChip { tone: "live" | "idle" | "warn" | "accent"; text: string }

export function watchChip(v: (Pick<WatchView, "date" | "clock" | "phase" | "phase_label" | "trading_day" | "quote_day" | "detecting"> & Pick<Partial<WatchView>, "updating">) | null,
  opts: { replay?: { date: string | null; clock: string } | null; error?: string | null; paused?: boolean } = {}): WatchChip {
  if (opts.replay) return { tone: "accent", text: `回放 ${(opts.replay.date ?? "").slice(5)} ${opts.replay.clock.slice(0, 5)}`.replace(/\s+/g, " ").trim() };
  if (!v) return opts.error ? { tone: "warn", text: "行情没取到" } : { tone: "idle", text: "正在取行情" };
  // 保留上次行情时，刷新失败的提示优先于旧快照上的更新中、收盘和休市状态。
  if (opts.error && !opts.paused) return { tone: "warn", text: "刷新失败 · 上次行情" };
  if (v.updating) return { tone: "idle", text: "更新中" };
  if (v.trading_day === false || v.phase === "weekend") return { tone: "idle", text: `休市 · ${(v.quote_day ?? "—").slice(5) || "—"} 定格` };
  if (v.phase === "closed") return { tone: "idle", text: `已收盘 · ${v.date.slice(5)} 定格` };
  if (opts.paused) return { tone: "warn", text: "后台暂停中" };
  return { tone: v.detecting ? "live" : "idle", text: `${v.phase_label} ${v.clock.slice(0, 8)}` };
}
