/**
 * 模式（研究 → 模式研究 → 模式）：几条战法加仓位、名额、风控，合成一个虚拟账户。
 *
 * 怎么校验、怎么回测、账本和次日计划怎么算，都在 Python 侧（`backtest/tactics/portfolio.py`，契约见
 * `backtest/tactics/CONTRACT.md` 第 7、8 节）。这里只做：存模式和版本、把对「我的战法」的引用换成完整规则再交给 Python、
 * 起回测、把账本一天一天接着记下去并落盘。
 *
 * - 接在视图 `tactics` 上：读取多一个 `modes`；动作 `mode_save / mode_delete / mode_toggle / mode_run / mode_run_get /
 *   mode_runs / mode_book_get / mode_book_refresh`。
 * - 存储：`<数据根>/tactics/modes.json`（模式与版本只追加、回测摘要、账本摘要）、
 *   `tactics/mode-runs/<模式>/<runId>.json`（完整报告，每个模式留最近 20 次）、
 *   `tactics/books/<模式>.json`（虚拟账本：算它时用的设置、不透明的 state、每天的账本与次日计划）。
 *
 * 🔴 全部是程序按用户规则算的模拟数据，和用户真实的成交、持仓分开存：不进台账、不建台账种类。
 * 🔴 不登记成垂类工具（理由同 `tactics.ts`）：模型拿不到模式、账本、候选和持仓计划，也触发不了回测。
 */
import fs from "node:fs";
import crypto from "node:crypto";
import { safePath, type ServiceContext } from "../service.ts";
import { redact } from "../service_redact.ts";
import { ownershipHeld, tryAcquireOwnershipIn, withOwnershipLock } from "../process_ownership.ts";
import type { JobContext, JobResult } from "../notify.ts";
import {
  DAY_RE, MAX_CONCURRENT_RUNS, QUICK_TIMEOUT_MS, RUN_TIMEOUT_MS, checkSettings, fail, inFlight, newRunId, numOrNull, panelUpdating, py, readStore,
  strOrNull, tacticsModeHooks, tacticsView, why, writeJson,
  type Preset, type PyReply, type RuleLine, type RunSettings, type RunStatus, type Store, type TacticError,
} from "./tactics.ts";

// ---------------------------------------------------------------- 形状（与 desktop/.../lib/tactics.ts 同一份）

type Json = Record<string, unknown>;
/** 模式里的一条战法指到哪：我的战法的某个版本，或一条预设 */
export type StrategyRef = { kind: "tactic"; id: string; version: number } | { kind: "preset"; id: string };
/** 页面交来、也是存下来的模式：战法写成引用，其余字段照契约第 7 节（由 Python 校验和补默认值） */
export interface ModeSpec extends Json { name: string; strategies: (Json & { ref: StrategyRef })[] }
interface ModeVersion { version: number; created_at: string; name: string; spec: ModeSpec; rules_text: string[]; rules: RuleLine[] }
interface StoredMode { id: string; versions: ModeVersion[] }
export interface ModeRunSettings extends RunSettings { capital: number }
export interface ModeRunSummary {
  run_id: string; mode_id: string; mode_version: number; name: string; status: RunStatus; started_at: string; finished_at: string | null;
  settings: ModeRunSettings; stats: Json | null;
  /** 资金口径的几项：初始、期末、累计收益、最大回撤 */
  capital: { initial: number | null; final: number | null; total_return_pct: number | null; max_drawdown_pct: number | null } | null;
  range: { start: string; end: string } | null; trading_days: number | null; data_as_of: string | null;
  refused: { reason: string; remedy: string } | null; error: string | null;
  /** 这次回测时库里的情况（某条战法停用了没参与……） */
  notes: string[];
}
interface StoredModeRun extends ModeRunSummary { rules_text: string[]; report: Json | null }
export interface ModeRunRecord extends StoredModeRun {
  previous: ModeRunSummary | null;
  /** 各战法拆分那一行能跳到哪份战法报告：没有回测过是 null */
  links: { index: number; kind: "tactic" | "preset"; id: string; run_id: string | null }[];
  samples_omitted: boolean;
}
/** 账本摘要：设置（用户定的）加最近一次记到哪（程序算的）。完整的每日账本在 books/<模式>.json */
export interface BookSummary {
  enabled: boolean; start: string; capital: number; commission_bps: number; slippage_pct: number; enabled_at: string;
  mode_version: number | null; as_of: string | null; days: number | null;
  equity: number | null; day_pnl: number | null; total_pnl: number | null; total_pnl_pct: number | null; position_pct: number | null; holdings: number | null;
  updated_at: string | null;
  /** 上一次没记成的原因（引用的战法删了、Python 拒绝……） */
  error: string | null;
  /** 该记而还没记的原因（面板还没到当天） */
  pending: string | null;
  /** 最近一次记账时库里的情况（某条战法在战法库里停用了，没参与……） */
  notes: string[];
  /** 最近一次从头重算：什么时候、为什么 */
  reset: { at: string; reason: string } | null;
}
interface ModeStore { schema: 1; modes: StoredMode[]; runs: Record<string, ModeRunSummary[]>; books: Record<string, BookSummary> }
interface BookFile {
  schema: 1; mode_id: string; fingerprint: string; mode_version: number; start: string; capital: number; commission_bps: number; slippage_pct: number;
  state: unknown; as_of: string | null; days: Record<string, Json>; updated_at: string;
}
export type RefState = "ok" | "stale" | "disabled" | "deleted" | "missing_version";
export interface RefInfo { index: number; kind: "tactic" | "preset"; id: string; version: number | null; name: string; latest_version: number | null; state: RefState; enabled: boolean }
export interface ModeView {
  id: string; version: number; name: string; versions: ModeVersion[]; refs: RefInfo[]; problems: string[];
  last_run: ModeRunSummary | null; run_count: number; running: boolean;
  book: (BookSummary & { updating: boolean }) | null;
}

