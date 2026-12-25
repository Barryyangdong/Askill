/** 不读用户数据。相同快照、口径、版本方可做数值比较。 */
import { createHash } from "node:crypto";
import type { Ast, RunSettings, RunSummary } from "./tactics.ts";

export interface Provenance {
  snapshot: string; engine: string; signature: string; execution: string; rule: string;
}
export interface Frozen {
  id: string; key: string; run_id: string; name: string; question: string; at: string; after: string;
  snapshot: string; signature: string; rule: string; version: number | null; seen: number;
}
const record = (item: unknown): Ast => item && typeof item === "object" && !Array.isArray(item) ? item as Ast : {};
const strings = (items: unknown): string[] => Array.isArray(items) ? items.filter((s) => typeof s === "string") : [];
const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
  : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(key => [key, canonical(record(v)[key])])) : v;
export const fingerprint = (v: unknown) => createHash("sha256").update(JSON.stringify(canonical(v))).digest("hex");
export function provenance(snapshot: string, engine: string, tactic: unknown, settings: RunSettings): Provenance {
  const execution = settings.execution ?? "strict";
  const signature = fingerprint({ snapshot, engine, ...settings, execution, ex_right: settings.ex_right ?? "adjust" });
  return { snapshot, engine, signature, execution, rule: fingerprint(tactic) };
}

const labels: Record<string, string> = {
  daily: "沪深北日线", lb: "连板序列", prev: "前日对照", cap: "股本", minute: "分钟线", lhb: "龙虎榜", seat: "龙虎榜席位",
  pool: "涨停池快照", seal: "封板时点", roll: "滚动统计", algo: "情绪与趋势", theme: "题材成分", theme_any: "题材与涨停原因",
  index: "指数成分", val: "历史估值", watch: "自选范围", live: "盘中专属", sim: "模拟账户",
};

