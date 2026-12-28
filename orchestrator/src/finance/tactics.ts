/**
 * 战法（研究 → 模式研究 → 战法）：用户配的一条买卖规则，由程序确定性回测。
 *
 * 规则怎么校验、怎么回测、报告长什么样，都在 Python 侧（`backtest/tactics/`，契约见 `backtest/tactics/CONTRACT.md`）；
 * 这里只做四件事：存战法和版本、起 Python 进程、把回测结果落盘、给页面拼一屏。
 *
 * - 视图 `tactics`：读取 = 指标目录 + 预设 + 我的战法（含各版本、规则文字、最近一次回测摘要）+ 面板状态
 *   + 模式（`tactic_modes.ts` 接进来的那一段）。
 * - 动作：save / delete / restore / purge / reorder / toggle / clone_preset / run / run_cancel / run_get / run_samples / run_csv / compare_tactics /
 *   runs / today（今日入选：按战法的盘后选股层在最近一个已收盘交易日选一次）/ panel_update / open_gate / side_status；
 *   `mode_*` 交给 `tactic_modes.ts`，`intraday_*` 交给 `tactic_intraday.ts`。
 * - 规则里用到「在我的自选里」时，回测、今日入选、模式回测和账本把现在的自选名单（只含 A 股 6 位代码）随请求交给 Python
 *   （`tactic_watchlist.ts`），不落进回测记录。持仓不交（持仓不进任何规则）。
 * - 旧「模式研究 → 观察」里存的规则，第一次读战法时一次性转成「我的战法」（`tactic_migrate.ts`）。
 * - 收盘后的数据链（契约第 12 节）：16:45「战法题材成分快照」刷新交易日历、落今天的题材成分快照（只联网取数）→
 *   17:30「战法面板更新」把面板补到当天（只算增量）→ 接着补当天的龙虎榜、分钟线和除权股票的股本（面板里有了当天才取得到）；
 *   21:00「战法数据夜间补齐」派生口径升级了先整条重算，再把晚到的龙虎榜、缺的分钟线补上；夜里 02:00「战法数据夜间重算」
 *   做股本每周全量、整条重算兜底、列式文件清理。派生口径升级还没整条重算时面板一天都不往后算，任何时刻只有一种口径。
 * - 存储：`<数据根>/tactics/tactics.json`（战法与版本只追加，另存各战法的回测摘要；删掉的战法连回测摘要进 `trash`，
 *   30 天内可恢复）、`<数据根>/tactics/runs/<战法>/<runId>.json`（完整报告，每条战法留最近 20 次）。
 * - 「谁在跑」走 coordination.ts：每条战法的回测、取消标记在用户范围；全站同时最多几个回测、面板更新、旁路回补在全站范围。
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
import { registerBackgroundService } from "../background_services.ts";
import { withSpawnSlot } from "../spawn_limit.ts";
import { type Coordination, coordination, type Release } from "../coordination.ts";
import { registerView } from "../views.ts";
import { declareDocKind, userStore } from "../user_store.ts";
import { provenance, preflight, conflicts, fingerprint, compareSamples, type Frozen, type Provenance } from "./tactic_lab.ts";
import { tacticContext } from "./tactic_watchlist.ts";
import { CSV_NAME_RE, digestOf, pageSamples, parseQuery as parseSampleQuery, samplesCsv, tacticSampleSpec, type SampleQuery } from "./tactic_samples.ts";
import type { JobContext, JobResult } from "../notify.ts";
import { inHeavySlot } from "./heavy_slot.ts";

// ---------------------------------------------------------------- 形状（与 desktop/.../lib/tactics.ts 同一份）

export type Ast = Record<string, unknown>;
export interface RuleLine { section: string; text: string }
export interface TacticError { path: string; message: string }
export type RunOwner = { kind: "tactic"; id: string; version: number } | { kind: "preset"; id: string; version: null };
/** cancelled = 用户点了取消：进程已停，没有报告，也不留半截结果 */
export type RunStatus = "running" | "done" | "refused" | "failed" | "cancelled";
export type RunRange = { months: 3 | 6 | 12 | 24 } | { start: string; end: string };
export interface RunSettings { execution?: "strict" | "explore"; range: RunRange; commission_bps: number; slippage_pct: number; oos_ratio: number; ex_right?: "adjust" | "drop" }
export interface RunSummary {
  provenance?: Provenance; forward?: string;
  run_id: string; owner: RunOwner; name: string; status: RunStatus; started_at: string; finished_at: string | null;
  settings: RunSettings; stats: Record<string, unknown> | null; default_hold: number | null;
  range: { start: string; end: string } | null; trading_days: number | null; data_as_of: string | null;
  refused: { reason: string; remedy: string } | null; error: string | null;
}
/** 落盘的完整记录；`run_get` 返回时再补上 previous */
interface StoredRun extends RunSummary { tactic: Ast; rules_text: string[]; report: Record<string, unknown> | null; rules_rev?: number }
export interface RunRecord extends StoredRun {
  previous: RunSummary | null;
  /** 上一次那份报告里用来逐表对比的几块（档位、按月、样本内外、样本去向）；上一次的报告文件读不到时是 null */
  previous_report: Record<string, unknown> | null;
  /** 这次取的时候没带样本明细（明细分页另取：`run_samples`） */
  samples_omitted: boolean;
  /** 样本明细一共多少条 */
  samples_total: number;
}
/**
 * 规则文字的写法版本。写法改了（这一版：时刻类指标写成 09:25，不再是 925）就加一：
 * 已存的版本在下次打开战法页时、旧报告在下次打开时，按新写法重渲染一次（规则本身不动）
 */
export const RULES_REV = 2;
// 战法详情可切换两种撮合口径，补齐严格规则文本。历史报告仍沿用报告生成时的口径。
// 4 = 龙虎榜两个席位条件换了可选项：已存的版本重新校验一遍，过不了的写明要改哪里。以后条件的可选项有删改也要加一
const VERSION_RULES_REV = 4;

export interface Version {
  version: number; created_at: string; name: string; tactic: Ast; rules_text: string[]; strict_rules_text?: string[]; rules: RuleLine[]; rules_rev?: number;
  /** 这个版本过不了现在的规则校验（条件的可选项变了等）时要改什么；能用的版本没有这一项 */
  problems?: string[];
}
export interface StoredTactic { id: string; enabled: boolean; from_preset: string | null; versions: Version[] }
/** 回收区里的一条战法：战法本身、它的回测摘要、什么时候删的。报告文件留在原处，清理时一起删 */
export interface TrashedTactic { tactic: StoredTactic; runs: RunSummary[]; deleted_at: string }
export interface Store { schema: 1; freezes?: Frozen[]; attempts?: Record<string, number>; tactics: StoredTactic[]; runs: Record<string, RunSummary[]>; trash: TrashedTactic[] }
/** 回收区的一行（战法和模式同一形状） */
export interface TrashItem { id: string; name: string; version: number; deleted_at: string; purge_at: string; run_count: number; booking?: boolean }
export interface Preset {
  id: string; note: string; description: string; tactic: Ast; valid: boolean;
  rules_text: string[]; strict_rules_text?: string[]; explore?: boolean; experimental?: boolean; archived?: boolean;
}
/** 盘中买点组的模板：一键带进编辑器的一组条件 */
export interface BuyGroupTemplate { id: string; name: string; note: string; description: string; group: Record<string, unknown>; valid: boolean; text: string }

export interface TacticsView {
  indicators: unknown[];
  not_in_phase1: unknown[];
  /** 各组旁路数据（股本、龙虎榜、分钟线、题材成分……）本机从哪天起有：`indicators` 动作的 `side` 原样 */
  indicators_side: Record<string, unknown> | null;
  buy_group_templates: BuyGroupTemplate[];
  /** 开仓判定的默认配置（Python 给的原样）：模式编辑器打开「开仓判定」时的起点；没读到是 null */
  open_gate_default: Record<string, unknown> | null;
  /** 旁路数据回补的情况（最近各一趟：16:45 题材成分快照、面板更新后、21:00 夜间补齐、02:00 夜间重算） */
  side: SideView;
  presets: (Preset & { last_run: RunSummary | null; run_count: number })[];
  tactics: { id: string; enabled: boolean; from_preset: string | null; version: number; name: string; versions: Version[]; last_run: RunSummary | null; run_count: number }[];
  /** 旧「观察」规则 id → 迁过来的战法 id（迁移记录原样）：旧地址 `/candidates?rule=` 照它落到对应战法 */
  migrated_rules: Record<string, string>;
  panel: PanelView | null;
  running: { run_id: string; owner: RunOwner; started_at: string }[];
  /** 模式（多战法 + 仓位、名额、风控的虚拟账户）：`tactic_modes.ts` 填；那个模块没加载时是空数组 */
  modes: unknown[];
  examples?: unknown[];
  examples_updating?: boolean;
  examples_error?: string | null;
  /** 回收区：删掉的战法和模式，`TRASH_DAYS` 天内可恢复，到期连回测记录一起清理 */
  trash: { days: number; tactics: TrashItem[]; modes: TrashItem[] };
  errors: string[];
}

/** 谁在写面板：Python 的 `panel_status.updating`（契约第 4 节）原样；只有本服务自己的更新占位占着时由这里补一份 */
export interface PanelUpdating {
  active: true; inferred: boolean; pid: number | null; since: string | null;
  action: string | null; range: { start: string; end: string } | null; phase: string | null; current: string | null; text: string;
}
export type PanelView = Record<string, unknown> & {
  example_history_problems?: Record<string, string>;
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
/** 同时最多几个回测进程 */
export const MAX_CONCURRENT_RUNS = 2;
export const RUN_TIMEOUT_MS = 300_000;
/** 用到分钟线的回测（盘中买点组、跌破分时均价、盘中风控）每个交易日多读一个分钟文件，比纯日线慢得多 */
export const MINUTE_RUN_TIMEOUT_MS = 1_200_000;
/** 删掉的战法、模式在回收区留多少天 */
export const TRASH_DAYS = 30;
/** 单战法回测同时输出多档事件样本和逐笔估值，单独设置上限。测试里调小。 */
export const tacticsLimits = {
  runTimeoutMs: RUN_TIMEOUT_MS, minuteRunTimeoutMs: MINUTE_RUN_TIMEOUT_MS, cancelCheckMs: 400, jobWaitMs: 240_000,
  /**
   * 16:45 那趟交易日历、题材成分快照没取成时，17:30 面板更新自己再取一次，等它多久（题材成分约 5 分钟）：
   * 等到取完再补面板，不靠 10 分钟后重试 —— 那样 17:45 的模式账本会被拖到 18:00 以后
   */
  preWaitMs: 600_000,
  /**
   * 面板补到当天以后，接着补当天的龙虎榜、分钟线、股本那一趟，等它多久。这一趟要 5 到 6 分钟：原来只等 4 分钟（jobWaitMs），
   * 每个交易日 17:30 第一次都记成失败，十分钟后重试才算成
   */
  postWaitMs: 600_000,
  /** 夜里补记模拟账本时，另一趟旁路回补正在跑就等它做完：隔多久看一次、最多等多久（测试里调小） */
  nightBooksWaitMs: 15_000, nightBooksMs: 3 * 3600_000,
  pythonOutputMiB: 64, singleTacticOutputMiB: 96,
};
const PANEL_UPDATE_TIMEOUT_MS = 600_000;
/** 首次约 60 个交易日，每个盘后包约 10 秒，另留出重试、派生和列式转换时间。 */
const PANEL_BUILD_TIMEOUT_MS = 30 * 60_000;
/** 夜里 02:00 那一趟：每 7 天一轮的股本全量约半小时，还缺席位原文的龙虎榜历史取到开跑后 35 分钟为止，再加上整条重算 */
const SIDE_TIMEOUT_MS = 3_000_000;
/** 派生口径版本变了的整条重算（21:00 夜间补齐开头）：实测 152 天约 130 秒，留足余量 */
const REDERIVE_TIMEOUT_MS = 1_200_000;
/** 白天和 21:00 那几趟（不做股本全量、不做整条重算）：题材成分约 5 分钟，一个交易日的分钟线一两分钟 */
const SIDE_LIGHT_TIMEOUT_MS = 900_000;
/**
 * 「战法面板更新」这个定时任务的时限（登记在 schedule.ts 的 timeoutMs）：16:45 的快照没取成时要先等它重取（最多 preWaitMs），
 * 再补面板。面板这一步用剩下的时间，留一点余量让 Python 先于任务收尾
 */
export const PANEL_JOB_LIMIT_MS = 1_200_000;
const PANEL_JOB_TIMEOUT_MS = PANEL_JOB_LIMIT_MS - 20_000;
export const QUICK_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 3_000;

// ---------------------------------------------------------------- Python 进程

/** Python 侧的三种回复：成立、不成立（是结论，原样给用户看）、真出错 */
export type PyReply =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; refused: { reason: string; remedy: string } }
  | { ok: false; error: string };

export type PyCtx = Pick<ServiceContext, "repoRoot" | "dataRoot" | "python">;
export interface PyOpts { timeoutMs: number; signal?: AbortSignal }
type ModuleOpts = PyOpts & { singleTactic?: boolean; giveBackMemory?: boolean; onLine?: (line: string) => void };

/**
 * 「大块内存用完就还给系统」的三个开关：Linux 上启动器给每个 Node 进程设了（startup.ts 的 `withMallocTuning`），
 * 取数环境是白名单，默认不带到 Python。整条重算要逐天过手几十 MB 的数据，用完的大块留着不还，占用会随天数一路涨：
 * 实测 325 个交易日最高 408 MB，用完就还只要 200 MB 左右。外面没设（macOS、Windows）就不带。
 */
export const MALLOC_ENV_KEYS = ["MALLOC_ARENA_MAX", "MALLOC_MMAP_THRESHOLD_", "MALLOC_TRIM_THRESHOLD_"] as const;
const mallocEnv = (source: NodeJS.ProcessEnv = process.env): Record<string, string> =>
  Object.fromEntries(MALLOC_ENV_KEYS.flatMap((key) => source[key] === undefined ? [] : [[key, source[key]!]]));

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
 * 起一个 Python 模块（`python -m <module> <args>`）：stdin 一份 JSON（可以没有），stdout 一份 JSON。
 * 起不来、超时、被取消、输出不是 JSON —— 都回 `{ok:false, error}` 并带原因，不抛、更不当成功。
 * 退出码非 0 而 stdout 是一份合规的「不成立」回复（回补入口被别的进程占着时就是这样）时照那份回复给。
 * 用 `close` 而不是 `exit`：`exit` 时 stdout 可能还没读完，会拿到截断的 JSON。
 */
function spawnModule(ctx: PyCtx, module: string, args: string[], stdin: string | null, opts: ModuleOpts): Promise<PyReply> {
  // 短调用(开仓读数、指标目录、面板状态这类 30 秒内的)和取数的一次一进程共用子进程名额(spawn_limit.ts):
  // 一个长任务里同时起好几个 Python 会把电脑内存挤满。回测、面板更新这类长任务另有自己的名额上限,不在这里排
  if (opts.timeoutMs > QUICK_TIMEOUT_MS) return runModule(ctx, module, args, stdin, opts);
  const wait = AbortSignal.any([...(opts.signal ? [opts.signal] : []), AbortSignal.timeout(opts.timeoutMs)]);
  return withSpawnSlot(() => runModule(ctx, module, args, stdin, opts), wait)
    .catch((): PyReply => ({ ok: false, error: opts.signal?.aborted ? "已取消" : `排队超过 ${Math.round(opts.timeoutMs / 1000)} 秒没轮到，没跑` }));
}

