/**
 * 模式页（重做后）的读取视图和动作：首屏、今天、战绩、规矩，三步向导的保存 / 读回，内置模式定成我的，次日计划的提醒。
 *
 * 全部由程序按规则算出、不经过模型；每个结果都写明出自哪个模式的哪一版，带「历史统计不代表未来收益，不构成投资建议」，不给目标价。
 * 模拟账本是程序记的虚拟账户，和真实成交、持仓分开存；我的模式、账本和实跑记录都只留在本机，不进 AI。
 * 本机只有一个使用者：我的模式个数不限，今天 / 战绩都看最新的，可以同时记多个。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { ServiceError, fetchEndpoint, safePath, type ServiceContext } from "../service.ts";
import { registerView } from "../views.ts";
import { loadSettings, localNotice, type JobContext, type JobResult } from "../notify.ts";
import { klineBars } from "./abnormal.ts";
import { resolveSession, type CalendarFacts } from "./session.ts";
import { cachedCalendar } from "./shortline/calendar_cache.ts";
import { clockOf, fetchTodayCalendar, isWeekend } from "./shortline/intraday.ts";
import { emotionTierOf, loadPresets, mutate as mutateTactics, readStore as readTactics, validate, MAX_TACTICS, type StoredTactic, type Version } from "./tactics.ts";
import {
  examples, failIfRetired, firstRecordNote, modeId, panelSpan, modeRunReport, mutateModes, panelLastDay, readBook, readExamplePreview, readModes, saveModeSpec,
  startBookAdvance, startDefaultModeRun, startExamplePreview, startPreview, planHook, type PreviewPlan,
  type BookFile, type ExampleMode, type ModeStore, type StoredMode, type WizardOptions, type ModeSpec, type ModeRunSummary,
} from "./tactic_modes.ts";
import { readRecords, verifyChain, type ModeRecord } from "./mode_records.ts";
import { loadCatalog, tryCatalog, type CatalogArchetype, type CatalogFilter, type RegimeChoice } from "./mode_catalog.ts";
import {
  INTRADAY_DEFAULTS, NO_AI, REGIME_BOUNDS, REGIME_LABELS, STATEMENT, bandOfIndex, buyText, intradayRules, modeRules, sellPlain,
  holdSellPlain, latestSellPlain, openReasonPlain, planTitle, restWhy, screeningLine, shortBuyReason, shortBuyReasonText,
  type IntradaySettingsLike, type RuleSentence, type StrategyInfo,
} from "./mode_plain.ts";
import { intradaySettingsOf } from "./tactic_intraday.ts";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObj) : []);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const fail = (message: string, code = "bad_request"): never => { throw new ServiceError(code, message); };

/** 盘中版（望月分时）在模式页里的编号：只有规矩，没有收盘后的次日计划和实跑记录 */
export const INTRADAY_ID = "intraday";

// ---------------------------------------------------------------- 返回的形状（前端照抄这一段）

/** 内置模式还是我的模式 */
export type ModeKind = "showcase" | "mine";
/** 出处：哪个模式的哪一版 */
export interface Provenance { mode_id: string; name: string; version: number; statement: string; computed_by: string }

export interface RecordSummary {
  /** recording = 在记；waiting = 定好了、还没到开始那天；off = 没开 */
  status: "recording" | "waiting" | "off";
  /** 开始记的那天（第一条实跑记录那天；还没有就是设好的开始日） */
  start: string | null;
  /** 从开始到最后一条记录的自然日天数 */
  days: number | null;
  /** 记下了几个交易日 */
  trading_days: number;
  /** 最后一条记录的资金（元）；还没有是 null */
  equity: number | null;
  /** 累计收益（%） */
  return_pct: number | null;
  /** 最大回撤（%，正数） */
  max_drawdown_pct: number | null;
  /** 记下以后又改过几次（重算结果和第一次记下的不一样） */
  corrections: number;
  /** 最后一条记录是哪天 */
  as_of: string | null;
  /** 没开、在等、出错的原因（取不到的读数写明原因，不显示成 0） */
  note: string | null;
}

export interface HomeEntry {
  id: string; kind: ModeKind | "intraday"; name: string; version: number;
  /** 内置模式的一句话介绍；我的模式是 null */
  description: string | null;
  /** 今天的一句话结论（「可以出手，3 只符合」「休息（行情冰点）」）；还没有计划时是 null，原因在 today_note */
  today: {
    day: string;
    /** 这份计划对哪个交易日生效（信号日的下一个交易日，按交易日历算）；日历算不出来是 null */
    for_day: string | null;
    action: "trade" | "rest"; text: string; /** true = 预演（还没有实跑记录，不计入战绩） */ preview: boolean;
  } | null;
  today_note: string | null;
  record: RecordSummary | null;
}
export interface HomeView {
  mine: HomeEntry[];
  showcase: HomeEntry[];
  /** 六个打法自己最多拿几天、原来的卖法逐条（和 wizard_load 同一来源） */
  archetypes: ArchetypeRule[];
  statement: string;
}
/** 打法自己的天数和卖法 */
export interface ArchetypeRule { key: string; hold_days: number | null; sell: string[] }

/** 行情冷热：情绪指数（0–100）和五档 */
export interface RegimeReading {
  /** 读数取自哪天收盘：就是记下计划的那天（信号日），买入在下一个交易日，开盘前已知；不用买入当天或之后的读数 */
  day: string | null;
  index: number | null;
  /** 0–4：冰点、低迷、中性、活跃、高潮；算不出是 null */
  band: number | null;
  label: string | null;
  /** 向导建的模式：这一档自己定的是不做 / 轻仓 / 正常；别的模式是 null */
  choice: RegimeChoice | null;
  /** 这一档在不在出手范围里（就是计划的「能不能开新仓」） */
  in_range: boolean;
  /** 算不出来的原因 */
  note: string | null;
}
export interface TodayCandidate {
  order: number; code: string; name: string;
  /** 为什么符合：哪条打法、排第几、题材、是不是上次没买进顺延的 */
  reasons: string[];
  /** 大白话的买法 */
  buy_text: string;
  /** 按计划要买多少（元，虚拟账户） */
  planned_amount: number | null;
  /** 入选那天（信号日）收盘后的几项读数，固定顺序：连板、当天涨幅、成交额、换手、流通市值、近 20 个交易日涨幅；取不到的项不列。
   * 顺延的票也是它当初入选那天的读数。这一功能上线前记的计划没有，给空数组。 */
  facts: { label: string; text: string }[];
  /** 这条战法的个股条件逐条：规矩页同一句话 + 这只票信号日的读数（取不到写「缺数据」）。旧计划给空数组。 */
  checks: { text: string; reading: string }[];
  /** 只在看过去的日子时有：之后发生了什么 */
  after?: AfterEvent[];
}
export interface TodayHolding {
  code: string; name: string;
  /** 买入日、拿了几天、最多拿几天 */
  buy_date: string | null; hold_days: number | null; max_hold_days: number | null;
  /** 现在的状态（「拿着，最多还拿 2 天」「12-21 开盘卖：断板卖出」） */
  state: string;
  /** 大白话卖法，一条一句、价位写在句子里（「止损价 15.78（买入价下方 6%）」「最晚 12-24 收盘卖」）；due = 已经触发、下一个交易日要卖的那条，排最前 */
  sell: { text: string; price: number | null; due: boolean }[];
  /** 浮动盈亏（元、%） */
  float_pnl: number | null; float_pct: number | null;
  after?: AfterEvent[];
}
export interface AfterEvent { day: string; kind: "bought" | "not_bought" | "sold"; text: string; price: number | null; return_pct: number | null }
export interface TodayView {
  provenance: Provenance;
  kind: ModeKind;
  /** 这份计划是哪天收盘后记下的（信号日，给下一个交易日用） */
  day: string | null;
  /** 这份计划对哪个交易日生效（信号日的下一个交易日，按交易日历算）；日历算不出来是 null */
  for_day: string | null;
  /** 下一份计划什么时候记下的一句话（按北京时间和交易日历；看过去的日子、预演、没有计划时是 null） */
  next_note: string | null;
  /** 能选的日子（新 → 旧） */
  days: string[];
  /** true = 这天没有当天记下的实跑记录，是按规则重算出来的 */
  replayed: boolean;
  /** 记下的时刻；重算的没有 */
  recorded_at: string | null;
  /** 出手 / 休息；没有计划时是 null */
  action: "trade" | "rest" | null;
  headline: string;
  reason: {
    regime: RegimeReading;
    /** 最多同时拿几只、每只最多几成、这天的仓位上限（成） */
    max_holdings: number | null; per_stock: number | null; cap_tenths: number | null;
    /** 这天出手 / 不出手的原因，人话（「行情中性这一档你定的是不做」）；正常出手、没什么要说的是空串 */
    text: string;
  };
  candidates: TodayCandidate[];
  holdings: TodayHolding[];
  /** 没有符合规矩的票时的原因 */
  empty_reason: string | null;
  /** 仓位档位开着、却一只票都没有时，每条打法各自为什么没出票（「普涨炸板收强：上涨占比至少 70%，这天 29.23%」）；别的情况是空数组 */
  why_none: string[];
  /** 这一天是过去的日子 */
  past: boolean;
  /**
   * ready = 有计划（实跑记录或账本里的）；preview = 还没有实跑记录，给的是预演（preview_note 写明按哪天收盘算、不计入实跑记录）；
   * computing = 刚定下，第一份计划正在算（页面隔几秒再取）；none = 还没有计划（原因在 empty_reason）
   */
  plan_status: "ready" | "preview" | "computing" | "none";
  /** true = 这份是预演，不是实跑记录 */
  preview: boolean;
  preview_note: string | null;
  statement: string;
}

export interface EquityPoint { day: string; equity: number; return_pct: number; index_pct: number | null }
export interface TradeRow {
  buy_date: string; code: string; name: string; buy_price: number | null;
  sell_date: string | null; sell_price: number | null;
  /** 收益（%）和盈亏（元）；还拿着是 null */
  return_pct: number | null; pnl: number | null;
  why_bought: string; why_sold: string | null;
}
export interface RecordEntry { seq: number; kind: ModeRecord["kind"]; day: string; version: number; at: string; text: string; hash: string; prev: string | null; late?: boolean; ref?: number }
export interface RecordView {
  provenance: Provenance;
  kind: ModeKind;
  summary: RecordSummary;
  /** 资金曲线和同期上证（都从开始那天算起的 %） */
  curve: EquityPoint[];
  benchmark: { name: string; return_pct: number | null; note: string | null };
  /** 实跑记录本身（只追加，前后用哈希串起来）：新 → 旧分页 */
  entries: RecordEntry[];
  entries_total: number;
  page: number; pages: number;
  /** 链条核对：被改过会是 false，broken_at 是第一条对不上的序号 */
  chain: { ok: boolean; broken_at: number | null };
  /** 历史回测摘要（打法数据或最近一次回测）；没有是 null，原因在 note */
  backtest: { source: "catalog" | "run"; range: { start: string; end: string } | null; return_pct: number | null; max_drawdown_pct: number | null; trades: number | null; win_rate: number | null; note: string | null } | null;
  trades: TradeRow[];
  /** 历史回测：内置模式取打法目录（逐笔在前端静态文件 trades_file 里），我的模式取最近一次跑完的回测；没有是 null，原因在 history_note */
  history: HistoryView | null;
  history_note: string | null;
  /** 内置模式以前各版的实跑记录（每升一版换编号、另起记录；旧版只读）；我的模式是空（各版在同一条记录里，条目带版本号） */
  versions: { version: number; id: string; current: boolean }[];
  statement: string;
}

