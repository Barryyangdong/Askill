/**
 * 战法（研究 → 模式研究 → 战法）：用户配的一条买卖规则，由程序确定性回测。
 *
 * 规则怎么校验、怎么回测、报告长什么样，都在 Python 侧（`backtest/tactics/`，契约见 `backtest/tactics/CONTRACT.md`）；
 * 这里只做四件事：存战法和版本、起 Python 进程、把回测结果落盘、给页面拼一屏。
 *
 * - 视图 `tactics`：读取 = 指标目录 + 预设 + 我的战法（含各版本、规则文字、最近一次回测摘要）+ 面板状态
 *   + 模式（`tactic_modes.ts` 接进来的那一段）。
 * - 动作：save / delete / restore / purge / reorder / toggle / clone_preset / run / run_cancel / run_get / run_samples / run_csv /
 *   runs / panel_update；`mode_*` 交给 `tactic_modes.ts`。
 * - 存储：`<数据根>/tactics/tactics.json`（战法与版本只追加，另存各战法的回测摘要；删掉的战法连回测摘要进 `trash`，
 *   30 天内可恢复）、`<数据根>/tactics/runs/<战法>/<runId>.json`（完整报告，每条战法留最近 20 次）、
 *   `<数据根>/tactics/run-slots/slot-N.owner`（全局同时最多几个回测：跨进程的内核锁）。
 *
 * 🔴 这些是规则和模拟统计，不是用户的真实成交：不进台账、不建台账种类。
 * 🔴 不登记成垂类工具：登记了就会出现在助手的工具目录里（目录不能按工具隐藏），模型就能自己跑回测、读样本。
 *    战法回测只由页面经这个视图触发，不经过模型。另外通用的工具入口不把数据根交给子进程，
 *    换了数据根时 Python 会读错面板 —— 所以这里自己起进程，显式带上数据根。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { safePath, ServiceError, type ServiceContext } from "../service.ts";
import { redact } from "../service_redact.ts";
import { fetchEnv } from "../config.ts";
import { ownershipHeld, tryAcquireOwnershipIn, withOwnershipLock } from "../process_ownership.ts";
import { registerView } from "../views.ts";
import { CSV_NAME_RE, digestOf, pageSamples, parseQuery as parseSampleQuery, samplesCsv, tacticSampleSpec, type SampleQuery } from "./tactic_samples.ts";
import type { JobContext, JobResult } from "../notify.ts";

// ---------------------------------------------------------------- 形状（与 desktop/.../lib/tactics.ts 同一份）

export type Ast = Record<string, unknown>;
export interface RuleLine { section: string; text: string }
export interface TacticError { path: string; message: string }
export type RunOwner = { kind: "tactic"; id: string; version: number } | { kind: "preset"; id: string; version: null };
/** cancelled = 用户点了取消：进程已停，没有报告，也不留半截结果 */
export type RunStatus = "running" | "done" | "refused" | "failed" | "cancelled";
export type RunRange = { months: 3 | 6 | 12 | 24 } | { start: string; end: string };
export interface RunSettings { range: RunRange; commission_bps: number; slippage_pct: number; oos_ratio: number; ex_right?: "adjust" | "drop" }
export interface RunSummary {
  run_id: string; owner: RunOwner; name: string; status: RunStatus; started_at: string; finished_at: string | null;
  settings: RunSettings; stats: Record<string, unknown> | null; default_hold: number | null;
  range: { start: string; end: string } | null; trading_days: number | null; data_as_of: string | null;
  refused: { reason: string; remedy: string } | null; error: string | null;
}
/** 落盘的完整记录；`run_get` 返回时再补上 previous */
interface StoredRun extends RunSummary { tactic: Ast; rules_text: string[]; report: Record<string, unknown> | null }
export interface RunRecord extends StoredRun {
  previous: RunSummary | null;
  /** 上一次那份报告里用来逐表对比的几块（档位、按月、样本内外、样本去向）；上一次的报告文件读不到时是 null */
  previous_report: Record<string, unknown> | null;
  /** 这次取的时候没带样本明细（明细分页另取：`run_samples`） */
  samples_omitted: boolean;
  /** 样本明细一共多少条 */
  samples_total: number;
}
export interface Version { version: number; created_at: string; name: string; tactic: Ast; rules_text: string[]; rules: RuleLine[] }
export interface StoredTactic { id: string; enabled: boolean; from_preset: string | null; versions: Version[] }
/** 回收区里的一条战法：战法本身、它的回测摘要、什么时候删的。报告文件留在原处，清理时一起删 */
export interface TrashedTactic { tactic: StoredTactic; runs: RunSummary[]; deleted_at: string }
export interface Store { schema: 1; tactics: StoredTactic[]; runs: Record<string, RunSummary[]>; trash: TrashedTactic[] }
/** 回收区的一行（战法和模式同一形状） */
export interface TrashItem { id: string; name: string; version: number; deleted_at: string; purge_at: string; run_count: number; booking?: boolean }
export interface Preset { id: string; note: string; description: string; tactic: Ast; valid: boolean; rules_text: string[] }

export interface TacticsView {
  indicators: unknown[];
  not_in_phase1: unknown[];
  presets: (Preset & { last_run: RunSummary | null; run_count: number })[];
  presets_note: string;
  tactics: { id: string; enabled: boolean; from_preset: string | null; version: number; name: string; versions: Version[]; last_run: RunSummary | null; run_count: number }[];
  panel: PanelView | null;
  running: { run_id: string; owner: RunOwner; started_at: string }[];
  /** 模式（多战法 + 仓位、名额、风控的虚拟账户）：`tactic_modes.ts` 填；那个模块没加载时是空数组 */
  modes: unknown[];
  /** 回收区：删掉的战法和模式，`TRASH_DAYS` 天内可恢复，到期连回测记录一起清理 */
  trash: { days: number; tactics: TrashItem[]; modes: TrashItem[] };
  errors: string[];
}

/** 谁在写面板：Python 的 `panel_status.updating`（契约第 4 节）原样；只有本服务自己的更新锁拿着时由这里补一份 */
export interface PanelUpdating {
  active: true; inferred: boolean; pid: number | null; since: string | null;
  action: string | null; range: { start: string; end: string } | null; phase: string | null; current: string | null; text: string;
}
export type PanelView = Record<string, unknown> & {
  updating: PanelUpdating | null;
  /** 上一次补面板真出错的原因 */
  update_error: string | null;
  /** 上一次补面板被拒绝（别的进程正在写面板……）：reason / remedy 原样 */
  update_refused: { reason: string; remedy: string } | null;
  update_last_at: string | null;
};

