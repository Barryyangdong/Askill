/**
 * 模式（模式 → 我的模式）：几条战法加仓位、名额、风控，合成一个虚拟账户。
 *
 * 怎么校验、怎么回测、账本和次日计划怎么算，都在 Python 侧（`backtest/tactics/portfolio.py`，契约见
 * `backtest/tactics/CONTRACT.md` 第 7、8 节）。这里只做：存模式和版本、把对「我的战法」的引用换成完整规则再交给 Python、
 * 起回测、把账本一天一天接着记下去并落盘。
 *
 * - 接在视图 `tactics` 上：读取多一个 `modes`；动作 `mode_save / mode_delete / mode_restore / mode_purge / mode_toggle /
 *   mode_run / mode_run_cancel / mode_run_get / mode_run_samples / mode_run_csv / mode_runs / mode_book_get / mode_books_compare / mode_book_refresh`。
 * - 存储：`<数据根>/tactics/modes.json`（模式与版本只追加、回测摘要、账本摘要；删掉的模式连回测摘要和账本摘要进 `trash`，30 天内可恢复）、
 *   `tactics/mode-runs/<模式>/<runId>.json`（完整报告，每个模式留最近 20 次）、
 *   `tactics/books/<模式>.json`（虚拟账本：算它时用的设置、不透明的 state、每天的账本与次日计划）。
 *
 * 🔴 全部是程序按用户规则算的模拟数据，和用户真实的成交、持仓分开存：不进台账、不建台账种类。
 * 🔴 不登记成垂类工具（理由同 `tactics.ts`）：模型拿不到模式、账本、候选和持仓计划，也触发不了回测。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { safePath, type ServiceContext } from "../service.ts";
import { redact } from "../service_redact.ts";
import type { Release } from "../coordination.ts";
import { declareDocKind, userStore } from "../user_store.ts";
import type { JobContext, JobResult } from "../notify.ts";
import {
  exampleHistoryProblem, exampleHistoryProblems, MINUTE_EXAMPLE_KEY, minuteGap, minuteWaitNote,
  DAY_RE, holdRun, settleRunLists, QUICK_TIMEOUT_MS, SLOTS_FULL, TRASH_DAYS, acquireRunSlot, cachedPy, checkSettings, fail, findReportDir, inFlight, newRunId, numOrNull, panelRederives, panelUpdating, purgeAt, py,
  readReport, readReportCached, readRunState, readStore, runProvenance, type RunSummary, requestCancel, sideRunning, strOrNull, tacticsLimits, tacticsModeHooks, tacticsView, userCoord, watchCancel, why, writeReport,
  type Preset, type PyReply, type RuleLine, type RunSettings, type RunStatus, type Store, type TacticError, type TrashItem,
} from "./tactics.ts";
import { tacticContext } from "./tactic_watchlist.ts";
import { compareBooks } from "./tactic_book_compare.ts";
import { CSV_NAME_RE, digestOf, modeSampleSpec, pageSamples, parseQuery as parseSampleQuery, samplesCsv } from "./tactic_samples.ts";
import { readRecords, recordBook, removeRecords, type ModeRecord } from "./mode_records.ts";

// ---------------------------------------------------------------- 形状（与 desktop/.../lib/tactics.ts 同一份）

type Json = Record<string, unknown>;
/** 模式里的一条战法指到哪：我的战法的某个版本，或一条预设 */
export type StrategyRef = { kind: "tactic"; id: string; version: number } | { kind: "preset"; id: string };
/** 页面交来、也是存下来的模式：战法写成引用，其余字段照契约第 7 节（由 Python 校验和补默认值） */
export interface ModeSpec extends Json { name: string; strategies: (Json & { ref: StrategyRef })[] }
/** 三步向导定下的选项（向导建的模式才有；模式定义由服务端照它生成，见 mode_views.ts 的 wizardSpec） */
export interface WizardOptions {
  /** 打法（modeCatalog.json 的 archetypes[].key），1 到 3 个 */
  archetypes: string[];
  /** 行情冷热五档（冰点、低迷、中性、活跃、高潮）各自：不做 / 轻仓 / 正常 */
  regimes: ("off" | "light" | "normal")[];
  /** 最多同时拿几只（1–5） */
  max_holdings: number;
  /** 每只最多几成（0.5–10） */
  per_stock: number;
  /** 亏多少卖（%）；null = 不另设，沿用打法原来的卖法 */
  stop_loss: number | null;
  /** 最多拿几天 */
  max_hold: number;
  /** 「再挑一挑」：modeCatalog.json 顶层 filters[] 里各组选的第几项（0 = 不限）；没选的组不写 */
  filters?: { cap?: number; pos?: number; turnover?: number };
  /** 每个打法各自对应的我的战法（向导建的副本）；改规矩时在这几条上加新版本，不另建 */
  tactic_ids?: Record<string, string>;
}
export interface ModeVersion {
  version: number; created_at: string; name: string; spec: ModeSpec; rules_text: string[]; rules: RuleLine[];
  wizard?: WizardOptions;
}
/** origin：wizard = 三步向导建的；showcase:<内置模式 key> = 从内置模式定成我的；不写 = 规则编辑器建的 */
export interface StoredMode { id: string; versions: ModeVersion[]; origin?: string }
export interface ModeRunSettings extends RunSettings { capital: number; contrast?:string }
export interface ModeRunSummary {
  provenance?: RunSummary["provenance"];
  run_id: string; mode_id: string; mode_version: number; name: string; status: RunStatus; started_at: string; finished_at: string | null;
  settings: ModeRunSettings; stats: Json | null;
  /** 资金口径的几项：初始、期末、累计收益、最大回撤；`dividends` 区间内收到的现金分红；
   *  `tracked_*` 是区间结束后接着把没了结的记到哪天、那时的总盈亏（和「已了结 + 浮动」对账用这个，契约第 13 节） */
  capital: {
    initial: number | null; final: number | null; total_return_pct: number | null; max_drawdown_pct: number | null;
    dividends?: number | null; tracked_through?: string | null; tracked_pnl?: number | null; tracked_days?: number | null;
  } | null;
  range: { start: string; end: string } | null; trading_days: number | null; data_as_of: string | null;
  refused: { reason: string; remedy: string } | null; error: string | null;
  /** 这次回测时库里的情况（某条战法停用了没参与……） */
  notes: string[];
}
interface StoredModeRun extends ModeRunSummary { rules_text: string[]; report: Json | null }
export interface ModeRunRecord extends StoredModeRun {
  previous: ModeRunSummary | null;
  /** 上一次那份报告里用来逐表对比的几块（资金、按月、各战法、样本内外、样本去向、仓位影响）；报告文件读不到时是 null */
  previous_report: Json | null;
  /** 样本明细一共多少条 */
  samples_total: number;
  /** 各战法拆分那一行能跳到哪份战法报告：没有回测过是 null */
  links: { index: number; kind: "tactic" | "preset"; id: string; run_id: string | null }[];
  samples_omitted: boolean;
}
/** 账本摘要：设置（用户定的）加最近一次记到哪（程序算的）。完整的每日账本在 books/<模式>.json */
export interface BookSummary {
  /** 最近一次完成记账所用的行情快照，独立于滚动回测和首次留存的计划。 */
  snapshot?: string; engine?: string; rule?: string;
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
  /** 刚定下的模式正在算第一份计划（正式记录或预演）；算完清掉。没算出来看 error */
  first_plan?: { state: "computing"; since: string } | null;
  /** 定模式时 based_on 的下一个交易日已经开盘：按 based_on 收盘算的计划只作预演，不进实跑记录 */
  preview?: PreviewPlan | null;
}
/** 预演：按某天收盘算的次日计划，不进实跑记录 */
export interface PreviewPlan { based_on: string; plan: Json; computed_at: string; version: number }
/** 回收区里的一个模式：模式本身、回测摘要、账本摘要、什么时候删的。报告文件和账本文件留在原处，清理时一起删 */
interface TrashedMode { mode: StoredMode; runs: ModeRunSummary[]; book: BookSummary | null; deleted_at: string }
export interface ModeStore { examples_error?: string | null; schema: 1; modes: StoredMode[]; runs: Record<string, ModeRunSummary[]>; books: Record<string, BookSummary>; trash: TrashedMode[] }
/**
 * 账本文件。schema 2（契约第 8、13 节）：Python 的账本状态升到 2（每笔佣金最低 5 元、现金分红单独记、科创板和北交所的手数），
 * 旧状态接不上；这里多了 `steps`（每个交易日一条流水：资金曲线的一个点加当天的买入、卖出、没买成、分红、风控）
 * 和 `calendar`（账本起点以来面板里真实有行情的交易日）。旧文件读到就从开始记账日重算。
 */
export interface FrozenPlan {
  plan: Json; version: number; fingerprint: string; recorded_at: string | null;
  source: "legacy" | "replay" | "latest";
  snapshot?: string; engine?: string;
}
export interface BookFile {
  originals?: Record<string, FrozenPlan>;
  engine?: string;
  snapshot?: string;
  schema: 2; mode_id: string; fingerprint: string; mode_version: number; start: string; capital: number; commission_bps: number; slippage_pct: number;
  state: unknown; as_of: string | null; days: Record<string, Json>; steps: Record<string, Json>; calendar: string[]; updated_at: string;
}
export const BOOK_SCHEMA = 2;
// 文件结构兼容，Python 接续状态的版本单独检查，即使今天没有新行情也要识别旧账本。
const staleState = (b: BookFile) => isObj(b.state) && typeof b.state.schema === "number" && b.state.schema !== 3;
export type RefState = "ok" | "stale" | "disabled" | "deleted" | "missing_version";
export interface RefInfo {
  index: number; kind: "tactic" | "preset"; id: string; version: number | null; name: string; latest_version: number | null; state: RefState; enabled: boolean;
  experimental?: boolean;
  /** 战法删了、但还在回收区（恢复它，这一条就又能用） */
  in_trash?: boolean;
}
export interface ModeView {
  id: string; version: number; name: string; versions: ModeVersion[]; refs: RefInfo[]; problems: string[];
  last_run: ModeRunSummary | null; run_count: number; running: boolean;
  book: (BookSummary & { updating: boolean }) | null;
}