/** 逐笔成交一行：买入日、代码、名称、买价、卖出日、卖价、盈亏%、因为什么买、因为什么卖（还没卖的后四项里除买的理由外是 null） */
export type TradeTuple = [string, string, string, number | null, string | null, number | null, number | null, string, string | null];
export interface HistoryYear {
  year: string; start: string; end: string;
  return_pct: number | null; max_drawdown_pct: number | null; trades: number; win_rate: number | null;
  /** 同期上证（%）；取不到是 null */
  index_pct: number | null;
}
export interface HistoryView {
  source: "catalog" | "run";
  /** 回测的是模式的哪一版 */
  version: number;
  range: { start: string; end: string };
  return_pct: number | null; max_drawdown_pct: number | null;
  /** 区间里的交易日数 */
  trading_days: number | null;
  trades: number; win_rate: number | null;
  index_pct: number | null;
  by_year: HistoryYear[];
  /** 净值线：从区间开始算起的累计收益（%） */
  curve: { day: string; return_pct: number }[];
  /** 逐笔（我的模式直接给）；内置模式是空数组，按 trades_file 取 */
  trade_rows: TradeTuple[];
  trades_file: string | null;
  trades_count: number;
  /** 我的模式：哪一次回测 */
  run_id: string | null;
  statement: string;
  /**
   * 和定模式时的估算是不是同一段时间（估算用打法目录的整段，本机的正式回测只能用面板现有的那段）；
   * 内置模式的长历史就是目录那段，是 true；读不到目录时 null
   */
  same_as_estimate: boolean | null;
  /** 区间说明（后端给的成句，前端直接显示）：不一致时写明两段各是哪段、数字不能直接比 */
  range_note: string | null;
}

export interface RulesView {
  provenance: Provenance;
  kind: ModeKind | "intraday";
  rules: RuleSentence[];
  /** 盘中版的四组打法各一句；别的模式是空 */
  groups: { key: string; name: string; text: string; enabled: boolean; scale: number }[];
  statement: string;
}

/** 三步向导的输入（存的是这些选项，模式定义由服务端照它生成） */
export interface WizardInput extends WizardOptions { name: string }
export interface WizardLoad {
  /** 改的是哪个模式的哪一版；新建是 null */
  id: string | null; base_version: number;
  options: WizardInput;
  /** 第 1 步能选的打法 */
  /**
   * hold_days = 打法自己最多拿几天（第 3 步「最多拿几天」选这个打法时的默认值）；
   * sell = 打法原来的卖法逐条大白话（不含最多拿几天，那一条按第 3 步的选择说）。读不到规则时分别是 null 和空数组
   */
  archetypes: { key: string; label: string; blurb: string; rule: string; suggested: RegimeChoice[]; hold_days: number | null; sell: string[] }[];
  regimes: { label: string; rule: string }[];
  /** 「再挑一挑」三组单选（照 modeCatalog.json 的 filters，只给名字；options 下标就是保存时传的值） */
  filters: { key: string; label: string; options: string[] }[];
}

// ---------------------------------------------------------------- 找模式

interface Located {
  kind: ModeKind; mode: StoredMode | ExampleMode; ctx: ServiceContext; store: ModeStore; example: ExampleMode | null;
  /** 点名的是内置模式以前某一版的编号：那一版的版本号（它的实跑记录还在原编号下） */
  prior: { id: string; version: number } | null;
}

async function locate(ctx: ServiceContext, raw: unknown): Promise<Located> {
  failIfRetired(raw);
  const id = modeId(raw);
  const example = examples.find((m) => m.id === id || m.example.prior_ids?.includes(id)) ?? null;
  const store = await readModes(ctx);
  if (example) {
    const at = example.example.prior_ids?.indexOf(id) ?? -1;
    return { kind: "showcase", mode: example, ctx, store, example, prior: at >= 0 ? { id, version: at + 1 } : null };
  }
  const mode = store.modes.find((m) => m.id === id);
  if (!mode) fail("这个模式已经不在了", "not_found");
  return { kind: "mine", mode: mode!, ctx, store, example: null, prior: null };
}

const latestOf = (m: StoredMode) => m.versions.at(-1)!;
const provenanceOf = (m: StoredMode, version?: number): Provenance => {
  const v = (version ? m.versions.find((x) => x.version === version) : undefined) ?? latestOf(m);
  return { mode_id: m.id, name: v.name, version: v.version, statement: STATEMENT, computed_by: NO_AI };
};

/** 每条打法的完整规则：我的战法读战法库的那一版，预设读预设 */
async function strategiesOf(ctx: ServiceContext, spec: ModeSpec, signal: AbortSignal): Promise<StrategyInfo[]> {
  const presets = await loadPresets(ctx, signal);
  const tactics = spec.strategies.some((s) => s.ref.kind === "tactic") ? await readTactics(ctx) : null;
  return spec.strategies.map((s) => {
    const base = { enabled: s.enabled !== false, lot: s.lot, gate: isObj(s.gate) ? s.gate : null, pick_cap: s.pick_cap, reserve: s.reserve };
    if (s.ref.kind === "preset") {
      const p = "error" in presets ? undefined : presets.presets.find((x) => x.id === s.ref.id);
      return { ...base, name: str(p?.tactic?.name) || s.ref.id, tactic: (p?.tactic as Json | undefined) ?? null, rules_text: p?.rules_text ?? [] };
    }
    const ref = s.ref;
    const v = tactics?.tactics.find((t) => t.id === ref.id)?.versions.find((x) => x.version === ref.version);
    return { ...base, name: v?.name ?? "已删除的战法", tactic: (v?.tactic as Json | undefined) ?? null, rules_text: v?.rules_text ?? [] };
  });
}

// ---------------------------------------------------------------- 实跑记录的摘要

const dayCount = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
const round = (v: number, n = 2) => Math.round(v * 10 ** n) / 10 ** n;

/** 资金曲线：计划那条记的是记下那天的资金，成交那条记的是那天收盘的资金（都按第一次记下的，不按更正后的） */
/**
 * 实跑的基数：第一条计划记下时的资金（资金序列的第一个点），拿不到才用初始资金。
 * 账本可能比实跑记录开始得早（版本一变从开始记账日重算、老的规则编辑器早就开着的账本），那一段是倒推的，不算实跑。
 */
const runBase = (series: readonly { equity: number }[], capital: number | null | undefined): number | null => series[0]?.equity ?? capital ?? null;

function equitySeries(records: ModeRecord[]): { day: string; equity: number }[] {
  const by = new Map<string, number>();
  for (const r of records) {
    if (r.kind === "correction") continue;
    const e = num(r.body.equity);
    if (e !== null && (r.kind === "fill" || !by.has(r.day))) by.set(r.day, e);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, equity]) => ({ day, equity }));
}

function summarize(records: ModeRecord[], conf: ModeStore["books"][string] | undefined): RecordSummary {
  const series = equitySeries(records);
  const base = runBase(series, conf?.capital);
  const first = records.find((r) => r.kind === "plan")?.day ?? null;
  const last = series.at(-1) ?? null;
  let peak = base ?? 0, dd = 0;
  for (const p of series) { peak = Math.max(peak, p.equity); if (peak > 0) dd = Math.max(dd, (peak - p.equity) / peak * 100); }
  const days = new Set(records.filter((r) => r.kind !== "correction").map((r) => r.day));
  const status: RecordSummary["status"] = !conf?.enabled ? "off" : !records.length ? "waiting" : "recording";
  const note = !conf?.enabled ? (records.length ? "已经停记，下面是停之前的记录" : "还没开始记")
    : conf.error ? `上次没记成：${conf.error}` : !records.length ? (conf.pending ?? firstRecordNote(conf.start)) : conf.pending ?? (first ? `已经开始记，第一条是 ${first} 的计划` : null);
  return {
    status, start: first ?? conf?.start ?? null, days: first && last ? dayCount(first, last.day) : null, trading_days: days.size,
    equity: last?.equity ?? null, return_pct: last && base ? round((last.equity / base - 1) * 100) : null,
    max_drawdown_pct: series.length ? round(dd) : null, corrections: records.filter((r) => r.kind === "correction").length,
    as_of: last?.day ?? first, note,
  };
}

// ---------------------------------------------------------------- 一句话结论

function headlineOf(plan: Json | null, regime: RegimeReading | null): { action: "trade" | "rest"; text: string } | null {
  if (!plan) return null;
  const n = arr(plan.candidates).length;
  if (plan.open === true && n > 0) return { action: "trade", text: `可以出手，${n} 只符合` };
  if (plan.open === true) {
    // 模式的仓位档位开着，但每条打法都卡在自己的行情条件（择时、出手范围）上：这天就是休息，不写「可以出手」
    const lines = arr(plan.screening).map(screeningLine);
    if (lines.length && lines.every((x) => x.market)) {
      return { action: "rest", text: lines.some((x) => x.market === "missing") ? "休息（有的行情读数没取到）" : "休息（行情不符合出手条件）" };
    }
    return { action: "rest", text: "可以出手，但没有符合规矩的票" };
  }
  const why = restWhy(plan, regime);
  return { action: "rest", text: why ? `休息（${why}）` : "休息" };
}

/** 计划所在那天：有当天记下的实跑记录就用它，没有用账本里按规则重算的 */
function planAt(records: ModeRecord[], book: BookFile | null, day: string): { plan: Json | null; replayed: boolean; recorded_at: string | null } {
  const rec = records.find((r) => r.kind === "plan" && r.day === day);
  if (rec && isObj(rec.body.plan)) return { plan: rec.body.plan, replayed: false, recorded_at: str(rec.body.recorded_at) || rec.at };
  const sim = book?.days[day];
  return { plan: isObj(sim?.plan) ? sim.plan : null, replayed: true, recorded_at: null };
}

function planDays(records: ModeRecord[], book: BookFile | null): string[] {
  const all = new Set<string>([...records.filter((r) => r.kind === "plan").map((r) => r.day), ...Object.keys(book?.days ?? {}).filter((d) => isObj(book!.days[d]?.plan))]);
  return [...all].sort().reverse();
}