function monthsBack(end: string, months: number) {
  const day = new Date(end);
  const last = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - months + 1, 0));
  last.setUTCDate(Math.min(day.getUTCDate(), last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

/** 仅用缓存的行情发布清单、规则目录和参数，不能触发下载。逐证券缺失在引擎统计。 */
export function preflight(tactic: Ast, settings: RunSettings, status: Ast, directory: Ast, snapshot: string) {
  const blockers: string[] = [], warnings: string[] = [];
  const strict = settings.execution !== "explore";
  const sessions = strings(status.sessions);
  const end = "months" in settings.range ? String(status.last ?? "") : settings.range.end;
  const start = "months" in settings.range ? end && monthsBack(end,settings.range.months) : settings.range.start;
  const span = sessions.filter(d => d >= start && d <= end);
  const first = span[0] ?? null, last = span.at(-1) ?? null;
  const warmup = first ? Math.min(70,sessions.indexOf(first)) : 0;
  if (end > new Date(Date.now()+8*3600_000).toISOString().slice(0,10)) blockers.push("未来日期没有收盘数据");
  if (!sessions.length) blockers.push(status.empty ? "历史数据尚未初始化，可先查看规则与示例" : "历史数据正在准备，暂不能运行");
  else if (!span.length) blockers.push("所选区间没有可用的交易日");
  else {
    if (start < sessions[0]! || end > sessions.at(-1)!) warnings.push("所选区间超出已发布历史，实际范围以预检日期为准");
    if (warmup < 70) warnings.push(`预热仅 ${warmup} 日，长周期条件初段可能缺数`);
    if (strings(status.gaps).some(d => d >= start && d <= end)) (strict ? blockers : warnings).push("行情存在断点，严格实验需选择连续区间");
    if (strings(status.missing_sessions).some(d => d >= start && d <= end)) blockers.push("交易日历存在缺包，请避开缺口");
    if (status.updating) warnings.push("历史正在更新，本次结果会复核快照一致性");
  }
  const ids = new Set<string>();
  function walk(value: unknown) {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    const item = record(value);
    if (typeof item.ind === "string") ids.add(item.ind);
    if (typeof item.by === "string") ids.add(item.by);
    Object.values(item).forEach(walk);
  }
  walk(tactic);
  const indicators: Ast[] = Array.isArray(directory.indicators) ? directory.indicators : [];
  const groups = new Set(["daily"]);
  for (const ind of indicators) if (ids.has(String(ind.id))) groups.add(String(ind.group));
  const exits = Array.isArray(tactic.exits) ? tactic.exits.map(record) : [];
  if (Array.isArray(tactic.buy_groups) && tactic.buy_groups.length || exits.some(e => e.type === "below_vwap")) groups.add("minute");
  if (exits.some(e => e.type === "board_break" && (e.when ?? "same_day") === "same_day")) {
    warnings.push(strict ? "收盘确认断板后，严格模拟从下一可成交时点执行" : "探索假设包含收盘确认并按同一收盘价退出");
  }
  if (tactic.scope === "theme" || exits.some(e => e.type === "theme_fade")) groups.add("theme");
  if (groups.has("minute")) warnings.push("分钟数据仅覆盖特定股票池，缺少成交依据的样本单独列出");
  const coverage = record(status.coverage);
  const needs = [...groups].map(key => {
    const available = (group: string) => strings(coverage[group]);
    const sets: Record<string, string[]> = {
      theme: available("theme_exact"), theme_any: [...available("theme_exact"), ...available("pool")],
      cap: [...available("cap"), ...available("pool")], seal: [...available("minute"), ...available("pool")],
    };
    const stat = record(record(status.columns)[key]);
    const list = sets[key] ?? (Array.isArray(coverage[key]) ? available(key) : null);
    const dates = list ? new Set(list) : null;
    const raw = key === "theme" ? stat.exact_from : stat.start;
    const since = list?.slice().sort()[0] ?? (typeof raw === "string" ? raw : ["sim","daily","watch","index","val"].includes(key) ? sessions[0] : undefined);
    const lower = indicators.filter(i => i.group===key && ids.has(String(i.id)))
      .flatMap(i => [i.data_start, ...(dates ? [] : [i.effective_start])]).filter((x): x is string => typeof x === "string").sort().at(-1);
    const count = span.filter(d => (!lower || d >= lower) && (dates ? dates.has(d) : !!since && d >= since)).length;
    let ok = count > 0 && key !== "live";
    const label = labels[key] ?? key;
    if (strict && ["index","watch"].includes(key)) {
      blockers.push(`${label}使用当前名单，仅限探索`); ok = false;
    } else if(!strict && ["index","val","watch"].includes(key)) {
      warnings.push(key==="watch" ? "探索使用当前自选名单，存在前视偏差" : label+"需逐日核对当时可用快照，无快照时按缺失处理");
    } else if (strict && key === "val" && !status.valuation_asof) {
      blockers.push("没有可校验的历史估值快照，仅限探索"); ok = false;
    } else if (span.length && !ok) blockers.push(`${label}在所选区间无覆盖`);
    else if (count && count < span.length) warnings.push(`${label}仅覆盖 ${count}/${span.length} 日，缺失读数不计有效样本`);
    return { key, label, first: since && lower && lower>since ? lower : since ?? null, days: count, ok };
  });
  return { ready: blockers.length === 0, blockers, warnings, needs, first, last, warmup, days: span.length, snapshot };
}

export function conflicts(before: RunSummary, after: RunSummary) {
  const reasons: string[] = [];
  const a = before.provenance, b = after.provenance;
  if (!a || !b) return ["旧报告缺少可验证的版本信息"];
  if (a.snapshot.startsWith("legacy-") || b.snapshot.startsWith("legacy-")) reasons.push("旧快照无法复核");
  if (a.snapshot !== b.snapshot) reasons.push("数据快照变化");
  if (a.engine !== b.engine) reasons.push("引擎版本变化");
  if (a.execution !== b.execution) reasons.push("执行口径不同");
  if (fingerprint(before.range) !== fingerprint(after.range)) reasons.push("实际区间不同");
  if (a.signature !== b.signature && reasons.length === 0) reasons.push("参数、成本或请求区间不同");
  return reasons;
}

export function compareSamples(before: Ast, after: Ast) {
  const events = (r: Ast) => new Map((Array.isArray(r.samples) ? r.samples : []).map(record)
    .filter(x => !["missing", "consecutive", "rank_cut"].includes(String(x.status)))
    .map(x => [`${x.event_date}/${x.code}`, JSON.stringify([x.status,x.buy_date,x.buy_price,x.buy_time,x.sell_date,x.sell_price,x.exit_reason])]));
  const a = events(before), b = events(after);
  let shared = 0, changed = 0;
  for (const [id,value] of a) if (b.has(id)) { shared++; if (value !== b.get(id)) changed++; }
  return { shared, changed, only_before: a.size - shared, only_after: b.size - shared };
}