/** 每条战法（或预设）留最近多少次回测 */
export const MAX_RUNS_PER_TACTIC = 20;
/** 我的战法最多多少条 */
export const MAX_TACTICS = 50;
/** 同时最多几个回测进程（一个回测要把整段面板读进内存） */
export const MAX_CONCURRENT_RUNS = 2;
export const RUN_TIMEOUT_MS = 300_000;
/** 删掉的战法、模式在回收区留多少天 */
export const TRASH_DAYS = 30;
/** 回测的时限和多久看一次「有没有人要取消」：测试里调小 */
export const tacticsLimits = { runTimeoutMs: RUN_TIMEOUT_MS, cancelCheckMs: 400 };
const PANEL_UPDATE_TIMEOUT_MS = 600_000;
/** 定时任务自己有 5 分钟上限，留一点余量让 Python 先于它收尾 */
const PANEL_JOB_TIMEOUT_MS = 280_000;
export const QUICK_TIMEOUT_MS = 30_000;
const PY_MAX_BUFFER = 64 * 1024 * 1024;
const KILL_GRACE_MS = 3_000;

// ---------------------------------------------------------------- Python 进程

/** Python 侧的三种回复：成立、不成立（是结论，原样给用户看）、真出错 */
export type PyReply =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; refused: { reason: string; remedy: string } }
  | { ok: false; error: string };

export type PyCtx = Pick<ServiceContext, "repoRoot" | "dataRoot" | "python">;
export interface PyOpts { timeoutMs: number; signal?: AbortSignal }

/** 回复的形状不对也算出错：不把一坨认不出的东西当成功 */
function shapeReply(raw: unknown): PyReply | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as { ok?: unknown; result?: unknown; refused?: unknown; error?: unknown };
  if (r.ok === true && r.result && typeof r.result === "object" && !Array.isArray(r.result)) return { ok: true, result: r.result as Record<string, unknown> };
  if (r.ok === false && r.refused && typeof r.refused === "object") {
    const f = r.refused as { reason?: unknown; remedy?: unknown };
    return { ok: false, refused: { reason: String(f.reason ?? "规则不成立"), remedy: String(f.remedy ?? "") } };
  }
  if (r.ok === false && typeof r.error === "string") return { ok: false, error: r.error };
  return null;
}

/**
 * 起 `python -m backtest.tactics.cli`：stdin 一份 JSON，stdout 一份 JSON。
 * 起不来、超时、被取消、退出码非 0、输出不是 JSON —— 都回 `{ok:false, error}` 并带原因，不抛、更不当成功。
 * 用 `close` 而不是 `exit`：`exit` 时 stdout 可能还没读完，会拿到截断的 JSON。
 */
function spawnPython(ctx: PyCtx, request: Record<string, unknown>, opts: PyOpts): Promise<PyReply> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) { resolve({ ok: false, error: "已取消" }); return; }
    const child = spawn(ctx.python, ["-m", "backtest.tactics.cli"], {
      cwd: ctx.repoRoot,
      // 取数那套最小环境（不带任何模型密钥）；数据根显式交过去，Python 才读得到同一份面板
      env: fetchEnv({ VRA_DATA_ROOT: path.resolve(ctx.dataRoot) }),
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outLen = 0;
    let stopped: "timeout" | "overflow" | "cancelled" | null = null;
    let hardKill: NodeJS.Timeout | null = null;
    const stop = (why: NonNullable<typeof stopped>) => {
      if (stopped) return;
      stopped = why;
      child.kill("SIGTERM");
      hardKill = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS);
      hardKill.unref();
    };
    const timer = setTimeout(() => stop("timeout"), opts.timeoutMs);
    timer.unref();
    const onAbort = () => stop("cancelled");
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const done = (reply: PyReply) => {
      clearTimeout(timer);
      if (hardKill) clearTimeout(hardKill);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(reply);
    };
    child.stdin.on("error", () => undefined);   // 子进程没读完就退了：交给退出码去报
    child.stdin.end(JSON.stringify(request));
    child.stdout.on("data", (chunk: Buffer) => { outLen += chunk.length; if (outLen > PY_MAX_BUFFER) stop("overflow"); else out.push(chunk); });
    child.stderr.on("data", (chunk: Buffer) => { if (err.length < 64) err.push(chunk); });
    child.on("error", (e) => done({ ok: false, error: `Python 没起来：${redact(e.message, 200)}` }));
    child.on("close", (code) => {
      if (stopped === "timeout") return done({ ok: false, error: `超过 ${Math.round(opts.timeoutMs / 1000)} 秒没跑完，已停止` });
      if (stopped === "cancelled") return done({ ok: false, error: "已取消" });
      if (stopped === "overflow") return done({ ok: false, error: "输出太大，已停止" });
      const text = Buffer.concat(out).toString("utf8");
      if (code !== 0) {
        const tail = Buffer.concat(err).toString("utf8").trim().split("\n").slice(-2).join(" / ");
        return done({ ok: false, error: `进程退出码 ${code}：${redact(tail, 200) || "没有报错信息"}` });
      }
      let parsed: unknown;
      try { parsed = JSON.parse(text); }
      catch { return done({ ok: false, error: `输出不是 JSON：${redact(text.slice(0, 200), 200)}` }); }
      done(shapeReply(parsed) ?? { ok: false, error: `输出的形状不对：${redact(text.slice(0, 200), 200)}` });
    });
  });
}

/** Python 调用是可替换的依赖：测试里换成替身，不真起进程 */
export const tacticsDeps: { python(ctx: PyCtx, request: Record<string, unknown>, opts: PyOpts): Promise<PyReply> } = { python: spawnPython };

/** 替身抛异常、回了认不出的东西，也收成 `{ok:false, error}` */
export async function py(ctx: PyCtx, request: Record<string, unknown>, opts: PyOpts): Promise<PyReply> {
  try {
    const reply = await tacticsDeps.python(ctx, request, opts);
    return shapeReply(reply) ?? { ok: false, error: "输出的形状不对" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? redact(e.message, 200) : "Python 调用失败" };
  }
}

export const why = (r: Exclude<PyReply, { ok: true }>): string => ("refused" in r ? [r.refused.reason, r.refused.remedy].filter(Boolean).join("；") : r.error);

// ---------------------------------------------------------------- 存储

export function fail(message: string, code = "bad_request"): never { throw new ServiceError(code, message); }