// ---------------------------------------------------------------- 行情冷热

// 用的是计划那天（信号日）收盘定稿后的读数：计划在那天收盘后记下、给下一个交易日买，买入发生在其后，开盘前已知。
// 不用买入当天或之后的读数（那是偷看结果）。打法数据的 regime_of_day 也按同一天取。

async function regimeOf(ctx: ServiceContext, day: string, wizard: WizardOptions | null, plan: Json | null, signal: AbortSignal): Promise<RegimeReading> {
  const open = plan?.open === true;
  const r = await emotionTierOf(ctx, day, signal).catch((e: unknown) => ({ reason: e instanceof Error ? e.message.slice(0, 80) : "没取到" }));
  if ("reason" in r) {
    const fromCatalog = (() => { const c = tryCatalog(); const i = c ? c.dates.indexOf(day) : -1; const b = i >= 0 ? c!.regime_of_day[i] : undefined; return typeof b === "number" && b >= 0 ? b : null; })();
    if (fromCatalog === null) return { day, index: null, band: null, label: null, choice: null, in_range: open, note: `情绪指数没算出来：${r.reason}` };
    return { day, index: null, band: fromCatalog, label: REGIME_LABELS[fromCatalog]!, choice: wizard?.regimes[fromCatalog] ?? null, in_range: open, note: null };
  }
  const band = bandOfIndex(r.index);
  return { day, index: round(r.index, 1), band, label: REGIME_LABELS[band]!, choice: wizard?.regimes[band] ?? null, in_range: open, note: null };
}

// ---------------------------------------------------------------- 之后发生了什么

interface DayTrades { buys: Json[]; sells: Json[]; skipped: Json[] }
/** 每天的买卖：实跑记录里的成交；`book` 给了再用账本流水补上没记的日子（看过去某天之后发生了什么时用） */
function tradesByDay(records: ModeRecord[], book: BookFile | null): Map<string, DayTrades> {
  const out = new Map<string, DayTrades>();
  for (const [d, s] of Object.entries(book?.steps ?? {})) out.set(d, { buys: arr(s.buys_list), sells: arr(s.sells_list), skipped: arr(s.skipped_list) });
  // 第一次记下的成交优先（重算出的不一样另有更正记录）
  for (const r of records) if (r.kind === "fill") out.set(r.day, { buys: arr(r.body.buys), sells: arr(r.body.sells), skipped: arr(r.body.skipped) });
  return out;
}

function afterFor(code: string, from: string, eventDay: string | null, buyDate: string | null, trades: Map<string, DayTrades>): AfterEvent[] {
  const out: AfterEvent[] = [];
  let bought = buyDate;
  for (const day of [...trades.keys()].filter((d) => d > from).sort()) {
    const t = trades.get(day)!;
    if (!bought && eventDay) {
      const b = t.buys.find((x) => x.code === code && (x.event_date === eventDay || !x.event_date));
      if (b) { bought = day; out.push({ day, kind: "bought", text: `${str(b.at) || ""}买进 ${num(b.price) ?? "—"} 元`.trim(), price: num(b.price), return_pct: null }); continue; }
      const k = t.skipped.find((x) => x.code === code && x.event_date === eventDay);
      if (k) { out.push({ day, kind: "not_bought", text: `没买进：${str(k.reason) || str(k.status) || "没成交"}`, price: null, return_pct: null }); continue; }
    }
    if (bought) {
      const s = t.sells.find((x) => x.code === code && (!x.buy_date || x.buy_date === bought));
      if (s) { out.push({ day, kind: "sold", text: `卖出：${str(s.reason) || "按规矩卖"}`, price: num(s.price), return_pct: num(s.return_pct) }); break; }
    }
  }
  return out;
}

// ---------------------------------------------------------------- 预演

/** 自己的模式算第一份计划最多等这么久；过了还没出来按没算出来处理（进程重启丢了后台任务） */
const FIRST_PLAN_STALE_MS = 10 * 60_000;

/** 还没有任何计划时的预演：自己的模式读账本摘要里的；内置模式按面板最近收盘日算一份（同一天同一版只算一次） */
async function previewFor(at: Located, signal: AbortSignal): Promise<{ preview: PreviewPlan | null; computing: boolean }> {
  const id = at.mode.id;
  if (at.kind === "showcase") {
    const have = readExamplePreview(at.ctx, id);
    const d = await panelLastDay(at.ctx, signal).catch(() => null);
    const computing = d ? startExamplePreview(at.ctx, id, d) : false;
    const version = latestOf(at.mode).version;
    return { preview: have && have.version === version ? have : null, computing };
  }
  const conf = at.store.books[id];
  const since = conf?.first_plan?.state === "computing" ? Date.parse(conf.first_plan.since) : NaN;
  return { preview: conf?.preview ?? null, computing: Number.isFinite(since) && Date.now() - since < FIRST_PLAN_STALE_MS && !conf?.error };
}

function previewNote(kind: ModeKind, basedOn: string, start: string | null): string {
  return kind === "showcase"
    ? `这是按 ${basedOn} 收盘算的预演，还没有当天记下的实跑记录，不计入战绩`
    : `这是按 ${basedOn} 收盘算的，定模式时已经开盘，不计入实跑记录${start ? `；${firstRecordNote(start)}` : ""}`;
}

// ---------------------------------------------------------------- 计划对哪天生效

/** 取数层存的交易所官方月历（`tactics/side/calendar.json`，{days: {日期: 开不开市}}）；按修改时间记着 */
let officialMemo: { file: string; mtime: number; days: Record<string, boolean> } | null = null;
function officialDays(ctx: ServiceContext): Record<string, boolean> {
  const file = safePath(ctx, "tactics", "side", "calendar.json");
  try {
    const mtime = fs.statSync(file).mtimeMs;
    if (officialMemo?.file === file && officialMemo.mtime === mtime) return officialMemo.days;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { days?: unknown };
    const days: Record<string, boolean> = {};
    if (isObj(raw.days)) for (const [d, v] of Object.entries(raw.days)) if (DAY_RE.test(d) && typeof v === "boolean") days[d] = v;
    officialMemo = { file, mtime, days };
    return days;
  } catch { return {}; }
}

/** 此刻的交易日历：`days` 是今天以前（含最近收盘日）的交易日（新 → 旧）；日历没取到时 todayTrading 是 null、days 按工作日估 */
export interface TradingWindow {
  /** 北京时间今天 */
  today: string;
  /** 今天开不开市；null = 交易日历没取到（days 是按工作日估的） */
  todayTrading: boolean | null;
  /** 最近一个已收盘的交易日 */
  latest: string;
  days: string[];
}

const prevDay = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
/** 交易日历不够长时按工作日往前估，凑到这么多天 */
const WINDOW_DAYS = 40;

/** 由交易日历算出最近的交易日。日历没取到（facts 为 null）时按工作日估：节假日前后会差一两天 */
export function tradingWindowOf(facts: CalendarFacts | null, tradingDates: readonly string[], now: Date): TradingWindow {
  const { day: today, hm } = clockOf(now);
  let latest: string;
  if (facts) latest = resolveSession(facts).review_date;
  else {
    latest = hm >= "15:00" ? today : prevDay(today);
    while (isWeekend(latest)) latest = prevDay(latest);
  }
  const known = [...new Set(tradingDates)].filter((d) => DAY_RE.test(d) && d <= latest).sort().reverse();
  const days = known[0] === latest ? known : [latest, ...known];
  // 日历只给近一个月：再早的按工作日估
  for (let d = prevDay(days.at(-1)!); days.length < WINDOW_DAYS; d = prevDay(d)) if (!isWeekend(d)) days.push(d);
  return { today, todayTrading: facts ? facts.is_today_trading_day : null, latest, days };
}

/** 本机记住的交易日历（和复盘同一份）；今天的还没取过就取一次，没取到隔一分钟再试 */
let calendarFailedAt = 0;
async function tradingWindow(ctx: ServiceContext, signal: AbortSignal, now = new Date()): Promise<TradingWindow> {
  const { day, hm } = clockOf(now);
  let facts = cachedCalendar(ctx.dataRoot, day, hm)?.facts ?? null;
  if (!facts && now.getTime() - calendarFailedAt > 60_000) {
    facts = await fetchTodayCalendar(ctx, day, fetchEndpoint, signal).catch(() => null);
    calendarFailedAt = facts ? 0 : now.getTime();
  }
  return tradingWindowOf(facts, cachedCalendar(ctx.dataRoot, day, hm)?.tradingDates ?? [], now);
}

/**
 * 信号日 day 的下一个交易日（计划对哪天生效）：交易所官方月历有的按它；没有的、今天及以前的按交易日历（复盘同一份）；
 * 都没覆盖到（日历没取到、官方还没公布）给 null，不按工作日猜。
 */
export function forDayFrom(day: string, w: Pick<TradingWindow, "today" | "todayTrading" | "days">, official: Record<string, boolean>): string | null {
  const known = w.todayTrading === null ? null : new Set(w.days.filter((d) => d < w.today));
  if (known && w.todayTrading) known.add(w.today);
  const d = new Date(`${day}T00:00:00Z`);
  for (let i = 0; i < 40; i++) {
    d.setUTCDate(d.getUTCDate() + 1);
    const k = d.toISOString().slice(0, 10);
    if (k in official) { if (official[k]) return k; continue; }
    if (k <= w.today && known) { if (known.has(k)) return k; continue; }
    return null;
  }
  return null;
}

async function forDayOf(ctx: ServiceContext, day: string | null, signal: AbortSignal): Promise<string | null> {
  if (!day) return null;
  const w = await tradingWindow(ctx, signal).catch(() => null);
  return w ? forDayFrom(day, w, officialDays(ctx)) : null;
}

/** 下一份计划什么时候记下：生效那天收盘后 17:45；那个时刻已经过了还没有，照实说还没记下 */
export function nextPlanNote(forDay: string | null, now: { day: string; hm: string }): string | null {
  if (!forDay) return null;
  if (forDay > now.day || (forDay === now.day && now.hm < "17:45")) return `下一份计划在 ${forDay.slice(5)} 收盘后（约 17:45）记下`;
  return `${forDay.slice(5)} 收盘后的计划还没记下，记下后这里换成新的一份`;
}

// ---------------------------------------------------------------- 视图：今天