/** 模式最多多少个 */
export const MAX_MODES = 20;
/** 每个模式留最近多少次回测 */
export const MAX_RUNS_PER_MODE = 20;
/** 每个账本留最近多少个交易日的每日账本 */
export const MAX_BOOK_DAYS = 250;
/** 一次最多逐日补多少个工作日的账本；更早的直接算到那天（账户数字不受影响，只是那几天的每日账本不单独留） */
export const BOOK_STEP_DAYS = 40;
const BOOK_STEP_TIMEOUT_MS = 120_000;
const DEFAULT_CAPITAL = 200_000;
const RESET_REASON = "规则变了，账本已从开始记账日重算";

// ---------------------------------------------------------------- 存储

const modesFile = (ctx: ServiceContext) => safePath(ctx, "tactics", "modes.json");
const modesLock = (ctx: ServiceContext) => safePath(ctx, "tactics", "modes.json.owner");
const runsRoot = (ctx: ServiceContext) => safePath(ctx, "tactics", "mode-runs");
const runDir = (ctx: ServiceContext, id: string) => safePath(ctx, "tactics", "mode-runs", id);
/** 一个模式同时只跑一个回测（内核锁，进程被强杀时立即释放） */
const runLock = (ctx: ServiceContext, id: string) => safePath(ctx, "tactics", "mode-runs", id, "run.owner");
const runFile = (ctx: ServiceContext, id: string, runId: string) => safePath(ctx, "tactics", "mode-runs", id, `${runId}.json`);
const bookFile = (ctx: ServiceContext, id: string) => safePath(ctx, "tactics", "books", `${id}.json`);
/** 一个账本同时只有一个进程在记：页面点的（本机 API 进程）和收盘后的定时任务（后台进程）互相看得到 */
const bookLock = (ctx: ServiceContext, id: string) => safePath(ctx, "tactics", "books", `${id}.owner`);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PRESET_ID_RE = /^[a-z][a-z0-9_]{0,39}$/;
const RUN_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/;

function readModes(ctx: ServiceContext): ModeStore {
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(modesFile(ctx), "utf8")); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { schema: 1, modes: [], runs: {}, books: {} };
    throw e;   // 文件坏了要让人看见，不能当成「没有模式」再把它覆盖掉
  }
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<ModeStore>;
  return {
    schema: 1, modes: Array.isArray(s.modes) ? s.modes : [],
    runs: s.runs && typeof s.runs === "object" ? s.runs : {}, books: s.books && typeof s.books === "object" ? s.books : {},
  };
}

function mutate<T>(ctx: ServiceContext, fn: (s: ModeStore) => T): T {
  return withOwnershipLock(modesLock(ctx), () => { const s = readModes(ctx); const out = fn(s); writeJson(modesFile(ctx), s); return out; });
}

