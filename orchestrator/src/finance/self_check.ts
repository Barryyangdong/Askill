/**
 * 已知答案的自检:按页面真实读数的同一条路取一遍,和已知答案比对 —— 不只看来源有没有回应,看页面上读到的对不对。
 * - 搜「寒武纪」得到 688256(和搜索框同一条路:POST /tool/search 的处理函数);
 * - 600519 日 K 的最新一根是该有的那天(和个股页同一份 K 线):交易日 09:30 以后是今天,之前是上一交易日;
 * - 上一交易日的「涨停分档」没有缺口、有分档(和复盘页同一个视图);
 * - 涨停 / 炸板 / 跌停 / 昨日涨停池和同花顺沪深名单核对上了(取数层定稿前核对,见 limit_pools.py):
 *   过了下一个交易日 09:00 还没核对上的、最近该定稿的那天按「未核对」定稿的,都算没通过。
 *
 * 交易日 09:20 / 09:35 / 13:05 / 15:10 / 17:30(北京时间)自动跑(定时任务的每一拍顺带看,后台进行,不挡别的事);
 * 任务中心「数据源」可以随时点「立即自检」,命令行 `node orchestrator/src/finance/self_check.ts run`。
 * 每轮结果存 `<数据根>/state/self-checks/<日期>/<时刻>-<怎么跑的>.json`(一轮一个文件,各进程都能读),留 14 天。
 * 没通过的项是告警:任务中心醒目标出,`selfCheckSummary` 给网站版管理后台读。
 *
 * 加一项:写一个函数,`registerSelfCheck({ id, label, run })` 登记(见文件末尾四项)。run 拿到的是当时的北京时间和交易日历,
 * 返回 `{ ok, detail, expected?, got? }`;抛错、超时都按没通过记。
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

import { fetchEndpoint, runToolRequest, type ServiceContext } from "../service.ts";
import { runView } from "../views.ts";
import type { SelfCheckItem, SelfCheckRun, SelfCheckState, SelfCheckSummary, SelfCheckTrigger } from "./contract/sources.ts";
import type { CalendarFacts } from "./session.ts";
import { clockOf, fetchTodayCalendar, isWeekend } from "./shortline/intraday.ts";
import { chartOf } from "./shortline/kline_chart.ts";

export interface SelfCheckEnv {
  ctx: ServiceContext;
  now: Date;
  /** 北京时间的日期和时刻 */
  day: string; hm: string;
  /** 今天的交易日历;没取到是 null(各项自己决定怎么办) */
  calendar: CalendarFacts | null;
  signal: AbortSignal;
}
export interface SelfCheckResult { ok: boolean; detail: string; expected?: string | null; got?: string | null }
export interface SelfCheckDef { id: string; label: string; run: (env: SelfCheckEnv) => Promise<SelfCheckResult> }

/** 交易日自动跑的时刻;到点后 10 分钟内这一轮还没跑过就跑(程序刚启动、上一拍忙也赶得上) */
export const SELF_CHECK_SLOTS = ["09:20", "09:35", "13:05", "15:10", "17:30"] as const;
const SLOT_WINDOW_MIN = 10;
export const SELF_CHECK_KEEP_DAYS = 14;
/** 每一项最多等多久 */
const ITEM_TIMEOUT_MS = 120_000;

const defs: SelfCheckDef[] = [];
const ID = /^[a-z][a-z0-9_]{0,39}$/;

/** 各项走的取数入口(测试换成假的):和页面同一条路 */
export const selfCheckDeps = {
  fetch: fetchEndpoint,
  /** 搜索框:POST /tool/search 的处理函数,按不调用 AI 的方式发(搜索不要 AI) */
  search: (ctx: ServiceContext, query: string, signal: AbortSignal): Promise<unknown> => runToolRequest(ctx, "search", { input: { query }, executionMode: "direct" }, signal),
  /** 个股页、抽屉的日 K */
  chart: chartOf,
  /** 复盘页的视图 */
  view: runView,
};