async function todayView(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal): Promise<TodayView> {
  if (query.id === INTRADAY_ID) fail("盘中版按分钟出手，没有收盘后记下的次日计划；看它的规矩", "not_found");
  const at = await locate(ctx, query.id);
  const want = query.date;
  if (want !== undefined && !DAY_RE.test(want)) fail("date 要写成 YYYY-MM-DD", "bad_query");
  const id = at.mode.id;
  const [records, book] = await Promise.all([readRecords(at.ctx, id), readBook(at.ctx, id)]);
  let days = planDays(records, book);
  // 还没有任何计划：给预演（自己的模式是定模式时已开盘算的那份；内置模式按最近收盘日算一份）
  const pre = days.length ? null : await previewFor(at, signal);
  const shown = pre?.preview ?? null;
  if (shown) days = [shown.based_on];
  if (want && !days.includes(want)) fail(`${want} 没有计划（不是交易日，或那天还没开始记）`, "not_found");
  const day = want ?? days[0] ?? null;
  const at_plan = shown && day === shown.based_on ? { plan: shown.plan, replayed: false, recorded_at: null } : day ? planAt(records, book, day) : { plan: null, replayed: false, recorded_at: null };
  const plan = at_plan.plan;
  const version = (day && records.find((r) => r.kind === "plan" && r.day === day)?.version) || latestOf(at.mode).version;
  const v = at.mode.versions.find((x) => x.version === version) ?? latestOf(at.mode);
  const wizard = v.wizard ?? null;
  const regime = day ? await regimeOf(at.ctx, day, wizard, plan, signal) : { day: null, index: null, band: null, label: null, choice: null, in_range: false, note: "还没有计划" };
  const head = headlineOf(plan, regime);
  const strategies = await strategiesOf(at.ctx, v.spec, signal);
  const trades = tradesByDay(records, book);
  const past = !!day && day !== days[0];
  const sim = day ? book?.days[day] ?? null : null;
  const simHold = new Map(arr(sim?.holdings).map((h) => [str(h.code), h]));
  const forDay = await forDayOf(at.ctx, day, signal);
  const candidates: TodayCandidate[] = arr(plan?.candidates).map((c, i) => {
    const s = strategies[num(c.strategy) ?? -1];
    const themes = Array.isArray(c.themes) ? c.themes.map(String).filter(Boolean) : [];
    const reasons = [
      shortBuyReason(str(c.strategy_name) || s?.name || "打法", str(c.rank_text)),
      ...(themes.length ? [`题材：${themes.slice(0, 3).join("、")}`] : []),
      ...(c.deferred === true ? [str(c.note) || "上次没买进，按顺延规则再试"] : []),
    ];
    return {
      order: num(c.order) ?? i + 1, code: str(c.code), name: str(c.name), reasons,
      buy_text: buyText(s?.tactic ?? null), planned_amount: num(c.planned_amount),
      facts: arr(c.facts).map((f) => ({ label: str(f.label), text: str(f.text) })).filter((f) => f.label && f.text),
      checks: arr(c.checks).map((x) => ({ text: str(x.text), reading: str(x.reading) || "缺数据" })).filter((x) => x.text),
      ...(past ? { after: afterFor(str(c.code), day!, str(c.event_date) || day!, null, trades) } : {}),
    };
  });
  const holdings: TodayHolding[] = arr(plan?.holdings).map((h) => {
    const code = str(h.code), live = simHold.get(code);
    const conds = arr(h.sell_conditions).map((x) => holdSellPlain(x, forDay));
    const pending = conds.find((x) => x.due);
    const left = num(h.days_left);
    const latest = latestSellPlain(h);
    return {
      code, name: str(h.name) || str(live?.name), buy_date: str(h.buy_date) || null, hold_days: num(h.hold_days), max_hold_days: num(h.max_hold_days),
      state: pending ? pending.text : left !== null ? (left > 0 ? `拿着，最多还拿 ${left} 天` : latest ?? "到期卖出") : "拿着",
      sell: [...conds.filter((x) => x.due), ...conds.filter((x) => !x.due), ...(latest ? [{ text: latest, price: null, due: left === 0 && !pending }] : [])],
      float_pnl: num(live?.float_pnl), float_pct: num(live?.hold_float_pct),
      ...(past ? { after: afterFor(code, day!, null, str(h.buy_date) || day!, trades) } : {}),
    };
  });
  // 仓位档位开着、却一只票都没有：每条打法各自为什么没出票（行情没满足 / 选股没选出），一条一句
  const whyNone = plan && plan.open === true && !candidates.length ? arr(plan.screening).map((x) => screeningLine(x).text) : [];
  const conf = at.store.books[id];
  const computing = !plan && !!pre?.computing;
  const empty = !plan ? (computing ? "正在算第一份计划，几秒到几十秒"
      : day ? "这天没有计划" : conf?.enabled ? (conf.error ?? conf.pending ?? "还在等第一次收盘后记账") : "这个模式还没开始记")
    : candidates.length ? null : plan.open !== true ? "这天没有符合选票条件的票" : (whyNone.length ? whyNone.join("；") : "没有股票满足选股条件");
  const isPreview = !!shown && day === shown.based_on;
  const plan_status: TodayView["plan_status"] = plan ? (isPreview ? "preview" : "ready") : computing ? "computing" : "none";
  return {
    provenance: provenanceOf(at.mode, v.version), kind: at.kind, day, for_day: plan ? forDay : null,
    next_note: plan && !isPreview && !past ? nextPlanNote(forDay, clockOf(new Date())) : null, days, replayed: at_plan.replayed && !!plan,
    recorded_at: at_plan.recorded_at, action: head?.action ?? null,
    headline: head ? `${isPreview ? `预演 · 按 ${day} 收盘算` : planTitle(forDay, day!)}：${head.text}` : (empty ?? "还没有计划"),
    plan_status, preview: isPreview, preview_note: isPreview ? previewNote(at.kind, shown!.based_on, conf?.start ?? null) : null,
    reason: {
      regime, max_holdings: num(plan?.max_holdings) ?? num(v.spec.max_holdings), per_stock: num(v.spec.max_per_stock), cap_tenths: num(plan?.cap_tenths),
      text: openReasonPlain(plan, regime),
    },
    candidates, holdings, empty_reason: empty, why_none: whyNone, past, statement: STATEMENT,
  };
}

// ---------------------------------------------------------------- 视图：战绩

/** 同期上证：可换（测试） */
export const modeViewDeps = {
  /** 上证指数日收盘（老 → 新）；取不到给原因 */
  async index(ctx: ServiceContext, signal: AbortSignal): Promise<{ name: string; closes: { day: string; close: number }[] } | { reason: string }> {
    const by = new Map<string, number>();
    const c = tryCatalog();
    if (c) c.dates.forEach((d, i) => { const v = c.benchmark.close[i]; if (typeof v === "number" && v > 0) by.set(d, v); });
    let reason = "";
    try {
      const r = await fetchEndpoint(ctx, { endpoint: "tx_kline", symbol: "sh000001", args: { count: 260 }, consistency: { mode: "prefer_cache", max_age_ms: 6 * 3_600_000 }, signal });
      for (const b of klineBars(ctx, r.envelope, r.out_dir)) by.set(b.date, b.close);
    } catch (e) { if (signal.aborted) throw e; reason = e instanceof Error ? e.message.slice(0, 60) : "没取到"; }
    if (!by.size) return { reason: `上证指数没取到${reason ? `：${reason}` : ""}` };
    return { name: c?.benchmark.name || "上证指数", closes: [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, close]) => ({ day, close })) };
  },
};

function entryText(r: ModeRecord): string {
  if (r.kind === "plan") {
    const h = headlineOf(isObj(r.body.plan) ? r.body.plan : null, null);
    return `${r.day} 收盘后记下下一个交易日的计划：${h?.text ?? "—"}${r.body.late === true ? "（开盘后才记下，不算按时）" : ""}${r.body.imported === true ? "（从以前的账本导入）" : ""}`;
  }
  if (r.kind === "fill") {
    const b = arr(r.body.buys).length, s = arr(r.body.sells).length;
    return `${r.day} 收盘：买进 ${b} 只，卖出 ${s} 只，资金 ${num(r.body.equity) ?? "—"} 元`;
  }
  return `${r.day} 更正第 ${String(r.body.ref)} 条：${str(r.body.reason)}`;
}

/** 逐笔：只按实跑记录里的成交配对（开始记之前按规则倒推的不算战绩）；买的理由查那天记下的计划 */
function tradeRows(records: ModeRecord[], book: BookFile | null): TradeRow[] {
  const trades = tradesByDay(records, null);
  const plans = new Map<string, Json>();
  for (const r of records) if (r.kind === "plan" && isObj(r.body.plan)) plans.set(r.day, r.body.plan);
  for (const [d, s] of Object.entries(book?.days ?? {})) if (!plans.has(d) && isObj(s.plan)) plans.set(d, s.plan);
  const open: TradeRow[] = [], rows: TradeRow[] = [];
  for (const day of [...trades.keys()].sort()) {
    const t = trades.get(day)!;
    for (const s of t.sells) {
      const i = open.findIndex((o) => o.code === s.code && (!s.buy_date || o.buy_date === s.buy_date));
      const row = i >= 0 ? open.splice(i, 1)[0]! : { buy_date: str(s.buy_date), code: str(s.code), name: str(s.name), buy_price: null, sell_date: null, sell_price: null, return_pct: null, pnl: null, why_bought: str(s.strategy_name), why_sold: null };
      rows.push({ ...row, sell_date: day, sell_price: num(s.price), return_pct: num(s.return_pct), pnl: num(s.pnl), why_sold: str(s.reason) || "按规矩卖" });
    }
    for (const b of t.buys) {
      const c = arr(plans.get(str(b.event_date))?.candidates).find((x) => x.code === b.code);
      const why = c ? shortBuyReason(str(c.strategy_name), str(c.rank_text)) : shortBuyReasonText(str(b.strategy_name));
      open.push({ buy_date: day, code: str(b.code), name: str(b.name), buy_price: num(b.price), sell_date: null, sell_price: null, return_pct: null, pnl: null, why_bought: why, why_sold: null });
    }
  }
  return [...rows, ...open].sort((a, b) => b.buy_date.localeCompare(a.buy_date));
}

async function backtestOf(at: Located): Promise<RecordView["backtest"]> {
  if (at.example) {
    const c = tryCatalog();
    const sc = c?.showcase.find((s) => s.id === at.example!.example.key && s.version === latestOf(at.mode).version) ?? c?.showcase.find((s) => s.id === at.example!.example.key);
    if (sc) {
      const st = sc.stats;
      const first = str(st.first), last = str(st.last);
      return { source: "catalog", range: first && last ? { start: first, end: last } : c ? { start: c.panel.first, end: c.panel.last } : null,
        return_pct: num(st.total_pct), max_drawdown_pct: num(st.max_dd_pct), trades: num(st.trades), win_rate: num(st.win_rate), note: null };
    }
  }
  const runs: ModeRunSummary[] = (at.store.runs[at.mode.id] ?? []).filter((r) => r.status === "done");
  const last = runs.at(-1);
  if (!last) return { source: "run", range: null, return_pct: null, max_drawdown_pct: null, trades: null, win_rate: null, note: tryCatalog() ? "还没回测过" : "打法数据还没准备好，也还没回测过" };
  const st = isObj(last.stats) ? last.stats : {};
  return { source: "run", range: last.range, return_pct: last.capital?.total_return_pct ?? null, max_drawdown_pct: last.capital?.max_drawdown_pct ?? null,
    trades: num(st.trades) ?? num(st.n), win_rate: num(st.win_rate), note: null };
}

