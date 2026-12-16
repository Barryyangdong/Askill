/**
 * AI 复盘 / AI 周报每一版的数据指纹:生成时按资料包里的每个取数单元(端点 + 参数)记下用到的证据值摘要、状态、
 * 取到的时刻和证据条数,存进这一版的台账记录(`data_fingerprint`);以后打开这一版,拿同一份查询现在的快照比一遍,
 * 数据补全了、更新过,就在这一版上方说一句,可以重新生成一版。
 *
 * 为什么要有:资料包取的时候,有的数据还不全或用的是候补来源(涨停池东财少给了几只、晚些补全;龙虎榜傍晚才出齐;
 * 东财没取到改用新浪,后来东财恢复)。复盘存下来以后数据变了,旧版照旧显示,看的人不知道它是按旧数据写的。
 *
 * 比的规则:
 * - 🔴 只读快照(snapshot.ts),不取数:打开一个旧版本不能触发联网。现在没有快照的单元跳过,不算变了。
 * - 快照要比生成时用的那份新:生成时现取的结果没存成快照(不完整的一般不存),磁盘上更早的那份不算「后来更新」。
 * - 新快照里用到的证据值摘要变了,或者生成时不完整(partial)、现在完整(ok),算变了;生成时没取到、现在有了,也算。
 *   现在反倒不完整、或者一条用得上的证据都挑不出来的不算:照它重写也不会更好。
 * - 不按日期取的查询(两融近 10 天、当天的行业资金流)换一天快照就是另一段数据,只和同一天(北京时间)取的比。
 * - 怎么从证据里挑出用到的那几条(只要哪些字段、截前后几条、去掉复盘日之后的)跟着指纹一起存:
 *   以后资料包的挑法改了,旧版照旧按当时的挑法比,不会因为改了代码全都报「更新过」。
 * - 程序拼出来的来源(题材对应的快讯、昨晚的明日验证对账、自选在哪)没有自己的快照,不记;
 *   它们用到的涨停池和每日读数由对应端点的单元记着。
 * 🔴 只记全市场的公开取数:不读台账,持仓、成交、自选、验证条件都不进指纹。
 */
import crypto from "node:crypto";

import { readSnapshot, snapshotKey } from "../../snapshot.ts";
import type { ReviewDataChange } from "../contract/shortline.ts";

