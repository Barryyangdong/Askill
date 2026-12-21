/**
 * 守规矩了吗 · 自动对账：挂了「我的模式」的买入，用那个模式在买入前一个交易日收盘后记下的计划判定在规矩内还是规矩外。
 *
 * 依次核对三条（哪条不过就停在哪条，写明依据）：
 * 1. 那天的结论是不是出手（休息日出手 = 规矩外）；
 * 2. 这只票在不在那天「符合规矩的票」里；
 * 3. 买入金额有没有超过每只上限（模式的「每只最多几成」× 自己填的账户规模；没填账户规模这一条不核对，照实写）。
 * 计划缺失（模式还没开始记、那天没记下、挂的模式删了）时不判定，写原因。
 *
 * 纯程序计算、不调用模型。🔴 结果里有买入金额，属于个人交易数据：只在本人请求里由服务端算出、回给本人，不进 AI、不登记页面上下文。
 */
import type { ServiceContext } from "../../service.ts";
import { readRecords, type ModeRecord } from "../mode_records.ts";
import { readBook, readModes, type BookFile, type StoredMode } from "../tactic_modes.ts";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
/** 代码统一成 6 位数字比较（台账里是 600519，计划里也可能带市场前缀） */
export const six = (s: string): string => s.replace(/\D/g, "").slice(-6);

import type { ModeCheck, ModeCheckItem } from "./mode_check_contract.ts";
export type { ModeCheck, ModeCheckItem, Verdict } from "./mode_check_contract.ts";

/** 买入前一个交易日记下的计划：按时记下的优先，没有用账本里按规矩重算的 */
export interface PlanAt { day: string; plan: Json; version: number; replayed: boolean }

const weekday = (d: string) => { const x = new Date(`${d}T00:00:00Z`).getUTCDay(); return x !== 0 && x !== 6; };
function weekdaysBetween(a: string, b: string): string[] {
  const out: string[] = [];
  const d = new Date(`${a}T00:00:00Z`);
  for (;;) {
    d.setUTCDate(d.getUTCDate() + 1);
    const s = d.toISOString().slice(0, 10);
    if (s >= b) return out;
    if (weekday(s)) out.push(s);
  }
}

/**
 * 找买入日 `buyDay` 前一个交易日的计划。交易日以账本的交易日历（真实有行情的日子）和实跑记录为准：
 * 两个已知交易日之间、账本还没算到的工作日，说不清是不是交易日，就当计划缺失（不冤枉、也不放过）。
 */
export function planBefore(buyDay: string, records: readonly ModeRecord[], book: Pick<BookFile, "days" | "calendar" | "as_of"> | null): PlanAt | { reason: string } {
  const recorded = new Map(records.filter((r) => r.kind === "plan" && isObj(r.body.plan)).map((r) => [r.day, r]));
  const days = new Set<string>([...recorded.keys(), ...(book?.calendar ?? []), ...Object.keys(book?.days ?? {})]);
  const prev = [...days].filter((d) => d < buyDay).sort().at(-1);
  if (!prev) return { reason: "买入前模式还没开始记计划" };
  const known = book?.as_of ?? null;
  const gap = weekdaysBetween(prev, buyDay).filter((d) => !known || d > known);
  if (gap.length) return { reason: `买入前一个交易日（${gap.at(-1)}）没有记下的计划` };
  const rec = recorded.get(prev);
  if (rec) return { day: prev, plan: rec.body.plan as Json, version: rec.version, replayed: false };
  const sim = book?.days[prev]?.plan;
  if (isObj(sim)) return { day: prev, plan: sim, version: num(book?.days[prev]?.version) ?? 0, replayed: true };
  return { reason: `${prev} 收盘后没有记下计划` };
}