/** 一段净值（相对开始那天的倍数，下标 lo..hi）的累计收益和最大回撤（%）；base 是这段开始前的净值 */
function spanStats(eq: number[], lo: number, hi: number, base: number): { ret: number | null; dd: number | null } {
  if (!(base > 0) || hi < lo) return { ret: null, dd: null };
  let peak = base, dd = 0;
  for (let i = lo; i <= hi; i++) { peak = Math.max(peak, eq[i]!); dd = Math.max(dd, (peak - eq[i]!) / peak * 100); }
  return { ret: round((eq[hi]! / base - 1) * 100), dd: round(dd) };
}
const winRate = (rows: TradeTuple[]): number | null => {
  const closed = rows.filter((r) => r[6] !== null);
  return closed.length ? round(closed.filter((r) => (r[6] as number) > 0).length / closed.length * 100, 1) : null;
};
const asTuple = (v: unknown): TradeTuple | null => {
  if (!Array.isArray(v) || v.length !== 9 || typeof v[0] !== "string" || typeof v[1] !== "string") return null;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const t = (x: unknown) => (typeof x === "string" && x ? x : null);
  return [v[0], v[1], str(v[2]), n(v[3]), t(v[4]), n(v[5]), n(v[6]), str(v[7]), t(v[8])];
};

/** 正式回测的区间和估算（打法目录整段）比：起止都一样才算同一段 */
function rangeVsEstimate(range: { start: string; end: string }): { same_as_estimate: boolean | null; range_note: string | null } {
  const c = tryCatalog();
  const start = c?.dates[0], end = c?.dates.at(-1);
  if (!start || !end) return { same_as_estimate: null, range_note: null };
  if (range.start === start && range.end === end) return { same_as_estimate: true, range_note: null };
  return { same_as_estimate: false,
    range_note: `正式回测用的是本机面板现有的 ${range.start} 至 ${range.end}；定模式时右侧的估算用的是 ${start} 起的更长历史，两段时间不同，数字不能直接比` };
}

/** 历史回测：内置模式读打法目录，我的模式读最近一次跑完的回测 */
async function historyOf(at: Located, signal: AbortSignal): Promise<{ history: HistoryView | null; note: string | null }> {
  if (at.example) {
    const c = tryCatalog();
    if (!c) return { history: null, note: "打法数据还没准备好" };
    const version = latestOf(at.mode).version;
    const sc = c.showcase.find((x) => x.id === at.example!.example.key);
    if (!sc) return { history: null, note: "这个内置模式还没有长历史回测" };
    if (sc.version !== version) return { history: null, note: `长历史回测是 v${sc.version} 的，现在是 v${version}，下次更新打法数据后再看` };
    const st = sc.stats;
    const curve = sc.curve.map((v, i) => ({ day: c.dates[i] ?? "", return_pct: typeof v === "number" ? round((v - 1) * 100) : 0 })).filter((p) => p.day);
    const by_year: HistoryYear[] = sc.by_year.map((y) => ({
      year: str(y.year), start: str(y.first), end: str(y.last), return_pct: num(y.total_pct), max_drawdown_pct: num(y.max_dd_pct),
      trades: num(y.trades) ?? 0, win_rate: num(y.win_rate), index_pct: num(y.benchmark_pct),
    }));
    return { note: null, history: {
      source: "catalog", version, range: { start: str(st.first) || c.panel.first, end: str(st.last) || c.panel.last },
      return_pct: num(st.total_pct), max_drawdown_pct: num(st.max_dd_pct), trading_days: c.dates.length,
      trades: num(st.trades) ?? 0, win_rate: num(st.win_rate), index_pct: num(st.benchmark_pct), by_year, curve,
      trade_rows: [], trades_file: sc.trades_file ?? null, trades_count: sc.trades_count ?? 0, run_id: null, statement: STATEMENT,
      same_as_estimate: true, range_note: null,
    } };
  }
  const id = at.mode.id;
  const done = (at.store.runs[id] ?? []).filter((r) => r.status === "done");
  const last = done.at(-1);
  if (!last) {
    const running = (at.store.runs[id] ?? []).some((r) => r.status === "running");
    return { history: null, note: running ? "回测正在跑，跑完就能看" : "还没回测过" };
  }
  const got = await modeRunReport(at.ctx, id, last.run_id);
  const report = got?.report;
  if (!report || !Array.isArray(report.curve) || !last.range) return { history: null, note: "这次回测的报告读不到了，重新回测一次" };
  if (!Array.isArray(report.trade_rows)) return { history: null, note: "这次回测是旧版程序算的，没有逐笔，重新回测一次" };
  const points = (report.curve as unknown[]).filter(isObj).map((p) => ({ day: str(p.date), equity: num(p.equity) ?? NaN })).filter((p) => p.day && Number.isFinite(p.equity));
  const initial = last.capital?.initial ?? null;
  if (!points.length || !initial) return { history: null, note: "这次回测没有资金曲线，重新回测一次" };
  const eq = points.map((p) => p.equity / initial);
  // 「当时因为什么买」缩成「打法 · 当天成交额第 1」
  const rows = (report.trade_rows as unknown[]).map(asTuple).filter((r): r is TradeTuple => r !== null).map((r): TradeTuple => { r[7] = shortBuyReasonText(r[7]); return r; });
  const idx = await modeViewDeps.index(at.ctx, signal);
  // 上证收盘：现取的为准，取不到或不够早的日子用打法目录里存的（页面画同期上证线用的也是它）
  const closeOn = new Map<string, number>();
  const cat = tryCatalog();
  if (cat) {
    cat.dates.forEach((d, i) => { const v = cat.benchmark.close[i]; if (typeof v === "number" && v > 0) closeOn.set(d, v); });
    const first = cat.dates[0], prev = (cat.benchmark as { prev_close?: number }).prev_close;
    if (first && typeof prev === "number" && prev > 0) closeOn.set(prevWeekday(first), prev);
  }
  if (!("reason" in idx)) for (const x of idx.closes) closeOn.set(x.day, x.close);
  const closes = [...closeOn.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, close]) => ({ day, close }));
  /** 上证从 day 前一个交易日收盘算到 end 收盘（和打法目录同一口径）；更早的收盘没有时从 day 当天收盘算起 */
  const indexPct = (day: string, end: string): number | null => {
    const before = [...closes].reverse().find((x) => x.day < day)?.close ?? closeOn.get(day);
    const e = closeOn.get(end) ?? [...closes].reverse().find((x) => x.day <= end && x.day >= day)?.close;
    return before && e ? round((e / before - 1) * 100) : null;
  };
  const years: HistoryYear[] = [];
  for (let lo = 0; lo < points.length;) {
    const y = points[lo]!.day.slice(0, 4);
    let hi = lo;
    while (hi + 1 < points.length && points[hi + 1]!.day.startsWith(y)) hi++;
    const span = spanStats(eq, lo, hi, lo > 0 ? eq[lo - 1]! : 1);
    const inYear = rows.filter((r) => r[0].startsWith(y));
    years.push({ year: y, start: points[lo]!.day, end: points[hi]!.day, return_pct: span.ret, max_drawdown_pct: span.dd,
      trades: inYear.length, win_rate: winRate(inYear), index_pct: indexPct(points[lo]!.day, points[hi]!.day) });
    lo = hi + 1;
  }
  const whole = spanStats(eq, 0, points.length - 1, 1);
  return { note: "reason" in idx && !closes.length ? `同期上证没取到：${idx.reason}` : null, history: {
    source: "run", version: last.mode_version, range: last.range,
    return_pct: last.capital?.total_return_pct ?? whole.ret, max_drawdown_pct: last.capital?.max_drawdown_pct ?? whole.dd,
    trading_days: last.trading_days ?? points.length, trades: rows.length, win_rate: winRate(rows),
    index_pct: indexPct(points[0]!.day, points.at(-1)!.day), by_year: years,
    curve: points.map((p, i) => ({ day: p.day, return_pct: round((eq[i]! - 1) * 100) })),
    trade_rows: rows, trades_file: null, trades_count: rows.length, run_id: last.run_id, statement: STATEMENT,
    ...rangeVsEstimate(last.range),
  } };
}

const PAGE = 50;
async function recordView(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal): Promise<RecordView> {
  if (query.id === INTRADAY_ID) fail("盘中版没有收盘后的实跑记录；看它的规矩", "not_found");
  const at = await locate(ctx, query.id);
  const page = query.page === undefined ? 1 : Number(query.page);
  if (!Number.isInteger(page) || page < 1 || page > 10_000) fail("page 要是正整数", "bad_query");
  // 内置模式以前某一版：读那一版原编号下的记录（只读，不再往后记）
  const id = at.prior?.id ?? at.mode.id;
  const [records, book] = await Promise.all([readRecords(at.ctx, id), readBook(at.ctx, id)]);
  const conf = at.store.books[id];
  const summary = summarize(records, conf);
  const series = equitySeries(records);
  const idx = series.length ? await modeViewDeps.index(at.ctx, signal) : { reason: "还没有实跑记录" };
  const closes = "reason" in idx ? new Map<string, number>() : new Map(idx.closes.map((x) => [x.day, x.close]));
  const base = series.length ? (closes.get(series[0]!.day) ?? null) : null;
  const capital = runBase(series, conf?.capital);
  const curve: EquityPoint[] = series.map((p) => {
    const c = closes.get(p.day);
    return { day: p.day, equity: p.equity, return_pct: capital ? round((p.equity / capital - 1) * 100) : 0, index_pct: base && c ? round((c / base - 1) * 100) : null };
  });
  const lastIdx = [...curve].reverse().find((p) => p.index_pct !== null)?.index_pct ?? null;
  const newest = [...records].reverse();
  const pages = Math.max(1, Math.ceil(newest.length / PAGE));
  const entries: RecordEntry[] = newest.slice((page - 1) * PAGE, page * PAGE).map((r) => ({
    seq: r.seq, kind: r.kind, day: r.day, version: r.version, at: r.at, text: entryText(r), hash: r.hash, prev: r.prev,
    ...(r.kind === "plan" && r.body.late === true ? { late: true } : {}), ...(r.kind === "correction" ? { ref: Number(r.body.ref) } : {}),
  }));
  const provenance = at.prior ? { ...provenanceOf(at.mode), mode_id: at.prior.id, version: at.prior.version } : provenanceOf(at.mode);
  const history = at.prior ? { history: null, note: `这是 v${at.prior.version} 的实跑记录；历史回测看最新一版` } : await historyOf(at, signal);
  const versions = at.example
    ? [...(at.example.example.prior_ids ?? []).map((pid, i) => ({ version: i + 1, id: pid, current: false })), { version: latestOf(at.mode).version, id: at.mode.id, current: true }]
    : [];
  return {
    provenance, kind: at.kind, summary, curve,
    benchmark: { name: "reason" in idx ? "上证指数" : idx.name, return_pct: lastIdx, note: "reason" in idx ? idx.reason : base === null && series.length ? "开始那天的上证收盘没取到" : null },
    entries, entries_total: records.length, page, pages, chain: verifyChain(records),
    backtest: await backtestOf(at), trades: tradeRows(records, book),
    history: history.history, history_note: history.note, versions, statement: STATEMENT,
  };
}