/** 登记一项自检(id 不能重复) */
export function registerSelfCheck(def: SelfCheckDef): void {
  if (!ID.test(def.id)) throw new Error(`自检项编号不合法:${def.id}`);
  if (defs.some((d) => d.id === def.id)) throw new Error(`自检项重复登记:${def.id}`);
  defs.push(def);
}
export const selfChecks = (): readonly SelfCheckDef[] => defs;

// ---------------------------------------------------------------- 存取

export const selfCheckDir = (dataRoot: string): string => path.join(dataRoot, "state", "self-checks");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const shiftDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function saveRun(dataRoot: string, run: SelfCheckRun): void {
  const dir = path.join(selfCheckDir(dataRoot), run.day);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${run.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(run), { mode: 0o600 });
  fs.renameSync(tmp, file);
  // 14 天以前的整天删掉
  const floor = shiftDay(run.day, -(SELF_CHECK_KEEP_DAYS - 1));
  try {
    for (const d of fs.readdirSync(selfCheckDir(dataRoot))) if (DAY.test(d) && d < floor) fs.rmSync(path.join(selfCheckDir(dataRoot), d), { recursive: true, force: true });
  } catch { /* 清不掉下次再清 */ }
}

function readRun(file: string): SelfCheckRun | null {
  try {
    const r = JSON.parse(fs.readFileSync(file, "utf8")) as SelfCheckRun;
    return r && typeof r.at === "string" && Array.isArray(r.items) ? r : null;
  } catch { return null; }
}

/** 最近 days 天(默认 14 天)的每一轮,新的在前 */
export function selfCheckRuns(dataRoot: string, opts: { days?: number; now?: Date } = {}): SelfCheckRun[] {
  const today = clockOf(opts.now ?? new Date()).day;
  const floor = shiftDay(today, -((opts.days ?? SELF_CHECK_KEEP_DAYS) - 1));
  let days: string[] = [];
  try { days = fs.readdirSync(selfCheckDir(dataRoot)).filter((d) => DAY.test(d) && d >= floor); } catch { return []; }
  const out: SelfCheckRun[] = [];
  for (const d of days) {
    let files: string[] = [];
    try { files = fs.readdirSync(path.join(selfCheckDir(dataRoot), d)).filter((f) => f.endsWith(".json")); } catch { continue; }
    for (const f of files) { const r = readRun(path.join(selfCheckDir(dataRoot), d, f)); if (r) out.push(r); }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** 每一项最近一次的结果和告警(任务中心、网站版管理后台读这一份) */
export function selfCheckSummary(dataRoot: string, now = new Date()): SelfCheckSummary {
  const runs = selfCheckRuns(dataRoot, { now });
  const latest = new Map<string, SelfCheckState>();
  for (const run of runs) {
    for (const it of run.items) {
      if (latest.has(it.id)) continue;
      latest.set(it.id, { id: it.id, label: it.label, ok: it.ok, at: run.at, detail: it.detail, expected: it.expected, got: it.got, trigger: run.trigger, slot: run.slot });
    }
  }
  const checks: SelfCheckState[] = defs.map((d) => latest.get(d.id) ?? { id: d.id, label: d.label, ok: null, at: null, detail: "还没跑过", expected: null, got: null, trigger: null, slot: null });
  // 不再登记的旧项不算(改了名或删掉的)
  const failing = checks.filter((c) => c.ok === false);
  return { checks, failing, alarm: failing.length > 0, last_run_at: runs[0]?.at ?? null, slots: [...SELF_CHECK_SLOTS] };
}

// ---------------------------------------------------------------- 跑

async function withTimeout<T>(ms: number, outer: AbortSignal, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  const signal = AbortSignal.any([outer, ctl.signal]);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new Error(`超过 ${Math.round(ms / 1000)} 秒没回来`)); }, ms); timer.unref?.(); });
  try { return await Promise.race([fn(signal), timeout]); } finally { clearTimeout(timer); }
}

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 200) || "原因不明";