function readBook(ctx: ServiceContext, id: string): BookFile | null {
  try { return JSON.parse(fs.readFileSync(bookFile(ctx, id), "utf8")) as BookFile; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}

const modeId = (v: unknown): string => (typeof v === "string" && UUID_RE.test(v) ? v : fail("模式不存在"));
const INTERRUPTED = "服务中途重启，这次回测没跑完";
/** 记录写着「在跑」而回测锁没人拿着：跑它的进程已经没了，照实当成失败给出去（只在读时换，不落盘） */
function settled<T extends ModeRunSummary>(ctx: ServiceContext, run: T): T {
  if (run.status !== "running" || ownershipHeld(runLock(ctx, run.mode_id))) return run;
  return { ...run, status: "failed", error: INTERRUPTED };
}

// ---------------------------------------------------------------- 引用 → 完整规则

const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const STRATEGY_FIELDS = ["enabled", "pick_cap", "lot", "gate", "reserve"] as const;

/** 页面交来的引用长得对不对；对的话原样返回，不对返回 null */
function refOf(v: unknown): StrategyRef | null {
  if (!isObj(v)) return null;
  if (v.kind === "preset" && typeof v.id === "string" && PRESET_ID_RE.test(v.id)) return { kind: "preset", id: v.id };
  if (v.kind === "tactic" && typeof v.id === "string" && UUID_RE.test(v.id) && Number.isInteger(v.version) && Number(v.version) > 0) return { kind: "tactic", id: v.id, version: Number(v.version) };
  return null;
}

interface Resolved {
  /** 交给 Python 的模式：引用已换成完整规则 */
  mode: Json;
  refs: (StrategyRef | null)[];
  /** 换不了的引用（战法删了、那个版本没有了、没选战法）：有一条就不能跑 */
  errors: TacticError[];
  /** 能跑但要让人知道的（某条战法在战法库里停用了，这次不参与） */
  notes: string[];
}

/**
 * 把模式里对「我的战法」的引用换成那个版本的完整规则（Python 读不到服务端存的战法）；预设交给 Python 自己取。
 * `live` = 按库里现在的启停：战法库里停用的那条，这次按停用处理（不参与、不占预留）。保存时不看这个，存用户自己勾的。
 */
export function resolveMode(spec: unknown, tactics: Store, live: boolean): Resolved {
  if (!isObj(spec)) fail("请提供模式");
  const errors: TacticError[] = [];
  const notes: string[] = [];
  const refs: (StrategyRef | null)[] = [];
  const list = spec.strategies;
  if (!Array.isArray(list)) return { mode: { ...spec }, refs, errors, notes };   // 形状不对：交给 Python 报到 strategies 上
  const strategies = list.map((raw, i) => {
    const s = isObj(raw) ? raw : {};
    const ref = refOf(s.ref);
    refs.push(ref);
    const rest: Json = {};
    for (const k of STRATEGY_FIELDS) if (s[k] !== undefined) rest[k] = s[k];
    if (!ref) { errors.push({ path: `strategies[${i}]`, message: "这一条还没选战法" }); return rest; }
    if (ref.kind === "preset") return { preset: ref.id, ...rest };
    const stored = tactics.tactics.find((t) => t.id === ref.id);
    if (!stored) { errors.push({ path: `strategies[${i}]`, message: "引用的战法已经删掉了，换一条或把这一条移除" }); return rest; }
    const version = stored.versions.find((v) => v.version === ref.version);
    if (!version) { errors.push({ path: `strategies[${i}]`, message: `「${stored.versions.at(-1)?.name ?? "战法"}」没有 v${ref.version} 这个版本` }); return rest; }
    if (live && !stored.enabled && rest.enabled !== false) {
      notes.push(`「${version.name}」在战法库里停用了，这次不参与`);
      rest.enabled = false;
    }
    return { id: ref.id, version: ref.version, tactic: version.tactic, ...rest };
  });
  return { mode: { ...spec, strategies }, refs, errors, notes };
}

/** 模式里每条战法现在的情况：名称、库里最新到第几版、删了没有、停用了没有 */
function refInfos(spec: ModeSpec, tactics: Store, presets: Preset[]): RefInfo[] {
  return (Array.isArray(spec.strategies) ? spec.strategies : []).map((s, index): RefInfo => {
    const ref = refOf(s.ref);
    const enabled = s.enabled !== false;
    if (!ref) return { index, kind: "tactic", id: "", version: null, name: "没选战法", latest_version: null, state: "deleted", enabled };
    if (ref.kind === "preset") {
      const p = presets.find((x) => x.id === ref.id);
      return { index, kind: "preset", id: ref.id, version: null, name: typeof p?.tactic?.name === "string" ? p.tactic.name : ref.id, latest_version: null, state: "ok", enabled };
    }
    const stored = tactics.tactics.find((t) => t.id === ref.id);
    if (!stored) return { index, kind: "tactic", id: ref.id, version: ref.version, name: "已删除的战法", latest_version: null, state: "deleted", enabled };
    const latest = stored.versions.at(-1)!;
    const mine = stored.versions.find((v) => v.version === ref.version);
    const state: RefState = !mine ? "missing_version" : !stored.enabled ? "disabled" : latest.version !== ref.version ? "stale" : "ok";
    return { index, kind: "tactic", id: ref.id, version: ref.version, name: mine?.name ?? latest.name, latest_version: latest.version, state, enabled };
  });
}

function refProblems(refs: RefInfo[]): string[] {
  const out: string[] = [];
  for (const r of refs) {
    if (r.state === "deleted") out.push(`第 ${r.index + 1} 条引用的战法已经删掉了：回测和记账都跑不了，编辑模式把它换掉或移除`);
    else if (r.state === "missing_version") out.push(`「${r.name}」没有 v${r.version} 这个版本：编辑模式重新选一次`);
    else if (r.state === "disabled" && r.enabled) out.push(`「${r.name}」在战法库里停用了：回测和记账里这一条不参与`);
    else if (r.state === "stale") out.push(`「${r.name}」已经改到 v${r.latest_version}，模式用的还是 v${r.version}`);
  }
  return out;
}

// ---------------------------------------------------------------- 视图

function modesView(ctx: ServiceContext, tactics: Store, presets: Preset[]): ModeView[] {
  const store = readModes(ctx);
  return store.modes.map((m) => {
    const latest = m.versions.at(-1)!;
    const runs = (store.runs[m.id] ?? []).map((r) => settled(ctx, r));
    const refs = refInfos(latest.spec, tactics, presets);
    const book = store.books[m.id];
    return {
      id: m.id, version: latest.version, name: latest.name, versions: m.versions, refs, problems: refProblems(refs),
      last_run: runs.at(-1) ?? null, run_count: runs.length, running: runs.some((r) => r.status === "running"),
      book: book ? { ...book, updating: ownershipHeld(bookLock(ctx, m.id)) } : null,
    };
  });
}

// ---------------------------------------------------------------- 增删改

async function save(ctx: ServiceContext, body: Json, signal: AbortSignal) {
  const id = body.id === undefined || body.id === null ? null : modeId(body.id);
  if (!Number.isInteger(body.base_version) || Number(body.base_version) < 0) fail("缺少 base_version");
  const resolved = resolveMode(body.mode, readStore(ctx), false);
  if (resolved.errors.length) return { ok: false as const, errors: resolved.errors };
  const r = await py(ctx, { action: "mode_validate", mode: resolved.mode }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!r.ok) fail(`模式校验没跑成，没有保存：${why(r)}`, "tactics_unavailable");
  const errors = Array.isArray(r.result.errors) ? (r.result.errors as TacticError[]).map((e) => ({ path: String(e?.path ?? ""), message: String(e?.message ?? "") })) : [];
  if (r.result.valid !== true) return { ok: false as const, errors: errors.length ? errors : [{ path: "", message: "模式没通过校验" }] };
  const normal = r.result.mode;
  if (!isObj(normal) || !Array.isArray(normal.strategies) || normal.strategies.length !== resolved.refs.length) fail("模式校验没给出补完的模式，没有保存", "tactics_unavailable");
  // 存的是 Python 补完默认值的模式，战法那几条换回引用：完整规则以战法库里那个版本为准，不在模式里再存一份
  const spec: ModeSpec = {
    ...normal, name: typeof normal.name === "string" ? normal.name : "",
    strategies: (normal.strategies as Json[]).map((n, i) => {
      const item: Json & { ref: StrategyRef } = { ref: resolved.refs[i]! };
      for (const k of STRATEGY_FIELDS) if (n[k] !== undefined) item[k] = n[k];
      return item;
    }),
  };
  const now = new Date().toISOString();
  const made: Omit<ModeVersion, "version"> = {
    created_at: now, name: spec.name, spec,
    rules_text: Array.isArray(r.result.rules_text) ? (r.result.rules_text as unknown[]).map(String) : [],
    rules: Array.isArray(r.result.rules) ? (r.result.rules as RuleLine[]).map((x) => ({ section: String(x?.section ?? ""), text: String(x?.text ?? "") })) : [],
  };
  const saved = mutate(ctx, (store) => {
    const existing = id ? store.modes.find((m) => m.id === id) : undefined;
    if (id && !existing) fail("这个模式已经不在了，刷新后再试");
    const have = existing?.versions.at(-1)?.version ?? 0;
    // 乐观锁：页面是照着 base_version 那一版改的，期间别处存过新版本就不能盖上去
    if (have !== body.base_version) fail("模式已经有更新的版本，刷新后再保存", "tactic_conflict");
    if (existing) { existing.versions.push({ version: have + 1, ...made }); return { id: existing.id, version: have + 1 }; }
    if (store.modes.length >= MAX_MODES) fail(`模式最多 ${MAX_MODES} 个，先删掉不用的`);
    const created: StoredMode = { id: crypto.randomUUID(), versions: [{ version: 1, ...made }] };
    store.modes.push(created);
    return { id: created.id, version: 1 };
  });
  // 在记账的模式改了规则：账本要从开始记账日重算，后台就开始
  if (readModes(ctx).books[saved.id]?.enabled) startBookAdvance(ctx, saved.id, false);
  return { ok: true as const, ...saved, view: await tacticsView(ctx, {}, signal) };
}

function remove(ctx: ServiceContext, body: Json): void {
  const id = modeId(body.id);
  if (ownershipHeld(runLock(ctx, id))) fail("这个模式正在回测，等它跑完再删", "tactic_busy");
  if (ownershipHeld(bookLock(ctx, id))) fail("这个模式的账本正在更新，等它记完再删", "tactic_busy");
  mutate(ctx, (store) => {
    if (!store.modes.some((m) => m.id === id)) fail("这个模式已经不在了");
    store.modes = store.modes.filter((m) => m.id !== id);
    delete store.runs[id];
    delete store.books[id];
  });
  fs.rmSync(runDir(ctx, id), { recursive: true, force: true });
  fs.rmSync(bookFile(ctx, id), { force: true });
  fs.rmSync(bookLock(ctx, id), { force: true });
}

/** 今天（上海时区）的日期：开始记账日不能在未来 */
function todaySh(): string {
  const sh = new Date(Date.now() + 8 * 3600_000);
  return sh.toISOString().slice(0, 10);
}

function bounded(v: unknown, lo: number, hi: number, what: string, fallback: number): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) fail(`${what}要在 ${lo} 到 ${hi} 之间`);
  return v;
}