// ---------------------------------------------------------------- 视图：规矩

const intradayProvenance = (): Provenance => ({ mode_id: INTRADAY_ID, name: "乌江望月 · 盘中版", version: 1, statement: STATEMENT, computed_by: NO_AI });

async function rulesView(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal): Promise<RulesView> {
  if (query.id === INTRADAY_ID) {
    const mine = await intradaySettingsOf(ctx).catch(() => null);
    const s = { ...INTRADAY_DEFAULTS, ...(mine ?? {}) } as IntradaySettingsLike;
    const r = intradayRules(s);
    return { provenance: intradayProvenance(), kind: "intraday", rules: r.rules, groups: r.groups, statement: STATEMENT };
  }
  const at = await locate(ctx, query.id);
  const v = latestOf(at.mode);
  const strategies = await strategiesOf(at.ctx, v.spec, signal);
  const catalog = tryCatalog();
  const archetypes = catalog?.archetypes ?? [];
  const capital = at.example?.example.settings.capital ?? at.store.books[at.mode.id]?.capital ?? 200_000;
  return { provenance: provenanceOf(at.mode), kind: at.kind, rules: modeRules({ spec: v.spec, strategies, wizard: v.wizard ?? null, archetypes, capital, filters: catalog?.filters ?? [] }), groups: [], statement: STATEMENT };
}

// ---------------------------------------------------------------- 视图：首屏

async function entryOf(kind: ModeKind, m: StoredMode | ExampleMode, store: ModeStore, site: ServiceContext, signal: AbortSignal): Promise<HomeEntry> {
  const [records, book] = await Promise.all([readRecords(site, m.id).catch(() => [] as ModeRecord[]), readBook(site, m.id).catch(() => null)]);
  const conf = store.books[m.id];
  let day = planDays(records, book)[0] ?? null;
  let plan = day ? planAt(records, book, day).plan : null;
  let preview = false, computing = false;
  if (!day) {
    const pre = await previewFor({ kind, mode: m, ctx: site, store, example: "example" in m ? m : null, prior: null }, signal);
    computing = pre.computing;
    if (pre.preview) { day = pre.preview.based_on; plan = pre.preview.plan; preview = true; }
  }
  const v = latestOf(m);
  // 结论只写短的（「休息（行情中性）」「可以出手，3 只符合」）；为什么放 today_note
  const regime = plan && day ? await regimeOf(site, day, v.wizard ?? null, plan, signal) : null;
  const head = headlineOf(plan, regime);
  const forDay = head && day ? await forDayOf(site, day, signal) : null;
  return {
    id: m.id, kind, name: v.name, version: v.version, description: "example" in m ? m.example.description : null,
    today: head && day ? { day, for_day: forDay, ...head, preview } : null,
    today_note: head ? (openReasonPlain(plan, regime) || null) : computing && !plan ? "正在算第一份计划" : conf?.enabled ? (conf.error ?? conf.pending ?? "还在等第一次收盘后记账") : "还没开始记",
    record: conf || records.length ? summarize(records, conf) : null,
  };
}

async function homeView(ctx: ServiceContext, _query: Record<string, string>, signal: AbortSignal): Promise<HomeView> {
  const store = await readModes(ctx);
  const showcase = await Promise.all(examples.map((m) => entryOf("showcase", m, store, ctx, signal)));
  showcase.push({ id: INTRADAY_ID, kind: "intraday", name: "乌江望月 · 盘中版", version: 1, description: "盘中按分钟出手的四组打法：容量补涨、底仓试探、强股回流、早盘接力",
    today: null, today_note: "盘中版按分钟出手，没有收盘后记下的次日计划", record: null });
  const mine = await Promise.all(store.modes.map((m) => entryOf("mine", m, store, ctx, signal)));
  // 打法数据还没放进来时首屏照常
  const archetypes = await archetypeRules(ctx, tryCatalog()?.archetypes ?? [], signal).catch(() => []);
  return { mine, showcase, archetypes, statement: STATEMENT };
}

// ---------------------------------------------------------------- 三步向导

const CHOICES: RegimeChoice[] = ["off", "light", "normal"];
const NAME_MAX = 24;

/** 校验向导的输入（打法编号要在打法数据里） */
export function checkWizard(body: Json, archetypes: readonly CatalogArchetype[], filters: readonly CatalogFilter[] = []): WizardInput {
  const keys = body.archetypes;
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 3 || new Set(keys).size !== keys.length) fail("打法要选 1 到 3 个，不能重复");
  for (const k of keys as unknown[]) if (typeof k !== "string" || !archetypes.some((a) => a.key === k)) fail("选的打法不在打法列表里");
  const regimes = body.regimes;
  if (!Array.isArray(regimes) || regimes.length !== 5 || regimes.some((r) => !CHOICES.includes(r as RegimeChoice))) fail("五档行情各要选不做、轻仓或正常");
  // 五档都选「不做」也允许存（模式照规矩一直休息，估算照实）
  const int = (v: unknown, lo: number, hi: number, label: string) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? v as number : fail(`${label}要是 ${lo} 到 ${hi} 的整数`));
  const max_holdings = int(body.max_holdings, 1, 5, "最多同时拿几只");
  const per = body.per_stock;
  if (typeof per !== "number" || !Number.isFinite(per) || per < 0.5 || per > 10 || Math.round(per * 2) !== per * 2) fail("每只最多几成要是 0.5 到 10，按半成一档");
  const stop = body.stop_loss;
  if (stop !== null && stop !== undefined && (typeof stop !== "number" || !Number.isFinite(stop) || stop < 1 || stop > 30)) fail("亏多少卖要是 1% 到 30%，不设就留空");
  const max_hold = int(body.max_hold, 1, 20, "最多拿几天");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || [...name].length > NAME_MAX) fail(`名字 1 到 ${NAME_MAX} 个字`);
  const picked = checkFilters(body.filters, filters);
  return { name, archetypes: keys as string[], regimes: regimes as RegimeChoice[], max_holdings, per_stock: per as number, stop_loss: typeof stop === "number" ? stop : null, max_hold,
    ...(picked ? { filters: picked } : {}) };
}

const FILTER_KEYS = ["cap", "pos", "turnover"] as const;
/** 「再挑一挑」：每组是 filters[].options 的下标，0 = 不限；全是不限（或没给）返回 null */
function checkFilters(raw: unknown, filters: readonly CatalogFilter[]): WizardOptions["filters"] | null {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw) || Object.keys(raw).some((k) => !(FILTER_KEYS as readonly string[]).includes(k))) fail("再挑一挑只有盘子大小、位置、换手三组");
  const out: NonNullable<WizardOptions["filters"]> = {};
  for (const k of FILTER_KEYS) {
    const v = (raw as Json)[k];
    if (v === undefined || v === 0) continue;
    const group = filters.find((f) => f.key === k);
    if (!group) fail("这一组筛选在打法数据里没有");
    if (!Number.isInteger(v) || (v as number) < 0 || (v as number) >= group!.options.length) fail(`「${group!.label}」选的不在选项里`);
    out[k] = v as number;
  }
  return Object.keys(out).length ? out : null;
}

/** 选中的筛选项的引擎条件（照 modeCatalog.json 原样） */
export function filterConditions(picked: WizardOptions["filters"] | undefined, filters: readonly CatalogFilter[]): unknown[] {
  if (!picked) return [];
  return FILTER_KEYS.flatMap((k) => {
    const i = picked[k];
    return i ? (filters.find((f) => f.key === k)?.options[i]?.conditions ?? []) : [];
  });
}

/** 照向导选项改一份战法规则：亏多少卖换掉 / 加上止损，最多拿几天换掉持有档 */
export function tunedTactic(base: Json, w: WizardOptions, label: string, extra: readonly unknown[] = []): Json {
  const t: Json = structuredClone(base);
  t.name = label;
  if (extra.length) {
    // 「再挑一挑」的条件追加到个股条件里（个股条件是「全部满足」才能直接追加；内置打法都是）
    const stock = isObj(t.stock) ? t.stock : { mode: "all", items: [] };
    if (stock.mode !== "all" && arr(stock.items).length) fail(`「${label}」的个股条件是任一满足，不能再追加筛选`);
    t.stock = { ...stock, mode: "all", items: [...arr(stock.items), ...structuredClone(extra as Json[])] };
  }
  if (w.stop_loss !== null) t.exits = [{ type: "stop_loss", pct: w.stop_loss }, ...arr(t.exits).filter((e) => e.type !== "stop_loss")];
  t.hold_days = [w.max_hold];
  t.default_hold = w.max_hold;
  return t;
}

/** 向导选项 → 模式定义：五档行情各一档仓位（不做 0 成、轻仓减半、正常 = 只数 × 每只，最多 10 成），算不出行情时休息 */
export function wizardSpec(w: WizardInput, refs: { kind: "tactic"; id: string; version: number }[]): ModeSpec {
  const full = Math.min(10, w.max_holdings * w.per_stock);
  const weight = (c: RegimeChoice) => (c === "normal" ? full : c === "light" ? Math.round(full / 2 * 10) / 10 : 0);
  const tiers = REGIME_BOUNDS.map(([lo, hi], i) => ({
    weight: weight(w.regimes[i]!),
    conditions: hi === null ? [{ ind: "emotion_index", op: ">=", value: lo! }] : [{ ind: "emotion_index", op: "<", value: hi }],
  }));
  return {
    name: w.name,
    strategies: refs.map((ref) => ({ ref, enabled: true, pick_cap: "auto", lot: w.per_stock, gate: { mode: "always", items: [] }, reserve: 0 })),
    tiers, default_tier: 0, max_holdings: w.max_holdings, max_per_stock: w.per_stock, max_per_theme: null, pick_cap: 10,
    take_order: refs.length > 1 ? "round_robin" : "by_order", risk: [], max_turnover_pct: null,
  };
}

