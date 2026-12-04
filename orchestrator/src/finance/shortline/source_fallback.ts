/**
 * 盯盘取数的「先后候补」：同一个量按 腾讯 → 东财 push2 → 东财数据页转发 → 新浪（有的才排）的顺序取，哪个能取到用哪个；
 * 并记下每个源、每个接口最近一次的成败和原因。失败的源进冷却（COOLDOWN_MS 之后再试一次），不每次请求都去撞一遍 502。
 *
 * - 题材分类只有一套（腾讯名单 + 东财按名称补充，见 theme_em_supplement.ts）；候补只发生在「同一个量」上，题材代码不跟着源变。
 * - 不同源同一个量的口径不一样（例：主力净额的大小单阈值），由调用方写进返回的 basis；这里只管顺序、冷却和记录。
 * - 记录落在 `<数据根>/shortline/source-status.json`：本机 API 进程和后台进程各自写自己那几条（按「源 + 接口」合并，新的覆盖旧的），
 *   冷却判断也读它 —— 一个进程撞到 502，另一个进程也跟着歇。`scripts/doctor` 和盯盘「数据与口径」读的都是这份。
 * - 只是观测与调度：记录写不进去不影响取数本身。
 */
import fs from "node:fs";
import path from "node:path";

import { writePrivateJson } from "./monitor_state.ts";

export type SourceId = "tencent" | "em_push2" | "em_relay" | "sina" | "local";
export const SOURCE_LABEL: Record<SourceId, string> = { tencent: "腾讯", em_push2: "东财 push2", em_relay: "东财数据页转发", sina: "新浪", local: "本机聚合" };

export type Iface = "quotes" | "board_rank" | "stock_flow" | "minute" | "kline" | "fund" | "auction" | "em_boards";
export const IFACE_LABEL: Record<Iface, string> = {
  quotes: "全市场报价", board_rank: "板块资金流榜", stock_flow: "逐只主力净额", minute: "分时", kline: "日线", fund: "分钟主力净流入",
  auction: "竞价成交", em_boards: "东财板块与成分（补充题材名单）",
};
export const COOLDOWN_MS = 5 * 60_000;

export interface SourceRecord {
  source: SourceId; iface: Iface;
  ok: boolean;
  /** 最近一次请求的时间（ISO） */
  at: string;
  reason: string | null;
  /** 连续失败次数 */
  fails: number;
  last_ok_at: string | null;
  /** 冷却到什么时候（ISO）；没在冷却是 null */
  cool_until: string | null;
  /** 这次失败后实际改用了哪个源（同一接口后面的候补成功时补上） */
  fallback_to: SourceId | null;
}
interface Store { mem: Map<string, SourceRecord>; fileStamp: number; file: Map<string, SourceRecord>; savedAt: number; dirty: boolean }

const stores = new Map<string, Store>();
export const statusFile = (dataRoot: string) => path.join(dataRoot, "shortline", "source-status.json");
const keyOf = (s: SourceId, i: Iface) => `${s}|${i}`;
const SAVE_EVERY_MS = 10_000;

function storeOf(dataRoot: string): Store {
  let s = stores.get(dataRoot);
  if (!s) { s = { mem: new Map(), fileStamp: -1, file: new Map(), savedAt: 0, dirty: false }; stores.set(dataRoot, s); }
  let stamp = 0;
  try { stamp = fs.statSync(statusFile(dataRoot)).mtimeMs; } catch { stamp = 0; }
  if (stamp !== s.fileStamp) {
    s.fileStamp = stamp;
    s.file = new Map();
    try {
      const j = JSON.parse(fs.readFileSync(statusFile(dataRoot), "utf8")) as { rows?: SourceRecord[] };
      for (const r of j.rows ?? []) if (r && typeof r.source === "string" && typeof r.iface === "string" && typeof r.at === "string") s.file.set(keyOf(r.source, r.iface), r);
    } catch { /* 还没有记录或读不出：从空的开始 */ }
  }
  return s;
}

/** 内存里的和文件里的（另一个进程写的）合起来，同一个「源 + 接口」取时间新的那条 */
function merged(s: Store): Map<string, SourceRecord> {
  const out = new Map(s.file);
  for (const [k, r] of s.mem) { const f = out.get(k); if (!f || f.at <= r.at) out.set(k, r); }
  return out;
}