/** 模式最多多少个 */
export const MAX_MODES = 20;
/** 每个模式留最近多少次回测 */
export const MAX_RUNS_PER_MODE = 20;
/** 每个账本留最近多少个交易日的每日账本和流水（首次记下的计划 originals 不删，实跑记录另见 mode_records.ts） */
export const MAX_BOOK_DAYS = 250;
/** 一次最多给多少个交易日留完整的每日账本（持仓表和次日计划）；更早的一次算到那天，只留每天的流水 */
export const BOOK_STEP_DAYS = 20;
/** 一步可能一次推进很多天，挂了盘中买点组的还要逐日读分钟线 */
const BOOK_STEP_TIMEOUT_MS = 600_000;
const DEFAULT_CAPITAL = 200_000;
const RESET_REASON = "规则变了，账本已从开始记账日重算";
const SCHEMA_RESET = "记账口径升级了（每笔佣金最低 5 元、现金分红单独记进现金、科创板 200 股起和北交所 100 股起按 1 股递增），旧账本接不上，已从开始记账日按新口径重算";

// ---------------------------------------------------------------- 存储

/** 模式库：`tactics/modes.json`，编号固定为 modes。含虚拟账户的资金设置，和账本一样不外传 */
declareDocKind("tactic-modes", { dir: "tactics", sealed: true, maxBytes: 32 * 1024 * 1024 });
/** 模拟账本：`tactics/books/<模式>.json`（最多 250 天的账本加流水，是个大文档） */
declareDocKind("tactic-book", { dir: "tactics/books", sealed: true, maxBytes: 64 * 1024 * 1024 });

/** 模式回测报告走文件：`tactics/mode-runs/<模式>/<runId>.json` */
const RUNS_PREFIX = "tactics/mode-runs";
const runKey = (id: string, runId: string) => `${RUNS_PREFIX}/${id}/${runId}.json`;
/** 一个模式同时只跑一个回测（用户范围的占位） */
const runHold = (id: string) => `tactics/mode-run/${id}`;
/** 取消模式回测的标记（用户范围） */
const cancelFlag = (id: string, runId: string) => `tactics/mode-cancel/${id}/${runId}`;
/** 一个账本同时只有一个进程在记：页面点的（本机 API 进程）和收盘后的定时任务（后台进程）互相看得到（用户范围） */
export const bookHold = (id: string) => `tactics/book/${id}`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PRESET_ID_RE = /^[a-z][a-z0-9_]{0,39}$/;
const RUN_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/;

/** 没有存过是空库；内容坏了照样抛出（要让人看见，不能当成「没有模式」再把它覆盖掉） */
function parseModes(body: string | null): ModeStore {
  if (body === null) return { schema: 1, modes: [], runs: {}, books: {}, trash: [] };
  const raw: unknown = JSON.parse(body);
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<ModeStore>;
  return {
    schema: 1, examples_error: s.examples_error ?? null, modes: Array.isArray(s.modes) ? s.modes : [],
    runs: s.runs && typeof s.runs === "object" ? s.runs : {}, books: s.books && typeof s.books === "object" ? s.books : {},
    trash: Array.isArray(s.trash) ? s.trash.filter((t) => t && t.mode && typeof t.deleted_at === "string") : [],
  };
}

export async function readModes(ctx: ServiceContext): Promise<ModeStore> {
  return parseModes((await userStore(ctx.dataRoot).docs.get("tactic-modes", "modes"))?.body ?? null);
}

/** 读 → 改 → 写是一次原子更新；`fn` 同步，抛错就不写 */
export function mutateModes<T>(ctx: ServiceContext, fn: (s: ModeStore) => T): Promise<T> {
  return userStore(ctx.dataRoot).docs.update("tactic-modes", "modes", (cur) => {
    const s = parseModes(cur);
    const result = fn(s);
    return { body: JSON.stringify(s), result };
  });
}

export async function readBook(ctx: ServiceContext, id: string): Promise<BookFile | null> {
  const doc = await userStore(ctx.dataRoot).docs.get("tactic-book", id);
  return doc ? (JSON.parse(doc.body) as BookFile) : null;
}

export const modeId = (v: unknown): string => (typeof v === "string" && UUID_RE.test(v) ? v : fail("模式不存在"));
export async function settledAll(ctx: ServiceContext, id: string, runs: ModeRunSummary[]): Promise<ModeRunSummary[]> {
  return (await settleRunLists(ctx, { [id]: runs }, runHold, readModes))[id]!;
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
    if (!stored) {
      const trashed = tactics.trash.some((t) => t.tactic.id === ref.id);
      errors.push({ path: `strategies[${i}]`, message: trashed ? "引用的战法在回收区：恢复它，或换一条、把这一条移除" : "引用的战法已经删掉了，换一条或把这一条移除" });
      return rest;
    }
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
      return { index, kind: "preset", id: ref.id, version: null, name: typeof p?.tactic?.name === "string" ? p.tactic.name : ref.id,
        latest_version: null, state: "ok", enabled, ...(p?.experimental ? { experimental: true } : {}) };
    }
    const stored = tactics.tactics.find((t) => t.id === ref.id);
    if (!stored) {
      const trashed = tactics.trash.find((t) => t.tactic.id === ref.id);
      const name = trashed?.tactic.versions.find((v) => v.version === ref.version)?.name ?? trashed?.tactic.versions.at(-1)?.name;
      return { index, kind: "tactic", id: ref.id, version: ref.version, name: name ?? "已删除的战法", latest_version: null, state: "deleted", enabled, ...(trashed ? { in_trash: true } : {}) };
    }
    const latest = stored.versions.at(-1)!;
    const mine = stored.versions.find((v) => v.version === ref.version);
    const state: RefState = !mine ? "missing_version" : !stored.enabled ? "disabled" : latest.version !== ref.version ? "stale" : "ok";
    return { index, kind: "tactic", id: ref.id, version: ref.version, name: mine?.name ?? latest.name, latest_version: latest.version, state, enabled };
  });
}

function refProblems(refs: RefInfo[]): string[] {
  const out: string[] = [];
  for (const r of refs) {
    if (r.state === "deleted" && r.in_trash) out.push(`「${r.name}」在回收区：回测和记账都跑不了，到战法库的回收区把它恢复，或编辑模式把它换掉`);
    else if (r.state === "deleted") out.push(`第 ${r.index + 1} 条引用的战法已经删掉了：回测和记账都跑不了，编辑模式把它换掉或移除`);
    else if (r.state === "missing_version") out.push(`「${r.name}」没有 v${r.version} 这个版本：编辑模式重新选一次`);
    else if (r.state === "disabled" && r.enabled) out.push(`「${r.name}」在战法库里停用了：回测和记账里这一条不参与`);
    else if (r.state === "stale") out.push(`「${r.name}」已经改到 v${r.latest_version}，模式用的还是 v${r.version}`);
  }
  return out;
}

// ---------------------------------------------------------------- 视图