/** 启用 / 停用记账。启用时记下开始记账日、初始资金和费率，后台从开始记账日记到最近交易日 */
function toggle(ctx: ServiceContext, body: Json): void {
  const id = modeId(body.id);
  if (typeof body.enabled !== "boolean") fail("开关无效");
  const enabling = body.enabled;
  let start = "";
  let capital = DEFAULT_CAPITAL, commission = 2.5, slippage = 0.1;
  if (enabling) {
    if (typeof body.start !== "string" || !DAY_RE.test(body.start) || Number.isNaN(Date.parse(body.start))) fail("开始记账日要写成 YYYY-MM-DD");
    if (body.start > todaySh()) fail("开始记账日不能在未来");
    start = body.start;
    capital = bounded(body.capital, 10_000, 1_000_000_000, "初始资金（元）", DEFAULT_CAPITAL);
    commission = bounded(body.commission_bps, 0, 30, "佣金（万分之几）", 2.5);
    slippage = bounded(body.slippage_pct, 0, 2, "滑点（%）", 0.1);
  }
  mutate(ctx, (store) => {
    if (!store.modes.some((m) => m.id === id)) fail("这个模式已经不在了");
    const have = store.books[id];
    if (!enabling) { if (have) have.enabled = false; return; }
    const same = have && have.start === start && have.capital === capital && have.commission_bps === commission && have.slippage_pct === slippage;
    store.books[id] = same ? { ...have, enabled: true } : {
      enabled: true, start, capital, commission_bps: commission, slippage_pct: slippage, enabled_at: new Date().toISOString(),
      mode_version: null, as_of: null, days: null, equity: null, day_pnl: null, total_pnl: null, total_pnl_pct: null, position_pct: null, holdings: null,
      updated_at: null, error: null, pending: null, notes: [], reset: null,
    };
  });
  if (enabling) startBookAdvance(ctx, id, false);
}

