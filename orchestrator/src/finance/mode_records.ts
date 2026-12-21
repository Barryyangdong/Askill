/**
 * 模式的「实跑记录」：只追加、不改不删的一串条目，每条带上一条的哈希（哈希链），谁改过一眼就看得出来。
 *
 * 三类条目（`kind`）：
 * - `plan`：某天收盘后第一次记下的明天的计划（只算当天真记下的，事后倒推的不算）。`day` 是记下计划的那天（计划给下一个交易日用）。
 * - `fill`：某天按计划模拟的买卖和收盘后的净值。`day` 是成交那天。
 * - `correction`：重算后和首记不一样（行情事后更正、口径升级……）：不改原条目，另记一条写明改前、改后、原因。
 *
 * 存放：用户数据存储（user_store.ts）的记录流 `mode-records`，每个模式一段（段名 = 模式编号），
 * 落在数据根下的 `tactics/records/<模式>.jsonl`（我的模式、内置模式都在这里，只留在本机）。
 * 追加用存储的原子追加（拿到最后一条、编号、写入在同一次操作里）。
 *
 * 🔴 全部是程序按规则算的虚拟账户，不是用户真实的成交、持仓：不进台账、不进 AI。
 */
import crypto from "node:crypto";
import type { ServiceContext } from "../service.ts";
import { declareStreamKind, userStore } from "../user_store.ts";

export const RECORDS_STREAM = "mode-records";
declareStreamKind(RECORDS_STREAM, { dir: "tactics/records", sealed: true, maxBytes: 4 * 1024 * 1024 });

type Json = Record<string, unknown>;
export type RecordKind = "plan" | "fill" | "correction";
export interface ModeRecord {
  /** 从 1 起连续编号 */
  seq: number;
  kind: RecordKind;
  /** plan：记下计划的那天；fill：成交那天；correction：被更正的那条的 day */
  day: string;
  /** 记下时模式是第几版 */
  version: number;
  /** 写进记录的时刻（ISO） */
  at: string;
  body: Json;
  /** 上一条的哈希；第一条是 null */
  prev: string | null;
  hash: string;
}
export type NewRecord = Pick<ModeRecord, "kind" | "day" | "version" | "body">;

const MODE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const checkId = (id: string) => { if (!MODE_ID.test(id)) throw new Error("模式编号不合法"); };

/** 键排好序的 JSON：同一份内容永远得到同一串字 */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Json;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}
export const recordHash = (r: Omit<ModeRecord, "hash">): string =>
  crypto.createHash("sha256").update(canonical({ seq: r.seq, kind: r.kind, day: r.day, version: r.version, at: r.at, body: r.body, prev: r.prev })).digest("hex");

/** 从头核一遍哈希链：编号连续、每条的 prev 等于上一条的 hash、每条的 hash 对得上内容。返回第一处断开的编号 */
export function verifyChain(records: readonly ModeRecord[]): { ok: boolean; broken_at: number | null } {
  let prev: string | null = null;
  for (const [i, r] of records.entries()) {
    if (r.seq !== i + 1 || r.prev !== prev || recordHash(r) !== r.hash) return { ok: false, broken_at: r.seq };
    prev = r.hash;
  }
  return { ok: true, broken_at: null };
}

function chain(last: Pick<ModeRecord, "seq" | "hash"> | null, items: readonly NewRecord[], now: string): ModeRecord[] {
  const out: ModeRecord[] = [];
  let prev = last?.hash ?? null, seq = last?.seq ?? 0;
  for (const it of items) {
    const base = { seq: ++seq, kind: it.kind, day: it.day, version: it.version, at: now, body: it.body, prev };
    const rec = { ...base, hash: recordHash(base) };
    out.push(rec);
    prev = rec.hash;
  }
  return out;
}

const parse = (body: string): ModeRecord | null => { try { return JSON.parse(body) as ModeRecord; } catch { return null; } };