/** 今天的交易日历;没取到是 null */
async function calendarOf(ctx: ServiceContext, day: string, signal: AbortSignal): Promise<CalendarFacts | null> {
  try { return await fetchTodayCalendar(ctx, day, selfCheckDeps.fetch, signal); } catch { return null; }
}

/** 跑一轮(登记的全部项,或 only 里的那几项),存下来并返回。calendar 不给就现取 */
export async function runSelfChecks(ctx: ServiceContext, opts: { trigger: SelfCheckTrigger; slot?: string | null; now?: Date; signal?: AbortSignal; only?: readonly string[]; calendar?: CalendarFacts | null }): Promise<SelfCheckRun> {
  const now = opts.now ?? new Date();
  const { day, hm, hms } = clockOf(now);
  const signal = opts.signal ?? new AbortController().signal;
  const calendar = opts.calendar !== undefined ? opts.calendar : await calendarOf(ctx, day, signal);
  const env: SelfCheckEnv = { ctx, now, day, hm, calendar, signal };
  const picked = defs.filter((d) => !opts.only || opts.only.includes(d.id));
  const items: SelfCheckItem[] = await Promise.all(picked.map(async (d): Promise<SelfCheckItem> => {
    const t0 = Date.now();
    try {
      const r = await withTimeout(ITEM_TIMEOUT_MS, signal, (s) => d.run({ ...env, signal: s }));
      return { id: d.id, label: d.label, ok: r.ok === true, detail: r.detail, expected: r.expected ?? null, got: r.got ?? null, ms: Date.now() - t0 };
    } catch (e) {
      return { id: d.id, label: d.label, ok: false, detail: `没跑完:${reasonOf(e)}`, expected: null, got: null, ms: Date.now() - t0 };
    }
  }));
  const slot = opts.slot ?? null;
  const run: SelfCheckRun = {
    id: `${hms.replaceAll(":", "")}-${opts.trigger}${slot ? `-${slot.replace(":", "")}` : ""}-${randomBytes(3).toString("hex")}`,
    at: now.toISOString(), day, slot, trigger: opts.trigger, ok: items.every((i) => i.ok), items,
  };
  try { saveRun(ctx.dataRoot, run); } catch { /* 存不下照样把这一轮的结果交回去 */ }
  return run;
}

/** 此刻落在哪个自动跑的时刻里(到点后 10 分钟内) */
export function selfCheckSlotDue(hm: string): string | null {
  const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const m = min(hm);
  return SELF_CHECK_SLOTS.find((s) => m >= min(s) && m < min(s) + SLOT_WINDOW_MIN) ?? null;
}

const slotDone = (dataRoot: string, day: string, slot: string): boolean => {
  try { return fs.readdirSync(path.join(selfCheckDir(dataRoot), day)).some((f) => f.includes(`-schedule-${slot.replace(":", "")}-`)); } catch { return false; }
};
const kicked = new Set<string>();
const running = new Set<string>();
const BUDGET_MS = 5 * 60_000;

/**
 * 定时任务每一拍调一次:到了自动跑的时刻、今天这一轮还没跑过,就在后台跑一轮(不等它)。非交易日不跑;
 * 交易日历没取到时(周末除外)照样跑,各项自己写明「交易日历没取到」。只按真实时钟跑(模拟时钟下不去碰上游;wallClock 测试用)。
 */