// ---------------------------------------------------------------- 回测

export function checkModeSettings(raw: unknown): ModeRunSettings {
  const base = checkSettings(raw);
  if (base.ex_right !== undefined) fail("模式回测固定按复权处理，没有除权选项");
  return { ...base, capital: bounded((raw as Json).capital, 10_000, 1_000_000_000, "初始资金（元）", DEFAULT_CAPITAL) };
}

const summaryOf = (r: StoredModeRun): ModeRunSummary => {
  const { rules_text: _rules, report: _report, ...summary } = r;
  return summary;
};

function putSummary(ctx: ServiceContext, id: string, summary: ModeRunSummary): void {
  const dropped = mutate(ctx, (store) => {
    const list = store.runs[id] ?? [];
    const at = list.findIndex((r) => r.run_id === summary.run_id);
    if (at >= 0) list[at] = summary; else list.push(summary);
    // 只留最近 20 次：超出的从最旧的删起，摘要和报告文件一起删
    const gone = list.length > MAX_RUNS_PER_MODE ? list.splice(0, list.length - MAX_RUNS_PER_MODE) : [];
    store.runs[id] = list;
    return gone.map((r) => r.run_id);
  });
  for (const gone of dropped) fs.rmSync(runFile(ctx, id, gone), { force: true });
}

/** 回测跑完：三种结果各写各的状态。被拒绝、出错都不写成「完成」 */
function finishRun(base: StoredModeRun, reply: PyReply, finishedAt: string): StoredModeRun {
  if (!reply.ok) {
    return "refused" in reply
      ? { ...base, status: "refused", finished_at: finishedAt, refused: reply.refused }
      : { ...base, status: "failed", finished_at: finishedAt, error: reply.error };
  }
  const report = reply.result;
  const header = isObj(report.header) ? report.header : {};
  const range = isObj(header.range) ? header.range : {};
  const stats = isObj(report.stats) ? report.stats : null;
  const cap = isObj(report.capital) ? report.capital : null;
  // 没有统计块或资金块的「成功」不是一份能用的报告：照实记成失败
  if (!stats || !cap) return { ...base, status: "failed", finished_at: finishedAt, error: "回测输出里没有统计结果" };
  const dd = isObj(cap.max_drawdown) ? cap.max_drawdown : {};
  return {
    ...base, status: "done", finished_at: finishedAt, report, stats,
    capital: { initial: numOrNull(cap.initial), final: numOrNull(cap.final), total_return_pct: numOrNull(cap.total_return_pct), max_drawdown_pct: numOrNull(dd.pct) },
    range: typeof range.start === "string" && typeof range.end === "string" ? { start: range.start, end: range.end } : null,
    trading_days: numOrNull(header.trading_days), data_as_of: strOrNull(header.data_as_of),
    rules_text: Array.isArray(report.rules_text) ? (report.rules_text as unknown[]).map(String) : base.rules_text,
  };
}

async function startRun(ctx: ServiceContext, body: Json): Promise<{ run_id: string; status: RunStatus }> {
  const id = modeId(body.id);
  const settings = checkModeSettings(body.settings);
  const stored = readModes(ctx).modes.find((m) => m.id === id);
  if (!stored) fail("这个模式已经不在了");
  const version = body.version === undefined ? stored.versions.at(-1)! : stored.versions.find((v) => v.version === body.version);
  if (!version) fail("这个版本不存在");
  const resolved = resolveMode(version.spec, readStore(ctx), true);
  if (resolved.errors.length) fail(`模式跑不了：${resolved.errors.map((e) => e.message).join("；")}`, "mode_broken");
  if (inFlight.size >= MAX_CONCURRENT_RUNS) fail(`已经有 ${MAX_CONCURRENT_RUNS} 个回测在跑，等其中一个跑完再来`, "tactic_busy");
  const release = tryAcquireOwnershipIn(runLock(ctx, id));
  if (!release) fail("这个模式正在回测，等它跑完再来", "tactic_busy");
  const runId = newRunId(new Date());
  const base: StoredModeRun = {
    run_id: runId, mode_id: id, mode_version: version.version, name: version.name, status: "running",
    started_at: new Date().toISOString(), finished_at: null, settings, stats: null, capital: null, range: null, trading_days: null, data_as_of: null,
    refused: null, error: null, notes: resolved.notes, rules_text: version.rules_text, report: null,
  };
  try {
    writeJson(runFile(ctx, id, runId), base);
    putSummary(ctx, id, summaryOf(base));
  } catch (e) { release(); throw e; }
  // 后台跑：不跟着这次请求的取消信号走（页面切走了回测照样跑完落盘），只受 300 秒上限约束
  const job = (async () => {
    let finished: StoredModeRun;
    try {
      const { range, ...rest } = settings;
      finished = finishRun(base, await py(ctx, { action: "mode_run", mode: resolved.mode, range, ...rest }, { timeoutMs: RUN_TIMEOUT_MS }), new Date().toISOString());
    } catch (e) {
      finished = { ...base, status: "failed", finished_at: new Date().toISOString(), error: e instanceof Error ? redact(e.message, 200) : "回测没跑完" };
    }
    try {
      // 跑的过程中模式被删了、或这条记录已经被挤出最近 20 次：不再写回去
      const still = (readModes(ctx).runs[id] ?? []).some((r) => r.run_id === runId);
      if (still) { writeJson(runFile(ctx, id, runId), finished); putSummary(ctx, id, summaryOf(finished)); }
    } catch { /* 落盘失败：锁一放，这条「在跑」的记录读出来就是「没跑完」，不会被当成成功 */ }
    finally { release(); inFlight.delete(runId); }
  })();
  inFlight.set(runId, job);
  return { run_id: runId, status: "running" };
}