const storeFile = (ctx: ServiceContext) => safePath(ctx, "tactics", "tactics.json");
const storeLock = (ctx: ServiceContext) => safePath(ctx, "tactics", "tactics.json.owner");
const runsDir = (ctx: ServiceContext) => safePath(ctx, "tactics", "runs");
const ownerDir = (ctx: ServiceContext, key: string) => safePath(ctx, "tactics", "runs", key);
/** 一条战法同时只跑一个回测：这把内核锁从开跑持有到落盘；进程被强杀时内核立即释放 */
const ownerLock = (ctx: ServiceContext, key: string) => safePath(ctx, "tactics", "runs", key, "run.owner");
const runFile = (ctx: ServiceContext, key: string, runId: string) => safePath(ctx, "tactics", "runs", key, `${runId}.json`);
/** 全局同时最多 MAX_CONCURRENT_RUNS 个回测：每个回测占一把槽位锁，本机 API 进程、后台进程、命令行起的服务互相看得到 */
const slotLock = (ctx: ServiceContext, i: number) => safePath(ctx, "tactics", "run-slots", `slot-${i}.owner`);
/** 取消回测的记号：谁都可以放，跑这次回测的那个进程看到就停掉 Python */
const cancelFile = (ctx: ServiceContext, key: string, runId: string) => safePath(ctx, "tactics", "runs", key, `${runId}.cancel`);
/** 补面板同时只有一个：页面点的（本机 API 进程）和收盘后的定时任务（后台进程）互相看得到 */
const panelLock = (ctx: ServiceContext) => safePath(ctx, "tactics", "panel-update.owner");
const panelStateFile = (ctx: ServiceContext) => safePath(ctx, "tactics", "panel-update.json");

const TACTIC_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PRESET_ID_RE = /^[a-z][a-z0-9_]{0,39}$/;
const RUN_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const OWNER_KEY_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|preset-[a-z][a-z0-9_]{0,39})$/;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const ownerKey = (o: RunOwner): string => (o.kind === "preset" ? `preset-${o.id}` : o.id);

export function readStore(ctx: ServiceContext): Store {
  let raw: unknown;
  try { raw = JSON.parse(fs.readFileSync(storeFile(ctx), "utf8")); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { schema: 1, tactics: [], runs: {}, trash: [] };
    throw e;   // 文件坏了要让人看见，不能当成「没有战法」再把它覆盖掉
  }
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<Store>;
  return {
    schema: 1, tactics: Array.isArray(s.tactics) ? s.tactics : [], runs: s.runs && typeof s.runs === "object" ? s.runs : {},
    trash: Array.isArray(s.trash) ? s.trash.filter((t) => t && t.tactic && typeof t.deleted_at === "string") : [],
  };
}

export function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 读 → 改 → 写都在同一把跨进程锁里：读到的是锁内最新内容，两个进程不互相覆盖 */
function mutate<T>(ctx: ServiceContext, fn: (s: Store) => T): T {
  return withOwnershipLock(storeLock(ctx), () => { const s = readStore(ctx); const out = fn(s); writeJson(storeFile(ctx), s); return out; });
}

const INTERRUPTED = "服务中途重启，这次回测没跑完";

/**
 * 记录写着「在跑」，而那条战法的回测锁没人拿着：跑它的进程已经没了。照实当成失败给出去。
 * 只在读的时候换，不落盘（读不写盘）；下一次落盘时这条照旧，读出来仍然是失败。
 */
function settled<T extends RunSummary>(ctx: ServiceContext, run: T): T {
  if (run.status !== "running" || ownershipHeld(ownerLock(ctx, ownerKey(run.owner)))) return run;
  return { ...run, status: "failed", error: INTERRUPTED };
}

// ---------------------------------------------------------------- 视图

export async function loadPresets(ctx: ServiceContext, signal?: AbortSignal): Promise<{ presets: Preset[]; note: string } | { error: string }> {
  const r = await py(ctx, { action: "presets" }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!r.ok) return { error: why(r) };
  const list = Array.isArray(r.result.presets) ? (r.result.presets as Preset[]) : [];
  return { presets: list.filter((p) => p && typeof p.id === "string" && PRESET_ID_RE.test(p.id)), note: typeof r.result.note === "string" ? r.result.note : "" };
}

function panelUpdateState(ctx: ServiceContext): { last_at: string | null; error: string | null; refused: { reason: string; remedy: string } | null } {
  try {
    const s = JSON.parse(fs.readFileSync(panelStateFile(ctx), "utf8")) as { last_at?: unknown; error?: unknown; refused?: { reason?: unknown; remedy?: unknown } | null };
    const refused = s.refused && typeof s.refused.reason === "string" ? { reason: s.refused.reason, remedy: typeof s.refused.remedy === "string" ? s.refused.remedy : "" } : null;
    return { last_at: typeof s.last_at === "string" ? s.last_at : null, error: typeof s.error === "string" ? s.error : null, refused };
  } catch { return { last_at: null, error: null, refused: null }; }
}

/**
 * 面板的「正在更新」：Python 那边看得到所有拿写入锁的进程（包括命令行直接跑的回补），原样给页面；
 * 它说没有、而本服务的更新锁有人拿着（刚点了更新，Python 还没拿到写入锁的那一小会儿），补一份自己的。
 */
export function panelUpdating(ctx: ServiceContext, status: Record<string, unknown>): PanelUpdating | null {
  const u = status.updating;
  if (u && typeof u === "object" && !Array.isArray(u)) {
    const o = u as Record<string, unknown>;
    const range = o.range && typeof o.range === "object" ? (o.range as Record<string, unknown>) : null;
    return {
      active: true, inferred: o.inferred === true, pid: numOrNull(o.pid), since: strOrNull(o.since), action: strOrNull(o.action),
      range: range && typeof range.start === "string" && typeof range.end === "string" ? { start: range.start, end: range.end } : null,
      phase: strOrNull(o.phase), current: strOrNull(o.current), text: strOrNull(o.text) ?? "面板正在更新",
    };
  }
  if (!ownershipHeld(panelLock(ctx))) return null;
  return { active: true, inferred: false, pid: null, since: null, action: "update", range: null, phase: null, current: null, text: "正在把面板补到最近交易日" };
}

/** 视图里的面板状态：Python 的 panel_status 原样，加上本服务的更新状态 */
export function panelView(ctx: ServiceContext, status: Record<string, unknown>): PanelView {
  const update = panelUpdateState(ctx);
  return { ...status, updating: panelUpdating(ctx, status), update_error: update.error, update_refused: update.refused, update_last_at: update.last_at };
}