const prevWeekday = (day: string): string => {
  const d = new Date(`${day}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() - 1); while (isWeekend(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
};
const nextWeekday = (day: string): string => {
  const d = new Date(`${day}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1); while (isWeekend(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
};

/** 定下模式那一刻，第一份计划怎么来 */
export interface FirstPlanTiming {
  /** 开始记账日：第一条实跑记录是这天收盘后的计划 */
  start: string;
  /** true = 面板最近收盘日 d 的下一个交易日还没开盘（09:15 前）：当场算 d 的计划，就是正式的第一条记录 */
  live: boolean;
  /** 已经开盘了：当场按这天收盘算一份预演（不进实跑记录）；null = 不算预演 */
  preview_of: string | null;
}

/**
 * d = 面板里最近一个已定稿的收盘日（没有面板是 null）。按北京时间和交易日历判断 d 的下一个交易日开没开盘：
 * 日历里 d 之后、今天之前有交易日，或今天是交易日且已过 09:15，就是开过了。
 * - 没开：从 d 起记，d 的计划当场算出来就是第一条实跑记录（周五收盘后、周末、周一 09:15 前定的，当场就有周一的计划）。
 * - 开了：从 d 之后第一个交易日起记（它收盘后的 17:45 记第一条），d 的计划只作预演。
 * - 没有面板：下一趟 17:45 所在的交易日（今天是交易日且还没到 17:45 就是今天）。
 */
export function firstPlanTiming(d: string | null, w: Pick<TradingWindow, "today" | "todayTrading" | "days">, hm: string): FirstPlanTiming {
  const todayTrading = w.todayTrading ?? !isWeekend(w.today);
  const trading = new Set(w.days.filter((x) => x < w.today));
  if (todayTrading) trading.add(w.today);
  // 下一趟 17:45 记账所在的交易日：今天开市且还没到 17:45 就是今天，否则下一个交易日
  const next = todayTrading && hm < "17:45" ? w.today : nextWeekday(w.today);
  if (!d) return { start: next, live: false, preview_of: null };
  const after = [...trading].filter((x) => x > d).sort();
  const opened = after.some((t) => t < w.today || hm >= "09:15");
  if (!opened) return { start: d, live: true, preview_of: null };
  // 开过盘了：虚拟账户从第一条按时记下的计划那天起，中间已经过去的日子不补（补的只能是事后回放）
  return { start: next, live: false, preview_of: d };
}

async function firstPlanNow(ctx: ServiceContext, signal: AbortSignal): Promise<FirstPlanTiming> {
  const [d, w] = await Promise.all([panelLastDay(ctx, signal).catch(() => null), tradingWindow(ctx, signal)]);
  return firstPlanTiming(d, w, clockOf(new Date()).hm);
}

/** 向导建的模式的虚拟账户：20 万、佣金万 2.5、滑点 0.1% */
const WIZARD_MONEY = { capital: 200_000, commission_bps: 2.5, slippage_pct: 0.1 };
/** 保存后那次回测：running = 已经开始跑（run_id）；skipped = 没起来（名额满、正有回测在跑……），原因在 note，保存照样成功 */
export type WizardBacktest = { status: "running"; run_id: string } | { status: "skipped"; note: string };
async function wizardSave(ctx: ServiceContext, body: Json, signal: AbortSignal, origin: string): Promise<{ ok: true; id: string; version: number; start: string; record_note: string | null; first_plan: FirstPlanState; backtest: WizardBacktest } | { ok: false; errors: { path: string; message: string }[] }> {
  const catalog = loadCatalog();
  const w = checkWizard(body, catalog.archetypes, catalog.filters ?? []);
  const extra = filterConditions(w.filters, catalog.filters ?? []);
  const id = body.id === undefined || body.id === null ? null : modeId(body.id);
  const store = await readModes(ctx);
  const existing = id ? store.modes.find((m) => m.id === id) : undefined;
  if (id && !existing) fail("这个模式已经不在了，刷新后再试", "not_found");
  const base_version = existing ? latestOf(existing).version : 0;
  if (existing && body.base_version !== base_version) fail("模式已经有更新的版本，刷新后再改", "tactic_conflict");
  const presets = await loadPresets(ctx, signal);
  if ("error" in presets) return fail(`打法规则没读到：${presets.error}`, "tactics_unavailable");
  const reuse = existing ? latestOf(existing).wizard?.tactic_ids ?? {} : {};
  // 每个打法一条自己的战法：照向导改止损和持有天数，校验通过才存
  const checked: { key: string; tactic: Version; reuse: string | null }[] = [];
  for (const key of w.archetypes) {
    const arch = catalog.archetypes.find((a) => a.key === key)!;
    const preset = presets.presets.find((p) => p.id === arch.tactic);
    if (!preset) fail(`打法「${arch.label}」的规则不在了`, "tactics_unavailable");
    const r = await validate(ctx, tunedTactic(preset!.tactic as Json, w, `${w.name}·${arch.label}`, extra), signal);
    if (!r.ok) return { ok: false, errors: r.errors.map((e) => ({ path: `archetypes.${key}.${e.path}`, message: e.message })) };
    checked.push({ key, tactic: { version: 0, created_at: "", ...r.value }, reuse: reuse[key] ?? null });
  }
  const now = new Date().toISOString();
  const ids = await mutateTactics(ctx, (s) => {
    const out: Record<string, { id: string; version: number }> = {};
    for (const c of checked) {
      const have = c.reuse ? s.tactics.find((t) => t.id === c.reuse) : undefined;
      if (have) {
        const version = (have.versions.at(-1)?.version ?? 0) + 1;
        have.versions.push({ ...c.tactic, version, created_at: now });
        out[c.key] = { id: have.id, version };
        continue;
      }
      if (s.tactics.length >= MAX_TACTICS) fail(`我的战法最多 ${MAX_TACTICS} 条，先删掉不用的`);
      const arch = catalog.archetypes.find((a) => a.key === c.key)!;
      const made: StoredTactic = { id: crypto.randomUUID(), enabled: true, from_preset: arch.tactic, versions: [{ ...c.tactic, version: 1, created_at: now }] };
      s.tactics.push(made);
      out[c.key] = { id: made.id, version: 1 };
    }
    return out;
  });
  const refs = w.archetypes.map((k) => ({ kind: "tactic" as const, ...ids[k]! }));
  const options: WizardOptions = { archetypes: w.archetypes, regimes: w.regimes, max_holdings: w.max_holdings, per_stock: w.per_stock, stop_loss: w.stop_loss, max_hold: w.max_hold,
    ...(w.filters ? { filters: w.filters } : {}),
    tactic_ids: Object.fromEntries(w.archetypes.map((k) => [k, ids[k]!.id])) };
  const saved = await saveModeSpec(ctx, { id, base_version, mode: wizardSpec(w, refs) }, signal, { wizard: options, origin: existing?.origin ?? origin });
  if (!saved.ok) return saved;
  // 新建的从下一个交易日起记；改规矩的接着原来的设置（saveModeSpec 已经让在记的账本从头重算）
  const recording = existing ? store.books[saved.id] : undefined;
  const first = recording?.enabled ? null : await firstPlanNow(ctx, signal);
  const start = recording?.enabled ? recording.start : first!.start;
  const record_note = first ? await startRecording(ctx, saved.id, first, WIZARD_MONEY) : null;
  // 存好就跑一次回测（和账本同样的资金与费率；区间和向导估算一样是打法数据的整段），战绩页的「历史回测」用它
  const money = store.books[saved.id]?.enabled ? store.books[saved.id]! : WIZARD_MONEY;
  const backtest = await startDefaultModeRun(ctx, saved.id, { capital: money.capital, commission_bps: money.commission_bps, slippage_pct: money.slippage_pct }, await backtestRange(ctx, catalog, signal));
  return { ok: true, id: saved.id, version: saved.version, start, record_note, first_plan: firstPlanOf(first, record_note), backtest };
}

/** 保存后那次回测的区间：和向导右侧估算同一段（打法数据的整段区间）；没有打法数据时按默认的近 12 个月 */
/**
 * 定下来时那次回测的区间：打法目录整段和面板现有区间的交集。目录可能比本机的面板长（随包发布的长历史），
 * 这时按面板现有的那段跑，不报错；页面上的区间说明见 HistoryView.range_note。
 */
async function backtestRange(ctx: ServiceContext, catalog: { dates: string[] } | null, signal: AbortSignal): Promise<{ start: string; end: string } | undefined> {
  const whole = catalogRange(catalog);
  if (!whole) return undefined;
  const panel = await panelSpan(ctx, signal).catch(() => null);
  if (!panel) return whole;
  // 日期是字符串，取两段的交集：开始取晚的、结束取早的
  const start = [whole.start, panel.first].sort()[1]!;
  const end = [whole.end, panel.last].sort()[0]!;
  return start <= end ? { start, end } : undefined;
}

function catalogRange(catalog: { dates: string[] } | null): { start: string; end: string } | undefined {
  const start = catalog?.dates[0], end = catalog?.dates.at(-1);
  return start && end ? { start, end } : undefined;
}

/** 保存后告诉页面：第一份计划在算（页面轮询 mode_today 的 plan_status），还是要等到哪天收盘后 */
export type FirstPlanState = { state: "computing"; based_on: string; preview: boolean; note: string } | { state: "waiting"; note: string } | null;
function firstPlanOf(first: FirstPlanTiming | null, recordNote: string | null): FirstPlanState {
  if (!first || recordNote) return null;
  if (first.live) return { state: "computing", based_on: first.start, preview: false, note: `正在按 ${first.start} 收盘算第一份计划，这就是第一条实跑记录` };
  if (first.preview_of) return { state: "computing", based_on: first.preview_of, preview: true, note: `正在按 ${first.preview_of} 收盘算一份预演；${firstRecordNote(first.start)}` };
  return { state: "waiting", note: firstRecordNote(first.start) };
}

/** 存好的模式开始记实跑：从 start 收盘后起（本机可以同时记多个）。返回没开始记的原因；开始记了是 null */
async function startRecording(ctx: ServiceContext, id: string, first: FirstPlanTiming, money: { capital: number; commission_bps: number; slippage_pct: number }): Promise<string | null> {
  const start = first.start;
  const computing = first.live || !!first.preview_of;
  const note = await mutateModes(ctx, (s): string | null => {
    s.books[id] = {
      enabled: true, start, ...money, enabled_at: new Date().toISOString(),
      mode_version: null, as_of: null, days: null, equity: null, day_pnl: null, total_pnl: null, total_pnl_pct: null, position_pct: null, holdings: null,
      updated_at: null, error: null, pending: first.live ? null : firstRecordNote(start), notes: [], reset: null,
      first_plan: computing ? { state: "computing", since: new Date().toISOString() } : null, preview: null,
    };
    return null;
  });
  if (note) return note;
  // 当场就算：没开盘的是正式第一条（账本从 d 起记），开过盘的只算预演
  if (first.live) startBookAdvance(ctx, id, false);
  else if (first.preview_of) startPreview(ctx, id, first.preview_of);
  return null;
}

function regimeRows() { return REGIME_LABELS.map((label, i) => { const [lo, hi] = REGIME_BOUNDS[i]!; return { label, rule: lo === null ? `情绪指数 < ${hi}` : hi === null ? `情绪指数 ≥ ${lo}` : `情绪指数 ${lo}–${hi}` }; }); }

/** 每个打法自己最多拿几天（预设战法的 default_hold） */
async function archetypeTactics(ctx: ServiceContext, archetypes: readonly CatalogArchetype[], signal?: AbortSignal): Promise<Map<string, Json>> {
  const presets = await loadPresets(ctx, signal).catch(() => ({ error: "没读到" }));
  const out = new Map<string, Json>();
  if ("error" in presets) return out;
  for (const a of archetypes) {
    const t = presets.presets.find((p) => p.id === a.tactic)?.tactic as Json | undefined;
    if (t) out.set(a.key, t);
  }
  return out;
}
async function archetypeHolds(ctx: ServiceContext, archetypes: readonly CatalogArchetype[], signal?: AbortSignal): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const [k, t] of await archetypeTactics(ctx, archetypes, signal)) { const hold = num(t.default_hold); if (hold) out.set(k, hold); }
  return out;
}
/** 几个打法一起用时「最多拿几天」的默认：取其中最长的（短的那条有自己的卖法先到） */
const holdFor = (keys: readonly string[], holds: Map<string, number>): number => Math.min(20, Math.max(1, ...keys.map((k) => holds.get(k) ?? 3)));