function save(dataRoot: string, s: Store, nowMs: number, force = false): void {
  if (!s.dirty || (!force && nowMs - s.savedAt < SAVE_EVERY_MS)) return;
  try {
    const rows = [...merged(storeOf(dataRoot)).values()].sort((a, b) => a.source.localeCompare(b.source) || a.iface.localeCompare(b.iface));
    writePrivateJson(statusFile(dataRoot), { schema: 1, updated_at: new Date(nowMs).toISOString(), cooldown_ms: COOLDOWN_MS, rows });
    s.savedAt = nowMs; s.dirty = false;
    try { s.fileStamp = fs.statSync(statusFile(dataRoot)).mtimeMs; s.file = new Map(rows.map((r) => [keyOf(r.source, r.iface), r])); } catch { /* 下次再读 */ }
  } catch { /* 观测写不进去不影响取数 */ }
}

/** 记一次成败。成功清掉冷却；失败进冷却（COOLDOWN_MS）。状态翻转时立刻落盘，否则至多 10 秒落一次 */
export function recordSource(dataRoot: string, source: SourceId, iface: Iface, ok: boolean, reason: string | null = null, nowMs = Date.now()): SourceRecord {
  const s = storeOf(dataRoot);
  const prev = merged(s).get(keyOf(source, iface));
  const at = new Date(nowMs).toISOString();
  const rec: SourceRecord = ok
    ? { source, iface, ok: true, at, reason: null, fails: 0, last_ok_at: at, cool_until: null, fallback_to: null }
    : { source, iface, ok: false, at, reason: (reason ?? "原因不明").slice(0, 200), fails: (prev && !prev.ok ? prev.fails : 0) + 1, last_ok_at: prev?.last_ok_at ?? null,
      cool_until: new Date(nowMs + COOLDOWN_MS).toISOString(), fallback_to: null };
  s.mem.set(keyOf(source, iface), rec);
  s.dirty = true;
  save(dataRoot, s, nowMs, !prev || prev.ok !== ok);
  return rec;
}

/** 失败的源后来由谁顶上：只改还在失败状态的那条 */
export function noteFallback(dataRoot: string, failed: SourceId, iface: Iface, used: SourceId, nowMs = Date.now()): void {
  const s = storeOf(dataRoot);
  const r = merged(s).get(keyOf(failed, iface));
  if (!r || r.ok || r.fallback_to === used) return;
  s.mem.set(keyOf(failed, iface), { ...r, fallback_to: used });
  s.dirty = true;
  save(dataRoot, s, nowMs, true);
}

/** 这个源的这个接口此刻在不在冷却 */
export function cooling(dataRoot: string, source: SourceId, iface: Iface, nowMs = Date.now()): SourceRecord | null {
  const r = merged(storeOf(dataRoot)).get(keyOf(source, iface));
  return r && !r.ok && r.cool_until && Date.parse(r.cool_until) > nowMs ? r : null;
}

export function sourceRecords(dataRoot: string): SourceRecord[] {
  return [...merged(storeOf(dataRoot)).values()].sort((a, b) => a.iface.localeCompare(b.iface) || a.source.localeCompare(b.source));
}

const hm = (iso: string | null) => {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
};

/** 给人看的一行：「东财 push2 · 逐只主力净额：不可用（HTTP 502），12:03 起冷却到 12:08；已改用东财数据页转发」 */
export function describeRecord(r: SourceRecord, nowMs = Date.now()): string {
  const head = `${SOURCE_LABEL[r.source]} · ${IFACE_LABEL[r.iface]}`;
  if (r.ok) return `${head}：可用（${hm(r.at)} 取到）`;
  const cool = r.cool_until && Date.parse(r.cool_until) > nowMs ? `，${hm(r.at)} 起冷却到 ${hm(r.cool_until)}` : `，${hm(r.at)} 那次没取到`;
  return `${head}：不可用（${r.reason ?? "原因不明"}）${cool}${r.fallback_to ? `；已改用${SOURCE_LABEL[r.fallback_to]}` : ""}`;
}

// ---------------------------------------------------------------- 按顺序试

