/**
 * 数据源健康统计:按端点累计(请求数、成功率、延迟分位、连续失败、字段异常),按小时、按原因计次数。
 *
 * **按原因记**:每次取数按信封归成四类 ——
 * - `broken` 来源坏了(连不上、超时、被拦、返回错误、读不出);
 * - `incomplete` 内容不全(状态 partial 且有缺项,或来源尝试里有一条「内容不全」);
 * - `not_available` 数据还没有或超出保留期(信封 extra.not_yet_published、extra.fail_kind = not_available);
 *   partial 的信封标了 extra.not_yet_published,是缺的那部分源站还没到发布时刻(到点就齐),也归这一类、不算内容不全;
 * - `bad_params` 参数不对(端点名、代码、参数、端点停用或缺鉴权配置;取数层标 extra.fail_kind = bad_params)。
 * 只有前两类算故障(进成功率和连续失败)。演练时被临时关掉的来源造成的失败(extra.drill_blocked)单独记,不算故障。
 *
 * **按小时记**:每个来源每个小时(产品时区 UTC+8)各类各几次,存 `source_hourly` 表,留 8 天。来源有两种行:
 * 端点登记的 `source`(整次取数,iface 为空串),来源尝试 / 候补链里的「来源 + 接口」(iface 是接口编号)。
 * 插件据此定报警线(哪个来源在哪个时段坏得比平常多)。
 *
 * **来源尝试**:信封 extra.source_attempts(取数层 sources/_http.py 的 note_source)和工具输出顶层的 source_attempts,
 * Core 记进按小时的统计,再交给插件登记的接收方(`registerSourceAttemptSink`)记进它自己的来源状态(冷却、改用谁)。
 *
 * 落盘:`state/app.db`。端点累计在 `source_health` 表,一个端点一行,每次取数在一个小写事务里读改写这一行;
 * 以前是 `source-health.json`(每次取数整份重写、两个进程互相覆盖),第一次打开时导入,改名为 `.migrated` 留着。
 * 用 `stateDbFast`(synchronous=NORMAL):这是可重建的观测数据,断电最多丢最后几次计数。统计写不进去不影响取数本身(吞掉错误)。
 */
import fs from "node:fs";
import path from "node:path";

import { redact } from "./service_redact.ts";
import { stateDbFast, writeTx } from "./state_db.ts";

/** 一次取数 / 一次来源尝试的结果 */
export type SourceOutcome = "ok" | "broken" | "incomplete" | "not_available" | "bad_params";
export const SOURCE_OUTCOMES: readonly SourceOutcome[] = ["ok", "broken", "incomplete", "not_available", "bad_params"];
/** 端点累计里多一类:演练时被关掉的来源造成的失败 */
export type EndpointOutcome = SourceOutcome | "drill";
/** 只有这两类算故障 */
export const isFault = (o: EndpointOutcome): boolean => o === "broken" || o === "incomplete";

/** 来源尝试的结果:多两种「没去取」—— cooling 来源在冷却里,disabled 演练时关掉了 */
export const ATTEMPT_OUTCOMES = ["ok", "broken", "incomplete", "not_available", "bad_params", "cooling", "disabled"] as const;
export type AttemptOutcome = (typeof ATTEMPT_OUTCOMES)[number];
export interface SourceAttempt { source: string; iface: string; outcome: AttemptOutcome; note: string }

