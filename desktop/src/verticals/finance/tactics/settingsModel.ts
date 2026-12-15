/** 回测设置的纯函数：区间够不够、填得对不对、一句话摘要。面板覆盖范围以服务端的 panel_status 为准。 */
import type { RunRange, RunSettings } from "../lib/tactics";

export interface Coverage { first: string | null; last: string | null }

/** 从面板最后一天往回数 m 个月的那天（和 Python 的「近 N 个月」同一个意思，只用来提示够不够） */
export function monthsStart(last: string, months: number): string {
  const [y, m, d] = last.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) - months;
  const ny = Math.floor(total / 12), nm = total % 12 + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, dim)).padStart(2, "0")}`;
}

/** 「近 N 个月」这一档：本机数据不够时写明实际从哪天起算 */
export function monthsNote(cov: Coverage, months: number): string | null {
  if (!cov.first || !cov.last) return null;
  return monthsStart(cov.last, months) < cov.first ? `本机数据从 ${cov.first} 起，不够 ${months} 个月，实际从 ${cov.first} 起算` : null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 这份设置不能跑的原因；能跑返回 null */
export function settingsProblem(s: RunSettings, cov: Coverage): string | null {
  if (!cov.first || !cov.last) return "本机还没有面板数据，先更新面板";
  const r = s.range;
  if (!("months" in r)) {
    if (!DAY.test(r.start) || !DAY.test(r.end)) return "起止日期要填全";
    if (r.start > r.end) return "开始日期晚于结束日期";
    if (r.end < cov.first) return `本机数据从 ${cov.first} 起，这段区间里没有数据`;
    if (r.start > cov.last) return `本机数据只到 ${cov.last}，这段区间还没有数据`;
    if (r.end > cov.last) return `结束日期晚于本机数据的最后一天 ${cov.last}`;
  }
  if (!(s.commission_bps >= 0 && s.commission_bps <= 30)) return "佣金在万分之 0 到 30 之间";
  if (!(s.slippage_pct >= 0 && s.slippage_pct <= 2)) return "滑点在 0% 到 2% 之间";
  if (!(s.oos_ratio >= 0 && s.oos_ratio <= 0.5)) return "样本外比例在 0% 到 50% 之间";
  return null;
}

/** 自定义区间的提醒（能跑，但要说明）：开始日期早于本机数据起点 */
export function rangeNote(r: RunRange, cov: Coverage): string | null {
  if ("months" in r) return monthsNote(cov, r.months);
  if (cov.first && DAY.test(r.start) && r.start < cov.first) return `本机数据从 ${cov.first} 起，更早的日子没有数据，实际从 ${cov.first} 起算`;
  return null;
}

export function settingsBrief(s: RunSettings): string {
  const range = "months" in s.range ? `近 ${s.range.months} 个月` : `${s.range.start} 至 ${s.range.end}`;
  const pct = (v: number) => String(Math.round(v * 1000) / 1000);
  return `${range} · 佣金万 ${pct(s.commission_bps)} · 滑点 ${pct(s.slippage_pct)}% · ${s.oos_ratio > 0 ? `样本外 ${pct(s.oos_ratio * 100)}%` : "不切样本外"}${s.ex_right === "drop" ? " · 跨除权剔除" : ""}`;
}

/** 从浏览器里存的文字读回设置；坏的、缺的都回到默认 */
export function parseSettings(raw: string | null, fallback: RunSettings): RunSettings {
  try {
    const v = JSON.parse(raw ?? "") as Partial<RunSettings> | null;
    if (!v || typeof v !== "object") return fallback;
    const r = v.range as RunRange | undefined;
    const range: RunRange = r && "months" in r && [3, 6, 12, 24].includes(r.months) ? { months: r.months }
      : r && "start" in r && DAY.test(r.start) && DAY.test(r.end) ? { start: r.start, end: r.end } : fallback.range;
    const num = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) ? x : d);
    return { range, ...(v.ex_right === "drop" ? { ex_right: "drop" as const } : {}), ...(v.execution === "explore" ? { execution: "explore" as const } : {}), commission_bps: num(v.commission_bps, fallback.commission_bps), slippage_pct: num(v.slippage_pct, fallback.slippage_pct), oos_ratio: num(v.oos_ratio, fallback.oos_ratio) };
  } catch { return fallback; }
}