export function kickSelfCheck(ctx: ServiceContext, opts: { now?: Date; log?: (line: string) => void; wallClock?: () => number } = {}): Promise<SelfCheckRun | null> | null {
  const now = opts.now ?? new Date();
  if (Math.abs(now.getTime() - (opts.wallClock ?? Date.now)()) > 10 * 60_000) return null;
  const { day, hm } = clockOf(now);
  const slot = selfCheckSlotDue(hm);
  if (!slot) return null;
  const key = `${ctx.dataRoot}|${day}|${slot}`;
  if (kicked.has(key) || running.has(ctx.dataRoot)) return null;
  kicked.add(key);
  if (kicked.size > 200) for (const k of [...kicked].slice(0, 100)) kicked.delete(k);
  if (slotDone(ctx.dataRoot, day, slot)) return null;
  running.add(ctx.dataRoot);
  const log = opts.log ?? ((line: string) => console.error(line));
  const signal = AbortSignal.timeout(BUDGET_MS);
  const job = (async () => {
    const calendar = await calendarOf(ctx, day, signal);
    if (calendar ? !calendar.is_today_trading_day : isWeekend(day)) return null;
    return runSelfChecks(ctx, { trigger: "schedule", slot, now, signal, calendar });
  })().then((r) => {
    if (r && !r.ok) log(`[notify] ${day} ${slot} 自检没通过:${r.items.filter((i) => !i.ok).map((i) => `${i.label}(${i.detail})`).join(";").slice(0, 300)}`);
    return r;
  }, (e) => { log(`[notify] ${day} ${slot} 自检出错:${reasonOf(e)}`); return null; }).finally(() => running.delete(ctx.dataRoot));
  return job;
}

/** 测试用 */
export function resetSelfCheckState(): void { kicked.clear(); running.clear(); }

// ---------------------------------------------------------------- 四项

const SEARCH_QUERY = "寒武纪";
const SEARCH_EXPECT = "688256";
registerSelfCheck({
  id: "search_known_name", label: `搜「${SEARCH_QUERY}」能找到 ${SEARCH_EXPECT}`,
  run: async ({ ctx, signal }) => {
    const out = await selfCheckDeps.search(ctx, SEARCH_QUERY, signal) as { ok?: unknown; error?: unknown; result?: { matches?: { symbol?: unknown; name?: unknown }[]; source?: unknown } };
    if (out?.ok !== true) return { ok: false, detail: `搜索没跑通:${typeof out?.error === "string" ? out.error : "原因不明"}`, expected: SEARCH_EXPECT, got: null };
    const matches = Array.isArray(out.result?.matches) ? out.result.matches : [];
    const via = typeof out.result?.source === "string" ? `(${out.result.source})` : "";
    const hit = matches.find((m) => m.symbol === SEARCH_EXPECT);
    if (hit) return { ok: true, detail: `找到 ${SEARCH_EXPECT} ${String(hit.name ?? "")}${via}`, expected: SEARCH_EXPECT, got: SEARCH_EXPECT };
    return {
      ok: false, expected: SEARCH_EXPECT, got: typeof matches[0]?.symbol === "string" ? matches[0].symbol : null,
      detail: matches.length ? `只找到 ${matches.slice(0, 3).map((m) => `${String(m.symbol)} ${String(m.name ?? "")}`).join("、")}${via},没有 ${SEARCH_EXPECT}` : `一个都没找到${via}`,
    };
  },
});

const KLINE_SIX = "600519";
registerSelfCheck({
  id: "daily_kline_latest", label: `${KLINE_SIX} 日 K 最新一根是该有的那天`,
  run: async ({ ctx, now, day, hm, calendar, signal }) => {
    if (!calendar) return { ok: false, detail: "交易日历没取到,判断不了最新一根该是哪天" };
    // 交易日 09:30 以后最新一根是今天,之前是上一交易日;09:25–09:30 集合竞价刚出,两天都算对;非交易日是最近一个交易日
    const want = !calendar.is_today_trading_day ? [calendar.last_trading_day]
      : hm >= "09:30" ? [day] : hm >= "09:25" ? [day, calendar.previous_trading_day] : [calendar.previous_trading_day];
    // 个股页、抽屉日 K 读的就是这一份(kline_chart.ts,缓存够新就用缓存)
    const r = await selfCheckDeps.chart(ctx, { six: KLINE_SIX, exchange: "SH", period: "day", adjust: "qfq" }, { signal, now });
    if (!r.ok) return { ok: false, detail: `日 K 没取到:${r.error}`, expected: want.join(" 或 "), got: null };
    const last = typeof r.result.last === "string" ? r.result.last : null;
    if (last && want.includes(last)) return { ok: true, detail: `最新一根是 ${last}`, expected: want.join(" 或 "), got: last };
    return { ok: false, detail: last ? `最新一根是 ${last},应该是 ${want.join(" 或 ")}` : "日 K 里没有日期", expected: want.join(" 或 "), got: last };
  },
});