export interface Tried { source: SourceId; label: string; state: "used" | "failed" | "cooling" | "skipped"; reason: string | null }
export interface StepResult<T> { data: T; used: SourceId; errors?: Partial<Record<SourceId, string>> }
export interface Step<T> {
  /** 这一步能走哪几个源（一个调用可能内部换几条路，比如东财 push2 → 转发） */
  sources: SourceId[];
  /** allowed = sources 里没在冷却的；返回 null 表示这一步取到了但不能用（比如日期不对），原因写在 why 里 */
  run: (allowed: SourceId[]) => Promise<StepResult<T> | { none: string; errors?: Partial<Record<SourceId, string>> }>;
  /** 不能走这一步的原因（比如没有对应的板块代码）；给了就直接跳过 */
  skip?: string | null;
}
export interface ChainResult<T> { data: T | null; used: SourceId | null; tried: Tried[]; reason: string | null }

/** 一步失败时带上每个源各自的原因 */
export class SourceStepError extends Error {
  readonly errors: Partial<Record<SourceId, string>>;
  constructor(message: string, errors: Partial<Record<SourceId, string>>) { super(message); this.errors = errors; }
}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 160) || "原因不明";

/**
 * 按顺序试几步：冷却中的源跳过（写明还冷却到几点），一步成功就停；成功的源记成功，失败的记失败并进冷却，
 * 失败的那几个再补上「已改用谁」。都没取到时 data 为 null，reason 把每个源为什么不行连起来。
 */
export async function runChain<T>(dataRoot: string, iface: Iface, steps: Step<T>[], nowMs: () => number = Date.now): Promise<ChainResult<T>> {
  const tried: Tried[] = [];
  const failedSources: SourceId[] = [];
  for (const step of steps) {
    if (step.skip) { for (const s of step.sources) tried.push({ source: s, label: SOURCE_LABEL[s], state: "skipped", reason: step.skip }); continue; }
    const allowed: SourceId[] = [];
    for (const s of step.sources) {
      const c = cooling(dataRoot, s, iface, nowMs());
      if (c) tried.push({ source: s, label: SOURCE_LABEL[s], state: "cooling", reason: `${c.reason ?? "上次没取到"}；冷却到 ${hm(c.cool_until)}` });
      else allowed.push(s);
    }
    if (!allowed.length) continue;
    let res: StepResult<T> | { none: string; errors?: Partial<Record<SourceId, string>> };
    try { res = await step.run(allowed); }
    catch (e) {
      const errs = e instanceof SourceStepError ? e.errors : {};
      for (const s of allowed) {
        const r = errs[s] ?? why(e);
        recordSource(dataRoot, s, iface, false, r, nowMs());
        tried.push({ source: s, label: SOURCE_LABEL[s], state: "failed", reason: r });
        failedSources.push(s);
      }
      continue;
    }
    for (const [s, r] of Object.entries(res.errors ?? {}) as [SourceId, string][]) {
      if (!allowed.includes(s)) continue;
      recordSource(dataRoot, s, iface, false, r, nowMs());
      tried.push({ source: s, label: SOURCE_LABEL[s], state: "failed", reason: r });
      failedSources.push(s);
    }
    if ("none" in res) {
      const left = allowed.filter((s) => !(s in (res.errors ?? {})));
      // 取到了但不能用（日期不对之类）：不算源坏了，不进冷却
      for (const s of left) tried.push({ source: s, label: SOURCE_LABEL[s], state: "failed", reason: res.none });
      continue;
    }
    recordSource(dataRoot, res.used, iface, true, null, nowMs());
    for (const f of failedSources) noteFallback(dataRoot, f, iface, res.used, nowMs());
    tried.push({ source: res.used, label: SOURCE_LABEL[res.used], state: "used", reason: null });
    return { data: res.data, used: res.used, tried, reason: null };
  }
  return { data: null, used: null, tried, reason: tried.length ? tried.map((t) => `${t.label}：${t.reason ?? "没取到"}`).join("；") : "没有可用的源" };
}

/** 测试用 */
export function resetSourceStatus(): void { stores.clear(); }
export function flushSourceStatus(dataRoot: string, nowMs = Date.now()): void { const s = stores.get(dataRoot); if (s) save(dataRoot, s, nowMs, true); }