/** 模式那一段由 `tactic_modes.ts` 加载时接进来：视图多一个 modes，`mode_*` 动作交给它 */
export const tacticsModeHooks: {
  view: ((ctx: ServiceContext, store: Store, presets: Preset[]) => unknown[]) | null;
  act: ((ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>) | null;
  trash: ((ctx: ServiceContext) => TrashItem[]) | null;
  sweep: ((ctx: ServiceContext) => void) | null;
} = { view: null, act: null, trash: null, sweep: null };

/** 回收区的到期日：删除后满 TRASH_DAYS 天 */
export const purgeAt = (deletedAt: string): string => new Date(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000).toISOString();
const expired = (deletedAt: string, now: number): boolean => !(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000 > now);

/** 回收区里到期的战法：从库里拿掉，连回测报告文件一起删。没有到期的就不写盘 */
export function sweepTacticTrash(ctx: ServiceContext, now = Date.now()): string[] {
  if (!readStore(ctx).trash.some((t) => expired(t.deleted_at, now))) return [];
  const gone = mutate(ctx, (store) => {
    const out = store.trash.filter((t) => expired(t.deleted_at, now)).map((t) => t.tactic.id);
    store.trash = store.trash.filter((t) => !out.includes(t.tactic.id));
    return out;
  });
  for (const id of gone) fs.rmSync(ownerDir(ctx, id), { recursive: true, force: true });
  return gone;
}

function tacticTrashItems(store: Store): TrashItem[] {
  return store.trash.map((t) => {
    const latest = t.tactic.versions.at(-1);
    return { id: t.tactic.id, name: latest?.name ?? "", version: latest?.version ?? 0, deleted_at: t.deleted_at, purge_at: purgeAt(t.deleted_at), run_count: t.runs.length };
  }).sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
}

export async function tacticsView(ctx: ServiceContext, _query: Record<string, string> = {}, signal?: AbortSignal): Promise<TacticsView> {
  const quick = { timeoutMs: QUICK_TIMEOUT_MS, signal };
  try { sweepTacticTrash(ctx); tacticsModeHooks.sweep?.(ctx); } catch { /* 清理没做成不挡读取：下次再清 */ }
  const [ind, pre, status] = await Promise.all([
    py(ctx, { action: "indicators" }, quick), loadPresets(ctx, signal), py(ctx, { action: "panel_status" }, quick),
  ]);
  const store = readStore(ctx);
  const errors: string[] = [];
  if (!ind.ok) errors.push(`指标目录没读到：${why(ind)}`);
  if ("error" in pre) errors.push(`预设战法没读到：${pre.error}`);
  if (!status.ok) errors.push(`面板状态没读到：${why(status)}`);
  const runsOf = (key: string) => (store.runs[key] ?? []).map((r) => settled(ctx, r));
  return {
    indicators: ind.ok && Array.isArray(ind.result.indicators) ? ind.result.indicators : [],
    not_in_phase1: ind.ok && Array.isArray(ind.result.not_in_phase1) ? ind.result.not_in_phase1 : [],
    presets: "error" in pre ? [] : pre.presets.map((p) => { const runs = runsOf(`preset-${p.id}`); return { ...p, last_run: runs.at(-1) ?? null, run_count: runs.length }; }),
    presets_note: "error" in pre ? "" : pre.note,
    tactics: store.tactics.map((t) => {
      const runs = runsOf(t.id);
      const latest = t.versions.at(-1)!;
      return { id: t.id, enabled: t.enabled, from_preset: t.from_preset, version: latest.version, name: latest.name, versions: t.versions, last_run: runs.at(-1) ?? null, run_count: runs.length };
    }),
    panel: status.ok ? panelView(ctx, status.result) : null,
    running: Object.values(store.runs).flat().map((r) => settled(ctx, r)).filter((r) => r.status === "running")
      .map((r) => ({ run_id: r.run_id, owner: r.owner, started_at: r.started_at })),
    modes: tacticsModeHooks.view ? tacticsModeHooks.view(ctx, store, "error" in pre ? [] : pre.presets) : [],
    trash: { days: TRASH_DAYS, tactics: tacticTrashItems(store), modes: tacticsModeHooks.trash ? tacticsModeHooks.trash(ctx) : [] },
    errors,
  };
}

// ---------------------------------------------------------------- 战法的增删改

interface Validated { tactic: Ast; rules_text: string[]; rules: RuleLine[]; name: string }

/** 规则由 Python 校验；通过时拿回补完默认值的 AST 和渲染好的规则文字，界面不再另拼一套 */
async function validate(ctx: ServiceContext, tactic: unknown, signal?: AbortSignal): Promise<{ ok: true; value: Validated } | { ok: false; errors: TacticError[] }> {
  if (!tactic || typeof tactic !== "object" || Array.isArray(tactic)) fail("请提供战法规则");
  const r = await py(ctx, { action: "validate", tactic }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!r.ok) fail(`规则校验没跑成，没有保存：${why(r)}`, "tactics_unavailable");
  const errors = Array.isArray(r.result.errors) ? (r.result.errors as TacticError[]).map((e) => ({ path: String(e?.path ?? ""), message: String(e?.message ?? "") })) : [];
  if (r.result.valid !== true) return { ok: false, errors: errors.length ? errors : [{ path: "", message: "规则没通过校验" }] };
  const ast = r.result.tactic;
  if (!ast || typeof ast !== "object" || Array.isArray(ast)) fail("规则校验没给出补完的规则，没有保存", "tactics_unavailable");
  const name = typeof (ast as Ast).name === "string" ? ((ast as Ast).name as string) : "";
  return {
    ok: true,
    value: {
      tactic: ast as Ast, name,
      rules_text: Array.isArray(r.result.rules_text) ? (r.result.rules_text as unknown[]).map(String) : [],
      rules: Array.isArray(r.result.rules) ? (r.result.rules as RuleLine[]).map((x) => ({ section: String(x?.section ?? ""), text: String(x?.text ?? "") })) : [],
    },
  };
}

const tacticId = (v: unknown): string => (typeof v === "string" && TACTIC_ID_RE.test(v) ? v : fail("战法不存在"));
const presetId = (v: unknown): string => (typeof v === "string" && PRESET_ID_RE.test(v) ? v : fail("预设战法不存在"));

async function save(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal) {
  const id = body.id === undefined || body.id === null ? null : tacticId(body.id);
  if (!Number.isInteger(body.base_version) || Number(body.base_version) < 0) fail("缺少 base_version");
  const checked = await validate(ctx, body.tactic, signal);
  if (!checked.ok) return { ok: false as const, errors: checked.errors };
  const now = new Date().toISOString();
  const saved = mutate(ctx, (store) => {
    const existing = id ? store.tactics.find((t) => t.id === id) : undefined;
    if (id && !existing) fail("这条战法已经不在了，刷新后再试");
    const have = existing?.versions.at(-1)?.version ?? 0;
    // 乐观锁：页面是照着 base_version 那一版改的，期间别处存过新版本就不能盖上去
    if (have !== body.base_version) fail("战法已经有更新的版本，刷新后再保存", "tactic_conflict");
    const version: Version = { version: have + 1, created_at: now, ...checked.value };
    if (existing) { existing.versions.push(version); return { id: existing.id, version: version.version }; }
    if (store.tactics.length >= MAX_TACTICS) fail(`我的战法最多 ${MAX_TACTICS} 条，先删掉不用的`);
    const created: StoredTactic = { id: crypto.randomUUID(), enabled: true, from_preset: null, versions: [version] };
    store.tactics.push(created);
    return { id: created.id, version: 1 };
  });
  return { ok: true as const, ...saved, view: await tacticsView(ctx, {}, signal) };
}

async function clonePreset(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal) {
  const want = presetId(body.preset);
  const loaded = await loadPresets(ctx, signal);
  if ("error" in loaded) fail(`预设战法没读到：${loaded.error}`, "tactics_unavailable");
  const preset = loaded.presets.find((p) => p.id === want);
  if (!preset) fail("预设战法不存在");
  const checked = await validate(ctx, preset.tactic, signal);
  if (!checked.ok) fail(`这条预设没通过校验：${checked.errors.map((e) => e.message).join("；")}`);
  const now = new Date().toISOString();
  const saved = mutate(ctx, (store) => {
    if (store.tactics.length >= MAX_TACTICS) fail(`我的战法最多 ${MAX_TACTICS} 条，先删掉不用的`);
    const created: StoredTactic = { id: crypto.randomUUID(), enabled: true, from_preset: preset.id, versions: [{ version: 1, created_at: now, ...checked.value }] };
    store.tactics.push(created);
    return { id: created.id, version: 1 };
  });
  return { ok: true as const, ...saved, view: await tacticsView(ctx, {}, signal) };
}

/**
 * 删除 = 移进回收区：战法、它的各个版本和回测摘要一起挪过去，报告文件留在原处。
 * `TRASH_DAYS` 天内可以原样恢复；到期（或在回收区里点「彻底删除」）才真的删掉，回测记录跟着一起删。
 */
function remove(ctx: ServiceContext, body: Record<string, unknown>): void {
  const id = tacticId(body.id);
  if (ownershipHeld(ownerLock(ctx, id))) fail("这条战法正在回测，等它跑完（或先取消）再删", "tactic_busy");
  mutate(ctx, (store) => {
    const tactic = store.tactics.find((t) => t.id === id);
    if (!tactic) fail("这条战法已经不在了");
    store.tactics = store.tactics.filter((t) => t.id !== id);
    store.trash = [...store.trash.filter((t) => t.tactic.id !== id), { tactic, runs: store.runs[id] ?? [], deleted_at: new Date().toISOString() }];
    delete store.runs[id];
  });
}

/** 从回收区恢复：战法回到战法库末尾，回测记录原样回来 */
function restore(ctx: ServiceContext, body: Record<string, unknown>): void {
  const id = tacticId(body.id);
  mutate(ctx, (store) => {
    const item = store.trash.find((t) => t.tactic.id === id);
    if (!item) fail("回收区里没有这条战法（可能已经到期清理了）");
    if (store.tactics.length >= MAX_TACTICS) fail(`我的战法最多 ${MAX_TACTICS} 条，先删掉不用的再恢复`);
    store.trash = store.trash.filter((t) => t.tactic.id !== id);
    store.tactics.push(item.tactic);
    if (item.runs.length) store.runs[id] = item.runs;
  });
}

/** 在回收区里彻底删除：不等到期，战法和回测记录现在就删，恢复不了 */
function purge(ctx: ServiceContext, body: Record<string, unknown>): void {
  const id = tacticId(body.id);
  mutate(ctx, (store) => {
    if (!store.trash.some((t) => t.tactic.id === id)) fail("回收区里没有这条战法");
    store.trash = store.trash.filter((t) => t.tactic.id !== id);
  });
  fs.rmSync(ownerDir(ctx, id), { recursive: true, force: true });
}

function reorder(ctx: ServiceContext, body: Record<string, unknown>): void {
  const ids = Array.isArray(body.ids) ? body.ids : fail("请给出排好的顺序");
  mutate(ctx, (store) => {
    const have = new Set(store.tactics.map((t) => t.id));
    if (ids.length !== have.size || new Set(ids).size !== ids.length || !ids.every((x) => typeof x === "string" && have.has(x))) fail("战法列表已经变了，刷新后再排");
    store.tactics = (ids as string[]).map((x) => store.tactics.find((t) => t.id === x)!);
  });
}

function toggle(ctx: ServiceContext, body: Record<string, unknown>): void {
  const id = tacticId(body.id);
  if (typeof body.enabled !== "boolean") fail("开关无效");
  mutate(ctx, (store) => {
    const t = store.tactics.find((x) => x.id === id);
    if (!t) fail("这条战法已经不在了");
    t.enabled = body.enabled as boolean;
  });
}

// ---------------------------------------------------------------- 回测

export function checkSettings(raw: unknown): RunSettings {
  const s = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : fail("请提供回测设置")) as Record<string, unknown>;
  const r = (s.range && typeof s.range === "object" ? s.range : fail("请选回测区间")) as Record<string, unknown>;
  let range: RunRange;
  if (r.months !== undefined) {
    if (![3, 6, 12, 24].includes(r.months as number)) fail("回测区间只能选近 3、6、12、24 个月，或自己填起止日");
    range = { months: r.months as 3 | 6 | 12 | 24 };
  } else {
    const ok = (v: unknown): v is string => typeof v === "string" && DAY_RE.test(v) && !Number.isNaN(Date.parse(v));
    if (!ok(r.start) || !ok(r.end)) fail("起止日要写成 YYYY-MM-DD");
    if (r.start > r.end) fail("起始日不能晚于结束日");
    range = { start: r.start, end: r.end };
  }
  const num = (v: unknown, lo: number, hi: number, what: string, fallback: number): number => {
    if (v === undefined) return fallback;
    if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) fail(`${what}要在 ${lo} 到 ${hi} 之间`);
    return v;
  };
  if (s.ex_right !== undefined && s.ex_right !== "adjust" && s.ex_right !== "drop") fail("除权处理只能是复权或剔除");
  return {
    range,
    commission_bps: num(s.commission_bps, 0, 30, "佣金（万分之几）", 2.5),
    slippage_pct: num(s.slippage_pct, 0, 2, "滑点（%）", 0.1),
    oos_ratio: num(s.oos_ratio, 0, 0.5, "样本外比例", 0.3),
    ...(s.ex_right ? { ex_right: s.ex_right as "adjust" | "drop" } : {}),
  };
}