function runModule(ctx: PyCtx, module: string, args: string[], stdin: string | null, opts: ModuleOpts): Promise<PyReply> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) { resolve({ ok: false, error: "已取消" }); return; }
    const child = spawn(ctx.python, ["-m", module, ...args], {
      cwd: ctx.repoRoot,
      // 取数那套最小环境（不带任何模型密钥）；数据根显式交过去，Python 才读得到同一份面板
      env: fetchEnv({ VRA_DATA_ROOT: path.resolve(ctx.dataRoot), ...(opts.giveBackMemory ? mallocEnv() : {}) }),
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    const limitMiB = opts.singleTactic ? tacticsLimits.singleTacticOutputMiB : tacticsLimits.pythonOutputMiB;
    const maxBytes = limitMiB * 1024 * 1024;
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
    child.stdin.end(stdin ?? "");
    child.stdout.on("data", (chunk: Buffer) => { outLen += chunk.length; if (outLen > maxBytes) stop("overflow"); else out.push(chunk); });
    // 回补会往 stderr 写很多进度：只留最后一段，报错时带上
    let pending = "";
    child.stderr.on("data", (chunk: Buffer) => {
      err.push(chunk);
      if (err.length > 32) err.shift();
      if (opts.onLine) {
        const lines = (pending + chunk.toString("utf8")).split("\n");
        pending = lines.pop()!.slice(-1024);
        for (const line of lines) opts.onLine(line);
      }
    });
    child.on("error", (e) => done({ ok: false, error: `Python 没起来：${redact(e.message, 200)}` }));
    child.on("close", (code, signal) => {
      if (stopped === "timeout") return done({ ok: false, error: `超过 ${Math.round(opts.timeoutMs / 1000)} 秒没跑完，已停止` });
      if (stopped === "cancelled") return done({ ok: false, error: "已取消" });
      if (stopped === "overflow") return done({ ok: false, error: opts.singleTactic
        ? `回测报告超过 ${limitMiB} MiB，已停止。请缩短区间、减少每日入选数或持有档位后重试。`
        : "输出太大，已停止" });
      if (signal) return done({ ok: false, error: signal === "SIGKILL"
        ? "计算进程被系统强制终止，可能是内存不足。请稍后重试，或缩短回测区间。"
        : `计算进程中途停止（${signal}），没有生成完整结果。` });
      const text = (out.length === 1 ? out[0]! : Buffer.concat(out, outLen)).toString("utf8");
      out.length = 0;
      let parsed: unknown;
      let shaped: PyReply | null = null;
      try { parsed = JSON.parse(text); shaped = shapeReply(parsed); } catch { parsed = undefined; }
      if (code !== 0) {
        if (shaped && !shaped.ok) return done(shaped);
        const tail = Buffer.concat(err).toString("utf8").trim().split("\n").slice(-2).join(" / ");
        return done({ ok: false, error: `进程退出码 ${code}：${redact(tail, 200) || "没有报错信息"}` });
      }
      if (parsed === undefined) return done({ ok: false, error: `输出不是 JSON：${redact(text.slice(0, 200), 200)}` });
      done(shaped ?? { ok: false, error: `输出的形状不对：${redact(text.slice(0, 200), 200)}` });
    });
  });
}

/** `python -m backtest.tactics.cli`：请求从 stdin 进 */
const spawnPython = (ctx: PyCtx, request: Record<string, unknown>, opts: PyOpts): Promise<PyReply> =>
  spawnModule(ctx, "backtest.tactics.cli", [], JSON.stringify(request), {
    ...opts, singleTactic: request.action === "run",
  });
/** `python -m backtest.tactics.sources.backfill <args>`：旁路数据回补（联网，慢），不走 cli 的动作表 */
const spawnBackfill = (ctx: PyCtx, args: string[], opts: PyOpts): Promise<PyReply> =>
  spawnModule(ctx, "backtest.tactics.sources.backfill", args, null, { ...opts, giveBackMemory: true });

/** Python 调用是可替换的依赖：测试里换成替身，不真起进程 */
export const tacticsDeps: {
  python(ctx: PyCtx, request: Record<string, unknown>, opts: PyOpts): Promise<PyReply>;
  backfill(ctx: PyCtx, args: string[], opts: PyOpts): Promise<PyReply>;
  intraday(ctx: PyCtx, request: Record<string, unknown>, opts: ModuleOpts): Promise<PyReply>;
} = {
  python: spawnPython, backfill: spawnBackfill,
  intraday: (ctx, request, opts) => spawnModule(ctx, "backtest.tactics.intraday_mode", [], JSON.stringify(request), opts),
};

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

// ---------------------------------------------------------------- 指标目录、预设、面板状态按版本缓存

/**
 * 打开战法页原来每次起 3 个 Python 进程(指标目录、预设、面板状态),账本、开仓读数又各起一个。
 * 它们只取决于两样东西:战法程序本身(backtest/tactics 下的文件)和数据区里的面板(tactics/panel)。
 * 这里按「程序版本 + 面板版本」记住结果:内存一份,数据区 `tactics/py-cache/` 一份(全是公开的程序输出和全市场面板读数,
 * 不含谁的战法、模式);两样都没变就直接给,所有用户共用,重启后也不用再起进程。
 * - 面板正在写(Python 的进度文件还在,或本服务的面板更新锁有人拿着)时不读也不记,现问 Python;
 * - 面板状态里有「已下载还没算好」「正在更新」的,不记;
 * - 页面只是拿来显示的,上面两种情况先回上一份(见 `servedPy`),不每个请求都起 Python。
 * 规则本身照旧由 Python 确定性计算,这里只记它算出来的结果,不改、不补。
 */
type CachedAction = "indicators" | "presets" | "panel_status";
const PANEL_DEPENDENT: Record<CachedAction, boolean> = { indicators: true, presets: false, panel_status: true };
const STAMP_TTL_MS = 5_000;
let codeStampMemo: { repo: string; at: number; stamp: string } | null = null;

/** 战法程序的版本:backtest/tactics 下的 .py / .json,加上它用到的几个外面的文件(席位对照表、北交所新老代码对照表、不设涨跌幅的第一天改了,用到它们的读数和账本都要重算) */
export function tacticsCodeStamp(repoRoot: string, now = Date.now()): string {
  if (codeStampMemo && codeStampMemo.repo === repoRoot && now - codeStampMemo.at < STAMP_TTL_MS) return codeStampMemo.stamp;
  const h = crypto.createHash("sha1");
  const walk = (dir: string) => {
    let names: string[];
    try { names = fs.readdirSync(dir).sort(); } catch { return; }
    for (const n of names) {
      if (n === "__pycache__" || n.startsWith(".")) continue;
      const p = path.join(dir, n);
      let st: fs.Stats;
      try { st = fs.statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else if (/\.(py|json)$/.test(n)) h.update(path.relative(repoRoot, p)).update(fs.readFileSync(p));
    }
  };
  walk(path.join(repoRoot, "backtest", "tactics"));
  for (const f of ["backtest/__init__.py", "backtest/stdio_utf8.py", "backtest/engines/cn_first_days.py", "datasources/cn_equity_fees.json", ".agents/skills/data-access/scripts/sources/dragon_seats.py", "knowledge/market/bse-code-map.json", "knowledge/market/no-limit-first-days.json"]) {
    try { h.update(f).update(fs.readFileSync(path.join(repoRoot, f))); } catch { /* 没有就算了 */ }
  }
  const stamp = h.digest("hex").slice(0, 16);
  codeStampMemo = { repo: repoRoot, at: now, stamp };
  return stamp;
}

/** 面板内容摘要在发布时计算。旧库用文件签名，不能据此建立冻结验证。 */
export async function runProvenance(ctx: ServiceContext, tactic: unknown, settings: RunSettings): Promise<Provenance> {
  let snapshot: string | null = null;
  try {
    const meta = JSON.parse(fs.readFileSync(safePath(ctx, "tactics", "panel", "meta.json"), "utf8"));
    if (typeof meta.snapshot === "string" && !meta.deriving) snapshot = meta.snapshot;
  } catch { /* 初始化前、旧版本 */ }
  return provenance(snapshot ?? ("legacy-" + (await panelStamp(ctx) ?? "pending")), tacticsCodeStamp(ctx.repoRoot), tactic, settings);
}

/** 面板的版本:meta.json、写入锁、各年目录的修改时间;正在写 = null(不缓存) */
export async function panelStamp(ctx: ServiceContext): Promise<string | null> {
  const dir = safePath(ctx, "tactics", "panel");
  if (fs.existsSync(path.join(dir, "updating.json")) || (await panelBusy(ctx))) return null;
  const h = crypto.createHash("sha1");
  for (const f of ["meta.json", ".writer.lock"]) {
    try { const st = fs.statSync(path.join(dir, f)); h.update(`${f}:${st.size}:${st.mtimeMs}\n`); } catch { h.update(`${f}:-\n`); }
  }
  let years: string[] = [];
  try { years = fs.readdirSync(dir).filter((n) => /^\d{4}$/.test(n)).sort(); } catch { /* 还没有面板 */ }
  for (const y of years) { try { const st = fs.statSync(path.join(dir, y)); h.update(`${y}:${st.mtimeMs}\n`); } catch { /* 刚被删 */ } }
  return h.digest("hex").slice(0, 16);
}

/**
 * 测试里换了替身(tacticsDeps.python)时不记:替身的回答随测试步骤变,和磁盘上的程序、面板版本无关。
 * 要测缓存本身的测试把 tacticsPyCache.always 打开。
 */
export const tacticsPyCache = { always: false };
const memoOn = () => tacticsPyCache.always || tacticsDeps.python === spawnPython;
const pyMemo = new Map<string, { stamp: string; reply: PyReply }>();
/** 开仓读数按日子各记一份,翻过多少天就有多少份:内存里只留最近用的这些,其余在数据目录的文件里 */
const PY_MEMO_MAX = 32;
function rememberPy(key: string, stamp: string, reply: PyReply): void {
  pyMemo.delete(key);
  pyMemo.set(key, { stamp, reply });
  while (pyMemo.size > PY_MEMO_MAX) pyMemo.delete(pyMemo.keys().next().value!);
}
/** 测试用:内存里记着几份 */
export const pyMemoSize = (): number => pyMemo.size;
const pyFlights = new Map<string, Promise<PyReply>>();
const pyCacheFile = (ctx: ServiceContext, name: string) => safePath(ctx, "tactics", "py-cache", `${name}.json`);

/** 这份结果能不能记:成功,且面板状态不是「有没算好的日子 / 正在更新」 */
function cacheable(action: string, r: PyReply): boolean {
  if (!r.ok) return false;
  if (action === "panel_status" || action === "indicators") {
    const st = action === "panel_status" ? r.result : null;
    if (st && (st.pending || st.updating)) return false;
  }
  return true;
}

/** 按版本记住的一次 Python 调用;stamp 是 null(面板正在写)就照旧现问 */
async function memoPy(ctx: ServiceContext, name: string, stamp: string | null, request: Record<string, unknown>, opts: PyOpts): Promise<PyReply> {
  if (stamp === null || !memoOn()) return py(ctx, request, opts);
  const root = ctx.dataRoot;
  const memKey = `${root}|${name}`;
  const hit = pyMemo.get(memKey);
  if (hit && hit.stamp === stamp) { rememberPy(memKey, stamp, hit.reply); return hit.reply; }
  try {
    const f = JSON.parse(fs.readFileSync(pyCacheFile(ctx, name), "utf8")) as { stamp?: unknown; reply?: unknown };
    const reply = f && f.stamp === stamp ? shapeReply(f.reply) : null;
    if (reply && reply.ok) { rememberPy(memKey, stamp, reply); return reply; }
  } catch { /* 没记过或文件坏了:现问 */ }
  const flightKey = `${memKey}|${stamp}`;
  let flying = pyFlights.get(flightKey);
  if (!flying) {
    flying = py(ctx, request, { timeoutMs: opts.timeoutMs }).then((reply) => {
      if (cacheable(String(request.action), reply)) {
        rememberPy(memKey, stamp, reply);
        try { writeJson(pyCacheFile(ctx, name), { stamp, reply }); } catch { /* 写不了下次再问 */ }
      }
      return reply;
    }).finally(() => { if (pyFlights.get(flightKey) === flying) pyFlights.delete(flightKey); });
    pyFlights.set(flightKey, flying);
  }
  // 一个页面取消了不掐掉别人在等的那次
  if (!opts.signal) return flying;
  if (opts.signal.aborted) return { ok: false, error: "已取消" };
  const signal = opts.signal;
  return await new Promise<PyReply>((resolve) => {
    const onAbort = () => resolve({ ok: false, error: "已取消" });
    signal.addEventListener("abort", onAbort, { once: true });
    void flying!.then((r) => { signal.removeEventListener("abort", onAbort); resolve(r); });
  });
}

/** 这份结果此刻的版本:程序版本(和面板版本);面板正在写 = null */
async function stampOf(ctx: ServiceContext, action: CachedAction): Promise<string | null> {
  const panel = PANEL_DEPENDENT[action] ? await panelStamp(ctx) : "";
  return panel === null ? null : `${tacticsCodeStamp(ctx.repoRoot)}|${panel}`;
}

/** 指标目录 / 预设 / 面板状态:按程序版本(和面板版本)记住的结果。要拿它往下算的(记账、回测前检查)用这个 */
export async function cachedPy(ctx: ServiceContext, action: CachedAction, opts: PyOpts): Promise<PyReply> {
  return memoPy(ctx, action, await stampOf(ctx, action), { action }, opts);
}

/** 记不住的那些(面板正在写、还有没算好的日子),页面读到的同一份最多用这么久再问 Python */
export const LIVE_REUSE_MS = 15_000;
interface LiveReply { at: number; stamp: string; reply: PyReply }
const liveMemo = new Map<string, LiveReply>();

/** 同一个程序版本算出来的上一份,不管那时面板是哪一版;没有是 null */
function lastReply(ctx: ServiceContext, action: CachedAction): PyReply | null {
  const memKey = `${ctx.dataRoot}|${action}`, code = `${tacticsCodeStamp(ctx.repoRoot)}|`;
  const live = liveMemo.get(memKey);
  if (live?.stamp.startsWith(code)) return live.reply;
  const hit = pyMemo.get(memKey);
  if (hit?.stamp.startsWith(code)) return hit.reply;
  try {
    const f = JSON.parse(fs.readFileSync(pyCacheFile(ctx, action), "utf8")) as { stamp?: unknown; reply?: unknown };
    const reply = typeof f?.stamp === "string" && f.stamp.startsWith(code) ? shapeReply(f.reply) : null;
    return reply?.ok ? reply : null;
  } catch { return null; }
}

/** 更新前的那份面板状态:写明正在更新(进度文字等下一次问到 Python 再换上) */
function markUpdating(r: PyReply): PyReply {
  if (!r.ok || r.result.updating) return r;
  return { ok: true, result: { ...r.result, updating: { active: true, inferred: false, action: "update", text: "面板正在更新，这里先显示更新前的状态" } } };
}

/**
 * 页面读这三样用这个(只用来显示):
 * - 能按版本记住的,同 `cachedPy`;
 * - 面板正在写时先回上一份、注明「更新中」,面板状态在后台每 LIVE_REUSE_MS 至多问一次 Python(取进度),指标目录等写完再问;
 *   原来这段时间里每个请求都新起一个 Python。上一份都没有(刚换程序版本)才等这一次;
 * - 有没算好的日子的那种(可能挂好几个小时),几秒内的请求共用一次。
 */
export async function servedPy(ctx: ServiceContext, action: CachedAction, opts: PyOpts): Promise<PyReply> {
  if (!memoOn()) return cachedPy(ctx, action, opts);
  const version = await stampOf(ctx, action), memKey = `${ctx.dataRoot}|${action}`;
  const stamp = version ?? `${tacticsCodeStamp(ctx.repoRoot)}|busy`;
  const live = liveMemo.get(memKey);
  if (live?.stamp === stamp && Date.now() - live.at < LIVE_REUSE_MS) return live.reply;
  const ask = async (): Promise<PyReply> => {
    const reply = version === null ? await askBusy(ctx, action, stamp) : await memoPy(ctx, action, version, { action }, opts);
    if (reply.ok && !(version !== null && cacheable(action, reply))) liveMemo.set(memKey, { at: Date.now(), stamp, reply });
    return reply;
  };
  if (version !== null) return ask();
  const last = lastReply(ctx, action);
  if (!last) return ask();
  if (action !== "panel_status") return last;
  const shown = markUpdating(last);
  // 这次没问成也隔 LIVE_REUSE_MS 再问,不让后面的请求一个个去起
  void ask().then((r) => { if (!r.ok) liveMemo.set(memKey, { at: Date.now(), stamp, reply: shown }); });
  return shown;
}

/** 面板正在写时问一次 Python;同时来的共用这一次 */
function askBusy(ctx: ServiceContext, action: CachedAction, stamp: string): Promise<PyReply> {
  const key = `${ctx.dataRoot}|${action}|${stamp}`;
  let flying = pyFlights.get(key);
  if (!flying) {
    flying = py(ctx, { action }, { timeoutMs: QUICK_TIMEOUT_MS }).finally(() => { pyFlights.delete(key); });
    pyFlights.set(key, flying);
  }
  return flying;
}

/** 开仓读数:默认配置的结果只算一份(按日子记在数据区);自己改过配置的只在内存里记,不落盘 */
const gateMemo = new Map<string, PyReply>();
const GATE_MEMO_MAX = 64;
async function cachedOpenGate(ctx: ServiceContext, request: Record<string, unknown>, opts: PyOpts): Promise<PyReply> {
  const panel = await panelStamp(ctx);
  const day = typeof request.date === "string" ? request.date : "last";
  const stamp = panel === null ? null : `${tacticsCodeStamp(ctx.repoRoot)}|${panel}`;
  if (request.config === undefined) return memoPy(ctx, `open_gate-${day}`, stamp, request, opts);
  if (stamp === null || !memoOn()) return py(ctx, request, opts);
  const key = `${ctx.dataRoot}|${stamp}|${day}|${crypto.createHash("sha1").update(JSON.stringify(request.config)).digest("hex")}`;
  const hit = gateMemo.get(key);
  if (hit) return hit;
  const reply = await py(ctx, request, opts);
  if (reply.ok) {
    gateMemo.set(key, reply);
    if (gateMemo.size > GATE_MEMO_MAX) gateMemo.delete(gateMemo.keys().next().value!);
  }
  return reply;
}

/**
 * 某个已收盘交易日的情绪指数和五档(冰点 / 低迷 / 中性 / 活跃 / 高潮),默认配置,和战法页「开仓读数」同一份(面板里有这天才有)。
 * 只给这两项读数:是按固定公式折算的已发生盘面,不是操作意见。没算成给 reason。
 */
export async function emotionTierOf(ctx: ServiceContext, day: string, signal?: AbortSignal): Promise<{ index: number; tier: string } | { reason: string }> {
  const r = await cachedOpenGate(ctx, { action: "open_gate", date: day }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!r.ok) return { reason: "refused" in r ? r.refused.reason : r.error.slice(0, 80) };
  const e = (r.result as { emotion?: { index?: unknown; tier_label?: unknown } } | undefined)?.emotion;
  return typeof e?.index === "number" && Number.isFinite(e.index) && typeof e.tier_label === "string" && e.tier_label
    ? { index: e.index, tier: e.tier_label } : { reason: "面板这天的读数不够,情绪指数没出分" };
}

const CATALOG = ["presets", "indicators", "panel_status"] as const;

/** 把战法页要的三样按现在的版本备好(后台进程里跑,一个接一个;已经记住的不再起 Python) */
export async function warmTacticsCatalog(ctx: ServiceContext, signal?: AbortSignal): Promise<void> {
  for (const action of CATALOG) {
    if (signal?.aborted) return;
    await cachedPy(ctx, action, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  }
}

/** 三样都已经按现在的版本记住了 */
async function catalogWarm(ctx: ServiceContext): Promise<boolean> {
  for (const action of CATALOG) {
    const stamp = await stampOf(ctx, action);
    if (stamp === null || pyMemo.get(`${ctx.dataRoot}|${action}`)?.stamp !== stamp) return false;
  }
  return true;
}

/** 起来多久后备、没备齐隔多久再来、最多来几次 */
export const CATALOG_WARM = { delayMs: 15_000, retryMs: 120_000, tries: 5 };
/**
 * 后台进程起来就备一次:更新程序后版本变了,原来第一次打开战法页要等 3 个 Python。
 * 没备齐(面板正在写、Python 一时起不来)隔一会儿再来;一直齐不了(有没算好的日子,本来就记不住)就算了,收盘后那一趟会再备。
 */
export function startCatalogWarm(ctx: ServiceContext, o: typeof CATALOG_WARM = CATALOG_WARM): () => void {
  const controller = new AbortController();
  let left = o.tries;
  let timer: NodeJS.Timeout;
  const arm = (ms: number) => { timer = setTimeout(() => void go(), ms); timer.unref(); };
  const go = async () => {
    left--;
    let done = false;
    try { await warmTacticsCatalog(ctx, controller.signal); done = await catalogWarm(ctx); } catch { /* 下一次再来 */ }
    if (!done && left > 0 && !controller.signal.aborted) arm(o.retryMs);
  };
  arm(o.delayMs);
  return () => { clearTimeout(timer); controller.abort(); };
}
registerBackgroundService("finance-tactics-warm", (ctx) => startCatalogWarm(ctx), { workerOnly: true });

/** 测试用 */
export function resetTacticsPyCache(): void { pyMemo.clear(); liveMemo.clear(); pyFlights.clear(); gateMemo.clear(); codeStampMemo = null; }

// ---------------------------------------------------------------- 存储

export function fail(message: string, code = "bad_request"): never { throw new ServiceError(code, message); }

/** 战法库：`tactics/tactics.json`，编号固定为 tactics */
declareDocKind("tactics", { dir: "tactics", maxBytes: 32 * 1024 * 1024 });
/** 分时模式的个人配置与虚拟账户报告，各自按用户隔离 */
declareDocKind("tactic-intraday", { dir: "tactics/intraday", sealed: true, maxBytes: 64 * 1024 * 1024 });
/** 旧「观察」规则的迁移记录 `tactics/mode-studio-migration.json`（`tactic_migrate.ts` 写，这里读） */
declareDocKind("tactics-migration", { dir: "tactics" });
/** 旧「观察」的原文件 `mode-studio.json` 和改名留档的 `mode-studio.migrated-<日期>.json`，都在数据目录本身 */
declareDocKind("mode-studio", { dir: ".", maxBytes: 32 * 1024 * 1024 });
export const MIGRATION_ID = "mode-studio-migration";
export const SOURCE_ID = "mode-studio";

/** 回测报告（单份可达几十 MB）走文件：`tactics/runs/<战法>/<runId>.json` */
const ownerPrefix = (key: string) => `tactics/runs/${key}`;
const runKey = (key: string, runId: string) => `tactics/runs/${key}/${runId}.json`;
/** 这个用户数据目录里的占位与标记 */
export const userCoord = (ctx: ServiceContext): Coordination => coordination(ctx.dataRoot);
/** 全站共用的占位（回测名额、公共面板）：范围是共用数据根，本机版就是数据目录 */
export const sharedCoord = (ctx: ServiceContext): Coordination => coordination(ctx.dataRoot);
/** 一条战法同时只跑一个回测：从开跑占到落盘（用户范围） */
const runHold = (key: string) => `tactics/run/${key}`;
/** 全局同时最多 MAX_CONCURRENT_RUNS 个回测：本机 API 进程、后台进程、命令行起的服务互相看得到 */
const SLOT_HOLD = "tactics/run-slot";
/** 取消回测的标记：谁都可以放，跑这次回测的那个进程看到就停掉 Python（用户范围） */
const cancelFlag = (key: string, runId: string) => `tactics/cancel/${key}/${runId}`;
/** 补面板同时只有一个：页面点的（本机 API 进程）和收盘后的定时任务（后台进程）互相看得到（全站范围） */
const PANEL_HOLD = "tactics/panel-update";
const panelBusy = (ctx: ServiceContext): Promise<boolean> => sharedCoord(ctx).held(PANEL_HOLD);
const panelStateFile = (ctx: ServiceContext) => safePath(ctx, "tactics", "panel-update.json");
/** 旁路回补同时只有一趟：定时任务（后台进程）和页面点的面板更新（本机 API 进程）互相看得到（全站范围） */
const SIDE_HOLD = "tactics/side-backfill";
const sideStateFile = (ctx: ServiceContext) => safePath(ctx, "tactics", "side-backfill.json");

const TACTIC_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PRESET_ID_RE = /^[a-z][a-z0-9_]{0,39}$/;
const RUN_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const OWNER_KEY_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|preset-[a-z][a-z0-9_]{0,39})$/;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const ownerKey = (o: RunOwner): string => (o.kind === "preset" ? `preset-${o.id}` : o.id);

/** 没有存过是空库；内容坏了照样抛出（要让人看见，不能当成「没有战法」再把它覆盖掉） */
function parseStore(body: string | null): Store {
  if (body === null) return { schema: 1, tactics: [], runs: {}, trash: [] };
  const raw: unknown = JSON.parse(body);
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<Store>;
  return {
    schema: 1, tactics: Array.isArray(s.tactics) ? s.tactics : [], runs: s.runs && typeof s.runs === "object" ? s.runs : {},
    ...(Array.isArray(s.freezes) ? { freezes: s.freezes } : {}),
    ...(s.attempts ? { attempts: s.attempts } : {}),
    trash: Array.isArray(s.trash) ? s.trash.filter((t) => t && t.tactic && typeof t.deleted_at === "string") : [],
  };
}

export async function readStore(ctx: ServiceContext): Promise<Store> {
  return parseStore((await userStore(ctx.dataRoot).docs.get("tactics", "tactics"))?.body ?? null);
}

/** 读 → 改 → 写是一次原子更新：两个进程不互相覆盖。`fn` 同步，抛错就不写 */
export function mutate<T>(ctx: ServiceContext, fn: (s: Store) => T): Promise<T> {
  return userStore(ctx.dataRoot).docs.update("tactics", "tactics", (cur) => {
    const s = parseStore(cur);
    const result = fn(s);
    return { body: JSON.stringify(s), result };
  });
}

/** 回测报告：读不到（没有、被挤掉了）是 null */
export async function readReport<T>(ctx: ServiceContext, key: string): Promise<T | null> {
  const buf = await userStore(ctx.dataRoot).files.get(key);
  return buf === null ? null : (JSON.parse(buf.toString("utf8")) as T);
}
export async function writeReport(ctx: ServiceContext, key: string, value: unknown): Promise<void> {
  await userStore(ctx.dataRoot).files.put(key, JSON.stringify(value));
}

/** 面板、旁路回补的状态文件（跟着面板和对应的占位，不是使用者自己的数据） */
function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}