/** 每个来源最多放几条带 record_key 的记录(按端点给的顺序取前 head 个、后 tail 个);不带 key 的汇总数全放 */
export interface Cap { fields?: string[]; head: number; tail?: number }
/** 一条证据里要比的部分 */
export interface Row { field: string; value: unknown; unit?: string; period?: string; record_key?: string }
/** 怎么从一个端点的证据里挑出资料包用到的那几条 */
export interface EvidencePick {
  /** 只要这几个字段 */
  keep?: string[];
  cap?: Cap;
  /** 去掉这一天之后的 */
  upto: string;
  /** 没写日期的证据按这一天算(近 10 日读数逐日取,每份都是那一天的) */
  fill?: string;
}
export type PrintStatus = "ok" | "partial" | "failed";
/** 一个取数单元的指纹(台账 `data_fingerprint` 的一项) */
export interface DataPrint {
  /** 资料包里这个来源的中文名(提示里就这么叫) */
  name: string;
  endpoint: string;
  args: Record<string, unknown>;
  /** 这份数据说的是哪一天:日复盘是复盘日,近 10 日读数和周报是各自那一天(涨停只数按这一天找) */
  day: string;
  status: PrintStatus;
  /** 用的那份数据取到的时刻(读的快照就是快照的时刻;没取到是去取的时刻) */
  fetched_at: string;
  /** 用到的证据条数 */
  n: number;
  /** 用到的证据值摘要 */
  hash: string;
  /** 这一天的涨停只数(用到的证据里有 limit_up_count 时) */
  lu?: number;
  /** 记录数(不同的 record_key,截取前)和量词:能说「多了 3 只」的来源才记 */
  items?: number;
  unit?: string;
  pick: EvidencePick;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_ARG = /^\d{4}-?\d{2}-?\d{2}$/;
export const periodEnd = (e: { period?: string }) => String(e.period ?? "").split("..").pop() ?? "";
export const statusOf = (s: unknown): PrintStatus => (s === "failed" ? "failed" : s === "partial" ? "partial" : "ok");

/** 取数信封里的证据:形状不对的丢掉;只留 keep 里的字段;没写日期的按 fill 那天 */
export function validRows<T extends Row = Row>(evidence: unknown, keep?: readonly string[], fill?: string): T[] {
  if (!Array.isArray(evidence)) return [];
  const out: T[] = [];
  for (const e of evidence) {
    if (!e || typeof e !== "object") continue;
    const r = e as T & { id?: unknown };
    if (typeof r.id !== "string" || typeof r.field !== "string" || (keep && !keep.includes(r.field))) continue;
    out.push(fill && r.period == null ? { ...r, period: fill } : r);
  }
  return out;
}

/** 去掉 date 之后的证据(区间按结束日算;没日期的留着) */
export function upTo<T extends Row>(rows: T[], date: string): T[] {
  return rows.filter((e) => { const end = periodEnd(e); return !DATE_RE.test(end) || end <= date; });
}

/** 按 cap 只留前后几条记录(不带 key 的、不在 cap.fields 里的全留);total = 能截的记录共几条,kept = 留下几条 */
export function capRows<T extends Row>(rows: T[], cap: Cap | undefined): { rows: T[]; total: number; kept: number } {
  if (!cap) return { rows, total: 0, kept: 0 };
  const capped = (e: T) => !!e.record_key && (!cap.fields || cap.fields.includes(e.field));
  const keys = [...new Set(rows.filter(capped).map((e) => e.record_key!))];
  const tail = cap.tail ?? 0;
  if (keys.length <= cap.head + tail) return { rows, total: keys.length, kept: keys.length };
  const keep = new Set([...keys.slice(0, cap.head), ...(tail ? keys.slice(-tail) : [])]);
  return { rows: rows.filter((e) => !capped(e) || keep.has(e.record_key!)), total: keys.length, kept: keep.size };
}

interface Measure { n: number; hash: string; lu?: number; items: number }

/**
 * 按挑法量一份证据(取数信封里的 evidence 原样给):用到几条、值的摘要、这一天的涨停只数、记录数。
 * 生成时和查看时都走这一个函数,两边才比得上。
 */
function measure(evidence: unknown, p: EvidencePick, day: string): Measure {
  const scope = upTo(validRows(evidence, p.keep, p.fill), p.upto);
  const used = capRows(scope, p.cap).rows;
  // 只比值:证据编号跟着来源变(东财换成同花顺,数一样也换编号),取到的时刻、原始文件名每次都变,说明文字不是数
  const lines = used.map((e) => JSON.stringify([e.field, e.record_key ?? "", e.period ?? "", e.value ?? null, e.unit ?? ""])).sort();
  const lu = used.find((e) => e.field === "limit_up_count" && !e.record_key && periodEnd(e) === day
    && typeof e.value === "number" && Number.isFinite(e.value) && e.value >= 0)?.value as number | undefined;
  return {
    n: used.length,
    hash: crypto.createHash("sha1").update(lines.join("\n")).digest("hex").slice(0, 16),
    ...(lu !== undefined ? { lu } : {}),
    items: new Set(scope.filter((e) => e.record_key).map((e) => e.record_key)).size,
  };
}

export interface PrintMeta { name: string; endpoint: string; args: Record<string, unknown>; day: string; status: PrintStatus; fetched_at: string; unit?: string }

/** 生成时记一个单元:evidence 是这个端点返回的证据(没取到的给空的) */
export function printOf(meta: PrintMeta, evidence: readonly Row[], pick: EvidencePick): DataPrint {
  const m = measure(evidence, pick, meta.day);
  return {
    name: meta.name.slice(0, 60), endpoint: meta.endpoint, args: { ...meta.args }, day: meta.day, status: meta.status,
    fetched_at: String(meta.fetched_at ?? "").slice(0, 40), n: m.n, hash: m.hash,
    ...(m.lu !== undefined ? { lu: m.lu } : {}),
    ...(meta.unit ? { items: m.items, unit: meta.unit } : {}),
    pick: {
      ...(pick.keep ? { keep: [...pick.keep] } : {}),
      ...(pick.cap ? { cap: { ...pick.cap, ...(pick.cap.fields ? { fields: [...pick.cap.fields] } : {}) } } : {}),
      upto: pick.upto,
      ...(pick.fill ? { fill: pick.fill } : {}),
    },
  };
}

// ---------------------------------------------------------------- 查看时比

/** 台账里读出来的指纹:形状不对的项丢掉(台账写入时校验过,这里防手改) */
function printsOf(raw: unknown): DataPrint[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is DataPrint => {
    const p = x as Partial<DataPrint> | null;
    return !!p && typeof p === "object" && typeof p.name === "string" && typeof p.endpoint === "string" && typeof p.day === "string"
      && !!p.args && typeof p.args === "object" && !Array.isArray(p.args) && typeof p.fetched_at === "string" && typeof p.hash === "string"
      && typeof p.n === "number" && (p.status === "ok" || p.status === "partial" || p.status === "failed")
      && !!p.pick && typeof p.pick === "object" && typeof p.pick.upto === "string";
  });
}

interface Now { at: number; status: PrintStatus; m: Measure }
/** 同一次查看里比过的快照(几版共用) */
export type ChangeMemo = Map<string, Now | null>;