export function newRunId(now: Date): string {
  // 按北京时间起名，和页面上看到的回测时间对得上
  const sh = new Date(now.getTime() + 8 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${sh.getUTCFullYear()}${p(sh.getUTCMonth() + 1)}${p(sh.getUTCDate())}-${p(sh.getUTCHours())}${p(sh.getUTCMinutes())}${p(sh.getUTCSeconds())}-${crypto.randomBytes(3).toString("hex")}`;
}

/** 在跑的回测（本进程，战法和模式合在一起数）：数全局并发，也让测试能等它们跑完 */
export const inFlight = new Map<string, Promise<void>>();
/** 等本进程里所有后台回测和面板更新收尾（测试用；关服务前也可以等一下） */
export async function tacticsIdle(): Promise<void> {
  while (inFlight.size) await Promise.allSettled([...inFlight.values()]);
}

/** 占一个全局回测槽位：都被占着（不论是哪个进程占的）就返回 null */
export function acquireRunSlot(ctx: ServiceContext): (() => void) | null {
  for (let i = 0; i < MAX_CONCURRENT_RUNS; i++) {
    const release = tryAcquireOwnershipIn(slotLock(ctx, i));
    if (release) return release;
  }
  return null;
}
export const SLOTS_FULL = `已经有 ${MAX_CONCURRENT_RUNS} 个回测在跑，等其中一个跑完（或取消一个）再来`;

/** 本进程里在跑的回测各自的取消开关：同一个进程里点取消立刻生效，不用等下一次看记号 */
const cancellers = new Map<string, AbortController>();

/**
 * 回测跑着的时候盯取消记号：本进程点的取消直接触发；别的进程放的记号隔 `cancelCheckMs` 看到。
 * 返回停止盯的函数（顺手把记号删掉）。
 */
export function watchCancel(runId: string, marker: string): { signal: AbortSignal; stop: () => void } {
  const ctl = new AbortController();
  cancellers.set(runId, ctl);
  const timer = setInterval(() => { if (!ctl.signal.aborted && fs.existsSync(marker)) ctl.abort(); }, tacticsLimits.cancelCheckMs);
  timer.unref();
  return { signal: ctl.signal, stop: () => { clearInterval(timer); cancellers.delete(runId); fs.rmSync(marker, { force: true }); } };
}

/**
 * 请求取消一次在跑的回测：放下记号（跑它的进程不论是不是本进程都会看到），本进程里的直接触发；
 * 然后等到那次回测的锁放掉（Python 已停、记录已写成「已取消」），最多等 `waitMs`。返回它是不是已经停了。
 */
export async function requestCancel(runId: string, marker: string, lock: string, waitMs = 8_000): Promise<boolean> {
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, new Date().toISOString(), { mode: 0o600 });
  cancellers.get(runId)?.abort();
  const deadline = Date.now() + waitMs;
  while (ownershipHeld(lock)) {
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  fs.rmSync(marker, { force: true });
  return true;
}

const summaryOf = (r: StoredRun): RunSummary => {
  const { tactic: _tactic, rules_text: _rules, report: _report, ...summary } = r;
  return summary;
};

function putSummary(ctx: ServiceContext, key: string, summary: RunSummary): void {
  const dropped = mutate(ctx, (store) => {
    const list = store.runs[key] ?? [];
    const at = list.findIndex((r) => r.run_id === summary.run_id);
    if (at >= 0) list[at] = summary; else list.push(summary);
    // 只留最近 20 次：超出的从最旧的删起，摘要和报告文件一起删
    const gone = list.length > MAX_RUNS_PER_TACTIC ? list.splice(0, list.length - MAX_RUNS_PER_TACTIC) : [];
    store.runs[key] = list;
    return gone.map((r) => r.run_id);
  });
  for (const id of dropped) fs.rmSync(runFile(ctx, key, id), { force: true });
}

export const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const strOrNull = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** 回测跑完：三种结果各写各的状态。被拒绝、出错都不写成「完成」 */
function finishRun(base: StoredRun, reply: PyReply, finishedAt: string): StoredRun {
  if (!reply.ok) {
    return "refused" in reply
      ? { ...base, status: "refused", finished_at: finishedAt, refused: reply.refused }
      : { ...base, status: "failed", finished_at: finishedAt, error: reply.error };
  }
  const report = reply.result;
  const header = (report.header && typeof report.header === "object" ? report.header : {}) as Record<string, unknown>;
  const range = (header.range && typeof header.range === "object" ? header.range : {}) as Record<string, unknown>;
  const stats = report.stats && typeof report.stats === "object" && !Array.isArray(report.stats) ? (report.stats as Record<string, unknown>) : null;
  // 没有统计块的「成功」不是一份能用的报告：照实记成失败
  if (!stats) return { ...base, status: "failed", finished_at: finishedAt, error: "回测输出里没有统计结果" };
  return {
    ...base, status: "done", finished_at: finishedAt, report, stats,
    default_hold: numOrNull(report.default_hold),
    range: typeof range.start === "string" && typeof range.end === "string" ? { start: range.start, end: range.end } : null,
    trading_days: numOrNull(header.trading_days), data_as_of: strOrNull(header.data_as_of),
    rules_text: Array.isArray(report.rules_text) ? (report.rules_text as unknown[]).map(String) : base.rules_text,
  };
}

async function startRun(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal): Promise<{ run_id: string; status: RunStatus }> {
  const settings = checkSettings(body.settings);
  let owner: RunOwner;
  let tactic: Ast;
  let rulesText: string[];
  if (body.preset !== undefined) {
    const want = presetId(body.preset);
    const loaded = await loadPresets(ctx, signal);
    if ("error" in loaded) fail(`预设战法没读到：${loaded.error}`, "tactics_unavailable");
    const preset = loaded.presets.find((p) => p.id === want);
    if (!preset) fail("预设战法不存在");
    owner = { kind: "preset", id: preset.id, version: null }; tactic = preset.tactic; rulesText = preset.rules_text ?? [];
  } else {
    const id = tacticId(body.tactic_id);
    const stored = readStore(ctx).tactics.find((t) => t.id === id);
    if (!stored) fail("这条战法已经不在了");
    const version = body.version === undefined ? stored.versions.at(-1)! : stored.versions.find((v) => v.version === body.version);
    if (!version) fail("这个版本不存在");
    owner = { kind: "tactic", id, version: version.version }; tactic = version.tactic; rulesText = version.rules_text;
  }
  const key = ownerKey(owner);
  const lock = tryAcquireOwnershipIn(ownerLock(ctx, key));
  if (!lock) fail("这条战法正在回测，等它跑完再来", "tactic_busy");
  const slot = acquireRunSlot(ctx);
  if (!slot) { lock(); fail(SLOTS_FULL, "tactic_busy"); }
  const release = () => { slot(); lock(); };
  const runId = newRunId(new Date());
  const base: StoredRun = {
    run_id: runId, owner, name: typeof tactic.name === "string" ? tactic.name : "", status: "running",
    started_at: new Date().toISOString(), finished_at: null, settings, stats: null, default_hold: null, range: null,
    trading_days: null, data_as_of: null, refused: null, error: null, tactic, rules_text: rulesText, report: null,
  };
  try {
    writeJson(runFile(ctx, key, runId), base);
    putSummary(ctx, key, summaryOf(base));
  } catch (e) { release(); throw e; }
  // 后台跑：不跟着这次请求的取消信号走（页面切走了回测照样跑完落盘），只受时限和用户点的「取消」约束
  const cancel = watchCancel(runId, cancelFile(ctx, key, runId));
  const job = (async () => {
    let finished: StoredRun;
    try {
      const { range, ...costs } = settings;
      const reply = await py(ctx, { action: "run", tactic, range, ...costs }, { timeoutMs: tacticsLimits.runTimeoutMs, signal: cancel.signal });
      // 点了取消：不管 Python 停在哪一步，这次都记成「已取消」，不留统计和报告
      finished = cancel.signal.aborted ? { ...base, status: "cancelled", finished_at: new Date().toISOString() } : finishRun(base, reply, new Date().toISOString());
    } catch (e) {
      finished = { ...base, status: "failed", finished_at: new Date().toISOString(), error: e instanceof Error ? redact(e.message, 200) : "回测没跑完" };
    }
    cancel.stop();
    try {
      // 跑的过程中战法被删了、或这条记录已经被挤出最近 20 次：不再写回去
      const still = (readStore(ctx).runs[key] ?? []).some((r) => r.run_id === runId);
      if (still) { writeJson(runFile(ctx, key, runId), finished); putSummary(ctx, key, summaryOf(finished)); }
    } catch { /* 落盘失败：锁一放，这条「在跑」的记录读出来就是「没跑完」，不会被当成成功 */ }
    finally { release(); inFlight.delete(runId); }
  })();
  inFlight.set(runId, job);
  return { run_id: runId, status: "running" };
}

function findRun(ctx: ServiceContext, runId: string): { key: string; run: StoredRun } | null {
  let dirs: string[];
  try { dirs = fs.readdirSync(runsDir(ctx)); } catch { return null; }
  for (const key of dirs) {
    if (!OWNER_KEY_RE.test(key)) continue;
    try { return { key, run: JSON.parse(fs.readFileSync(runFile(ctx, key, runId), "utf8")) as StoredRun }; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  return null;
}

/** 一份报告有几 MB：翻页、导出时同一个文件会连着读好几次，留最近读的那一份（文件一变就重读） */
const lastRead: { file: string; mtimeMs: number; size: number; value: unknown } = { file: "", mtimeMs: 0, size: 0, value: null };
export function readJsonCached<T>(file: string): T {
  const st = fs.statSync(file);
  if (lastRead.file !== file || lastRead.mtimeMs !== st.mtimeMs || lastRead.size !== st.size) {
    lastRead.value = JSON.parse(fs.readFileSync(file, "utf8"));
    lastRead.file = file; lastRead.mtimeMs = st.mtimeMs; lastRead.size = st.size;
  }
  return lastRead.value as T;
}

function wantedRun(ctx: ServiceContext, body: Record<string, unknown>): { key: string; run: StoredRun; store: Store } {
  if (typeof body.run_id !== "string" || !RUN_ID_RE.test(body.run_id)) fail("回测记录不存在", "not_found");
  const found = findRun(ctx, body.run_id);
  if (!found) fail("回测记录不存在（每条战法只留最近 20 次）", "not_found");
  const store = readStore(ctx);
  if (store.trash.some((t) => t.tactic.id === found.key)) fail("这条战法在回收区，恢复之后才能看它的回测", "not_found");
  return { ...found, store };
}

/**
 * `samples: false` 时不带样本明细（报告里最大的一块，分页另取 `run_samples`）；
 * `previous_report` 是上一次那份报告里逐表对比要用的几块，不带样本。
 */
function runGet(ctx: ServiceContext, body: Record<string, unknown>): RunRecord {
  const found = wantedRun(ctx, body);
  const list = (found.store.runs[found.key] ?? []).map((r) => settled(ctx, r));
  const at = list.findIndex((r) => r.run_id === body.run_id);
  // 对比上一次：同一条战法更早的、最近一条跑完的。没跑完的、被拒绝的、取消的不拿来比
  const previous = (at >= 0 ? list.slice(0, at) : []).filter((r) => r.status === "done").at(-1) ?? null;
  let previousReport: Record<string, unknown> | null = null;
  if (previous) {
    try { previousReport = digestOf((JSON.parse(fs.readFileSync(runFile(ctx, found.key, previous.run_id), "utf8")) as StoredRun).report, "tactic"); }
    catch { previousReport = null; }   // 上一次的报告文件没了：只剩摘要能比
  }
  const run = settled(ctx, found.run);
  const total = Array.isArray(run.report?.samples) ? run.report.samples.length : 0;
  const omit = body.samples === false && !!run.report;
  return { ...run, report: omit ? { ...run.report, samples: [] } : run.report, previous, previous_report: previousReport, samples_omitted: omit, samples_total: total };
}

function doneReport(ctx: ServiceContext, body: Record<string, unknown>): { run: StoredRun; report: Record<string, unknown> } {
  const found = wantedRun(ctx, body);
  const run = readJsonCached<StoredRun>(runFile(ctx, found.key, found.run.run_id));
  if (run.status !== "done" || !run.report) fail("这次回测没有生成报告，没有样本明细", "not_found");
  return { run, report: run.report };
}

/** 样本明细的一页：筛选、排序、分页都在这里做 */
function runSamples(ctx: ServiceContext, body: Record<string, unknown>) {
  const { report } = doneReport(ctx, body);
  return pageSamples(report, tacticSampleSpec, parseSampleQuery(body, tacticSampleSpec));
}

/** 按当前筛选和排序导出全部行：一次生成整份 CSV（每个持有档各带一列） */
function runCsv(ctx: ServiceContext, body: Record<string, unknown>) {
  const { run, report } = doneReport(ctx, body);
  const q: SampleQuery = parseSampleQuery(body, tacticSampleSpec);
  const name = run.name.replace(CSV_NAME_RE, "_").slice(0, 40) || "战法";
  return { filename: `${name}_${run.owner.kind === "tactic" ? `v${run.owner.version}` : "预设"}_${run.run_id}.csv`, ...samplesCsv(report, tacticSampleSpec, q) };
}

/**
 * 取消一次在跑的回测：停掉 Python，记录写成「已取消」，不留统计和报告。
 * 已经跑完的不动（照实回它现在的状态）；跑它的进程不在了的，读出来本来就是「没跑完」。
 */
async function runCancel(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal) {
  const found = wantedRun(ctx, body);
  const run = settled(ctx, found.run);
  let stopped = false;
  if (run.status === "running") stopped = await requestCancel(run.run_id, cancelFile(ctx, found.key, run.run_id), ownerLock(ctx, found.key));
  const now = settled(ctx, findRun(ctx, run.run_id)?.run ?? run);
  return { ok: true as const, cancelled: now.status === "cancelled", stopped, status: now.status, view: await tacticsView(ctx, {}, signal) };
}

function runsOfTarget(ctx: ServiceContext, body: Record<string, unknown>): { runs: RunSummary[] } {
  const key = body.preset !== undefined ? `preset-${presetId(body.preset)}` : tacticId(body.tactic_id);
  return { runs: (readStore(ctx).runs[key] ?? []).map((r) => settled(ctx, r)).reverse() };
}

// ---------------------------------------------------------------- 面板更新

interface PanelOutcome { ok: boolean; note: string; error: string | null; refused?: { reason: string; remedy: string } | null; last?: string | null }

/**
 * 补到最近交易日。`stopped` 是 `null` 或 `{date, reason}`（契约第 0 节）：某一天重试后仍下载失败，停在那儿了 ——
 * 这次算没成，下次从那天接着来。别的进程正在写面板时 Python 直接拒绝，原样记下 reason / remedy，不当成出错。
 */
async function runPanelUpdate(ctx: ServiceContext, opts: PyOpts): Promise<PanelOutcome> {
  const r = await py(ctx, { action: "panel_update" }, opts);
  let out: PanelOutcome;
  if (!r.ok) out = "refused" in r ? { ok: false, note: "", error: null, refused: r.refused } : { ok: false, note: "", error: r.error };
  else {
    const fetched = Array.isArray(r.result.fetched) ? r.result.fetched.length : 0;
    const status = (r.result.status && typeof r.result.status === "object" ? r.result.status : {}) as Record<string, unknown>;
    const last = strOrNull(status.last) ?? "未知";
    const stopped = r.result.stopped;
    if (stopped) {
      const failedMap = (status.failed && typeof status.failed === "object" ? status.failed : {}) as Record<string, unknown>;
      // 老写法是日期字符串、原因在 status.failed[日期]；现在是 {date, reason}。两种都认
      const o = (typeof stopped === "object" ? stopped : { date: stopped }) as { date?: unknown; reason?: unknown };
      const date = typeof o.date === "string" ? o.date : "某一天";
      const reason = typeof o.reason === "string" && o.reason ? o.reason : typeof failedMap[date] === "string" ? (failedMap[date] as string) : "";
      out = { ok: false, note: "", error: redact(`停在 ${date}${reason ? `：${reason}` : ""}（面板到 ${last}，这次补了 ${fetched} 天）`, 300) };
    } else out = { ok: true, note: `面板已补到 ${last}，这次补了 ${fetched} 天`, error: null, last: strOrNull(status.last) };
  }
  try { writeJson(panelStateFile(ctx), { last_at: new Date().toISOString(), error: out.error, refused: out.refused ?? null }); } catch { /* 状态没记上不影响面板本身 */ }
  return out;
}

/** 页面点的「更新面板」：后台跑，立即返回。已经在更新就什么都不做 */
function startPanelUpdate(ctx: ServiceContext): void {
  const release = tryAcquireOwnershipIn(panelLock(ctx));
  if (!release) return;
  const id = `panel-${crypto.randomBytes(3).toString("hex")}`;
  const job = runPanelUpdate(ctx, { timeoutMs: PANEL_UPDATE_TIMEOUT_MS }).then(() => undefined, () => undefined).finally(() => { release(); panelJobs.delete(id); });
  panelJobs.set(id, job);
}
const panelJobs = new Map<string, Promise<void>>();

/**
 * 页面点「更新面板」：别的进程正在写面板（命令行在回补历史、定时任务在补……）就不起新的，
 * 把那句进度说明原样回给页面（`refused`）；否则后台开始补。
 */
async function panelUpdateAction(ctx: ServiceContext, signal: AbortSignal) {
  const status = await py(ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  const busy = status.ok ? panelUpdating(ctx, status.result) : null;
  if (busy) return { ok: true as const, refused: { reason: `${busy.text}，等它结束再更新`, remedy: "面板一次只能有一个任务在写；等它结束后再点一次" }, view: await tacticsView(ctx, {}, signal) };
  startPanelUpdate(ctx);
  return { ok: true as const, refused: null, view: await tacticsView(ctx, {}, signal) };
}
/** 等本进程里后台的面板更新收尾（测试用） */
export async function tacticsPanelIdle(): Promise<void> {
  while (panelJobs.size) await Promise.allSettled([...panelJobs.values()]);
}

/**
 * 定时任务「战法面板更新」：交易日收盘后把面板补到当天。不推送消息。
 * 没补成就抛错（定时机制会记下原因、隔 10 分钟再试）；面板还是空的不算错 —— 不知道从哪天补起，只说明一句。
 */
export async function tacticsPanelJob(j: Pick<JobContext, "ctx" | "signal"> & { day?: string }): Promise<JobResult> {
  const status = await py(j.ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS, signal: j.signal });
  if (j.signal.aborted) throw new Error("已取消");
  if (!status.ok) throw new Error(`面板状态没读到：${why(status)}`);
  try { sweepTacticTrash(j.ctx); tacticsModeHooks.sweep?.(j.ctx); } catch { /* 回收区没清成不挡补面板 */ }
  if (status.result.empty === true) return { messages: [], note: "面板还是空的，先回补一段历史（python -m backtest.tactics.panel build），之后每天收盘后自动接着补" };
  const release = tryAcquireOwnershipIn(panelLock(j.ctx));
  if (!release) return { messages: [], note: "面板正在更新（页面上点的），这次不重复跑" };
  try {
    const out = await runPanelUpdate(j.ctx, { timeoutMs: PANEL_JOB_TIMEOUT_MS, signal: j.signal });
    if (!out.ok) throw new Error(`面板没补成：${out.refused ? [out.refused.reason, out.refused.remedy].filter(Boolean).join("；") : out.error}`);
    // 定时任务只在交易日跑：补完面板还没到今天，就是今天的盘后包还没发布。抛出去让 Core 隔 10 分钟再试，
    // 试够次数仍没有就算了，第二天的更新会一起补上
    if (j.day && out.last && out.last < j.day) throw new Error(`今天（${j.day}）的盘后包还没发布，面板只到 ${out.last}`);
    return { messages: [], note: out.note };
  } finally { release(); }
}

// ---------------------------------------------------------------- 动作入口

export async function tacticsAction(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const withView = async () => ({ ok: true as const, view: await tacticsView(ctx, {}, signal) });
  switch (body.action) {
    case "save": return save(ctx, body, signal);
    case "clone_preset": return clonePreset(ctx, body, signal);
    case "delete": remove(ctx, body); return withView();
    case "restore": restore(ctx, body); return withView();
    case "purge": purge(ctx, body); return withView();
    case "reorder": reorder(ctx, body); return withView();
    case "toggle": toggle(ctx, body); return withView();
    case "run": return startRun(ctx, body, signal);
    case "run_cancel": return runCancel(ctx, body, signal);
    case "run_get": return runGet(ctx, body);
    case "run_samples": return runSamples(ctx, body);
    case "run_csv": return runCsv(ctx, body);
    case "runs": return runsOfTarget(ctx, body);
    case "panel_update": return panelUpdateAction(ctx, signal);
    default:
      if (typeof body.action === "string" && body.action.startsWith("mode_") && tacticsModeHooks.act) return tacticsModeHooks.act(ctx, body, signal);
      return fail("不支持的战法操作");
  }
}

registerView({ id: "tactics", label: "战法", run: tacticsView, act: tacticsAction });