registerSelfCheck({
  id: "limit_tiers_prev_day", label: "上一交易日的涨停分档没有缺口",
  run: async ({ ctx, calendar, signal }) => {
    if (!calendar) return { ok: false, detail: "交易日历没取到,不知道上一交易日是哪天" };
    const date = calendar.is_today_trading_day ? calendar.previous_trading_day : calendar.last_trading_day;
    // 复盘页读的就是这个视图(定稿的从复盘数据仓直接回)
    const r = await selfCheckDeps.view(ctx, "review_tiers", { date }, signal) as { gaps?: unknown; groups?: unknown; total?: unknown };
    const gaps = Array.isArray(r?.gaps) ? r.gaps.map(String) : null;
    const groups = Array.isArray(r?.groups) ? r.groups.length : 0;
    if (gaps === null) return { ok: false, detail: `${date} 的涨停分档读不出`, expected: "没有缺口", got: null };
    if (gaps.length) return { ok: false, detail: `${date}:${gaps.join(";")}`, expected: "没有缺口", got: `${gaps.length} 处缺口` };
    if (!groups) return { ok: false, detail: `${date} 的涨停分档一组都没有`, expected: "有分档", got: "0 组" };
    return { ok: true, detail: `${date} 分成 ${groups} 组${typeof r.total === "number" ? `,涨停 ${r.total} 只` : ""}`, expected: "没有缺口", got: `${groups} 组` };
  },
});

// 涨停 / 炸板 / 跌停 / 昨日涨停池定稿前和同花顺沪深名单逐只核对(取数层 limit_pools.py):核对不上、还没核对的日子留在
// <数据根>/shortline/day-pools/pending/<日期>-<接口>.json(10 分钟后再取再核对),核对上了才存定稿、删掉这份。
// 只读这两处文件,不取数:定稿由复盘页、夜里备数时的正常读数带动。
const POOL_LABEL: Record<string, string> = { getTopicZTPool: "涨停池", getTopicZBPool: "炸板池", getTopicDTPool: "跌停池", getYesterdayZTPool: "昨日涨停池" };
const isoOf = (d8: string) => `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6, 8)}`;
interface PoolDoc { endpoint?: unknown; date?: unknown; verdict?: unknown; since?: unknown; notes?: unknown; checked?: { result?: unknown } }
const readPoolDoc = (file: string): PoolDoc | null => {
  try { const d = JSON.parse(fs.readFileSync(file, "utf8")) as unknown; return d && typeof d === "object" ? d as PoolDoc : null; } catch { return null; }
};
const firstNote = (d: PoolDoc) => (Array.isArray(d.notes) ? d.notes.find((n): n is string => typeof n === "string" && n.trim() !== "") : undefined) ?? "";