/** 一个模式的全部实跑记录（按编号升序）。写到一半断电留下的半行不算 */
export async function readRecords(ctx: Pick<ServiceContext, "dataRoot">, id: string): Promise<ModeRecord[]> {
  checkId(id);
  const rows = await userStore(ctx.dataRoot).streams.read(RECORDS_STREAM, id);
  return rows.flatMap((r) => { const x = parse(r.body); return x ? [x] : []; });
}

/** 接在最后一条后面追加；返回写进去的条目（带编号和哈希） */
export async function appendRecords(ctx: Pick<ServiceContext, "dataRoot">, id: string, items: readonly NewRecord[], now = new Date()): Promise<ModeRecord[]> {
  checkId(id);
  if (!items.length) return [];
  const at = now.toISOString();
  let made: ModeRecord[] = [];
  await userStore(ctx.dataRoot).streams.appendWith(RECORDS_STREAM, id, (last) => {
    const prev = last === null ? null : parse(last);
    if (last !== null && !prev) throw new Error("实跑记录的最后一条读不出来，先不往后接");
    made = chain(prev, items, at);
    return made.map((r) => JSON.stringify(r));
  });
  return made;
}

/** 彻底删掉一个模式时一起删（只有模式的主人能删自己的；内置模式的不删） */
export async function removeRecords(ctx: Pick<ServiceContext, "dataRoot">, id: string): Promise<void> {
  checkId(id);
  await userStore(ctx.dataRoot).streams.remove(RECORDS_STREAM, id);
}

// ---------------------------------------------------------------- 从账本补记

/** 账本里补记要用的几块（tactic_modes.ts 的 BookFile 的一部分） */
export interface BookLike {
  originals?: Record<string, { plan: Json; version: number; recorded_at: string | null; source: "legacy" | "replay" | "latest"; snapshot?: string; engine?: string }>;
  days: Record<string, Json>;
  steps: Record<string, Json>;
  calendar?: string[];
  as_of: string | null;
}

/** 某天收盘后记下的计划，最晚要在下一个交易日 09:15（开盘集合竞价开始）前记下才算按时；节假日按工作日估（会宽一点，不会冤枉） */
export function planDeadline(day: string, calendar: readonly string[] = []): string {
  const next = calendar.find((d) => d > day) ?? (() => {
    const d = new Date(`${day}T00:00:00Z`);
    do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
    return d.toISOString().slice(0, 10);
  })();
  return `${next}T01:15:00.000Z`;
}

const codesOf = (v: unknown): string[] => (Array.isArray(v) ? v : []).map((x) => (x && typeof x === "object" ? String((x as Json).code ?? "") : "")).filter(Boolean);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round = (v: unknown, n = 2): number | null => { const x = num(v); return x === null ? null : Math.round(x * 10 ** n) / 10 ** n; };