/** 这个单元现在的快照(只读,不取数;资料包的来源都是全市场端点,不带代码);没有、读不了是 null */
function current(dataRoot: string, p: DataPrint): Now | null {
  let snap;
  try {
    snap = readSnapshot<{ envelope?: { status?: unknown; evidence?: unknown } }>(dataRoot, snapshotKey(p.endpoint, "", p.args));
  } catch { return null; }
  if (!snap) return null;
  const at = Date.parse(snap.fetched_at);
  if (!Number.isFinite(at)) return null;
  const env = snap.payload?.envelope;
  const status = statusOf(env?.status);
  return { at, status, m: measure(status === "failed" ? [] : env?.evidence, p.pick, p.day) };
}

/** 参数里带日期的查询:同一份快照键永远是同一天的数据 */
const pinned = (args: Record<string, unknown>) => Object.values(args).some((v) => typeof v === "string" && DATE_ARG.test(v.trim()));
const bjDay = (t: number) => new Date(t + 8 * 3600_000).toISOString().slice(0, 10);

type What = ReviewDataChange["what"];
interface Diff { p: DataPrint; now: Now; what: What }

function diffOf(p: DataPrint, now: Now | null): Diff | null {
  if (!now) return null;
  const then = Date.parse(p.fetched_at);
  // 不比生成时用的那份新:不是后来更新的
  if (!(now.at > then)) return null;
  if (!pinned(p.args) && bjDay(now.at) !== bjDay(then)) return null;
  // 现在反倒不完整、或挑不出用得上的证据:不提示
  if (!now.m.n || (p.status === "ok" && now.status !== "ok")) return null;
  if (!p.n) return { p, now, what: "appeared" };
  if (p.status === "partial" && now.status === "ok") return { p, now, what: "filled" };
  return now.m.hash !== p.hash ? { p, now, what: "updated" } : null;
}

const md = (d: string) => d.slice(5);

/**
 * 一版的指纹和现在的快照比出来的变化(新的先说涨停池,再按资料包的顺序)。
 * - 涨停只数变了的单元并成一句「涨停池补全了(多了 3 只)」:情绪四项、连板天梯、当天读数都带着它,分开说只会念一串名字。
 *   日复盘只并复盘日那天的;周报逐日并,名字前写是哪天。
 * - 其余按中文名并:同名的几个单元(近 10 日读数的十天、周报每天的题材)合成一句,周报写明是哪几天。
 * `memo` 在同一次查看里共用(几版用的多半是同一批快照)。
 */
export function dataChanges(dataRoot: string, raw: unknown, opts: { date: string; dayed: boolean }, memo: ChangeMemo = new Map()): ReviewDataChange[] {
  const diffs: Diff[] = [];
  for (const p of printsOf(raw)) {
    const k = JSON.stringify([p.endpoint, p.args, p.pick, p.day]);
    let now = memo.get(k);
    if (now === undefined) { now = current(dataRoot, p); memo.set(k, now); }
    const d = diffOf(p, now);
    if (d) diffs.push(d);
  }
  const out: ReviewDataChange[] = [];
  const pool = new Map<string, Diff[]>();
  const rest: Diff[] = [];
  for (const d of diffs) {
    const lu = d.now.m.lu;
    if (d.p.lu !== undefined && lu !== undefined && lu !== d.p.lu && (opts.dayed || d.p.day === opts.date)) pool.set(d.p.day, [...(pool.get(d.p.day) ?? []), d]);
    else rest.push(d);
  }
  for (const [day, ds] of [...pool].sort(([a], [b]) => a.localeCompare(b))) {
    // 几个单元的新快照不一定同时到:按最新取到的那份说
    const d = ds.reduce((a, b) => (b.now.at > a.now.at ? b : a));
    const more = d.now.m.lu! - d.p.lu!;
    out.push({ name: `${opts.dayed ? `${md(day)} 的` : ""}涨停池`, what: more > 0 ? "filled" : "updated", more, unit: "只" });
  }
  const groups = new Map<string, Diff[]>();
  for (const d of rest) groups.set(d.p.name, [...(groups.get(d.p.name) ?? []), d]);
  for (const [name, ds] of groups) {
    const what: What = ds.every((d) => d.what === "appeared") ? "appeared" : ds.some((d) => d.what === "filled") ? "filled" : "updated";
    const counted = ds.filter((d) => d.what !== "appeared" && d.p.unit && d.p.items !== undefined);
    const more = counted.reduce((a, d) => a + d.now.m.items - d.p.items!, 0);
    const days = [...new Set(ds.map((d) => d.p.day))].sort().map(md).join("、");
    out.push({
      name: `${opts.dayed ? `${days} 的` : ""}${name}`, what,
      ...(what !== "appeared" && more ? { more, unit: counted[0]!.p.unit! } : {}),
    });
  }
  return out;
}