registerSelfCheck({
  id: "limit_pools_checked", label: "涨停池和同花顺沪深名单核对上了",
  run: async ({ ctx, day, hm, calendar }) => {
    if (!calendar) return { ok: false, detail: "交易日历没取到,判断不了哪天该核对完" };
    const root = path.join(ctx.dataRoot, "shortline", "day-pools");
    // 还在等核对的:过了「下一个交易日 9:00」的没通过(这一天早于上一交易日,或就是上一交易日、今天是交易日且过了 9:00)
    let names: string[] = [];
    try { names = fs.readdirSync(path.join(root, "pending")).filter((n) => /^\d{8}-\w+\.json$/.test(n)).sort(); } catch { /* 没有在等的 */ }
    const overdue: string[] = [], waiting: string[] = [];
    for (const name of names) {
      const d = readPoolDoc(path.join(root, "pending", name));
      if (!d || typeof d.date !== "string" || typeof d.endpoint !== "string" || !POOL_LABEL[d.endpoint]) continue;
      const date = isoOf(d.date);
      const late = date < calendar.previous_trading_day || (date === calendar.previous_trading_day && calendar.is_today_trading_day && hm >= "09:00");
      const line = `${date} ${POOL_LABEL[d.endpoint]}:${firstNote(d) || (d.verdict === "em_short" ? "东财比同花顺少" : "还没核对")}`;
      (late ? overdue : waiting).push(line);
    }
    // 最近一个该定稿的交易日(交易日 17:00 以后是今天):按「未核对」定稿的报出来(同花顺一直没取到,到点按东财的存了)
    const settled = calendar.is_today_trading_day ? (hm >= "17:00" ? day : calendar.previous_trading_day) : calendar.last_trading_day;
    const d8 = settled.replaceAll("-", "");
    const unchecked = Object.entries(POOL_LABEL).flatMap(([ep, label]) => {
      const doc = readPoolDoc(path.join(root, d8.slice(0, 4), `${d8}-${ep}.json`));
      return doc?.checked?.result === "unchecked" ? [`${settled} ${label}按未核对定稿`] : [];
    });
    const bad = [...overdue, ...unchecked];
    if (bad.length) return { ok: false, detail: `${bad.join(";")}${waiting.length ? `;另有 ${waiting.length} 份还在等核对` : ""}`, expected: "核对上了", got: `${bad.length} 份没核对上` };
    if (waiting.length) return { ok: true, detail: `${waiting.join(";")}(下一个交易日 9:00 前会再核对)`, expected: "核对上了", got: `${waiting.length} 份在等` };
    return { ok: true, detail: `没有在等核对的;${settled} 定稿的池子都核对过`, expected: "核对上了", got: "都核对上了" };
  },
});

// ---------------------------------------------------------------- 命令行

function isEntry(argv1: string | undefined): boolean {
  return !!argv1 && path.resolve(argv1) === fileURLToPath(import.meta.url);
}

async function cli(argv: string[]): Promise<number> {
  const i = argv.indexOf("--data-root");
  const env = i >= 0 && argv[i + 1] ? { ...process.env, VRA_DATA_ROOT: path.resolve(argv[i + 1]!) } : process.env;
  const cmd = argv[0] ?? "run";
  // 命令行也是入口:先把插件和视图登记好(涨停分档那一项要用复盘的视图)
  await import("./register_tasks.ts");
  const { serviceContext } = await import("../service.ts");
  const ctx = serviceContext({ env });
  const print = (s: SelfCheckSummary) => {
    for (const c of s.checks) console.log(`${c.ok === null ? "—— 还没跑过" : c.ok ? "通过" : "没通过"}  ${c.label}${c.at ? `  (${c.at})` : ""}\n      ${c.detail}`);
  };
  if (cmd === "run") {
    const run = await runSelfChecks(ctx, { trigger: "cli" });
    print(selfCheckSummary(ctx.dataRoot));
    return run.ok ? 0 : 1;
  }
  if (cmd === "status") { print(selfCheckSummary(ctx.dataRoot)); return 0; }
  console.error("用法:node orchestrator/src/finance/self_check.ts run | status  [--data-root <dir>]");
  return 2;
}

if (isEntry(process.argv[1])) cli(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e); process.exit(3); });