interface Health {
  endpoint: string; requests: number; success: number;
  /** 故障次数 = broken + incomplete(分原因计数之前的老行里是当时口径的失败数) */
  failed: number;
  cached: number; consecutive_failures: number; last_ms: number; last_at: string; durations?: number[];
  broken?: number; incomplete?: number; not_available?: number; bad_params?: number;
  /** 演练时被关掉的来源造成的失败 */
  drill?: number;
  last_outcome?: EndpointOutcome; last_fault_at?: string; last_not_available_at?: string;
  /** 最近一次故障的原因:信封里写的缺项或错误(脱敏后最长 160 字);那一次没写原因就清掉,不留上一次的 */
  last_fault?: string;
  /** 分原因计数从什么时候起(老行升级那一刻) */
  causes_since?: string;
  /** 老写法:「当天还没发布」的次数,读到就并进 not_available */
  not_yet_published?: number; last_not_yet_published_at?: string;
  /** 取到了、但字段一致性校验没过的条数(如报价字段对不上前收 × 限幅);不算失败,单独记 */
  field_anomalies?: number; last_field_anomaly?: string; last_field_anomaly_at?: string;
}
/** 信封 extra 里取数层标出的东西 */
export interface SourceExtra {
  field_anomalies?: unknown; not_yet_published?: unknown; fail_kind?: unknown; drill_blocked?: unknown; source_attempts?: unknown;
}
/** 记一次端点取数;fault 是这一次故障的原因(见 faultOf),只在故障时记 */
export interface SourceEvent { outcome: EndpointOutcome; cached?: boolean; ms?: number; extra?: SourceExtra | null; now?: Date; fault?: string }

const LEGACY = "source-health.json";

function db(root: string) {
  const d = stateDbFast(root);
  const legacy = path.join(root, LEGACY);
  if (fs.existsSync(legacy)) importLegacy(root, legacy);
  return d;
}