function findRun(ctx: ServiceContext, runId: string): StoredModeRun | null {
  let dirs: string[];
  try { dirs = fs.readdirSync(runsRoot(ctx)); } catch { return null; }
  for (const id of dirs) {
    if (!UUID_RE.test(id)) continue;
    try { return JSON.parse(fs.readFileSync(runFile(ctx, id, runId), "utf8")) as StoredModeRun; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  return null;
}

/** 各战法拆分那一行对应的战法报告：同一条战法（同一版本优先）最近一次跑完的回测 */
function strategyLinks(ctx: ServiceContext, report: Json | null): ModeRunRecord["links"] {
  const rows = report && Array.isArray(report.strategies) ? (report.strategies as Json[]) : [];
  if (!rows.length) return [];
  const runs = readStore(ctx).runs;
  return rows.map((row, i) => {
    const raw = typeof row.id === "string" ? row.id : "";
    const preset = raw.startsWith("preset:") ? raw.slice(7) : null;
    const key = preset ? `preset-${preset}` : raw;
    const done = (runs[key] ?? []).filter((r) => r.status === "done");
    const same = preset ? done : done.filter((r) => r.owner.version === row.version);
    return { index: typeof row.index === "number" ? row.index : i, kind: preset ? "preset" as const : "tactic" as const, id: preset ?? raw, run_id: (same.at(-1) ?? done.at(-1))?.run_id ?? null };
  });
}

/** `samples: false` 时不带样本明细（报告里最大的一块）：模式概览只要统计、资金曲线和各战法拆分 */
function runGet(ctx: ServiceContext, body: Json): ModeRunRecord {
  if (typeof body.run_id !== "string" || !RUN_ID_RE.test(body.run_id)) fail("回测记录不存在", "not_found");
  const found = findRun(ctx, body.run_id);
  if (!found) fail("回测记录不存在（每个模式只留最近 20 次）", "not_found");
  const list = (readModes(ctx).runs[found.mode_id] ?? []).map((r) => settled(ctx, r));
  const at = list.findIndex((r) => r.run_id === body.run_id);
  // 对比上一次：同一个模式更早的、最近一条跑完的。没跑完的、被拒绝的不拿来比
  const previous = (at >= 0 ? list.slice(0, at) : []).filter((r) => r.status === "done").at(-1) ?? null;
  const run = settled(ctx, found);
  const omit = body.samples === false && !!run.report;
  const report = omit ? { ...run.report, samples: [] } : run.report;
  return { ...run, report, previous, links: strategyLinks(ctx, run.report), samples_omitted: omit };
}

function runsOf(ctx: ServiceContext, body: Json): { runs: ModeRunSummary[] } {
  const id = modeId(body.id);
  return { runs: (readModes(ctx).runs[id] ?? []).map((r) => settled(ctx, r)).reverse() };
}

// ---------------------------------------------------------------- 账本

type BookOutcome = { status: "ok" | "off" | "busy" | "error"; note: string; as_of?: string | null };

function patchBook(ctx: ServiceContext, id: string, patch: Partial<BookSummary>): void {
  mutate(ctx, (store) => { const b = store.books[id]; if (b) store.books[id] = { ...b, ...patch }; });
}

/** 从 a（不含）到 b（含）之间的工作日。交易日历这里不知道：节假日交给 Python（它会落到之前最近的交易日），按返回的 as_of 去重 */
export function weekdaysBetween(after: string | null, from: string, to: string): string[] {
  const out: string[] = [];
  const first = after && after >= from ? after : null;
  const d = new Date(`${first ?? from}T00:00:00Z`);
  if (first) d.setUTCDate(d.getUTCDate() + 1);
  for (; d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

const fingerprint = (mode: Json, b: Pick<BookSummary, "start" | "capital" | "commission_bps" | "slippage_pct">): string =>
  crypto.createHash("sha256").update(JSON.stringify({ mode, start: b.start, capital: b.capital, commission_bps: b.commission_bps, slippage_pct: b.slippage_pct })).digest("hex");

function summaryFromSim(sim: Json): Partial<BookSummary> {
  return {
    as_of: strOrNull(sim.as_of), days: numOrNull(sim.days), equity: numOrNull(sim.equity), day_pnl: numOrNull(sim.day_pnl), total_pnl: numOrNull(sim.total_pnl),
    total_pnl_pct: numOrNull(sim.total_pnl_pct), position_pct: numOrNull(sim.position_pct), holdings: Array.isArray(sim.holdings) ? sim.holdings.length : null,
  };
}

/**
 * 把一个模式的账本记到面板最后一天（`full` = 丢掉 state 从开始记账日重算）。
 * 模式、资金、费率、开始记账日任一变了（指纹对不上），同样不带 state 从头重算，并记下「规则变了，账本已从开始记账日重算」。
 * 一天一天往后记：每一步把上一步的 state 原样传回 Python，拿回那天的账本和次日计划存下来。
 */
export async function advanceBook(ctx: ServiceContext, id: string, opts: { full?: boolean; signal?: AbortSignal } = {}): Promise<BookOutcome> {
  const release = tryAcquireOwnershipIn(bookLock(ctx, id));
  if (!release) return { status: "busy", note: "账本正在更新" };
  try {
    const store = readModes(ctx);
    const mode = store.modes.find((m) => m.id === id);
    const conf = store.books[id];
    if (!mode || !conf) return { status: "off", note: "模式不在了" };
    if (!conf.enabled) return { status: "off", note: "没有启用记账" };
    const version = mode.versions.at(-1)!;
    const stop = (reason: string): BookOutcome => { patchBook(ctx, id, { error: reason, updated_at: new Date().toISOString() }); return { status: "error", note: reason }; };

    const resolved = resolveMode(version.spec, readStore(ctx), true);
    if (resolved.errors.length) return stop(`账本没记：${resolved.errors.map((e) => e.message).join("；")}`);
    const status = await py(ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS, signal: opts.signal });
    if (!status.ok) return stop(`账本没记：面板状态没读到（${why(status)}）`);
    const last = strOrNull(status.result.last);
    if (!last) return stop("账本没记：本机还没有算好的面板数据");
    if (last < conf.start) return stop(`账本没记：面板只到 ${last}，还没到开始记账日 ${conf.start}`);

    const print = fingerprint(resolved.mode, conf);
    let book = readBook(ctx, id);
    let reset: BookSummary["reset"] | undefined;
    if (book && (opts.full || book.fingerprint !== print)) {
      const whyReset = opts.full ? "手动重算，账本已从开始记账日重算"
        : book.mode_version !== version.version ? `${RESET_REASON}（模式从 v${book.mode_version} 改到 v${version.version}）`
        : book.start !== conf.start || book.capital !== conf.capital || book.commission_bps !== conf.commission_bps || book.slippage_pct !== conf.slippage_pct
          ? `${RESET_REASON}（初始资金、费率或开始记账日变了）` : `${RESET_REASON}（引用的战法启停变了）`;
      reset = { at: new Date().toISOString(), reason: whyReset };
      book = null;
    }
    const fresh = (): BookFile => ({
      schema: 1, mode_id: id, fingerprint: print, mode_version: version.version, start: conf.start, capital: conf.capital,
      commission_bps: conf.commission_bps, slippage_pct: conf.slippage_pct, state: null, as_of: null, days: {}, updated_at: new Date().toISOString(),
    });
    let cur: BookFile = book ?? fresh();
    const persist = () => {
      const dates = Object.keys(cur.days).sort();
      for (const d of dates.slice(0, Math.max(0, dates.length - MAX_BOOK_DAYS))) delete cur.days[d];
      cur.updated_at = new Date().toISOString();
      writeJson(bookFile(ctx, id), cur);
      const sim = cur.as_of ? cur.days[cur.as_of] : undefined;
      patchBook(ctx, id, { ...(sim ? summaryFromSim(sim) : { as_of: null, days: null, equity: null, day_pnl: null, total_pnl: null, total_pnl_pct: null, position_pct: null, holdings: null }), mode_version: cur.mode_version, updated_at: cur.updated_at, ...(reset ? { reset } : {}) });
    };

    let retried = false;
    for (;;) {
      const steps = weekdaysBetween(cur.as_of, conf.start, last).slice(-BOOK_STEP_DAYS);
      let failed: string | null = null;
      let mismatch = false;
      let n = 0;
      for (const day of steps) {
        if (opts.signal?.aborted) { failed = "已取消"; break; }
        const r = await py(ctx, {
          action: "mode_book", mode: resolved.mode, start: conf.start, as_of: day, capital: conf.capital,
          commission_bps: conf.commission_bps, slippage_pct: conf.slippage_pct, state: cur.state ?? null, include_state: true,
        }, { timeoutMs: BOOK_STEP_TIMEOUT_MS, signal: opts.signal });
        if (!r.ok) {
          // Python 说带来的 state 和现在的模式对不上（比如回补了更早的历史）：不带 state 从头再来一次
          if ("refused" in r && cur.state && !retried && /对不上/.test(r.refused.reason)) { mismatch = true; break; }
          failed = why(r); break;
        }
        const sim = isObj(r.result.sim) ? r.result.sim : null;
        const asOf = sim ? strOrNull(sim.as_of) : null;
        if (!sim || !asOf) { failed = "账本输出里没有截至日"; break; }
        // 节假日：Python 落回之前的交易日，这一步没有新的一天
        if (cur.as_of && asOf <= cur.as_of) continue;
        cur.days[asOf] = sim; cur.as_of = asOf; cur.state = r.result.state ?? null;
        if (++n % 5 === 0) persist();
      }
      if (mismatch) {
        retried = true;
        reset = { at: new Date().toISOString(), reason: "账本状态和现在的面板对不上，已从开始记账日重算" };
        cur = fresh();
        continue;
      }
      persist();
      if (failed) return stop(`账本没记完：${failed}`);
      break;
    }
    patchBook(ctx, id, { error: null, pending: null, notes: resolved.notes });
    return { status: "ok", note: cur.as_of ? `「${version.name}」账本记到 ${cur.as_of}` : `「${version.name}」开始记账日之后还没有交易日`, as_of: cur.as_of };
  } catch (e) {
    const reason = e instanceof Error ? redact(e.message, 200) : "账本没记成";
    try { patchBook(ctx, id, { error: reason, updated_at: new Date().toISOString() }); } catch { /* 摘要没写上：下一次更新会再写 */ }
    return { status: "error", note: reason };
  } finally { release(); }
}

const bookJobs = new Map<string, Promise<void>>();
/** 页面触发的账本更新（启用记账、改了规则、手动重算）：后台跑，立即返回。已经在更新就不起第二个 */
function startBookAdvance(ctx: ServiceContext, id: string, full: boolean): void {
  if (bookJobs.has(id)) return;
  const job = advanceBook(ctx, id, { full }).then(() => undefined, () => undefined).finally(() => { bookJobs.delete(id); });
  bookJobs.set(id, job);
}
/** 等本进程里后台的账本更新收尾（测试用） */
export async function tacticModesIdle(): Promise<void> {
  while (bookJobs.size) await Promise.allSettled([...bookJobs.values()]);
}

function bookGet(ctx: ServiceContext, body: Json) {
  const id = modeId(body.id);
  const conf = readModes(ctx).books[id];
  if (!conf) return { book: null, dates: [] as string[], date: null, sim: null };
  const book = readBook(ctx, id);
  const dates = book ? Object.keys(book.days).sort() : [];
  const want = typeof body.date === "string" && DAY_RE.test(body.date) ? body.date : null;
  if (want && !dates.includes(want)) fail(`${want} 没有账本（不是交易日，或不在留存的范围里）`, "not_found");
  const date = want ?? dates.at(-1) ?? null;
  return { book: { ...conf, updating: ownershipHeld(bookLock(ctx, id)) }, dates, date, sim: date && book ? book.days[date] ?? null : null };
}

function bookRefresh(ctx: ServiceContext, body: Json): void {
  const id = modeId(body.id);
  const conf = readModes(ctx).books[id];
  if (!conf?.enabled) fail("这个模式没有启用记账");
  startBookAdvance(ctx, id, body.full === true);
}

/**
 * 定时任务「模式账本更新」：交易日收盘后、面板更新之后，给所有启用记账的模式把账本记到当天并算次日计划。不推送消息。
 * 面板还没到当天就不记，写明原因并抛出去（定时机制隔 10 分钟再试）；试够次数仍没有，第二天会连今天一起补上。
 */
export async function tacticModeBooksJob(j: Pick<JobContext, "ctx" | "signal"> & { day?: string; manual?: boolean }): Promise<JobResult> {
  const store = readModes(j.ctx);
  const ids = store.modes.map((m) => m.id).filter((id) => store.books[id]?.enabled);
  if (!ids.length) return { messages: [], note: "没有启用记账的模式" };
  const status = await py(j.ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS, signal: j.signal });
  if (j.signal.aborted) throw new Error("已取消");
  if (!status.ok) throw new Error(`面板状态没读到：${why(status)}`);
  const last = strOrNull(status.result.last);
  const writing = panelUpdating(j.ctx, status.result);
  const hold = (reason: string): never => {
    for (const id of ids) patchBook(j.ctx, id, { pending: reason });
    throw new Error(reason);
  };
  if (!j.manual && j.day && (!last || last < j.day)) {
    hold(`面板还没到今天（${j.day}）${last ? `，只到 ${last}` : ""}${writing ? `：${writing.text}` : ""}，今天的账本和次日计划还没记；面板补到后自动接着记`);
  }
  const notes: string[] = [];
  const errors: string[] = [];
  for (const id of ids) {
    if (j.signal.aborted) throw new Error("已取消");
    const out = await advanceBook(j.ctx, id, { signal: j.signal });
    if (out.status === "error") errors.push(out.note); else if (out.status !== "off") notes.push(out.note);
  }
  if (errors.length) throw new Error(errors.join("；"));
  return { messages: [], note: notes.join("；") || "没有要记的账本" };
}

// ---------------------------------------------------------------- 动作入口

async function modesAction(ctx: ServiceContext, body: Json, signal: AbortSignal): Promise<unknown> {
  const withView = async () => ({ ok: true as const, view: await tacticsView(ctx, {}, signal) });
  switch (body.action) {
    case "mode_save": return save(ctx, body, signal);
    case "mode_delete": remove(ctx, body); return withView();
    case "mode_toggle": toggle(ctx, body); return withView();
    case "mode_run": return startRun(ctx, body);
    case "mode_run_get": return runGet(ctx, body);
    case "mode_runs": return runsOf(ctx, body);
    case "mode_book_get": return bookGet(ctx, body);
    case "mode_book_refresh": bookRefresh(ctx, body); return withView();
    default: return fail("不支持的模式操作");
  }
}

tacticsModeHooks.view = modesView;
tacticsModeHooks.act = modesAction;