/** 一份计划里拿来核对的几项：出不出手、仓位上限、符合规矩的票（按顺序）、手里的票 */
export function planDigest(plan: Json): Json {
  return { open: plan.open === true, cap_tenths: round(plan.cap_tenths, 2), candidates: codesOf(plan.candidates), holdings: codesOf(plan.holdings) };
}
const trade = (t: unknown): Json => {
  const o = (t && typeof t === "object" ? t : {}) as Json;
  const keep = ["code", "name", "strategy", "strategy_name", "event_date", "buy_date", "price", "shares", "amount", "reason", "return_pct", "pnl", "at", "status"];
  return Object.fromEntries(keep.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
};
/** 一天的成交：资金曲线那一点加当天的买、卖、没买成 */
export function fillOf(step: Json): Json {
  return {
    equity: num(step.equity), day_pnl: num(step.day_pnl), day_return_pct: num(step.day_return_pct), drawdown_pct: num(step.drawdown_pct),
    position_pct: num(step.position_pct), cap: num(step.cap), no_new: step.no_new === true,
    buys: (Array.isArray(step.buys_list) ? step.buys_list : []).map(trade),
    sells: (Array.isArray(step.sells_list) ? step.sells_list : []).map(trade),
    skipped: (Array.isArray(step.skipped_list) ? step.skipped_list : []).map(trade),
  };
}
/** 一天的成交里拿来核对的几项 */
export function fillDigest(fill: Json): Json {
  const t = (v: unknown) => (Array.isArray(v) ? v : []).map((x) => { const o = x as Json; return `${String(o.code ?? "")}@${round(o.price, 3) ?? ""}`; });
  return { equity: round(fill.equity, 0), buys: t(fill.buys), sells: t(fill.sells) };
}

/**
 * 把账本里新出现的东西补进实跑记录（调用方占着这个账本的占位）：
 * 1. 当天真记下的计划（originals 里 source = latest、记录里还没有的）→ plan。第一次补记时把以前留下的一并导入（照原来的记下时刻）。
 * 2. 第一条计划之后、账本里有流水而记录里还没有的交易日 → fill。
 * 3. 已记下的计划 / 成交和账本现在重算出来的对不上，而且还没记过同样的更正 → correction（原条目不动）。
 * 返回新写进去的那几条。
 */
export async function recordBook(ctx: Pick<ServiceContext, "dataRoot">, id: string, book: BookLike, version: number, reason: string, now = new Date()): Promise<ModeRecord[]> {
  const log = await readRecords(ctx, id);
  const items: NewRecord[] = [];
  const plans = new Map(log.filter((r) => r.kind === "plan").map((r) => [r.day, r]));
  const fills = new Map(log.filter((r) => r.kind === "fill").map((r) => [r.day, r]));
  for (const [day, o] of Object.entries(book.originals ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (o.source !== "latest" || plans.has(day)) continue;
    const step = book.steps[day] ?? {};
    const late = !o.recorded_at || o.recorded_at >= planDeadline(day, book.calendar);
    // 第一次补记时一并导入的以前的计划：照原来记下的时刻，标上「导入」
    const imported = !log.length && !!o.recorded_at && now.getTime() - Date.parse(o.recorded_at) > 12 * 3_600_000;
    items.push({ kind: "plan", day, version: o.version, body: {
      plan: o.plan, recorded_at: o.recorded_at, late, ...(imported ? { imported: true } : {}), equity: num(step.equity) ?? num(book.days[day]?.equity),
      ...(o.snapshot ? { snapshot: o.snapshot } : {}), ...(o.engine ? { engine: o.engine } : {}),
    } });
    plans.set(day, { day } as ModeRecord);
  }
  const first = [...plans.keys()].sort()[0];
  if (first) {
    for (const day of Object.keys(book.steps).sort()) {
      if (day <= first || fills.has(day) || (book.as_of && day > book.as_of)) continue;
      items.push({ kind: "fill", day, version, body: fillOf(book.steps[day]!) });
    }
  }
  // 更正：同一条只按「改后」去重，改回去了再记一条
  const latestFix = new Map<number, string>();
  for (const r of log) if (r.kind === "correction") latestFix.set(Number(r.body.ref), canonical(r.body.after));
  // 只更正同一版规矩记下的：换了版本（改了规矩）重算出的不一样是规矩不同，不是当初记错了，旧版的记录原样留着
  for (const r of log) {
    if (r.version !== version) continue;
    if (r.kind === "plan") {
      const current = book.days[r.day]?.plan;
      if (!current || typeof current !== "object") continue;
      const before = planDigest(r.body.plan as Json), after = planDigest(current as Json);
      const seen = latestFix.get(r.seq) ?? canonical(before);
      if (canonical(after) !== seen) items.push({ kind: "correction", day: r.day, version, body: { ref: r.seq, target: "plan", before, after, reason } });
    } else if (r.kind === "fill") {
      const step = book.steps[r.day];
      if (!step) continue;
      const before = fillDigest(r.body), after = fillDigest(fillOf(step));
      const seen = latestFix.get(r.seq) ?? canonical(before);
      if (canonical(after) !== seen) items.push({ kind: "correction", day: r.day, version, body: { ref: r.seq, target: "fill", before, after, reason } });
    }
  }
  return appendRecords(ctx, id, items, now);
}