/** 旧文件:逐行导入(库里已有同名端点的不覆盖),然后改名留着 */
function importLegacy(root: string, legacy: string): void {
  let rows: Health[] = [];
  try { rows = JSON.parse(fs.readFileSync(legacy, "utf8")) as Health[]; } catch { rows = []; /* 读不出来:从新的观测窗口开始 */ }
  const d = stateDbFast(root);
  writeTx(d, () => {
    if (!fs.existsSync(legacy)) return; // 另一个进程已导入
    const ins = d.prepare("INSERT OR IGNORE INTO source_health(endpoint, row) VALUES (?, ?)");
    for (const r of Array.isArray(rows) ? rows : []) {
      if (r && typeof r === "object" && typeof r.endpoint === "string" && r.endpoint) ins.run(r.endpoint, JSON.stringify(r));
    }
    try { fs.renameSync(legacy, `${legacy}.migrated`); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  });
}

// ---------------------------------------------------------------- 分类

const ID = /^[a-z][a-z0-9_]{0,39}$/;
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** 信封 / 工具输出里的来源尝试:形状不对的条目丢掉,最多 100 条 */
export function attemptsOf(raw: unknown): SourceAttempt[] {
  if (!Array.isArray(raw)) return [];
  const out: SourceAttempt[] = [];
  for (const a of raw.slice(0, 100)) {
    if (!isObj(a)) continue;
    const { source, iface, outcome, note } = a;
    if (typeof source !== "string" || !ID.test(source) || typeof iface !== "string" || !ID.test(iface)) continue;
    if (typeof outcome !== "string" || !(ATTEMPT_OUTCOMES as readonly string[]).includes(outcome)) continue;
    out.push({ source, iface, outcome: outcome as AttemptOutcome, note: typeof note === "string" ? note.slice(0, 300) : "" });
  }
  return out;
}

/** 一份信封归哪一类(见文件头) */
export function envelopeOutcome(envelope: unknown): EndpointOutcome {
  const env = isObj(envelope) ? envelope : {};
  const extra: SourceExtra = isObj(env.extra) ? env.extra : {};
  const attempts = attemptsOf(extra.source_attempts);
  if (env.status === "ok" || env.status === "partial") {
    if (attempts.some((a) => a.outcome === "incomplete")) return "incomplete";
    if (env.status === "partial" && Array.isArray(env.missing) && env.missing.length > 0) {
      // 取数层标了「缺的那部分还没到发布时刻」:到点就齐,源站没坏 —— 不记失败,也不清零连续失败
      return extra.not_yet_published === true ? "not_available" : "incomplete";
    }
    return "ok";
  }
  if (Array.isArray(extra.drill_blocked) && extra.drill_blocked.length > 0) return "drill";
  if (extra.fail_kind === "bad_params" || extra.fail_kind === "not_available") return extra.fail_kind;
  if (extra.not_yet_published === true) return "not_available";
  const errors = Array.isArray(env.errors) ? env.errors : [];
  if (errors.length && errors.every((e) => isObj(e) && e.source === "input")) return "bad_params";
  const tried = attempts.filter((a) => a.outcome !== "cooling" && a.outcome !== "disabled");
  if (!tried.length && attempts.some((a) => a.outcome === "disabled")) return "drill";
  if (tried.length && tried.every((a) => a.outcome === "not_available")) return "not_available";
  if (tried.length && tried.every((a) => a.outcome === "bad_params")) return "bad_params";
  if (tried.some((a) => a.outcome === "incomplete") && !tried.some((a) => a.outcome === "broken")) return "incomplete";
  return "broken";
}

/** 一份信封出故障时的原因:不全的看缺项说明(不止一项写「另有 N 项」),坏了的看错误;都没写时用来源尝试里的说明 */
export function faultOf(envelope: unknown): string {
  const env = isObj(envelope) ? envelope : {};
  const extra: SourceExtra = isObj(env.extra) ? env.extra : {};
  const attempts = attemptsOf(extra.source_attempts);
  const text = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  if (env.status === "ok" || env.status === "partial") {
    const reasons = (Array.isArray(env.missing) ? env.missing : []).map((m) => (isObj(m) ? text(m.reason) : "")).filter(Boolean);
    if (reasons.length) return reasons[0]! + (reasons.length > 1 ? `(另有 ${reasons.length - 1} 项)` : "");
    return text(attempts.find((a) => a.outcome === "incomplete")?.note);
  }
  const errors = Array.isArray(env.errors) ? env.errors : [];
  const first = errors.map((e) => (isObj(e) ? text(e.error) : "")).find(Boolean);
  return first ?? text(attempts.find((a) => a.outcome === "broken")?.note);
}

// ---------------------------------------------------------------- 按端点累计

export function recordSource(root: string, endpoint: string, ev: SourceEvent): void {
  try {
    const d = db(root);
    const nowIso = (ev.now ?? new Date()).toISOString();
    const cached = ev.cached === true;
    const ms = ev.ms ?? 0;
    writeTx(d, () => {
      const hit = d.prepare("SELECT row FROM source_health WHERE endpoint = ?").get(endpoint) as { row: string } | undefined;
      let row: Health = { endpoint, requests: 0, success: 0, failed: 0, cached: 0, consecutive_failures: 0, last_ms: 0, last_at: "" };
      if (hit) { try { row = { ...row, ...(JSON.parse(hit.row) as Health) }; } catch { /* 坏行:重新计 */ } }
      upgrade(row, nowIso);
      row.requests++;
      if (cached) row.cached++;
      else {
        const o = ev.outcome;
        row.last_outcome = o;
        if (o === "ok") { row.success++; row.consecutive_failures = 0; }
        else if (o === "broken" || o === "incomplete") {
          row[o] = (row[o] ?? 0) + 1; row.failed++; row.consecutive_failures++; row.last_fault_at = nowIso;
          const why = ev.fault ? redact(ev.fault, 4000).trim().slice(0, 160) : "";
          if (why) row.last_fault = why; else delete row.last_fault;
        }
        // 还没有 / 参数不对 / 演练关掉:源站没坏 —— 不记失败,也不清零连续失败
        else if (o === "not_available") { row.not_available = (row.not_available ?? 0) + 1; row.last_not_available_at = nowIso; }
        else if (o === "bad_params") row.bad_params = (row.bad_params ?? 0) + 1;
        else row.drill = (row.drill ?? 0) + 1;
        // 延迟只看真去取过的(参数不对没发请求、演练关掉是本机拦的)
        if (o !== "bad_params" && o !== "drill" && Number.isFinite(ms) && ms >= 0) row.durations = [...(row.durations ?? []), Math.round(ms)].slice(-100);
      }
      const fa = ev.extra?.field_anomalies;
      const anomalies = !cached && isObj(fa) ? Object.entries(fa) : [];
      if (anomalies.length) {
        row.field_anomalies = (row.field_anomalies ?? 0) + anomalies.length;
        row.last_field_anomaly = anomalies.slice(0, 5).map(([code, why]) => `${String(code).slice(0, 12)}(${(Array.isArray(why) ? why : [why]).map((w) => String(w).slice(0, 12)).join("/")})`).join(" ");
        row.last_field_anomaly_at = nowIso;
      }
      row.last_ms = ms; row.last_at = nowIso;
      d.prepare("INSERT INTO source_health(endpoint, row) VALUES (?, ?) ON CONFLICT(endpoint) DO UPDATE SET row = excluded.row").run(endpoint, JSON.stringify(row));
    });
  } catch { /* 观测写不进去不影响这次取数 */ }
}

/** 分原因计数之前的老行:「当天还没发布」并进 not_available,记下分原因从哪一刻起 */
function upgrade(row: Health, nowIso: string): void {
  if (row.causes_since) return;
  row.causes_since = nowIso;
  if (row.not_yet_published) row.not_available = (row.not_available ?? 0) + row.not_yet_published;
  if (row.last_not_yet_published_at) row.last_not_available_at = row.last_not_yet_published_at;
  delete row.not_yet_published;
  delete row.last_not_yet_published_at;
}

function rows(root: string): Health[] {
  try {
    return (db(root).prepare("SELECT row FROM source_health").all() as { row: string }[]).flatMap((r) => {
      try { return [JSON.parse(r.row) as Health]; } catch { return []; }
    });
  } catch { return []; }
}

export interface SourceHealthRow extends Omit<Health, "durations" | "not_yet_published" | "last_not_yet_published_at"> {
  broken: number; incomplete: number; not_available: number; bad_params: number; drill: number;
  success_rate: number | null; latency_samples: number; p50_ms: number | null; p95_ms: number | null;
}

export function sourceHealth(root: string): SourceHealthRow[] {
  return rows(root).map(({ durations, not_yet_published, last_not_yet_published_at, ...row }) => {
    const sample = (durations ?? []).filter(Number.isFinite).sort((a, b) => a - b);
    const requests = row.success + row.failed;
    return {
      ...row,
      broken: row.broken ?? 0, incomplete: row.incomplete ?? 0, bad_params: row.bad_params ?? 0, drill: row.drill ?? 0,
      not_available: (row.not_available ?? 0) + (not_yet_published ?? 0),
      ...(row.last_not_available_at || last_not_yet_published_at ? { last_not_available_at: row.last_not_available_at ?? last_not_yet_published_at } : {}),
      success_rate: requests ? row.success / requests : null, latency_samples: sample.length,
      p50_ms: sample.length ? sample[Math.ceil(sample.length * 0.5) - 1]! : null, p95_ms: sample.length ? sample[Math.ceil(sample.length * 0.95) - 1]! : null,
    };
  }).sort((a, b) => b.consecutive_failures - a.consecutive_failures);
}

// ---------------------------------------------------------------- 按小时

/** 产品时区 UTC+8(与 config.ts / fsutil.ts 同) */
const ZONE_OFFSET_MS = 8 * 3600_000;
export const HOURLY_KEEP_DAYS = 8;
/** 这一刻落在哪个小时(产品时区):「YYYY-MM-DD HH」 */
export const hourOf = (d: Date): string => new Date(d.getTime() + ZONE_OFFSET_MS).toISOString().slice(0, 13).replace("T", " ");
const dayShift = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface SourceHourRow { hour: string; source: string; iface: string; ok: number; broken: number; incomplete: number; not_available: number; bad_params: number }

const prunedAt = new Map<string, string>();

/** 记一次(source 最长 60 字;iface 为空串 = 端点登记的来源)。同一个进程每个小时顺带清一次 8 天以前的 */
export function recordSourceHour(root: string, source: string, iface: string, outcome: SourceOutcome, now = new Date()): void {
  if (!(SOURCE_OUTCOMES as readonly string[]).includes(outcome)) return;
  const src = String(source ?? "").trim().slice(0, 60);
  if (!src) return;
  try {
    const d = stateDbFast(root);
    const hour = hourOf(now);
    // 列名来自上面那张固定的表(已校验),不是外来字符串
    d.prepare(`INSERT INTO source_hourly(hour, source, iface, ${outcome}) VALUES (?, ?, ?, 1)
               ON CONFLICT(hour, source, iface) DO UPDATE SET ${outcome} = ${outcome} + 1`).run(hour, src, String(iface ?? "").slice(0, 40));
    const key = path.resolve(root);
    if (prunedAt.get(key) !== hour) {
      prunedAt.set(key, hour);
      d.prepare("DELETE FROM source_hourly WHERE hour < ?").run(hourOf(new Date(now.getTime() - HOURLY_KEEP_DAYS * 86_400_000)));
    }
  } catch { /* 观测写不进去不影响这次取数 */ }
}

/** 近 days 天(默认 7 天,含今天;按产品时区的自然日)每个来源每个小时的次数,按小时、来源、接口排好 */
export function sourceHourly(root: string, opts: { days?: number; now?: Date } = {}): SourceHourRow[] {
  const now = opts.now ?? new Date();
  const days = Math.min(Math.max(Math.floor(opts.days ?? 7), 1), HOURLY_KEEP_DAYS);
  const since = `${dayShift(hourOf(now).slice(0, 10), -(days - 1))} 00`;
  try {
    return (stateDbFast(root).prepare(`SELECT hour, source, iface, ok, broken, incomplete, not_available, bad_params FROM source_hourly
      WHERE hour >= ? ORDER BY hour, source, iface`).all(since) as unknown as SourceHourRow[]).map((r) => ({ ...r }));
  } catch { return []; }
}

// ---------------------------------------------------------------- 一次真取数 / 来源尝试

/** 返回已经算过的那几条(比如同一阵里并着发出去、一起断的几个请求只算一次),按小时的统计里不再记 */
export type SourceAttemptSink = (dataRoot: string, attempts: readonly SourceAttempt[], now: Date) => readonly SourceAttempt[] | void;
const sinks = new Set<SourceAttemptSink>();
/** 插件登记:收到来源尝试时记进它自己的来源状态。返回取消登记的函数 */
export function registerSourceAttemptSink(fn: SourceAttemptSink): () => void {
  sinks.add(fn);
  return () => { sinks.delete(fn); };
}

/** 来源尝试:交给登记的接收方,再按小时记(没去取的 cooling / disabled、接收方说已经算过的不记) */
export function noteSourceAttempts(root: string, raw: unknown, now = new Date()): void {
  const attempts = attemptsOf(raw);
  if (!attempts.length) return;
  const counted = new Set<SourceAttempt>();
  for (const sink of sinks) { try { for (const a of sink(root, attempts, now) ?? []) counted.add(a); } catch { /* 观测 */ } }
  for (const a of attempts) if (a.outcome !== "cooling" && a.outcome !== "disabled" && !counted.has(a)) recordSourceHour(root, a.source, a.iface, a.outcome, now);
}

/** 一次真取数(不含缓存命中)的结果:登记来源那一行按小时记一次,信封里的来源尝试照上面记 */
export function noteFetched(root: string, source: string | undefined, envelope: unknown, now = new Date()): void {
  const outcome = envelopeOutcome(envelope);
  if (source && outcome !== "drill") recordSourceHour(root, source, "", outcome, now);
  const extra = isObj(envelope) && isObj(envelope.extra) ? envelope.extra : {};
  noteSourceAttempts(root, extra.source_attempts, now);
}