// 示例是随代码发布的只读定义。只将计算产物写到保留编号下，绝不往个人模式列表插入记录。
export interface ExampleMode extends StoredMode { example: { key: string; description: string; settings: ModeRunSettings; prior_ids?: string[] } }
const EXAMPLES_HOLD = "tactics/examples";
const definitions = JSON.parse(fs.readFileSync(new URL("../../../backtest/tactics/mode_presets.json", import.meta.url), "utf8")) as {
  settings: ModeRunSettings;
  presets: { id: string; version: number; description: string; spec: ModeSpec; disclosure?: string }[];
  /** 下线的内置模式：key、名字和下线前的最后一版。只用来认出旧链接，回「已下线」 */
  retired?: { id: string; name: string; versions: number; note: string }[];
};
const exampleSettings = definitions.settings;
export function exampleId(id: string, version: number): string {
  // v8 自定义命名空间，与个人模式的 randomUUID (v4) 不相交，升级版本不串账。
  const h = crypto.createHash("sha256").update(`mode-example/${id}/${version}`).digest("hex");
  return `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
}
export const examples: ExampleMode[] = definitions.presets.map(({ id, version, description, spec }) => {
  if (spec.strategies.some(s => s.ref.kind !== "preset")) throw new Error("内置模式只能引用内置战法");
  // 旧地址只用于页面定位。读取报告和推进账本始终按原始 ID，不在版本间迁移资金或交易。
  const prior = version > 1 ? { prior_ids: Array.from({ length: version - 1 }, (_, i) => exampleId(id, i + 1)) } : {};
  return {
    id: exampleId(id, version),
    versions: [{ version, name: spec.name, spec, created_at: "", rules_text: [], rules: [] }],
    example: { key: id, description, settings: exampleSettings, ...prior },
  };
});

// 下线的内置模式各版编号 → 名字和说明。它们的旧账本、回测、实跑记录原样留着、不再读也不再列出；
// 点到旧编号（旧链接 ?m=…）的读取一律回 mode_retired。
const retiredIds = new Map<string, { key: string; name: string; note: string }>(
  (definitions.retired ?? []).flatMap((r) => [r.id, ...Array.from({ length: r.versions }, (_, i) => exampleId(r.id, i + 1))]
    .map((k) => [k, { key: r.id, name: r.name, note: r.note }] as const)));
if (examples.some((m) => retiredIds.has(m.id) || m.example.prior_ids?.some((p) => retiredIds.has(p)))) throw new Error("下线的内置模式和现有的撞了编号");
export const RETIRED_CODE = "mode_retired";
/** 点名的是下线的内置模式（任一版的编号，或它的 key）就回 mode_retired */
export function failIfRetired(id: unknown): void {
  const hit = typeof id === "string" ? retiredIds.get(id) : undefined;
  if (hit) fail(`「${hit.name}」已经下线：${hit.note}`, RETIRED_CODE);
}

async function modesView(ctx: ServiceContext, tactics: Store, presets: Preset[], problems: Record<string, string>) {
  // 缺行情时仍展示示例定义，页面回退到随包存档，先前的完整报告和账本保留在磁盘上。
  const exampleView = (view: ModeView, example: ExampleMode["example"]) => problems[example.key]
    ? { ...view, example, last_run: null, run_count: 0, running: false, book: null }
    : { ...view, example };
  const store = await readModes(ctx);
  const settledRuns = await settleRunLists(ctx, store.runs, runHold, readModes);
  const one = async (m: StoredMode): Promise<ModeView> => {
    const latest = m.versions.at(-1)!;
    const runs = settledRuns[m.id] ?? [];
    const refs = refInfos(latest.spec, tactics, presets);
    const book = store.books[m.id];
    return {
      id: m.id, version: latest.version, name: latest.name, versions: m.versions, refs, problems: refProblems(refs),
      last_run: runs.at(-1) ?? null, run_count: runs.length, running: runs.some((r) => r.status === "running"),
      book: book ? { ...book, updating: await userCoord(ctx).held(bookHold(m.id)) } : null,
    };
  };
  return {
    modes: await Promise.all(store.modes.map(one)),
    examples: await Promise.all(examples.map(async (m) => exampleView(await one(m), m.example))),
    examples_updating: await userCoord(ctx).held(EXAMPLES_HOLD), examples_error: store.examples_error ?? null,
  };
}

// ---------------------------------------------------------------- 增删改

/**
 * 校验并存一版模式（新建或在 `id` 上加一版）。`extra` 是向导选项和来历，跟着这一版存。
 * 规则编辑器的保存和三步向导的保存都走这里。
 */
export async function saveModeSpec(ctx: ServiceContext, body: Json, signal: AbortSignal, extra: { wizard?: WizardOptions; origin?: string } = {}):
  Promise<{ ok: false; errors: TacticError[] } | { ok: true; id: string; version: number }> {
  const id = body.id === undefined || body.id === null ? null : modeId(body.id);
  if (!Number.isInteger(body.base_version) || Number(body.base_version) < 0) fail("缺少 base_version");
  const resolved = resolveMode(body.mode, await readStore(ctx), false);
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
    created_at: now, name: spec.name, spec, ...(extra.wizard ? { wizard: extra.wizard } : {}),
    rules_text: Array.isArray(r.result.rules_text) ? (r.result.rules_text as unknown[]).map(String) : [],
    rules: Array.isArray(r.result.rules) ? (r.result.rules as RuleLine[]).map((x) => ({ section: String(x?.section ?? ""), text: String(x?.text ?? "") })) : [],
  };
  const saved = await mutateModes(ctx, (store) => {
    const existing = id ? store.modes.find((m) => m.id === id) : undefined;
    if (id && !existing) fail("这个模式已经不在了，刷新后再试");
    const have = existing?.versions.at(-1)?.version ?? 0;
    // 乐观锁：页面是照着 base_version 那一版改的，期间别处存过新版本就不能盖上去
    if (have !== body.base_version) fail("模式已经有更新的版本，刷新后再保存", "tactic_conflict");
    if (existing) { existing.versions.push({ version: have + 1, ...made }); return { id: existing.id, version: have + 1 }; }
    if (store.modes.length >= MAX_MODES) fail(`模式最多 ${MAX_MODES} 个，先删掉不用的`);
    const created: StoredMode = { id: crypto.randomUUID(), versions: [{ version: 1, ...made }], ...(extra.origin ? { origin: extra.origin } : {}) };
    store.modes.push(created);
    return { id: created.id, version: 1 };
  });
  // 在记账的模式改了规则：账本要从开始记账日重算，后台就开始
  if ((await readModes(ctx)).books[saved.id]?.enabled) startBookAdvance(ctx, saved.id, false);
  return { ok: true as const, ...saved };
}

async function save(ctx: ServiceContext, body: Json, signal: AbortSignal) {
  const r = await saveModeSpec(ctx, body, signal);
  return r.ok ? { ...r, view: await tacticsView(ctx, {}, signal) } : r;
}

/**
 * 删除 = 移进回收区：模式、各版本、回测摘要和账本摘要一起挪过去，报告文件和账本文件留在原处；在回收区期间不记账。
 * `TRASH_DAYS` 天内可以原样恢复（原来在记账的，恢复后接着记）；到期或点「彻底删除」才真的删掉。
 */
async function remove(ctx: ServiceContext, body: Json): Promise<void> {
  const id = modeId(body.id);
  if (await userCoord(ctx).held(runHold(id))) fail("这个模式正在回测，等它跑完（或先取消）再删", "tactic_busy");
  if (await userCoord(ctx).held(bookHold(id))) fail("这个模式的账本正在更新，等它记完再删", "tactic_busy");
  await mutateModes(ctx, (store) => {
    const mode = store.modes.find((m) => m.id === id);
    if (!mode) fail("这个模式已经不在了");
    store.modes = store.modes.filter((m) => m.id !== id);
    store.trash = [...store.trash.filter((t) => t.mode.id !== id), { mode, runs: store.runs[id] ?? [], book: store.books[id] ?? null, deleted_at: new Date().toISOString() }];
    delete store.runs[id];
    delete store.books[id];
  });
}

async function restore(ctx: ServiceContext, body: Json): Promise<void> {
  const id = modeId(body.id);
  const booking = await mutateModes(ctx, (store) => {
    const item = store.trash.find((t) => t.mode.id === id);
    if (!item) fail("回收区里没有这个模式（可能已经到期清理了）");
    if (store.modes.length >= MAX_MODES) fail(`模式最多 ${MAX_MODES} 个，先删掉不用的再恢复`);
    store.trash = store.trash.filter((t) => t.mode.id !== id);
    store.modes.push(item.mode);
    if (item.runs.length) store.runs[id] = item.runs;
    if (item.book) store.books[id] = item.book;
    return !!item.book?.enabled;
  });
  // 原来在记账的：在回收区那几天没记，恢复后后台接着记到最近交易日
  if (booking) startBookAdvance(ctx, id, false);
}

async function eraseFiles(ctx: ServiceContext, id: string): Promise<void> {
  const store = userStore(ctx.dataRoot);
  await store.files.removePrefix(`${RUNS_PREFIX}/${id}`);
  await store.docs.remove("tactic-book", id);
  await removeRecords(ctx, id);
}

/** 在回收区里彻底删除：不等到期，模式、回测记录和账本现在就删，恢复不了 */
async function purge(ctx: ServiceContext, body: Json): Promise<void> {
  const id = modeId(body.id);
  await mutateModes(ctx, (store) => {
    if (!store.trash.some((t) => t.mode.id === id)) fail("回收区里没有这个模式");
    store.trash = store.trash.filter((t) => t.mode.id !== id);
  });
  await eraseFiles(ctx, id);
}

const expired = (deletedAt: string, now: number): boolean => !(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000 > now);

/** 回收区里到期的模式：从库里拿掉，连回测报告和账本文件一起删。没有到期的就不写盘 */
export async function sweepModeTrash(ctx: ServiceContext, now = Date.now()): Promise<string[]> {
  if (!(await readModes(ctx)).trash.some((t) => expired(t.deleted_at, now))) return [];
  const gone = await mutateModes(ctx, (store) => {
    const out = store.trash.filter((t) => expired(t.deleted_at, now)).map((t) => t.mode.id);
    store.trash = store.trash.filter((t) => !out.includes(t.mode.id));
    return out;
  });
  for (const id of gone) await eraseFiles(ctx, id);
  return gone;
}

async function modeTrashItems(ctx: ServiceContext): Promise<TrashItem[]> {
  return (await readModes(ctx)).trash.map((t) => {
    const latest = t.mode.versions.at(-1);
    return { id: t.mode.id, name: latest?.name ?? "", version: latest?.version ?? 0, deleted_at: t.deleted_at, purge_at: purgeAt(t.deleted_at), run_count: t.runs.length, booking: !!t.book?.enabled };
  }).sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
}

/** 今天（上海时区）的日期：开始记账日不能在未来 */
export function todaySh(): string {
  const sh = new Date(Date.now() + 8 * 3600_000);
  return sh.toISOString().slice(0, 10);
}

export function bounded(v: unknown, lo: number, hi: number, what: string, fallback: number): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) fail(`${what}要在 ${lo} 到 ${hi} 之间`);
  return v;
}

/** 启用 / 停用记账。启用时记下开始记账日、初始资金和费率，后台从开始记账日记到最近交易日 */
async function toggle(ctx: ServiceContext, body: Json): Promise<void> {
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
  await mutateModes(ctx, (store) => {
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
  if (base.execution === "explore") fail("组合与模拟账本只支持严格成交");
  if (base.ex_right !== undefined) fail("模式回测固定按复权处理，没有除权选项");
  const contrast=(raw as Json).contrast;
  if(contrast!==undefined && (typeof contrast!=="string"||!["none","slots","liquidity","theme","picks","buy_clock","sell_clock","expiry_clock"].includes(contrast)))fail("组合对照项无效");
  return { ...base, ...(typeof contrast==="string"?{contrast}:{}), capital: bounded((raw as Json).capital, 10_000, 1_000_000_000, "初始资金（元）", DEFAULT_CAPITAL) };
}

const summaryOf = (r: StoredModeRun): ModeRunSummary => {
  const { rules_text: _rules, report: _report, ...summary } = r;
  return summary;
};

async function putSummary(ctx: ServiceContext, id: string, summary: ModeRunSummary): Promise<void> {
  const dropped = await mutateModes(ctx, (store) => {
    const list = store.runs[id] ?? [];
    const at = list.findIndex((r) => r.run_id === summary.run_id);
    if (at >= 0) list[at] = summary; else list.push(summary);
    // 只留最近 20 次：超出的从最旧的删起，摘要和报告文件一起删
    const gone = list.length > MAX_RUNS_PER_MODE ? list.splice(0, list.length - MAX_RUNS_PER_MODE) : [];
    store.runs[id] = list;
    return gone.map((r) => r.run_id);
  });
  for (const gone of dropped) await userStore(ctx.dataRoot).files.remove(runKey(id, gone));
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
    capital: {
      initial: numOrNull(cap.initial), final: numOrNull(cap.final), total_return_pct: numOrNull(cap.total_return_pct), max_drawdown_pct: numOrNull(dd.pct),
      dividends: numOrNull(cap.dividends),
      tracked_through: isObj(cap.tracked) ? strOrNull(cap.tracked.through) : null, tracked_pnl: isObj(cap.tracked) ? numOrNull(cap.tracked.pnl) : null,
      tracked_days: isObj(cap.tracked) ? numOrNull(cap.tracked.days) : null,
    },
    range: typeof range.start === "string" && typeof range.end === "string" ? { start: range.start, end: range.end } : null,
    trading_days: numOrNull(header.trading_days), data_as_of: strOrNull(header.data_as_of),
    rules_text: Array.isArray(report.rules_text) ? (report.rules_text as unknown[]).map(String) : base.rules_text,
  };
}

async function startRun(ctx: ServiceContext, body: Json, example?: ExampleMode): Promise<{ run_id: string; status: RunStatus }> {
  const id = modeId(body.id);
  const settings = checkModeSettings(body.settings);
  const stored = example ?? (await readModes(ctx)).modes.find((m) => m.id === id);
  if (!stored) fail("这个模式已经不在了");
  const version = body.version === undefined ? stored.versions.at(-1)! : stored.versions.find((v) => v.version === body.version);
  if (!version) fail("这个版本不存在");
  const resolved = resolveMode(version.spec, await readStore(ctx), true);
  if (resolved.errors.length) fail(`模式跑不了：${resolved.errors.map((e) => e.message).join("；")}`, "mode_broken");
  const provenance = await runProvenance(ctx, resolved.mode, settings);
  const runId = newRunId(new Date());
  // 占位里记下这次的编号：读记录时据此分清「在跑的是这一次」还是「上一次没跑完」
  const lock = await holdRun(userCoord(ctx), runHold(id), runId);
  if (!lock) fail("这个模式正在回测，等它跑完再来", "tactic_busy");
  const slot = await acquireRunSlot(ctx).catch(async (e: unknown) => { await lock(); throw e; });
  if (!slot) { await lock(); fail(SLOTS_FULL, "tactic_busy"); }
  const release = async () => { await Promise.allSettled([slot(), lock()]); };
  const base: StoredModeRun = {
    provenance, run_id: runId, mode_id: id, mode_version: version.version, name: version.name, status: "running",
    started_at: new Date().toISOString(), finished_at: null, settings, stats: null, capital: null, range: null, trading_days: null, data_as_of: null,
    refused: null, error: null, notes: resolved.notes, rules_text: version.rules_text, report: null,
  };
  try {
    await writeReport(ctx, runKey(id, runId), base);
    await putSummary(ctx, id, summaryOf(base));
  } catch (e) { await release(); throw e; }
  // 后台跑：不跟着这次请求的取消信号走（页面切走了回测照样跑完落盘），只受时限和用户点的「取消」约束
  const cancel = watchCancel(userCoord(ctx), runId, cancelFlag(id, runId));
  const job = (async () => {
    let finished: StoredModeRun;
    try {
      const { range, ...rest } = settings;
      // 模式回测逐日记账，战法里只要有一条读分钟线（盘中买点组、跌破分时均价）或配了盘中风控就慢得多；
      // 预设由 Python 自己展开、这里看不到规则，所以模式一律按读分钟线的时限给
      const reply = await py(ctx, { action: "mode_run", mode: resolved.mode, range, ...rest, ...await tacticContext(ctx, resolved.mode) }, { timeoutMs: Math.max(tacticsLimits.runTimeoutMs, tacticsLimits.minuteRunTimeoutMs), signal: cancel.signal });
      // 点了取消：不管 Python 停在哪一步，这次都记成「已取消」，不留统计和报告
      finished = cancel.signal.aborted ? { ...base, status: "cancelled", finished_at: new Date().toISOString() } : finishRun(base, reply, new Date().toISOString());
      if (finished.status === "done" && finished.report) {
        const current = await runProvenance(ctx, resolved.mode, settings);
        if (current.snapshot !== provenance.snapshot) throw new Error("回测过程中行情快照变动，请重新运行");
        const header = isObj(finished.report.header) ? finished.report.header : {};
        finished.report.header = { ...header, provenance };
      }
    } catch (e) {
      finished = { ...base, status: "failed", finished_at: new Date().toISOString(), error: e instanceof Error ? redact(e.message, 200) : "回测没跑完" };
    }
    await cancel.stop();
    try {
      // 跑的过程中模式被删了、或这条记录已经被挤出最近 20 次：不再写回去
      const still = ((await readModes(ctx)).runs[id] ?? []).some((r) => r.run_id === runId);
      if (still) { await writeReport(ctx, runKey(id, runId), finished); await putSummary(ctx, id, summaryOf(finished)); }
    } catch { /* 落盘失败：占位一还，这条「在跑」的记录读出来就是「没跑完」，不会被当成成功 */ }
    finally { await release(); inFlight.delete(runId); }
  })();
  inFlight.set(runId, job);
  return { run_id: runId, status: "running" };
}

/**
 * 三步向导保存后跑一次回测：近 12 个月、和账本同样的资金与费率，走同一套名额与占位。
 * 名额满了、这个模式正有回测在跑都不挡保存，把原因交回去。
 */
export async function startDefaultModeRun(ctx: ServiceContext, id: string, money: { capital: number; commission_bps: number; slippage_pct: number },
  range?: { start: string; end: string }): Promise<{ status: "running"; run_id: string } | { status: "skipped"; note: string }> {
  try {
    const r = await startRun(ctx, { id, settings: { ...exampleSettings, ...money, ...(range ? { range } : {}) } });
    return { status: "running", run_id: r.run_id };
  } catch (e) {
    return { status: "skipped", note: e instanceof Error ? redact(e.message, 200) : "回测没起来" };
  }
}

/** 一次模式回测的完整报告（战绩页的「历史回测」用）；文件不在是 null */
export async function modeRunReport(ctx: ServiceContext, id: string, runId: string): Promise<{ summary: ModeRunSummary; report: Json | null } | null> {
  if (!RUN_ID_RE.test(runId)) return null;
  const run = await readReportCached<StoredModeRun>(ctx, runKey(modeId(id), runId)).catch(() => null);
  return run ? { summary: summaryOf(run), report: run.report } : null;
}

async function findRun(ctx: ServiceContext, runId: string): Promise<StoredModeRun | null> {
  const id = await findReportDir(ctx, RUNS_PREFIX, runId, UUID_RE);
  return id ? readReport<StoredModeRun>(ctx, runKey(id, runId)) : null;
}

/** 只联结来源、实际区间、成交口径都可核验的报告。单战法没有资金参数。 */
function comparable(run: ModeRunSummary, other: RunSummary | ModeRunSummary): boolean {
  const a = run.settings, b = other.settings;
  return run.status === "done" && other.status === "done" && !!run.provenance && !!other.provenance
    && run.provenance.snapshot === other.provenance.snapshot && run.provenance.engine === other.provenance.engine
    && run.provenance.execution === other.provenance.execution && run.data_as_of === other.data_as_of
    && !!run.range && run.range.start === other.range?.start && run.range.end === other.range.end
    && a.commission_bps === b.commission_bps && a.slippage_pct === b.slippage_pct && a.oos_ratio === b.oos_ratio
    && (a.ex_right ?? "adjust") === (b.ex_right ?? "adjust");
}

async function strategyLinks(ctx: ServiceContext, run: StoredModeRun): Promise<ModeRunRecord["links"]> {
  const report = run.report;
  const rows = report && Array.isArray(report.strategies) ? (report.strategies as Json[]) : [];
  if (!rows.length) return [];
  const runs = (await readStore(ctx)).runs;
  return rows.map((row, i) => {
    const raw = typeof row.id === "string" ? row.id : "";
    const preset = raw.startsWith("preset:") ? raw.slice(7) : null;
    const key = preset ? `preset-${preset}` : raw;
    const same = (runs[key] ?? []).filter((r) => comparable(run, r) && r.owner.id === (preset ?? raw)
      && (preset ? r.owner.kind === "preset" : r.owner.kind === "tactic" && r.owner.version === row.version));
    return { index: typeof row.index === "number" ? row.index : i, kind: preset ? "preset" as const : "tactic" as const, id: preset ?? raw, run_id: same.at(-1)?.run_id ?? null };
  });
}

async function wantedRun(ctx: ServiceContext, body: Json): Promise<{ run: StoredModeRun; store: ModeStore }> {
  if (typeof body.run_id !== "string" || !RUN_ID_RE.test(body.run_id)) fail("回测记录不存在", "not_found");
  const store = await readModes(ctx);
  const key = Object.keys(store.runs).find(k => UUID_RE.test(k) && store.runs[k]?.some(r => r.run_id === body.run_id))
    ?? await findReportDir(ctx, RUNS_PREFIX, body.run_id, UUID_RE);
  if (!key) fail("回测记录不存在（每个模式只留最近 20 次）", "not_found");
  if (store.trash.some((t) => t.mode.id === key)) fail("这个模式在回收区，恢复之后才能看它的回测", "not_found");
  const run = await readRunState<StoredModeRun>(ctx, runKey(key, body.run_id), runHold(key));
  return { run, store };
}

/**
 * `samples: false` 时不带样本明细（报告里最大的一块，分页另取 `mode_run_samples`）：首屏只要统计、资金曲线和各表。
 * `previous_report` 是上一次那份报告里逐表对比要用的几块，不带样本和曲线。
 */
async function runGet(ctx: ServiceContext, body: Json): Promise<ModeRunRecord> {
  const { run: found, store } = await wantedRun(ctx, body);
  const list = store.runs[found.mode_id] ?? [];
  const at = list.findIndex((r) => r.run_id === body.run_id);
  // 对比上一次：同一个模式更早的、最近一条跑完的。没跑完的、被拒绝的、取消的不拿来比
  const previous = (at >= 0 ? list.slice(0, at) : []).filter((r) => comparable(found, r)
    && r.mode_version === found.mode_version && r.settings.capital === found.settings.capital
    && r.provenance?.rule === found.provenance?.rule).at(-1) ?? null;
  let previousReport: Json | null = null;
  if (previous) {
    try {
      const prev = await readReport<StoredModeRun>(ctx, runKey(found.mode_id, previous.run_id));
      previousReport = prev ? digestOf(prev.report, "mode") : null;   // 上一次的报告没了：只剩摘要能比
    } catch { previousReport = null; }
  }
  const run = found;
  const total = Array.isArray(run.report?.samples) ? run.report.samples.length : 0;
  const omit = body.samples === false && !!run.report;
  const report = omit ? { ...run.report, samples: [], rank_cut_rows: undefined } : run.report;
  return { ...run, report, previous, previous_report: previousReport, links: await strategyLinks(ctx, run), samples_omitted: omit, samples_total: total };
}

async function doneReport(ctx: ServiceContext, body: Json): Promise<{ run: StoredModeRun; report: Json }> {
  const { run } = await wantedRun(ctx, body);
  if (run.status !== "done" || !run.report) fail("这次回测没有生成报告，没有样本明细", "not_found");
  return { run, report: run.report };
}

/** 样本明细的一页：筛选、排序、分页都在这里做 */
export function modeTracePage(report:Json,body:Json){
  const q=parseSampleQuery(body,modeSampleSpec);
  const term=String(body.term??"").trim().slice(0,48).toLowerCase();
  const samples = (report.samples ?? []) as Json[];
  // 仅路径查询明确要求时附带临界落选股，不改回测样本数或导出结果。
  const pool = body.include_cuts === true && Array.isArray(report.rank_cut_rows)
    ? samples.concat(report.rank_cut_rows as Json[]) : samples;
  const rows=pool.filter(s=>
    (!term||[s.name,s.code,s.strategy_name].some(v=>String(v??"").toLowerCase().includes(term)))&&
    (!body.start||String(s.event_date)>=String(body.start))&&(!body.end||String(s.event_date)<=String(body.end))&&
    (!body.changes||s.alternate)&&(!body.limited||s.capacity_limited));
  return pageSamples({...report,samples:rows},modeSampleSpec,q);
}

async function runSamples(ctx: ServiceContext, body: Json) {
  const {report}=await doneReport(ctx,body);
  if(!body.trace)return pageSamples(report,modeSampleSpec,parseSampleQuery(body,modeSampleSpec));
  return modeTracePage(report,body);
}

/** 按当前筛选和排序导出全部行：一次生成整份 CSV */
async function runCsv(ctx: ServiceContext, body: Json) {
  const { run, report } = await doneReport(ctx, body);
  const name = run.name.replace(CSV_NAME_RE, "_").slice(0, 40) || "模式";
  return { filename: `${name}_v${run.mode_version}_${run.run_id}.csv`, ...samplesCsv(report, modeSampleSpec, parseSampleQuery(body, modeSampleSpec)) };
}

/** 取消一次在跑的模式回测：停掉 Python，记录写成「已取消」，不留统计和报告。已经跑完的不动 */
async function runCancel(ctx: ServiceContext, body: Json, signal: AbortSignal) {
  const { run: found } = await wantedRun(ctx, body);
  const run = found;
  let stopped = false;
  if (run.status === "running") stopped = await requestCancel(userCoord(ctx), run.run_id, cancelFlag(run.mode_id, run.run_id), runHold(run.mode_id));
  const now = (await settledAll(ctx, run.mode_id, [(await findRun(ctx, run.run_id)) ?? run]))[0]!;
  return { ok: true as const, cancelled: now.status === "cancelled", stopped, status: now.status, view: await tacticsView(ctx, {}, signal) };
}

async function runsOf(ctx: ServiceContext, body: Json): Promise<{ runs: ModeRunSummary[] }> {
  const id = modeId(body.id);
  return { runs: (await settledAll(ctx, id, (await readModes(ctx)).runs[id] ?? [])).reverse() };
}

// ---------------------------------------------------------------- 账本

type BookOutcome = { status: "ok" | "off" | "busy" | "error"; note: string; as_of?: string | null };

async function patchBook(ctx: ServiceContext, id: string, patch: Partial<BookSummary>): Promise<void> {
  await mutateModes(ctx, (store) => { const b = store.books[id]; if (b) store.books[id] = { ...b, ...patch }; });
}

/** 从 a（不含）到 b（含）之间的工作日。读不到面板目录时的退路：节假日交给 Python（它会落到之前最近的交易日），按返回的 as_of 去重 */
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

/**
 * 面板里真实有行情的交易日（契约开头：`<数据根>/tactics/panel/<年>/<日期>.json.gz`），取 `from`（含）到 `to`（含）之间、晚于 `after` 的。
 * 账本照这份日历一天一天记，不再按工作日去试节假日。目录读不到返回 null。
 */
export function panelTradingDays(ctx: ServiceContext, after: string | null, from: string, to: string): string[] | null {
  const base = safePath(ctx, "tactics", "panel");
  let years: string[];
  try { years = fs.readdirSync(base).filter((y) => /^\d{4}$/.test(y) && y >= from.slice(0, 4) && y <= to.slice(0, 4)); }
  catch { return null; }
  const out: string[] = [];
  for (const y of years) {
    let files: string[];
    try { files = fs.readdirSync(path.join(base, y)); } catch { continue; }
    for (const f of files) {
      const m = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(f);
      if (m && m[1]! >= from && m[1]! <= to && (!after || m[1]! > after)) out.push(m[1]!);
    }
  }
  return out.length || years.length ? out.sort() : null;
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
  const release: Release | null = await userCoord(ctx).tryHold(bookHold(id));
  if (!release) return { status: "busy", note: "账本正在更新" };
  try {
    const store = await readModes(ctx);
    const example = examples.find(m => m.id === id);
    const mode = store.modes.find((m) => m.id === id) ?? example;
    const conf = store.books[id];
    if (!mode || !conf) return { status: "off", note: "模式不在了" };
    if (!conf.enabled) return { status: "off", note: "没有启用记账" };
    const version = mode.versions.at(-1)!;
    const stop = async (reason: string): Promise<BookOutcome> => { await patchBook(ctx, id, { error: reason, updated_at: new Date().toISOString(), first_plan: null }); return { status: "error", note: reason }; };

    const resolved = resolveMode(version.spec, await readStore(ctx), true);
    if (resolved.errors.length) return await stop(`账本没记：${resolved.errors.map((e) => e.message).join("；")}`);
    const status = await cachedPy(ctx, "panel_status", { timeoutMs: QUICK_TIMEOUT_MS, signal: opts.signal });
    if (!status.ok) return await stop(`账本没记：面板状态没读到（${why(status)}）`);
    const last = strOrNull(status.result.last);
    // 盘中买卖的例子：从开始记账日起每个交易日都要有分钟线，缺哪天就等那天补齐（一年回测要的整年分钟线这里不要求）
    const gap = example?.example.key === MINUTE_EXAMPLE_KEY ? minuteGap(status.result, conf.start) : null;
    if (gap) {
      const wait = minuteWaitNote(gap);
      if (conf.pending !== wait) await patchBook(ctx, id, { pending: wait });
      return { status: "off", note: wait };
    }
    if (!last) return await stop("账本没记：本机还没有算好的面板数据");
    if (last < conf.start) {
      // 刚定下、从下一个交易日起记的模式：不是出错，是还没到日子
      const wait = firstRecordNote(conf.start);
      if (conf.pending !== wait || conf.error) await patchBook(ctx, id, { pending: wait, error: null });
      return { status: "off", note: wait };
    }

    const print = fingerprint(resolved.mode, conf);
    const bookSource = () => runProvenance(ctx, resolved.mode, { range: { start: conf.start, end: last },
      commission_bps: conf.commission_bps, slippage_pct: conf.slippage_pct, execution: "strict", oos_ratio: 0 });
    const source = await bookSource();
    let book = await readBook(ctx, id);
    // 首次留存与现行重算分开。旧账本不倒填生成时间，不把事后回放当作事前记录。
    const originals = book?.originals ?? {};
    if (book) for (const [day, snap] of Object.entries(book.days ?? {})) {
      if (isObj(snap.plan)) originals[day] ??= {
        plan: snap.plan, version: book.mode_version, fingerprint: book.fingerprint, recorded_at: null, source: "legacy",
      };
    }
    let reset: BookSummary["reset"] | undefined;
    // 旁路数据晚到（龙虎榜、分钟线、分红明细）、面板因此把账本已经记过的日子重算过：那几天是按不全的数据记的
    const late = book?.as_of ? panelRederives(ctx).filter((e) => e.at > book!.updated_at && e.since <= book!.as_of!).map((e) => e.since).sort()[0] : undefined;
    const engineChanged = book && (staleState(book) || (book.engine && book.engine !== source.engine));
    // 同一天在服务外重建面板不会有 panelRederives 记录，也没有新交易日可推进。
    // 正常追加交易日仍接续旧状态。旧版示例没有签名，首次同步时补算一次。
    const batch = examples.some(m => m.id === id);
    const snapshotChanged = book?.as_of && (book.as_of > last ||
      (book.as_of === last && (batch || !!book.snapshot) && book.snapshot !== source.snapshot));
    if (book && (opts.full || book.schema !== BOOK_SCHEMA || book.mode_version !== version.version || book.fingerprint !== print || late || engineChanged || snapshotChanged)) {
      const whyReset = opts.full ? "手动重算，账本已从开始记账日重算"
        : book.schema !== BOOK_SCHEMA ? SCHEMA_RESET
        : engineChanged ? "执行口径更新，按当前数据重算，首次留存的计划保留供核对"
        : book.mode_version !== version.version ? `${RESET_REASON}（模式从 v${book.mode_version} 改到 v${version.version}）`
        : book.start !== conf.start || book.capital !== conf.capital || book.commission_bps !== conf.commission_bps || book.slippage_pct !== conf.slippage_pct
          ? `${RESET_REASON}（初始资金、费率或开始记账日变了）`
        : book.fingerprint !== print ? `${RESET_REASON}（引用的战法改过规则或启停变了）`
        : !late ? "行情快照已更新，账本已从开始记账日重算，首次留存的计划保留供核对"
        : `${late} 起的龙虎榜、分钟线或分红明细是后来才补到的（面板从那天起重算过），账本已从开始记账日按补齐后的数据重算`;
      reset = { at: new Date().toISOString(), reason: whyReset };
      book = null;
    }
    const fresh = (): BookFile => ({
      schema: BOOK_SCHEMA, mode_id: id, fingerprint: print, mode_version: version.version, start: conf.start, capital: conf.capital,
      commission_bps: conf.commission_bps, slippage_pct: conf.slippage_pct, state: null, as_of: null, days: {}, steps: {}, calendar: [], updated_at: new Date().toISOString(),
    });
    let cur: BookFile = book ?? fresh();
    const trim = <T>(map: Record<string, T>) => {
      const dates = Object.keys(map).sort();
      for (const d of dates.slice(0, Math.max(0, dates.length - MAX_BOOK_DAYS))) delete map[d];
    };
    const persist = async () => {
      if ((await bookSource()).snapshot !== source.snapshot) throw new Error("行情快照已变动，请刷新账本后继续");
      // 首次记下的计划不删：实跑记录要从第一天一直核对得上
      trim(cur.days); trim(cur.steps); cur.originals = originals; cur.engine = source.engine;
      cur.snapshot = source.snapshot;
      cur.updated_at = new Date().toISOString();
      await userStore(ctx.dataRoot).docs.put("tactic-book", id, JSON.stringify(cur));
      const sim = cur.as_of ? cur.days[cur.as_of] : undefined;
      await patchBook(ctx, id, {
        ...(sim ? summaryFromSim(sim) : { as_of: null, days: null, equity: null, day_pnl: null, total_pnl: null, total_pnl_pct: null, position_pct: null, holdings: null }),
        snapshot: cur.snapshot, engine: source.engine, rule: source.rule,
        mode_version: cur.mode_version, updated_at: cur.updated_at, ...(reset ? { reset } : {}),
      });
    };

    let retried = false;
    for (;;) {
      // 照面板里真实的交易日记：最近 BOOK_STEP_DAYS 天一天一步（每天都留完整的账本和次日计划），更早的一步算到位（只留每天的流水）
      const todo = panelTradingDays(ctx, cur.as_of, conf.start, last) ?? weekdaysBetween(cur.as_of, conf.start, last);
      const head = todo.slice(0, Math.max(0, todo.length - BOOK_STEP_DAYS));
      const targets = batch ? todo.slice(-1) : head.length ? [head.at(-1)!, ...todo.slice(head.length)] : todo;
      let failed: string | null = null;
      let mismatch = false;
      let n = 0;
      for (const day of targets) {
        if (opts.signal?.aborted) { failed = "已取消"; break; }
        const r = await py(ctx, {
          action: "mode_book", mode: resolved.mode, start: conf.start, as_of: day, capital: conf.capital,
          commission_bps: conf.commission_bps, slippage_pct: conf.slippage_pct, state: cur.state ?? null, include_state: true, ...(batch ? { recent: true } : {}),
          ...await tacticContext(ctx, resolved.mode),
        }, { timeoutMs: BOOK_STEP_TIMEOUT_MS, signal: opts.signal });
        if (!r.ok) {
          // Python 说带来的 state 和现在的模式对不上（比如回补了更早的历史、记账程序升级了）：不带 state 从头再来一次
          if ("refused" in r && cur.state && !retried && /对不上|重新算/.test(`${r.refused.reason}${r.refused.remedy}`)) { mismatch = true; break; }
          failed = why(r); break;
        }
        const sim = isObj(r.result.sim) ? r.result.sim : null;
        const asOf = sim ? strOrNull(sim.as_of) : null;
        if (!sim || !asOf) { failed = "账本输出里没有截至日"; break; }
        // 这一步推进的每一天各留一条流水（一步可能推进好几天）
        for (const step of Array.isArray(r.result.steps) ? (r.result.steps as unknown[]) : []) {
          if (isObj(step) && typeof step.date === "string" && DAY_RE.test(step.date)) cur.steps[step.date] = step;
        }
        // 节假日（没有面板日历时的退路）：Python 落回之前的交易日，这一步没有新的一天
        if (cur.as_of && asOf <= cur.as_of) continue;
        // 交易日历只留一份最新的，不在每天的账本里各存一遍
        const { calendar, ...rest } = sim;
        if (isObj(calendar) && Array.isArray(calendar.days)) cur.calendar = (calendar.days as unknown[]).filter((d): d is string => typeof d === "string");
        if (batch && Array.isArray(r.result.recent)) {
          for (const snap of r.result.recent) {
            if (!isObj(snap) || typeof snap.as_of !== "string" || !todo.includes(snap.as_of)
              || snap.as_of >= asOf || !isObj(snap.plan) || snap.plan.based_on !== snap.as_of) continue;
            cur.days[snap.as_of] = snap;
            originals[snap.as_of] ??= {
              plan: snap.plan, version: version.version, fingerprint: print, recorded_at: new Date().toISOString(),
              source: "replay", snapshot: source.snapshot, engine: source.engine,
            };
          }
        }
        if (isObj(rest.plan)) originals[asOf] ??= {
          plan: rest.plan, version: version.version, fingerprint: print, recorded_at: new Date().toISOString(),
          source: asOf === last ? "latest" : "replay", snapshot: source.snapshot, engine: source.engine,
        };
        cur.days[asOf] = rest; cur.as_of = asOf; cur.state = r.result.state ?? null;
        if (++n % 5 === 0) await persist();
      }
      if (mismatch) {
        retried = true;
        reset = { at: new Date().toISOString(), reason: "账本状态和现在的规则或面板对不上，已从开始记账日重算（预设战法、回测程序更新过，或回补了更早的行情，都会这样）" };
        cur = fresh();
        continue;
      }
      // 示例批量计算只有一次调用，失败时不能拿未完成的空账本覆盖上一份有效记录。
      if (batch && failed) return await stop(`账本没记完：${failed}`);
      await persist();
      if (failed) return await stop(`账本没记完：${failed}`);
      break;
    }
    // 新记下的计划、新一天的成交、重算出的不同，补进只追加的实跑记录
    let added: ModeRecord[];
    try {
      added = await recordBook(ctx, id, cur, version.version, reset?.reason ?? conf.reset?.reason ?? "按当前数据重算后，和首次记下的不一样");
    } catch (e) { return await stop(`实跑记录没写上：${e instanceof Error ? redact(e.message, 120) : "写入失败"}`); }
    await patchBook(ctx, id, { error: null, pending: null, notes: resolved.notes, first_plan: null });
    const onTime = added.filter((r) => r.kind === "plan" && r.body.late !== true);
    if (onTime.length && planHook.recorded) await planHook.recorded(ctx, id, onTime).catch(() => { /* 提醒没发出去不挡记账 */ });
    return { status: "ok", note: cur.as_of ? `「${version.name}」账本记到 ${cur.as_of}` : `「${version.name}」开始记账日之后还没有交易日`, as_of: cur.as_of };
  } catch (e) {
    const reason = e instanceof Error ? redact(e.message, 200) : "账本没记成";
    try { await patchBook(ctx, id, { error: reason, updated_at: new Date().toISOString() }); } catch { /* 摘要没写上：下一次更新会再写 */ }
    return { status: "error", note: reason };
  } finally { await release().catch(() => { /* 占位到期自己会放 */ }); }
}

/** 还没记下第一条时的说法：Y 是下一趟 17:45 所在的交易日 */
export const firstRecordNote = (day: string): string => `第一条记录在 ${day} 收盘后（约 17:45）记下`;

/** 面板里最近一个已定稿的收盘日；面板还没有或读不到是 null */
export async function panelLastDay(ctx: ServiceContext, signal?: AbortSignal): Promise<string | null> {
  const status = await cachedPy(ctx, "panel_status", { timeoutMs: QUICK_TIMEOUT_MS, signal });
  return status.ok ? strOrNull(status.result.last) : null;
}

/** 面板现有的整段（第一天到最后一天）；读不到是 null */
export async function panelSpan(ctx: ServiceContext, signal?: AbortSignal): Promise<{ first: string; last: string } | null> {
  const status = await cachedPy(ctx, "panel_status", { timeoutMs: QUICK_TIMEOUT_MS, signal });
  const first = status.ok ? strOrNull(status.result.first) : null, last = status.ok ? strOrNull(status.result.last) : null;
  return first && last ? { first, last } : null;
}

/**
 * 按 day 收盘算一份次日计划（从空仓起算，不带账本状态）：和账本记那一天用同一个程序、同一套规则，只是不写账本、不进实跑记录。
 * 定模式时已经开盘的预演、内置模式还没有记录时的预演都用它。
 */
export async function previewPlan(ctx: ServiceContext, spec: ModeSpec, day: string, money: { capital: number; commission_bps: number; slippage_pct: number }, signal?: AbortSignal):
  Promise<{ ok: true; plan: Json } | { ok: false; note: string }> {
  const resolved = resolveMode(spec, await readStore(ctx), true);
  if (resolved.errors.length) return { ok: false, note: resolved.errors.map((e) => e.message).join("；") };
  const r = await py(ctx, {
    action: "mode_book", mode: resolved.mode, start: day, as_of: day, capital: money.capital, commission_bps: money.commission_bps, slippage_pct: money.slippage_pct,
    state: null, include_state: false,
    ...await tacticContext(ctx, resolved.mode),
  }, { timeoutMs: BOOK_STEP_TIMEOUT_MS, signal });
  if (!r.ok) return { ok: false, note: why(r) };
  const sim = isObj(r.result.sim) ? r.result.sim : null;
  if (!sim || !isObj(sim.plan) || sim.as_of !== day) return { ok: false, note: `${day} 的计划没算出来（面板里没有这一天）` };
  return { ok: true, plan: sim.plan };
}

const previewJobs = new Map<string, Promise<void>>();
/** 后台算自己模式的预演，算完写进账本摘要；已经在算就不起第二个 */
export function startPreview(ctx: ServiceContext, id: string, day: string): void {
  const key = `${ctx.dataRoot}\u0000${id}`;
  if (previewJobs.has(key)) return;
  const job = (async () => {
    const store = await readModes(ctx);
    const mode = store.modes.find((m) => m.id === id);
    const conf = store.books[id];
    if (!mode || !conf) return;
    const v = mode.versions.at(-1)!;
    const out = await previewPlan(ctx, v.spec, day, conf).catch((e: unknown) => ({ ok: false as const, note: e instanceof Error ? redact(e.message, 160) : "没算出来" }));
    await patchBook(ctx, id, out.ok
      ? { preview: { based_on: day, plan: out.plan, computed_at: new Date().toISOString(), version: v.version }, first_plan: null }
      : { first_plan: null, error: `预演没算出来：${out.note}` });
  })().catch(() => undefined).finally(() => { previewJobs.delete(key); });
  previewJobs.set(key, job);
}

/** 内置模式还没有实跑记录时的预演：按面板最近收盘日算一次，存在数据根的 tactics/previews 下（同一天、同一版只算一次） */
const examplePreviewFile = (site: ServiceContext, id: string) => path.join(site.dataRoot, "tactics", "previews", `${modeId(id)}.json`);
export function readExamplePreview(site: ServiceContext, id: string): PreviewPlan | null {
  try {
    const p = JSON.parse(fs.readFileSync(examplePreviewFile(site, id), "utf8")) as PreviewPlan;
    return p && typeof p.based_on === "string" && isObj(p.plan) ? p : null;
  } catch { return null; }
}
/** 算内置模式的预演（后台）；返回 true = 正在算 */
export function startExamplePreview(site: ServiceContext, id: string, day: string): boolean {
  const example = examples.find((m) => m.id === id);
  if (!example) return false;
  const have = readExamplePreview(site, id);
  const version = example.versions.at(-1)!.version;
  if (have && have.based_on === day && have.version === version) return false;
  const key = `example\u0000${site.dataRoot}\u0000${id}`;
  if (previewJobs.has(key)) return true;
  const job = (async () => {
    const { capital, commission_bps, slippage_pct } = exampleSettings;
    const out = await previewPlan(site, example.versions.at(-1)!.spec, day, { capital, commission_bps, slippage_pct });
    if (!out.ok) return;
    const file = examplePreviewFile(site, id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ based_on: day, plan: out.plan, computed_at: new Date().toISOString(), version } satisfies PreviewPlan));
    fs.renameSync(tmp, file);
  })().catch(() => undefined).finally(() => { previewJobs.delete(key); });
  previewJobs.set(key, job);
  return true;
}

/** 记完账以后的钩子：mode_views.ts 接上「明天的计划」提醒（本模块不反过来引用它） */
export const planHook: { recorded: ((ctx: ServiceContext, id: string, plans: ModeRecord[]) => Promise<void>) | null } = { recorded: null };

const bookJobs = new Map<string, Promise<void>>();
/** 页面触发的账本更新（启用记账、改了规则、手动重算）：后台跑，立即返回。已经在更新就不起第二个 */
export function startBookAdvance(ctx: ServiceContext, id: string, full: boolean): void {
  if (bookJobs.has(id)) return;
  const job = advanceBook(ctx, id, { full }).then(() => undefined, () => undefined).finally(() => { bookJobs.delete(id); });
  bookJobs.set(id, job);
}
/** 等本进程里后台的账本更新收尾（测试用） */
export async function tacticModesIdle(): Promise<void> {
  while (bookJobs.size || previewJobs.size) await Promise.allSettled([...bookJobs.values(), ...previewJobs.values()]);
}

/** 逐日流水表里的一行：资金曲线的一个点，加当天买了几笔、卖了几笔、几只没买成、分红多少、有没有触发风控 */
function stepRow(step: Json): Json {
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  const { buys_list, sells_list, skipped_list, dividends_list, risk_triggered, ...point } = step;
  return { ...point, buys: count(buys_list), sells: count(sells_list), skipped: count(skipped_list), dividend_count: count(dividends_list), risk: count(risk_triggered) };
}

async function bookGet(ctx: ServiceContext, body: Json) {
  const id = modeId(body.id);
  const conf = (await readModes(ctx)).books[id];
  const example = conf && examples.find(m => m.id === id && m.example.key === MINUTE_EXAMPLE_KEY);
  let unavailable = false;
  if (example) {
    const status = await cachedPy(ctx, "panel_status", { timeoutMs: QUICK_TIMEOUT_MS });
    // 账本只记到分钟线齐全的日子；从开始记账日到记到的那天之间缺了（比如分钟线被撤掉）就不拿出来
    unavailable = !!minuteGap(status.ok ? status.result : {}, conf.start, conf.as_of ?? conf.start);
  }
  if (!conf || unavailable) return { book: null, dates: [] as string[], date: null, sim: null, steps: [] as Json[], step: null, calendar: [] as string[], full_dates: [] as string[] };
  const raw = await readBook(ctx, id);
  // 旧口径的账本文件（schema 1）：数字是按旧口径记的，不拿出来当现在的账本；下一次更新会重算
  const book = raw && raw.schema === BOOK_SCHEMA ? raw : null;
  const full = book ? Object.keys(book.days).sort() : [];
  const stepDates = book ? Object.keys(book.steps ?? {}).sort() : [];
  // 能回看的日子：留了流水的每一天（留了完整账本的日子是其中靠后的那些）
  const dates = [...new Set([...stepDates, ...full, ...Object.keys(book?.originals ?? {})])].sort();
  const want = typeof body.date === "string" && DAY_RE.test(body.date) ? body.date : null;
  if (want && !dates.includes(want)) fail(`${want} 没有账本（不是交易日，或不在留存的范围里）`, "not_found");
  const date = want ?? full.at(-1) ?? dates.at(-1) ?? null;
  const frozen = (d: string | undefined) => {
    const original = d && book?.originals?.[d];
    if (!original || !book || !d) return null;
    const { fingerprint, ...publicPlan } = original;
    return { ...publicPlan, matches: fingerprint === book.fingerprint && original.version === book.mode_version
        && original.engine === book.engine && original.source !== "legacy" && !!book.days[d]?.plan,
      changed: !!book.days[d]?.plan && JSON.stringify(original.plan) !== JSON.stringify(book.days[d]?.plan) };
  };
  // 必须是日历上相邻的交易日，避免缺一天流水时错位归因。
  const index = date ? book?.calendar?.indexOf(date) ?? -1 : -1;
  return {
    book: { ...conf, updating: await userCoord(ctx).held(bookHold(id)) }, dates, date,
    sim: date && book ? book.days[date] ?? null : null,
    steps: book ? stepDates.map((d) => stepRow(book.steps[d]!)) : [],
    step: date && book ? book.steps?.[date] ?? null : null,
    calendar: book?.calendar ?? [], full_dates: full,
    legacy: !!book && (staleState(book) || !book.engine),
    original: frozen(date ?? undefined), prior: frozen(index > 0 ? book?.calendar[index - 1] : undefined),
  };
}

/** 只允许本机自己的两套模式。拒绝示例或已删除的模式，不触发重算、不改动原账。 */
async function compareModeBooks(ctx: ServiceContext, body: Json) {
  const left = modeId(body.left), right = modeId(body.right);
  if (left === right) fail("请选择两套不同的个人模式。");
  const end = body.date;
  if (end !== undefined && (typeof end !== "string" || !DAY_RE.test(end))) fail("对照日期无效。");
  const limit = body.limit ?? 20;
  if (typeof limit !== "number" || ![5, 20, 60, MAX_BOOK_DAYS].includes(limit)) fail("对照区间无效。");
  const store = await readModes(ctx);
  const load = async (id: string) => {
    const conf = store.books[id];
    if (!conf || !store.modes.some(m => m.id === id)) fail("只能对照自己已记账的模式。", "not_found");
    const book = await readBook(ctx, id);
    if (!book || book.mode_id !== id || !book.as_of) fail("模拟账本还没有就绪，请在更新完成后重试。", "not_found");
    if (book.schema !== BOOK_SCHEMA || staleState(book) || !book.engine) fail("旧账本需要更新后才能对照。");
    if (book.mode_version !== conf.mode_version || book.as_of !== conf.as_of || book.start !== conf.start ||
        book.capital !== conf.capital || book.commission_bps !== conf.commission_bps || book.slippage_pct !== conf.slippage_pct ||
        book.snapshot !== conf.snapshot || book.engine !== conf.engine) fail("账本与摘要不一致，请在更新完成后重试。");
    return book;
  };
  const [a, b] = await Promise.all([load(left), load(right)]);
  return compareBooks(a, b, end, limit);
}

async function bookRefresh(ctx: ServiceContext, body: Json): Promise<void> {
  const id = modeId(body.id);
  if (examples.some(m => m.id === id)) fail("内置模式由程序统一更新");
  const conf = (await readModes(ctx)).books[id];
  if (!conf?.enabled) fail("这个模式没有启用记账");
  startBookAdvance(ctx, id, body.full === true);
}

/**
 * 定时任务「模式账本更新」：交易日收盘后、面板更新之后，给所有启用记账的模式把账本记到当天并算次日计划。不推送消息。
 * 面板还没到当天就不记，写明原因并抛出去（定时机制隔 10 分钟再试）；试够次数仍没有，第二天会连今天一起补上。
 */
export async function tacticModeBooksJob(j: Pick<JobContext, "ctx" | "signal"> & { day?: string; manual?: boolean }): Promise<JobResult> {
  try { await sweepModeTrash(j.ctx); } catch { /* 回收区没清成不挡记账 */ }
  const store = await readModes(j.ctx);
  const ids = store.modes.map((m) => m.id).filter((id) => store.books[id]?.enabled);
  const exampleIds = examples.map(m => m.id).filter(id => store.books[id]?.enabled);
  if (!ids.length && !exampleIds.length) return { messages: [], note: "没有启用记账的模式" };
  const status = await py(j.ctx, { action: "panel_status" }, { timeoutMs: QUICK_TIMEOUT_MS, signal: j.signal });
  if (j.signal.aborted) throw new Error("已取消");
  if (!status.ok) throw new Error(`面板状态没读到：${why(status)}`);
  const last = strOrNull(status.result.last);
  const writing = await panelUpdating(j.ctx, status.result);
  const hold = async (reason: string): Promise<never> => {
    for (const id of [...ids, ...exampleIds]) await patchBook(j.ctx, id, { pending: reason });
    throw new Error(reason);
  };
  if (!j.manual && j.day && (!last || last < j.day)) {
    await hold(`面板还没到今天（${j.day}）${last ? `，只到 ${last}` : ""}${writing ? `：${writing.text}` : ""}，今天的账本和次日计划还没记；面板补到后自动接着记`);
  }
  if (!j.manual && writing) await hold(`${writing.text}，面板更新完成后再记账`);
  // 当天的分钟线、龙虎榜和除权明细还在取：这时候记，挂了盘中买点组的战法会全记成「缺分钟数据」
  if (!j.manual && (await sideRunning(j.ctx))) await hold("今天的分钟线、龙虎榜还在取，取完面板要把今天重算一遍；账本和次日计划等它结束再记");
  const notes: string[] = [];
  const errors: string[] = [];
  for (const id of ids) {
    if (j.signal.aborted) throw new Error("已取消");
    const out = await advanceBook(j.ctx, id, { signal: j.signal });
    if (out.status === "error") errors.push(out.note); else if (out.status !== "off") notes.push(out.note);
  }
  if (j.signal.aborted) throw new Error("已取消");
  if (exampleIds.length) {
    try { notes.push(...await syncExamples(j.ctx, j.signal)); }
    catch (e) { errors.push(e instanceof Error ? e.message : "内置模式更新失败"); }
  }
  if (errors.length) throw new Error(errors.join("；"));
  return { messages: [], note: notes.join("；") || "没有要记的账本" };
}

// 回测使用滚动一年，示例账本从这一版第一次记账的信号日（面板最近收盘日）起、空仓开始，此后保留起点。
// 独占一个调度锁，串行预跑，给用户手动回测留一个并发位。同快照、同规则复用报告。
// 页面请求只发起同步。定时任务传入取消信号，等待结果并把失败交给调度器重试。
async function syncExamples(ctx: ServiceContext, signal?: AbortSignal): Promise<string[]> {
  const release = await userCoord(ctx).tryHold(EXAMPLES_HOLD);
  if (!release) {
    if (signal) throw new Error("内置模式正在更新，请稍后重试");
    return [];
  }
  const key = EXAMPLES_HOLD + "/" + ctx.dataRoot;
  const notes: string[] = [];
  let failure: string | null = null;
  const job = (async () => {
    const status = await cachedPy(ctx, "panel_status", { timeoutMs: QUICK_TIMEOUT_MS, signal });
    if (!status.ok) throw new Error(why(status));
    const last = strOrNull(status.result.last), first = strOrNull(status.result.first);
    if (!last || !first || await panelUpdating(ctx, status.result)) return;
    if (exampleHistoryProblem(status.result)) return;
    const problems = exampleHistoryProblems(status.result);
    const tactics = await readStore(ctx);
    const errors: string[] = [];
    const sources = new Map<string, Awaited<ReturnType<typeof runProvenance>>>();
    for (const example of examples) {
      if (signal?.aborted) throw new Error("已取消");
      const { id } = example;
      const version = example.versions[0]!;
      const store = await readModes(ctx);
      // 一年回测要整年的分钟线，不齐就不跑（旧工作台退回随包存档）；实跑账本只要从开始记账日起每天都有分钟线，够就照常建账、记计划
      let yearRun = true;
      if (problems[example.example.key]) {
        const gap = minuteGap(status.result, store.books[id]?.start ?? last);
        if (gap) {
          const wait = minuteWaitNote(gap);
          const book = store.books[id];
          if (book?.enabled && book.pending !== wait) await patchBook(ctx, id, { pending: wait });
          notes.push("「" + version.name + "」" + wait);
          continue;
        }
        yearRun = false;
      }
      const latest = (await settledAll(ctx, id, store.runs[id] ?? [])).at(-1);
      const source = await runProvenance(ctx, resolveMode(version.spec, tactics, true).mode, exampleSettings);
      const fresh = latest?.status === "done" && latest.provenance?.signature === source.signature
        && latest.provenance.rule === source.rule && latest.range?.end === last;
      try {
        if (yearRun && !fresh) {
          const run = await startRun(ctx, { id, settings: exampleSettings }, example);
          await inFlight.get(run.run_id);
          const done = (await readModes(ctx)).runs[id]?.at(-1);
          if (done?.status !== "done") throw new Error(done?.refused?.reason ?? done?.error ?? "回测未完成");
          if (done.provenance?.snapshot !== source.snapshot) throw new Error("行情快照已变动，请重新同步");
        }
        sources.set(id, source);
        // 实跑从这一版第一次记账的信号日起、空仓的新账户：这一版还没有实跑记录时，账本开始日就是面板最近收盘日，
        // 不从更早倒推（倒推出来的持仓和盈亏不是实跑）。已经在记的不动，不能把账本拨回去。
        const running = (await readRecords(ctx, id)).some((r) => r.kind === "plan");
        const had = store.books[id];
        if (had && !running && had.start !== last) await patchBook(ctx, id, { start: last, as_of: null });
        if (!had) {
          const { capital, commission_bps, slippage_pct } = exampleSettings;
          await mutateModes(ctx, s => {
            s.books[id] ??= {
              enabled: true, start: last, capital, commission_bps, slippage_pct, enabled_at: new Date().toISOString(),
              mode_version: null, as_of: null, days: null, equity: null, day_pnl: null, total_pnl: null,
              total_pnl_pct: null, position_pct: null, holdings: null, updated_at: null, error: null, pending: null, notes: [], reset: null,
            };
          });
        }
      } catch (e) { errors.push(version.name + " · " + redact(e instanceof Error ? e.message : "更新失败", 200)); }
    }
    // 先显示各模式回测，再补各自的逐日持仓、计划与首次留存。
    const books = (await readModes(ctx)).books;
    for (const { id, versions } of examples) {
      if (signal?.aborted) throw new Error("已取消");
      const book = books[id];
      const source = sources.get(id);
      if (!book || !source) continue;
      if (book.snapshot === source.snapshot && book.engine === source.engine && book.rule === source.rule
        && book.as_of === last && !book.error && !book.pending) {
        notes.push(`「${versions[0]!.name}」账本已记到 ${last}`);
        continue;
      }
      const out = await advanceBook(ctx, id, { signal });
      if (out.status !== "ok") errors.push(out.note);
      else if ((await readModes(ctx)).books[id]?.snapshot !== source.snapshot) errors.push("行情快照已变动，请重新同步");
      else notes.push(out.note);
    }
    failure = errors.join("；") || null;
    if (((await readModes(ctx)).examples_error ?? null) !== failure) await mutateModes(ctx, s => { s.examples_error = failure; });
  })().catch(async (e: unknown) => {
    failure = redact(e instanceof Error ? e.message : "内置模式更新失败", 200);
    await mutateModes(ctx, s => { s.examples_error = failure; });
  }).finally(async () => {
    await release();
    bookJobs.delete(key);
  });
  bookJobs.set(key, job);
  if (signal) {
    await job;
    if (signal.aborted) throw new Error("已取消");
    if (failure) throw new Error(failure);
    if (!notes.length) throw new Error("示例账本等待行情补齐后重试");
  }
  return notes;
}

// ---------------------------------------------------------------- 动作入口

async function modesAction(ctx: ServiceContext, body: Json, signal: AbortSignal): Promise<unknown> {
  const withView = async () => ({ ok: true as const, view: await tacticsView(ctx, {}, signal) });
  failIfRetired(body.id);
  switch (body.action) {
    case "mode_examples_sync": await syncExamples(ctx); return withView();
    case "mode_save": return save(ctx, body, signal);
    case "mode_delete": await remove(ctx, body); return withView();
    case "mode_restore": await restore(ctx, body); return withView();
    case "mode_purge": await purge(ctx, body); return withView();
    case "mode_toggle": await toggle(ctx, body); return withView();
    case "mode_run": return startRun(ctx, body);
    case "mode_run_cancel": return runCancel(ctx, body, signal);
    case "mode_run_get": return runGet(ctx, body);
    case "mode_run_samples": return runSamples(ctx, body);
    case "mode_run_csv": return runCsv(ctx, body);
    case "mode_runs": return runsOf(ctx, body);
    case "mode_books_compare": return compareModeBooks(ctx, body);
    case "mode_book_get": return bookGet(ctx, body);
    case "mode_book_refresh": await bookRefresh(ctx, body); return withView();
    default: return fail("不支持的模式操作");
  }
}

tacticsModeHooks.view = modesView;
tacticsModeHooks.act = modesAction;
tacticsModeHooks.trash = modeTrashItems;
tacticsModeHooks.sweep = async (ctx) => { await sweepModeTrash(ctx); };
tacticsModeHooks.books = (j) => tacticModeBooksJob(j);