export const INTERRUPTED = "回测进程已中断，可能是服务重启或资源不足。未生成完整报告，请重新运行。";

// 占位按战法互斥，状态必须归到具体任务。新一轮启动不能让上次中断的记录重新显示在跑。
export async function heldRunId(c: Coordination, hold: string): Promise<string | null> {
  if (!await c.held(hold)) return null;
  // 滚动期间旧进程只占位，没有写入任务编号。
  return (await c.getFlag(hold)) ?? "legacy";
}
export async function holdRun(c: Coordination, name: string, runId: string): Promise<Release | null> {
  const unlock = await c.tryHold(name);
  if (!unlock) return null;
  try {
    await c.setFlag(name, runId);
    return async () => {
      try {
        if (await c.getFlag(name) === runId) await c.clearFlag(name);
      } finally { await unlock(); }
    };
  } catch (e) {
    await unlock().catch(() => {});
    throw e;
  }
}

/**
 * 占位只在写好最终摘要后归还。读摘要与查占位之间另一份 API 可能正好跑完，
 * 所以先按归属查完所有占位，有疑问时只复读一次整份摘要，不逐条读回测报告。
 * 同一个归属、同一个任务都对得上才采纳终态。仍然失联的记录只在返回时标为中断。
 */
export async function settleRunLists<T extends { run_id: string; status: RunStatus }>(
  ctx: ServiceContext, runs: Record<string, T[]>, hold: (key: string) => string,
  reload: (ctx: ServiceContext) => Promise<{ runs: Record<string, T[]> }>,
): Promise<Record<string, T[]>> {
  const suspect = new Map<string, string | null>();
  for (const [key, list] of Object.entries(runs)) {
    if (!list?.some((r) => r.status === "running")) continue;
    const id = await heldRunId(userCoord(ctx), hold(key));
    if (id !== "legacy" && list.some((r) => r.status === "running" && r.run_id !== id)) suspect.set(key, id);
  }
  if (!suspect.size) return runs;
  const fresh = await reload(ctx);
  const result = { ...runs };
  for (const [key, live] of suspect) {
    result[key] = runs[key]!.map((run) => {
      if (run.status !== "running" || run.run_id === live) return run;
      const final = fresh.runs[key]?.find((r) => r.run_id === run.run_id);
      if (final && final.status !== "running") return final;
      return { ...run, status: "failed", error: INTERRUPTED };
    });
  }
  return result;
}

async function settledAll(ctx: ServiceContext, key: string, runs: RunSummary[]): Promise<RunSummary[]> {
  return (await settleRunLists(ctx, { [key]: runs }, runHold, readStore))[key]!;
}

// ---------------------------------------------------------------- 视图