/** 判定一笔买入。`perStock`：那一版的每只最多几成；`equityBase`：自己填的账户规模（元），没填是 null */
export function judgeBuy(input: {
  mode_id: string; mode_name: string | null; version: number | null; per_stock: number | null;
  buy_day: string; code: string; amount: number | null; equity_base: number | null;
  plan: PlanAt | { reason: string } | null;
}): ModeCheck {
  const base = {
    mode_id: input.mode_id, mode_name: input.mode_name, version: input.version, buy_day: input.buy_day,
    amount: input.amount, per_stock: input.per_stock, limit: null as number | null, plan_day: null as string | null, replayed: false,
  };
  const p = input.plan;
  if (!p || "reason" in p) {
    const reason = !input.mode_name ? "挂的模式已经不在了" : p?.reason ?? "没找到买入前一个交易日的计划";
    return { ...base, verdict: "unknown", reason, checks: [{ key: "plan", ok: null, text: reason }] };
  }
  const dated = { ...base, plan_day: p.day, replayed: p.replayed };
  const checks: ModeCheckItem[] = [];
  const plan = p.plan;
  if (plan.open !== true) {
    const why = str(plan.open_reason);
    checks.push({ key: "action", ok: false, text: `${p.day} 的结论是休息${why ? `（${why}）` : ""}` });
    return { ...dated, verdict: "out", reason: "休息日出手", checks };
  }
  checks.push({ key: "action", ok: true, text: `${p.day} 的结论是出手` });
  const code = six(input.code);
  const listed = (Array.isArray(plan.candidates) ? plan.candidates : []).filter(isObj);
  const hit = listed.find((c) => six(str(c.code)) === code);
  if (!hit) {
    checks.push({ key: "list", ok: false, text: listed.length ? `不在那天 ${listed.length} 只符合规矩的票里` : "那天没有符合规矩的票" });
    return { ...dated, verdict: "out", reason: "不在符合规矩的票里", checks };
  }
  checks.push({ key: "list", ok: true, text: `在那天符合规矩的票里（第 ${num(hit.order) ?? listed.indexOf(hit) + 1} 只）` });
  const per = input.per_stock;
  if (per === null) {
    checks.push({ key: "size", ok: null, text: "模式没定每只上限，金额没核对" });
  } else if (input.equity_base === null) {
    checks.push({ key: "size", ok: null, text: `没填账户规模，每只最多 ${per} 成这条没核对` });
  } else if (input.amount === null) {
    checks.push({ key: "size", ok: null, text: "买入金额算不出来，每只上限没核对" });
  } else {
    const limit = Math.round(input.equity_base * per / 10 * 100) / 100;
    const over = input.amount > limit + 0.005;
    checks.push({ key: "size", ok: !over, text: over ? `买入金额超过每只上限（${per} 成）` : `买入金额没超过每只上限（${per} 成）` });
    if (over) return { ...dated, limit, verdict: "out", reason: "超过每只上限", checks };
    return { ...dated, limit, verdict: "in", reason: "在规矩内", checks };
  }
  return { ...dated, verdict: "in", reason: "在规矩内", checks };
}

/* ---------------- 读模式、批量判定（交易日志用） ---------------- */

export interface BuyToCheck { key: string; mode_id: string; buy_day: string; code: string; amount: number | null }
/** 判定要用的模式数据：我的模式，和被挂到的那几个模式的实跑记录、账本（读一次，判定是同步的） */
export interface ModeSource {
  modes: StoredMode[];
  records: ReadonlyMap<string, ModeRecord[]>;
  books: ReadonlyMap<string, BookFile | null>;
}
export const NO_MODES: ModeSource = { modes: [], records: new Map(), books: new Map() };

export function checkBuys(src: ModeSource, buys: readonly BuyToCheck[], equityBase: number | null): Map<string, ModeCheck> {
  const out = new Map<string, ModeCheck>();
  for (const b of buys) {
    const mode = src.modes.find((m) => m.id === b.mode_id) ?? null;
    if (!mode) {
      out.set(b.key, judgeBuy({ mode_id: b.mode_id, mode_name: null, version: null, per_stock: null, buy_day: b.buy_day, code: b.code, amount: b.amount, equity_base: equityBase, plan: null }));
      continue;
    }
    const plan = planBefore(b.buy_day, src.records.get(mode.id) ?? [], src.books.get(mode.id) ?? null);
    const v = ("version" in plan ? mode.versions.find((x) => x.version === plan.version) : undefined) ?? mode.versions.at(-1)!;
    out.set(b.key, judgeBuy({
      mode_id: mode.id, mode_name: v.name, version: v.version, per_stock: num(v.spec.max_per_stock),
      buy_day: b.buy_day, code: b.code, amount: b.amount, equity_base: equityBase, plan,
    }));
  }
  return out;
}

/** 读我的模式；`used` 是被挂到的模式编号（只读这几个的实跑记录和账本）。没有挂任何模式时也读模式清单（记一笔时选） */
export async function loadModeSource(ctx: ServiceContext, used: readonly string[]): Promise<ModeSource> {
  const store = await readModes(ctx).catch(() => null);
  const modes = store?.modes ?? [];
  const ids = [...new Set(used)].filter((id) => modes.some((m) => m.id === id));
  const records = new Map<string, ModeRecord[]>(), books = new Map<string, BookFile | null>();
  await Promise.all(ids.map(async (id) => {
    const [r, b] = await Promise.all([readRecords(ctx, id).catch(() => [] as ModeRecord[]), readBook(ctx, id).catch(() => null)]);
    records.set(id, r); books.set(id, b);
  }));
  return { modes, records, books };
}