/** 每个打法自己最多拿几天、原来的卖法逐条（首屏和向导共用这一段） */
async function archetypeRules(ctx: ServiceContext, archetypes: readonly CatalogArchetype[], signal?: AbortSignal): Promise<ArchetypeRule[]> {
  const tactics = await archetypeTactics(ctx, archetypes, signal);
  return archetypes.map((a) => {
    const t = tactics.get(a.key);
    return { key: a.key, hold_days: t ? num(t.default_hold) || null : null, sell: t ? sellPlain({ ...t, default_hold: null, hold_days: null }) : [] };
  });
}

async function wizardLoad(ctx: ServiceContext, body: Json): Promise<WizardLoad> {
  const catalog = loadCatalog();
  const rules = new Map((await archetypeRules(ctx, catalog.archetypes)).map((r) => [r.key, r]));
  const holds = new Map([...rules.values()].flatMap((r) => (r.hold_days ? [[r.key, r.hold_days] as const] : [])));
  const archetypes = catalog.archetypes.map((a) => ({ key: a.key, label: a.label, blurb: a.blurb, rule: a.rule, suggested: a.suggested.regimes,
    hold_days: rules.get(a.key)?.hold_days ?? null, sell: rules.get(a.key)?.sell ?? [] }));
  const filters = (catalog.filters ?? []).map((f) => ({ key: f.key, label: f.label, options: f.options.map((o) => o.label) }));
  if (body.id === undefined || body.id === null) {
    const first = catalog.archetypes[0];
    return { id: null, base_version: 0, archetypes, regimes: regimeRows(), filters,
      options: { name: "我的模式", archetypes: first ? [first.key] : [], regimes: first?.suggested.regimes ?? ["off", "light", "normal", "normal", "light"], max_holdings: 5, per_stock: 2, stop_loss: null,
        max_hold: holdFor(first ? [first.key] : [], holds) } };
  }
  const store = await readModes(ctx);
  const m = store.modes.find((x) => x.id === modeId(body.id));
  if (!m) fail("这个模式已经不在了", "not_found");
  const v = latestOf(m!);
  if (!v.wizard) fail("这个模式是用规则编辑器建的，到规则编辑器里改", "not_wizard");
  const { tactic_ids: _ids, ...rest } = v.wizard!;
  return { id: m!.id, base_version: v.version, archetypes, regimes: regimeRows(), filters, options: { ...rest, name: v.name } };
}

/** 内置模式定成我的：照它的打法和仓位档位复制一份（引用的是预设，复制的是我的模式），之后能进三步向导改 */
async function adopt(ctx: ServiceContext, body: Json, signal: AbortSignal) {
  failIfRetired(body.id);
  const example = examples.find((m) => m.id === body.id || m.example.key === body.id);
  if (!example) fail("这个内置模式不在了", "not_found");
  const catalog = tryCatalog();
  // 内置模式用到的预设都在打法列表里：转成向导选项，往后就能在向导里改
  const keys = example!.versions.at(-1)!.spec.strategies.map((s) => catalog?.archetypes.find((a) => a.tactic === s.ref.id)?.key);
  if (catalog && keys.every((k): k is string => !!k) && keys.length >= 1 && keys.length <= 3) {
    const spec = example!.versions.at(-1)!.spec;
    const regimes = (catalog.archetypes.find((a) => a.key === keys[0])?.suggested.regimes ?? ["off", "light", "normal", "normal", "light"]);
    const options = {
      name: str(body.name).trim() || `${example!.versions.at(-1)!.name}（我的）`.slice(0, NAME_MAX), archetypes: keys, regimes,
      max_holdings: Math.min(5, num(spec.max_holdings) ?? 3), per_stock: Math.min(10, Math.max(0.5, Math.round((num(spec.max_per_stock) ?? 3) * 2) / 2)),
      stop_loss: null, max_hold: holdFor(keys, await archetypeHolds(ctx, catalog.archetypes, signal)),
    };
    return wizardSave(ctx, options, signal, `showcase:${example!.example.key}`);
  }
  // 打法数据里没有对应：原样复制模式定义（引用预设），改规矩走规则编辑器
  const latest = example!.versions.at(-1)!;
  const saved = await saveModeSpec(ctx, { id: null, base_version: 0, mode: { ...latest.spec, name: str(body.name).trim() || `${latest.name}（我的）` } }, signal, { origin: `showcase:${example!.example.key}` });
  if (!saved.ok) return saved;
  const first = await firstPlanNow(ctx, signal);
  const money = { capital: example!.example.settings.capital, commission_bps: 2.5, slippage_pct: 0.1 };
  const record_note = await startRecording(ctx, saved.id, first, money);
  const backtest = await startDefaultModeRun(ctx, saved.id, money, await backtestRange(ctx, tryCatalog(), signal));
  return { ok: true as const, id: saved.id, version: saved.version, start: first.start, record_note, first_plan: firstPlanOf(first, record_note), backtest };
}

async function myModesAction(ctx: ServiceContext, body: Json, signal: AbortSignal): Promise<unknown> {
  switch (body.action) {
    case "wizard_load": return wizardLoad(ctx, body);
    case "wizard_save": return wizardSave(ctx, body, signal, "wizard");
    case "adopt": return adopt(ctx, body, signal);
    default: return fail("不支持的操作");
  }
}

// ---------------------------------------------------------------- 次日计划的提醒

export const PLAN_NOTICE_JOB = "mode_plan_notice";
export const PLAN_NOTICE_LABEL = "模式的次日计划";

/**
 * 标题只写结论，正文只有模式名、版本、代码和那句声明；不写金额、仓位和真实持仓。
 * 时间写日期不写「明天」：标题「12-21（周一）的计划：休息」，日历算不出生效日时写「12-18 收盘后记下的计划：…」。
 */
export function planNotice(m: StoredMode, rec: ModeRecord, forDay: string | null = null): { id: string; title: string; lines: string[]; link: string } {
  const plan = isObj(rec.body.plan) ? rec.body.plan : {};
  const codes = arr(plan.candidates).map((c) => str(c.code)).filter(Boolean);
  const head = headlineOf(plan, null);
  const v = m.versions.find((x) => x.version === rec.version) ?? latestOf(m);
  const title = `${planTitle(forDay, rec.day)}：${head?.action === "trade" ? `可以出手，${codes.length} 只符合` : "休息"}`;
  return {
    id: `mode-plan-${m.id}-${rec.day}`, title, link: `/modes?m=${m.id}`,
    lines: [`${v.name} v${v.version} · ${rec.day} 收盘后记下`, ...(codes.length && head?.action === "trade" ? [`符合规矩：${codes.join("、")}`] : []), `${NO_AI}；${STATEMENT}`],
  };
}

/** 给记下了新计划的我的模式发一条提醒（只进「我的 · 提醒 · 收到的」、不推外部渠道）。用户关了这项不发 */
export async function sendPlanNotices(ctx: ServiceContext, id: string, plans: ModeRecord[]): Promise<number> {
  const store = await readModes(ctx);
  const m = store.modes.find((x) => x.id === id);
  if (!m || !plans.length) return 0;   // 内置模式（共用目录）不发
  const settings = await loadSettings(ctx.dataRoot).catch(() => null);
  if (settings?.jobs[PLAN_NOTICE_JOB]?.enabled === false) return 0;
  const latest = plans.reduce((a, b) => (b.day > a.day ? b : a));
  const forDay = await forDayOf(ctx, latest.day, AbortSignal.timeout(15_000)).catch(() => null);
  const n = planNotice(m, latest, forDay);
  await localNotice(ctx.dataRoot, { id: n.id, job: PLAN_NOTICE_JOB, job_label: PLAN_NOTICE_LABEL, title: n.title, lines: n.lines, link: n.link });
  return 1;
}

/** 17:50 那趟：记账钩子没发出去的（中途重启、出错）补发；已经发过的按编号去重 */
export async function planNoticeJob(j: Pick<JobContext, "ctx" | "day">): Promise<JobResult> {
  const store = await readModes(j.ctx);
  let sent = 0;
  for (const m of store.modes.filter((x) => store.books[x.id]?.enabled)) {
    const rec = (await readRecords(j.ctx, m.id)).find((r) => r.kind === "plan" && r.day === j.day && r.body.late !== true);
    if (rec) sent += await sendPlanNotices(j.ctx, m.id, [rec]);
  }
  return { messages: [], note: sent ? `发了 ${sent} 条` : "今天没有要发的" };
}

planHook.recorded = async (ctx, id, plans) => { await sendPlanNotices(ctx, id, plans); };

// ---------------------------------------------------------------- 登记

registerView({ id: "modes_home", label: "模式", run: homeView });
registerView({ id: "mode_today", label: "模式的今天", run: todayView });
registerView({ id: "mode_record", label: "模式的战绩", run: recordView });
registerView({ id: "mode_rules", label: "模式的规矩", run: rulesView });
registerView({
  id: "my_modes", label: "我的模式",
  run: async (ctx, q, signal) => homeView(ctx, q, signal),
  act: myModesAction,
});