export async function loadPresets(ctx: ServiceContext, signal?: AbortSignal): Promise<{ presets: Preset[]; templates: BuyGroupTemplate[]; gateDefault: Record<string, unknown> | null } | { error: string }> {
  const r = await cachedPy(ctx, "presets", { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!r.ok) return { error: why(r) };
  const list = Array.isArray(r.result.presets) ? (r.result.presets as Preset[]) : [];
  const templates = Array.isArray(r.result.buy_group_templates) ? (r.result.buy_group_templates as BuyGroupTemplate[]) : [];
  return {
    presets: list.filter((p) => p && typeof p.id === "string" && PRESET_ID_RE.test(p.id)),
    templates: templates.filter((t) => t && typeof t.id === "string" && PRESET_ID_RE.test(t.id) && t.group && typeof t.group === "object"),
    gateDefault: r.result.open_gate_default && typeof r.result.open_gate_default === "object" && !Array.isArray(r.result.open_gate_default) ? (r.result.open_gate_default as Record<string, unknown>) : null,
  };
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
export async function panelUpdating(ctx: ServiceContext, status: Record<string, unknown>): Promise<PanelUpdating | null> {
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
  if (!(await panelBusy(ctx))) return null;
  if (status.empty === true) return { active: true, inferred: false, pid: null, since: null, action: "build", range: null, phase: null, current: null, text: "正在准备近 3 个月的日线行情" };
  return { active: true, inferred: false, pid: null, since: null, action: "update", range: null, phase: null, current: null, text: "正在把面板补到最近交易日" };
}

function exampleYear(status: Record<string, unknown>) {
  const first = strOrNull(status.first), last = strOrNull(status.last);
  if (!first || !last || !DAY_RE.test(last)) return null;
  const year = Number(last.slice(0, 4)) - 1;
  const start = last.endsWith("-02-29") ? year + "-02-28" : year + last.slice(4);
  const inYear = (d: unknown): d is string => typeof d === "string" && d >= start && d <= last;
  const sessions = Array.isArray(status.sessions) ? status.sessions.filter(inYear) : null;
  const gaps = [status.gaps, status.missing_sessions].some(days => Array.isArray(days) && days.some(inYear));
  return { first, start, sessions, gaps };
}

/** 示例中的换手率条件需要完整股本。只有日线或只有最近几天的涨停池时，不能算一年的示例收益。 */
export function exampleHistoryProblem(status: Record<string, unknown>): string | null {
  const year = exampleYear(status);
  if (!year) return "本机尚未准备好日线行情和股本。";
  const { first, start, sessions, gaps } = year;
  if (first > start || (sessions?.length ?? Number(status.days)) < 220 || gaps) return "本机日线不足一年或中间有缺日。";
  const cap = objOf(status.coverage).cap;
  const available = new Set(Array.isArray(cap) ? cap : []);
  const capStart = strOrNull(objOf(objOf(status.columns).cap).start);
  if (sessions && Array.isArray(cap) ? sessions.some(d => !available.has(d)) : !capStart || capStart > start) {
    return "股本数据不足，无法完整计算近一年的换手率。";
  }
  return null;
}

export const MINUTE_EXAMPLE_KEY = "wujiang_halfway";

/** 盘中买点和跌破分时均价都依赖分钟线。逐日核对，以免中间断档被视为未触发。 */
export function exampleHistoryProblems(status: Record<string, unknown>): Record<string, string> {
  const sessions = exampleYear(status)?.sessions;
  const minute = objOf(status.coverage).minute;
  const available = new Set(Array.isArray(minute) ? minute : []);
  if (sessions && sessions.length >= 220 && sessions.every(day => available.has(day))) return {};
  return { [MINUTE_EXAMPLE_KEY]: "近一年分钟行情不完整，暂用随包历史存档。" };
}

/** 视图里的面板状态：Python 的 panel_status 原样，加上本服务的更新状态 */
export async function panelView(ctx: ServiceContext, status: Record<string, unknown>): Promise<PanelView> {
  const update = panelUpdateState(ctx);
  return { ...status, example_history_problem: exampleHistoryProblem(status), example_history_problems: exampleHistoryProblems(status),
    updating: await panelUpdating(ctx, status), update_error: update.error, update_refused: update.refused, update_last_at: update.last_at };
}

/** 模式那一段由 `tactic_modes.ts` 加载时接进来：视图多一个 modes，`mode_*` 动作交给它 */
export const tacticsModeHooks: {
  view: ((ctx: ServiceContext, store: Store, presets: Preset[], problems: Record<string, string>) => Promise<Pick<TacticsView, "modes" | "examples" | "examples_updating" | "examples_error">>) | null;
  act: ((ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>) | null;
  trash: ((ctx: ServiceContext) => Promise<TrashItem[]>) | null;
  sweep: ((ctx: ServiceContext) => Promise<void>) | null;
  /** 夜里动过面板之后把模拟账本补记一遍（tactic_modes.ts 的 tacticBooksTonight） */
  books: ((j: Pick<JobContext, "ctx" | "signal"> & { day?: string }) => Promise<void>) | null;
} = { view: null, act: null, trash: null, sweep: null, books: null };

/** 回收区的到期日：删除后满 TRASH_DAYS 天 */
export const purgeAt = (deletedAt: string): string => new Date(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000).toISOString();
const expired = (deletedAt: string, now: number): boolean => !(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000 > now);

/** 回收区里到期的战法：从库里拿掉，连回测报告文件一起删。没有到期的就不写盘 */
export async function sweepTacticTrash(ctx: ServiceContext, now = Date.now()): Promise<string[]> {
  if (!(await readStore(ctx)).trash.some((t) => expired(t.deleted_at, now))) return [];
  const gone = await mutate(ctx, (store) => {
    const out = store.trash.filter((t) => expired(t.deleted_at, now)).map((t) => t.tactic.id);
    store.trash = store.trash.filter((t) => !out.includes(t.tactic.id));
    if (store.freezes) store.freezes = store.freezes.filter(f => !out.includes(f.key));
    if (store.attempts) for (const key of out) delete store.attempts[key];
    return out;
  });
  for (const id of gone) await userStore(ctx.dataRoot).files.removePrefix(ownerPrefix(id));
  return gone;
}

function tacticTrashItems(store: Store): TrashItem[] {
  return store.trash.map((t) => {
    const latest = t.tactic.versions.at(-1);
    return { id: t.tactic.id, name: latest?.name ?? "", version: latest?.version ?? 0, deleted_at: t.deleted_at, purge_at: purgeAt(t.deleted_at), run_count: t.runs.length };
  }).sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
}

type Rendered = { valid: boolean; problems: string[]; rules: RuleLine[]; rules_text: string[]; strict_rules_text?: string[] };
const renderedOf = (x: unknown): Rendered | null => {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  return {
    valid: o.valid === true,
    problems: Array.isArray(o.problems) ? o.problems.map(String) : [],
    rules: Array.isArray(o.rules) ? (o.rules as RuleLine[]).map((l) => ({ section: String(l?.section ?? ""), text: String(l?.text ?? "") })) : [],
    strict_rules_text: Array.isArray(o.strict_rules_text) ? o.strict_rules_text.map(String) : undefined,
    rules_text: Array.isArray(o.rules_text) ? (o.rules_text as unknown[]).map(String) : [],
  };
};

/** 已存版本里规则文字是旧写法的（rules_rev 不是当前值）：一次交给 Python 按新写法重渲染并存回去；没渲染成就下次再来 */
export async function refreshVersionRules(ctx: ServiceContext, signal?: AbortSignal): Promise<number> {
  const store = await readStore(ctx);
  const stale = [...store.tactics, ...store.trash.map((t) => t.tactic)]
    .flatMap((t) => t.versions.filter((v) => v.rules_rev !== VERSION_RULES_REV).map((v) => ({ id: t.id, version: v.version, tactic: v.tactic })))
    .slice(0, 500);
  if (!stale.length) return 0;
  const r = await py(ctx, { action: "render", tactics: stale.map((x) => x.tactic) }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!r.ok || !Array.isArray(r.result.items)) return 0;
  const items = (r.result.items as unknown[]).map(renderedOf);
  return mutate(ctx, (s) => {
    let n = 0;
    stale.forEach((x, i) => {
      const got = items[i];
      const v = [...s.tactics, ...s.trash.map((t) => t.tactic)].find((t) => t.id === x.id)?.versions.find((y) => y.version === x.version);
      if (!got || !v || v.rules_rev === VERSION_RULES_REV) return;
      // 没通过现在的校验（规则比引擎旧）：留着原来的文字，记上要改什么给页面写出来
      if (got.valid) { v.rules = got.rules; v.rules_text = got.rules_text; v.strict_rules_text = got.strict_rules_text; delete v.problems; n += 1; }
      else v.problems = got.problems;
      v.rules_rev = VERSION_RULES_REV;
    });
    return n;
  });
}

/** 迁移记录里转成功的规则：旧规则 id → 战法 id；没迁过、记录读不出都是空 */
async function migratedRules(ctx: ServiceContext): Promise<Record<string, string>> {
  try {
    const doc = await userStore(ctx.dataRoot).docs.get("tactics-migration", MIGRATION_ID);
    if (!doc) return {};
    const raw = JSON.parse(doc.body) as { converted?: unknown };
    const out: Record<string, string> = {};
    for (const c of Array.isArray(raw.converted) ? raw.converted : []) {
      const { rule_id, tactic_id } = (c ?? {}) as { rule_id?: unknown; tactic_id?: unknown };
      if (typeof rule_id === "string" && rule_id && typeof tactic_id === "string" && tactic_id) out[rule_id] = tactic_id;
    }
    return out;
  } catch { return {}; }
}

export async function tacticsView(ctx: ServiceContext, _query: Record<string, string> = {}, signal?: AbortSignal): Promise<TacticsView> {
  const quick = { timeoutMs: QUICK_TIMEOUT_MS, signal };
  try { await sweepTacticTrash(ctx); await tacticsModeHooks.sweep?.(ctx); } catch { /* 清理没做成不挡读取：下次再清 */ }
  // 旧「观察」规则一次性转成我的战法：原文件不在（迁过了，或从没用过）就什么都不做；动态 import 免得两个文件互相引用
  if (await userStore(ctx.dataRoot).docs.get("mode-studio", SOURCE_ID)) {
    try { await (await import("./tactic_migrate.ts")).migrateModeStudio(ctx, signal); } catch { /* 迁移没做成不挡读取：原文件还在，下次再迁 */ }
  }
  try { await refreshVersionRules(ctx, signal); } catch { /* 规则文字没刷新不挡读取：下次再刷 */ }
  const [ind, pre, status] = await Promise.all([
    servedPy(ctx, "indicators", quick), loadPresets(ctx, signal), servedPy(ctx, "panel_status", quick),
  ]);
  const store = await readStore(ctx);
  const errors: string[] = [];
  if (!ind.ok) errors.push(`指标目录没读到：${why(ind)}`);
  if ("error" in pre) errors.push(`预设战法没读到：${pre.error}`);
  if (!status.ok) errors.push(`面板状态没读到：${why(status)}`);
  const panel = status.ok ? await panelView(ctx, status.result) : null;
  const settledRuns = await settleRunLists(ctx, store.runs, runHold, readStore);
  const runsOf = (key: string) => settledRuns[key] ?? [];
  return {
    indicators: ind.ok && Array.isArray(ind.result.indicators) ? ind.result.indicators : [],
    not_in_phase1: ind.ok && Array.isArray(ind.result.not_in_phase1) ? ind.result.not_in_phase1 : [],
    indicators_side: ind.ok && ind.result.side && typeof ind.result.side === "object" && !Array.isArray(ind.result.side) ? (ind.result.side as Record<string, unknown>) : null,
    buy_group_templates: "error" in pre ? [] : pre.templates,
    open_gate_default: "error" in pre ? null : pre.gateDefault,
    side: await sideView(ctx),
    presets: "error" in pre ? [] : pre.presets.map((p) => { const runs = runsOf(`preset-${p.id}`); return { ...p, last_run: runs.at(-1) ?? null, run_count: runs.length }; }),
    tactics: store.tactics.map((t) => {
      const runs = runsOf(t.id);
      const latest = t.versions.at(-1)!;
      return { id: t.id, enabled: t.enabled, from_preset: t.from_preset, version: latest.version, name: latest.name, versions: t.versions, last_run: runs.at(-1) ?? null, run_count: runs.length };
    }),
    migrated_rules: await migratedRules(ctx),
    panel,
    running: Object.values(settledRuns).flat().filter((r) => r.status === "running")
      .map((r) => ({ run_id: r.run_id, owner: r.owner, started_at: r.started_at })),
    ...(tacticsModeHooks.view ? await tacticsModeHooks.view(ctx, store, "error" in pre ? [] : pre.presets, panel?.example_history_problems ?? exampleHistoryProblems({})) : { modes: [] }),
    trash: { days: TRASH_DAYS, tactics: tacticTrashItems(store), modes: tacticsModeHooks.trash ? await tacticsModeHooks.trash(ctx) : [] },
    errors,
  };
}

// ---------------------------------------------------------------- 战法的增删改

export interface Validated { tactic: Ast; rules_text: string[]; strict_rules_text?: string[]; rules: RuleLine[]; name: string; rules_rev: number }

/** 规则由 Python 校验；通过时拿回补完默认值的 AST 和渲染好的规则文字，界面不再另拼一套 */
export async function validate(ctx: ServiceContext, tactic: unknown, signal?: AbortSignal): Promise<{ ok: true; value: Validated } | { ok: false; errors: TacticError[] }> {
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
      tactic: ast as Ast, name, rules_rev: VERSION_RULES_REV,
      strict_rules_text: Array.isArray(r.result.strict_rules_text) ? r.result.strict_rules_text.map(String) : undefined,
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
  const saved = await mutate(ctx, (store) => {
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
  const saved = await mutate(ctx, (store) => {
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
async function remove(ctx: ServiceContext, body: Record<string, unknown>): Promise<void> {
  const id = tacticId(body.id);
  if (await userCoord(ctx).held(runHold(id))) fail("这条战法正在回测，等它跑完（或先取消）再删", "tactic_busy");
  await mutate(ctx, (store) => {
    const tactic = store.tactics.find((t) => t.id === id);
    if (!tactic) fail("这条战法已经不在了");
    store.tactics = store.tactics.filter((t) => t.id !== id);
    store.trash = [...store.trash.filter((t) => t.tactic.id !== id), { tactic, runs: store.runs[id] ?? [], deleted_at: new Date().toISOString() }];
    delete store.runs[id];
  });
}

/** 从回收区恢复：战法回到战法库末尾，回测记录原样回来 */
async function restore(ctx: ServiceContext, body: Record<string, unknown>): Promise<void> {
  const id = tacticId(body.id);
  await mutate(ctx, (store) => {
    const item = store.trash.find((t) => t.tactic.id === id);
    if (!item) fail("回收区里没有这条战法（可能已经到期清理了）");
    if (store.tactics.length >= MAX_TACTICS) fail(`我的战法最多 ${MAX_TACTICS} 条，先删掉不用的再恢复`);
    store.trash = store.trash.filter((t) => t.tactic.id !== id);
    store.tactics.push(item.tactic);
    if (item.runs.length) store.runs[id] = item.runs;
  });
}

/** 在回收区里彻底删除：不等到期，战法和回测记录现在就删，恢复不了 */
async function purge(ctx: ServiceContext, body: Record<string, unknown>): Promise<void> {
  const id = tacticId(body.id);
  await mutate(ctx, (store) => {
    if (!store.trash.some((t) => t.tactic.id === id)) fail("回收区里没有这条战法");
    store.trash = store.trash.filter((t) => t.tactic.id !== id);
    if (store.freezes) store.freezes = store.freezes.filter(f => f.key !== id);
    if (store.attempts) delete store.attempts[id];
  });
  await userStore(ctx.dataRoot).files.removePrefix(ownerPrefix(id));
}

async function reorder(ctx: ServiceContext, body: Record<string, unknown>): Promise<void> {
  const ids = Array.isArray(body.ids) ? body.ids : fail("请给出排好的顺序");
  await mutate(ctx, (store) => {
    const have = new Set(store.tactics.map((t) => t.id));
    if (ids.length !== have.size || new Set(ids).size !== ids.length || !ids.every((x) => typeof x === "string" && have.has(x))) fail("战法列表已经变了，刷新后再排");
    store.tactics = (ids as string[]).map((x) => store.tactics.find((t) => t.id === x)!);
  });
}

async function toggle(ctx: ServiceContext, body: Record<string, unknown>): Promise<void> {
  const id = tacticId(body.id);
  if (typeof body.enabled !== "boolean") fail("开关无效");
  await mutate(ctx, (store) => {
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
    const ok = (v: unknown): v is string => typeof v === "string" && DAY_RE.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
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
    ...(s.execution === undefined ? {} : { execution: s.execution === "strict" || s.execution === "explore" ? s.execution : fail("无效执行口径") }),
    commission_bps: num(s.commission_bps, 0, 30, "佣金（万分之几）", 2.5),
    slippage_pct: num(s.slippage_pct, 0, 2, "滑点（%）", 0.1),
    oos_ratio: num(s.oos_ratio, 0, 0.5, "样本外比例", 0.3),
    ...(s.ex_right ? { ex_right: s.ex_right as "adjust" | "drop" } : {}),
  };
}

/** 与 Engine.needs_minute / minute_for_order 对齐：多个盘中卖点也要读分钟线判断触发顺序。 */
export function usesMinute(tactic: unknown): boolean {
  if (!tactic || typeof tactic !== "object") return false;
  const t = tactic as { buy_groups?: unknown; exits?: unknown; fill?: { at?: unknown } };
  if (Array.isArray(t.buy_groups) && t.buy_groups.length > 0) return true;
  if (t.fill && typeof t.fill === "object" && t.fill.at === "intraday") return true;
  if (!Array.isArray(t.exits)) return false;
  const intraday = new Set<string>();
  for (const exit of t.exits) {
    if (!exit || typeof exit !== "object") continue;
    const type = (exit as { type?: unknown }).type;
    if (type === "below_vwap") return true;
    if (type === "stop_loss" || type === "trailing" || type === "take_profit") intraday.add(type);
  }
  return intraday.size > 1;
}
/** 回测的时限：读分钟线的放宽（契约第 13 节） */
export const runTimeoutFor = (tactic: unknown): number => (usesMinute(tactic) ? Math.max(tacticsLimits.runTimeoutMs, tacticsLimits.minuteRunTimeoutMs) : tacticsLimits.runTimeoutMs);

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

/** 占一个全局回测名额：都被占着（不论是哪个进程占的）就返回 null */
export function acquireRunSlot(ctx: ServiceContext): Promise<Release | null> {
  return sharedCoord(ctx).tryHold(SLOT_HOLD, { limit: MAX_CONCURRENT_RUNS });
}
export const SLOTS_FULL = `已经有 ${MAX_CONCURRENT_RUNS} 个回测在跑，等其中一个跑完（或取消一个）再来`;

/** 本进程里在跑的回测各自的取消开关：同一个进程里点取消立刻生效，不用等下一次看标记 */
const cancellers = new Map<string, AbortController>();

/**
 * 回测跑着的时候盯取消标记：本进程点的取消直接触发；别的进程放的标记隔 `cancelCheckMs` 看到。
 * 返回停止盯的函数（顺手把标记清掉）。
 */
export function watchCancel(c: Coordination, runId: string, flag: string): { signal: AbortSignal; stop: () => Promise<void> } {
  const ctl = new AbortController();
  cancellers.set(runId, ctl);
  let checking = false;
  const timer = setInterval(() => {
    if (ctl.signal.aborted || checking) return;
    checking = true;
    c.getFlag(flag).then((v) => { if (v !== null) ctl.abort(); }, () => { /* 下一次再看 */ }).finally(() => { checking = false; });
  }, tacticsLimits.cancelCheckMs);
  timer.unref();
  return {
    signal: ctl.signal,
    stop: async () => { clearInterval(timer); cancellers.delete(runId); await c.clearFlag(flag).catch(() => { /* 标记留着也只是让同一次回测停下 */ }); },
  };
}

/**
 * 请求取消一次在跑的回测：放下标记（跑它的进程不论是不是本进程都会看到），本进程里的直接触发；
 * 然后等到那次回测的占位归还（Python 已停、记录已写成「已取消」），最多等 `waitMs`。返回它是不是已经停了。
 */
export async function requestCancel(c: Coordination, runId: string, flag: string, hold: string, waitMs = 8_000): Promise<boolean> {
  await c.setFlag(flag, new Date().toISOString());
  cancellers.get(runId)?.abort();
  const deadline = Date.now() + waitMs;
  while (await c.held(hold)) {
    const other = await c.getFlag(hold);
    if (other !== null && other !== runId) break;
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  await c.clearFlag(flag);
  return true;
}

const summaryOf = (r: StoredRun): RunSummary => {
  const { tactic: _tactic, rules_text: _rules, report: _report, ...summary } = r;
  return summary;
};

async function putSummary(ctx: ServiceContext, key: string, summary: RunSummary): Promise<void> {
  const dropped = await mutate(ctx, (store) => {
    const list = store.runs[key] ?? [];
    const at = list.findIndex((r) => r.run_id === summary.run_id);
    if (at >= 0) list[at] = summary;
    else {
      const attempts = store.attempts ??= {};
      attempts[key] = (attempts[key] ?? list.length) + 1;
      list.push(summary);
    }
    const frozen = new Set(store.freezes?.filter(f => f.key === key).map(f => f.run_id));
    const gone: RunSummary[] = [];
    while (list.length > MAX_RUNS_PER_TACTIC) {
      const i = list.findIndex(r => !frozen.has(r.run_id));
      if (i === -1) break;
      gone.push(...list.splice(i,1));
    }
    store.runs[key] = list;
    return gone.map((r) => r.run_id);
  });
  for (const id of dropped) await userStore(ctx.dataRoot).files.remove(runKey(key, id));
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
  report.header = { ...objOf(report.header), provenance: base.provenance, ...(base.forward ? { forward: base.forward } : {}) };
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

/** 请求里点的是哪条：`{preset}` 或 `{tactic_id, version?}`（不给版本 = 最新） */
async function resolveTarget(ctx: ServiceContext, body: Record<string, unknown>, signal?: AbortSignal): Promise<{ owner: RunOwner; tactic: Ast; rulesText: string[] }> {
  if (body.preset !== undefined) {
    const want = presetId(body.preset);
    const loaded = await loadPresets(ctx, signal);
    if ("error" in loaded) fail(`预设战法没读到：${loaded.error}`, "tactics_unavailable");
    const preset = loaded.presets.find((p) => p.id === want);
    if (!preset) fail("预设战法不存在");
    return { owner: { kind: "preset", id: preset.id, version: null }, tactic: preset.tactic, rulesText: preset.rules_text ?? [] };
  }
  const id = tacticId(body.tactic_id);
  const stored = (await readStore(ctx)).tactics.find((t) => t.id === id);
  if (!stored) fail("这条战法已经不在了");
  const version = body.version === undefined ? stored.versions.at(-1)! : stored.versions.find((v) => v.version === body.version);
  if (!version) fail("这个版本不存在");
  return { owner: { kind: "tactic", id, version: version.version }, tactic: version.tactic, rulesText: version.rules_text };
}

async function startRun(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, forward?: Frozen): Promise<{ run_id: string; status: RunStatus }> {
  const settings = checkSettings(body.settings);
  const { owner, tactic, rulesText } = await resolveTarget(ctx, body, signal);
  const key = ownerKey(owner);
  const source = await runProvenance(ctx, tactic, settings);
  const runId = newRunId(new Date());
  // 占位里记下这次的编号：读记录时据此分清「在跑的是这一次」还是「上一次没跑完」
  const lock = await holdRun(userCoord(ctx), runHold(key), runId);
  if (!lock) fail("这条战法正在回测，等它跑完再来", "tactic_busy");
  const slot = await acquireRunSlot(ctx).catch(async (e: unknown) => { await lock(); throw e; });
  if (!slot) { await lock(); fail(SLOTS_FULL, "tactic_busy"); }
  const release = async () => { await Promise.allSettled([slot(), lock()]); };
  const base: StoredRun = {
    provenance: source, ...(forward ? { forward: forward.id } : {}),
    run_id: runId, owner, name: typeof tactic.name === "string" ? tactic.name : "", status: "running",
    started_at: new Date().toISOString(), finished_at: null, settings, stats: null, default_hold: null, range: null,
    trading_days: null, data_as_of: null, refused: null, error: null, tactic, rules_text: rulesText, report: null, rules_rev: RULES_REV,
  };
  try {
    await writeReport(ctx, runKey(key, runId), base);
    await putSummary(ctx, key, summaryOf(base));
  } catch (e) { await release(); throw e; }
  // 后台跑：不跟着这次请求的取消信号走（页面切走了回测照样跑完落盘），只受时限和用户点的「取消」约束
  const cancel = watchCancel(userCoord(ctx), runId, cancelFlag(key, runId));
  const job = (async () => {
    let finished: StoredRun;
    try {
      const { range, ...costs } = settings;
      const reply = await py(ctx, { action: "run", tactic, range, ...costs, ...(forward && "end" in range ? {as_of:range.end} : {}), ...await tacticContext(ctx, tactic) }, { timeoutMs: runTimeoutFor(tactic), signal: cancel.signal });
      if (reply.ok && !cancel.signal.aborted && (await runProvenance(ctx,tactic,settings)).snapshot !== source.snapshot) {
        throw new Error("计算中行情版本已变更，请使用新快照重新运行");
      }
      // 点了取消：不管 Python 停在哪一步，这次都记成「已取消」，不留统计和报告
      finished = cancel.signal.aborted ? { ...base, status: "cancelled", finished_at: new Date().toISOString() } : finishRun(base, reply, new Date().toISOString());
    } catch (e) {
      finished = { ...base, status: "failed", finished_at: new Date().toISOString(), error: e instanceof Error ? redact(e.message, 200) : "回测没跑完" };
    }
    await cancel.stop();
    try {
      // 跑的过程中战法被删了、或这条记录已经被挤出最近 20 次：不再写回去
      const still = ((await readStore(ctx)).runs[key] ?? []).some((r) => r.run_id === runId);
      if (still) { await writeReport(ctx, runKey(key, runId), finished); await putSummary(ctx, key, summaryOf(finished)); }
    } catch { /* 落盘失败：占位一还，这条「在跑」的记录读出来就是「没跑完」，不会被当成成功 */ }
    finally { await release(); inFlight.delete(runId); }
  })();
  inFlight.set(runId, job);
  return { run_id: runId, status: "running" };
}

/** 在 `prefix/<目录>/<runId>.json` 里找这次回测：返回目录名（战法或模式），没有是 null */
export async function findReportDir(ctx: ServiceContext, prefix: string, runId: string, dirRe: RegExp): Promise<string | null> {
  for (const f of await userStore(ctx.dataRoot).files.list(prefix)) {
    const parts = f.key.slice(prefix.length + 1).split("/");
    if (parts.length === 2 && parts[1] === `${runId}.json` && dirRe.test(parts[0]!)) return parts[0]!;
  }
  return null;
}

async function findRun(ctx: ServiceContext, runId: string): Promise<{ key: string; run: StoredRun } | null> {
  const key = await findReportDir(ctx, "tactics/runs", runId, OWNER_KEY_RE);
  if (!key) return null;
  const run = await readReport<StoredRun>(ctx, runKey(key, runId));
  return run ? { key, run } : null;
}

/** 一份报告有几 MB：翻页、导出时同一份会连着读好几次，留最近读的那一份（内容一变就重读） */
const lastRead: { id: string; updatedAt: number; size: number; value: unknown } = { id: "", updatedAt: 0, size: 0, value: null };
export async function readReportCached<T>(ctx: ServiceContext, key: string): Promise<T> {
  const files = userStore(ctx.dataRoot).files;
  const st = await files.stat(key);
  if (!st) fail("回测记录不存在", "not_found");
  const id = `${path.resolve(ctx.dataRoot)}|${key}`;
  if (lastRead.id !== id || lastRead.updatedAt !== st.updatedAt || lastRead.size !== st.size) {
    const buf = await files.get(key);
    if (!buf) fail("回测记录不存在", "not_found");
    const parsed = JSON.parse(buf.toString("utf8")) as T;
    lastRead.value = parsed;
    lastRead.id = id; lastRead.updatedAt = st.updatedAt; lastRead.size = st.size;
  }
  return lastRead.value as T;
}

/** 读取运行中记录和检查占位之间，另一份 API 可能已完成写盘并释放占位。只在疑似中断时再读一次。 */
export async function readRunState<T extends { run_id: string; status: RunStatus }>(ctx: ServiceContext, file: string, hold: string): Promise<T> {
  const run = await readReportCached<T>(ctx, file);
  if (run.status !== "running") return run;
  const id = await heldRunId(userCoord(ctx), hold);
  if (id === run.run_id || id === "legacy") return run;
  const final = await readReport<T>(ctx, file);
  if (!final) fail("回测记录不存在", "not_found");
  return final.status === "running" ? { ...final, status: "failed", error: INTERRUPTED } : final;
}

async function wantedRun(ctx: ServiceContext, body: Record<string, unknown>): Promise<{ key: string; run: StoredRun; store: Store }> {
  if (typeof body.run_id !== "string" || !RUN_ID_RE.test(body.run_id)) fail("回测记录不存在", "not_found");
  const store = await readStore(ctx);
  // 用摘要定位，轮询不遍历用户所有报告文件。旧文件丢失摘要时才按目录回查。
  const key = Object.keys(store.runs).find(k => OWNER_KEY_RE.test(k) && store.runs[k]?.some(r => r.run_id === body.run_id))
    ?? await findReportDir(ctx, "tactics/runs", body.run_id, OWNER_KEY_RE);
  if (!key) fail("回测记录不存在（每条战法只留最近 20 次）", "not_found");
  if (store.trash.some((t) => t.tactic.id === key)) fail("这条战法在回收区，恢复之后才能看它的回测", "not_found");
  const run = await readRunState<StoredRun>(ctx, runKey(key, body.run_id), runHold(key));
  return { key, run, store };
}

/**
 * `samples: false` 时不带样本明细（报告里最大的一块，分页另取 `run_samples`）；
 * `previous_report` 是上一次那份报告里逐表对比要用的几块，不带样本。
 */
/** 旧报告里「本次用的规则」是旧写法的：按这份报告当时的规则重渲染一次文字，存回报告文件（数字和规则本身不动） */
async function refreshRunRules(ctx: ServiceContext, key: string, run: StoredRun, signal?: AbortSignal): Promise<StoredRun> {
  if (run.rules_rev === RULES_REV || run.status !== "done" || !run.report || !run.tactic) return run;
  const r = await py(ctx, { action: "render", tactics: [run.tactic] }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!r.ok || !Array.isArray(r.result.items)) return run;
  const got = renderedOf(r.result.items[0]);
  const next: StoredRun = got?.valid
    ? { ...run, rules_text: got.rules_text, rules_rev: RULES_REV, report: { ...run.report, rules: got.rules, rules_text: got.rules_text } }
    : { ...run, rules_rev: RULES_REV };
  await writeReport(ctx, runKey(key, run.run_id), next);
  return next;
}

async function runGet(ctx: ServiceContext, body: Record<string, unknown>, signal?: AbortSignal): Promise<RunRecord> {
  const wanted = await wantedRun(ctx, body);
  let fresh = wanted.run;
  try { fresh = await refreshRunRules(ctx, wanted.key, wanted.run, signal); } catch { /* 文字没刷新不挡打开报告 */ }
  const found = { ...wanted, run: fresh };
  const list = found.store.runs[found.key] ?? [];
  const at = list.findIndex((r) => r.run_id === body.run_id);
  // 对比上一次：同一条战法更早的、最近一条跑完的。没跑完的、被拒绝的、取消的不拿来比
  const previous = (at >= 0 ? list.slice(0, at) : []).filter((r) => r.status === "done").at(-1) ?? null;
  let previousReport: Record<string, unknown> | null = null;
  // 正在轮询或未完成时只需摘要，不重复读取上一次的整包交易明细。
  if (previous && fresh.status === "done") {
    try {
      const prev = await readReport<StoredRun>(ctx, runKey(found.key, previous.run_id));
      previousReport = prev ? digestOf(prev.report, "tactic") : null;   // 上一次的报告没了：只剩摘要能比
    } catch { previousReport = null; }
  }
  const run = found.run;
  const total = Array.isArray(run.report?.samples) ? run.report.samples.length : 0;
  const omit = body.samples === false && !!run.report;
  return { ...run, report: omit ? { ...run.report, samples: [] } : run.report, previous, previous_report: previousReport, samples_omitted: omit, samples_total: total };
}

async function doneReport(ctx: ServiceContext, body: Record<string, unknown>): Promise<{ run: StoredRun; report: Record<string, unknown> }> {
  const { run } = await wantedRun(ctx, body);
  if (run.status !== "done" || !run.report) fail("这次回测没有生成报告，没有样本明细", "not_found");
  return { run, report: run.report };
}

/** 样本明细的一页：筛选、排序、分页都在这里做 */
async function runSamples(ctx: ServiceContext, body: Record<string, unknown>) {
  const { report } = await doneReport(ctx, body);
  return pageSamples(report, tacticSampleSpec, parseSampleQuery(body, tacticSampleSpec));
}

/** 按当前筛选和排序导出全部行：一次生成整份 CSV（每个持有档各带一列） */
async function runCsv(ctx: ServiceContext, body: Record<string, unknown>) {
  const { run, report } = await doneReport(ctx, body);
  const q: SampleQuery = parseSampleQuery(body, tacticSampleSpec);
  const name = run.name.replace(CSV_NAME_RE, "_").slice(0, 40) || "战法";
  return { filename: `${name}_${run.owner.kind === "tactic" ? `v${run.owner.version}` : "预设"}_${run.run_id}.csv`, ...samplesCsv(report, tacticSampleSpec, q) };
}

/**
 * 取消一次在跑的回测：停掉 Python，记录写成「已取消」，不留统计和报告。
 * 已经跑完的不动（照实回它现在的状态）；跑它的进程不在了的，读出来本来就是「没跑完」。
 */
async function runCancel(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal) {
  const found = await wantedRun(ctx, body);
  const run = found.run;
  let stopped = false;
  if (run.status === "running") stopped = await requestCancel(userCoord(ctx), run.run_id, cancelFlag(found.key, run.run_id), runHold(found.key));
  const now = (await settledAll(ctx, found.key, [(await findRun(ctx, run.run_id))?.run ?? run]))[0]!;
  return { ok: true as const, cancelled: now.status === "cancelled", stopped, status: now.status, view: await tacticsView(ctx, {}, signal) };
}

/** 只取每条战法最近一次完成的汇总。跳过正在跑、被拒和失败的记录，不读报告明细、台账，也不重新发起回测。 */
async function compareTactics(ctx: ServiceContext) {
  const { runs } = await readStore(ctx);
  const latest = Object.entries(runs).flatMap(([key, list]) => {
    if (!OWNER_KEY_RE.test(key)) return [];
    const last = list.filter(r => r.status === "done" && r.stats && ownerKey(r.owner) === key).at(-1);
    return last ? [last] : [];
  }).sort((a, b) => b.started_at.localeCompare(a.started_at));

  // 复用「对比上一次」的快照、引擎、参数与实际区间检查。战法本身允许不同，默认持有期与前向验证口径必须一致。
  const groups: RunSummary[][] = [];
  const unmatched: { run: RunSummary; reason: string }[] = [];
  for (const run of latest) {
    const p = run.provenance;
    if (!p?.snapshot || p.snapshot.startsWith("legacy-") || !p.signature || !p.engine || !run.range || run.default_hold == null) {
      unmatched.push({ run, reason: "无法核对快照、版本或区间" });
      continue;
    }
    const group = groups.find(([ref]) => ref && conflicts(ref, run).length === 0 &&
      ref.default_hold === run.default_hold && Boolean(ref.forward) === Boolean(run.forward) &&
      ref.trading_days === run.trading_days && ref.data_as_of === run.data_as_of);
    if (group) group.push(run);
    else groups.push([run]);
  }
  groups.sort((a, b) => b.length - a.length);
  return { groups, unmatched };
}

async function runsOfTarget(ctx: ServiceContext, body: Record<string, unknown>): Promise<{ runs: RunSummary[] }> {
  const key = body.preset !== undefined ? `preset-${presetId(body.preset)}` : tacticId(body.tactic_id);
  return { runs: (await settledAll(ctx, key, (await readStore(ctx)).runs[key] ?? [])).reverse() };
}

// ---------------------------------------------------------------- 旁路数据回补

/**
 * 战法面板的旁路数据（交易日历、题材成分、龙虎榜、分钟线、股本）每天分几趟补（时刻见 schedule.ts）：
 * - `pre`：16:45 刷新交易日历、落今天的题材成分快照（`backfill prepanel`，只联网取数），面板派生今天时要用；
 *   没取成的话 17:30 面板更新开头再跑一次；
 * - `post`：面板补到当天之后，取当天的龙虎榜、分钟线和除权除息股票的股本，面板增量重算（`backfill daily`）；
 * - `night`：21:00 夜间补齐，派生口径版本变了先整条重算（`backfill rederive`），面板没到当天再补面板，
 *   再把晚到的龙虎榜（近 10 个面板日）、缺的分钟线补上（`backfill daily`）；
 * - `heavy`：夜里 02:00，股本每周一轮全量、龙虎榜历史里还没存席位原文的日子、整条重算兜底、列式文件同步、清理（`backfill nightly`）。
 * 全站同一时刻只有一趟（`SIDE_HOLD`）；night、heavy 再排进重活名额（heavy_slot.ts），不和复盘补数这些大活同时起子进程。
 */
export type SidePhase = "pre" | "post" | "night" | "heavy";
export const SIDE_PHASES: readonly SidePhase[] = ["pre", "post", "night", "heavy"];
export interface SideRun {
  phase: SidePhase;
  /** post：面板补到了哪一天；其余：哪一天跑的（上海时区） */
  day: string;
  started_at: string; finished_at: string | null;
  /** null = 还在跑；进程没了而没写完的，读出来按「中途停了」算 */
  ok: boolean | null;
  /** true = 还在排队等重活名额（前面有复盘补数这类大活），轮到了才开始 */
  queued?: boolean;
  /** 没补成的（哪一类、为什么）：有一条这一趟就算没成，下次再跑会接着来 */
  problems: string[];
  /** 补了什么、还差什么（比如当天的龙虎榜还没发布） */
  notes: string[];
  /** 这一趟让面板从哪天起重算了；没有重算是 null */
  rederived_since: string | null;
  /** 面板到这一趟才做到当天（口径升级刚整条重算完，或盘后包发布晚了）：17:45 那次账本没记上 */
  caught_up?: boolean;
}
export type SideView = { running: boolean } & Record<SidePhase, SideRun | null>;
type SideStateFile = Record<SidePhase, SideRun | null> & { rederived: { at: string; since: string }[] };
type SideSummary = Pick<SideRun, "problems" | "notes" | "rederived_since" | "caught_up">;

/** 只认现在这几趟；旧版本的 pre 是原来 16:05 那一趟，形状一样，照样读 */
function readSideState(ctx: ServiceContext): SideStateFile {
  const empty = (): SideStateFile => ({ pre: null, post: null, night: null, heavy: null, rederived: [] });
  try {
    const raw = JSON.parse(fs.readFileSync(sideStateFile(ctx), "utf8")) as Record<string, unknown>;
    const out = empty();
    for (const phase of SIDE_PHASES) {
      const v = raw[phase] as SideRun | undefined;
      out[phase] = v && typeof v === "object" && typeof v.day === "string" ? { ...v, phase } : null;
    }
    out.rederived = Array.isArray(raw.rederived) ? (raw.rederived as { at?: unknown; since?: unknown }[]).filter((e): e is { at: string; since: string } => !!e && typeof e.at === "string" && typeof e.since === "string") : [];
    return out;
  } catch { return empty(); }
}

const SIDE_INTERRUPTED = "回补中途停了（服务重启或进程被结束），下次接着来";
/** 写着「在跑」而回补占位没人占着：跑它的进程已经没了，照实当成没补成（只在读时换，不落盘） */
const sideSettled = (run: SideRun | null, running: boolean): SideRun | null =>
  run && run.ok === null && !running ? { ...run, ok: false, queued: false, problems: [SIDE_INTERRUPTED] } : run;

export function sideRunning(ctx: ServiceContext): Promise<boolean> { return sharedCoord(ctx).held(SIDE_HOLD); }
export async function sideView(ctx: ServiceContext): Promise<SideView> {
  const st = readSideState(ctx);
  const running = await sideRunning(ctx);
  return { running, pre: sideSettled(st.pre, running), post: sideSettled(st.post, running), night: sideSettled(st.night, running), heavy: sideSettled(st.heavy, running) };
}
/** 正在跑的那一趟（没有是 null） */
const runningRun = (v: SideView): SideRun | null => SIDE_PHASES.map((p) => v[p]).find((r) => r?.ok === null) ?? null;
/** 旁路数据晚到、面板因此重算过的记录（账本据此判断自己是不是按旧数据记的） */
export function panelRederives(ctx: ServiceContext): { at: string; since: string }[] { return readSideState(ctx).rederived; }

const SIDE_LABEL: Record<string, string> = { calendar: "交易日历", themes: "题材成分", lhb: "龙虎榜", minute: "分钟线", capital: "股本与分红", panel: "面板重算" };
const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * 派生口径升级、还没整条重算时的那句话（Python 的 `rederive_due`）；没有是 null。
 * 这时面板一天都不往后算（新旧口径不混着算，回测读到的要么全旧要么全新），等 21:00 夜间补齐整条重算后一起补上
 */
function deferredNote(v: unknown): string | null {
  const due = objOf(v);
  return typeof due.since === "string"
    ? `口径升级，今晚 21:00 整条重算后补上今天（${due.since} 起按旧口径算的日子要整条重算；新旧口径不混着算，重算之前面板先不往后算）`
    : null;
}

/** `backfill daily` 的返回（契约第 12 节）→ 没补成的、补了什么、面板从哪天起重算 */
export function summarizeSide(result: Record<string, unknown>): Pick<SideRun, "problems" | "notes" | "rederived_since"> {
  const problems: string[] = [];
  const notes: string[] = [];
  for (const key of Object.keys(SIDE_LABEL)) {
    const part = objOf(result[key]);
    if (typeof part.error === "string" && part.error) problems.push(redact(`${SIDE_LABEL[key]}：${part.error}`, 240));
    const stopped = objOf(part.stopped);
    if (typeof stopped.date === "string") problems.push(redact(`${SIDE_LABEL[key]}停在 ${stopped.date}：${String(stopped.reason ?? "")}`, 240));
  }
  const lhb = objOf(result.lhb), minute = objOf(result.minute), cap = objOf(result.capital), panel = objOf(result.panel);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (n(lhb.fetched)) notes.push(`龙虎榜补了 ${n(lhb.fetched)} 天`);
  if (n(lhb.left)) notes.push(`龙虎榜还差 ${n(lhb.left)} 天，下一趟接着取；取到之前，用到龙虎榜席位的条件在这些日子按缺数据算`);
  const days = (v: unknown) => (Array.isArray(v) ? v.filter((d): d is string => typeof d === "string") : []);
  const pending = days(lhb.pending);
  // 半张榜（沪市或深市还没公布）原因写在 pending_reasons；查到空榜的照旧说「还没发布」
  const reasons = objOf(lhb.pending_reasons);
  const half = pending.filter((d) => typeof reasons[d] === "string" && (reasons[d] as string).includes("龙虎榜还没公布"));
  const empty = pending.filter((d) => !half.includes(d));
  if (empty.length) notes.push(`${empty.join("、")} 的龙虎榜还没发布，下一趟再取；用到龙虎榜的条件这一天先按缺数据算`);
  for (const d of half) notes.push(`${d} 的龙虎榜只有半张（${reasons[d] as string}），先不用，下一趟再取；用到龙虎榜的条件这一天先按缺数据算`);
  const provisional = days(lhb.provisional);
  if (provisional.length) notes.push(`${provisional.join("、")} 的龙虎榜是 18:30 前取的（上交所和席位明细可能还有晚到的），下一趟再核对一遍，变了面板会重算那天`);
  if (n(minute.fetched)) notes.push(`分钟线补了 ${n(minute.fetched)} 天`);
  if (n(minute.left)) notes.push(`分钟线还差 ${n(minute.left)} 天，下一趟接着补`);
  if (n(cap.failed)) problems.push(`股本有 ${n(cap.failed)} 只没取到`);
  if (n(cap.fetched)) notes.push(`股本重取 ${n(cap.fetched)} 只（新股 ${n(cap.new)}、除权除息 ${n(cap.ex)}、每周全量 ${n(cap.full)}）`);
  const since = typeof panel.rederived_since === "string" ? panel.rederived_since : null;
  if (since) notes.push(`面板从 ${since} 起重算过`);
  return { problems, notes, rederived_since: since };
}

/** 一趟要做的事：`began()` 在真正开始时调（排队等重活名额的，轮到了才算开始） */
type SideWork = (began: () => void) => Promise<SideSummary>;

async function backfillWork(ctx: ServiceContext, args: string[], timeoutMs: number): Promise<SideSummary> {
  const r = await tacticsDeps.backfill(ctx, args, { timeoutMs });
  const reply = shapeReply(r) ?? { ok: false as const, error: "输出的形状不对" };
  if (!reply.ok) return { problems: [why(reply)], notes: [], rederived_since: null };
  const sum = summarizeSide(reply.result);
  // 口径升级还没整条重算：这一趟没让面板往后算，写一句
  const deferred = deferredNote(objOf(reply.result.panel).deferred);
  return deferred ? { ...sum, notes: [...sum.notes, deferred] } : sum;
}

/**
 * 21:00 夜间补齐（在重活名额里跑）：
 * 1. 派生口径升级了：先整条重算（`backfill rederive`，17:30 只下载没派生的今天一起算上），面板里只留新口径；
 * 2. 面板没到当天（17:30 那次盘后包还没发布、或没跑成）再把面板补到当天（题材成分快照没落上的一起补上）；
 * 3. 再跑一趟 `backfill daily`：近 10 个面板日里还没有的龙虎榜（17:30 取的暂定榜在这里核对）、缺的分钟线、新股和除权除息的股本，
 *    变了的日子增量重算、同步列式文件。
 */
async function nightWork(ctx: ServiceContext, day: string): Promise<SideSummary> {
  const problems: string[] = [];
  const notes: string[] = [];
  let rederivedSince: string | null = null;
  let caughtUp = false;
  const panelStatus = () => py(ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS });
  let status = await panelStatus();
  const lastOf = () => (status.ok ? strOrNull(status.result.last) : null);
  const dueOf = () => (status.ok ? deferredNote(status.result.rederive_due) !== null : false);
  if (!status.ok) problems.push(`面板状态没读到：${why(status)}`);
  else if (dueOf() || !lastOf() || lastOf()! < day) {
    const release = await sharedCoord(ctx).tryHold(PANEL_HOLD);
    if (!release) notes.push(dueOf() ? "面板正在别处更新，这一趟不做整条重算，只补旁路数据" : "面板正在别处更新，这一趟只补旁路数据");
    else {
      try {
        if (dueOf()) {
          const since = strOrNull(objOf(status.result.rederive_due).since);
          const full = await backfillWork(ctx, ["rederive"], REDERIVE_TIMEOUT_MS);
          if (full.problems.length) problems.push(...full.problems.map((p) => `整条重算：${p}`));
          else notes.push(`口径升级，面板从 ${since ?? full.rederived_since ?? "第一天"} 起整条重算过`);
          rederivedSince = full.rederived_since;
          status = await panelStatus();
          caughtUp = status.ok && !dueOf() && (lastOf() ?? "") >= day;
        }
        const last = lastOf();
        if (status.ok && !dueOf() && (!last || last < day)) {
          const pre = await backfillWork(ctx, ["prepanel"], SIDE_LIGHT_TIMEOUT_MS);
          problems.push(...pre.problems);
          const out = await runPanelUpdate(ctx, { timeoutMs: PANEL_UPDATE_TIMEOUT_MS });
          if (!out.ok) problems.push(`面板没补成：${out.refused ? [out.refused.reason, out.refused.remedy].filter(Boolean).join("；") : out.error}`);
          else {
            notes.push(out.note);
            caughtUp = (out.last ?? "") >= day;
            if (out.last && out.last < day) notes.push(`${day} 的盘后包还没发布，面板只到 ${out.last}`);
          }
        }
      } finally { await release().catch(() => { /* 占位到期自己会放 */ }); }
    }
  }
  const side = await backfillWork(ctx, ["daily"], SIDE_LIGHT_TIMEOUT_MS);
  const since = [rederivedSince, side.rederived_since].filter((d): d is string => !!d).sort()[0] ?? null;
  return { problems: [...problems, ...side.problems], notes: [...notes, ...side.notes], rederived_since: since, ...(caughtUp ? { caught_up: true } : {}) };
}

/**
 * 夜里两趟（21:00、02:00）动过面板就接着把模拟账本补记一遍，不等第二天 17:45。动过面板有三种：口径升级整条重算；盘后包发布晚了，
 * 这一趟才补到当天；晚到的龙虎榜、分钟线让已经算过的日子重算。那天 17:45 的账本不是没记上，就是按不全的数据记的，
 * 次日计划要在第二天开盘前按齐的数据算好。要等这一趟回补结束（旁路回补占位放掉）才跑，不然账本会当成「还在取」。
 * 21:00 那趟认当天（面板没到当天就不补）；02:00 那趟的日子是次日，记到面板最后一天为止。
 */
const sideFollowups = new Set<Promise<void>>();
function booksAfterNight(ctx: ServiceContext, phase: "night" | "heavy", job: Promise<SideRun>): void {
  const follow = job.then(async (run) => {
    if (!tacticsModeHooks.books || (!run.caught_up && !run.rederived_since)) return;
    await tacticsModeHooks.books({ ctx, signal: new AbortController().signal, ...(phase === "night" ? { day: run.day } : {}) });
  }).catch(() => { /* 账本自己记下没记的原因；第二天 17:45 照常再记 */ }).finally(() => sideFollowups.delete(follow));
  sideFollowups.add(follow);
}

function sideWork(ctx: ServiceContext, phase: SidePhase, day: string): SideWork {
  switch (phase) {
    case "pre": return async (began) => { began(); return backfillWork(ctx, ["prepanel"], SIDE_LIGHT_TIMEOUT_MS); };
    case "post": return async (began) => { began(); return backfillWork(ctx, ["daily"], SIDE_LIGHT_TIMEOUT_MS); };
    case "night": return (began) => inHeavySlot(() => { began(); return nightWork(ctx, day); }, ctx);
    case "heavy": return (began) => inHeavySlot(() => { began(); return backfillWork(ctx, ["nightly"], SIDE_TIMEOUT_MS); }, ctx);
  }
}

const sideJobs = new Map<string, { phase: SidePhase; job: Promise<SideRun> }>();
/** 本进程正在占回补占位的那一小会儿：同时来的几次等同一个结果，不会把自己当成「别的进程在跑」 */
const sideStarting = new Map<string, { phase: SidePhase; p: Promise<{ job: Promise<SideRun> } | null> }>();
/** 等本进程里后台的旁路回补收尾（测试用） */
export async function tacticsSideIdle(): Promise<void> {
  while (sideJobs.size || sideFollowups.size) {
    await Promise.allSettled([...sideJobs.values()].map((s) => s.job));
    await Promise.allSettled([...sideFollowups]);
  }
}

/**
 * 起一趟旁路回补（后台跑，不跟着调用方的取消信号走：一趟可能比定时任务的 5 分钟上限长）。
 * 本进程已经有同一趟在跑就给那一趟；别的一趟、别的进程在跑给 null。结果写进 `side-backfill.json`。
 */
export function startSideBackfill(ctx: ServiceContext, phase: SidePhase, day: string): Promise<{ job: Promise<SideRun> } | null> {
  const key = path.resolve(ctx.dataRoot);
  const have = sideJobs.get(key);
  if (have) return Promise.resolve(have.phase === phase ? { job: have.job } : null);
  const starting = sideStarting.get(key);
  if (starting) return starting.phase === phase ? starting.p : Promise.resolve(null);
  const p = (async () => {
    const release = await sharedCoord(ctx).tryHold(SIDE_HOLD);
    if (!release) return null;
    const job = sideJob(ctx, key, phase, day, release, sideWork(ctx, phase, day));
    if (phase === "night" || phase === "heavy") booksAfterNight(ctx, phase, job);
    return { job };
  })().finally(() => sideStarting.delete(key));
  sideStarting.set(key, { phase, p });
  return p;
}

function sideJob(ctx: ServiceContext, key: string, phase: SidePhase, day: string, release: Release, work: SideWork): Promise<SideRun> {
  const queued = phase === "night" || phase === "heavy";
  let base: SideRun = { phase, day, started_at: new Date().toISOString(), finished_at: null, ok: null, ...(queued ? { queued: true } : {}), problems: [], notes: [], rederived_since: null };
  const save = (run: SideRun) => {
    const st = readSideState(ctx);
    const rederived = run.rederived_since && run.finished_at ? [...st.rederived, { at: run.finished_at, since: run.rederived_since }].slice(-30) : st.rederived;
    writeJson(sideStateFile(ctx), { ...st, [phase]: run, rederived });
  };
  const began = () => {
    if (!base.queued) return;
    base = { ...base, started_at: new Date().toISOString(), queued: false };
    try { save(base); } catch { /* 状态没记上不影响回补本身 */ }
  };
  const job = (async (): Promise<SideRun> => {
    let done: SideRun;
    try {
      save(base);
      const sum = await work(began);
      done = { ...base, queued: false, finished_at: new Date().toISOString(), ok: sum.problems.length === 0, ...sum };
    } catch (e) {
      done = { ...base, queued: false, finished_at: new Date().toISOString(), ok: false, problems: [e instanceof Error ? redact(e.message, 200) : "旁路回补没跑成"] };
    }
    if (!queued) delete done.queued;
    try { save(done); } catch { /* 状态没记上：占位一还，这一趟读出来是「中途停了」，下次会重跑 */ }
    return done;
  })().finally(async () => { await release().catch(() => { /* 占位到期自己会放 */ }); sideJobs.delete(key); });
  sideJobs.set(key, { phase, job });
  return job;
}

/** 等一趟回补，最多等 ms；到点还没完返回 "running"（回补照样在后台接着跑） */
async function waitSide(job: Promise<SideRun>, ms: number, signal?: AbortSignal): Promise<SideRun | "running"> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const late = new Promise<"running">((resolve) => {
    timer = setTimeout(() => resolve("running"), Math.max(0, ms));
    timer.unref();
    onAbort = () => resolve("running");
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try { return await Promise.race([job, late]); }
  finally { if (timer) clearTimeout(timer); if (onAbort) signal?.removeEventListener("abort", onAbort); }
}

const minutesSince = (iso: string): number => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
const STILL = (what: string, run: SideRun | null): string =>
  run?.queued ? `${what}在排队，等复盘补数这些大活做完再开始` : `${what}还在补${run ? `（已经 ${minutesSince(run.started_at)} 分钟）` : ""}`;
const shanghaiClock = (now: Date): { day: string; hm: string } => { const iso = new Date(now.getTime() + 8 * 3600_000).toISOString(); return { day: iso.slice(0, 10), hm: iso.slice(11, 16) }; };

/**
 * 16:45 快照和夜里两趟（pre / night / heavy）的定时任务共用：这一天的这一趟已经补成就不再跑（手动除外）；
 * 起一趟后等一会儿：补完照结果给（没补全抛出原因，定时机制隔 10 分钟再试，各类都是断点续传）；
 * 等不到（排在大活后面、或这一趟本来就长）不算失败，说明在后台接着跑，结果记在旁路数据状态里。
 */
async function nightlyPhase(j: Pick<JobContext, "ctx" | "signal"> & { manual?: boolean }, phase: "pre" | "night" | "heavy", day: string, label: string, quiet: string): Promise<JobResult> {
  const view = await sideView(j.ctx);
  const prev = view[phase];
  if (!j.manual && !view.running && prev?.day === day && prev.ok === true) return { messages: [], note: prev.notes.join("；") || quiet };
  const started = await startSideBackfill(j.ctx, phase, day);
  if (!started) throw new Error(`${STILL("另一趟旁路数据", runningRun(view))}，等它结束再${label}`);
  const out = await waitSide(started.job, tacticsLimits.jobWaitMs, j.signal);
  if (out === "running") return { messages: [], note: `${STILL(label, (await sideView(j.ctx))[phase])}，后台接着做完，结果记在战法页的旁路数据状态里` };
  if (!out.ok) throw new Error(`${label}没做完：${out.problems.join("；")}`);
  return { messages: [], note: out.notes.join("；") || quiet };
}

/** 面板状态读一次：空面板、读不到的情况各任务一样处理 */
async function panelReady(j: Pick<JobContext, "ctx" | "signal">, emptyNote: string): Promise<JobResult | null> {
  const status = await py(j.ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS, signal: j.signal });
  if (j.signal.aborted) throw new Error("已取消");
  if (!status.ok) throw new Error(`面板状态没读到：${why(status)}`);
  if (status.result.empty === true) return { messages: [], note: emptyNote };
  return null;
}

/**
 * 定时任务「战法题材成分快照」（交易日 16:45）：刷新交易日历、把当时的题材成分记在今天名下（`backfill prepanel`）。
 * 只联网取数，不派生面板、不占重活名额。收盘后成分不再变，16:45 取到的就是今天的成分；17:30 面板更新派生今天时用它。
 * 题材成分约 5 分钟，比任务上限长时在后台接着取；没取成抛出，隔 10 分钟再试，17:30 面板更新还会再取一次。不推送消息。
 */
export async function tacticsPreJob(j: Pick<JobContext, "ctx" | "signal"> & { day?: string; manual?: boolean }): Promise<JobResult> {
  const empty = await panelReady(j, "面板还是空的，题材成分快照等面板有了行情再取");
  if (empty) return empty;
  return nightlyPhase(j, "pre", j.day ?? shanghaiClock(new Date()).day, "交易日历、题材成分快照", "交易日历、题材成分快照都取好了");
}

/**
 * 定时任务「战法数据夜间补齐」（交易日 21:00）：派生口径升级了先整条重算；收盘后晚到的龙虎榜、没取全的分钟线当天夜里补上，
 * 不拖到第二天下午；17:30 那次面板没补到当天（盘后包发布晚了）的，这里先把面板补到当天。不推送消息。
 */
export async function tacticsNightJob(j: Pick<JobContext, "ctx" | "signal"> & { day?: string; manual?: boolean }): Promise<JobResult> {
  const empty = await panelReady(j, "面板还是空的，旁路数据要等面板有了行情才知道补哪些");
  if (empty) return empty;
  return nightlyPhase(j, "night", j.day ?? shanghaiClock(new Date()).day, "夜间补齐", "旁路数据都齐了");
}

/** 夜间重算白天不做：错过了夜里（服务停着）的，09:00 到 20:30 之间补跑时直接跳过，留给下一个夜里 */
export const HEAVY_DAYTIME = { from: "09:00", to: "20:30" };

/**
 * 定时任务「战法数据夜间重算」（每天 02:00，不看交易日：前一天开没开市都看一眼，没活就很快结束）：
 * 股本每周一轮全量（约半小时）、还没存席位原文的龙虎榜历史、21:00 没做成的整条重算（兜底）、列式文件同步，
 * 再清掉回收区里过期的战法和模式、换下来的旧版列式文件。不推送消息。
 */
export async function tacticsHeavyJob(j: Pick<JobContext, "ctx" | "signal"> & { day?: string; now?: Date; manual?: boolean }): Promise<JobResult> {
  const clock = shanghaiClock(j.now ?? new Date());
  if (!j.manual && clock.hm >= HEAVY_DAYTIME.from && clock.hm < HEAVY_DAYTIME.to) {
    return { messages: [], note: `已经 ${clock.hm}，白天（${HEAVY_DAYTIME.from}–${HEAVY_DAYTIME.to}）不做整条重算这类重活，留给下一个夜里` };
  }
  const empty = await panelReady(j, "面板还是空的，没有要重算的");
  if (empty) return empty;
  try { await sweepTacticTrash(j.ctx); await tacticsModeHooks.sweep?.(j.ctx); } catch { /* 回收区没清成不挡重算：下次再清 */ }
  return nightlyPhase(j, "heavy", j.day ?? clock.day, "夜间重算", "没有要重算的");
}

/**
 * 本机版的补跑（网站版没有这一段，服务器整夜开着）：电脑晚上常关着，21:00、02:00 两趟可能一直赶不上 ——
 * Core 的定时任务只在当天到点之后跑，21:00 那趟错过了第二天白天不会补；02:00 那趟白天开机会跳过（HEAVY_DAYTIME）。
 * - 17:30 面板更新发现口径升级还没整条重算：不等 21:00，马上在后台做 21:00 那一趟（整条重算、面板补到当天、补旁路数据，
 *   重算完接着记一次模式账本）。不然晚上不开机的电脑上面板会一直停着不往后算。
 * - 17:45 模式账本记完：今天凌晨 02:00 那趟没做成（电脑关着、或白天开机跳过了），在后台补做
 *   （股本每周全量、列式文件同步与清理、回收区）。
 * 21:00 的其余活（晚到的龙虎榜、缺的分钟线、17:30 那次没补到当天的面板）第二天 17:30 面板更新和它后面那一趟旁路回补会补上。
 * 都在重活名额里排队；补跑没起成不影响原任务的结果，只在说明里写一句。手动「立即运行」不连带补跑。
 */
export async function localCatchUp(j: Pick<JobContext, "ctx" | "day" | "manual">, phase: "night" | "heavy", r: JobResult): Promise<JobResult> {
  if (j.manual) return r;
  let extra: string | null = null;
  try { extra = phase === "night" ? await catchUpNight(j.ctx, j.day) : await catchUpHeavy(j.ctx, j.day); }
  catch { /* 补跑没起成：下一次 17:30 / 17:45 再看 */ }
  return extra ? { ...r, note: [r.note, extra].filter(Boolean).join("；") } : r;
}

async function catchUpNight(ctx: ServiceContext, day: string): Promise<string | null> {
  const status = await py(ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS });
  if (!status.ok || status.result.empty === true || deferredNote(status.result.rederive_due) === null) return null;
  const view = await sideView(ctx);
  if (view.night?.day === day && view.night.ok !== false) return null;   // 今天这一趟做过或正在做
  const started = await startSideBackfill(ctx, "night", day);
  if (!started) return "本机不等 21:00 整条重算：另一趟旁路数据在跑，21:00 或明天 17:30 再看";
  return "本机不等 21:00：已在后台开始整条重算，做完把面板补到今天、接着记一次模式账本";
}

async function catchUpHeavy(ctx: ServiceContext, day: string): Promise<string | null> {
  const view = await sideView(ctx);
  if (view.heavy?.day === day && view.heavy.ok !== false) return null;   // 今天凌晨做过或正在做
  const status = await py(ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS });
  if (!status.ok || status.result.empty === true) return null;
  try { await sweepTacticTrash(ctx); } catch { /* 回收区没清成不挡补跑 */ }
  const started = await startSideBackfill(ctx, "heavy", day);
  if (!started) return "今天凌晨的战法数据夜间重算没做成，另一趟旁路数据在跑，明天再补";
  return "今天凌晨 02:00 的战法数据夜间重算没做成（电脑关着或白天开机跳过了），已在后台补做";
}

// ---------------------------------------------------------------- 面板更新

interface PanelOutcome {
  ok: boolean; note: string; error: string | null; refused?: { reason: string; remedy: string } | null; last?: string | null;
  /** 派生口径升级、还没整条重算：这次只下载没派生，面板停在 last，等 21:00 夜间补齐整条重算后补上 */
  upgrade?: boolean;
}

/** 只接受服务端固定区间。示例多留四个月给均线、上市天数等前置计算。 */
function initialPanelRequest(months: 3 | 16) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const end = new Date(Date.UTC(y, m, d));
  const start = new Date(Date.UTC(y, m - months + 1, 0));
  start.setUTCDate(Math.min(d, start.getUTCDate()));
  return { action: "panel_build", start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

/**
 * 补到最近交易日。`stopped` 是 `null` 或 `{date, reason}`（契约第 0 节）：某一天重试后仍下载失败，停在那儿了 ——
 * 这次算没成，下次从那天接着来。别的进程正在写面板时 Python 直接拒绝，原样记下 reason / remedy，不当成出错。
 */
async function runPanelUpdate(ctx: ServiceContext, opts: PyOpts, initial: boolean | "examples" = false): Promise<PanelOutcome> {
  const r = await py(ctx, initial ? initialPanelRequest(initial === "examples" ? 16 : 3) : { action: "panel_update" }, opts);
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
    } else if (initial && !strOrNull(status.last)) {
      out = { ok: false, note: "", error: "近 3 个月没有可用的日线行情，请检查数据源后重试。" };
    } else {
      const deferred = deferredNote(status.rederive_due);
      out = deferred
        ? { ok: true, note: `${deferred}；这次下载了 ${fetched} 天，面板先停在 ${last}`, error: null, last: strOrNull(status.last), upgrade: true }
        : { ok: true, note: `面板已补到 ${last}，这次补了 ${fetched} 天`, error: null, last: strOrNull(status.last) };
    }
  }
  try { writeJson(panelStateFile(ctx), { last_at: new Date().toISOString(), error: out.error, refused: out.refused ?? null }); } catch { /* 状态没记上不影响面板本身 */ }
  return out;
}

/**
 * 面板补到 `last` 之后接着跑的那一趟旁路回补：这一天的龙虎榜、分钟线、除权股票的股本，面板里有了这一天才取得到；
 * 取完由 Python 让面板把这一天重算。这一天已经补成过就不再跑。
 * 返回 `{done: true, note}`，或 `{done: false, reason}`（还在跑 / 没补全）。
 */
async function sideAfterPanel(ctx: ServiceContext, last: string, waitMs: number, signal?: AbortSignal): Promise<{ done: true; note: string } | { done: false; reason: string }> {
  const view = await sideView(ctx);
  if (!view.running && view.post?.day === last && view.post.ok === true) return { done: true, note: view.post.notes.join("；") };
  const started = await startSideBackfill(ctx, "post", last);
  if (!started) return { done: false, reason: `${STILL("另一趟旁路数据", runningRun(view))}，等它结束` };
  const out = await waitSide(started.job, waitMs, signal);
  if (out === "running") return { done: false, reason: `${STILL(`${last} 的分钟线、龙虎榜`, (await sideView(ctx)).post)}，后台接着补` };
  if (!out.ok) return { done: false, reason: `${last} 的旁路数据没补全：${out.problems.join("；")}` };
  return { done: true, note: out.notes.join("；") };
}

/** 页面主动更新。普通首建只下载日线，用户点了补齐示例行情后才准备长区间和股本。 */
async function startPanelUpdate(ctx: ServiceContext, initial: boolean | "examples"): Promise<void> {
  const release = await sharedCoord(ctx).tryHold(PANEL_HOLD);
  if (!release) return;
  const id = `panel-${crypto.randomBytes(3).toString("hex")}`;
  const job = (async () => {
    const timeoutMs = initial === "examples" ? 4 * PANEL_BUILD_TIMEOUT_MS : initial ? PANEL_BUILD_TIMEOUT_MS : PANEL_UPDATE_TIMEOUT_MS;
    const out = await runPanelUpdate(ctx, { timeoutMs }, initial);
    if (initial === "examples" && out.ok && out.last) {
      const side = await startSideBackfill(ctx, "heavy", out.last);
      if (side) await side.job;
    }
    if (!initial && out.ok && out.last && !out.upgrade) await sideAfterPanel(ctx, out.last, SIDE_LIGHT_TIMEOUT_MS + 60_000);
  })().then(() => undefined, () => undefined).finally(async () => { await release().catch(() => { /* 占位到期自己会放 */ }); panelJobs.delete(id); });
  panelJobs.set(id, job);
}
const panelJobs = new Map<string, Promise<void>>();

/**
 * 页面点「更新面板」：别的进程正在写面板（命令行在回补历史、定时任务在补……）就不起新的，
 * 把那句进度说明原样回给页面（`refused`）；否则后台开始补。
 */
async function panelUpdateAction(ctx: ServiceContext, signal: AbortSignal, examples = false) {
  const status = await py(ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!status.ok) return fail(`面板状态没读到：${why(status)}`, "tactics_unavailable");
  const busy = await panelUpdating(ctx, status.result);
  if (busy) return { ok: true as const, refused: { reason: `${busy.text}，等它结束再更新`, remedy: "面板一次只能有一个任务在写；等它结束后再点一次" }, view: await tacticsView(ctx, {}, signal) };
  if (await sideRunning(ctx)) return { ok: true as const, refused: { reason: "旁路数据（题材成分、龙虎榜、分钟线、股本）正在回补，等它结束再更新面板", remedy: "回补完会自己让面板重算；过几分钟再点一次" }, view: await tacticsView(ctx, {}, signal) };
  signal.throwIfAborted();
  await startPanelUpdate(ctx, examples ? "examples" : status.result.empty === true);
  return { ok: true as const, refused: null, view: await tacticsView(ctx, {}, signal) };
}
/** 等本进程里后台的面板更新收尾（测试用） */
export async function tacticsPanelIdle(): Promise<void> {
  while (panelJobs.size) await Promise.allSettled([...panelJobs.values()]);
}

/**
 * 面板更新之前要有今天的题材成分快照（16:45「战法题材成分快照」取的）。取好了直接用；那一趟还在取就等它；
 * 没取成（或没跑）就在这里再取一次、等它取完 —— 不靠 10 分钟后重试，免得把 17:45 的模式账本拖到 18:00 以后。
 * 再取还是没取成也照常补面板（题材按近似算），写明 21:00 再补。
 */
async function prePanel(ctx: ServiceContext, day: string, signal: AbortSignal): Promise<{ done: true; note: string } | { done: false; reason: string }> {
  const view = await sideView(ctx);
  const finished = (run: SideRun): { done: true; note: string } => ({ done: true, note: run.ok ? "" : `交易日历、题材成分这次没取全（${run.problems.join("；")}），面板照常更新，21:00 夜间补齐再补` });
  if (!view.running && view.pre?.day === day && view.pre.ok === true) return finished(view.pre);
  const started = await startSideBackfill(ctx, "pre", day);
  if (!started) return { done: false, reason: `${STILL("另一趟旁路数据", runningRun(view))}，面板等它补完再更新` };
  const out = await waitSide(started.job, tacticsLimits.preWaitMs, signal);
  if (out === "running") return { done: false, reason: `${STILL("今天的交易日历、题材成分快照", (await sideView(ctx)).pre)}，后台接着取，取完面板再更新` };
  return finished(out);
}

/**
 * 定时任务「战法面板更新」（交易日 17:30）：用 16:45 取好的题材成分快照（没取成就先再取一次、等它取完），把面板补到当天，
 * 接着补当天的龙虎榜、分钟线和除权股票的股本。只算增量；派生口径升级了还没整条重算时面板一天都不往后算（新旧口径不混），
 * 写明「口径升级，今晚 21:00 整条重算后补上今天」，不算失败。不推送消息。
 * 没补成就抛错（定时机制会记下原因、隔 10 分钟再试）；面板还是空的不算错 —— 不知道从哪天补起，只说明一句。
 * 旁路数据那一趟还在跑（这一趟比等待时长还长）也抛出去，重试时接着看，不重复起。
 */
export async function tacticsPanelJob(j: Pick<JobContext, "ctx" | "signal"> & { day?: string }): Promise<JobResult> {
  const began = Date.now();
  const empty = await panelReady(j, "面板还是空的，先在战法库点「下载近 3 个月行情」，之后每天收盘后自动接着补");
  if (empty) return empty;
  const pre = await prePanel(j.ctx, j.day ?? shanghaiClock(new Date()).day, j.signal);
  if (!pre.done) throw new Error(pre.reason);
  if (await sideRunning(j.ctx)) throw new Error(`${STILL("旁路数据", runningRun(await sideView(j.ctx)))}，面板等它补完再更新`);
  const release = await sharedCoord(j.ctx).tryHold(PANEL_HOLD);
  if (!release) return { messages: [], note: "面板正在更新（页面上点的），这次不重复跑" };
  try {
    const out = await runPanelUpdate(j.ctx, { timeoutMs: Math.max(30_000, Math.min(PANEL_UPDATE_TIMEOUT_MS, PANEL_JOB_TIMEOUT_MS - (Date.now() - began))), signal: j.signal });
    if (!out.ok) throw new Error(`面板没补成：${out.refused ? [out.refused.reason, out.refused.remedy].filter(Boolean).join("；") : out.error}`);
    // 口径升级还没整条重算：今天只下载没派生，当天的龙虎榜、分钟线也留给 21:00 整条重算之后再补
    if (out.upgrade) return { messages: [], note: [pre.note, out.note].filter(Boolean).join("；") };
    // 定时任务只在交易日跑：补完面板还没到今天，就是今天的盘后包还没发布。抛出去让 Core 隔 10 分钟再试，
    // 试够次数仍没有就算了，21:00 的夜间补齐会再补
    if (j.day && out.last && out.last < j.day) throw new Error(`今天（${j.day}）的盘后包还没发布，面板只到 ${out.last}`);
    if (!out.last) return { messages: [], note: [pre.note, out.note].filter(Boolean).join("；") };
    const side = await sideAfterPanel(j.ctx, out.last, Math.max(5_000, Math.min(tacticsLimits.postWaitMs, PANEL_JOB_TIMEOUT_MS - (Date.now() - began))), j.signal);
    if (!side.done) throw new Error(`${out.note}；${side.reason}`);
    // 面板换了版本:把战法页要的指标目录、面板状态按新版本备好,打开时不用再起 Python
    try { await warmTacticsCatalog(j.ctx, j.signal); } catch { /* 没备上就等页面打开时再问 */ }
    return { messages: [], note: [pre.note, out.note, side.note].filter(Boolean).join("；") };
  } finally { await release().catch(() => { /* 占位到期自己会放 */ }); }
}

// ---------------------------------------------------------------- 开仓读数与旁路数据状态

/**
 * 开仓管理读数（契约第 9 节）：按固定公式把某天收盘后的大盘读数折成情绪指数、多空日、开仓打分和风险档。
 * 页面只给日期和配置；`readings`（盘中定格的读数）这里不收 —— 没有哪个页面入口会交它，放着就是一个能塞任意数字的口子。
 */
async function openGateAction(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal) {
  const request: Record<string, unknown> = { action: "open_gate" };
  if (body.date !== undefined && body.date !== null) {
    if (typeof body.date !== "string" || !DAY_RE.test(body.date) || Number.isNaN(Date.parse(body.date))) fail("日期要写成 YYYY-MM-DD");
    request.date = body.date;
  }
  if (body.config !== undefined && body.config !== null) {
    if (typeof body.config !== "object" || Array.isArray(body.config)) fail("开仓判定配置无效");
    request.config = body.config;
  }
  const r = await cachedOpenGate(ctx, request, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!r.ok) return "refused" in r ? { ok: false as const, refused: r.refused } : fail(`开仓读数没算成：${r.error}`, "tactics_unavailable");
  return { ok: true as const, gate: r.result };
}

/** 旁路数据回补到哪了（契约第 12 节的 `side_status` 原样），加上本服务最近各趟回补的情况 */
async function sideStatusAction(ctx: ServiceContext, signal: AbortSignal) {
  const r = await py(ctx, { action: "side_status" }, { timeoutMs: QUICK_TIMEOUT_MS, signal });
  if (!r.ok) fail(`旁路数据状态没读到：${why(r)}`, "tactics_unavailable");
  return { ok: true as const, status: r.result, side: await sideView(ctx) };
}

// ---------------------------------------------------------------- 今日入选

/** 读几十个面板日 + 规则里用到市盈率、市净率时先取一轮全市场腾讯行情（约十几秒），留足余量 */
export const TODAY_TIMEOUT_MS = 180_000;

/**
 * 今日入选：按这条战法的盘后选股层（股票池、择时、择题材、择股、每天取前几只）在最近一个已收盘交易日（面板最后一天）选一次，
 * 给出入选股票和逐条依据、缺数据的股票和原因（契约第 14 节）。程序计算，不经过模型；不落盘、不占回测名额。
 * 「不成立」（面板是空的、日期不对）原样给页面看；真出错报错。
 */
async function todayAction(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, preview = false) {
  const { owner, tactic } = await (preview ? labTarget : resolveTarget)(ctx, body, signal);
  const request: Record<string, unknown> = { action: preview ? "preview" : "today", tactic, ...await tacticContext(ctx, tactic) };
  if (body.execution !== undefined) request.execution = body.execution === "strict" || body.execution === "explore" ? body.execution : fail("无效执行口径");
  if (body.explain_code !== undefined) request.explain_code = codeField(body.explain_code);
  if (preview && body.omit !== undefined) {
    if (typeof body.omit !== "string" || !/^(timing|stock|theme|pool_exclude)\.\d{1,3}$/.test(body.omit)) fail("请指定有效条件");
    request.omit = body.omit;
  }
  if (body.date !== undefined && body.date !== null) {
    if (typeof body.date !== "string" || !DAY_RE.test(body.date) || Number.isNaN(Date.parse(body.date))) fail("日期要写成 YYYY-MM-DD");
    request.date = body.date;
  }
  // 预演要把整段历史筛一遍，和回测一样占一个回测名额；今日入选只算一天，不占
  let release: Release | null = null;
  let r: PyReply;
  try {
    if (preview) {
      release = await acquireRunSlot(ctx);
      if (!release) fail(SLOTS_FULL, "tactic_busy");
    }
    r = await py(ctx, request, { timeoutMs: TODAY_TIMEOUT_MS, signal });
  } finally { await release?.(); }
  if (!r.ok) return "refused" in r ? { ok: false as const, owner, refused: r.refused } : fail(`今日入选没算成：${r.error}`, "tactics_unavailable");
  return { ok: true as const, owner, today: r.result };
}

// 规则实验保持在页面专用服务内。输入只接收当前用户自己的版本或编辑草稿。
function codeField(value: unknown): string {
  if (typeof value !== "string" || !/^\d{6}$/.test(value)) fail("输入 6 位股票代码");
  return value;
}

async function labTarget(ctx: ServiceContext, body: Ast, signal: AbortSignal) {
  if (body.tactic === undefined) return resolveTarget(ctx, body, signal);
  if (body.preset !== undefined || body.tactic_id !== undefined) fail("不能同时提交草稿和保存的版本");
  const result = await validate(ctx,body.tactic,signal);
  if (!result.ok) fail(result.errors[0]?.message ?? "草稿校验未通过");
  return { owner: {kind:"preset",id:"draft",version:null} as const, tactic:result.value.tactic, rulesText:result.value.rules_text };
}
async function inspectLab(ctx: ServiceContext, tactic: Ast, settings: RunSettings, signal: AbortSignal) {
  const opts = {timeoutMs: QUICK_TIMEOUT_MS,signal};
  const [panel, catalog] = await Promise.all([cachedPy(ctx,"panel_status",opts),cachedPy(ctx,"indicators",opts)]);
  if (!panel.ok || !catalog.ok) fail("读取历史覆盖失败，请刷新", "tactics_unavailable");
  return preflight(tactic,settings,panel.result,catalog.result,(await runProvenance(ctx,tactic,settings)).snapshot);
}

function shanghaiDay() { return new Date(Date.now()+8*3600_000).toISOString().slice(0,10); }
async function publishedSessions(ctx: ServiceContext,signal: AbortSignal) {
  const status = await cachedPy(ctx,"panel_status",{timeoutMs:QUICK_TIMEOUT_MS,signal});
  if (!status.ok) fail("未读取到已发布的历史数据","tactics_unavailable");
  return (Array.isArray(status.result.sessions) ? status.result.sessions : []).filter((d):d is string =>
    typeof d === "string" && DAY_RE.test(d) && d <= shanghaiDay());
}
async function freezeLab(ctx: ServiceContext, body: Ast) {
  const {run} = await doneReport(ctx,body);
  const source = run.provenance;
  if (!source || source.execution !== "strict" || source.snapshot.startsWith("legacy-") || run.forward) {
    fail("请先完成一次有数据快照的严格历史研究");
  }
  if (typeof body.question !== "string" || !body.question.trim() || body.question.length>240) fail("请填写 1 到 240 字的验证问题");
  const question=body.question.trim(), key=ownerKey(run.owner);
  if ((await runProvenance(ctx,run.tactic,run.settings)).signature!==source.signature) fail("数据或引擎已经变化，请按当前口径重跑后冻结");
  const frozen=await mutate(ctx,(store)=>{
    const runs=store.runs[key] ?? [];
    if(!runs.some(r=>r.run_id===run.run_id)) fail("原实验已移出历史");
    const items=store.freezes ??= [];
    const existing=items.find(f=>f.run_id===run.run_id);
    if(existing) return existing;
    if(items.filter(f=>f.key===key).length>=10) fail("当前战法已保留 10 个冻结实验，请先结束一条验证");
    const entry: Frozen={id:crypto.randomUUID(),key,run_id:run.run_id,name:run.name,version:run.owner.version,question,
      at:new Date().toISOString(),after:[shanghaiDay(),run.data_as_of ?? ""].sort()[1]!,
      snapshot:source.snapshot,signature:source.signature,rule:source.rule,seen:store.attempts?.[key] ?? runs.length};
    items.push(entry);
    return entry;
  });
  return {frozen: {...frozen,forward_days:0}};
}
async function forwardLab(ctx: ServiceContext,body:Ast,signal:AbortSignal) {
  const store=await readStore(ctx);
  const f=store.freezes?.find(item=>item.id===body.id);
  if(!f || !store.runs[f.key]?.some(r=>r.run_id===f.run_id)) fail("找不到冻结版本","not_found");
  const base=await readReport<StoredRun>(ctx,runKey(f.key,f.run_id));
  if (!base?.provenance || !base.tactic || base.provenance.signature!==f.signature) fail("冻结记录不完整，无法继续");
  const live=await runProvenance(ctx,base.tactic,base.settings);
  if (live.engine!==base.provenance.engine) fail("引擎口径已改变，请重新建立冻结验证");
  const days=(await publishedSessions(ctx,signal)).filter(day=>day>f.after);
  if(!days.length) fail("冻结后还没有发布新的完整交易日");
  const end=days.at(-1)!;
  const target=base.owner.kind==="preset"?{preset:base.owner.id}:{tactic_id:f.key,version:f.version};
  const found=await resolveTarget(ctx,target,signal);
  if (fingerprint(found.tactic)!==f.rule) fail("原规则版本已更改或丢失");
  const dup=store.runs[f.key]?.find(r=>r.forward===f.id && r.status==="done" && r.range?.end===end && r.provenance?.snapshot===live.snapshot);
  if(dup)return {run_id:dup.run_id,status:"done"};
  return startRun(ctx,{...target,settings:{...base.settings,range:{start:days[0],end},oos_ratio:0}},signal,f);
}

async function experiment(ctx: ServiceContext,body:Ast,signal:AbortSignal) {
  if(body.action==="freeze") return freezeLab(ctx,body);
  if(body.action==="forget_freeze") {
    await mutate(ctx,store=>{
      const index = store.freezes?.findIndex(item=>item.id===body.id) ?? -1;
      if(index<0)fail("没有这条冻结记录","not_found");
      store.freezes!.splice(index,1);
    });
    return {ok:true};
  }
  if(body.action==="forward") return forwardLab(ctx,body,signal);
  if(body.action==="compare_runs"){
    const after=await doneReport(ctx,body);
    const before=await doneReport(ctx,{run_id:body.previous_id});
    const reasons=conflicts(before.run,after.run);
    return {comparable:reasons.length===0,reasons,...compareSamples(before.report,after.report)};
  }
  if (body.action==="frozen"){
    const {owner}=await resolveTarget(ctx,body,signal);
    const store=await readStore(ctx);
    const items=(store.freezes??[]).filter(f=>f.key===ownerKey(owner) && f.version===owner.version);
    const days=items.length ? await publishedSessions(ctx,signal) : [];
    return {items:items.reverse().map(f=>({...f,forward_days:days.filter(d=>d>f.after).length}))};
  }
  if (body.action==="preflight"){
    const {tactic}=await labTarget(ctx,body,signal);
    return inspectLab(ctx,tactic,checkSettings(body.settings),signal);
  }
  if (body.action==="replay_until") {
    await resolveTarget(ctx,body,signal);
    const r=await py(ctx,{action:"replay_until",code:codeField(body.code),date:body.date,until:body.until},{timeoutMs:QUICK_TIMEOUT_MS,signal});
    if(!r.ok)fail(why(r),"tactics_unavailable");
    return r.result;
  }
  if(body.action==="preview") return todayAction(ctx,body,signal,true);
  const {tactic}=await resolveTarget(ctx,body,signal);
  const settings=checkSettings(body.settings);
  if(typeof body.omit!=="string" || !/^(timing|stock|theme|pool_exclude)\.\d{1,3}$/.test(body.omit))fail("请指定要对照的条件");
  const checked=await inspectLab(ctx,tactic,settings,signal);
  if(!checked.ready)fail(checked.blockers[0]!);
  let release:Release|null=null;
  try {
    release=await acquireRunSlot(ctx);
    if(!release)fail(SLOTS_FULL,"tactic_busy");
    const r=await py(ctx,{action:"ablate",tactic,...settings,omit:body.omit,...await tacticContext(ctx,tactic)},
      {timeoutMs:2*runTimeoutFor(tactic),signal});
    if(!r.ok)fail(why(r),"tactics_unavailable");
    if((await runProvenance(ctx,tactic,settings)).snapshot!==checked.snapshot)fail("两次计算之间行情已更新，需重新对照");
    return r.result;
  }finally{await release?.();}
}


// ---------------------------------------------------------------- 动作入口

export async function tacticsAction(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const withView = async () => ({ ok: true as const, view: await tacticsView(ctx, {}, signal) });
  switch (body.action) {
    case "preview": case "preflight": case "freeze": case "frozen": case "replay_until":
    case "forget_freeze": case "forward": case "compare_runs": case "ablate": return experiment(ctx, body, signal);
    case "save": return save(ctx, body, signal);
    case "clone_preset": return clonePreset(ctx, body, signal);
    case "delete": await remove(ctx, body); return withView();
    case "restore": await restore(ctx, body); return withView();
    case "purge": await purge(ctx, body); return withView();
    case "reorder": await reorder(ctx, body); return withView();
    case "toggle": await toggle(ctx, body); return withView();
    case "run": return startRun(ctx, body, signal);
    case "run_cancel": return runCancel(ctx, body, signal);
    case "run_get": return runGet(ctx, body, signal);
    case "run_samples": return runSamples(ctx, body);
    case "run_csv": return runCsv(ctx, body);
    case "compare_tactics": return compareTactics(ctx);
    case "runs": return runsOfTarget(ctx, body);
    case "today": return todayAction(ctx, body, signal);
    case "panel_update": return panelUpdateAction(ctx, signal);
    case "panel_prepare_examples": return panelUpdateAction(ctx, signal, true);
    case "open_gate": return openGateAction(ctx, body, signal);
    case "side_status": return sideStatusAction(ctx, signal);
    case "intraday_get": case "intraday_save": case "intraday_status": case "intraday_cancel":
    case "intraday_live": case "intraday_run": case "intraday_solo": case "intraday_prepare":
      return (await import("./tactic_intraday.ts")).intradayAction(ctx, body, signal);
    default:
      if (typeof body.action === "string" && body.action.startsWith("mode_") && tacticsModeHooks.act) return tacticsModeHooks.act(ctx, body, signal);
      return fail("不支持的战法操作");
  }
}

registerView({ id: "tactics", label: "战法", run: tacticsView, act: tacticsAction });

